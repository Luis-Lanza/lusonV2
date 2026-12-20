package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"luson/api/internal/auth"
	"luson/api/internal/catalog"
	"luson/api/internal/config"
	"luson/api/internal/pricing"
	"luson/api/internal/proforma"
	"luson/api/internal/proformas"
)

// proformaBodyLimit bounds decoding work well above any admitted document: a quote carries at
// most 190 lines and the widest admitted line -- a twenty-digit quantity and a canonical
// amount -- measures about ninety bytes, so the document sits under twenty kilobytes and the
// limit stays above it while still bounding the decode. The check below stops reading at the
// limit instead of buffering the body whole.
const proformaBodyLimit = 64 << 10

const (
	// proformaCollectionPath is the history and the issue of a quote; the document, its
	// annulment, its paper and the catalogue of the quoted branch are read below it.
	proformaCollectionPath = "/api/proformas"
	// proformaCatalogPath is the sellable catalogue of the branch being quoted, a literal
	// path beside the {id} pattern so it can never be read as a document id.
	proformaCatalogPath = "/api/proformas/catalog"
	// proformaVoidPath is the annulment of one document and proformaSheetPath its printed Carta,
	// both literal suffixes of the {id} pattern, so the document id stays one segment.
	proformaVoidPath  = "/void"
	proformaSheetPath = "/proforma.pdf"
	// proformaMaxSearch is the free-text bound of the history filter.
	proformaMaxSearch = 128
	// proformaMaxEntryID is the catalogue entry bound, restated so an impossible id never
	// reaches the store.
	proformaMaxEntryID = math.MaxInt32
	// proformaMaxPageSize is the largest admitted page size of the read contract: the catalogue
	// admits 100 beside the published 10/25/50, while the history keeps refusing above 50.
	proformaMaxPageSize = 100
)

// NewWithProformas mounts the quote document on a handler built by the composed verticals.
// The store keeps every existing constructor untouched: without it the quote routes stay
// unregistered, exactly like the sale routes on the legacy factories, and every other request
// is forwarded to the composed handler unchanged.
func NewWithProformas(base http.Handler, service *auth.Service, cfg config.Auth, store *proformas.Store) (http.Handler, error) {
	if base == nil || service == nil || store == nil {
		return nil, proformas.ErrUnavailable
	}
	parsed, err := config.ParseAuth(config.LocalTrial, cfg.Origin, cfg.Listen, cfg.TLSCert, cfg.TLSKey)
	if err != nil || parsed != cfg {
		return nil, proformas.ErrUnavailable
	}
	api := &API{service, cfg}
	routes := api.proformaRoutes(store)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		// An ambiguous quote path is refused before the handler can set its response headers,
		// exactly like the ingress, adjustment, price and sale routes.
		if !proformaPath(r) {
			failure(w, 404, "not_found")
			return
		}
		if proformaRoute(r.URL.Path) {
			routes.ServeHTTP(w, r)
			return
		}
		base.ServeHTTP(w, r)
	}), nil
}

// proformaRoute reports whether this path belongs to the quote contract.
func proformaRoute(path string) bool {
	return path == proformaCollectionPath || strings.HasPrefix(path, proformaCollectionPath+"/")
}

// proformaPath refuses ambiguous quote paths: a doubled slash, a dot segment, a backslash, a
// NUL or an encoded alias is not_found, never a silent redirect to a different resource.
// Every path outside the collection is admitted here and forwarded as is.
func proformaPath(r *http.Request) bool {
	p := r.URL.Path
	if !proformaRoute(p) {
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

// proformaRoutes registers the quote document. The literal catalogue path is registered beside
// the {id} pattern, which is never more specific than it, so the catalogue can never be read as
// a document id, and the annulment and the paper are registered beside both as literal suffixes
// of the document. Any other path below the collection is an unknown route answered as JSON,
// never a cleaned or redirected path.
func (a *API) proformaRoutes(store *proformas.Store) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc(proformaCollectionPath, a.proformas(store))
	mux.HandleFunc(proformaCatalogPath, a.proformaCatalog(store))
	mux.HandleFunc(proformaCollectionPath+"/{id}", a.proformaDetail(store))
	mux.HandleFunc(proformaCollectionPath+"/{id}"+proformaVoidPath, a.proformaVoid(store))
	mux.HandleFunc(proformaCollectionPath+"/{id}"+proformaSheetPath, a.proformaSheet(store))
	mux.HandleFunc(proformaCollectionPath+"/", func(w http.ResponseWriter, r *http.Request) {
		failure(w, 404, "not_found")
	})
	return mux
}

// proformaFailure publishes the domain's own decision and nothing else. A price refusal names
// the catalogue entry the counter must point at, exactly as a refused sale names its variant,
// and a refusal without a reusable id fails closed instead of publishing a meaningless zero.
// The two authorities of this domain are its branches: a document of another origin, a retired
// quoted branch and an account without a branch of its own are all the same forbidden answer,
// because the session is the authority and never the request.
func proformaFailure(w http.ResponseWriter, err error) {
	var notPriced *proformas.NotPriced
	var belowMinimum *proformas.BelowMinimum
	switch {
	// The price refusals are checked before the generic invalid document, because each of them
	// is itself a refusal of that class and names the entry it refused.
	case errors.As(err, &notPriced):
		proformaPriceFailure(w, "not_priced", notPriced.CatalogEntryID)
	case errors.As(err, &belowMinimum):
		proformaBelowMinimum(w, belowMinimum)
	// A quote is annulled once, and the annulled document stays visible with its motive.
	case errors.Is(err, proformas.ErrAlreadyVoided):
		failure(w, 409, "already_voided")
	// The two authorities of this contract: only the account of the origin issues, and only a
	// branch reads, lists or annuls the documents it issued.
	case errors.Is(err, proformas.ErrForbidden), errors.Is(err, proformas.ErrOwnOrigin),
		errors.Is(err, proformas.ErrIssuingLocation):
		failure(w, 403, "forbidden")
	// A document of another origin is not found, exactly like an unknown one: a clerk reaches a
	// quote only through its own history, so the only caller who can name a foreign document is
	// one forging the request, and the answer must not tell them it exists.
	case errors.Is(err, proformas.ErrNotFound):
		failure(w, 404, "not_found")
	// A shape the contract does not carry is the same public refusal whether the domain or the
	// database decided it: an impossible validity, a quoted branch that keeps no price and a
	// retired quoted branch are selections the client must make differently.
	case errors.Is(err, proformas.ErrInvalid), errors.Is(err, proformas.ErrValidity),
		errors.Is(err, proformas.ErrWarehouseQuoted), errors.Is(err, proformas.ErrInactiveBranch):
		failure(w, 400, "invalid_request")
	default:
		failure(w, 503, "service_unavailable")
	}
}

// proformaPriceFailure answers a refused line: the catalogue entry is the store's own evidence,
// so a refusal that lost it is answered with the house envelope instead of an invented id.
func proformaPriceFailure(w http.ResponseWriter, code string, catalogEntryID int64) {
	if catalogEntryID < 1 || catalogEntryID > proformaMaxEntryID {
		failure(w, 409, code)
		return
	}
	respond(w, 409, map[string]any{"error": code, "catalog_entry_id": catalogEntryID})
}

// proformaBelowMinimum answers a line under the quoted branch's floor: it names the entry and the
// minimum the operator has to reach, so the counter can say how far the stated price is from the
// list instead of only that it is too low. A refusal that could not read the floor is still the
// same refusal, answered with the entry alone rather than an invented amount.
func proformaBelowMinimum(w http.ResponseWriter, refusal *proformas.BelowMinimum) {
	minimum, ok := proformaMoneyText(refusal.MinPriceCents)
	if refusal.CatalogEntryID < 1 || refusal.CatalogEntryID > proformaMaxEntryID || !ok {
		proformaPriceFailure(w, "below_minimum", refusal.CatalogEntryID)
		return
	}
	respond(w, 409, map[string]any{"error": "below_minimum",
		"catalog_entry_id": refusal.CatalogEntryID, "minimum": minimum})
}

// proformaJSONBody reads the whole body of one quote request: the framing rule of the point of
// sale -- exactly one unambiguous application/json media type -- and valid UTF-8 inside a bound
// the contract states, so nothing below decodes a body this route never carried.
func proformaJSONBody(r *http.Request) ([]byte, error) {
	if !saleJSONFraming(r) {
		return nil, proformas.ErrInvalid
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, proformaBodyLimit+1))
	if err != nil || len(body) > proformaBodyLimit || !utf8.Valid(body) {
		return nil, proformas.ErrInvalid
	}
	return body, nil
}

// proformaCustomer reads the client of the quote: exactly the three data the printed paper
// names, each once. A text outside the domain's bounds is still refused there, so this reader
// decides only the shape.
func proformaCustomer(d *json.Decoder) (proformas.Customer, error) {
	var customer proformas.Customer
	if !transferDelimiter(d, '{') {
		return customer, proformas.ErrInvalid
	}
	seen := map[string]bool{}
	for d.More() {
		key, err := transferString(d)
		if err != nil || seen[key] {
			return proformas.Customer{}, proformas.ErrInvalid
		}
		seen[key] = true
		switch key {
		case "name":
			customer.Name, err = transferString(d)
		case "phone":
			customer.Phone, err = transferString(d)
		case "document":
			customer.Document, err = transferString(d)
		default:
			return proformas.Customer{}, proformas.ErrInvalid
		}
		if err != nil {
			return proformas.Customer{}, proformas.ErrInvalid
		}
	}
	// The three keys are mandatory: the phone and the document may be empty, but a client is
	// never described by the absence of a key.
	if len(seen) != 3 || !transferDelimiter(d, '}') {
		return proformas.Customer{}, proformas.ErrInvalid
	}
	return customer, nil
}

// proformaLine reads one quoted line: the catalogue entry, the quantity and the stated price.
// The money travels as canonical two-decimal text, exactly as a sale carries its price, and
// never as a float; the frozen minimum, the subtotal, the number, the branch and the actor are
// not part of the body at all.
func proformaLine(d *json.Decoder) (proformas.LineInput, error) {
	var line proformas.LineInput
	if !transferDelimiter(d, '{') {
		return line, proformas.ErrInvalid
	}
	seen := map[string]bool{}
	for d.More() {
		key, err := transferString(d)
		if err != nil || seen[key] {
			return proformas.LineInput{}, proformas.ErrInvalid
		}
		seen[key] = true
		switch key {
		case "catalog_entry_id":
			line.CatalogEntryID, err = branchPriceNumber(d, proformaMaxEntryID)
		case "quantity":
			line.Quantity, err = branchPriceNumber(d, proformas.MaxQuantity)
		case "unit_price":
			var amount proformas.Money
			amount, err = saleMoney(d)
			if err == nil {
				// The domain states its own arithmetic in integer cents, so the canonical text
				// crosses the boundary here and nowhere else.
				cents, ok := saleCents(amount)
				if !ok {
					err = proformas.ErrInvalid
				}
				line.UnitPriceCents = cents
			}
		default:
			return proformas.LineInput{}, proformas.ErrInvalid
		}
		if err != nil {
			return proformas.LineInput{}, proformas.ErrInvalid
		}
	}
	if !seen["catalog_entry_id"] || !seen["quantity"] || !seen["unit_price"] ||
		len(seen) != 3 || !transferDelimiter(d, '}') {
		return proformas.LineInput{}, proformas.ErrInvalid
	}
	return line, nil
}

// proformaLines reads the quoted lines: one to MaxLines lines, each entry exactly once, so a
// document that repeats an entry is refused before any database work.
func proformaLines(d *json.Decoder) ([]proformas.LineInput, error) {
	if !transferDelimiter(d, '[') {
		return nil, proformas.ErrInvalid
	}
	lines := make([]proformas.LineInput, 0, 4)
	seen := make(map[int64]bool, 4)
	for d.More() {
		if len(lines) >= proformas.MaxLines {
			return nil, proformas.ErrInvalid
		}
		line, err := proformaLine(d)
		if err != nil || seen[line.CatalogEntryID] {
			return nil, proformas.ErrInvalid
		}
		seen[line.CatalogEntryID] = true
		lines = append(lines, line)
	}
	if len(lines) == 0 || !transferDelimiter(d, ']') {
		return nil, proformas.ErrInvalid
	}
	return lines, nil
}

// decodeProforma reads tokens rather than structs: exact names, presence, types and duplicate
// keys (including escaped-equivalent keys) are enforced at every object level, and the terminal
// EOF rejects trailing input. The number, the origin, the quoted branch of a clerk, the frozen
// minimum, the subtotal, the total, the status and the actor are never part of the body: the
// session and the database own them.
func decodeProforma(r *http.Request) (proformas.CreateInput, error) {
	var in proformas.CreateInput
	body, err := proformaJSONBody(r)
	if err != nil {
		return in, proformas.ErrInvalid
	}
	d := json.NewDecoder(bytes.NewReader(body))
	d.UseNumber()
	if !transferDelimiter(d, '{') {
		return in, proformas.ErrInvalid
	}
	seen := map[string]bool{}
	for d.More() {
		key, err := transferString(d)
		if err != nil || seen[key] {
			return proformas.CreateInput{}, proformas.ErrInvalid
		}
		seen[key] = true
		switch key {
		// The quoted branch is optional and only the warehouse names it: a clerk quotes its own
		// branch and a warehouse administrator quotes the branch it names, and the store is the
		// authority for both.
		case "branch_id":
			in.QuotedBranchLocationID, err = branchPriceNumber(d, math.MaxInt16)
		// The absent validity is the fifteen days the domain defaults to; a stated one is a
		// canonical integer inside its own bounds, never a document without an expiry.
		case "valid_days":
			var days int64
			days, err = branchPriceNumber(d, proformas.MaxValidDays)
			in.ValidDays = int(days)
		case "customer":
			in.Customer, err = proformaCustomer(d)
		case "lines":
			in.Lines, err = proformaLines(d)
		default:
			return proformas.CreateInput{}, proformas.ErrInvalid
		}
		if err != nil {
			return proformas.CreateInput{}, proformas.ErrInvalid
		}
	}
	// The client and the lines are mandatory; the branch and the validity are the two optional
	// keys, so a document with an unknown fourth key is refused here.
	if !seen["customer"] || !seen["lines"] || len(seen) > 4 || !transferDelimiter(d, '}') {
		return proformas.CreateInput{}, proformas.ErrInvalid
	}
	if _, err := d.Token(); err != io.EOF {
		return proformas.CreateInput{}, proformas.ErrInvalid
	}
	// The client and the lines are revalidated by the store with the authenticated identity, so
	// nothing below derives authority from JSON.
	return in, nil
}

// decodeProformaVoid reads the annulment of one quote: the motive, which the operator must
// write, and an optional note. Nothing else is writable, so the annulled document's prices,
// client and money are never in the body.
func decodeProformaVoid(r *http.Request) (proformas.VoidInput, error) {
	var in proformas.VoidInput
	body, err := proformaJSONBody(r)
	if err != nil {
		return in, proformas.ErrInvalid
	}
	d := json.NewDecoder(bytes.NewReader(body))
	d.UseNumber()
	if !transferDelimiter(d, '{') {
		return in, proformas.ErrInvalid
	}
	seen := map[string]bool{}
	for d.More() {
		key, err := transferString(d)
		if err != nil || seen[key] {
			return proformas.VoidInput{}, proformas.ErrInvalid
		}
		seen[key] = true
		switch key {
		case "motive":
			in.Motive, err = transferString(d)
		case "note":
			in.Note, err = transferString(d)
		default:
			return proformas.VoidInput{}, proformas.ErrInvalid
		}
		if err != nil {
			return proformas.VoidInput{}, proformas.ErrInvalid
		}
	}
	if !seen["motive"] || len(seen) > 2 || !transferDelimiter(d, '}') {
		return proformas.VoidInput{}, proformas.ErrInvalid
	}
	if _, err := d.Token(); err != io.EOF {
		return proformas.VoidInput{}, proformas.ErrInvalid
	}
	return in, nil
}

// proformaListQuery reads the history query: the state, the quoted branch, the literal search,
// the page and the page size, each exactly once. Order is irrelevant; duplicates, empty values,
// unknown keys and encoding aliases are rejections, never defaults. The numeric parameters stay
// canonical on their raw spelling while the free text is percent-decoded once.
func proformaListQuery(raw string) (proformas.ListQuery, error) {
	query := proformas.ListQuery{Page: 1, PageSize: proformas.DefaultPageSize}
	values, err := stockAdjustmentQueryValues(raw)
	if err != nil {
		return query, proformas.ErrInvalid
	}
	for key, value := range values {
		switch key {
		case "status":
			query.Status = value.decoded
		case "branch":
			n, err := canonicalAdjustmentInteger(value.raw, math.MaxInt16)
			if err != nil {
				return query, proformas.ErrInvalid
			}
			query.QuotedBranchLocationID = n
		case "search":
			if len(value.decoded) > proformaMaxSearch {
				return query, proformas.ErrInvalid
			}
			query.Search = value.decoded
		case "page":
			n, err := canonicalAdjustmentInteger(value.raw, proformas.MaxPage)
			if err != nil {
				return query, proformas.ErrInvalid
			}
			query.Page = int(n)
		case "page_size":
			n, err := canonicalAdjustmentInteger(value.raw, proformaMaxPageSize)
			if err != nil {
				return query, proformas.ErrInvalid
			}
			query.PageSize = int(n)
		default:
			return query, proformas.ErrInvalid
		}
	}
	// The store's own query contract is the final word: only the two states and the frozen page
	// sizes are admitted, so an unknown state never becomes a SQL parameter.
	if !proformas.ValidListQuery(query) {
		return query, proformas.ErrInvalid
	}
	return query, nil
}

// proformaCatalogQuery reads the catalogue query: the quoted branch, the literal search, the kind,
// the brand, the capacity, the polarity, the page and the page size, each exactly once. The
// branch is read here and scoped there: the store gives a clerk its own branch whatever the
// query says, and the warehouse names the branch it quotes. The capacity is a catalogue decimal,
// so a value the catalogue cannot hold never becomes one either.
func proformaCatalogQuery(raw string) (int64, proformas.CatalogQuery, error) {
	query := proformas.CatalogQuery{Page: 1, PageSize: proformas.DefaultPageSize}
	branch := int64(0)
	values, err := stockAdjustmentQueryValues(raw)
	if err != nil {
		return 0, query, proformas.ErrInvalid
	}
	for key, value := range values {
		switch key {
		case "branch":
			n, err := canonicalAdjustmentInteger(value.raw, math.MaxInt16)
			if err != nil {
				return 0, query, proformas.ErrInvalid
			}
			branch = n
		case "search":
			if len(value.decoded) > proformaMaxSearch {
				return 0, query, proformas.ErrInvalid
			}
			query.Search = value.decoded
		case "kind":
			query.Kind = catalog.Kind(value.decoded)
		case "brand":
			if len(value.decoded) > proformaMaxSearch {
				return 0, query, proformas.ErrInvalid
			}
			query.Brand = value.decoded
		case "capacity":
			capacity, err := catalog.ParseDecimal(value.decoded)
			if err != nil {
				return 0, query, proformas.ErrInvalid
			}
			query.Capacity = capacity
		case "polarity":
			query.Polarity = value.decoded
		case "page":
			n, err := canonicalAdjustmentInteger(value.raw, proformas.MaxPage)
			if err != nil {
				return 0, query, proformas.ErrInvalid
			}
			query.Page = int(n)
		case "page_size":
			n, err := canonicalAdjustmentInteger(value.raw, proformaMaxPageSize)
			if err != nil {
				return 0, query, proformas.ErrInvalid
			}
			query.PageSize = int(n)
		default:
			return 0, query, proformas.ErrInvalid
		}
	}
	// The store's own query contract is the final word on the page, the search, the filters, so
	// an impossible page size, brand or polarity never becomes a SQL parameter.
	if !proformas.ValidCatalogQuery(query) {
		return 0, query, proformas.ErrInvalid
	}
	return branch, query, nil
}

// proformaCustomerDTO is the client the paper prints, exactly as it was persisted.
type proformaCustomerDTO struct {
	Name     string `json:"name"`
	Phone    string `json:"phone"`
	Document string `json:"document"`
}

// proformaLineDTO is one persisted line: the catalogue entry it quotes, its kind, its name and
// detail, the quantity, the charged price, the minimum frozen at issue and the derived
// subtotal. A battery and an other product share this shape, because a quote prices an entry
// and never a polarity or a serial.
type proformaLineDTO struct {
	Ordinal        int          `json:"ordinal"`
	CatalogEntryID int64        `json:"catalog_entry_id"`
	Kind           catalog.Kind `json:"kind"`
	Name           string       `json:"name"`
	Detail         string       `json:"detail"`
	Quantity       int64        `json:"quantity"`
	UnitPrice      string       `json:"unit_price"`
	MinPrice       string       `json:"min_price"`
	Subtotal       string       `json:"subtotal"`
}

// proformaDTO is one quote document: the origin that issued it and owns its number, the branch
// whose prices it prints, when it was issued and until when it is valid, the client, the money
// of the document, its state with the whole annulment when it has one, and its lines.
type proformaDTO struct {
	ID                     int64               `json:"id"`
	Number                 string              `json:"number"`
	OriginLocationID       int64               `json:"origin_location_id"`
	OriginName             string              `json:"origin_name"`
	QuotedBranchLocationID int64               `json:"quoted_branch_location_id"`
	QuotedBranchName       string              `json:"quoted_branch_name"`
	IssuedAt               string              `json:"issued_at"`
	ValidDays              int                 `json:"valid_days"`
	ValidUntil             string              `json:"valid_until"`
	Customer               proformaCustomerDTO `json:"customer"`
	Total                  string              `json:"total"`
	Status                 string              `json:"status"`
	VoidMotive             string              `json:"void_motive"`
	VoidNote               string              `json:"void_note"`
	VoidedAt               *string             `json:"voided_at"`
	VoidedByAccountID      *int64              `json:"voided_by_account_id"`
	CreatedByAccountID     int64               `json:"created_by_account_id"`
	CreatedAt              string              `json:"created_at"`
	Lines                  []proformaLineDTO   `json:"lines"`
}

// proformaIssuedDTO is the frozen answer of the write route: the document under its own key,
// exactly like the point of sale answers the sale it states.
type proformaIssuedDTO struct {
	Proforma proformaDTO `json:"proforma"`
}

// proformaSummaryDTO is one row of the history: the header, the branch whose prices the quote
// prints, its client and its money, its state with the annulment motive and how many lines the
// document holds. A summary never unfolds the document.
type proformaSummaryDTO struct {
	ID                     int64  `json:"id"`
	Number                 string `json:"number"`
	OriginLocationID       int64  `json:"origin_location_id"`
	OriginName             string `json:"origin_name"`
	QuotedBranchLocationID int64  `json:"quoted_branch_location_id"`
	QuotedBranchName       string `json:"quoted_branch_name"`
	CustomerName           string `json:"customer_name"`
	Total                  string `json:"total"`
	Status                 string `json:"status"`
	VoidMotive             string `json:"void_motive"`
	IssuedAt               string `json:"issued_at"`
	ValidUntil             string `json:"valid_until"`
	Lines                  int    `json:"lines"`
}

// proformaPageDTO is one newest-first page of the history plus the total the same filter
// counted.
type proformaPageDTO struct {
	Page      int                  `json:"page"`
	PageSize  int                  `json:"page_size"`
	Total     int64                `json:"total"`
	Proformas []proformaSummaryDTO `json:"proformas"`
}

// proformaCatalogItemDTO is one entry of the catalogue of the quoted branch: its identity, the
// branch's price pair and whether that branch holds a pair at all, plus how much of it the branch
// has free right now. An entry without a price row in that branch is a row too -- `priced` is
// false and both amounts are JSON null, and it keeps its availability, because an unpriced
// product still has stock -- and the screen shows it with its action disabled instead of hiding
// it.
type proformaCatalogItemDTO struct {
	CatalogEntryID int64        `json:"catalog_entry_id"`
	Kind           catalog.Kind `json:"kind"`
	Name           string       `json:"name"`
	Detail         string       `json:"detail"`
	// Brand, Capacity and Polarities are the additive option fields of the catalogue filters: a
	// battery carries its exact brand, canonical capacity decimal and the sorted polarity codes
	// its variants hold; an other product carries the empty brand, null capacity and empty array.
	Brand          string   `json:"brand"`
	Capacity       *string  `json:"capacity_ah"`
	Polarities     []string `json:"polarities"`
	Priced         bool     `json:"priced"`
	SuggestedPrice *string  `json:"suggested_price"`
	MinPrice       *string  `json:"min_price"`
	// Available is how much of the entry the quoted branch has free right now, summed over its
	// variants. It is informational only: the screen says "sin stock hoy, igual se puede
	// cotizar" and this number is what it reads, but nothing is reserved by publishing it.
	Available int64 `json:"available"`
}

// proformaCatalogCountsDTO is the per-kind counter of the whole catalogue under the same search
// as the rows, ignoring the kind filter and the page so the tabs answer the current search.
type proformaCatalogCountsDTO struct {
	Battery int64 `json:"battery"`
	Other   int64 `json:"other"`
}

// proformaCatalogPageDTO is one page of the catalogue plus the total the same filter counted and
// the per-kind counters of the whole catalogue under the search.
type proformaCatalogPageDTO struct {
	Page     int                      `json:"page"`
	PageSize int                      `json:"page_size"`
	Total    int64                    `json:"total"`
	Counts   proformaCatalogCountsDTO `json:"counts"`
	Items    []proformaCatalogItemDTO `json:"items"`
}

// proformaCatalogRecord admits only a complete catalogue page: the published page fits inside
// the reported total, the rows are the entries of the branch in ascending order, and every row
// is either a priced pair or no pair at all. A row that says it is priced without an amount, or
// carries an amount without saying so, is not what this contract wrote.
func proformaCatalogRecord(page proformas.CatalogPage) (proformaCatalogPageDTO, error) {
	unavailable := func() (proformaCatalogPageDTO, error) {
		return proformaCatalogPageDTO{}, proformas.ErrUnavailable
	}
	if page.Page < 1 || page.Page > proformas.MaxPage ||
		(page.PageSize != 10 && page.PageSize != proformas.DefaultPageSize &&
			page.PageSize != 50 && page.PageSize != proformas.CatalogMaxPageSize) ||
		page.Total < 0 || page.BatteryCount < 0 || page.OtherCount < 0 ||
		page.BatteryCount > math.MaxInt64-page.OtherCount ||
		page.Total > page.BatteryCount+page.OtherCount ||
		len(page.Items) > page.PageSize ||
		// A page beyond the last one is legitimately empty; a page with rows must still fit
		// inside the reported total.
		(len(page.Items) > 0 &&
			int64(page.Page-1)*int64(page.PageSize)+int64(len(page.Items)) > page.Total) {
		return unavailable()
	}
	items := make([]proformaCatalogItemDTO, 0, len(page.Items))
	previous := int64(0)
	for _, item := range page.Items {
		if item.CatalogEntryID < 1 || item.CatalogEntryID > proformaMaxEntryID ||
			item.CatalogEntryID <= previous ||
			(item.Kind != catalog.BatteryKind && item.Kind != catalog.OtherKind) ||
			!proformaText(item.Name) || item.Name == "" || !proformaText(item.Detail) ||
			item.Detail == "" || !proformaText(item.Brand) ||
			!proformaPolarities(item.Polarities, item.Kind == catalog.BatteryKind) ||
			// The availability is a count of pieces the branch has free: a negative one is not a
			// shelf this installation can hold, so the page is not published at all.
			item.Available < 0 {
			return unavailable()
		}
		previous = item.CatalogEntryID
		record := proformaCatalogItemDTO{CatalogEntryID: item.CatalogEntryID, Kind: item.Kind,
			Name: item.Name, Detail: item.Detail, Brand: item.Brand, Priced: item.Priced,
			Available: item.Available}
		switch item.Kind {
		case catalog.BatteryKind:
			if item.Brand == "" || item.Capacity == "" {
				return unavailable()
			}
			capacity, err := catalog.ParseDecimal(string(item.Capacity))
			if err != nil || capacity != item.Capacity {
				return unavailable()
			}
			text := string(item.Capacity)
			record.Capacity = &text
			record.Polarities = append([]string{}, item.Polarities...)
		case catalog.OtherKind:
			if item.Brand != "" || item.Capacity != "" || len(item.Polarities) != 0 {
				return unavailable()
			}
			record.Polarities = []string{}
		}
		if item.Priced {
			suggested, suggestedOK := proformaMoneyText(item.SuggestedPriceCents)
			minimum, minOK := proformaMoneyText(item.MinPriceCents)
			if !suggestedOK || !minOK || item.SuggestedPriceCents < item.MinPriceCents {
				return unavailable()
			}
			record.SuggestedPrice, record.MinPrice = &suggested, &minimum
		} else if item.SuggestedPriceCents != 0 || item.MinPriceCents != 0 {
			return unavailable()
		}
		items = append(items, record)
	}
	return proformaCatalogPageDTO{Page: page.Page, PageSize: page.PageSize, Total: page.Total,
		Counts: proformaCatalogCountsDTO{Battery: page.BatteryCount, Other: page.OtherCount},
		Items:  items}, nil
}

// proformaPolarities admits the sorted, unique L/R polarities an entry holds: a battery carries
// at least one and an other product carries none.
func proformaPolarities(codes []string, battery bool) bool {
	if !battery {
		return len(codes) == 0
	}
	if len(codes) == 0 || len(codes) > 2 {
		return false
	}
	for i, code := range codes {
		if code != string(catalog.Left) && code != string(catalog.Right) {
			return false
		}
		if i > 0 && code <= codes[i-1] {
			return false
		}
	}
	return true
}

// proformaMoneyText renders integer cents as the canonical two-decimal text this contract
// publishes, refusing anything that is not a positive amount of the document. An amount that
// would not round-trip is never written to a response.
func proformaMoneyText(cents int64) (string, bool) {
	if cents < 1 || cents > proformas.MaxCents {
		return "", false
	}
	fraction := cents % 100
	text := strconv.FormatInt(cents/100, 10) + "." +
		string([]byte{byte('0' + fraction/10), byte('0' + fraction%10)})
	canonical, err := pricing.ParseMoney(text)
	if err != nil || string(canonical) != text {
		return "", false
	}
	return text, true
}

// proformaText admits catalogue and client text of this package: valid UTF-8 without a NUL.
func proformaText(value string) bool { return saleText(value) }

// proformaRecord admits only a complete persisted quote: the two locations, the database's own
// number and dates, the frozen floor and the exact arithmetic of the document. A document that
// does not add up, or that is not one of the two states of this contract, is never published.
func proformaRecord(document proformas.Proforma) (proformaDTO, error) {
	unavailable := func() (proformaDTO, error) { return proformaDTO{}, proformas.ErrUnavailable }
	if document.ID < 1 || document.Number == "" || document.OriginLocationID < 1 ||
		document.QuotedBranchLocationID < 2 || document.QuotedBranchLocationID > math.MaxInt16 ||
		document.IssuedAt.IsZero() || document.CreatedAt.IsZero() ||
		!document.ValidUntil.After(document.IssuedAt) ||
		document.ValidDays < proformas.MinValidDays || document.ValidDays > proformas.MaxValidDays ||
		!document.Status.Valid() || document.CreatedByAccountID < 1 ||
		!proformaText(document.OriginName) || document.OriginName == "" ||
		!proformaText(document.QuotedBranchName) || document.QuotedBranchName == "" ||
		!proformaText(document.Customer.Name) || document.Customer.Name == "" ||
		!proformaText(document.Customer.Phone) || !proformaText(document.Customer.Document) ||
		!proformaText(document.VoidMotive) || !proformaText(document.VoidNote) ||
		len(document.Lines) < 1 || len(document.Lines) > proformas.MaxLines {
		return unavailable()
	}
	// A live quote carries no annulment at all and an annulled one carries the whole of it, so
	// "annulled" is never a half-written state on the wire either.
	if (document.Status == proformas.StatusVoided) != (document.VoidedAt != nil) {
		return unavailable()
	}
	if (document.Status == proformas.StatusVoided) != (document.VoidedByAccountID > 0) ||
		(document.Status == proformas.StatusVoided) != (document.VoidMotive != "") {
		return unavailable()
	}
	total, ok := proformaMoneyText(document.TotalCents)
	if !ok {
		return unavailable()
	}
	lines := make([]proformaLineDTO, 0, len(document.Lines))
	var sum int64
	for i, line := range document.Lines {
		unit, unitOK := proformaMoneyText(line.UnitPriceCents)
		minimum, minOK := proformaMoneyText(line.MinPriceCents)
		subtotal, subtotalOK := proformaMoneyText(line.SubtotalCents)
		expected, err := proformas.LineTotal(line.UnitPriceCents, line.Quantity)
		if line.Ordinal != i+1 || line.CatalogEntryID < 1 || line.CatalogEntryID > proformaMaxEntryID ||
			line.Kind != catalog.BatteryKind && line.Kind != catalog.OtherKind ||
			!proformaText(line.Name) || line.Name == "" || !proformaText(line.Detail) ||
			line.Quantity < 1 || line.Quantity > proformas.MaxQuantity ||
			!unitOK || !minOK || !subtotalOK || line.UnitPriceCents < line.MinPriceCents ||
			err != nil || expected != line.SubtotalCents || sum > proformas.MaxCents-line.SubtotalCents {
			return unavailable()
		}
		sum += line.SubtotalCents
		lines = append(lines, proformaLineDTO{
			Ordinal:        line.Ordinal,
			CatalogEntryID: line.CatalogEntryID,
			Kind:           line.Kind,
			Name:           line.Name,
			Detail:         line.Detail,
			Quantity:       line.Quantity,
			UnitPrice:      unit,
			MinPrice:       minimum,
			Subtotal:       subtotal,
		})
	}
	// The total of the document is the money of its lines, exactly as the database judged it at
	// commit, so a document that does not add up is not what this contract wrote.
	if sum != document.TotalCents {
		return unavailable()
	}
	record := proformaDTO{
		ID:                     document.ID,
		Number:                 document.Number,
		OriginLocationID:       document.OriginLocationID,
		OriginName:             document.OriginName,
		QuotedBranchLocationID: document.QuotedBranchLocationID,
		QuotedBranchName:       document.QuotedBranchName,
		IssuedAt:               document.IssuedAt.UTC().Format(time.RFC3339),
		ValidDays:              document.ValidDays,
		ValidUntil:             document.ValidUntil.UTC().Format(time.RFC3339),
		Customer: proformaCustomerDTO{Name: document.Customer.Name, Phone: document.Customer.Phone,
			Document: document.Customer.Document},
		Total:              total,
		Status:             string(document.Status),
		VoidMotive:         document.VoidMotive,
		VoidNote:           document.VoidNote,
		CreatedByAccountID: document.CreatedByAccountID,
		CreatedAt:          document.CreatedAt.UTC().Format(time.RFC3339),
		Lines:              lines,
	}
	// The annulment is published only when the document has one, and never as an invented zero.
	if document.VoidedAt != nil {
		voided := document.VoidedAt.UTC().Format(time.RFC3339)
		actor := document.VoidedByAccountID
		record.VoidedAt, record.VoidedByAccountID = &voided, &actor
	}
	return record, nil
}

// proformaPageRecord admits only a complete history page: the page fits inside the reported
// total, the rows are newest first and every row is a legible document header.
func proformaPageRecord(page proformas.Page) (proformaPageDTO, error) {
	unavailable := func() (proformaPageDTO, error) { return proformaPageDTO{}, proformas.ErrUnavailable }
	if !proformas.ValidPage(page.Page, page.PageSize) || page.Total < 0 ||
		len(page.Proformas) > page.PageSize ||
		// A page beyond the last one is legitimately empty; a page with rows must still fit
		// inside the reported total.
		(len(page.Proformas) > 0 &&
			int64(page.Page-1)*int64(page.PageSize)+int64(len(page.Proformas)) > page.Total) {
		return unavailable()
	}
	rows := make([]proformaSummaryDTO, 0, len(page.Proformas))
	previous := int64(math.MaxInt64)
	for _, summary := range page.Proformas {
		total, ok := proformaMoneyText(summary.TotalCents)
		if summary.ID < 1 || summary.ID >= previous || summary.Number == "" ||
			summary.OriginLocationID < 1 || summary.QuotedBranchLocationID < 2 ||
			summary.QuotedBranchLocationID > math.MaxInt16 ||
			!proformaText(summary.OriginName) || summary.OriginName == "" ||
			!proformaText(summary.QuotedBranchName) || summary.QuotedBranchName == "" ||
			!proformaText(summary.CustomerName) || summary.CustomerName == "" ||
			!proformaText(summary.VoidMotive) || !ok || !summary.Status.Valid() ||
			summary.IssuedAt.IsZero() || !summary.ValidUntil.After(summary.IssuedAt) ||
			summary.Lines < 1 || summary.Lines > proformas.MaxLines ||
			// An annulled row states its motive and a live one states none of it.
			(summary.Status == proformas.StatusVoided) != (summary.VoidMotive != "") {
			return unavailable()
		}
		previous = summary.ID
		rows = append(rows, proformaSummaryDTO{
			ID:                     summary.ID,
			Number:                 summary.Number,
			OriginLocationID:       summary.OriginLocationID,
			OriginName:             summary.OriginName,
			QuotedBranchLocationID: summary.QuotedBranchLocationID,
			QuotedBranchName:       summary.QuotedBranchName,
			CustomerName:           summary.CustomerName,
			Total:                  total,
			Status:                 string(summary.Status),
			VoidMotive:             summary.VoidMotive,
			IssuedAt:               summary.IssuedAt.UTC().Format(time.RFC3339),
			ValidUntil:             summary.ValidUntil.UTC().Format(time.RFC3339),
			Lines:                  summary.Lines,
		})
	}
	return proformaPageDTO{Page: page.Page, PageSize: page.PageSize, Total: page.Total,
		Proformas: rows}, nil
}

// proformaLineKind maps the catalogue kind of a quoted line onto the words the paper prints.
func proformaLineKind(kind catalog.Kind) (proforma.LineKind, bool) {
	switch kind {
	case catalog.BatteryKind:
		return proforma.BatteryLine, true
	case catalog.OtherKind:
		return proforma.OtherLine, true
	}
	return "", false
}

// proformaSheetDocument maps one persisted quote onto the printable Carta sheet. Every text and
// every amount arrives from the stored document and is printed as persisted, so the paper never
// recalculates a price, a subtotal or a total. The sheet names the branch whose prices it prints
// -- the warehouse never quotes itself -- and a branch has a name and nothing else in this
// system, so the header carries the branch name alone (S9).
func proformaSheetDocument(document proformas.Proforma, userName string) (proforma.Document, error) {
	record, err := proformaRecord(document)
	if err != nil {
		return proforma.Document{}, err
	}
	lines := make([]proforma.Line, 0, len(document.Lines))
	for i, line := range document.Lines {
		unit, unitOK := proformaMoneyText(line.UnitPriceCents)
		subtotal, subtotalOK := proformaMoneyText(line.SubtotalCents)
		kind, kindOK := proformaLineKind(line.Kind)
		if !unitOK || !subtotalOK || !kindOK || line.Ordinal != record.Lines[i].Ordinal {
			return proforma.Document{}, proformas.ErrUnavailable
		}
		lines = append(lines, proforma.Line{
			Quantity:    int(line.Quantity),
			ProductName: line.Name,
			Kind:        kind,
			Detail:      line.Detail,
			UnitPrice:   proforma.Money(unit),
			Subtotal:    proforma.Money(subtotal),
		})
	}
	return proforma.Document{
		Number:     record.Number,
		BranchName: record.QuotedBranchName,
		// S8: the resolved name of the account that issued the quote. The empty string is the
		// account that no longer resolves, and the paper draws no user line for it.
		UserName:   userName,
		IssuedAt:   document.IssuedAt.UTC(),
		ValidUntil: document.ValidUntil.UTC(),
		Customer: proforma.Customer{Name: record.Customer.Name, Phone: record.Customer.Phone,
			Document: record.Customer.Document},
		Lines: lines,
		Total: proforma.Money(record.Total),
	}, nil
}

// proformaFilename is the stable download name of one quote: the number the database allocated,
// ASCII only, so a client saves the document it is looking at and two quotes never share a file
// name. A number that is not the frozen format cannot name a file, so it fails closed.
func proformaFilename(number string) (string, bool) {
	if number == "" || len(number) > 32 {
		return "", false
	}
	for i := 0; i < len(number); i++ {
		ch := number[i]
		if (ch < '0' || ch > '9') && ch != '-' && (ch < 'A' || ch > 'Z') {
			return "", false
		}
	}
	return "proforma-" + number + ".pdf", true
}

// proformas serves the quote collection: the newest-first history the session may see and the
// issue of one immutable document. Only the two authorities of this domain are admitted, every
// mutation carries the usual same-origin guards, and the store is the final authority for the
// origin, the quoted branch, the floor and the document number.
func (a *API) proformas(store *proformas.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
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
			query, err := proformaListQuery(r.URL.RawQuery)
			if err != nil {
				proformaFailure(w, err)
				return
			}
			// The scope of the history is the session's own: the query filters the quoted branch
			// and never widens what the actor may read.
			page, err := store.List(r.Context(), actor, query)
			if err != nil {
				proformaFailure(w, err)
				return
			}
			record, err := proformaPageRecord(page)
			if err != nil {
				proformaFailure(w, err)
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
		in, err := decodeProforma(r)
		if err != nil {
			proformaFailure(w, err)
			return
		}
		created, err := store.Create(r.Context(), actor, in)
		if err != nil {
			proformaFailure(w, err)
			return
		}
		record, err := proformaRecord(created)
		if err != nil {
			proformaFailure(w, err)
			return
		}
		respond(w, 201, proformaIssuedDTO{Proforma: record})
	}
}

// proformaDetail serves the per-document read: the header, the client and every line with its
// frozen unit and minimum price, its subtotal and the total of the document. Only a canonical
// positive id reaches the lookup, a quote of another origin is not found, and a query string is
// a framing error rather than a silently ignored parameter.
func (a *API) proformaDetail(store *proformas.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !method(w, r, http.MethodGet) {
			return
		}
		actor, ok := a.inventoryIdentity(w, r)
		if !ok {
			return
		}
		if r.URL.RawQuery != "" || r.URL.ForceQuery {
			failure(w, 400, "invalid_request")
			return
		}
		// A segment that is not a canonical positive id is not a document path at all, so it is
		// not found exactly like an unknown document.
		id, err := canonicalAdjustmentInteger(r.PathValue("id"), math.MaxInt64)
		if err != nil {
			failure(w, 404, "not_found")
			return
		}
		document, err := store.Read(r.Context(), actor, id)
		if err != nil {
			proformaFailure(w, err)
			return
		}
		record, err := proformaRecord(document)
		if err != nil {
			proformaFailure(w, err)
			return
		}
		respond(w, 200, record)
	}
}

// proformaVoid annuls one quote, keeping the document and its lines visible as annulled with
// the motive the operator stated. The target is in the path and the motive in the body; nothing
// else is writable, because an issued quote keeps its prices, its client and its money. The
// guards are the mutation guards of the collection, and an impossible target is not found.
func (a *API) proformaVoid(store *proformas.Store) http.HandlerFunc {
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
		id, err := canonicalAdjustmentInteger(r.PathValue("id"), math.MaxInt64)
		if err != nil {
			failure(w, 404, "not_found")
			return
		}
		in, err := decodeProformaVoid(r)
		if err != nil {
			proformaFailure(w, err)
			return
		}
		voided, err := store.Void(r.Context(), actor, id, in)
		if err != nil {
			proformaFailure(w, err)
			return
		}
		record, err := proformaRecord(voided)
		if err != nil {
			proformaFailure(w, err)
			return
		}
		respond(w, 200, proformaIssuedDTO{Proforma: record})
	}
}

// proformaSheet serves the rendered Carta of one quote as a download with the one read the paper
// needs to name the account that issued it (S8): the API's own auth service, which owns
// `auth_accounts` and therefore owns the SQL that names an account. A caller that mounts this
// route without a service still gets the quote; it prints no user line, which is what the resolver
// being absent already means.
func (a *API) proformaSheet(store *proformas.Store) http.HandlerFunc {
	return a.proformaSheetWith(store, a.issuingAccount())
}

// proformaSheetWith is proformaSheet with the one read the paper needs to name the account that
// issued the quote (S8). The resolver is passed in rather than read from the API, because this
// package owns no database handle and no SQL and every store it uses is handed to it by the
// vertical that owns it -- the same seam the warranty certificate mounts.
//
// A nil resolver is a paper that prints no user line, which is exactly what an account that no
// longer exists prints: the quote never invents a person.
func (a *API) proformaSheetWith(store *proformas.Store, name AccountName) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !method(w, r, http.MethodGet) {
			return
		}
		actor, ok := a.inventoryIdentity(w, r)
		if !ok {
			return
		}
		if r.URL.RawQuery != "" || r.URL.ForceQuery {
			failure(w, 400, "invalid_request")
			return
		}
		id, err := canonicalAdjustmentInteger(r.PathValue("id"), math.MaxInt64)
		if err != nil {
			failure(w, 404, "not_found")
			return
		}
		document, err := store.Read(r.Context(), actor, id)
		if err != nil {
			proformaFailure(w, err)
			return
		}
		filename, ok := proformaFilename(document.Number)
		if !ok {
			failure(w, 503, "service_unavailable")
			return
		}
		sheet, err := proformaSheetDocument(document, proformaUserName(r.Context(), name, document.CreatedByAccountID))
		if err != nil {
			proformaFailure(w, err)
			return
		}
		pdf, err := proforma.Render(sheet)
		if err != nil {
			failure(w, 503, "service_unavailable")
			return
		}
		w.Header().Set("Content-Type", "application/pdf")
		w.Header().Set("Content-Disposition", `attachment; filename="`+filename+`"`)
		w.Header().Set("Content-Length", strconv.Itoa(len(pdf)))
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(pdf)
	}
}

// proformaUserName resolves the account that issued the quote to the name the paper prints, once per
// document (S8). It is the same policy the certificate states, taken from the same read: the display
// name of the account with its username as the fallback, because an account created without a display
// name is legal in this product and must be named rather than printed blank.
//
// An account that no longer resolves, a resolver that is not mounted and a resolver failure all leave
// the line out. The quote, its prices and its client are persisted and are what the caller came for,
// so a quote that cannot name the clerk is still that quote and never a service failure; and it is
// never "No registrado" and never an invented string.
func proformaUserName(ctx context.Context, name AccountName, accountID int64) string {
	if name == nil || accountID < 1 {
		return ""
	}
	resolved, err := name.AccountName(ctx, accountID)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(resolved)
}

// proformaCatalog serves the sellable catalogue of the branch being quoted: every entry with the
// branch's suggested price and minimum, how much of it that branch has free right now, and the
// entries it holds no price for once, with `priced: false` and no amounts. The optional kind
// filter narrows the page and its total, while the per-kind counters keep answering the whole
// catalogue under the same search. The branch comes from the session and never from the query:
// a clerk reads its own branch whatever it names, and the warehouse must name the active branch
// it quotes because it keeps no list of its own. The availability is a read: no route refuses a
// quote for a zero, because a quote reserves nothing and quoting something the shelf is out of
// today is legitimate.
func (a *API) proformaCatalog(store *proformas.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !method(w, r, http.MethodGet) {
			return
		}
		actor, ok := a.inventoryIdentity(w, r)
		if !ok {
			return
		}
		// A bare separator is an ambiguous framing, not the default page.
		if r.URL.RawQuery == "" && r.URL.ForceQuery {
			failure(w, 400, "invalid_request")
			return
		}
		branch, query, err := proformaCatalogQuery(r.URL.RawQuery)
		if err != nil {
			proformaFailure(w, err)
			return
		}
		page, err := store.Catalog(r.Context(), actor, branch, query)
		if err != nil {
			proformaFailure(w, err)
			return
		}
		record, err := proformaCatalogRecord(page)
		if err != nil {
			proformaFailure(w, err)
			return
		}
		respond(w, 200, record)
	}
}
