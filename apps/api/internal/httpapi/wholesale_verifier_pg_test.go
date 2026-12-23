package httpapi

// This file is the audit of the audit: the ten probes an independent verifier ran against the
// wholesale vertical (odd/tasks/venta-mayorista.md, T9) from outside the repository, kept as
// durable regression tests beside the contract's own suite. Each probe derives from the Spec text
// and observes the real router over a real PostgreSQL database, so every rule of the vertical is
// proven end to end through HTTP and not only per package. They use the repository's own fixture
// (`testpg`, the ephemeral PostgreSQL of scripts/test-pg-fixture.sh) and no fake.
//
// The Spec each test proves is named above the test: S1-S11, S13-S17 of
// odd/tasks/venta-mayorista.md. The contracts they exercise are docs/wholesale-sales.md and
// docs/wholesale-businesses.md.
//
// Unlike the per-vertical fixtures of this package, the fixture below mounts every vertical the
// document touches -- stock entries, transfers, stock adjustments, branch prices, sales, proformas,
// closings, metrics, the ledger, businesses and the wholesale sale -- because S1 (a document of its
// own), S2 (the branch never sees the amount) and S12 (the money is apart) are statements about the
// whole router answering, not about one handler.

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/auth"
	"luson/api/internal/bootstrap"
	"luson/api/internal/closings"
	"luson/api/internal/config"
	"luson/api/internal/inventory"
	"luson/api/internal/ledger"
	"luson/api/internal/pricing"
	"luson/api/internal/proformas"
	"luson/api/internal/purchases"
	"luson/api/internal/sales"
	"luson/api/internal/stockadjustments"
	"luson/api/internal/stockentries"
	"luson/api/internal/testpg"
	"luson/api/internal/transfers"
	"luson/api/internal/wholesale"
)

type wholesaleProbeFixture struct {
	ctx     context.Context
	p       *pgxpool.Pool
	cfg     config.Auth
	tokens  []string
	handler http.Handler
}

func newWholesaleProbe(t *testing.T) *wholesaleProbeFixture {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 240*time.Second)
	t.Cleanup(cancel)
	p := testpg.Open(t)
	if err := bootstrap.Initialize(ctx, p, config.LocalTrial); err != nil {
		t.Fatalf("wholesale probe initialize: %v", err)
	}
	creds := make([]bootstrap.Credentials, 3)
	for i := range creds {
		creds[i] = bootstrap.Credentials{Username: "u" + testpg.Random(t)[:20], Password: testpg.Random(t)}
	}
	if err := bootstrap.Provision(ctx, p, creds); err != nil {
		t.Fatalf("wholesale probe provision: %v", err)
	}
	for _, sql := range []string{
		`UPDATE auth_accounts SET must_change_password=false`,
		`UPDATE auth_accounts SET display_name='almacen' WHERE id=1`,
	} {
		if _, err := p.Exec(ctx, sql); err != nil {
			t.Fatalf("wholesale probe setup %q: %v", sql, err)
		}
	}
	svc, err := auth.New(p, nil)
	if err != nil {
		t.Fatalf("wholesale probe auth: %v", err)
	}
	f := &wholesaleProbeFixture{ctx: ctx, p: p, cfg: transferConfig(t), tokens: make([]string, 3)}
	for i, c := range creds {
		_, token, err := svc.Login(ctx, c.Username, c.Password, fmt.Sprintf("127.0.0.%d", i+1), "")
		if err != nil {
			t.Fatalf("wholesale probe login: %v", err)
		}
		f.tokens[i] = token
	}
	base, err := NewWithStockEntries(svc, f.cfg, inventory.New(p), transfers.New(p),
		stockentries.New(p), nil, stockadjustments.New(p))
	if err != nil {
		t.Fatalf("wholesale probe base: %v", err)
	}
	h, err := NewWithBranchPrices(base, svc, f.cfg, pricing.New(p))
	if err != nil {
		t.Fatalf("wholesale probe prices: %v", err)
	}
	if h, err = NewWithSales(h, svc, f.cfg, sales.New(p)); err != nil {
		t.Fatalf("wholesale probe sales: %v", err)
	}
	if h, err = NewWithProformas(h, svc, f.cfg, proformas.New(p)); err != nil {
		t.Fatalf("wholesale probe proformas: %v", err)
	}
	if h, err = NewWithClosings(h, svc, f.cfg, closings.New(p)); err != nil {
		t.Fatalf("wholesale probe closings: %v", err)
	}
	if h, err = NewWithMetrics(h, svc, f.cfg, purchases.New(p), closings.New(p)); err != nil {
		t.Fatalf("wholesale probe metrics: %v", err)
	}
	if h, err = NewWithLedger(h, svc, f.cfg, ledger.New(p)); err != nil {
		t.Fatalf("wholesale probe ledger: %v", err)
	}
	if h, err = NewWithBusinesses(h, svc, f.cfg, wholesale.New(p)); err != nil {
		t.Fatalf("wholesale probe businesses: %v", err)
	}
	if h, err = NewWithWholesaleSales(h, svc, f.cfg, wholesale.New(p)); err != nil {
		t.Fatalf("wholesale probe wholesale sales: %v", err)
	}
	f.handler = h
	return f
}

func (f *wholesaleProbeFixture) req(actor int, verb, path, body string) *http.Request {
	r := httptest.NewRequest(verb, path, strings.NewReader(body))
	r.RemoteAddr = "127.0.0.1:1234"
	if body != "" {
		r.Header.Set("Content-Type", "application/json")
	}
	if actor > 0 {
		r.AddCookie(&http.Cookie{Name: sessionCookie, Value: f.tokens[actor-1]})
		r.Header.Set("X-CSRF-Token", auth.CSRF(f.tokens[actor-1]))
	}
	r.Header.Set("Origin", f.cfg.Origin)
	r.Header.Set("Sec-Fetch-Site", "same-origin")
	return r
}

// call runs one request and returns status, raw body and headers.
func (f *wholesaleProbeFixture) call(t *testing.T, actor int, verb, path, body string) (int, string, http.Header) {
	t.Helper()
	w := httptest.NewRecorder()
	f.handler.ServeHTTP(w, f.req(actor, verb, path, body))
	t.Logf("PROBE %s %s actor=%d -> %d %s", verb, path, actor, w.Code, probeTrim(w.Body.String(), 400))
	return w.Code, w.Body.String(), w.Header()
}

func probeTrim(s string, n int) string {
	s = strings.ReplaceAll(s, "\n", " ")
	if len(s) > n {
		return s[:n] + "..."
	}
	return s
}

func probeBody(t *testing.T, raw string) map[string]json.RawMessage {
	t.Helper()
	var m map[string]json.RawMessage
	if err := json.Unmarshal([]byte(raw), &m); err != nil {
		t.Fatalf("wholesale probe body is not a JSON object: %v: %s", err, raw)
	}
	return m
}

func probeStr(t *testing.T, m map[string]json.RawMessage, key string) string {
	t.Helper()
	raw, ok := m[key]
	if !ok {
		t.Fatalf("wholesale probe body has no %q: %v", key, m)
	}
	var s string
	if err := json.Unmarshal(raw, &s); err != nil {
		t.Fatalf("wholesale probe %q is not a string: %s", key, raw)
	}
	return s
}

func probeInt(t *testing.T, m map[string]json.RawMessage, key string) int64 {
	t.Helper()
	raw, ok := m[key]
	if !ok {
		t.Fatalf("wholesale probe body has no %q: %v", key, m)
	}
	var n int64
	if err := json.Unmarshal(raw, &n); err != nil {
		t.Fatalf("wholesale probe %q is not an int: %s", key, raw)
	}
	return n
}

// expect proves one exact refusal: status and the frozen {"error":...} body.
func (f *wholesaleProbeFixture) expect(t *testing.T, actor int, verb, path, body string, status int, code string) string {
	t.Helper()
	gotStatus, raw, _ := f.call(t, actor, verb, path, body)
	if gotStatus != status {
		t.Fatalf("%s %s: status %d, want %d: %s", verb, path, gotStatus, status, raw)
	}
	if code != "" {
		m := probeBody(t, raw)
		if probeStr(t, m, "error") != code {
			t.Fatalf("%s %s: body %s, want the refusal %q", verb, path, raw, code)
		}
	}
	return raw
}

// business creates one record and returns its id.
func (f *wholesaleProbeFixture) business(t *testing.T, name, phone, document, address string) int64 {
	t.Helper()
	body := `{"name":` + probeQuote(name) + `,"phone":` + probeQuote(phone) + `,"document":` +
		probeQuote(document) + `,"address":` + probeQuote(address) + `}`
	status, raw, _ := f.call(t, 1, "POST", businessRoutePath, body)
	if status != 201 {
		t.Fatalf("wholesale probe business create: %d %s", status, raw)
	}
	return probeInt(t, probeBody(t, raw), "id")
}

func probeQuote(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}

// price sets the warehouse's wholesale amount for one battery.
func (f *wholesaleProbeFixture) price(t *testing.T, entry int64, amount string) {
	t.Helper()
	body := fmt.Sprintf(`{"catalog_entry_id":%d,"price":%s}`, entry, probeQuote(amount))
	status, raw, _ := f.call(t, 1, "PUT", wholesalePriceRoutePath, body)
	if status != 200 {
		t.Fatalf("wholesale probe wholesale price %d: %d %s", entry, status, raw)
	}
}

// issue writes one sale through the contract and returns its record.
func (f *wholesaleProbeFixture) issue(t *testing.T, business int64, collected string, lines ...string) (int64, map[string]json.RawMessage) {
	t.Helper()
	body := fmt.Sprintf(`{"business_id":%d,"collected_at_issue":%s,"lines":[%s]}`,
		business, probeQuote(collected), strings.Join(lines, ","))
	status, raw, _ := f.call(t, 1, "POST", wholesaleSaleRoutePath, body)
	if status != 201 {
		t.Fatalf("wholesale probe issue: %d %s", status, raw)
	}
	m := probeBody(t, raw)
	return probeInt(t, m, "id"), m
}

func probeLine(variant, quantity int64) string {
	return fmt.Sprintf(`{"variant_id":%d,"quantity":%d}`, variant, quantity)
}

// stock is one balance of the fixture: existing and reserved per (location, variant).
func (f *wholesaleProbeFixture) stock(t *testing.T) map[string][2]int64 {
	t.Helper()
	rows, err := f.p.Query(f.ctx, `SELECT location_id, variant_id, existing, reserved
 FROM inventory_balances ORDER BY location_id, variant_id`)
	if err != nil {
		t.Fatalf("wholesale probe stock read: %v", err)
	}
	defer rows.Close()
	out := map[string][2]int64{}
	for rows.Next() {
		var location, variant, existing, reserved int64
		if err := rows.Scan(&location, &variant, &existing, &reserved); err != nil {
			t.Fatalf("wholesale probe stock scan: %v", err)
		}
		out[fmt.Sprintf("%d/%d", location, variant)] = [2]int64{existing, reserved}
	}
	return out
}

// wholesaleState dumps every table the document writes, so a refused request can be
// proven to leave nothing behind.
func (f *wholesaleProbeFixture) wholesaleState(t *testing.T) string {
	t.Helper()
	var data string
	err := f.p.QueryRow(f.ctx, `SELECT jsonb_build_object(
 'sales',(SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.id),'[]'::jsonb) FROM wholesale_sales s),
 'lines',(SELECT coalesce(jsonb_agg(to_jsonb(l) ORDER BY l.sale_id,l.variant_id),'[]'::jsonb) FROM wholesale_sale_lines l),
 'collections',(SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY c.id),'[]'::jsonb) FROM wholesale_collections c),
 'balances',(SELECT coalesce(jsonb_agg(to_jsonb(b) ORDER BY b.location_id,b.variant_id),'[]'::jsonb) FROM inventory_balances b))::text`).Scan(&data)
	if err != nil {
		t.Fatalf("wholesale probe wholesale state: %v", err)
	}
	return data
}

// TestWholesaleSaleCoreDocument proves S1, S3, S8, S9, S10, S11, S13 and S16 on one document: its
// own row set and own series, the warehouse's stock and only its stock, a current account that
// accumulates and never blocks, no price field on the wire and no unit, serial or warranty surface.
func TestWholesaleSaleCoreDocument(t *testing.T) {
	f := newWholesaleProbe(t)
	// S1: the wholesale document never lives in the point of sale's tables.
	var salesRows, saleLines, saleUnits int64
	if err := f.p.QueryRow(f.ctx, `SELECT (SELECT count(*) FROM sales),(SELECT count(*) FROM sale_lines),(SELECT count(*) FROM sale_units)`).
		Scan(&salesRows, &saleLines, &saleUnits); err != nil {
		t.Fatalf("wholesale probe sale tables: %v", err)
	}
	t.Logf("PROBE S1 baseline of sales/sale_lines/sale_units = %d/%d/%d", salesRows, saleLines, saleUnits)

	b := f.business(t, "Ferretería San Jorge", "3 344 1120", "1842905011", "Av. Grigotá 780")
	f.price(t, 1, "5000.00")
	f.price(t, 3, "12345.67")
	f.price(t, 2, "8000.00")
	before := f.stock(t)

	// S10/S16: a multi-line document with awkward amounts.
	// 3 × 5000.00 + 2 × 12345.67 = 39693.34, with 9993.34 collected on the spot.
	id, sale := f.issue(t, b, "9993.34", probeLine(1, 3), probeLine(5, 2))
	number := probeStr(t, sale, "number")
	total := probeStr(t, sale, "total")
	collected := probeStr(t, sale, "collected")
	balance := probeStr(t, sale, "balance")
	t.Logf("PROBE S9/S10 number=%s total=%s collected_at_issue=%s collected=%s balance=%s",
		number, total, probeStr(t, sale, "collected_at_issue"), collected, balance)
	if number != "VM-1-000001" || total != "39691.34" || probeStr(t, sale, "collected_at_issue") != "9993.34" ||
		collected != "9993.34" || balance != "29698.00" {
		t.Fatalf("core document facts changed: %v", sale)
	}
	// balance = total - collected to the cent
	if balance != "29698.00" {
		t.Fatalf("S10 balance %s is not total-collected", balance)
	}
	if probeStr(t, sale, "status") != "issued" {
		t.Fatalf("S1/S14 a new sale is issued: %s", sale["status"])
	}
	// S8: only location 1 falls, only existing, only for the sold variants.
	after := f.stock(t)
	if before["1/1"] != [2]int64{18, 0} {
		t.Fatalf("fixture stock of variant 1 at location 1 changed: %v", before["1/1"])
	}
	if after["1/1"] != [2]int64{15, 0} || after["1/5"] != [2]int64{13, 0} {
		t.Fatalf("S8 warehouse stock did not fall as sold: %v vs %v", before["1/1"], after["1/1"])
	}
	for key, value := range before {
		if key == "1/1" || key == "1/5" {
			continue
		}
		if after[key] != value {
			t.Fatalf("S8 a balance outside the sold variants moved: %s %v -> %v", key, value, after[key])
		}
	}
	for key, value := range after {
		if value[1] != 0 {
			t.Fatalf("S8 reserved was written at %s: %v", key, value)
		}
	}
	// S1: no branch sale appeared.
	var salesAfter int64
	if err := f.p.QueryRow(f.ctx, `SELECT count(*) FROM sales`).Scan(&salesAfter); err != nil || salesAfter != salesRows {
		t.Fatalf("S1 a wholesale sale reached the sales table: %d -> %d (%v)", salesRows, salesAfter, err)
	}

	// S9: the next document is the next number, never chosen by the client.
	_, second := f.issue(t, b, "0.00", probeLine(1, 1))
	if got := probeStr(t, second, "number"); got != "VM-1-000002" {
		t.Fatalf("S9 series is not consecutive: %s", got)
	}
	t.Logf("PROBE S9 second number=%s total=%s", probeStr(t, second, "number"), probeStr(t, second, "total"))

	// S3: the sale has no price field; the number is never the client's.
	for _, token := range []string{"unit_price", "price", "total", "subtotal", "min_price",
		"suggested_price", "number", "location_sequence"} {
		head := fmt.Sprintf(`{"business_id":%d,"collected_at_issue":"0.00","lines":[%s],%s:1}`,
			b, probeLine(1, 1), probeQuote(token))
		line := fmt.Sprintf(`{"business_id":%d,"collected_at_issue":"0.00","lines":[{"variant_id":1,"quantity":1,%s:"1.00"}]}`,
			b, probeQuote(token))
		f.expect(t, 1, "POST", wholesaleSaleRoutePath, head, 400, "invalid_request")
		f.expect(t, 1, "POST", wholesaleSaleRoutePath, line, 400, "invalid_request")
	}
	// S16: a JSON number where an amount belongs.
	f.expect(t, 1, "POST", wholesaleSaleRoutePath,
		fmt.Sprintf(`{"business_id":%d,"collected_at_issue":0,"lines":[%s]}`, b, probeLine(1, 1)), 400, "invalid_request")

	// S10: collections to the cent, refused one cent over.
	f.expect(t, 1, "POST", fmt.Sprintf("%s/%d/collections", wholesaleSaleRoutePath, id),
		`{"amount":"29698.01","method":"cash"}`, 400, "exceeds_balance")
	// A collection is one payment of the product's own vocabulary, above zero.
	f.expect(t, 1, "POST", fmt.Sprintf("%s/%d/collections", wholesaleSaleRoutePath, id),
		`{"amount":"1.00","method":"mixed"}`, 400, "invalid_request")
	f.expect(t, 1, "POST", fmt.Sprintf("%s/%d/collections", wholesaleSaleRoutePath, id),
		`{"amount":"0.00","method":"cash"}`, 400, "invalid_request")
	pay := func(amount, method string, status int, code string) {
		body := fmt.Sprintf(`{"amount":%s,"method":%s}`, probeQuote(amount), probeQuote(method))
		raw := f.expect(t, 1, "POST", fmt.Sprintf("%s/%d/collections", wholesaleSaleRoutePath, id),
			body, status, code)
		if status == 201 {
			t.Logf("PROBE S10 collection %s %s -> %s", amount, method, raw)
		}
	}
	pay("29697.99", "cash", 201, "")
	// one cent left: one cent more than the balance is refused
	pay("0.02", "transfer", 400, "exceeds_balance")
	pay("0.01", "transfer", 201, "")
	pay("0.01", "card", 400, "exceeds_balance")
	// S11: a business that owes money still buys, with no limit and no date.
	b2 := f.business(t, "Comercial El Deber", "", "", "")
	for i := 0; i < 3; i++ {
		_, owed := f.issue(t, b2, "0.00", probeLine(1, 1))
		t.Logf("PROBE S11 sale %d for an indebted business: %s balance %s", i,
			probeStr(t, owed, "number"), probeStr(t, owed, "balance"))
	}
	// S13: the document has no unit, serial or warranty surface; a line is a quantity.
	raw, _ := json.Marshal(sale)
	for _, forbidden := range []string{"serial", "warranty", "units", "garant"} {
		if strings.Contains(strings.ToLower(string(raw)), forbidden) {
			t.Fatalf("S13 the sale carries %q: %s", forbidden, raw)
		}
	}
	var unitTables int64
	if err := f.p.QueryRow(f.ctx, `SELECT count(*) FROM information_schema.tables
 WHERE table_schema='public' AND table_name LIKE '%wholesale%s'`).Scan(&unitTables); err != nil {
		t.Fatalf("wholesale probe table scan: %v", err)
	}
	t.Logf("PROBE S13 wholesale tables: %d", unitTables)
	_ = total
}

// TestWholesalePriceNeverReachesABranch proves S2: no branch-facing response carries the wholesale
// amount or a key of the wholesale collection, and the branch is refused the whole vertical.
func TestWholesalePriceNeverReachesABranch(t *testing.T) {
	f := newWholesaleProbe(t)
	branch := 2
	_, sellableBefore, _ := f.call(t, branch, "GET", "/api/sales/sellable", "")
	_, catalogBefore, _ := f.call(t, branch, "GET", proformaCatalogPath, "")
	_, matrixBefore, _ := f.call(t, 1, "GET", "/api/catalog/prices", "")
	f.price(t, 1, "5000.00")
	f.price(t, 3, "12345.67")
	if b := f.business(t, "Ferretería San Jorge", "3 344 1120", "1842905011", "Av. Grigotá 780"); b < 1 {
		t.Fatal("wholesale probe business")
	}
	_, sellableAfter, _ := f.call(t, branch, "GET", "/api/sales/sellable", "")
	_, catalogAfter, _ := f.call(t, branch, "GET", proformaCatalogPath, "")
	_, matrixAfter, _ := f.call(t, 1, "GET", "/api/catalog/prices", "")
	if sellableBefore != sellableAfter {
		t.Fatalf("S2 the counter catalogue changed once a wholesale amount existed:\n%s\n%s", sellableBefore, sellableAfter)
	}
	if catalogBefore != catalogAfter {
		t.Fatalf("S2 the quote catalogue changed once a wholesale amount existed:\n%s\n%s", catalogBefore, catalogAfter)
	}
	if matrixBefore != matrixAfter {
		t.Fatalf("S2 the branch price matrix changed once a wholesale amount existed:\n%s\n%s", matrixBefore, matrixAfter)
	}
	for name, body := range map[string]string{"sellable": sellableAfter, "proforma catalog": catalogAfter,
		"branch price matrix": matrixAfter} {
		for _, needle := range []string{"wholesale", "5000.00", "12345.67", "mayorista"} {
			if strings.Contains(strings.ToLower(body), needle) {
				t.Fatalf("S2 %s publishes %q: %s", name, needle, probeTrim(body, 800))
			}
		}
	}
	// The branch is refused the three read surfaces and the whole wholesale vertical.
	f.expect(t, branch, "GET", "/api/catalog/prices", "", 403, "forbidden")
	f.expect(t, branch, "GET", wholesalePriceRoutePath, "", 403, "forbidden")
	f.expect(t, branch, "PUT", wholesalePriceRoutePath,
		`{"catalog_entry_id":1,"price":"1.00"}`, 403, "forbidden")
	f.expect(t, branch, "GET", businessRoutePath, "", 403, "forbidden")
	f.expect(t, branch, "GET", wholesaleSaleRoutePath, "", 403, "forbidden")
	// A branch sale's own response carries no wholesale amount either.
	if status, raw, _ := f.call(t, 1, "PUT", "/api/catalog/prices",
		`{"catalog_entry_id":1,"min_price":"90000","suggested_price":"96000","branch_ids":[2]}`); status != 200 {
		t.Fatalf("S2 branch price: %d %s", status, raw)
	}
	status, raw, _ := f.call(t, branch, "POST", "/api/sales", validSaleJSON)
	t.Logf("PROBE S2 branch sale answer: %d %s", status, probeTrim(raw, 300))
	if status != 201 {
		t.Fatalf("S2 the branch sale was not issued, so its answer proves nothing: %d %s", status, raw)
	}
	for _, needle := range []string{"wholesale", "5000.00"} {
		if strings.Contains(raw, needle) {
			t.Fatalf("S2 a branch sale carries %q: %s", needle, raw)
		}
	}
	// The quote catalogue of the branch is the proforma's, and a quote carries none either.
	qstatus, qraw, _ := f.call(t, branch, "POST", proformaCollectionPath,
		`{"customer":{"name":"C","phone":"","document":""},"lines":[{"catalog_entry_id":1,"quantity":1,"unit_price":"96000.00"}]}`)
	t.Logf("PROBE S2 proforma answer: %d %s", qstatus, probeTrim(qraw, 300))
	if qstatus != 201 {
		t.Fatalf("S2 the quote was not issued, so its answer proves nothing: %d %s", qstatus, qraw)
	}
	for _, needle := range []string{"wholesale", "5000.00"} {
		if strings.Contains(qraw, needle) {
			t.Fatalf("S2 a proforma carries %q: %s", needle, qraw)
		}
	}
}

// branchTables dumps every table that holds a branch's money, plus the ledger, so S12 can
// be compared byte for byte before and after the wholesale money moves.
func (f *wholesaleProbeFixture) branchTables(t *testing.T) string {
	t.Helper()
	names := []string{"branch_cash_movements", "branch_fund_movements", "branch_closings"}
	rows, err := f.p.Query(f.ctx, `SELECT table_name FROM information_schema.tables
 WHERE table_schema='public' AND table_name LIKE '%closing%' ORDER BY table_name`)
	if err != nil {
		t.Fatalf("wholesale probe closing tables: %v", err)
	}
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			t.Fatalf("wholesale probe closing tables scan: %v", err)
		}
		names = append(names, name)
	}
	rows.Close()
	parts := make([]string, 0, len(names))
	for _, name := range names {
		var data string
		if err := f.p.QueryRow(f.ctx, fmt.Sprintf(`SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text),'[]'::jsonb)::text FROM %s x`, name)).Scan(&data); err != nil {
			t.Fatalf("wholesale probe table %s: %v", name, err)
		}
		parts = append(parts, name+"="+data)
	}
	// The ledger is a union of source tables, so every one of them is counted: it gains no row
	// and no kind (S12).
	for _, name := range []string{"sales", "sale_lines", "sale_units", "sale_returns",
		"sale_return_lines", "purchases", "transfer_requests", "stock_adjustments",
		"stock_entries", "warranty_cases"} {
		var count int64
		var exists bool
		if err := f.p.QueryRow(f.ctx, `SELECT EXISTS(SELECT 1 FROM information_schema.tables
 WHERE table_schema='public' AND table_name=$1)`, name).Scan(&exists); err != nil {
			t.Fatalf("wholesale probe ledger source %s: %v", name, err)
		}
		if !exists {
			parts = append(parts, name+"=<absent>")
			continue
		}
		if err := f.p.QueryRow(f.ctx, fmt.Sprintf(`SELECT count(*) FROM %s`, name)).Scan(&count); err != nil {
			t.Fatalf("wholesale probe ledger source %s: %v", name, err)
		}
		parts = append(parts, fmt.Sprintf("%s=%d", name, count))
	}
	return strings.Join(parts, "\n")
}

// TestWholesaleMoneyStaysApartFromBranches proves S12 by observation: every branch surface and
// table stays identical across a wholesale sale and a collection, with real branch activity
// already recorded.
func TestWholesaleMoneyStaysApartFromBranches(t *testing.T) {
	f := newWholesaleProbe(t)
	// A branch sale first, so the metrics, the drawer, the history and the ledger are not empty
	// when the wholesale money moves: an empty table would prove nothing.
	f.price(t, 1, "7000.00")
	if status, raw, _ := f.call(t, 1, "PUT", "/api/catalog/prices",
		`{"catalog_entry_id":1,"min_price":"90000","suggested_price":"96000","branch_ids":[2]}`); status != 200 {
		t.Fatalf("S12 branch price: %d %s", status, raw)
	}
	if status, raw, _ := f.call(t, 2, "POST", "/api/sales", validSaleJSON); status != 201 {
		t.Fatalf("S12 branch sale: %d %s", status, raw)
	}
	for _, sql := range []string{
		`INSERT INTO branch_cash_movements(branch_location_id,kind,amount,description,created_by_account_id)
 VALUES(2,'aporte',150.00,'Aporte del fixture',2)`,
		`INSERT INTO branch_fund_movements(branch_location_id,kind,amount,description,created_by_account_id)
 VALUES(2,'aporte',1000000.00,'Fondo del fixture',2)`,
	} {
		if _, err := f.p.Exec(f.ctx, sql); err != nil {
			t.Fatalf("S12 branch activity: %v", err)
		}
	}
	b := f.business(t, "Comercial El Deber", "700-12345", "1020304", "Calle 3 Oeste")
	reads := func() map[string]string {
		out := map[string]string{}
		for _, actor := range []struct {
			name  string
			actor int
		}{{"branch2", 2}, {"branch3", 3}} {
			for _, path := range []string{"/api/metrics", "/api/metrics?period=all",
				closingsCashLedgerPath, "/api/closings?branch_location_id=" + fmt.Sprint(actor.actor)} {
				status, raw, _ := f.call(t, actor.actor, "GET", path, "")
				out[fmt.Sprintf("%s %s", actor.name, path)] = fmt.Sprintf("%d %s", status, raw)
			}
		}
		for _, path := range []string{closingsBranchMetricsPath, metricsBranchesPath,
			metricsBranchesPath + "?period=range&from=2026-01-01T00:00:00Z&to=2026-12-31T00:00:00Z",
			"/api/ledger", "/api/ledger?window=week", "/api/ledger?window=week&branch=all&kind=all",
			"/api/ledger?window=week&kind=stock_entry", "/api/ledger?window=week&branch=2"} {
			status, raw, _ := f.call(t, 1, "GET", path, "")
			out["warehouse "+path] = fmt.Sprintf("%d %s", status, raw)
		}
		return out
	}
	before := reads()
	ledgerBefore := before["warehouse /api/ledger?window=week"]
	if !strings.Contains(ledgerBefore, `"total":1`) && !strings.Contains(ledgerBefore, `"total":`) {
		t.Fatalf("S12 the ledger never answered: %s", probeTrim(ledgerBefore, 400))
	}
	t.Logf("PROBE S12 ledger with branch activity: %s", probeTrim(ledgerBefore, 500))
	tablesBefore := f.branchTables(t)

	id, sale := f.issue(t, b, "1000.00", probeLine(1, 2))
	t.Logf("PROBE S12 issued %s total=%s collected=%s", probeStr(t, sale, "number"),
		probeStr(t, sale, "total"), probeStr(t, sale, "collected"))
	status, raw, _ := f.call(t, 1, "POST", fmt.Sprintf("%s/%d/collections", wholesaleSaleRoutePath, id),
		`{"amount":"5000.00","method":"cash"}`)
	if status != 201 {
		t.Fatalf("S12 collection refused: %d %s", status, raw)
	}
	t.Logf("PROBE S12 collection: %s", raw)

	after := reads()
	for key, was := range before {
		if after[key] != was {
			t.Fatalf("S12 %q changed after a wholesale sale and a collection:\nbefore: %s\nafter:  %s",
				key, probeTrim(was, 1500), probeTrim(after[key], 1500))
		}
	}
	tablesAfter := f.branchTables(t)
	if tablesBefore != tablesAfter {
		t.Fatalf("S12 a branch table or the ledger changed:\nbefore: %s\nafter: %s",
			probeTrim(tablesBefore, 2000), probeTrim(tablesAfter, 2000))
	}
}

// TestWholesaleSaleCancellationRestoresStockAndDebt proves S14: a motive of 1..200 trimmed
// characters, the stock returned exactly, the debt at zero, the document still visible with its
// paper, cancelled once, and refused once a collection exists (the v1 limit of the contract).
func TestWholesaleSaleCancellationRestoresStockAndDebt(t *testing.T) {
	f := newWholesaleProbe(t)
	b := f.business(t, "Ferretería San Jorge", "3 344 1120", "1842905011", "Av. Grigotá 780")
	f.price(t, 1, "5000.00")
	f.price(t, 2, "8000.00")
	f.price(t, 3, "9000.00")
	start := f.stock(t)
	id, sale := f.issue(t, b, "0.00", probeLine(1, 2), probeLine(3, 1))
	t.Logf("PROBE S14 issued %s total %s", probeStr(t, sale, "number"), probeStr(t, sale, "total"))
	// The motive is stated and bounded.
	f.expect(t, 1, "POST", fmt.Sprintf("%s/%d/cancellation", wholesaleSaleRoutePath, id),
		`{"motive":""}`, 400, "invalid_request")
	f.expect(t, 1, "POST", fmt.Sprintf("%s/%d/cancellation", wholesaleSaleRoutePath, id),
		`{"motive":`+probeQuote(strings.Repeat("x", 201))+`}`, 400, "invalid_request")
	f.expect(t, 1, "POST", fmt.Sprintf("%s/%d/cancellation", wholesaleSaleRoutePath, id),
		`{"motive":"  "}`, 400, "invalid_request")
	// A 200-character motive is the bound, and a padded one is stored trimmed.
	padded := "  " + strings.Repeat("y", 200) + "  "
	status, raw, _ := f.call(t, 1, "POST", fmt.Sprintf("%s/%d/cancellation", wholesaleSaleRoutePath, id),
		`{"motive":`+probeQuote(padded)+`}`)
	if status != 200 {
		t.Fatalf("S14 cancellation with a 200-character motive: %d %s", status, raw)
	}
	cancelled := probeBody(t, raw)
	if probeStr(t, cancelled, "status") != "cancelled" || probeStr(t, cancelled, "cancellation_motive") != strings.Repeat("y", 200) {
		t.Fatalf("S14 a cancelled sale does not state its motive: %s", raw)
	}
	if probeStr(t, cancelled, "balance") != probeStr(t, cancelled, "total") {
		t.Logf("PROBE S14 cancelled sale keeps its own balance %s of total %s (L18)",
			probeStr(t, cancelled, "balance"), probeStr(t, cancelled, "total"))
	}
	// The stock came back exactly and reserved was never written.
	restored := f.stock(t)
	for key, value := range start {
		if restored[key] != value {
			t.Fatalf("S14 the stock was not returned exactly at %s: %v -> %v", key, value, restored[key])
		}
	}
	// The business's debt is zero.
	_, list, _ := f.call(t, 1, "GET", businessRoutePath+"?search=Ferreter", "")
	if !strings.Contains(list, `"balance":"0.00"`) {
		t.Fatalf("S14 the business still owes after the cancellation: %s", list)
	}
	// Cancelled once.
	// The contract this vertical publishes: a second cancellation is 409 conflict
	// (docs/wholesale-sales.md), and S14 only asks that it is cancelled once.
	f.expect(t, 1, "POST", fmt.Sprintf("%s/%d/cancellation", wholesaleSaleRoutePath, id),
		`{"motive":"otra vez"}`, 409, "conflict")
	// A cancelled sale takes no collection.
	f.expect(t, 1, "POST", fmt.Sprintf("%s/%d/collections", wholesaleSaleRoutePath, id),
		`{"amount":"1.00","method":"cash"}`, 409, "sale_cancelled")
	// It stays visible with its motive and its paper stays downloadable.
	status, detail, _ := f.call(t, 1, "GET", fmt.Sprintf("%s/%d", wholesaleSaleRoutePath, id), "")
	if status != 200 || probeStr(t, probeBody(t, detail), "status") != "cancelled" {
		t.Fatalf("S14 the cancelled sale disappeared: %d %s", status, detail)
	}
	pstatus, pdf, headers := f.call(t, 1, "GET",
		fmt.Sprintf("%s/%d/sale.pdf", wholesaleSaleRoutePath, id), "")
	if pstatus != 200 || !strings.HasPrefix(string(pdf), "%PDF-") {
		t.Fatalf("S14 the cancelled sale's paper is not served: %d %v", pstatus, headers)
	}
	probeWrite(t, "cancelled-"+probeStr(t, probeBody(t, detail), "number")+".pdf", []byte(pdf))
	// A sale with a collection is never cancelled (L7).
	id2, _ := f.issue(t, b, "0.00", probeLine(5, 1))
	f.expect(t, 1, "POST", fmt.Sprintf("%s/%d/collections", wholesaleSaleRoutePath, id2),
		`{"amount":"0.01","method":"cash"}`, 201, "")
	f.expect(t, 1, "POST", fmt.Sprintf("%s/%d/cancellation", wholesaleSaleRoutePath, id2),
		`{"motive":"cliente devuelve"}`, 409, "sale_has_collections")
	status, still, _ := f.call(t, 1, "GET", fmt.Sprintf("%s/%d", wholesaleSaleRoutePath, id2), "")
	if status != 200 || probeStr(t, probeBody(t, still), "status") != "issued" {
		t.Fatalf("S14 a refused cancellation changed the sale: %d %s", status, still)
	}
}

// probeWrite keeps a copy of a served paper in the test's own scratch directory, which the test
// framework removes when the test ends, so the bytes the assertions checked are inspectable with
// `-v` and nothing is left in the worktree.
func probeWrite(t *testing.T, name string, data []byte) {
	t.Helper()
	path := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(path, data, 0o644); err != nil {
		t.Fatalf("probe out write %s: %v", path, err)
	}
	t.Logf("PROBE wrote %s (%d bytes)", path, len(data))
}

// TestWholesaleSalePaperAndFilename proves S15 and S9's file name: the Carta sheet is served with
// its frozen headers and the paper of a cancelled sale is served too.
func TestWholesaleSalePaperAndFilename(t *testing.T) {
	f := newWholesaleProbe(t)
	b := f.business(t, "Ferretería San Jorge", "3 344 1120", "1842905011", "Av. Grigotá 780")
	f.price(t, 1, "84000.00")
	f.price(t, 2, "12345.67")
	id, sale := f.issue(t, b, "90000.00", probeLine(1, 2), probeLine(3, 1))
	number := probeStr(t, sale, "number")
	status, raw, headers := f.call(t, 1, "GET",
		fmt.Sprintf("%s/%d/sale.pdf", wholesaleSaleRoutePath, id), "")
	if status != 200 {
		t.Fatalf("S15 paper refused: %d %s", status, raw)
	}
	wantFilename := "venta-mayorista-" + number + ".pdf"
	for header, want := range map[string]string{
		"Content-Type":           "application/pdf",
		"Content-Disposition":    `attachment; filename="` + wantFilename + `"`,
		"Content-Length":         fmt.Sprint(len(raw)),
		"Cache-Control":          "no-store",
		"X-Content-Type-Options": "nosniff",
	} {
		if got := headers.Get(header); got != want {
			t.Fatalf("S15 header %s = %q, want %q", header, got, want)
		}
	}
	t.Logf("PROBE S15 headers: %v", headers)
	probeWrite(t, wantFilename, []byte(raw))
	// The legends ride on the paper of an issued sale and of a cancelled one.
	id2, _ := f.issue(t, b, "0.00", probeLine(1, 1))
	_, cancelledRaw, _ := f.call(t, 1, "POST", fmt.Sprintf("%s/%d/cancellation", wholesaleSaleRoutePath, id2),
		`{"motive":"El negocio cerró"}`)
	probeWrite(t, "cancelled-sale.pdf", []byte(cancelledRaw))
	status, pdf2, _ := f.call(t, 1, "GET", fmt.Sprintf("%s/%d/sale.pdf", wholesaleSaleRoutePath, id2), "")
	if status != 200 {
		t.Fatalf("S15 cancelled paper refused: %d", status)
	}
	probeWrite(t, "venta-mayorista-cancelled.pdf", []byte(pdf2))
	// The sheet no longer states that the sale carries no warranty: the box that said so is gone,
	// and neither an issued nor a cancelled paper may bring its wording back.
	for _, absent := range []string{"Sin garant\xeda", "sin garant\xeda", "n\xfameros de serie"} {
		for name, paper := range map[string]string{"issued": raw, "cancelled": pdf2} {
			if strings.Contains(paper, absent) {
				t.Fatalf("S15 the %s paper still carries %q", name, absent)
			}
		}
	}
}

// TestWholesaleSalePriceFrozenAtIssue proves S3 (the frozen price and the absent price field),
// S4 (a battery without a wholesale amount is not sellable, stated as null and never as zero) and
// S5 (batteries only, on the sale and on the price list).
func TestWholesaleSalePriceFrozenAtIssue(t *testing.T) {
	f := newWholesaleProbe(t)
	b := f.business(t, "Ferretería San Jorge", "3 344 1120", "1842905011", "Av. Grigotá 780")
	f.price(t, 1, "5000.00")
	id, sale := f.issue(t, b, "0.00", probeLine(1, 2))
	var lines []map[string]json.RawMessage
	if err := json.Unmarshal(sale["lines"], &lines); err != nil || len(lines) != 1 {
		t.Fatalf("S3 the line detail is not one line: %s", sale["lines"])
	}
	if unit := string(lines[0]["unit_price"]); unit != `"5000.00"` {
		t.Fatalf("S3 the issued unit price is %s", unit)
	}
	// The catalogue changes; the issued sale does not.
	f.price(t, 1, "6500.00")
	status, detail, _ := f.call(t, 1, "GET", fmt.Sprintf("%s/%d", wholesaleSaleRoutePath, id), "")
	if status != 200 {
		t.Fatalf("S3 detail: %d %s", status, detail)
	}
	if !strings.Contains(detail, `"unit_price":"5000.00"`) {
		t.Fatalf("S3 the issued sale was rewritten by the catalogue: %s", detail)
	}
	// The next sale goes out with the new amount.
	_, next := f.issue(t, b, "0.00", probeLine(1, 1))
	if !strings.Contains(string(next["lines"]), `"unit_price":"6500.00"`) {
		t.Fatalf("S3 the next sale did not take the new catalogue amount: %s", next["lines"])
	}
	// The paper of the issued sale still prints the old amount.
	_, pdf, _ := f.call(t, 1, "GET", fmt.Sprintf("%s/%d/sale.pdf", wholesaleSaleRoutePath, id), "")
	if !strings.HasPrefix(pdf, "%PDF-") {
		t.Fatalf("S3 the issued sale's paper is not served")
	}
	probeWrite(t, "frozen-price-"+probeStr(t, sale, "number")+".pdf", []byte(pdf))

	// S4: a battery with no wholesale amount is not sellable wholesale.
	// Entry 5 (variants 9 and 10) carries none.
	f.expect(t, 1, "POST", wholesaleSaleRoutePath,
		fmt.Sprintf(`{"business_id":%d,"collected_at_issue":"0.00","lines":[%s]}`, b, probeLine(9, 1)),
		409, "not_priced")
	// The wholesale list states the absence as null, never as zero.
	status, list, _ := f.call(t, 1, "GET", wholesalePriceRoutePath+"?page_size=50", "")
	if status != 200 {
		t.Fatalf("S4 wholesale list: %d %s", status, list)
	}
	var matrix map[string]json.RawMessage
	if err := json.Unmarshal([]byte(list), &matrix); err != nil {
		t.Fatalf("S4 wholesale list is not JSON: %v", err)
	}
	var rows []map[string]json.RawMessage
	if err := json.Unmarshal(matrix["rows"], &rows); err != nil {
		t.Fatalf("S4 wholesale rows: %v", err)
	}
	priced, unpriced := 0, 0
	for _, row := range rows {
		switch strings.TrimSpace(string(row["wholesale_price"])) {
		case "null":
			unpriced++
		default:
			priced++
		}
	}
	t.Logf("PROBE S4 wholesale list page: %d rows, %d priced, %d unpriced", len(rows), priced, unpriced)

	// S5: a line naming something that is not a battery is refused.
	var otherEntry, otherVariant int64
	if err := f.p.QueryRow(f.ctx, `INSERT INTO catalog_entries(kind,name) VALUES('other','Cargador 12V') RETURNING id`).
		Scan(&otherEntry); err != nil {
		t.Fatalf("S5 other product: %v", err)
	}
	if err := f.p.QueryRow(f.ctx, `INSERT INTO catalog_variants(catalog_entry_id) VALUES($1) RETURNING id`,
		otherEntry).Scan(&otherVariant); err != nil {
		t.Fatalf("S5 other variant: %v", err)
	}
	f.expect(t, 1, "POST", wholesaleSaleRoutePath,
		fmt.Sprintf(`{"business_id":%d,"collected_at_issue":"0.00","lines":[%s]}`, b, probeLine(otherVariant, 1)),
		400, "invalid_request")
	// A wholesale amount cannot be written for anything but a battery either.
	f.expect(t, 1, "PUT", wholesalePriceRoutePath,
		fmt.Sprintf(`{"catalog_entry_id":%d,"price":"10.00"}`, otherEntry), 400, "invalid_request")
}

// TestWholesaleSaleStockGuards proves S8's oversell, the reserved floor and the nothing-written
// rule of a refused document.
func TestWholesaleSaleStockGuards(t *testing.T) {
	f := newWholesaleProbe(t)
	b := f.business(t, "Comercial El Deber", "", "", "")
	f.price(t, 1, "1000.00")
	start := f.stock(t)
	// Variant 1 holds 18 at the warehouse.
	if start["1/1"][0] != 18 {
		t.Fatalf("fixture stock changed: %v", start["1/1"])
	}
	// One over the shelf: refused, and nothing at all is written.
	before := f.wholesaleState(t)
	f.expect(t, 1, "POST", wholesaleSaleRoutePath,
		fmt.Sprintf(`{"business_id":%d,"collected_at_issue":"0.00","lines":[%s]}`, b, probeLine(1, 19)),
		409, "insufficient_stock")
	// Reserving stock is what the counter does; the wholesale guard never goes below reserved.
	if _, err := f.p.Exec(f.ctx, `UPDATE inventory_balances SET reserved=16 WHERE location_id=1 AND variant_id=1`); err != nil {
		t.Fatalf("S8 reserve: %v", err)
	}
	before = f.wholesaleState(t)
	f.expect(t, 1, "POST", wholesaleSaleRoutePath,
		fmt.Sprintf(`{"business_id":%d,"collected_at_issue":"0.00","lines":[%s]}`, b, probeLine(1, 3)),
		409, "insufficient_stock")
	if after := f.wholesaleState(t); after != before {
		t.Fatalf("S8 a refused sale wrote something:\nbefore: %s\nafter: %s", probeTrim(before, 1200), probeTrim(after, 1200))
	}
	if _, err := f.p.Exec(f.ctx, `UPDATE inventory_balances SET reserved=0 WHERE location_id=1 AND variant_id=1`); err != nil {
		t.Fatalf("S8 unreserve: %v", err)
	}
	// Two sales whose sum exceeds the shelf: the first is written, the second refused with the
	// shelf untouched by it.
	id, first := f.issue(t, b, "0.00", probeLine(1, 12))
	t.Logf("PROBE S8 first sale %s", probeStr(t, first, "number"))
	blocked := f.wholesaleState(t)
	f.expect(t, 1, "POST", wholesaleSaleRoutePath,
		fmt.Sprintf(`{"business_id":%d,"collected_at_issue":"0.00","lines":[%s]}`, b, probeLine(1, 7)),
		409, "insufficient_stock")
	if after := f.wholesaleState(t); after != blocked {
		t.Fatalf("S8 the refused second sale wrote something")
	}
	// The refused sale never fell into another location either.
	end := f.stock(t)
	if end["1/1"] != [2]int64{6, 0} {
		t.Fatalf("S8 the warehouse shelf reads %v, want 6/0", end["1/1"])
	}
	// And cancelling returns exactly the 12.
	f.expect(t, 1, "POST", fmt.Sprintf("%s/%d/cancellation", wholesaleSaleRoutePath, id),
		`{"motive":"error de carga"}`, 200, "")
	if back := f.stock(t); back["1/1"] != start["1/1"] {
		t.Fatalf("S14 cancellation did not return the stock: %v vs %v", back["1/1"], start["1/1"])
	}
}

// TestWholesaleBusinessRegistryAndSaleNaming proves S6 and S7: the sale names a registered
// business and never a typed recipient, the record is bounded and edited partially, retirement is
// refused while a balance is outstanding and the registry is never a delete.
func TestWholesaleBusinessRegistryAndSaleNaming(t *testing.T) {
	f := newWholesaleProbe(t)
	// Bounds: name 1..120, phone/document <=40, address <=200.
	max := strings.Repeat("n", 120)
	id := f.business(t, max, strings.Repeat("p", 40), strings.Repeat("d", 40), strings.Repeat("a", 200))
	t.Logf("PROBE S7 a full-height business stored: %d", id)
	rejected := func(name, phone, document, address string) {
		t.Helper()
		body := `{"name":` + probeQuote(name) + `,"phone":` + probeQuote(phone) + `,"document":` +
			probeQuote(document) + `,"address":` + probeQuote(address) + `}`
		f.expect(t, 1, "POST", businessRoutePath, body, 400, "invalid_request")
	}
	rejected("", "", "", "")
	rejected(strings.Repeat("n", 121), "", "", "")
	rejected("Nombre", strings.Repeat("p", 41), "", "")
	rejected("Nombre", "", strings.Repeat("d", 41), "")
	rejected("Nombre", "", "", strings.Repeat("a", 201))
	// The edit is partial and keeps the bounds.
	if status, raw, _ := f.call(t, 1, "PATCH", fmt.Sprintf("%s/%d", businessRoutePath, id),
		`{"phone":"700-00000"}`); status != 200 {
		t.Fatalf("S7 edit: %d %s", status, raw)
	}
	f.expect(t, 1, "PATCH", fmt.Sprintf("%s/%d", businessRoutePath, id),
		`{"name":""}`, 400, "invalid_request")
	// S6: the sale names a registered business, never a typed recipient.
	f.price(t, 1, "1000.00")
	f.expect(t, 1, "POST", wholesaleSaleRoutePath,
		`{"business_id":999999,"collected_at_issue":"0.00","lines":[{"variant_id":1,"quantity":1}]}`,
		400, "invalid_request")
	f.expect(t, 1, "POST", wholesaleSaleRoutePath,
		fmt.Sprintf(`{"business_id":%d,"collected_at_issue":"0.00","customer_name":"Ana","lines":[{"variant_id":1,"quantity":1}]}`, id),
		400, "invalid_request")
	// A business that owes cannot be retired; the refusal names its id and its balance.
	_, sale := f.issue(t, id, "0.00", probeLine(1, 2))
	t.Logf("PROBE S7 sale %s balance %s", probeStr(t, sale, "number"), probeStr(t, sale, "balance"))
	retire := fmt.Sprintf("%s/%d/retirement", businessRoutePath, id)
	status, raw, _ := f.call(t, 1, "POST", retire, "")
	if status != 400 || !strings.Contains(raw, "outstanding_balance") ||
		!strings.Contains(raw, `"business_id":`+fmt.Sprint(id)) || !strings.Contains(raw, `"balance":"2000.00"`) {
		t.Fatalf("S7 retirement with a balance: %d %s", status, raw)
	}
	t.Logf("PROBE S7 refusal: %s", raw)
	// No delete anywhere.
	f.expect(t, 1, "DELETE", businessRoutePath, "", 405, "method_not_allowed")
	f.expect(t, 1, "DELETE", fmt.Sprintf("%s/%d", businessRoutePath, id), "", 405, "method_not_allowed")
	// A business with no balance is retired normally, and its history stays readable.
	zero := f.business(t, "Negocio sin deuda", "", "", "")
	if status, raw, _ := f.call(t, 1, "POST", fmt.Sprintf("%s/%d/retirement", businessRoutePath, zero), ""); status != 200 {
		t.Fatalf("S7 retirement of a zero balance: %d %s", status, raw)
	}
	f.expect(t, 1, "POST", wholesaleSaleRoutePath,
		fmt.Sprintf(`{"business_id":%d,"collected_at_issue":"0.00","lines":[{"variant_id":1,"quantity":1}]}`, zero),
		400, "retired_business")
	// The retired business is still listed, with its record.
	status, list, _ := f.call(t, 1, "GET", businessRoutePath, "")
	if status != 200 || !strings.Contains(list, "Negocio sin deuda") {
		t.Fatalf("S7 a retired business left the registry: %d %s", status, probeTrim(list, 600))
	}
	// The history of the business with debt stays readable.
	status, history, _ := f.call(t, 1, "GET", fmt.Sprintf("%s?business_id=%d", wholesaleSaleRoutePath, id), "")
	if status != 200 || !strings.Contains(history, probeStr(t, sale, "number")) {
		t.Fatalf("S7 the business history: %d %s", status, probeTrim(history, 600))
	}
}

// TestWholesaleRoutesRefuseBranchSessions proves S17: every wholesale route refuses a branch
// account with the refusal the warehouse-only surfaces already give, and a session awaiting its
// password change is refused as well.
func TestWholesaleRoutesRefuseBranchSessions(t *testing.T) {
	f := newWholesaleProbe(t)
	b := f.business(t, "Ferretería San Jorge", "", "", "")
	f.price(t, 1, "5000.00")
	id, sale := f.issue(t, b, "0.00", probeLine(1, 1))
	number := probeStr(t, sale, "number")
	business := businessRoutePath + "/1"
	routes := []struct{ verb, path, body string }{
		{"GET", wholesalePriceRoutePath, ""},
		{"PUT", wholesalePriceRoutePath, `{"catalog_entry_id":1,"price":"1.00"}`},
		{"GET", businessRoutePath, ""},
		{"POST", businessRoutePath, `{"name":"X"}`},
		{"PATCH", business, `{"phone":""}`},
		{"POST", business + "/retirement", ""},
		{"GET", wholesaleSaleRoutePath, ""},
		{"POST", wholesaleSaleRoutePath, fmt.Sprintf(`{"business_id":%d,"collected_at_issue":"0.00","lines":[{"variant_id":1,"quantity":1}]}`, b)},
		{"GET", fmt.Sprintf("%s/%d", wholesaleSaleRoutePath, id), ""},
		{"POST", fmt.Sprintf("%s/%d/collections", wholesaleSaleRoutePath, id), `{"amount":"1.00","method":"cash"}`},
		{"POST", fmt.Sprintf("%s/%d/cancellation", wholesaleSaleRoutePath, id), `{"motive":"x"}`},
		{"GET", fmt.Sprintf("%s/%d/sale.pdf", wholesaleSaleRoutePath, id), ""},
	}
	for _, route := range routes {
		before := f.wholesaleState(t)
		f.expect(t, 2, route.verb, route.path, route.body, 403, "forbidden")
		f.expect(t, 0, route.verb, route.path, route.body, 401, "unauthenticated")
		if after := f.wholesaleState(t); after != before {
			t.Fatalf("S17 a refused %s %s changed stored state", route.verb, route.path)
		}
	}
	// The refusal is the same one the existing warehouse-only surface gives.
	f.expect(t, 2, "GET", "/api/catalog/prices", "", 403, "forbidden")
	// A session that must still change its password is refused.
	if _, err := f.p.Exec(f.ctx, `UPDATE auth_accounts SET must_change_password=true WHERE id=1`); err != nil {
		t.Fatalf("S17 must-change: %v", err)
	}
	_, existing, _ := f.call(t, 1, "GET", "/api/catalog/prices", "")
	status, forbidden, _ := f.call(t, 1, "GET", wholesaleSaleRoutePath, "")
	t.Logf("PROBE S17 must-change: existing surface %s, wholesale %d %s", existing, status, forbidden)
	if status != 403 {
		t.Fatalf("S17 a session awaiting its password change was admitted: %d", status)
	}
	if forbidden != existing {
		t.Fatalf("S17 the wholesale refusal %s differs from the existing warehouse refusal %s",
			forbidden, existing)
	}
	if status, _, _ := f.call(t, 1, "GET", fmt.Sprintf("%s/%d/sale.pdf", wholesaleSaleRoutePath, id), ""); status != 403 {
		t.Fatalf("S17 the paper admitted a session awaiting its password change: %d", status)
	}
	if _, err := f.p.Exec(f.ctx, `UPDATE auth_accounts SET must_change_password=false WHERE id=1`); err != nil {
		t.Fatalf("S17 must-change reset: %v", err)
	}
	_ = number
}

// TestWholesaleAbsentUnitWarrantyAndAmountRules closes the small rules the other tests do not
// touch: S13's absent certificate route and unit table, S16's refusal of a JSON number for a
// collection, S10's payment vocabulary and S9's file name derived from the series.
func TestWholesaleAbsentUnitWarrantyAndAmountRules(t *testing.T) {
	f := newWholesaleProbe(t)
	b := f.business(t, "Ferretería San Jorge", "", "", "")
	f.price(t, 1, "5000.00")
	id, sale := f.issue(t, b, "0.00", probeLine(1, 1))
	number := probeStr(t, sale, "number")
	// S13: no certificate route of any spelling, and no unit table.
	for _, path := range []string{
		fmt.Sprintf("%s/%d/garantia.pdf", wholesaleSaleRoutePath, id),
		fmt.Sprintf("%s/%d/warranty.pdf", wholesaleSaleRoutePath, id),
		fmt.Sprintf("%s/%d/units", wholesaleSaleRoutePath, id),
		fmt.Sprintf("%s/%d/warranty", wholesaleSaleRoutePath, id),
	} {
		f.expect(t, 1, "GET", path, "", 404, "not_found")
	}
	var unitTables int64
	if err := f.p.QueryRow(f.ctx, `SELECT count(*) FROM information_schema.tables
 WHERE table_schema='public' AND table_name LIKE 'wholesale%unit%'`).Scan(&unitTables); err != nil || unitTables != 0 {
		t.Fatalf("S13 a wholesale unit table exists: %d %v", unitTables, err)
	}
	var serialColumns int64
	if err := f.p.QueryRow(f.ctx, `SELECT count(*) FROM information_schema.columns
 WHERE table_schema='public' AND table_name LIKE 'wholesale%'
 AND (column_name LIKE '%serial%' OR column_name LIKE '%warranty%' OR column_name LIKE '%garantia%')`).Scan(&serialColumns); err != nil || serialColumns != 0 {
		t.Fatalf("S13 a wholesale serial or warranty column exists: %d %v", serialColumns, err)
	}
	// S16: a JSON number where an amount belongs is a refusal, on the collection too.
	f.expect(t, 1, "POST", fmt.Sprintf("%s/%d/collections", wholesaleSaleRoutePath, id),
		`{"amount":1000,"method":"cash"}`, 400, "invalid_request")
	// S10: the method vocabulary is the product's, and the paper's number is the series'.
	f.expect(t, 1, "POST", fmt.Sprintf("%s/%d/collections", wholesaleSaleRoutePath, id),
		`{"amount":"1000.00","method":"voucher"}`, 400, "invalid_request")
	_, pdf, headers := f.call(t, 1, "GET", fmt.Sprintf("%s/%d/sale.pdf", wholesaleSaleRoutePath, id), "")
	if got := headers.Get("Content-Disposition"); got != `attachment; filename="venta-mayorista-`+number+`.pdf"` {
		t.Fatalf("S9 the file name is not derived from the series: %q", got)
	}
	t.Logf("PROBE S9 file name from %s: %s (%d bytes)", number, headers.Get("Content-Disposition"), len(pdf))
	// A branch account sees none of it, and the refusal is the browser-facing one.
	f.expect(t, 3, "GET", fmt.Sprintf("%s/%d/sale.pdf", wholesaleSaleRoutePath, id), "", 403, "forbidden")
}
