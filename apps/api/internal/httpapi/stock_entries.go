package httpapi

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"math"
	"mime"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"luson/api/internal/auth"
	"luson/api/internal/catalog"
	"luson/api/internal/config"
	"luson/api/internal/inventory"
	"luson/api/internal/realtime"
	"luson/api/internal/stockadjustments"
	"luson/api/internal/stockentries"
	"luson/api/internal/transfers"
)

// stockEntryBodyLimit bounds decoding work well below any admitted payload:
// 190 lines of maximum variant/quantity plus a 500-character note.
const stockEntryBodyLimit = 16 << 10

const (
	// stockEntryMaxLines and stockEntryMaxUnits are the document bounds, reused as
	// the summary bounds so a history row never advertises an impossible total.
	stockEntryMaxLines     = 190
	stockEntryMaxLineUnits = 1_000_000
	stockEntryMaxUnits     = stockEntryMaxLines * stockEntryMaxLineUnits
)

// NewWithStockEntries opts in to warehouse stock ingress. Dependencies must be
// initialized except the realtime broker, which only adds the event stream, and
// the optional adjustment store, which adds the physical-count contract beside
// ingress. At most one adjustment store is admitted; without it the adjustment
// routes stay unregistered, exactly like ingress on the legacy factories.
func NewWithStockEntries(service *auth.Service, cfg config.Auth, stock *inventory.Store, requests *transfers.Store, entries *stockentries.Store, broker *realtime.Broker, adjustments ...*stockadjustments.Store) (http.Handler, error) {
	if service == nil || stock == nil || requests == nil || entries == nil || len(adjustments) > 1 {
		return nil, stockentries.ErrUnavailable
	}
	var adjustmentStore *stockadjustments.Store
	if len(adjustments) == 1 {
		adjustmentStore = adjustments[0]
	}
	parsed, err := config.ParseAuth(config.LocalTrial, cfg.Origin, cfg.Listen, cfg.TLSCert, cfg.TLSKey)
	if err != nil || parsed != cfg {
		return nil, stockentries.ErrUnavailable
	}
	handler := compose(service, cfg, stock, requests, entries, adjustmentStore, broker)
	if adjustmentStore != nil {
		handler = stockAdjustmentPathSafety(handler)
	}
	return stockEntryPathSafety(handler), nil
}

// stockEntryPathSafety refuses an ambiguous ingress path before compose can set
// its response headers, so the two unconditional headers are repeated here.
func stockEntryPathSafety(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if !stockEntryPath(r) {
			failure(w, 404, "not_found")
			return
		}
		next.ServeHTTP(w, r)
	})
}

// stockEntryPath refuses ambiguous ingress paths before ServeMux can clean or
// redirect them, exactly like the transfer routes: a doubled slash, a dot
// segment, a backslash, a NUL or an encoded alias is not_found, never a silent
// redirect to a different document.
func stockEntryPath(r *http.Request) bool {
	p := r.URL.Path
	if p != "/api/stock-entries" && !strings.HasPrefix(p, "/api/stock-entries/") {
		return true
	}
	if strings.Contains(p, "//") || strings.ContainsAny(p, "\\\x00") {
		return false
	}
	for _, part := range strings.Split(p, "/") {
		if part == "." || part == ".." {
			return false
		}
	}
	return r.URL.EscapedPath() == p
}

func stockEntryFailure(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, stockentries.ErrInvalid):
		failure(w, 400, "invalid_request")
	case errors.Is(err, stockentries.ErrForbidden):
		failure(w, 403, "forbidden")
	case errors.Is(err, stockentries.ErrNotFound):
		failure(w, 404, "not_found")
	case errors.Is(err, stockentries.ErrDecisionConflict):
		failure(w, 409, "decision_conflict")
	case errors.Is(err, stockentries.ErrInsufficientStock):
		failure(w, 409, "insufficient_stock")
	case errors.Is(err, stockentries.ErrRetryConflict):
		failure(w, 409, "retry_conflict")
	default:
		failure(w, 503, "service_unavailable")
	}
}

// The transfer helpers below are the same strict token readers used by
// POST /api/transfers; only the domain error is restated.
func stockNumber(d *json.Decoder, max int64) (int64, error) {
	if n, err := transferNumber(d, max); err == nil {
		return n, nil
	}
	return 0, stockentries.ErrInvalid
}

func stockString(d *json.Decoder) (string, error) {
	if value, err := transferString(d); err == nil {
		return value, nil
	}
	return "", stockentries.ErrInvalid
}

func stockDelimiter(d *json.Decoder, want json.Delim) bool {
	return transferDelimiter(d, want)
}

func stockLines(d *json.Decoder) ([]stockentries.Line, error) {
	if !stockDelimiter(d, '[') {
		return nil, stockentries.ErrInvalid
	}
	lines := make([]stockentries.Line, 0)
	for d.More() {
		if len(lines) >= stockEntryMaxLines || !stockDelimiter(d, '{') {
			return nil, stockentries.ErrInvalid
		}
		var line stockentries.Line
		seen := map[string]bool{}
		for d.More() {
			key, err := stockString(d)
			if err != nil || seen[key] {
				return nil, stockentries.ErrInvalid
			}
			seen[key] = true
			switch key {
			case "variant_id":
				line.VariantID, err = stockNumber(d, math.MaxInt32)
			case "quantity":
				line.Quantity, err = stockNumber(d, math.MaxInt64)
			default:
				return nil, stockentries.ErrInvalid
			}
			if err != nil {
				return nil, stockentries.ErrInvalid
			}
		}
		if len(seen) != 2 || !stockDelimiter(d, '}') {
			return nil, stockentries.ErrInvalid
		}
		lines = append(lines, line)
	}
	if len(lines) == 0 || !stockDelimiter(d, ']') {
		return nil, stockentries.ErrInvalid
	}
	return lines, nil
}

// decodeStockEntry reads tokens rather than structs: exact names, presence,
// types and duplicate keys (including escaped-equivalent keys) are enforced at
// every object level, and the terminal EOF rejects trailing input.
func decodeStockEntry(r *http.Request) (stockentries.CreateInput, error) {
	var in stockentries.CreateInput
	if r == nil || r.Body == nil || len(r.Header.Values("Content-Type")) != 1 {
		return in, stockentries.ErrInvalid
	}
	contentType := r.Header.Get("Content-Type")
	media, params, err := mime.ParseMediaType(contentType)
	// MIME parsing collapses identical duplicate parameters and admits a
	// trailing separator; neither is an unambiguous framing here.
	if err != nil || media != "application/json" || len(params) > 1 || strings.Count(contentType, ";") != len(params) {
		return in, stockentries.ErrInvalid
	}
	for key, value := range params {
		if key != "charset" || !strings.EqualFold(value, "utf-8") {
			return in, stockentries.ErrInvalid
		}
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, stockEntryBodyLimit+1))
	if err != nil || len(body) > stockEntryBodyLimit || !utf8.Valid(body) {
		return in, stockentries.ErrInvalid
	}
	d := json.NewDecoder(bytes.NewReader(body))
	d.UseNumber()
	if !stockDelimiter(d, '{') {
		return in, stockentries.ErrInvalid
	}
	seen := map[string]bool{}
	for d.More() {
		key, err := stockString(d)
		if err != nil || seen[key] {
			return stockentries.CreateInput{}, stockentries.ErrInvalid
		}
		seen[key] = true
		switch key {
		case "operation_key":
			in.OperationKey, err = stockString(d)
		case "supplier_id":
			// The supplier is a canonical positive integer, exactly like the
			// document id of a path: no string alias, no padding and no zero.
			in.SupplierID, err = stockNumber(d, math.MaxInt64)
		case "note":
			in.Note, err = stockString(d)
		case "lines":
			in.Lines, err = stockLines(d)
		default:
			return stockentries.CreateInput{}, stockentries.ErrInvalid
		}
		if err != nil {
			return stockentries.CreateInput{}, stockentries.ErrInvalid
		}
	}
	if !seen["operation_key"] || !seen["supplier_id"] || !seen["lines"] || len(seen) > 4 || !stockDelimiter(d, '}') {
		return stockentries.CreateInput{}, stockentries.ErrInvalid
	}
	if _, err := d.Token(); err != io.EOF {
		return stockentries.CreateInput{}, stockentries.ErrInvalid
	}
	// Actor, location, note and line bounds are revalidated by the store with
	// the authenticated identity, so nothing below derives authority from JSON.
	// The key shape is checked here as well, exactly like a transfer retry key.
	if !stockentries.ValidOperationKey(in.OperationKey) {
		return stockentries.CreateInput{}, stockentries.ErrInvalid
	}
	variants := make(map[int64]bool, len(in.Lines))
	for _, line := range in.Lines {
		if variants[line.VariantID] {
			return stockentries.CreateInput{}, stockentries.ErrInvalid
		}
		variants[line.VariantID] = true
	}
	return in, nil
}

// decodeStockEntryReversal reads exactly the two admitted tokens of the frozen
// reversal contract: the operation key and the mandatory reason. Lines,
// quantities and the target are never accepted from the client, so a partial or
// invented reversal cannot even be expressed. The canonical reason is computed
// once here and revalidated by the store.
func decodeStockEntryReversal(r *http.Request) (string, string, error) {
	if r == nil || r.Body == nil || len(r.Header.Values("Content-Type")) != 1 {
		return "", "", stockentries.ErrInvalid
	}
	contentType := r.Header.Get("Content-Type")
	media, params, err := mime.ParseMediaType(contentType)
	if err != nil || media != "application/json" || len(params) > 1 || strings.Count(contentType, ";") != len(params) {
		return "", "", stockentries.ErrInvalid
	}
	for key, value := range params {
		if key != "charset" || !strings.EqualFold(value, "utf-8") {
			return "", "", stockentries.ErrInvalid
		}
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, stockEntryBodyLimit+1))
	if err != nil || len(body) > stockEntryBodyLimit || !utf8.Valid(body) {
		return "", "", stockentries.ErrInvalid
	}
	d := json.NewDecoder(bytes.NewReader(body))
	d.UseNumber()
	if !stockDelimiter(d, '{') {
		return "", "", stockentries.ErrInvalid
	}
	var operationKey, reason string
	seen := map[string]bool{}
	for d.More() {
		key, err := stockString(d)
		if err != nil || seen[key] {
			return "", "", stockentries.ErrInvalid
		}
		seen[key] = true
		switch key {
		case "operation_key":
			operationKey, err = stockString(d)
		case "reason":
			reason, err = stockString(d)
		default:
			return "", "", stockentries.ErrInvalid
		}
		if err != nil {
			return "", "", stockentries.ErrInvalid
		}
	}
	if !seen["operation_key"] || !seen["reason"] || !stockDelimiter(d, '}') {
		return "", "", stockentries.ErrInvalid
	}
	if _, err := d.Token(); err != io.EOF {
		return "", "", stockentries.ErrInvalid
	}
	canonicalReason, valid := stockentries.CanonicalReason(reason)
	if !stockentries.ValidOperationKey(operationKey) || !valid {
		return "", "", stockentries.ErrInvalid
	}
	return operationKey, canonicalReason, nil
}

// stockCanonicalInteger is the same strict reader the transfer query uses; only
// the domain error is restated.
func stockCanonicalInteger(value string, max int64) (int64, error) {
	if n, err := canonicalTransferInteger(value, max); err == nil {
		return n, nil
	}
	return 0, stockentries.ErrInvalid
}

// stockEntryQuery reads the frozen history query with its additive filters: page
// and page_size plus the optional supplier_id, from, to, status and q. Every key
// appears at most once, order is irrelevant, empty values, unknown keys, malformed
// percent escapes, invalid UTF-8 and NUL are rejections, and every failure is the
// same invalid_request the history already publishes. Dates are typed as Bolivia
// calendar days (the repository's fixed -04:00 calendar) and composed into the
// half-open instant window the store accepts, inclusive on both ends.
func stockEntryQuery(raw string) (stockentries.ListQuery, error) {
	query := stockentries.ListQuery{Page: 1, PageSize: stockentries.DefaultPageSize}
	values, err := stockAdjustmentQueryValues(raw)
	if err != nil {
		return query, stockentries.ErrInvalid
	}
	var from, until *time.Time
	for key, value := range values {
		var read error
		switch key {
		case "page":
			var n int64
			n, read = stockCanonicalInteger(value.raw, stockentries.MaxPage)
			query.Page = int(n)
		case "page_size":
			var n int64
			n, read = stockCanonicalInteger(value.raw, 50)
			query.PageSize = int(n)
			if n != 10 && n != stockentries.DefaultPageSize && n != 50 {
				read = stockentries.ErrInvalid
			}
		case "supplier_id":
			var n int64
			n, read = stockCanonicalInteger(value.raw, math.MaxInt64)
			if read == nil {
				query.SupplierID = &n
			}
		case "from":
			var day time.Time
			var ok bool
			day, ok = warehouseTransfersDay(value.decoded)
			if !ok {
				read = stockentries.ErrInvalid
			} else {
				from = &day
			}
		case "to":
			var day time.Time
			var ok bool
			day, ok = warehouseTransfersDay(value.decoded)
			if !ok {
				read = stockentries.ErrInvalid
			} else {
				until = &day
			}
		case "status":
			switch stockentries.StatusFilter(value.decoded) {
			case stockentries.StatusActive, stockentries.StatusReversed:
				query.Status = stockentries.StatusFilter(value.decoded)
			default:
				read = stockentries.ErrInvalid
			}
		case "q":
			query.Search = value.decoded
		default:
			read = stockentries.ErrInvalid
		}
		if read != nil {
			return query, stockentries.ErrInvalid
		}
	}
	start, end, err := warehouseTransfersWindow(from, until)
	if err != nil {
		return query, stockentries.ErrInvalid
	}
	query.From, query.Until = start, end
	canonical, err := stockentries.CanonicalListQuery(query)
	if err != nil {
		return query, stockentries.ErrInvalid
	}
	return canonical, nil
}

type stockEntryLineDTO struct {
	VariantID int64 `json:"variant_id"`
	Quantity  int64 `json:"quantity"`
}

// stockEntrySupplierDTO is the supplier projection of the frozen wire contract:
// the id the document named and the name that supplier has.
type stockEntrySupplierDTO struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
}

// validSupplierName mirrors the stored shape of a supplier name: trimmed, 3 to 64
// characters, valid UTF-8 and no NUL. A stored name outside it is a row this
// domain never wrote.
func validSupplierName(name string) bool {
	if !utf8.ValidString(name) || strings.ContainsRune(name, 0) || strings.TrimSpace(name) != name {
		return false
	}
	length := utf8.RuneCountInString(name)
	return length >= 3 && length <= 64
}

// stockEntrySupplier admits only a complete persisted supplier projection. A
// historical document has no supplier at all and stays null on the wire; it is
// never replaced by an invented one.
func stockEntrySupplier(supplier *stockentries.Supplier) (*stockEntrySupplierDTO, error) {
	if supplier == nil {
		return nil, nil
	}
	if supplier.ID < 1 || !validSupplierName(supplier.Name) {
		return nil, stockentries.ErrUnavailable
	}
	return &stockEntrySupplierDTO{ID: supplier.ID, Name: supplier.Name}, nil
}

type stockEntryDTO struct {
	ID                 int64                  `json:"id"`
	LocationID         int                    `json:"location_id"`
	Note               string                 `json:"note"`
	Supplier           *stockEntrySupplierDTO `json:"supplier"`
	CreatedByAccountID int64                  `json:"created_by_account_id"`
	CreatedAt          string                 `json:"created_at"`
	Lines              []stockEntryLineDTO    `json:"lines"`
	TotalUnits         int64                  `json:"total_units"`
}

// validStockEntryNote is the note bound of the contract, shared by the created
// document and by every history row.
func validStockEntryNote(note string) bool {
	return utf8.ValidString(note) && !strings.ContainsRune(note, 0) && utf8.RuneCountInString(note) <= 500
}

// stockEntryRecord admits only a complete persisted ingress document: lines are
// canonical, the total is exact and no rejected shape reaches the wire. A
// counter-entry carries the exact negation of the original lines, so its sign
// rule is the mirror of an ingress document's and its target is always an
// earlier document of this warehouse.
func stockEntryRecord(entry stockentries.Entry) (stockEntryDTO, error) {
	if entry.ID < 1 || entry.LocationID != 1 || entry.CreatedByAccountID < 1 || entry.CreatedAt.IsZero() ||
		len(entry.Lines) == 0 || len(entry.Lines) > stockEntryMaxLines || !validStockEntryNote(entry.Note) {
		return stockEntryDTO{}, stockentries.ErrUnavailable
	}
	reversal := entry.ReversesEntryID != nil
	if reversal && (*entry.ReversesEntryID < 1 || *entry.ReversesEntryID >= entry.ID) {
		return stockEntryDTO{}, stockentries.ErrUnavailable
	}
	lines := make([]stockEntryLineDTO, 0, len(entry.Lines))
	var previous int64
	var total int64
	for _, line := range entry.Lines {
		if line.VariantID < 1 || line.VariantID <= previous || (reversal && line.Quantity > -1) || (!reversal && line.Quantity < 1) {
			return stockEntryDTO{}, stockentries.ErrUnavailable
		}
		if (line.Quantity > 0 && total > math.MaxInt64-line.Quantity) ||
			(line.Quantity < 0 && total < math.MinInt64-line.Quantity) {
			return stockEntryDTO{}, stockentries.ErrUnavailable
		}
		previous = line.VariantID
		total += line.Quantity
		lines = append(lines, stockEntryLineDTO{VariantID: line.VariantID, Quantity: line.Quantity})
	}
	if total != entry.TotalUnits || (reversal && total > -1) {
		return stockEntryDTO{}, stockentries.ErrUnavailable
	}
	supplier, err := stockEntrySupplier(entry.Supplier)
	if err != nil {
		return stockEntryDTO{}, stockentries.ErrUnavailable
	}
	return stockEntryDTO{
		ID:                 entry.ID,
		LocationID:         entry.LocationID,
		Note:               entry.Note,
		Supplier:           supplier,
		CreatedByAccountID: entry.CreatedByAccountID,
		CreatedAt:          entry.CreatedAt.UTC().Format(time.RFC3339),
		Lines:              lines,
		TotalUnits:         entry.TotalUnits,
	}, nil
}

// stockEntryDetailLineDTO is one line of the frozen detail: the variant identity
// of its own kind and the document's signed quantity. A battery keeps its battery
// attributes and a product keeps its typed fields, so the read never invents the
// attribute a row does not have.
type stockEntryDetailLineDTO struct {
	catalog.Identity
	Quantity int64 `json:"quantity"`
}

// stockEntryDetailDTO is the frozen per-document detail: the header, the catalogue
// identity of every line and the reversal cross-references. No stored column
// outside this shape reaches the wire.
type stockEntryDetailDTO struct {
	ID                 int64                     `json:"id"`
	LocationID         int                       `json:"location_id"`
	Note               string                    `json:"note"`
	Supplier           *stockEntrySupplierDTO    `json:"supplier"`
	CreatedAt          string                    `json:"created_at"`
	CreatedByAccountID int64                     `json:"created_by_account_id"`
	ReversesEntryID    *int64                    `json:"reverses_entry_id"`
	ReversedBy         *int64                    `json:"reversed_by"`
	Reason             string                    `json:"reason"`
	Lines              []stockEntryDetailLineDTO `json:"lines"`
	TotalUnits         int64                     `json:"total_units"`
}

// stockEntryDetailRecord admits only a complete persisted document detail: the
// lines are catalogue-identified and canonical, the total is the exact signed sum
// and the reversal cross-references are consistent. A counter-entry states its
// motive and negates its original; an ingress document has no motive and adds
// units. Anything else is a stored shape this domain never wrote.
func stockEntryDetailRecord(entry stockentries.EntryDetail) (stockEntryDetailDTO, error) {
	unavailable := func() (stockEntryDetailDTO, error) { return stockEntryDetailDTO{}, stockentries.ErrUnavailable }
	if entry.ID < 1 || entry.LocationID != 1 || entry.CreatedByAccountID < 1 || entry.CreatedAt.IsZero() ||
		len(entry.Lines) == 0 || len(entry.Lines) > stockEntryMaxLines || !validStockEntryNote(entry.Note) {
		return unavailable()
	}
	supplier, err := stockEntrySupplier(entry.Supplier)
	if err != nil {
		return unavailable()
	}
	counter := entry.ReversesEntryID != nil
	if counter {
		reason, valid := stockentries.CanonicalReason(entry.Reason)
		if *entry.ReversesEntryID < 1 || *entry.ReversesEntryID >= entry.ID || !valid || reason != entry.Reason {
			return unavailable()
		}
	} else if entry.Reason != "" {
		return unavailable()
	}
	// A document is only ever reversed by a later document of this warehouse.
	if entry.ReversedBy != nil && (*entry.ReversedBy < 1 || *entry.ReversedBy <= entry.ID) {
		return unavailable()
	}
	lines := make([]stockEntryDetailLineDTO, 0, len(entry.Lines))
	var previous int64
	var total int64
	for _, line := range entry.Lines {
		if line.Identity.Valid() != nil || int64(line.VariantID) <= previous ||
			(counter && line.Quantity > -1) || (!counter && line.Quantity < 1) ||
			line.Quantity > stockEntryMaxLineUnits || line.Quantity < -stockEntryMaxLineUnits {
			return unavailable()
		}
		if (line.Quantity > 0 && total > math.MaxInt64-line.Quantity) ||
			(line.Quantity < 0 && total < math.MinInt64-line.Quantity) {
			return unavailable()
		}
		previous = int64(line.VariantID)
		total += line.Quantity
		lines = append(lines, stockEntryDetailLineDTO{Identity: line.Identity, Quantity: line.Quantity})
	}
	if total != entry.TotalUnits || (counter && total > -1) || (!counter && total < 1) {
		return unavailable()
	}
	var reverses, reversedBy *int64
	if entry.ReversesEntryID != nil {
		target := *entry.ReversesEntryID
		reverses = &target
	}
	if entry.ReversedBy != nil {
		counterID := *entry.ReversedBy
		reversedBy = &counterID
	}
	return stockEntryDetailDTO{
		ID:                 entry.ID,
		LocationID:         entry.LocationID,
		Note:               entry.Note,
		Supplier:           supplier,
		CreatedAt:          entry.CreatedAt.UTC().Format(time.RFC3339),
		CreatedByAccountID: entry.CreatedByAccountID,
		ReversesEntryID:    reverses,
		ReversedBy:         reversedBy,
		Reason:             entry.Reason,
		Lines:              lines,
		TotalUnits:         entry.TotalUnits,
	}, nil
}

type stockEntrySummaryDTO struct {
	ID              int64                  `json:"id"`
	Note            string                 `json:"note"`
	Supplier        *stockEntrySupplierDTO `json:"supplier"`
	CreatedAt       string                 `json:"created_at"`
	Lines           int                    `json:"lines"`
	TotalUnits      int64                  `json:"total_units"`
	ReversesEntryID *int64                 `json:"reverses_entry_id"`
	ReversedBy      *int64                 `json:"reversed_by"`
}

type stockEntryPageDTO struct {
	Page         int                    `json:"page"`
	PageSize     int                    `json:"page_size"`
	TotalEntries int64                  `json:"total_entries"`
	Entries      []stockEntrySummaryDTO `json:"entries"`
}

// stockEntryPage admits only a complete persisted page: shape, newest-first
// order, counts and totals are the frozen contract, and a counter-entry is
// always a later document than the one it reverses.
func stockEntryPage(page stockentries.EntryPage) (stockEntryPageDTO, error) {
	if !stockentries.ValidPage(page.Page, page.PageSize) || page.TotalEntries < 0 ||
		len(page.Entries) > page.PageSize ||
		// A page beyond the last one is legitimately empty; a page with rows must
		// still fit inside the reported total.
		(len(page.Entries) > 0 &&
			int64(page.Page-1)*int64(page.PageSize)+int64(len(page.Entries)) > page.TotalEntries) {
		return stockEntryPageDTO{}, stockentries.ErrUnavailable
	}
	entries := make([]stockEntrySummaryDTO, 0, len(page.Entries))
	previous := int64(math.MaxInt64)
	for _, entry := range page.Entries {
		if entry.ID < 1 || entry.ID >= previous || entry.CreatedAt.IsZero() ||
			entry.Lines < 1 || entry.Lines > stockEntryMaxLines ||
			entry.TotalUnits > stockEntryMaxUnits || entry.TotalUnits < -stockEntryMaxUnits ||
			!validStockEntryNote(entry.Note) {
			return stockEntryPageDTO{}, stockentries.ErrUnavailable
		}
		previous = entry.ID
		var reverses, reversedBy *int64
		if entry.ReversesEntryID != nil {
			if *entry.ReversesEntryID < 1 || *entry.ReversesEntryID >= entry.ID {
				return stockEntryPageDTO{}, stockentries.ErrUnavailable
			}
			target := *entry.ReversesEntryID
			reverses = &target
		}
		if entry.ReversedBy != nil {
			if *entry.ReversedBy <= entry.ID {
				return stockEntryPageDTO{}, stockentries.ErrUnavailable
			}
			counter := *entry.ReversedBy
			reversedBy = &counter
		}
		// The supplier of a row is null or the stored id and name; anything else
		// is a row this domain never wrote.
		supplier, err := stockEntrySupplier(entry.Supplier)
		if err != nil {
			return stockEntryPageDTO{}, stockentries.ErrUnavailable
		}
		entries = append(entries, stockEntrySummaryDTO{ID: entry.ID, Note: entry.Note, Supplier: supplier,
			CreatedAt: entry.CreatedAt.UTC().Format(time.RFC3339), Lines: entry.Lines,
			TotalUnits: entry.TotalUnits, ReversesEntryID: reverses, ReversedBy: reversedBy})
	}
	return stockEntryPageDTO{Page: page.Page, PageSize: page.PageSize, TotalEntries: page.TotalEntries, Entries: entries}, nil
}

// registerStockEntries exposes the warehouse administrator's history, creation and
// counter-entry routes. Only that administrator is admitted and the store is the
// final authority for every one of them. Anything else below the collection is an
// unknown route answered as JSON, never a cleaned or redirected path.
func (a *API) registerStockEntries(mux *http.ServeMux, store *stockentries.Store) {
	mux.HandleFunc("/api/stock-entries/{id}/reverse", a.stockEntryReverse(store))
	mux.HandleFunc("/api/stock-entries/{id}", a.stockEntryDetail(store))
	mux.HandleFunc("/api/stock-entries/", func(w http.ResponseWriter, r *http.Request) {
		failure(w, 404, "not_found")
	})
	mux.HandleFunc("/api/stock-entries", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodPost {
			w.Header().Set("Allow", "GET, POST")
			failure(w, 405, "method_not_allowed")
			return
		}
		actor, ok := a.inventoryIdentity(w, r)
		if !ok {
			return
		}
		if r.Method == http.MethodGet {
			// A bare separator is an ambiguous framing, not the default page.
			if r.URL.RawQuery == "" && r.URL.ForceQuery {
				failure(w, 400, "invalid_request")
				return
			}
			query, err := stockEntryQuery(r.URL.RawQuery)
			if err != nil {
				stockEntryFailure(w, err)
				return
			}
			result, err := store.ListEntries(r.Context(), actor, query)
			if err != nil {
				stockEntryFailure(w, err)
				return
			}
			record, err := stockEntryPage(result)
			if err != nil {
				stockEntryFailure(w, err)
				return
			}
			respond(w, 200, record)
			return
		}
		site := r.Header.Values("Sec-Fetch-Site")
		if len(site) > 1 || (len(site) == 1 && site[0] != "same-origin") {
			failure(w, 403, "forbidden")
			return
		}
		if !a.GuardMutation(w, r) {
			return
		}
		if r.URL.RawQuery != "" || r.URL.ForceQuery {
			failure(w, 400, "invalid_request")
			return
		}
		in, err := decodeStockEntry(r)
		if err != nil {
			stockEntryFailure(w, err)
			return
		}
		entry, replayed, err := store.CreateEntry(r.Context(), actor, in)
		if err != nil {
			stockEntryFailure(w, err)
			return
		}
		record, err := stockEntryRecord(entry)
		if err != nil {
			stockEntryFailure(w, err)
			return
		}
		status := 201
		if replayed {
			status = 200
		}
		respond(w, status, record)
	})
}

// stockEntryDetail serves the per-document read: the header, the catalogue identity
// of every line and the reversal cross-references. The guard order is the history
// read's: method, identity, then no query string, and only a canonical positive id
// reaches the document lookup. An ambiguous path never gets here.
func (a *API) stockEntryDetail(store *stockentries.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !method(w, r, http.MethodGet) {
			return
		}
		actor, ok := a.inventoryIdentity(w, r)
		if !ok {
			return
		}
		// A query string is not part of this contract: it is a framing error, never
		// a silently ignored parameter.
		if r.URL.RawQuery != "" || r.URL.ForceQuery {
			failure(w, 400, "invalid_request")
			return
		}
		id, err := stockCanonicalInteger(r.PathValue("id"), math.MaxInt64)
		if err != nil {
			stockEntryFailure(w, err)
			return
		}
		detail, err := store.ReadEntry(r.Context(), actor, id)
		if err != nil {
			stockEntryFailure(w, err)
			return
		}
		record, err := stockEntryDetailRecord(detail)
		if err != nil {
			stockEntryFailure(w, err)
			return
		}
		respond(w, 200, record)
	}
}

// stockEntryReverse serves the counter-entry contract. The target document is in
// the path, the body is only the operation key and the mandatory reason, and
// every line is derived by the store from the persisted original. The guard order
// is creation's: method, identity, Sec-Fetch-Site, CSRF, then no query string.
func (a *API) stockEntryReverse(store *stockentries.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !method(w, r, http.MethodPost) {
			return
		}
		actor, ok := a.inventoryIdentity(w, r)
		if !ok {
			return
		}
		site := r.Header.Values("Sec-Fetch-Site")
		if len(site) > 1 || (len(site) == 1 && site[0] != "same-origin") {
			failure(w, 403, "forbidden")
			return
		}
		if !a.GuardMutation(w, r) {
			return
		}
		if r.URL.RawQuery != "" || r.URL.ForceQuery {
			failure(w, 400, "invalid_request")
			return
		}
		// Only a canonical positive id reaches the document lookup; an aliased
		// spelling is a malformed request, never a cleaned path.
		id, err := stockCanonicalInteger(r.PathValue("id"), math.MaxInt64)
		if err != nil {
			stockEntryFailure(w, err)
			return
		}
		operationKey, reason, err := decodeStockEntryReversal(r)
		if err != nil {
			stockEntryFailure(w, err)
			return
		}
		entry, replayed, err := store.ReverseEntry(r.Context(), actor, id, operationKey, reason)
		if err != nil {
			stockEntryFailure(w, err)
			return
		}
		record, err := stockEntryRecord(entry)
		if err != nil {
			stockEntryFailure(w, err)
			return
		}
		status := 201
		if replayed {
			status = 200
		}
		respond(w, status, record)
	}
}
