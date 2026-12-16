package httpapi

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"strings"
	"time"

	"luson/api/internal/catalog"
	"luson/api/internal/pricing"
)

// wholesalePriceRoutePath is the wholesale collection: a location of its own inside the
// price vertical, never a field of /api/catalog/prices. The isolation is structural,
// because a branch-facing parser validates the key set of the branch matrix exactly, so
// the amount cannot travel there even by accident (S2).
const wholesalePriceRoutePath = "/api/catalog/wholesale-prices"

// wholesalePriceBodyLimit bounds decoding work well below any admitted payload: one entry
// and one amount.
const wholesalePriceBodyLimit = 4 << 10

// wholesalePricesRoute reports whether this path belongs to the wholesale contract. Any
// other path below the collection is an unknown route answered as JSON.
func wholesalePricesRoute(path string) bool {
	return path == wholesalePriceRoutePath || strings.HasPrefix(path, wholesalePriceRoutePath+"/")
}

// wholesalePriceFailure publishes the domain's own decision and nothing else. The mapping
// is the product's existing vocabulary, so a client needs no new branch: invalid input is
// invalid_request, a non-warehouse account keeps the price list's forbidden, and nothing
// else leaks.
func wholesalePriceFailure(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, pricing.ErrInvalid):
		failure(w, 400, "invalid_request")
	case errors.Is(err, pricing.ErrForbidden):
		failure(w, 403, "forbidden")
	default:
		failure(w, 503, "service_unavailable")
	}
}

// decodeWholesalePrice reads tokens rather than structs: exact names, presence, types and
// duplicate keys (including escaped-equivalent keys) are enforced at every object level,
// and the terminal EOF rejects trailing input. The actor is never part of the body, the
// value is one battery and the amount is canonical decimal text, never a JSON number.
func decodeWholesalePrice(r *http.Request) (pricing.WholesaleWrite, error) {
	var in pricing.WholesaleWrite
	body, err := priceBody(r, wholesalePriceBodyLimit)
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
			return pricing.WholesaleWrite{}, pricing.ErrInvalid
		}
		seen[key] = true
		switch key {
		case "catalog_entry_id":
			in.CatalogEntryID, err = branchPriceNumber(d, math.MaxInt32)
		case "price":
			in.Price, err = branchPriceMoney(d)
		default:
			return pricing.WholesaleWrite{}, pricing.ErrInvalid
		}
		if err != nil {
			return pricing.WholesaleWrite{}, pricing.ErrInvalid
		}
	}
	if !seen["catalog_entry_id"] || !seen["price"] || len(seen) > 2 || !transferDelimiter(d, '}') {
		return pricing.WholesaleWrite{}, pricing.ErrInvalid
	}
	if _, err := d.Token(); err != io.EOF {
		return pricing.WholesaleWrite{}, pricing.ErrInvalid
	}
	// The amount is revalidated by the store with the authenticated identity, so nothing
	// below derives authority from JSON.
	return in, nil
}

// wholesalePriceQuery reads the frozen read query: the battery filters, the page and the
// page size, each exactly once. There is no kind and no branch: one page of this contract
// is always the battery, and the amount belongs to the warehouse. Order is irrelevant;
// duplicates, empty values, unknown keys and encoding aliases are rejections, never
// defaults.
func wholesalePriceQuery(raw string) (pricing.WholesaleQuery, error) {
	query := pricing.WholesaleQuery{Page: 1, PageSize: pricing.DefaultPageSize}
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
	if !pricing.ValidWholesaleQuery(query) {
		return query, pricing.ErrInvalid
	}
	return query, nil
}

// wholesalePriceAmountDTO is the warehouse's amount of one battery: canonical money, the
// moment it was written and the account that wrote it.
type wholesalePriceAmountDTO struct {
	Price                string `json:"price"`
	UpdatedAt            string `json:"updated_at"`
	UpdatedByAccountID   int64  `json:"updated_by_account_id"`
	UpdatedByDisplayName string `json:"updated_by_display_name"`
}

// wholesalePriceRowDTO is one row of the wholesale list: the battery identity the price
// matrix publishes for the same battery and its amount, or a JSON null when the warehouse
// has set none. It carries no branch pair, because the amount is the whole of this list.
type wholesalePriceRowDTO struct {
	Kind           catalog.Kind             `json:"kind"`
	CatalogEntryID int64                    `json:"catalog_entry_id"`
	Brand          string                   `json:"brand"`
	Model          string                   `json:"model"`
	Capacity       string                   `json:"capacity_ah"`
	Polarities     []string                 `json:"polarities"`
	Cells          []string                 `json:"cells"`
	WholesalePrice *wholesalePriceAmountDTO `json:"wholesale_price"`
}

// wholesalePriceMatrixDTO is the frozen read response: one page of batteries with their
// amount or its absence, and the total of matching batteries.
type wholesalePriceMatrixDTO struct {
	Rows     []wholesalePriceRowDTO `json:"rows"`
	Page     int                    `json:"page"`
	PageSize int                    `json:"page_size"`
	Total    int64                  `json:"total"`
}

// wholesalePriceWriteDTO is the frozen write response: the battery and the canonical
// amount it now holds.
type wholesalePriceWriteDTO struct {
	CatalogEntryID int64  `json:"catalog_entry_id"`
	Price          string `json:"price"`
}

// wholesalePriceRow publishes one row of the wholesale list. Only a battery is a row of
// this list, so a row without its battery attributes is a payload this contract could not
// have produced, and a missing amount is published as the absence it is.
func wholesalePriceRow(row pricing.WholesaleRow) (wholesalePriceRowDTO, error) {
	attributes, err := batteryAttributesOf(row.Brand, row.Model, row.Capacity, row.Polarities, row.Cells)
	if err != nil {
		return wholesalePriceRowDTO{}, pricing.ErrUnavailable
	}
	record := wholesalePriceRowDTO{
		Kind:           catalog.BatteryKind,
		CatalogEntryID: row.CatalogEntryID,
		Brand:          attributes.Brand,
		Model:          attributes.Model,
		Capacity:       attributes.Capacity,
		Polarities:     attributes.Polarities,
		Cells:          attributes.Cells,
	}
	if row.Wholesale == nil {
		return record, nil
	}
	price, ok := canonicalBranchPrice(row.Wholesale.Price)
	if !ok || row.Wholesale.UpdatedAt.IsZero() || row.Wholesale.UpdatedByAccountID < 1 ||
		!validBranchPriceText(row.Wholesale.UpdatedByDisplayName) {
		return wholesalePriceRowDTO{}, pricing.ErrUnavailable
	}
	record.WholesalePrice = &wholesalePriceAmountDTO{
		Price:                string(price),
		UpdatedAt:            row.Wholesale.UpdatedAt.UTC().Format(time.RFC3339),
		UpdatedByAccountID:   row.Wholesale.UpdatedByAccountID,
		UpdatedByDisplayName: row.Wholesale.UpdatedByDisplayName,
	}
	return record, nil
}

// wholesalePriceRecord admits only a complete applied amount: one battery and the
// canonical text the warehouse now holds for it.
func wholesalePriceRecord(result pricing.WholesaleResult) (wholesalePriceWriteDTO, error) {
	if result.CatalogEntryID < 1 || result.CatalogEntryID > math.MaxInt32 {
		return wholesalePriceWriteDTO{}, pricing.ErrUnavailable
	}
	price, ok := canonicalBranchPrice(result.Price)
	if !ok {
		return wholesalePriceWriteDTO{}, pricing.ErrUnavailable
	}
	return wholesalePriceWriteDTO{CatalogEntryID: result.CatalogEntryID, Price: string(price)}, nil
}

// wholesalePriceMatrixRecord admits only a complete wholesale page: the page fits the
// reported total, every row is a battery in ascending order and every amount is either a
// canonical amount with its account or no amount at all. A page is never published
// partially, so a battery without an amount is reported as an absence and never as zero.
func wholesalePriceMatrixRecord(matrix pricing.WholesaleMatrix) (wholesalePriceMatrixDTO, error) {
	unavailable := func() (wholesalePriceMatrixDTO, error) {
		return wholesalePriceMatrixDTO{}, pricing.ErrUnavailable
	}
	if !pricing.ValidPage(matrix.Page, matrix.PageSize) || matrix.Total < 0 ||
		len(matrix.Rows) > matrix.PageSize ||
		(len(matrix.Rows) > 0 &&
			int64(matrix.Page-1)*int64(matrix.PageSize)+int64(len(matrix.Rows)) > matrix.Total) {
		return unavailable()
	}
	var previousEntry int64
	rows := make([]wholesalePriceRowDTO, 0, len(matrix.Rows))
	for _, item := range matrix.Rows {
		if item.CatalogEntryID < 1 || item.CatalogEntryID > math.MaxInt32 ||
			item.CatalogEntryID <= previousEntry {
			return unavailable()
		}
		record, err := wholesalePriceRow(item)
		if err != nil {
			return unavailable()
		}
		previousEntry = item.CatalogEntryID
		rows = append(rows, record)
	}
	return wholesalePriceMatrixDTO{
		Rows:     rows,
		Page:     matrix.Page,
		PageSize: matrix.PageSize,
		Total:    matrix.Total,
	}, nil
}

// wholesalePrices serves the wholesale amount of the catalogue. The read is one page of
// batteries with their amount; the write replaces the amount of one battery. Only the
// warehouse administrator is admitted on both, and the store is the final authority.
func (a *API) wholesalePrices(store *pricing.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		// Anything below the collection is an unknown route answered as JSON, never a
		// cleaned or redirected path.
		if r.URL.Path != wholesalePriceRoutePath {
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
			query, err := wholesalePriceQuery(r.URL.RawQuery)
			if err != nil {
				wholesalePriceFailure(w, err)
				return
			}
			matrix, err := store.WholesaleMatrix(r.Context(), actor, query)
			if err != nil {
				wholesalePriceFailure(w, err)
				return
			}
			record, err := wholesalePriceMatrixRecord(matrix)
			if err != nil {
				wholesalePriceFailure(w, err)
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
		in, err := decodeWholesalePrice(r)
		if err != nil {
			wholesalePriceFailure(w, err)
			return
		}
		result, err := store.WriteWholesale(r.Context(), actor, in)
		if err != nil {
			wholesalePriceFailure(w, err)
			return
		}
		record, err := wholesalePriceRecord(result)
		if err != nil {
			wholesalePriceFailure(w, err)
			return
		}
		respond(w, 200, record)
	}
}
