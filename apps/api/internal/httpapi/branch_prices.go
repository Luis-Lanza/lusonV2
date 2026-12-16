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
	"luson/api/internal/pricing"
)

// branchPriceBodyLimit bounds decoding work well below any admitted payload: fifty
// branch ids and two amounts.
const branchPriceBodyLimit = 4 << 10

const (
	// branchPriceRoutePath is the single admitted path of this contract.
	branchPriceRoutePath = "/api/catalog/prices"
	// branchPriceMaxSearch is the free-text bound of the catalogue filters.
	branchPriceMaxSearch = 128
	// branchPriceMaxBranches is the block bound, restated here so an inadmissible
	// request never reaches the store.
	branchPriceMaxBranches = pricing.MaxBranches
)

// NewWithBranchPrices mounts the price vertical on a handler built by the stock entry
// factory: the branch price list and, beside it, the wholesale amount of one battery.
// The optional store keeps its own constructor untouched: without it the price routes stay
// unregistered, exactly like ingress on the legacy factories, and every other request is
// forwarded to the composed handler unchanged.
func NewWithBranchPrices(base http.Handler, service *auth.Service, cfg config.Auth, store *pricing.Store) (http.Handler, error) {
	if base == nil || service == nil || store == nil {
		return nil, pricing.ErrUnavailable
	}
	parsed, err := config.ParseAuth(config.LocalTrial, cfg.Origin, cfg.Listen, cfg.TLSCert, cfg.TLSKey)
	if err != nil || parsed != cfg {
		return nil, pricing.ErrUnavailable
	}
	api := &API{service, cfg}
	prices := api.branchPrices(store)
	wholesale := api.wholesalePrices(store)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if !catalogPricePath(r) {
			failure(w, 404, "not_found")
			return
		}
		if branchPricesRoute(r.URL.Path) {
			prices.ServeHTTP(w, r)
			return
		}
		if wholesalePricesRoute(r.URL.Path) {
			wholesale.ServeHTTP(w, r)
			return
		}
		base.ServeHTTP(w, r)
	}), nil
}

// catalogPricePath refuses ambiguous price paths before the handler can set its response
// headers, exactly like the ingress and adjustment routes: a doubled slash, a dot
// segment, a backslash, a NUL or an encoded alias is not_found, never a silent redirect to
// a different resource. Both price collections are guarded, because both are mounted by
// this wrapper.
func catalogPricePath(r *http.Request) bool {
	p := r.URL.Path
	if !priceCollectionPath(p) {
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

// priceCollectionPath reports whether this path belongs to one of the price collections of
// this wrapper. A path that merely shares the catalogue prefix is not one of them and it is
// forwarded untouched.
func priceCollectionPath(p string) bool {
	for _, base := range []string{branchPriceRoutePath, wholesalePriceRoutePath} {
		if p == base || strings.HasPrefix(p, base+"/") {
			return true
		}
	}
	return false
}

// branchPricesRoute reports whether this path belongs to the price contract. Any
// other path below the collection is an unknown route answered as JSON.
func branchPricesRoute(path string) bool {
	return path == branchPriceRoutePath || strings.HasPrefix(path, branchPriceRoutePath+"/")
}

// branchPriceFailure publishes the domain's own decision and nothing else. A retired
// branch carries the id the client must drop, so it is answered with that id beside
// the usual error code.
func branchPriceFailure(w http.ResponseWriter, err error) {
	var retired *pricing.RetiredBranch
	if errors.As(err, &retired) {
		respond(w, 400, map[string]any{"error": "retired_branch", "branch_id": retired.BranchID})
		return
	}
	switch {
	case errors.Is(err, pricing.ErrInvalid):
		failure(w, 400, "invalid_request")
	case errors.Is(err, pricing.ErrForbidden):
		failure(w, 403, "forbidden")
	default:
		failure(w, 503, "service_unavailable")
	}
}

// branchPriceNumber is the shared strict reader: decimal digits only, no sign, no
// padding, no fraction and a hard upper bound.
func branchPriceNumber(d *json.Decoder, max int64) (int64, error) {
	token, err := d.Token()
	if err != nil {
		return 0, pricing.ErrInvalid
	}
	number, ok := token.(json.Number)
	if !ok {
		return 0, pricing.ErrInvalid
	}
	return canonicalAdjustmentInteger(string(number), max)
}

// branchPriceBranchIDs reads the destination branches: one to fifty unique ids, each
// exactly once and never the warehouse.
func branchPriceBranchIDs(d *json.Decoder) ([]int64, error) {
	if !transferDelimiter(d, '[') {
		return nil, pricing.ErrInvalid
	}
	ids := make([]int64, 0, 4)
	seen := make(map[int64]bool, 4)
	for d.More() {
		if len(ids) >= branchPriceMaxBranches {
			return nil, pricing.ErrInvalid
		}
		id, err := branchPriceNumber(d, math.MaxInt16)
		if err != nil || seen[id] {
			return nil, pricing.ErrInvalid
		}
		seen[id] = true
		ids = append(ids, id)
	}
	if len(ids) == 0 || !transferDelimiter(d, ']') {
		return nil, pricing.ErrInvalid
	}
	return ids, nil
}

// decodeBranchPrices reads tokens rather than structs: exact names, presence, types
// and duplicate keys (including escaped-equivalent keys) are enforced at every object
// level, and the terminal EOF rejects trailing input. The actor is never part of the
// body, the value of the assignment is the battery (catalog_entry_id) and the amounts
// are canonical decimal strings, never JSON numbers.
func decodeBranchPrices(r *http.Request) (pricing.WriteInput, error) {
	var in pricing.WriteInput
	body, err := priceBody(r, branchPriceBodyLimit)
	if err != nil {
		return in, pricing.ErrInvalid
	}
	d := json.NewDecoder(bytes.NewReader(body))
	d.UseNumber()
	if !transferDelimiter(d, '{') {
		return in, pricing.ErrInvalid
	}
	seen := map[string]bool{}
	for d.More() {
		key, err := transferString(d)
		if err != nil || seen[key] {
			return pricing.WriteInput{}, pricing.ErrInvalid
		}
		seen[key] = true
		switch key {
		case "catalog_entry_id":
			in.CatalogEntryID, err = branchPriceNumber(d, math.MaxInt32)
		case "min_price":
			in.MinPrice, err = branchPriceMoney(d)
		case "suggested_price":
			in.SuggestedPrice, err = branchPriceMoney(d)
		case "branch_ids":
			in.BranchIDs, err = branchPriceBranchIDs(d)
		default:
			return pricing.WriteInput{}, pricing.ErrInvalid
		}
		if err != nil {
			return pricing.WriteInput{}, pricing.ErrInvalid
		}
	}
	if !seen["catalog_entry_id"] || !seen["min_price"] || !seen["suggested_price"] || !seen["branch_ids"] ||
		len(seen) > 4 || !transferDelimiter(d, '}') {
		return pricing.WriteInput{}, pricing.ErrInvalid
	}
	if _, err := d.Token(); err != io.EOF {
		return pricing.WriteInput{}, pricing.ErrInvalid
	}
	// The amounts and the pair of them are revalidated by the store with the
	// authenticated identity, so nothing below derives authority from JSON.
	return in, nil
}

// branchPriceMoney admits one amount in its canonical decimal text. More than two
// decimals, a negative or empty amount and a JSON number are all invalid.
func branchPriceMoney(d *json.Decoder) (pricing.Money, error) {
	text, err := transferString(d)
	if err != nil {
		return "", pricing.ErrInvalid
	}
	return pricing.ParseMoney(text)
}

// priceBody admits the one media framing of the price writes and returns their bounded
// body: exactly one application/json Content-Type with at most a UTF-8 charset, valid
// UTF-8 and no more than limit bytes. Both price collections are framed by this reader, so
// their writes cannot drift apart.
func priceBody(r *http.Request, limit int64) ([]byte, error) {
	if r == nil || r.Body == nil || len(r.Header.Values("Content-Type")) != 1 {
		return nil, pricing.ErrInvalid
	}
	contentType := r.Header.Get("Content-Type")
	media, params, err := mime.ParseMediaType(contentType)
	// MIME parsing collapses identical duplicate parameters and admits a trailing
	// separator; neither is an unambiguous framing here.
	if err != nil || media != "application/json" || len(params) > 1 || strings.Count(contentType, ";") != len(params) {
		return nil, pricing.ErrInvalid
	}
	for key, value := range params {
		if key != "charset" || !strings.EqualFold(value, "utf-8") {
			return nil, pricing.ErrInvalid
		}
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, limit+1))
	if err != nil || int64(len(body)) > limit || !utf8.Valid(body) {
		return nil, pricing.ErrInvalid
	}
	return body, nil
}

// branchPriceQuery reads the frozen read query: only the catalogue filters, the page
// and the page size, each exactly once. Order is irrelevant; duplicates, empty
// values, unknown keys and encoding aliases are rejections, never defaults. The
// numeric parameters stay canonical on their raw spelling while the free text is
// percent-decoded once.
func branchPriceQuery(raw string) (pricing.BranchQuery, error) {
	query := pricing.BranchQuery{Page: 1, PageSize: pricing.DefaultPageSize}
	values, err := stockAdjustmentQueryValues(raw)
	if err != nil {
		return query, pricing.ErrInvalid
	}
	for key, value := range values {
		switch key {
		case "search":
			if len(value.decoded) > branchPriceMaxSearch {
				return query, pricing.ErrInvalid
			}
			query.Search = value.decoded
		case "brand":
			if len(value.decoded) > branchPriceMaxSearch {
				return query, pricing.ErrInvalid
			}
			query.Brand = value.decoded
		case "capacity":
			capacity, err := catalog.ParseDecimal(value.decoded)
			if err != nil {
				return query, pricing.ErrInvalid
			}
			query.Capacity = capacity
		case "kind":
			// One page is one kind: the absent value is the battery listing every
			// caller already had, the two named kinds are the tabs, and the shared
			// three-state `all` is a malformed request here.
			switch value.decoded {
			case string(catalog.BatteryOnly):
				query.Kind = catalog.BatteryOnly
			case string(catalog.OtherOnly):
				query.Kind = catalog.OtherOnly
			default:
				return query, pricing.ErrInvalid
			}
		case "page":
			n, err := canonicalAdjustmentInteger(value.raw, pricing.MaxPage)
			if err != nil {
				return query, pricing.ErrInvalid
			}
			query.Page = int(n)
		case "page_size":
			n, err := canonicalAdjustmentInteger(value.raw, 100)
			if err != nil {
				return query, pricing.ErrInvalid
			}
			query.PageSize = int(n)
		default:
			return query, pricing.ErrInvalid
		}
	}
	if !pricing.ValidQuery(query) {
		return query, pricing.ErrInvalid
	}
	return query, nil
}

// branchPriceBranchDTO is one active branch of the matrix.
type branchPriceBranchDTO struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
}

// branchPriceDTO is one persisted pair: canonical amounts, the moment it was written
// and the account that wrote it.
type branchPriceDTO struct {
	BranchLocationID     int64  `json:"branch_location_id"`
	MinPrice             string `json:"min_price"`
	SuggestedPrice       string `json:"suggested_price"`
	UpdatedAt            string `json:"updated_at"`
	UpdatedByAccountID   int64  `json:"updated_by_account_id"`
	UpdatedByDisplayName string `json:"updated_by_display_name"`
}

// branchPriceRowDTO is one row of the union: a battery keeps the catalogue identity
// the client composes its label from, a product keeps the free name and the summary of
// its typed fields, and neither carries a field of the other kind. The prices array is
// identical for both kinds, because a price is a price of an entry, not of a kind.
// Every optional field is a pointer so a battery row still publishes `"cells":[]` for
// a battery without source cells.
type branchPriceRowDTO struct {
	Kind           catalog.Kind     `json:"kind"`
	CatalogEntryID int64            `json:"catalog_entry_id"`
	Brand          *string          `json:"brand,omitempty"`
	Model          *string          `json:"model,omitempty"`
	Capacity       *string          `json:"capacity_ah,omitempty"`
	Polarities     *[]string        `json:"polarities,omitempty"`
	Cells          *[]string        `json:"cells,omitempty"`
	Name           *string          `json:"name,omitempty"`
	Detail         *string          `json:"detail,omitempty"`
	Prices         []branchPriceDTO `json:"prices"`
}

// branchPriceMatrixDTO is the frozen read response: the active branches, one page of
// rows of the asked kind with their prices and the total of matching rows.
type branchPriceMatrixDTO struct {
	Branches []branchPriceBranchDTO `json:"branches"`
	Rows     []branchPriceRowDTO    `json:"rows"`
	Page     int                    `json:"page"`
	PageSize int                    `json:"page_size"`
	Total    int64                  `json:"total"`
}

// branchPriceWriteDTO is the frozen write response: the catalogue entry, how many
// pairs were written, the branches in ascending order and the canonical pair.
type branchPriceWriteDTO struct {
	CatalogEntryID int64   `json:"catalog_entry_id"`
	Written        int     `json:"written"`
	BranchIDs      []int64 `json:"branch_ids"`
	MinPrice       string  `json:"min_price"`
	SuggestedPrice string  `json:"suggested_price"`
}

// validBranchPriceText admits the optional display text of the matrix.
func validBranchPriceText(value string) bool {
	return utf8.ValidString(value) && !strings.ContainsRune(value, 0)
}

// canonicalBranchPrice admits only a canonical amount: the exact two-decimal text
// this domain persists, never a rounded or differently spelled value.
func canonicalBranchPrice(money pricing.Money) (pricing.Money, bool) {
	canonical, err := pricing.ParseMoney(string(money))
	if err != nil || string(canonical) != string(money) {
		return "", false
	}
	return canonical, true
}

// branchPriceRecord admits only a complete applied assignment.
func branchPriceRecord(result pricing.WriteResult) (branchPriceWriteDTO, error) {
	unavailable := func() (branchPriceWriteDTO, error) {
		return branchPriceWriteDTO{}, pricing.ErrUnavailable
	}
	min, ok := canonicalBranchPrice(result.MinPrice)
	if !ok {
		return unavailable()
	}
	suggested, ok := canonicalBranchPrice(result.SuggestedPrice)
	if !ok || !suggested.AtLeast(min) {
		return unavailable()
	}
	if result.CatalogEntryID < 1 || result.CatalogEntryID > math.MaxInt32 ||
		len(result.BranchIDs) < 1 || len(result.BranchIDs) > branchPriceMaxBranches {
		return unavailable()
	}
	branches := make([]int64, 0, len(result.BranchIDs))
	previous := int64(1)
	for _, id := range result.BranchIDs {
		if id <= previous || id > math.MaxInt16 {
			return unavailable()
		}
		previous = id
		branches = append(branches, id)
	}
	return branchPriceWriteDTO{
		CatalogEntryID: result.CatalogEntryID,
		Written:        len(branches),
		BranchIDs:      branches,
		MinPrice:       string(min),
		SuggestedPrice: string(suggested),
	}, nil
}

// branchPriceMatrixRecord admits only a complete matrix page: the branches it is read
// against, the identity of every row of the asked kind and the canonical pairs of the
// active branches. A row of one kind carrying a field of the other is a row this
// contract could not have produced, so it is never published partially.
func branchPriceMatrixRecord(matrix pricing.Matrix) (branchPriceMatrixDTO, error) {
	unavailable := func() (branchPriceMatrixDTO, error) {
		return branchPriceMatrixDTO{}, pricing.ErrUnavailable
	}
	if !pricing.ValidPage(matrix.Page, matrix.PageSize) || matrix.Total < 0 ||
		len(matrix.Rows) > matrix.PageSize ||
		// A page beyond the last one is legitimately empty; a page with rows must
		// still fit inside the reported total.
		(len(matrix.Rows) > 0 &&
			int64(matrix.Page-1)*int64(matrix.PageSize)+int64(len(matrix.Rows)) > matrix.Total) {
		return unavailable()
	}
	branches := make([]branchPriceBranchDTO, 0, len(matrix.Branches))
	active := make(map[int64]bool, len(matrix.Branches))
	previousBranch := int64(1)
	for _, item := range matrix.Branches {
		if item.ID <= previousBranch || !validBranchPriceText(item.Name) || item.Name == "" {
			return unavailable()
		}
		previousBranch = item.ID
		active[item.ID] = true
		branches = append(branches, branchPriceBranchDTO{ID: item.ID, Name: item.Name})
	}
	var previousEntry int64
	rows := make([]branchPriceRowDTO, 0, len(matrix.Rows))
	for _, item := range matrix.Rows {
		if item.CatalogEntryID < 1 || item.CatalogEntryID > math.MaxInt32 ||
			item.CatalogEntryID <= previousEntry {
			return unavailable()
		}
		prices := make([]branchPriceDTO, 0, len(item.Prices))
		var previousPrice int64
		for _, price := range item.Prices {
			min, ok := canonicalBranchPrice(price.MinPrice)
			if !ok {
				return unavailable()
			}
			suggested, ok := canonicalBranchPrice(price.SuggestedPrice)
			if !ok || !suggested.AtLeast(min) {
				return unavailable()
			}
			// A price belongs to a listed active branch, in ascending order and never
			// to the warehouse.
			if price.BranchLocationID <= previousPrice || !active[price.BranchLocationID] ||
				price.UpdatedAt.IsZero() || price.UpdatedByAccountID < 1 ||
				!validBranchPriceText(price.UpdatedByDisplayName) {
				return unavailable()
			}
			previousPrice = price.BranchLocationID
			prices = append(prices, branchPriceDTO{
				BranchLocationID:     price.BranchLocationID,
				MinPrice:             string(min),
				SuggestedPrice:       string(suggested),
				UpdatedAt:            price.UpdatedAt.UTC().Format(time.RFC3339),
				UpdatedByAccountID:   price.UpdatedByAccountID,
				UpdatedByDisplayName: price.UpdatedByDisplayName,
			})
		}
		record, err := branchPriceRow(item, prices)
		if err != nil {
			return unavailable()
		}
		previousEntry = item.CatalogEntryID
		rows = append(rows, record)
	}
	return branchPriceMatrixDTO{
		Branches: branches,
		Rows:     rows,
		Page:     matrix.Page,
		PageSize: matrix.PageSize,
		Total:    matrix.Total,
	}, nil
}

// branchPriceRow publishes one row of the union. A battery is its battery attributes
// and the polarities that exist for it; a product is the name and the detail the rest
// of the application already publishes. A row carrying a field of the other kind, or
// missing one of its own, is a payload this contract could not have produced.
func branchPriceRow(item pricing.Row, prices []branchPriceDTO) (branchPriceRowDTO, error) {
	row := branchPriceRowDTO{Kind: item.Kind, CatalogEntryID: item.CatalogEntryID, Prices: prices}
	switch item.Kind {
	case catalog.BatteryKind:
		// A battery row is its battery attributes and never a product name or detail.
		if item.Name != "" || item.Detail != "" {
			return branchPriceRowDTO{}, pricing.ErrUnavailable
		}
		attributes, err := batteryAttributesOf(item.Brand, item.Model, item.Capacity,
			item.Polarities, item.Cells)
		if err != nil {
			return branchPriceRowDTO{}, pricing.ErrUnavailable
		}
		brand, model, capacityText := attributes.Brand, attributes.Model, attributes.Capacity
		polarities, cells := attributes.Polarities, attributes.Cells
		row.Brand, row.Model, row.Capacity = &brand, &model, &capacityText
		row.Polarities, row.Cells = &polarities, &cells
	case catalog.OtherKind:
		// A product is its free name and the summary of its typed fields, and it
		// carries no battery attribute: a product with one is not a row this
		// catalogue could have produced.
		if !validBranchPriceText(item.Name) || item.Name == "" ||
			!validBranchPriceText(item.Detail) || item.Detail == "" ||
			item.Brand != "" || item.Model != "" || item.Capacity != "" ||
			len(item.Polarities) != 0 || len(item.Cells) != 0 {
			return branchPriceRowDTO{}, pricing.ErrUnavailable
		}
		name, detail := item.Name, item.Detail
		row.Name, row.Detail = &name, &detail
	default:
		return branchPriceRowDTO{}, pricing.ErrUnavailable
	}
	return row, nil
}

// validBranchPriceCells admits the source cells of a preloaded battery, and for a
// battery created after the seed the empty list the store answers. Cells are optional
// payload: a nil list is refused, so the matrix keeps publishing an array either way.
func validBranchPriceCells(cells []string) bool {
	return cells != nil && (len(cells) == 0 || len(cells) == 3)
}

// batteryPriceAttributes is the catalogue identity both price reads publish for one
// battery: its label attributes and its two arrays, already admitted.
type batteryPriceAttributes struct {
	Brand      string
	Model      string
	Capacity   string
	Polarities []string
	Cells      []string
}

// batteryAttributesOf admits the catalogue identity of one battery row, so both price
// collections publish a battery the same way: a missing attribute, an unparsable capacity,
// an inadmissible polarity or a cell list of the wrong shape is a payload this contract
// could not have produced.
func batteryAttributesOf(brand, model string, capacity catalog.Decimal, polarities, cells []string) (batteryPriceAttributes, error) {
	if !validBranchPriceText(brand) || brand == "" || !validBranchPriceText(model) || model == "" ||
		!validBranchPriceCells(cells) || !validBranchPricePolarities(polarities) {
		return batteryPriceAttributes{}, pricing.ErrUnavailable
	}
	canonical, err := catalog.ParseDecimal(string(capacity))
	if err != nil {
		return batteryPriceAttributes{}, pricing.ErrUnavailable
	}
	for _, cell := range cells {
		if cell == "" || !validBranchPriceText(cell) {
			return batteryPriceAttributes{}, pricing.ErrUnavailable
		}
	}
	return batteryPriceAttributes{Brand: brand, Model: model, Capacity: string(canonical),
		Polarities: polarities, Cells: cells}, nil
}

// validBranchPricePolarities admits only the polarities that exist for one battery:
// one or both of L and R, distinct and ascending, exactly like the store validates
// them.
func validBranchPricePolarities(polarities []string) bool {
	if len(polarities) < 1 || len(polarities) > 2 {
		return false
	}
	previous := ""
	for _, polarity := range polarities {
		if (polarity != "L" && polarity != "R") || polarity <= previous {
			return false
		}
		previous = polarity
	}
	return true
}

// branchPrices serves the catalogue price list and its write. The read is the
// administrator's matrix of one catalogue kind; the write replaces the pair of every
// chosen branch in one transaction. Only the warehouse administrator is admitted and
// the store is the final authority for both.
func (a *API) branchPrices(store *pricing.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		// Anything below the collection is an unknown route answered as JSON, never a
		// cleaned or redirected path.
		if r.URL.Path != branchPriceRoutePath {
			failure(w, 404, "not_found")
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodPut {
			w.Header().Set("Allow", "GET, PUT")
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
			query, err := branchPriceQuery(r.URL.RawQuery)
			if err != nil {
				branchPriceFailure(w, err)
				return
			}
			matrix, err := store.Matrix(r.Context(), actor, query)
			if err != nil {
				branchPriceFailure(w, err)
				return
			}
			record, err := branchPriceMatrixRecord(matrix)
			if err != nil {
				branchPriceFailure(w, err)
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
		in, err := decodeBranchPrices(r)
		if err != nil {
			branchPriceFailure(w, err)
			return
		}
		result, err := store.Write(r.Context(), actor, in)
		if err != nil {
			branchPriceFailure(w, err)
			return
		}
		record, err := branchPriceRecord(result)
		if err != nil {
			branchPriceFailure(w, err)
			return
		}
		respond(w, 200, record)
	}
}
