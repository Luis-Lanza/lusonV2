package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"

	"luson/api/internal/auth"
	"luson/api/internal/bootstrap"
	"luson/api/internal/config"
	"luson/api/internal/testpg"
	"luson/api/internal/wholesale"
)

// wholesaleSalesFixture mounts the wholesale sale beside the business book it names, over an
// isolated database with the three provisioned accounts, so the real session authority, the
// real store and the frozen wire shapes are exercised together.
func wholesaleSalesFixture(t *testing.T) *businessHTTPFixture {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	t.Cleanup(cancel)
	p := testpg.Open(t)
	if bootstrap.Initialize(ctx, p, config.LocalTrial) != nil {
		t.Fatal("wholesale sale HTTP fixture initialization failed")
	}
	credentials := make([]bootstrap.Credentials, 3)
	for i := range credentials {
		credentials[i] = bootstrap.Credentials{Username: "u" + testpg.Random(t)[:20], Password: testpg.Random(t)}
	}
	if bootstrap.Provision(ctx, p, credentials) != nil {
		t.Fatal("wholesale sale HTTP provisioning failed")
	}
	if _, err := p.Exec(ctx, `UPDATE auth_accounts SET must_change_password=false`); err != nil {
		t.Fatal("wholesale sale HTTP operational fixture setup failed")
	}
	service, err := auth.New(p, nil)
	if err != nil {
		t.Fatal("wholesale sale HTTP auth fixture failed")
	}
	f := &businessHTTPFixture{ctx: ctx, p: p, cfg: transferConfig(t), tokens: make([]string, 3)}
	for i, c := range credentials {
		_, token, err := service.Login(ctx, c.Username, c.Password, fmt.Sprintf("127.0.0.%d", i+1), "")
		if err != nil {
			t.Fatal("wholesale sale HTTP login failed")
		}
		f.tokens[i] = token
	}
	base := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusTeapot)
		_, _ = w.Write([]byte("base"))
	})
	book, err := NewWithBusinesses(base, service, f.cfg, wholesale.New(p))
	if err != nil {
		t.Fatal("wholesale sale HTTP constructor failed")
	}
	f.handler, err = NewWithWholesaleSales(book, service, f.cfg, wholesale.New(p))
	if err != nil {
		t.Fatal("wholesale sale HTTP constructor failed")
	}
	return f
}

// pricedBattery writes the warehouse's own amount for the fixture's first battery, so a sale
// of it is a sale the schema admits (S3).
func (f *businessHTTPFixture) pricedBattery(t *testing.T, entry int32, price string) {
	t.Helper()
	if _, err := f.p.Exec(f.ctx, `INSERT INTO wholesale_prices(catalog_entry_id,price,
 updated_by_account_id) VALUES($1,$2::numeric,1)
 ON CONFLICT (catalog_entry_id) DO UPDATE SET price=excluded.price`, entry, price); err != nil {
		t.Fatal("wholesale price fixture failed")
	}
}

// unpricedBattery is a battery of the catalogue whose entry carries no wholesale amount, so a
// line naming it is refused as not priced (S4).
func (f *businessHTTPFixture) unpricedBattery(t *testing.T) int32 {
	t.Helper()
	var variant int32
	if err := f.p.QueryRow(f.ctx, `SELECT variant.id FROM catalog_variants variant
 JOIN inventory_balances balance ON balance.variant_id=variant.id AND balance.location_id=1
 WHERE variant.catalog_entry_id<>1 AND balance.existing>0 ORDER BY variant.id LIMIT 1`).
		Scan(&variant); err != nil {
		t.Fatalf("the unpriced battery fixture failed: %v", err)
	}
	return variant
}

// saleSnapshot captures everything a sale writes, so a refused request is proven to leave
// nothing behind: no header, no line, no payment and no stock movement.
func (f *businessHTTPFixture) saleSnapshot(t *testing.T) string {
	t.Helper()
	var data string
	if err := f.p.QueryRow(f.ctx, `SELECT jsonb_build_object(
 'sales',(SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY to_jsonb(s)),'[]'::jsonb) FROM wholesale_sales s),
 'lines',(SELECT coalesce(jsonb_agg(to_jsonb(l) ORDER BY to_jsonb(l)),'[]'::jsonb) FROM wholesale_sale_lines l),
 'collections',(SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY to_jsonb(c)),'[]'::jsonb) FROM wholesale_collections c),
 'stock',(SELECT coalesce(jsonb_agg(to_jsonb(b) ORDER BY to_jsonb(b)),'[]'::jsonb) FROM inventory_balances b))::text`).
		Scan(&data); err != nil {
		t.Fatal("the sale snapshot failed")
	}
	return data
}

// rejectedSale proves a refused request answered the frozen error and wrote nothing.
func (f *businessHTTPFixture) rejectedSale(t *testing.T, r *http.Request, status int, code string) {
	t.Helper()
	before := f.saleSnapshot(t)
	w := f.serve(t, r)
	expectTransferError(t, w, status, code)
	if f.saleSnapshot(t) != before {
		t.Fatalf("%s %s changed stored state", r.Method, r.URL.Path)
	}
}

// businessRecord is one created business of the registry, through the book's own route.
func (f *businessHTTPFixture) businessRecord(t *testing.T, name string) int64 {
	t.Helper()
	return f.created(t, name, "555-1234", "J-12345678-9", "Av. Principal 100")
}

// saleDetail admits only the frozen document shape: fourteen keys, canonical money everywhere
// money belongs and one marked line and payment shape.
func saleDetail(t *testing.T, w *httptest.ResponseRecorder, status int) map[string]json.RawMessage {
	t.Helper()
	if w.Code != status || w.Header().Get("Content-Type") != "application/json" {
		t.Fatalf("wholesale sale response mismatch: status=%d body=%s", w.Code, w.Body.String())
	}
	var record map[string]json.RawMessage
	if json.Unmarshal(w.Body.Bytes(), &record) != nil {
		t.Fatalf("the sale is not an object: %s", w.Body.String())
	}
	for _, key := range []string{"id", "number", "business", "status", "total", "collected_at_issue",
		"collected", "balance", "issued_at", "issued_by", "cancelled_at", "cancellation_motive",
		"lines", "collections"} {
		if _, ok := record[key]; !ok {
			t.Fatalf("the sale whitelist is incomplete: %s (%s)", key, w.Body.String())
		}
	}
	if len(record) != 14 {
		t.Fatalf("the sale whitelist changed: %s", w.Body.String())
	}
	return record
}

// saleMoneyIn admits only canonical money text, never a JSON number and never a float (S16).
func saleMoneyIn(t *testing.T, raw json.RawMessage) string {
	t.Helper()
	if !regexp.MustCompile(`^"[0-9]+\.[0-9]{2}"$`).MatchString(string(raw)) {
		t.Fatalf("%s is not canonical money text", raw)
	}
	var text string
	if json.Unmarshal(raw, &text) != nil {
		t.Fatalf("%s is not money text", raw)
	}
	return text
}

// saleIssueBody is the one document this contract admits: a business, what was collected on
// the spot and the lines with a quantity. It carries no price, because the sale has none (S3).
func saleIssueBody(businessID int64, collected string, lines string) string {
	return `{"business_id":` + strconv.FormatInt(businessID, 10) +
		`,"collected_at_issue":"` + collected + `","lines":` + lines + `}`
}

// TestWholesaleSaleRoutesShapes is the frozen contract of this slice: a sale is issued with a
// quantity per line and the price the catalogue holds (S1, S3), it states what was collected
// on the spot (S10), it carries the number the database allocated (S9) and the business of the
// registry (S6).
func TestWholesaleSaleRoutesShapes(t *testing.T) {
	f := wholesaleSalesFixture(t)
	f.pricedBattery(t, 1, "5000.00")
	norte := f.businessRecord(t, "Distribuidora Norte")

	w := f.serve(t, f.request(1, http.MethodPost, wholesaleSaleRoutePath,
		saleIssueBody(norte, "0.00", `[{"variant_id":1,"quantity":2}]`)))
	record := saleDetail(t, w, http.StatusCreated)
	if string(record["number"]) != `"VM-1-000001"` || string(record["status"]) != `"issued"` {
		t.Fatalf("the first document of the warehouse is VM-1-000001: %s", w.Body.String())
	}
	if got := saleMoneyIn(t, record["total"]); got != "10000.00" {
		t.Fatalf("the total is the money of its lines: %s", w.Body.String())
	}
	if got := saleMoneyIn(t, record["collected_at_issue"]); got != "0.00" {
		t.Fatalf("the document states what was collected on the spot: %s", w.Body.String())
	}
	if got := saleMoneyIn(t, record["collected"]); got != "0.00" {
		t.Fatalf("nothing was collected after the issue: %s", w.Body.String())
	}
	if got := saleMoneyIn(t, record["balance"]); got != "10000.00" {
		t.Fatalf("the balance is the total minus what was collected: %s", w.Body.String())
	}
	if string(record["cancelled_at"]) != "null" || string(record["cancellation_motive"]) != `""` {
		t.Fatalf("a new document carries no cancellation: %s", w.Body.String())
	}
	// The business of the registry travels with its record and its own balance.
	var business map[string]json.RawMessage
	if json.Unmarshal(record["business"], &business) != nil || len(business) != 8 {
		t.Fatalf("the business is not the registry's record: %s", w.Body.String())
	}
	if string(business["name"]) != `"Distribuidora Norte"` ||
		saleMoneyIn(t, business["balance"]) != "10000.00" {
		t.Fatalf("the sale must carry the business it names: %s", w.Body.String())
	}
	// The line states the battery it sold, the quantity and the frozen money.
	var lines []map[string]json.RawMessage
	if json.Unmarshal(record["lines"], &lines) != nil || len(lines) != 1 {
		t.Fatalf("the document carries its lines: %s", w.Body.String())
	}
	if len(lines[0]) != 9 || string(lines[0]["variant_id"]) != "1" ||
		string(lines[0]["quantity"]) != "2" || saleMoneyIn(t, lines[0]["unit_price"]) != "5000.00" ||
		saleMoneyIn(t, lines[0]["subtotal"]) != "10000.00" ||
		string(lines[0]["polarity"]) == `""` || string(lines[0]["capacity_ah"]) == `""` {
		t.Fatalf("the line does not publish its battery and its frozen price: %s", w.Body.String())
	}
	// S13: no serial, no warranty and no unit of any kind travels with the document.
	for _, forbidden := range []string{"serial", "warranty", "sale_units", "unit_price_at_issue"} {
		if strings.Contains(w.Body.String(), forbidden) {
			t.Fatalf("the wholesale sale states no %s: %s", forbidden, w.Body.String())
		}
	}
	// A payment is registered against the named sale and the detail states the money again.
	w = f.serve(t, f.request(1, http.MethodPost, wholesaleSaleRoutePath+"/1/collections",
		`{"amount":"4000.00","method":"cash"}`))
	if w.Code != http.StatusCreated {
		t.Fatalf("a payment inside the balance must be registered: %d %s", w.Code, w.Body.String())
	}
	var payment map[string]json.RawMessage
	if json.Unmarshal(w.Body.Bytes(), &payment) != nil || len(payment) != 6 {
		t.Fatalf("the payment whitelist changed: %s", w.Body.String())
	}
	for _, key := range []string{"id", "sale_id", "amount", "method", "collected_at",
		"registered_by_account_id"} {
		if _, ok := payment[key]; !ok {
			t.Fatalf("the payment whitelist is incomplete: %s (%s)", key, w.Body.String())
		}
	}
	if string(payment["sale_id"]) != "1" || saleMoneyIn(t, payment["amount"]) != "4000.00" ||
		string(payment["method"]) != `"cash"` {
		t.Fatalf("the registered payment does not match the request: %s", w.Body.String())
	}
	w = f.serve(t, f.request(1, http.MethodGet, wholesaleSaleRoutePath+"/1", ""))
	detail := saleDetail(t, w, http.StatusOK)
	if saleMoneyIn(t, detail["collected"]) != "4000.00" ||
		saleMoneyIn(t, detail["balance"]) != "6000.00" {
		t.Fatalf("the detail states the money after the payment: %s", w.Body.String())
	}
	var payments []map[string]json.RawMessage
	if json.Unmarshal(detail["collections"], &payments) != nil || len(payments) != 1 {
		t.Fatalf("the detail carries the payments of the sale: %s", w.Body.String())
	}
	// The history is one page of the frozen shape.
	w = f.serve(t, f.request(1, http.MethodGet, wholesaleSaleRoutePath, ""))
	var page map[string]json.RawMessage
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &page) != nil || len(page) != 4 {
		t.Fatalf("the history page whitelist changed: %s", w.Body.String())
	}
	for _, key := range []string{"sales", "page", "page_size", "total"} {
		if _, ok := page[key]; !ok {
			t.Fatalf("the history page is incomplete: %s (%s)", key, w.Body.String())
		}
	}
	var rows []map[string]json.RawMessage
	if json.Unmarshal(page["sales"], &rows) != nil || len(rows) != 1 || len(rows[0]) != 11 {
		t.Fatalf("the history row whitelist changed: %s", w.Body.String())
	}
	for _, key := range []string{"id", "number", "business_id", "business_name", "status", "total",
		"collected", "balance", "issued_at", "cancelled_at", "cancellation_motive"} {
		if _, ok := rows[0][key]; !ok {
			t.Fatalf("the history row is incomplete: %s (%s)", key, w.Body.String())
		}
	}
	if string(rows[0]["number"]) != `"VM-1-000001"` ||
		string(rows[0]["business_name"]) != `"Distribuidora Norte"` ||
		saleMoneyIn(t, rows[0]["balance"]) != "6000.00" {
		t.Fatalf("the history row must state the document: %s", w.Body.String())
	}
}

// TestWholesaleSaleNoPriceField is S3 as a rule: the sale has no price field, so naming any
// of the price tokens is an invalid request and nothing is written -- at the top of the body
// and inside a line.
func TestWholesaleSaleNoPriceField(t *testing.T) {
	f := wholesaleSalesFixture(t)
	f.pricedBattery(t, 1, "5000.00")
	norte := f.businessRecord(t, "Distribuidora Norte")
	for _, token := range []string{"unit_price", "price", "min_price", "suggested_price",
		"subtotal", "total"} {
		t.Run(token, func(t *testing.T) {
			f.rejectedSale(t, f.request(1, http.MethodPost, wholesaleSaleRoutePath,
				`{"business_id":`+strconv.FormatInt(norte, 10)+`,"collected_at_issue":"0.00","`+
					token+`":"5000.00","lines":[{"variant_id":1,"quantity":1}]}`),
				400, "invalid_request")
			f.rejectedSale(t, f.request(1, http.MethodPost, wholesaleSaleRoutePath,
				saleIssueBody(norte, "0.00", `[{"variant_id":1,"quantity":1,"`+token+`":"5000.00"}]`)),
				400, "invalid_request")
		})
	}
	// A price cannot ride along as a number of the line either, and the document carries no
	// actor of its own: authority is the session's (S17).
	for name, body := range map[string]string{
		"numeric_price":         saleIssueBody(norte, "0.00", `[{"variant_id":1,"quantity":1,"price":5000}]`),
		"actor":                 `{"business_id":1,"collected_at_issue":"0.00","issued_by_account_id":1,"lines":[{"variant_id":1,"quantity":1}]}`,
		"number":                `{"business_id":1,"number":"VM-1-000009","collected_at_issue":"0.00","lines":[{"variant_id":1,"quantity":1}]}`,
		"location":              `{"business_id":1,"location_id":2,"collected_at_issue":"0.00","lines":[{"variant_id":1,"quantity":1}]}`,
		"customer":              `{"business_id":1,"customer_name":"Juan","collected_at_issue":"0.00","lines":[{"variant_id":1,"quantity":1}]}`,
		"status":                `{"business_id":1,"status":"cancelled","collected_at_issue":"0.00","lines":[{"variant_id":1,"quantity":1}]}`,
		"warranty":              `{"business_id":1,"collected_at_issue":"0.00","warranty_number":"W-1","lines":[{"variant_id":1,"quantity":1}]}`,
		"serial":                saleIssueBody(norte, "0.00", `[{"variant_id":1,"quantity":1,"serial":"ABC123"}]`),
		"missing_business":      `{"collected_at_issue":"0.00","lines":[{"variant_id":1,"quantity":1}]}`,
		"missing_collected":     `{"business_id":1,"lines":[{"variant_id":1,"quantity":1}]}`,
		"missing_lines":         `{"business_id":1,"collected_at_issue":"0.00"}`,
		"empty_lines":           saleIssueBody(1, "0.00", `[]`),
		"line_without_quantity": saleIssueBody(1, "0.00", `[{"variant_id":1}]`),
		"line_without_variant":  saleIssueBody(1, "0.00", `[{"quantity":1}]`),
		"duplicate_variant": saleIssueBody(1, "0.00",
			`[{"variant_id":1,"quantity":1},{"variant_id":1,"quantity":2}]`),
		"duplicate_line_key": saleIssueBody(1, "0.00", `[{"variant_id":1,"variant_id":2,"quantity":1}]`),
		"duplicate_top_key":  `{"business_id":1,"business_id":2,"collected_at_issue":"0.00","lines":[{"variant_id":1,"quantity":1}]}`,
		"escaped_duplicate":  `{"business_id":1,"\u0062usiness_id":2,"collected_at_issue":"0.00","lines":[{"variant_id":1,"quantity":1}]}`,
		"collected_number":   `{"business_id":1,"collected_at_issue":0,"lines":[{"variant_id":1,"quantity":1}]}`,
		"collected_float":    `{"business_id":1,"collected_at_issue":"0.001","lines":[{"variant_id":1,"quantity":1}]}`,
		"quantity_text":      saleIssueBody(1, "0.00", `[{"variant_id":1,"quantity":"1"}]`),
		"quantity_zero":      saleIssueBody(1, "0.00", `[{"variant_id":1,"quantity":0}]`),
		"quantity_negative":  saleIssueBody(1, "0.00", `[{"variant_id":1,"quantity":-1}]`),
		"quantity_padded":    saleIssueBody(1, "0.00", `[{"variant_id":1,"quantity":"01"}]`),
		"variant_padded":     saleIssueBody(1, "0.00", `[{"variant_id":"01","quantity":1}]`),
		"business_zero":      saleIssueBody(0, "0.00", `[{"variant_id":1,"quantity":1}]`),
		"business_text":      `{"business_id":"uno","collected_at_issue":"0.00","lines":[{"variant_id":1,"quantity":1}]}`,
		"lines_object":       `{"business_id":1,"collected_at_issue":"0.00","lines":{"variant_id":1}}`,
		"array":              `[]`,
		"null":               `null`,
		"empty":              `{}`,
		"trailing":           saleIssueBody(1, "0.00", `[{"variant_id":1,"quantity":1}]`) + `{}`,
		"oversized":          `{"business_id":1}` + strings.Repeat(" ", 8<<10),
	} {
		t.Run(name, func(t *testing.T) {
			f.rejectedSale(t, f.request(1, http.MethodPost, wholesaleSaleRoutePath, body),
				400, "invalid_request")
		})
	}
	// The framing is the one the other warehouse writes already use.
	r := f.request(1, http.MethodPost, wholesaleSaleRoutePath,
		saleIssueBody(norte, "0.00", `[{"variant_id":1,"quantity":1}]`))
	r.Header.Set("Content-Type", "text/json")
	f.rejectedSale(t, r, 400, "invalid_request")
	// A write never carries a query string.
	f.rejectedSale(t, f.request(1, http.MethodPost, wholesaleSaleRoutePath+"?page=1",
		saleIssueBody(norte, "0.00", `[{"variant_id":1,"quantity":1}]`)), 400, "invalid_request")
}

// TestWholesaleSaleRefusals pins the causes the product already publishes: a battery without
// a wholesale price is `not_priced` (S4), a warehouse that cannot cover a line is
// `insufficient_stock` (S8), a business that left the registry is refused by name (S6), and
// every one of them writes nothing at all.
func TestWholesaleSaleRefusals(t *testing.T) {
	f := wholesaleSalesFixture(t)
	f.pricedBattery(t, 1, "5000.00")
	norte := f.businessRecord(t, "Distribuidora Norte")
	retired := f.businessRecord(t, "Distribuidora Retirada")
	if w := f.serve(t, f.request(1, http.MethodPost, businessRoutePath+"/"+
		strconv.FormatInt(retired, 10)+"/retirement", "")); w.Code != http.StatusOK {
		t.Fatalf("the retirement fixture failed: %d %s", w.Code, w.Body.String())
	}
	// A battery without a wholesale amount is not sellable wholesale (S4).
	unpriced := f.unpricedBattery(t)
	before := f.saleSnapshot(t)
	w := f.serve(t, f.request(1, http.MethodPost, wholesaleSaleRoutePath,
		saleIssueBody(norte, "0.00", `[{"variant_id":`+strconv.Itoa(int(unpriced))+`,"quantity":1}]`)))
	if w.Code != 409 || w.Body.String() !=
		`{"error":"not_priced","variant_id":`+strconv.Itoa(int(unpriced))+`}`+"\n" {
		t.Fatalf("an unpriced battery answered %d %q", w.Code, w.Body.String())
	}
	if f.saleSnapshot(t) != before {
		t.Fatal("an unpriced battery writes nothing")
	}
	// Selling more than the warehouse holds is the published insufficient_stock (S8).
	w = f.serve(t, f.request(1, http.MethodPost, wholesaleSaleRoutePath,
		saleIssueBody(norte, "0.00", `[{"variant_id":1,"quantity":19}]`)))
	if w.Code != 409 || w.Body.String() != `{"error":"insufficient_stock","variant_id":1}`+"\n" {
		t.Fatalf("overselling answered %d %q", w.Code, w.Body.String())
	}
	if f.saleSnapshot(t) != before {
		t.Fatal("a refused sale writes no header, no line and no stock movement")
	}
	// A retired business is refused by its own identity, in the shape the branch price list
	// gives a retired branch (S6).
	w = f.serve(t, f.request(1, http.MethodPost, wholesaleSaleRoutePath,
		saleIssueBody(retired, "0.00", `[{"variant_id":1,"quantity":1}]`)))
	if w.Code != 400 || w.Body.String() !=
		`{"error":"retired_business","business_id":`+strconv.FormatInt(retired, 10)+`}`+"\n" {
		t.Fatalf("a retired business answered %d %q", w.Code, w.Body.String())
	}
	if f.saleSnapshot(t) != before {
		t.Fatal("a refused business writes nothing")
	}
	// An unknown business, an unknown variant, a collection above the total and a document
	// that is not a battery are invalid requests.
	for name, body := range map[string]string{
		"unknown_business": saleIssueBody(norte+1000, "0.00", `[{"variant_id":1,"quantity":1}]`),
		"unknown_variant":  saleIssueBody(norte, "0.00", `[{"variant_id":999999,"quantity":1}]`),
		"collected_above":  saleIssueBody(norte, "5000.01", `[{"variant_id":1,"quantity":1}]`),
	} {
		t.Run(name, func(t *testing.T) {
			f.rejectedSale(t, f.request(1, http.MethodPost, wholesaleSaleRoutePath, body),
				400, "invalid_request")
		})
	}
	// The document is the warehouse's: a branch is refused on it exactly like the book.
	w = f.serve(t, f.request(2, http.MethodPost, wholesaleSaleRoutePath,
		saleIssueBody(norte, "0.00", `[{"variant_id":1,"quantity":1}]`)))
	expectTransferError(t, w, 403, "forbidden")
	// An unknown document is not found, on the detail and on the actions.
	for name, r := range map[string]*http.Request{
		"detail":       f.request(1, http.MethodGet, wholesaleSaleRoutePath+"/999", ""),
		"collection":   f.request(1, http.MethodPost, wholesaleSaleRoutePath+"/999/collections", `{"amount":"1.00","method":"cash"}`),
		"cancellation": f.request(1, http.MethodPost, wholesaleSaleRoutePath+"/999/cancellation", `{"motive":"error"}`),
	} {
		t.Run(name, func(t *testing.T) {
			f.rejectedSale(t, r, 404, "not_found")
		})
	}
}

// TestWholesaleSaleCollections is S10: a payment names its sale, states one method the product
// already has, refuses `mixed`, refuses to exceed the balance, refuses a cancelled sale and
// leaves the account settled to the cent when it fits exactly.
func TestWholesaleSaleCollections(t *testing.T) {
	f := wholesaleSalesFixture(t)
	f.pricedBattery(t, 1, "1234.55")
	norte := f.businessRecord(t, "Distribuidora Norte")
	w := f.serve(t, f.request(1, http.MethodPost, wholesaleSaleRoutePath,
		saleIssueBody(norte, "0.01", `[{"variant_id":1,"quantity":3}]`)))
	record := saleDetail(t, w, http.StatusCreated)
	if saleMoneyIn(t, record["total"]) != "3703.65" ||
		saleMoneyIn(t, record["balance"]) != "3703.64" {
		t.Fatalf("the document does not state its money: %s", w.Body.String())
	}
	// A payment above the balance is refused and names the balance (S10).
	before := f.saleSnapshot(t)
	w = f.serve(t, f.request(1, http.MethodPost, wholesaleSaleRoutePath+"/1/collections",
		`{"amount":"3703.65","method":"cash"}`))
	if w.Code != 400 || w.Body.String() !=
		`{"error":"exceeds_balance","sale_id":1,"balance":"3703.64"}`+"\n" {
		t.Fatalf("a payment above the balance answered %d %q", w.Code, w.Body.String())
	}
	if f.saleSnapshot(t) != before {
		t.Fatal("a refused payment writes nothing")
	}
	// A collection is one payment of cash or transfer, so card, `mixed` and the other
	// methods are invalid.
	for name, body := range map[string]string{
		"card":           `{"amount":"1.00","method":"card"}`,
		"mixed":          `{"amount":"1.00","method":"mixed"}`,
		"uppercase":      `{"amount":"1.00","method":"CASH"}`,
		"unknown":        `{"amount":"1.00","method":"voucher"}`,
		"zero":           `{"amount":"0.00","method":"cash"}`,
		"negative":       `{"amount":"-1.00","method":"cash"}`,
		"number":         `{"amount":1,"method":"cash"}`,
		"precision":      `{"amount":"1.001","method":"cash"}`,
		"missing_amount": `{"method":"cash"}`,
		"missing_method": `{"amount":"1.00"}`,
		"actor":          `{"amount":"1.00","method":"cash","registered_by_account_id":2}`,
		"date":           `{"amount":"1.00","method":"cash","collected_at":"2020-01-01T00:00:00Z"}`,
		"duplicate":      `{"amount":"1.00","amount":"2.00","method":"cash"}`,
		"trailing":       `{"amount":"1.00","method":"cash"}{}`,
	} {
		t.Run(name, func(t *testing.T) {
			f.rejectedSale(t, f.request(1, http.MethodPost, wholesaleSaleRoutePath+"/1/collections", body),
				400, "invalid_request")
		})
	}
	// Collecting exactly the balance settles the document and never goes negative.
	for name, amount := range map[string]string{"first": "703.64", "second": "3000.00"} {
		w = f.serve(t, f.request(1, http.MethodPost, wholesaleSaleRoutePath+"/1/collections",
			`{"amount":"`+amount+`","method":"transfer"}`))
		if w.Code != http.StatusCreated {
			t.Fatalf("%s payment inside the balance answered %d %s", name, w.Code, w.Body.String())
		}
	}
	w = f.serve(t, f.request(1, http.MethodGet, wholesaleSaleRoutePath+"/1", ""))
	detail := saleDetail(t, w, http.StatusOK)
	if saleMoneyIn(t, detail["balance"]) != "0.00" ||
		saleMoneyIn(t, detail["collected"]) != "3703.65" {
		t.Fatalf("a settled document owes nothing: %s", w.Body.String())
	}
	// A settled document takes no further payment, and the refusal states the zero it owes.
	before = f.saleSnapshot(t)
	w = f.serve(t, f.request(1, http.MethodPost, wholesaleSaleRoutePath+"/1/collections",
		`{"amount":"0.01","method":"cash"}`))
	if w.Code != 400 || w.Body.String() !=
		`{"error":"exceeds_balance","sale_id":1,"balance":"0.00"}`+"\n" {
		t.Fatalf("a settled document answered %d %q", w.Code, w.Body.String())
	}
	if f.saleSnapshot(t) != before {
		t.Fatal("a refused payment writes nothing")
	}
	// S11: owing never blocks a sale. The second document is issued with the whole amount
	// owing and no date of any kind.
	w = f.serve(t, f.request(1, http.MethodPost, wholesaleSaleRoutePath,
		saleIssueBody(norte, "0.00", `[{"variant_id":1,"quantity":1}]`)))
	second := saleDetail(t, w, http.StatusCreated)
	if saleMoneyIn(t, second["balance"]) != "1234.55" {
		t.Fatalf("a sale may leave the whole document owing: %s", w.Body.String())
	}
	// A cancelled sale takes no payment: its debt is cancelled, not collectable (S14).
	if w := f.serve(t, f.request(1, http.MethodPost, wholesaleSaleRoutePath+"/2/cancellation",
		`{"motive":"error de carga"}`)); w.Code != http.StatusOK {
		t.Fatalf("the cancellation fixture failed: %d %s", w.Code, w.Body.String())
	}
	if w := f.serve(t, f.request(1, http.MethodPost, wholesaleSaleRoutePath+"/2/collections",
		`{"amount":"1.00","method":"cash"}`)); w.Code != 409 ||
		w.Body.String() != `{"error":"sale_cancelled","sale_id":2}`+"\n" {
		t.Fatalf("a cancelled sale answered %d %q", w.Code, w.Body.String())
	}
}

// TestWholesaleSaleCancellation is S14 with the v1 limit of L7: the cancellation states its
// motive, keeps the document readable with it, is taken once, and is refused once the sale has
// a payment, because this vertical cannot give the money back.
func TestWholesaleSaleCancellation(t *testing.T) {
	f := wholesaleSalesFixture(t)
	f.pricedBattery(t, 1, "5000.00")
	norte := f.businessRecord(t, "Distribuidora Norte")
	for _, quantity := range []string{"2", "1"} {
		w := f.serve(t, f.request(1, http.MethodPost, wholesaleSaleRoutePath,
			saleIssueBody(norte, "0.00", `[{"variant_id":1,"quantity":`+quantity+`}]`)))
		saleDetail(t, w, http.StatusCreated)
	}
	// The motive is mandatory and inside the bound a quote is voided with.
	for name, body := range map[string]string{
		"empty":    `{"motive":""}`,
		"blank":    `{"motive":"   "}`,
		"too_long": `{"motive":"` + strings.Repeat("a", wholesale.MaxMotive+1) + `"}`,
		"number":   `{"motive":5}`,
		"missing":  `{}`,
		"actor":    `{"motive":"error","cancelled_at":"2020-01-01T00:00:00Z"}`,
		"trailing": `{"motive":"error"}{}`,
	} {
		t.Run(name, func(t *testing.T) {
			f.rejectedSale(t, f.request(1, http.MethodPost, wholesaleSaleRoutePath+"/1/cancellation", body),
				400, "invalid_request")
		})
	}
	var before int64
	if err := f.p.QueryRow(f.ctx, `SELECT existing FROM inventory_balances
 WHERE location_id=1 AND variant_id=1`).Scan(&before); err != nil {
		t.Fatal("the warehouse stock could not be read")
	}
	w := f.serve(t, f.request(1, http.MethodPost, wholesaleSaleRoutePath+"/1/cancellation",
		`{"motive":"  error de carga  "}`))
	cancelled := saleDetail(t, w, http.StatusOK)
	if string(cancelled["status"]) != `"cancelled"` ||
		string(cancelled["cancellation_motive"]) != `"error de carga"` ||
		string(cancelled["cancelled_at"]) == "null" ||
		string(cancelled["number"]) != `"VM-1-000001"` {
		t.Fatalf("the cancelled document does not match the contract: %s", w.Body.String())
	}
	// The stock is back on the warehouse's shelf: the two batteries of the cancelled document.
	var existing int64
	if err := f.p.QueryRow(f.ctx, `SELECT existing FROM inventory_balances
 WHERE location_id=1 AND variant_id=1`).Scan(&existing); err != nil || existing != before+2 {
		t.Fatalf("cancelling returns the stock to the warehouse: %d (%v)", existing, err)
	}
	// It is cancelled once.
	f.rejectedSale(t, f.request(1, http.MethodPost, wholesaleSaleRoutePath+"/1/cancellation",
		`{"motive":"otra vez"}`), 409, "conflict")
	// A cancelled sale stays readable with its motive and its lines.
	w = f.serve(t, f.request(1, http.MethodGet, wholesaleSaleRoutePath+"/1", ""))
	read := saleDetail(t, w, http.StatusOK)
	if string(read["status"]) != `"cancelled"` ||
		string(read["cancellation_motive"]) != `"error de carga"` {
		t.Fatalf("a cancelled sale stays readable: %s", w.Body.String())
	}
	// The history keeps it, marked.
	w = f.serve(t, f.request(1, http.MethodGet, wholesaleSaleRoutePath, ""))
	if !strings.Contains(w.Body.String(), `"status":"cancelled"`) ||
		!strings.Contains(w.Body.String(), `"cancellation_motive":"error de carga"`) {
		t.Fatalf("the history keeps the cancelled document: %s", w.Body.String())
	}
	// The v1 limit of L7: a sale with a collection is not cancelled, and the refusal names it.
	if w := f.serve(t, f.request(1, http.MethodPost, wholesaleSaleRoutePath+"/2/collections",
		`{"amount":"1000.00","method":"transfer"}`)); w.Code != http.StatusCreated {
		t.Fatalf("the collection fixture failed: %d %s", w.Code, w.Body.String())
	}
	w = f.serve(t, f.request(1, http.MethodPost, wholesaleSaleRoutePath+"/2/cancellation",
		`{"motive":"devolucion"}`))
	if w.Code != 409 || w.Body.String() != `{"error":"sale_has_collections","sale_id":2}`+"\n" {
		t.Fatalf("a sale with collections answered %d %q", w.Code, w.Body.String())
	}
}

// TestWholesaleSaleList is the history's wire contract: one page of the frozen sizes, the
// optional business filter and the query's exact framing.
func TestWholesaleSaleList(t *testing.T) {
	f := wholesaleSalesFixture(t)
	f.pricedBattery(t, 1, "5000.00")
	first := f.businessRecord(t, "alfa Baterías")
	second := f.businessRecord(t, "Beta Mayorista")
	for _, business := range []int64{first, second, first} {
		w := f.serve(t, f.request(1, http.MethodPost, wholesaleSaleRoutePath,
			saleIssueBody(business, "0.00", `[{"variant_id":1,"quantity":1}]`)))
		saleDetail(t, w, http.StatusCreated)
	}
	rows, total := wholesaleSaleHistory(t, f, wholesaleSaleRoutePath)
	if total != 3 || len(rows) != 3 {
		t.Fatalf("the history must describe the warehouse's documents: %d of %d", len(rows), total)
	}
	if string(rows[0]["number"]) != `"VM-1-000003"` || string(rows[2]["number"]) != `"VM-1-000001"` {
		t.Fatalf("the history is newest first: %s", rows[0]["number"])
	}
	rows, total = wholesaleSaleHistory(t, f,
		wholesaleSaleRoutePath+"?business_id="+strconv.FormatInt(first, 10))
	if total != 2 || len(rows) != 2 {
		t.Fatalf("the business filter must narrow the history: %d of %d", len(rows), total)
	}
	rows, total = wholesaleSaleHistory(t, f, wholesaleSaleRoutePath+"?page=2&page_size=10")
	if total != 3 || len(rows) != 0 {
		t.Fatalf("a page beyond the last one is empty and keeps the total: %d of %d", len(rows), total)
	}
	for _, size := range []string{"10", "25", "50"} {
		rows, total = wholesaleSaleHistory(t, f, wholesaleSaleRoutePath+"?page=1&page_size="+size)
		if total != 3 || len(rows) != 3 {
			t.Fatalf("page_size %s must answer the whole history: %d of %d", size, len(rows), total)
		}
	}
	// The query is the price matrix's: each parameter exactly once, canonical and known.
	for name, query := range map[string]string{
		"page_zero":       "page=0",
		"page_bound":      "page=1000001",
		"page_padded":     "page=01",
		"size_fifteen":    "page_size=15",
		"business_zero":   "business_id=0",
		"business_text":   "business_id=uno",
		"business_padded": "business_id=01",
		"duplicate":       "page=1&page=1",
		"unknown":         "status=all",
		"no_value":        "page",
		"trailing":        "page=1&",
		"empty_section":   "&&",
		"bad_escape":      "business_id=%ZZ",
	} {
		t.Run("query_"+name, func(t *testing.T) {
			f.rejectedSale(t, f.request(1, http.MethodGet, wholesaleSaleRoutePath+"?"+query, ""),
				400, "invalid_request")
		})
	}
	f.rejectedSale(t, f.request(1, http.MethodGet, wholesaleSaleRoutePath+"?", ""), 400, "invalid_request")
	// The identity of a document is canonical and positive.
	for name, path := range map[string]string{
		"zero":     wholesaleSaleRoutePath + "/0",
		"padded":   wholesaleSaleRoutePath + "/01",
		"fraction": wholesaleSaleRoutePath + "/1.0",
		"sign":     wholesaleSaleRoutePath + "/+1",
		"text":     wholesaleSaleRoutePath + "/abc",
		"negative": wholesaleSaleRoutePath + "/-1",
	} {
		t.Run(name, func(t *testing.T) {
			f.rejectedSale(t, f.request(1, http.MethodGet, path, ""), 400, "invalid_request")
		})
	}
}

// wholesaleSaleHistory reads one page of the history.
func wholesaleSaleHistory(t *testing.T, f *businessHTTPFixture, path string) ([]map[string]json.RawMessage, int64) {
	t.Helper()
	w := f.serve(t, f.request(1, http.MethodGet, path, ""))
	if w.Code != http.StatusOK {
		t.Fatalf("%s answered %d %s", path, w.Code, w.Body.String())
	}
	var page struct {
		Sales []map[string]json.RawMessage `json:"sales"`
		Total int64                        `json:"total"`
	}
	if json.Unmarshal(w.Body.Bytes(), &page) != nil {
		t.Fatalf("%s is not a page: %s", path, w.Body.String())
	}
	return page.Sales, page.Total
}

// TestWholesaleSaleAuthority is S17 at the wire: the sale, its payments and its cancellation
// belong to the warehouse administrator, a branch receives the same refusal the rest of the
// warehouse surface gives it, and no route is a branch's.
func TestWholesaleSaleAuthority(t *testing.T) {
	f := wholesaleSalesFixture(t)
	f.pricedBattery(t, 1, "5000.00")
	norte := f.businessRecord(t, "Distribuidora Norte")
	w := f.serve(t, f.request(1, http.MethodPost, wholesaleSaleRoutePath,
		saleIssueBody(norte, "0.00", `[{"variant_id":1,"quantity":1}]`)))
	saleDetail(t, w, http.StatusCreated)
	// A branch account is refused on every route of the contract, before the method and the
	// body, with exactly the refusal the warehouse surfaces publish.
	for name, r := range map[string]*http.Request{
		"create":       f.request(2, http.MethodPost, wholesaleSaleRoutePath, saleIssueBody(norte, "0.00", `[{"variant_id":1,"quantity":1}]`)),
		"list":         f.request(2, http.MethodGet, wholesaleSaleRoutePath, ""),
		"detail":       f.request(2, http.MethodGet, wholesaleSaleRoutePath+"/1", ""),
		"collection":   f.request(2, http.MethodPost, wholesaleSaleRoutePath+"/1/collections", `{"amount":"1.00","method":"cash"}`),
		"cancellation": f.request(2, http.MethodPost, wholesaleSaleRoutePath+"/1/cancellation", `{"motive":"error"}`),
	} {
		t.Run(name, func(t *testing.T) {
			w := f.serve(t, r)
			expectTransferError(t, w, 403, "forbidden")
		})
	}
	// No session is unauthenticated, and nothing is written.
	for name, r := range map[string]*http.Request{
		"create":       f.request(0, http.MethodPost, wholesaleSaleRoutePath, saleIssueBody(norte, "0.00", `[{"variant_id":1,"quantity":1}]`)),
		"list":         f.request(0, http.MethodGet, wholesaleSaleRoutePath, ""),
		"detail":       f.request(0, http.MethodGet, wholesaleSaleRoutePath+"/1", ""),
		"collection":   f.request(0, http.MethodPost, wholesaleSaleRoutePath+"/1/collections", `{"amount":"1.00","method":"cash"}`),
		"cancellation": f.request(0, http.MethodPost, wholesaleSaleRoutePath+"/1/cancellation", `{"motive":"error"}`),
	} {
		t.Run(name, func(t *testing.T) {
			f.rejectedSale(t, r, 401, "unauthenticated")
		})
	}
	// The mutation guard of the house is the same one the price list and the book use.
	for _, mutate := range []func(*http.Request){
		func(r *http.Request) { r.Header.Del("X-CSRF-Token") },
		func(r *http.Request) { r.Header.Set("Origin", "https://elsewhere.example") },
		func(r *http.Request) { r.Header.Set("Sec-Fetch-Site", "cross-site") },
	} {
		r := f.request(1, http.MethodPost, wholesaleSaleRoutePath,
			saleIssueBody(norte, "0.00", `[{"variant_id":1,"quantity":1}]`))
		mutate(r)
		f.rejectedSale(t, r, 403, "forbidden")
		r = f.request(1, http.MethodPost, wholesaleSaleRoutePath+"/1/collections", `{"amount":"1.00","method":"cash"}`)
		mutate(r)
		f.rejectedSale(t, r, 403, "forbidden")
		r = f.request(1, http.MethodPost, wholesaleSaleRoutePath+"/1/cancellation", `{"motive":"error"}`)
		mutate(r)
		f.rejectedSale(t, r, 403, "forbidden")
	}
	// Every route serves exactly its own methods.
	for name, tc := range map[string]struct{ method, path, allow string }{
		"collection_put":    {http.MethodPut, wholesaleSaleRoutePath, "GET, POST"},
		"collection_delete": {http.MethodDelete, wholesaleSaleRoutePath, "GET, POST"},
		"collection_patch":  {http.MethodPatch, wholesaleSaleRoutePath, "GET, POST"},
		"detail_post":       {http.MethodPost, wholesaleSaleRoutePath + "/1", "GET"},
		"detail_delete":     {http.MethodDelete, wholesaleSaleRoutePath + "/1", "GET"},
		"collection_get":    {http.MethodGet, wholesaleSaleRoutePath + "/1/collections", "POST"},
		"cancellation_get":  {http.MethodGet, wholesaleSaleRoutePath + "/1/cancellation", "POST"},
	} {
		w := f.serve(t, f.request(1, tc.method, tc.path, ""))
		expectTransferError(t, w, 405, "method_not_allowed")
		if got := w.Header().Get("Allow"); got != tc.allow {
			t.Fatalf("%s must advertise %q, got %q", name, tc.allow, got)
		}
	}
	// An ambiguous path never reaches a handler, and an unknown one below the collection is
	// answered as JSON.
	for _, target := range []string{
		wholesaleSaleRoutePath + "/", wholesaleSaleRoutePath + "//",
		wholesaleSaleRoutePath + "/./", wholesaleSaleRoutePath + "/../sales",
		wholesaleSaleRoutePath + "/1/unknown", wholesaleSaleRoutePath + "/1/collections/",
		"/api/wholesale/%73ales", "/api/wholesale/sales%2f",
	} {
		f.rejectedSale(t, f.request(1, http.MethodGet, target, ""), 404, "not_found")
	}
	// Every path outside the collection is forwarded to the composed handler unchanged, and
	// the business book beside it keeps its own routes.
	for _, target := range []string{"/api/wholesale", "/api/wholesale/sales-x",
		"/api/catalog/prices"} {
		w := httptest.NewRecorder()
		f.handler.ServeHTTP(w, f.request(1, http.MethodGet, target, ""))
		if w.Code != http.StatusTeapot || w.Body.String() != "base" {
			t.Fatalf("%s must be forwarded to the composed handler: %d %s", target, w.Code, w.Body.String())
		}
	}
	if w := f.serve(t, f.request(1, http.MethodGet, businessRoutePath, "")); w.Code != http.StatusOK {
		t.Fatalf("the business book must keep its own route: %d %s", w.Code, w.Body.String())
	}
}

// TestWholesaleSaleConstructor pins the mounting of this collection: the three mandatory
// dependencies, the house's security headers and the forwarding of everything the wrapper
// does not own.
func TestWholesaleSaleConstructor(t *testing.T) {
	cfg := transferConfig(t)
	store := wholesale.New(nil)
	base := &businessRecorder{}
	if _, err := NewWithWholesaleSales(nil, &auth.Service{}, cfg, store); err == nil {
		t.Fatal("a missing base handler must refuse the mount")
	}
	if _, err := NewWithWholesaleSales(base, nil, cfg, store); err == nil {
		t.Fatal("a missing auth service must refuse the mount")
	}
	if _, err := NewWithWholesaleSales(base, &auth.Service{}, cfg, nil); err == nil {
		t.Fatal("a missing sale store must refuse the mount")
	}
	handler, err := NewWithWholesaleSales(base, &auth.Service{}, cfg, store)
	if err != nil || handler == nil {
		t.Fatalf("the wholesale sale constructor is unavailable: %v", err)
	}
	// The collection needs a session, like every other warehouse surface.
	for _, target := range []string{wholesaleSaleRoutePath, wholesaleSaleRoutePath + "/1",
		wholesaleSaleRoutePath + "/1/collections", wholesaleSaleRoutePath + "/1/cancellation"} {
		method := http.MethodGet
		if strings.HasSuffix(target, "/collections") || strings.HasSuffix(target, "/cancellation") {
			method = http.MethodPost
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest(method, target, nil))
		expectTransferError(t, w, 401, "unauthenticated")
	}
	for _, target := range []string{"/api/wholesale", "/api/wholesale/businesses", "/api/inventory"} {
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest("GET", target, nil))
		if w.Code != http.StatusNoContent {
			t.Fatalf("%s must be forwarded to the composed handler", target)
		}
	}
	if base.calls != 3 {
		t.Fatalf("forwarding changed: %d", base.calls)
	}
}

// TestWholesaleSaleFailureMapping pins the code map of this slice: the causes the product
// already publishes keep their own payload, and nothing else leaks.
func TestWholesaleSaleFailureMapping(t *testing.T) {
	for _, tc := range []struct {
		err    error
		status int
		code   string
	}{
		{wholesale.ErrInvalid, 400, "invalid_request"},
		{wholesale.ErrForbidden, 403, "forbidden"},
		{wholesale.ErrNotFound, 404, "not_found"},
		{wholesale.ErrConflict, 409, "conflict"},
		{wholesale.ErrUnavailable, 503, "service_unavailable"},
		{fmt.Errorf("opaque failure"), 503, "service_unavailable"},
	} {
		w := httptest.NewRecorder()
		wholesaleSaleFailure(w, fmt.Errorf("wrapped: %w", tc.err))
		expectTransferError(t, w, tc.status, tc.code)
	}
	for name, tc := range map[string]struct {
		err    error
		status int
		body   string
	}{
		"not_priced": {&wholesale.NotPriced{VariantID: 7}, 409,
			`{"error":"not_priced","variant_id":7}`},
		"insufficient_stock": {&wholesale.InsufficientStock{VariantID: 7}, 409,
			`{"error":"insufficient_stock","variant_id":7}`},
		"retired_business": {&wholesale.RetiredBusiness{BusinessID: 3}, 400,
			`{"error":"retired_business","business_id":3}`},
		"retired_business_without_id": {&wholesale.RetiredBusiness{}, 503,
			`{"error":"service_unavailable"}`},
		"exceeds_balance": {&wholesale.Overpayment{SaleID: 4, Balance: "2500.50"}, 400,
			`{"error":"exceeds_balance","sale_id":4,"balance":"2500.50"}`},
		"overpayment_without_money": {&wholesale.Overpayment{SaleID: 4}, 503,
			`{"error":"service_unavailable"}`},
		"sale_has_collections": {&wholesale.SaleHasCollections{SaleID: 4}, 409,
			`{"error":"sale_has_collections","sale_id":4}`},
		"cancelled_sale": {&wholesale.CancelledSale{SaleID: 4}, 409,
			`{"error":"sale_cancelled","sale_id":4}`},
		"not_priced_without_variant": {&wholesale.NotPriced{}, 503,
			`{"error":"service_unavailable"}`},
	} {
		t.Run(name, func(t *testing.T) {
			w := httptest.NewRecorder()
			wholesaleSaleFailure(w, tc.err)
			if w.Code != tc.status || w.Body.String() != tc.body+"\n" {
				t.Fatalf("the refusal mapping changed: %d %q want %d %q", w.Code, w.Body.String(),
					tc.status, tc.body)
			}
		})
	}
}

// TestWholesaleSaleRecordValidation pins the fail-closed readers: a document, a page or a
// payment this contract could not have produced is never published.
func TestWholesaleSaleRecordValidation(t *testing.T) {
	issued := time.Date(2026, 11, 4, 10, 0, 0, 0, time.UTC)
	sale := wholesale.Sale{ID: 1, Number: "VM-1-000001", Status: wholesale.SaleIssued,
		Total: "10000.00", CollectedAtIssue: "0.00", Collected: "0.00", Balance: "10000.00",
		IssuedAt: issued, IssuedByAccountID: 1,
		Business: wholesale.Business{ID: 1, Name: "Distribuidora Norte", Balance: "10000.00"},
		Lines: []wholesale.SaleLine{{VariantID: 1, CatalogEntryID: 1, Brand: "CAR",
			Model: "NS40ZL", Capacity: "35", Polarity: "L", Quantity: 2,
			UnitPrice: "5000.00", Subtotal: "10000.00"}},
		Collections: []wholesale.Collection{}}
	if _, err := wholesaleSaleRecord(sale); err != nil {
		t.Fatalf("a complete sale must be described: %v", err)
	}
	mutate := func(change func(*wholesale.Sale)) wholesale.Sale {
		value := sale
		value.Lines = append([]wholesale.SaleLine(nil), sale.Lines...)
		change(&value)
		return value
	}
	for name, broken := range map[string]wholesale.Sale{
		"zero_id":       mutate(func(s *wholesale.Sale) { s.ID = 0 }),
		"number":        mutate(func(s *wholesale.Sale) { s.Number = "1-000001" }),
		"status":        mutate(func(s *wholesale.Sale) { s.Status = "draft" }),
		"total_float":   mutate(func(s *wholesale.Sale) { s.Total = "10000.5" }),
		"balance_empty": mutate(func(s *wholesale.Sale) { s.Balance = "" }),
		"issued_zero":   mutate(func(s *wholesale.Sale) { s.IssuedAt = time.Time{} }),
		"account_zero":  mutate(func(s *wholesale.Sale) { s.IssuedByAccountID = 0 }),
		"business":      mutate(func(s *wholesale.Sale) { s.Business = wholesale.Business{} }),
		"cancelled_flag": mutate(func(s *wholesale.Sale) {
			s.Status = wholesale.SaleCancelled
		}),
		"no_lines":     mutate(func(s *wholesale.Sale) { s.Lines = nil }),
		"line_money":   mutate(func(s *wholesale.Sale) { s.Lines[0].Subtotal = "10000" }),
		"line_product": mutate(func(s *wholesale.Sale) { s.Lines[0].Polarity = "" }),
	} {
		if _, err := wholesaleSaleRecord(broken); !errors.Is(err, wholesale.ErrUnavailable) {
			t.Fatalf("%s must fail closed", name)
		}
	}
	// A cancelled record states its motive and its moment, and never one without the other.
	cancelled := mutate(func(s *wholesale.Sale) {
		s.Status = wholesale.SaleCancelled
		s.CancellationMotive = "error de carga"
		at := issued
		s.CancelledAt = &at
	})
	if _, err := wholesaleSaleRecord(cancelled); err != nil {
		t.Fatalf("a cancelled sale must be described: %v", err)
	}
	// The page fits its own total and keeps the contract's order.
	page := wholesale.SalePage{Sales: []wholesale.SaleSummary{
		{ID: 2, Number: "VM-1-000002", BusinessID: 1, BusinessName: "Norte",
			Status: wholesale.SaleIssued, Total: "5000.00", Collected: "0.00",
			Balance: "5000.00", IssuedAt: issued},
	}, Page: 1, PageSize: 10, Total: 1}
	if _, err := wholesaleSalePageRecord(page); err != nil {
		t.Fatalf("a complete page must be described: %v", err)
	}
	broken := page
	broken.Total = 0
	if _, err := wholesaleSalePageRecord(broken); !errors.Is(err, wholesale.ErrUnavailable) {
		t.Fatal("a page beyond its own total must fail closed")
	}
	broken = page
	broken.PageSize = 15
	if _, err := wholesaleSalePageRecord(broken); !errors.Is(err, wholesale.ErrUnavailable) {
		t.Fatal("an inadmissible page size must fail closed")
	}
}
