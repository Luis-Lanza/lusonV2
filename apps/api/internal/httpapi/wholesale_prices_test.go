package httpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/auth"
	"luson/api/internal/catalog"
	"luson/api/internal/inventory"
	"luson/api/internal/pricing"
	"luson/api/internal/proformas"
	"luson/api/internal/sales"
	"luson/api/internal/stockadjustments"
	"luson/api/internal/stockentries"
	"luson/api/internal/transfers"
)

// wholesalePricePath is the collection this slice adds: the warehouse's own amount per
// sellable battery, on its own route pair so no branch-facing payload gains a key (S2).
const wholesalePricePath = "/api/catalog/wholesale-prices"

const validWholesalePriceJSON = `{"catalog_entry_id":1,"price":"77777.7"}`

// wholesaleRowWire still names the delivered contract of wave A: the battery identity
// of one matrix row plus its amount or its absence.
type wholesaleRowWire struct {
	Kind           string   `json:"kind"`
	CatalogEntryID int64    `json:"catalog_entry_id"`
	Brand          string   `json:"brand"`
	Model          string   `json:"model"`
	Capacity       string   `json:"capacity_ah"`
	Polarities     []string `json:"polarities"`
	Cells          []string `json:"cells"`
	Wholesale      *struct {
		Price                string `json:"price"`
		UpdatedAt            string `json:"updated_at"`
		UpdatedByAccountID   int64  `json:"updated_by_account_id"`
		UpdatedByDisplayName string `json:"updated_by_display_name"`
	} `json:"wholesale_price"`
}

// wholesaleMatrixWire admits only the frozen read shape: four page keys and one row per
// battery with the eight battery keys of the matrix plus the amount, which is a JSON
// null when the battery has none. A branch pair is not part of this answer.
func wholesaleMatrixWire(t *testing.T, w *httptest.ResponseRecorder) ([]wholesaleRowWire, int64) {
	t.Helper()
	if w.Code != 200 || w.Header().Get("Content-Type") != "application/json" {
		t.Fatalf("wholesale response mismatch: status=%d body=%s", w.Code, w.Body.String())
	}
	var top map[string]json.RawMessage
	if json.Unmarshal(w.Body.Bytes(), &top) != nil || len(top) != 4 {
		t.Fatalf("wholesale whitelist changed: %s", w.Body.String())
	}
	for _, key := range []string{"rows", "page", "page_size", "total"} {
		if _, ok := top[key]; !ok {
			t.Fatalf("wholesale whitelist incomplete: %s", key)
		}
	}
	// The branch matrix envelope is not reused here: this read names no branch at all.
	for _, key := range []string{"branches", "prices", "min_price", "suggested_price", "batteries"} {
		if _, ok := top[key]; ok {
			t.Fatalf("the wholesale read must not publish %s: %s", key, w.Body.String())
		}
	}
	var rows []map[string]json.RawMessage
	if json.Unmarshal(top["rows"], &rows) != nil || rows == nil {
		t.Fatal("wholesale rows are not an array")
	}
	for _, item := range rows {
		if len(item) != 8 {
			t.Fatalf("wholesale row whitelist changed: %s", item)
		}
		for _, key := range []string{"kind", "catalog_entry_id", "brand", "model", "capacity_ah",
			"polarities", "cells", "wholesale_price"} {
			if _, ok := item[key]; !ok {
				t.Fatalf("wholesale row whitelist incomplete: %s", key)
			}
		}
		// The branch pair never travels in this payload, and the amount is never one.
		for _, key := range []string{"prices", "min_price", "suggested_price", "name", "detail", "branch_location_id"} {
			if _, ok := item[key]; ok {
				t.Fatalf("a wholesale row must not publish %s: %s", key, item)
			}
		}
		if string(item["kind"]) != `"battery"` {
			t.Fatalf("every wholesale row is a battery: %s", item["kind"])
		}
		if !regexp.MustCompile(`^"[1-9][0-9]*(\.[0-9]*[1-9])?"$`).MatchString(string(item["capacity_ah"])) {
			t.Fatalf("capacity_ah must be the canonical decimal as a string: %s", item["capacity_ah"])
		}
		// Absence is a JSON null, never zero and never an empty object.
		if string(item["wholesale_price"]) == "null" {
			continue
		}
		var amount map[string]json.RawMessage
		if json.Unmarshal(item["wholesale_price"], &amount) != nil || len(amount) != 4 {
			t.Fatalf("wholesale amount whitelist changed: %s", item["wholesale_price"])
		}
		for _, key := range []string{"price", "updated_at", "updated_by_account_id", "updated_by_display_name"} {
			if _, ok := amount[key]; !ok {
				t.Fatalf("wholesale amount whitelist incomplete: %s", key)
			}
		}
		if !regexp.MustCompile(`^"[0-9]+\.[0-9]{2}"$`).MatchString(string(amount["price"])) {
			t.Fatalf("the wholesale amount must be canonical money text: %s", amount["price"])
		}
		if !regexp.MustCompile(`^"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z"$`).
			MatchString(string(amount["updated_at"])) {
			t.Fatalf("updated_at must be RFC3339 in UTC: %s", amount["updated_at"])
		}
	}
	var page struct {
		Page     int                `json:"page"`
		PageSize int                `json:"page_size"`
		Total    int64              `json:"total"`
		Rows     []wholesaleRowWire `json:"rows"`
	}
	if json.Unmarshal(w.Body.Bytes(), &page) != nil || len(page.Rows) != len(rows) {
		t.Fatal("wholesale response is not decodable")
	}
	if page.Total < 0 || len(page.Rows) > page.PageSize {
		t.Fatalf("wholesale page does not fit its own total: %s", w.Body.String())
	}
	for i := 1; i < len(page.Rows); i++ {
		if page.Rows[i].CatalogEntryID <= page.Rows[i-1].CatalogEntryID {
			t.Fatal("wholesale rows must be the stable catalogue order")
		}
	}
	return page.Rows, page.Total
}

// wholesaleWriteWire admits only the frozen write shape: the entry and the canonical
// amount it now holds.
func wholesaleWriteWire(t *testing.T, w *httptest.ResponseRecorder) (int64, string) {
	t.Helper()
	if w.Code != 200 || w.Header().Get("Content-Type") != "application/json" {
		t.Fatalf("wholesale write response mismatch: status=%d body=%s", w.Code, w.Body.String())
	}
	var top map[string]json.RawMessage
	if json.Unmarshal(w.Body.Bytes(), &top) != nil || len(top) != 2 {
		t.Fatalf("wholesale write whitelist changed: %s", w.Body.String())
	}
	for _, key := range []string{"catalog_entry_id", "price"} {
		if _, ok := top[key]; !ok {
			t.Fatalf("wholesale write whitelist incomplete: %s", key)
		}
	}
	if !regexp.MustCompile(`^"[0-9]+\.[0-9]{2}"$`).MatchString(string(top["price"])) {
		t.Fatalf("the written amount must be canonical money text: %s", top["price"])
	}
	var record struct {
		CatalogEntryID int64  `json:"catalog_entry_id"`
		Price          string `json:"price"`
	}
	if json.Unmarshal(w.Body.Bytes(), &record) != nil || record.CatalogEntryID < 1 {
		t.Fatal("wholesale write response is not decodable")
	}
	return record.CatalogEntryID, record.Price
}

// wholesaleSnapshot captures the only table this slice writes, so a refused request is
// proven to leave nothing behind.
func (f *branchPriceHTTPFixture) wholesaleSnapshot(t *testing.T) string {
	t.Helper()
	var data string
	if err := f.p.QueryRow(f.ctx, `SELECT coalesce(jsonb_agg(to_jsonb(w) ORDER BY w.catalog_entry_id),'[]'::jsonb)::text
 FROM wholesale_prices w`).Scan(&data); err != nil {
		t.Fatal("wholesale snapshot failed")
	}
	return data
}

// storedWholesale reads the durable amount straight from the database, never from the
// store's own answer.
func (f *branchPriceHTTPFixture) storedWholesale(t *testing.T, entryID int64) (string, int64) {
	t.Helper()
	var price string
	var account int64
	if err := f.p.QueryRow(f.ctx, `SELECT price::text,updated_by_account_id FROM wholesale_prices
 WHERE catalog_entry_id=$1`, int32(entryID)).Scan(&price, &account); err != nil {
		t.Fatal("persisted wholesale price read failed")
	}
	return price, account
}

// createBattery writes one battery catalogue entry with both polarities, so a fresh
// battery with no stock anywhere can be retired in a fixture.
func (f *branchPriceHTTPFixture) createBattery(t *testing.T, model string) int64 {
	t.Helper()
	var entry int64
	if err := f.p.QueryRow(f.ctx, `INSERT INTO catalog_entries(kind,brand,model,capacity_ah)
 VALUES('battery','NUEVA',$1,40) RETURNING id`, model).Scan(&entry); err != nil {
		t.Fatal("battery fixture setup failed")
	}
	for _, polarity := range []string{"L", "R"} {
		if _, err := f.p.Exec(f.ctx, `INSERT INTO catalog_variants(catalog_entry_id,polarity)
 VALUES($1,$2)`, entry, polarity); err != nil {
			t.Fatal("battery variant fixture setup failed")
		}
	}
	return entry
}

func (f *branchPriceHTTPFixture) retireEntry(t *testing.T, entryID int64) {
	t.Helper()
	if _, err := f.p.Exec(f.ctx, `UPDATE catalog_entries SET deleted_at=CURRENT_TIMESTAMP WHERE id=$1`,
		int32(entryID)); err != nil {
		t.Fatal("battery retirement fixture setup failed")
	}
}

// TestWholesalePriceHTTPReadAndWrite is the core rule of this slice: the warehouse reads
// and writes the wholesale amount of one battery, a battery without one is reported as
// such, and a second write replaces the amount in place.
func TestWholesalePriceHTTPReadAndWrite(t *testing.T) {
	f := branchPriceFixture(t)
	// A branch pair exists as well, so the exclusion proof below carries real amounts.
	if w := f.serve(t, f.request(1, "PUT", "/api/catalog/prices",
		`{"catalog_entry_id":1,"min_price":"85000","suggested_price":"96000","branch_ids":[2,3]}`)); w.Code != 200 {
		t.Fatalf("branch pair fixture write failed: %d %s", w.Code, w.Body.String())
	}
	rows, total := wholesaleMatrixWire(t, f.serve(t, f.request(1, "GET", wholesalePricePath+"?page=1&page_size=10", "")))
	if total != 76 || len(rows) != 10 {
		t.Fatalf("the wholesale list must describe the whole battery catalogue: %d of %d", len(rows), total)
	}
	if rows[0].CatalogEntryID != 1 || rows[0].Wholesale != nil {
		t.Fatalf("a battery without a wholesale amount must report its absence: %+v", rows[0])
	}
	// The absence is a null, never a zero amount.
	w := f.serve(t, f.request(1, "GET", wholesalePricePath+"?page=1&page_size=10", ""))
	var raw struct {
		Rows []map[string]json.RawMessage `json:"rows"`
	}
	if json.Unmarshal(w.Body.Bytes(), &raw) != nil || len(raw.Rows) == 0 ||
		string(raw.Rows[0]["wholesale_price"]) != "null" {
		t.Fatalf("a battery with no wholesale amount is reported as null: %s", w.Body.String())
	}
	// The warehouse writes one amount for one battery, canonicalized.
	w = f.serve(t, f.request(1, "PUT", wholesalePricePath, validWholesalePriceJSON))
	entry, price := wholesaleWriteWire(t, w)
	if entry != 1 || price != "77777.70" {
		t.Fatalf("the written amount must be canonical: %d %q", entry, price)
	}
	if stored, account := f.storedWholesale(t, 1); stored != "77777.70" || account != 1 {
		t.Fatalf("persisted wholesale amount mismatch: %s by %d", stored, account)
	}
	// The same battery reads back its amount, with who and when.
	rows, _ = wholesaleMatrixWire(t, f.serve(t, f.request(1, "GET", wholesalePricePath+"?page=1&page_size=10", "")))
	first := rows[0]
	if first.CatalogEntryID != 1 || first.Wholesale == nil || first.Wholesale.Price != "77777.70" ||
		first.Wholesale.UpdatedByAccountID != 1 || first.Wholesale.UpdatedByDisplayName != "Almacén" ||
		first.Wholesale.UpdatedAt == "" {
		t.Fatalf("the written wholesale amount is not read back: %+v", first)
	}
	// A second write replaces it in place: the amount is never appended and never
	// removed, and the second battery of the page is untouched.
	if w := f.serve(t, f.request(1, "PUT", wholesalePricePath,
		`{"catalog_entry_id":1,"price":"88888.8"}`)); w.Code != 200 {
		t.Fatalf("the replacement was not applied: %d %s", w.Code, w.Body.String())
	}
	if stored, _ := f.storedWholesale(t, 1); stored != "88888.80" {
		t.Fatalf("the amount was not replaced: %s", stored)
	}
	var count int64
	if err := f.p.QueryRow(f.ctx, "SELECT count(*) FROM wholesale_prices WHERE catalog_entry_id=1").Scan(&count); err != nil {
		t.Fatal("wholesale count read failed")
	}
	if count != 1 {
		t.Fatalf("a replacement must not append a second row: %d", count)
	}
	rows, _ = wholesaleMatrixWire(t, f.serve(t, f.request(1, "GET", wholesalePricePath+"?page=1&page_size=10", "")))
	if rows[0].Wholesale == nil || rows[0].Wholesale.Price != "88888.80" {
		t.Fatalf("the replaced amount is not read back: %+v", rows[0])
	}
	if rows[1].Wholesale != nil {
		t.Fatalf("writing one battery must not price another: %+v", rows[1])
	}
	// The battery filters of the matrix are the filters of this list, so the total is the
	// catalogue's own count for the same filter.
	source, err := catalog.Load()
	if err != nil {
		t.Fatal("catalogue source load failed")
	}
	var want int64
	for _, entry := range source.Entries {
		if entry.Brand == "TOYO" && string(entry.Capacity) == "40" {
			want++
		}
	}
	filtered, filteredTotal := wholesaleMatrixWire(t, f.serve(t, f.request(1, "GET",
		wholesalePricePath+"?brand=TOYO&capacity=40&page_size=10", "")))
	if want < 1 || filteredTotal != want || int64(len(filtered)) != want {
		t.Fatalf("the fixture battery filters must answer the battery catalogue: %d of %d, want %d",
			len(filtered), filteredTotal, want)
	}
	for _, item := range filtered {
		if item.Brand != "TOYO" || item.Capacity != "40" {
			t.Fatalf("the battery filters must be applied: %+v", item)
		}
	}
	// A page beyond the last one is legitimately empty and keeps the total.
	empty, emptyTotal := wholesaleMatrixWire(t, f.serve(t, f.request(1, "GET",
		wholesalePricePath+"?page=1000&page_size=50", "")))
	if len(empty) != 0 || emptyTotal != 76 {
		t.Fatalf("an empty wholesale page keeps the total: %d of %d", len(empty), emptyTotal)
	}
}

// TestWholesalePriceHTTPNonBattery pins S5 at the price surface: the wholesale amount
// belongs to a battery, so naming anything else is refused and no row appears.
func TestWholesalePriceHTTPNonBattery(t *testing.T) {
	f := branchPriceFixture(t)
	product := f.createProduct(t, "Agua acidulada", "volumen en L", "L", "5")
	before := f.wholesaleSnapshot(t)
	f.rejected(t, f.request(1, "PUT", wholesalePricePath,
		fmt.Sprintf(`{"catalog_entry_id":%d,"price":"1500"}`, product)), 400, "invalid_request")
	if f.wholesaleSnapshot(t) != before {
		t.Fatal("a refused non-battery wrote a wholesale amount")
	}
	if n := countRows(t, f, "SELECT count(*) FROM wholesale_prices WHERE catalog_entry_id=$1", int32(product)); n != 0 {
		t.Fatalf("no wholesale row may exist for a product: %d", n)
	}
	// A retired battery is not a target either: it is not sold at all any more.
	retired := f.createBattery(t, "RETIRADA")
	f.retireEntry(t, retired)
	f.rejected(t, f.request(1, "PUT", wholesalePricePath,
		fmt.Sprintf(`{"catalog_entry_id":%d,"price":"1500"}`, retired)), 400, "invalid_request")
	if n := countRows(t, f, "SELECT count(*) FROM wholesale_prices WHERE catalog_entry_id=$1", int32(retired)); n != 0 {
		t.Fatalf("no wholesale row may exist for a retired battery: %d", n)
	}
	// An entry that does not exist is the same refusal.
	f.rejected(t, f.request(1, "PUT", wholesalePricePath,
		`{"catalog_entry_id":300,"price":"1500"}`), 400, "invalid_request")
}

// countRows is one bounded count, so a refusal is judged by the database and not by the
// payload it was told.
func countRows(t *testing.T, f *branchPriceHTTPFixture, query string, args ...any) int64 {
	t.Helper()
	var n int64
	if err := f.p.QueryRow(f.ctx, query, args...).Scan(&n); err != nil {
		t.Fatal("durable count read failed")
	}
	return n
}

// TestWholesalePriceHTTPFraming pins the strict framing of this slice: canonical money
// text, token-exact keys, no query on the write and no unknown route.
func TestWholesalePriceHTTPFraming(t *testing.T) {
	f := branchPriceFixture(t)
	if w := f.serve(t, f.request(1, "PUT", wholesalePricePath, validWholesalePriceJSON)); w.Code != 200 {
		t.Fatalf("baseline wholesale write failed: %d %s", w.Code, w.Body.String())
	}
	before := f.wholesaleSnapshot(t)
	for name, body := range map[string]string{
		// A JSON number where the amount belongs is never an amount (S16).
		"numeric_price":  `{"catalog_entry_id":1,"price":77777.7}`,
		"integer_price":  `{"catalog_entry_id":1,"price":77777}`,
		"null_price":     `{"catalog_entry_id":1,"price":null}`,
		"empty_price":    `{"catalog_entry_id":1,"price":""}`,
		"zero_price":     `{"catalog_entry_id":1,"price":"0"}`,
		"negative_price": `{"catalog_entry_id":1,"price":"-1"}`,
		"precision":      `{"catalog_entry_id":1,"price":"77777.777"}`,
		"exponent":       `{"catalog_entry_id":1,"price":"7.7e4"}`,
		"grouped":        `{"catalog_entry_id":1,"price":"77,777.7"}`,
		"padded":         `{"catalog_entry_id":1,"price":"077777.7"}`,
		// The pair of a branch is not part of this body, and neither is a branch.
		"branch_price":   `{"catalog_entry_id":1,"price":"77777.7","min_price":"1"}`,
		"suggested":      `{"catalog_entry_id":1,"price":"77777.7","suggested_price":"1"}`,
		"branch_ids":     `{"catalog_entry_id":1,"price":"77777.7","branch_ids":[2]}`,
		"actor":          `{"catalog_entry_id":1,"price":"77777.7","actor_id":1}`,
		"location":       `{"catalog_entry_id":1,"price":"77777.7","location_id":1}`,
		"duplicate":      `{"catalog_entry_id":1,"price":"1","price":"77777.7"}`,
		"escaped_dup":    `{"catalog_entry_id":1,"\u0070rice":"1","price":"77777.7"}`,
		"missing_entry":  `{"price":"77777.7"}`,
		"missing_price":  `{"catalog_entry_id":1}`,
		"empty_object":   `{}`,
		"array_root":     `[]`,
		"null_root":      `null`,
		"trailing":       validWholesalePriceJSON + `{}`,
		"string_entry":   `{"catalog_entry_id":"1","price":"77777.7"}`,
		"float_entry":    `{"catalog_entry_id":1.0,"price":"77777.7"}`,
		"zero_entry":     `{"catalog_entry_id":0,"price":"77777.7"}`,
		"padded_entry":   `{"catalog_entry_id":01,"price":"77777.7"}`,
		"negative_entry": `{"catalog_entry_id":-1,"price":"77777.7"}`,
		"entry_bound":    `{"catalog_entry_id":2147483648,"price":"77777.7"}`,
		"invalid_utf8":   "{\"catalog_entry_id\":1,\"price\":\"77777.7-\xff\"}",
		"oversized":      validWholesalePriceJSON + strings.Repeat(" ", 8<<10),
	} {
		t.Run(name, func(t *testing.T) {
			f.rejected(t, f.request(1, "PUT", wholesalePricePath, body), 400, "invalid_request")
		})
	}
	if f.wholesaleSnapshot(t) != before {
		t.Fatal("a refused wholesale body changed the stored amount")
	}
	// Content framing is the write contract of the branch list, unchanged.
	r := f.request(1, "PUT", wholesalePricePath, validWholesalePriceJSON)
	r.Header.Set("Content-Type", "text/json")
	if w := f.serve(t, r); w.Code != 400 {
		t.Fatalf("a non-JSON content type must be refused: %d %s", w.Code, w.Body.String())
	}
	for _, target := range []string{wholesalePricePath + "?", wholesalePricePath + "?page_size=15",
		wholesalePricePath + "?kind=other", wholesalePricePath + "?page=1&page=2",
		wholesalePricePath + "?polarity=L", wholesalePricePath + "?brand=" + strings.Repeat("a", 129),
		wholesalePricePath + "?capacity=6,5"} {
		f.rejected(t, f.request(1, "GET", target, ""), 400, "invalid_request")
	}
	f.rejected(t, f.request(1, "GET", wholesalePricePath+"?kind=battery", ""), 400, "invalid_request")
	// A query string on the write is a framing error, never a silently ignored
	// parameter.
	f.rejected(t, f.request(1, "PUT", wholesalePricePath+"?page=1", validWholesalePriceJSON),
		400, "invalid_request")
}

// TestWholesalePriceHTTPAuthority pins S17: the amount belongs to the warehouse account,
// a branch receives exactly the refusal the price matrix already gives it, and this
// surface invents no second guard.
func TestWholesalePriceHTTPAuthority(t *testing.T) {
	f := branchPriceFixture(t)
	matrix := f.serve(t, f.request(2, "GET", "/api/catalog/prices", ""))
	if matrix.Code != 403 {
		t.Fatalf("the branch price matrix must refuse a branch: %d %s", matrix.Code, matrix.Body.String())
	}
	read := f.serve(t, f.request(2, "GET", wholesalePricePath, ""))
	if read.Code != 403 || read.Body.String() != matrix.Body.String() {
		t.Fatalf("a branch must receive the price matrix refusal: %d %s", read.Code, read.Body.String())
	}
	write := f.serve(t, f.request(2, "PUT", wholesalePricePath, validWholesalePriceJSON))
	if write.Code != 403 || write.Body.String() != matrix.Body.String() {
		t.Fatalf("a branch must receive the price matrix refusal on the write: %d %s",
			write.Code, write.Body.String())
	}
	if n := countRows(t, f, "SELECT count(*) FROM wholesale_prices"); n != 0 {
		t.Fatalf("a forbidden write must store nothing: %d", n)
	}
	// The refusal of the store, and the mutation guard of the house, are the same ones
	// the price list uses.
	for name, mutate := range map[string]func(*http.Request){
		"no_csrf":      func(r *http.Request) { r.Header.Del("X-CSRF-Token") },
		"wrong_origin": func(r *http.Request) { r.Header.Set("Origin", "https://elsewhere.example") },
		"cross_site":   func(r *http.Request) { r.Header.Set("Sec-Fetch-Site", "cross-site") },
	} {
		r := f.request(1, "PUT", wholesalePricePath, validWholesalePriceJSON)
		mutate(r)
		if w := f.serve(t, r); w.Code != 403 {
			t.Fatalf("%s must be refused by the mutation guard: %d %s", name, w.Code, w.Body.String())
		}
	}
	f.rejected(t, f.request(0, "GET", wholesalePricePath, ""), 401, "unauthenticated")
	f.rejected(t, f.request(0, "PUT", wholesalePricePath, validWholesalePriceJSON), 401, "unauthenticated")
	// No method deletes: the amount is replaced, never removed (LM003 stays the only
	// deletion rule and it refuses).
	for _, method := range []string{"POST", "DELETE", "PATCH"} {
		w := f.serve(t, f.request(1, method, wholesalePricePath, ""))
		expectTransferError(t, w, 405, "method_not_allowed")
		if w.Header().Get("Allow") != "GET, PUT" {
			t.Fatalf("%s must advertise GET and PUT", method)
		}
	}
	// An unknown or ambiguous path never reaches a handler.
	for _, target := range []string{
		wholesalePricePath + "/", wholesalePricePath + "/1", wholesalePricePath + "//",
		wholesalePricePath + "/./", "/api/catalog/%77holesale-prices", "/api/catalog/wholesale%2dprices",
	} {
		f.rejected(t, f.request(1, "GET", target, ""), 404, "not_found")
	}
}

// wholesaleStack composes the handler the server composes, in the server's own order: the
// point of sale and the quote catalogue mount above the price list, so the exclusion of S2
// is proven against the payloads the product actually serves and not against a fixture
// that only knows about prices.
func wholesaleStack(t *testing.T, f *branchPriceHTTPFixture) http.Handler {
	t.Helper()
	svc, err := auth.New(f.p, nil)
	if err != nil {
		t.Fatal("wholesale stack auth fixture failed")
	}
	base, err := NewWithStockEntries(svc, f.cfg, inventory.New(f.p), transfers.New(f.p),
		stockentries.New(f.p), nil, stockadjustments.New(f.p))
	if err != nil {
		t.Fatal("wholesale stack base constructor failed")
	}
	priced, err := NewWithBranchPrices(base, svc, f.cfg, pricing.New(f.p))
	if err != nil {
		t.Fatal("wholesale stack price constructor failed")
	}
	sold, err := NewWithSales(priced, svc, f.cfg, sales.New(f.p))
	if err != nil {
		t.Fatal("wholesale stack point-of-sale constructor failed")
	}
	quoted, err := NewWithProformas(sold, svc, f.cfg, proformas.New(f.p))
	if err != nil {
		t.Fatal("wholesale stack quote constructor failed")
	}
	return quoted
}

// TestWholesalePriceHTTPExclusions is the proof of S2 at the wire: the three
// branch-facing payloads are byte-identical before and after a wholesale amount exists,
// and none of them carries the key or the amount.
func TestWholesalePriceHTTPExclusions(t *testing.T) {
	f := branchPriceFixture(t)
	stack := wholesaleStack(t, f)
	serve := func(r *http.Request) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		stack.ServeHTTP(w, r)
		return w
	}
	if w := f.serve(t, f.request(1, "PUT", "/api/catalog/prices",
		`{"catalog_entry_id":1,"min_price":"85000","suggested_price":"96000","branch_ids":[2,3]}`)); w.Code != 200 {
		t.Fatalf("branch pair fixture write failed: %d %s", w.Code, w.Body.String())
	}
	// The wholesale amount is a value no branch payload could already hold, so finding
	// it in one is proof of a leak and not a coincidence.
	const amount = "77777.77"
	surfaces := map[string]func() *httptest.ResponseRecorder{
		// The counter catalogue of branch 2.
		"counter": func() *httptest.ResponseRecorder {
			return serve(f.request(2, "GET", "/api/sales/sellable?page_size=10", ""))
		},
		// The quote catalogue of branch 2, read by the warehouse.
		"quote": func() *httptest.ResponseRecorder {
			return serve(f.request(1, "GET", "/api/proformas/catalog?branch=2&page_size=10", ""))
		},
		// The branch price matrix.
		"matrix": func() *httptest.ResponseRecorder {
			return serve(f.request(1, "GET", "/api/catalog/prices?page=1&page_size=10", ""))
		},
	}
	before := make(map[string]string, len(surfaces))
	for name, read := range surfaces {
		w := read()
		if w.Code != 200 {
			t.Fatalf("the %s surface is unavailable: %d %s", name, w.Code, w.Body.String())
		}
		body := w.Body.String()
		// The fixture pair is in the payload, so the comparison is about a priced row.
		if !strings.Contains(body, `"85000.00"`) || !strings.Contains(body, `"catalog_entry_id":1`) {
			t.Fatalf("the %s payload must carry the priced battery: %s", name, body)
		}
		before[name] = body
	}
	// The amount now exists, and the wholesale read proves it.
	if w := serve(f.request(1, "PUT", wholesalePricePath,
		fmt.Sprintf(`{"catalog_entry_id":1,"price":%q}`, amount))); w.Code != 200 {
		t.Fatalf("the wholesale write failed: %d %s", w.Code, w.Body.String())
	}
	rows, _ := wholesaleMatrixWire(t, serve(f.request(1, "GET", wholesalePricePath+"?page_size=10", "")))
	if rows[0].CatalogEntryID != 1 || rows[0].Wholesale == nil || rows[0].Wholesale.Price != amount {
		t.Fatalf("the wholesale amount must be readable on its own surface: %+v", rows[0])
	}
	for name, read := range surfaces {
		w := read()
		if w.Code != 200 {
			t.Fatalf("the %s surface is unavailable: %d %s", name, w.Code, w.Body.String())
		}
		body := w.Body.String()
		if body != before[name] {
			t.Fatalf("the %s payload changed when a wholesale amount appeared:\nbefore: %s\nafter:  %s",
				name, before[name], body)
		}
		for _, forbidden := range []string{amount, "wholesale", "Wholesale", "mayorista", "77777.77"} {
			if strings.Contains(body, forbidden) {
				t.Fatalf("the %s payload must not carry %q: %s", name, forbidden, body)
			}
		}
	}
}

func TestWholesalePriceDecoder(t *testing.T) {
	replace := func(old, value string) string { return strings.Replace(validWholesalePriceJSON, old, value, 1) }
	for _, body := range []string{
		validWholesalePriceJSON,
		" \n" + validWholesalePriceJSON + " \n",
		`{"catalog_entry_id":1,"price":"77777.05"}`,
		`{"price":"77777.7","catalog_entry_id":1}`,
		`{"catalog_entry_id":2147483647,"price":"0.01"}`,
		`{"catalog_entry_id":1,"price":"9999999999"}`,
	} {
		r := httptest.NewRequest("PUT", wholesalePricePath, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json; charset=UTF-8")
		got, err := decodeWholesalePrice(r)
		if err != nil || got.CatalogEntryID < 1 || got.Price == "" {
			t.Fatalf("valid wholesale framing rejected: %v", err)
		}
	}
	// The decoded amount is the canonical text this domain persists, never a float.
	r := httptest.NewRequest("PUT", wholesalePricePath, strings.NewReader(validWholesalePriceJSON))
	r.Header.Set("Content-Type", "application/json")
	if got, err := decodeWholesalePrice(r); err != nil || got.Price != "77777.70" {
		t.Fatal("the decoded wholesale amount must be canonical")
	}
	invalid := map[string]string{
		"empty_object":   `{}`,
		"array_root":     `[]`,
		"null_root":      `null`,
		"truncated":      validWholesalePriceJSON[:len(validWholesalePriceJSON)-1],
		"trailing":       validWholesalePriceJSON + `{}`,
		"oversized":      validWholesalePriceJSON + strings.Repeat(" ", 8<<10),
		"unknown_key":    replace(`"price":`, `"actor_id":1,"price":`),
		"location_key":   replace(`"price":`, `"location_id":1,"price":`),
		"branch_key":     replace(`"price":`, `"branch_ids":[2],"price":`),
		"min_key":        replace(`"price":`, `"min_price":"1","price":`),
		"suggested_key":  replace(`"price":`, `"suggested_price":"1","price":`),
		"casefold":       replace(`"price":`, `"Price":`),
		"duplicate":      replace(`"price":`, `"price":"1","price":`),
		"escaped_dup":    replace(`"price":`, `"\u0070rice":"1","price":`),
		"missing_entry":  replace(`"catalog_entry_id":1,`, ``),
		"missing_price":  replace(`,"price":"77777.7"`, ``),
		"null_entry":     replace(`"catalog_entry_id":1`, `"catalog_entry_id":null`),
		"string_entry":   replace(`"catalog_entry_id":1`, `"catalog_entry_id":"1"`),
		"float_entry":    replace(`"catalog_entry_id":1`, `"catalog_entry_id":1.0`),
		"zero_entry":     replace(`"catalog_entry_id":1`, `"catalog_entry_id":0`),
		"padded_entry":   replace(`"catalog_entry_id":1`, `"catalog_entry_id":01`),
		"negative_entry": replace(`"catalog_entry_id":1`, `"catalog_entry_id":-1`),
		"entry_bound":    replace(`"catalog_entry_id":1`, `"catalog_entry_id":2147483648`),
		// A JSON number where an amount belongs is never an amount (S16).
		"numeric_price":   replace(`"77777.7"`, `77777.7`),
		"integer_price":   replace(`"77777.7"`, `77777`),
		"null_price":      replace(`"77777.7"`, `null`),
		"empty_price":     replace(`"77777.7"`, `""`),
		"zero_price":      replace(`"77777.7"`, `"0"`),
		"negative_price":  replace(`"77777.7"`, `"-77777.7"`),
		"precision_price": replace(`"77777.7"`, `"77777.777"`),
		"exponent_price":  replace(`"77777.7"`, `"7.7e4"`),
		"padded_price":    replace(`"77777.7"`, `"077777.7"`),
		"invalid_utf8":    replace("77777.7", "77777.7-\xff"),
	}
	for name, body := range invalid {
		t.Run(name, func(t *testing.T) {
			r := httptest.NewRequest("PUT", wholesalePricePath, strings.NewReader(body))
			r.Header.Set("Content-Type", "application/json")
			if _, err := decodeWholesalePrice(r); !errors.Is(err, pricing.ErrInvalid) {
				t.Fatal("invalid wholesale framing accepted or unsanitized")
			}
		})
	}
	for i, headers := range [][]string{nil, {"text/json"}, {"application/json; charset=latin1"},
		{"application/json", "application/json"}, {"application/json; charset=utf-8; charset=utf-8"},
		{"application/json;"}} {
		t.Run(fmt.Sprintf("content_type_%d", i), func(t *testing.T) {
			r := httptest.NewRequest("PUT", wholesalePricePath, strings.NewReader(validWholesalePriceJSON))
			for _, h := range headers {
				r.Header.Add("Content-Type", h)
			}
			if _, err := decodeWholesalePrice(r); !errors.Is(err, pricing.ErrInvalid) {
				t.Fatal("invalid media framing accepted")
			}
		})
	}
	r = httptest.NewRequest("PUT", wholesalePricePath, nil)
	r.Header.Set("Content-Type", "application/json")
	r.Body = io.NopCloser(transferErrorReader{})
	if _, err := decodeWholesalePrice(r); !errors.Is(err, pricing.ErrInvalid) {
		t.Fatal("body read error exposed")
	}
	if _, err := decodeWholesalePrice(nil); !errors.Is(err, pricing.ErrInvalid) {
		t.Fatal("nil request accepted")
	}
}

func TestWholesalePriceQuery(t *testing.T) {
	for name, tc := range map[string]struct {
		raw  string
		want pricing.WholesaleQuery
		ok   bool
	}{
		"defaults":     {"", pricing.WholesaleQuery{Page: 1, PageSize: 10}, true},
		"all":          {"search=ns60&brand=TOYO&capacity=45&page=2&page_size=25", pricing.WholesaleQuery{Search: "ns60", Brand: "TOYO", Capacity: "45", Page: 2, PageSize: 25}, true},
		"capacity_dec": {"capacity=6.5", pricing.WholesaleQuery{Capacity: "6.5", Page: 1, PageSize: 10}, true},
		"decoded_text": {"search=TOYO%20MOTO", pricing.WholesaleQuery{Search: "TOYO MOTO", Page: 1, PageSize: 10}, true},
		"fifty":        {"page_size=50&page=3", pricing.WholesaleQuery{Page: 3, PageSize: 50}, true},
		"hundred":      {"page_size=100&page=2", pricing.WholesaleQuery{Page: 2, PageSize: 100}, true},
		// One page is one kind and it is always the battery: the wholesale amount belongs
		// to a battery, so a kind parameter is not part of this contract.
		"kind":           {"kind=battery", pricing.WholesaleQuery{}, false},
		"kind_other":     {"kind=other", pricing.WholesaleQuery{}, false},
		"polarity":       {"polarity=L", pricing.WholesaleQuery{}, false},
		"branch":         {"branch=2", pricing.WholesaleQuery{}, false},
		"unknown":        {"status=all", pricing.WholesaleQuery{}, false},
		"duplicate":      {"search=a&search=a", pricing.WholesaleQuery{}, false},
		"encoded_page":   {"page=%31", pricing.WholesaleQuery{}, false},
		"padded_page":    {"page=01", pricing.WholesaleQuery{}, false},
		"page_size":      {"page_size=20", pricing.WholesaleQuery{}, false},
		"page_size_over": {"page_size=101", pricing.WholesaleQuery{}, false},
		"page_zero":      {"page=0", pricing.WholesaleQuery{}, false},
		"page_bound":     {"page=1000001", pricing.WholesaleQuery{}, false},
		"blank_search":   {"search=", pricing.WholesaleQuery{}, false},
		"long_search":    {"search=" + strings.Repeat("a", 129), pricing.WholesaleQuery{}, false},
		"bad_capacity":   {"capacity=6,5", pricing.WholesaleQuery{}, false},
		"bad_escape":     {"search=%ZZ", pricing.WholesaleQuery{}, false},
		"nul":            {"search=a%00b", pricing.WholesaleQuery{}, false},
		"no_equals":      {"search", pricing.WholesaleQuery{}, false},
		"trailing":       {"search=a&", pricing.WholesaleQuery{}, false},
		"empty_section":  {"&&", pricing.WholesaleQuery{}, false},
	} {
		t.Run(name, func(t *testing.T) {
			got, err := wholesalePriceQuery(tc.raw)
			if tc.ok {
				if err != nil || got != tc.want {
					t.Fatalf("an admitted wholesale query was refused: %v", err)
				}
				return
			}
			if !errors.Is(err, pricing.ErrInvalid) {
				t.Fatal("an inadmissible wholesale query was accepted")
			}
		})
	}
}

// TestWholesalePriceFailureMapping pins the code map of this slice: invalid input is
// invalid_request, a non-warehouse caller keeps the price list's forbidden, and nothing
// else leaks.
func TestWholesalePriceFailureMapping(t *testing.T) {
	for _, tc := range []struct {
		err    error
		status int
		code   string
	}{
		{pricing.ErrInvalid, 400, "invalid_request"},
		{pricing.ErrForbidden, 403, "forbidden"},
		{pricing.ErrUnavailable, 503, "service_unavailable"},
		{fmt.Errorf("opaque failure"), 503, "service_unavailable"},
	} {
		w := httptest.NewRecorder()
		wholesalePriceFailure(w, fmt.Errorf("wrapped: %w", tc.err))
		expectTransferError(t, w, tc.status, tc.code)
	}
}

func wholesaleWriteResult() pricing.WholesaleResult {
	return pricing.WholesaleResult{CatalogEntryID: 1, Price: "77777.70"}
}

func wholesaleMatrixValue() pricing.WholesaleMatrix {
	written := time.Date(2026, 11, 4, 10, 0, 0, 0, time.UTC)
	return pricing.WholesaleMatrix{
		Rows: []pricing.WholesaleRow{
			{
				CatalogEntryID: 1, Brand: "TOYO", Model: "NS40ZL", Capacity: "40",
				Polarities: []string{"L", "R"}, Cells: []string{"B4", "C4", "D4"},
				Wholesale: &pricing.WholesalePrice{
					Price: "77777.70", UpdatedAt: written, UpdatedByAccountID: 1,
					UpdatedByDisplayName: "Almacén",
				},
			},
			{
				CatalogEntryID: 2, Brand: "TOYO", Model: "NS60L", Capacity: "45",
				Polarities: []string{"L", "R"}, Cells: []string{"B4", "C5", "D5"},
			},
		},
		Page: 1, PageSize: 10, Total: 76,
	}
}

func TestWholesalePriceWriteRecord(t *testing.T) {
	record, err := wholesalePriceRecord(wholesaleWriteResult())
	if err != nil {
		t.Fatalf("a complete applied amount must be described: %v", err)
	}
	if record.CatalogEntryID != 1 || record.Price != "77777.70" {
		t.Fatalf("write record does not match the frozen contract: %+v", record)
	}
	mutate := func(change func(*pricing.WholesaleResult)) pricing.WholesaleResult {
		value := wholesaleWriteResult()
		change(&value)
		return value
	}
	for name, result := range map[string]pricing.WholesaleResult{
		"zero_entry":   mutate(func(v *pricing.WholesaleResult) { v.CatalogEntryID = 0 }),
		"entry_bound":  mutate(func(v *pricing.WholesaleResult) { v.CatalogEntryID = 2147483648 }),
		"money_digits": mutate(func(v *pricing.WholesaleResult) { v.Price = "77777" }),
		"money_float":  mutate(func(v *pricing.WholesaleResult) { v.Price = "77777.7" }),
		"money_zero":   mutate(func(v *pricing.WholesaleResult) { v.Price = "0.00" }),
		"money_empty":  mutate(func(v *pricing.WholesaleResult) { v.Price = "" }),
	} {
		if _, err := wholesalePriceRecord(result); !errors.Is(err, pricing.ErrUnavailable) {
			t.Fatalf("%s must fail closed", name)
		}
	}
}

func TestWholesalePriceMatrixRecord(t *testing.T) {
	record, err := wholesalePriceMatrixRecord(wholesaleMatrixValue())
	if err != nil {
		t.Fatalf("a complete wholesale page must be described: %v", err)
	}
	if len(record.Rows) != 2 || record.Total != 76 || record.Page != 1 || record.PageSize != 10 {
		t.Fatalf("wholesale record does not match the frozen contract: %+v", record)
	}
	first, second := record.Rows[0], record.Rows[1]
	if first.Kind != catalog.BatteryKind || first.CatalogEntryID != 1 || first.Brand != "TOYO" ||
		first.Model != "NS40ZL" || first.Capacity != "40" || len(first.Polarities) != 2 ||
		len(first.Cells) != 3 {
		t.Fatalf("wholesale row does not match the frozen contract: %+v", first)
	}
	if first.WholesalePrice == nil || first.WholesalePrice.Price != "77777.70" ||
		first.WholesalePrice.UpdatedAt != "2026-11-04T10:00:00Z" ||
		first.WholesalePrice.UpdatedByAccountID != 1 ||
		first.WholesalePrice.UpdatedByDisplayName != "Almacén" {
		t.Fatalf("wholesale amount does not match the frozen contract: %+v", first.WholesalePrice)
	}
	// Absence is a JSON null, never zero and never an empty object.
	if second.WholesalePrice != nil {
		t.Fatalf("a battery without an amount must report its absence: %+v", second)
	}
	encoded, err := json.Marshal(record)
	if err != nil {
		t.Fatalf("the record is not encodable: %v", err)
	}
	var wire struct {
		Rows []map[string]json.RawMessage `json:"rows"`
	}
	if json.Unmarshal(encoded, &wire) != nil || len(wire.Rows) != 2 {
		t.Fatalf("the record is not decodable: %s", encoded)
	}
	if len(wire.Rows[0]) != 8 || string(wire.Rows[0]["wholesale_price"]) == "null" {
		t.Fatalf("wholesale row whitelist changed: %s", wire.Rows[0])
	}
	if string(wire.Rows[1]["wholesale_price"]) != "null" {
		t.Fatalf("the absent amount must be a null: %s", wire.Rows[1])
	}
	mutate := func(change func(*pricing.WholesaleMatrix)) pricing.WholesaleMatrix {
		value := wholesaleMatrixValue()
		change(&value)
		return value
	}
	for name, matrix := range map[string]pricing.WholesaleMatrix{
		"bad_page":       mutate(func(m *pricing.WholesaleMatrix) { m.Page = 0 }),
		"bad_size":       mutate(func(m *pricing.WholesaleMatrix) { m.PageSize = 15 }),
		"negative_total": mutate(func(m *pricing.WholesaleMatrix) { m.Total = -1 }),
		"page_overflow":  mutate(func(m *pricing.WholesaleMatrix) { m.Total = 1 }),
		"row_zero":       mutate(func(m *pricing.WholesaleMatrix) { m.Rows[0].CatalogEntryID = 0 }),
		"row_bound":      mutate(func(m *pricing.WholesaleMatrix) { m.Rows[0].CatalogEntryID = 2147483648 }),
		"row_order":      mutate(func(m *pricing.WholesaleMatrix) { m.Rows[1].CatalogEntryID = 1 }),
		"empty_brand":    mutate(func(m *pricing.WholesaleMatrix) { m.Rows[0].Brand = "" }),
		"nul_brand":      mutate(func(m *pricing.WholesaleMatrix) { m.Rows[0].Brand = "CA\x00R" }),
		"empty_model":    mutate(func(m *pricing.WholesaleMatrix) { m.Rows[0].Model = "" }),
		"capacity":       mutate(func(m *pricing.WholesaleMatrix) { m.Rows[0].Capacity = "0" }),
		"polarity":       mutate(func(m *pricing.WholesaleMatrix) { m.Rows[0].Polarities = []string{"X"} }),
		"polarity_order": mutate(func(m *pricing.WholesaleMatrix) { m.Rows[0].Polarities = []string{"R", "L"} }),
		"polarity_nil":   mutate(func(m *pricing.WholesaleMatrix) { m.Rows[0].Polarities = nil }),
		"cells":          mutate(func(m *pricing.WholesaleMatrix) { m.Rows[0].Cells = []string{"B5", "C5"} }),
		"cells_nil":      mutate(func(m *pricing.WholesaleMatrix) { m.Rows[0].Cells = nil }),
		"cells_empty":    mutate(func(m *pricing.WholesaleMatrix) { m.Rows[0].Cells = []string{"", "C5", "D5"} }),
		"amount_digits":  mutate(func(m *pricing.WholesaleMatrix) { m.Rows[0].Wholesale.Price = "77777" }),
		"amount_zero":    mutate(func(m *pricing.WholesaleMatrix) { m.Rows[0].Wholesale.Price = "0.00" }),
		"amount_updated": mutate(func(m *pricing.WholesaleMatrix) { m.Rows[0].Wholesale.UpdatedAt = time.Time{} }),
		"amount_account": mutate(func(m *pricing.WholesaleMatrix) { m.Rows[0].Wholesale.UpdatedByAccountID = 0 }),
	} {
		if _, err := wholesalePriceMatrixRecord(matrix); !errors.Is(err, pricing.ErrUnavailable) {
			t.Fatalf("%s must fail closed", name)
		}
	}
}

// TestWholesalePriceConstructor pins the mounting of the second collection: both price
// routes are served, every path that merely shares the catalogue prefix is forwarded
// untouched, and a factory without the store serves neither.
func TestWholesalePriceConstructor(t *testing.T) {
	cfg := transferConfig(t)
	store := pricing.New(&pgxpool.Pool{})
	base := &branchPriceRecorder{}
	handler, err := NewWithBranchPrices(base, &auth.Service{}, cfg, store)
	if err != nil || handler == nil {
		t.Fatal("the price constructor is unavailable")
	}
	// Both collections belong to this wrapper, and both need a session.
	for _, target := range []string{"/api/catalog/prices", wholesalePricePath} {
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest("GET", target, nil))
		expectTransferError(t, w, 401, "unauthenticated")
	}
	forwarded := []string{"/api/catalog", "/api/catalog/batteries", "/api/catalog/products",
		"/api/catalog/wholesale", wholesalePricePath + "-x", "/api/sales/sellable"}
	for _, target := range forwarded {
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest("GET", target, nil))
		if w.Code != http.StatusNoContent {
			t.Fatalf("%s must be forwarded to the composed handler", target)
		}
	}
	if base.calls != len(forwarded) {
		t.Fatalf("forwarding changed: %d", base.calls)
	}
	// An ambiguous path of either collection never reaches a handler.
	for _, target := range []string{
		wholesalePricePath + "/", wholesalePricePath + "//", wholesalePricePath + "/./",
		wholesalePricePath + "/../prices", "/api/catalog/%77holesale-prices",
		"/api/catalog/wholesale%2dprices", "/api/catalog/prices/", "/api/catalog/%70rices",
	} {
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest("GET", target, nil))
		expectTransferError(t, w, 404, "not_found")
	}
	// Without the price wrapper neither collection is served, exactly like ingress on the
	// legacy factories.
	legacy, err := NewWithStockEntries(&auth.Service{}, cfg, inventory.New(&pgxpool.Pool{}),
		transfers.New(&pgxpool.Pool{}), stockentries.New(&pgxpool.Pool{}), nil,
		stockadjustments.New(&pgxpool.Pool{}))
	if err != nil || legacy == nil {
		t.Fatal("stock entry constructor unavailable")
	}
	for _, target := range []string{"/api/catalog/prices", wholesalePricePath} {
		w := httptest.NewRecorder()
		legacy.ServeHTTP(w, httptest.NewRequest("GET", target, nil))
		if w.Code != 404 {
			t.Fatalf("a factory without the price store must not serve %s", target)
		}
	}
}
