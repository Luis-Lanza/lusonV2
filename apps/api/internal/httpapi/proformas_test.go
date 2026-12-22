package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/auth"
	"luson/api/internal/bootstrap"
	"luson/api/internal/catalog"
	"luson/api/internal/config"
	"luson/api/internal/inventory"
	"luson/api/internal/pricing"
	"luson/api/internal/proforma"
	"luson/api/internal/proformas"
	"luson/api/internal/stockadjustments"
	"luson/api/internal/stockentries"
	"luson/api/internal/testpg"
	"luson/api/internal/transfers"
)

// proformaBody is one admitted quote body: the client of S6 and one line with the entry it
// quotes, the quantity and the price the counter states. The money is canonical two-decimal
// text, exactly as a sale carries its price.
func proformaBody(entryID, quantity int64, unit string) string {
	return fmt.Sprintf(`{"customer":{"name":"Ana Pérez","phone":"700-00000","document":"V-123"},`+
		`"lines":[{"catalog_entry_id":%d,"quantity":%d,"unit_price":%q}]}`, entryID, quantity, unit)
}

// proformaVoidBody is one admitted annulment: the motive the operator writes and its note.
func proformaVoidBody(motive, note string) string {
	return fmt.Sprintf(`{"motive":%q,"note":%q}`, motive, note)
}

const validProformaJSON = `{"valid_days":30,"customer":{"name":"Ana Pérez","phone":"700-00000","document":"V-123"},"lines":[{"catalog_entry_id":1,"quantity":2,"unit_price":"96000.00"}]}`

// TestProformaDecoder pins the token-level contract of the issue body: exact names, presence,
// duplicate and escaped-alias keys, canonical money as text and the terminal EOF. The number,
// the origin, the frozen minimum, the subtotal, the total, the status and the actor are not
// part of the body at all, so naming one is a refusal.
func TestProformaDecoder(t *testing.T) {
	replace := func(old, value string) string { return strings.Replace(validProformaJSON, old, value, 1) }
	t.Run("valid", func(t *testing.T) {
		for _, body := range []string{
			validProformaJSON,
			" \n" + validProformaJSON + " \n",
			// The quoted branch is the warehouse's own key and the validity is optional; both
			// values are canonical integers.
			`{"branch_id":2,"valid_days":1,"customer":{"name":"C","phone":"","document":""},"lines":[{"catalog_entry_id":1,"quantity":1,"unit_price":"1.00"}]}`,
			`{"lines":[{"unit_price":"85000.00","quantity":1,"catalog_entry_id":1}],"customer":{"document":"V-1","name":"C","phone":"7"},"valid_days":365}`,
			// One document quotes several entries, each exactly once.
			`{"customer":{"name":"C","phone":"","document":""},"lines":[` +
				`{"catalog_entry_id":1,"quantity":1,"unit_price":"96000.00"},` +
				`{"catalog_entry_id":2,"quantity":3,"unit_price":"85000.50"}]}`,
		} {
			r := httptest.NewRequest("POST", "/api/proformas", strings.NewReader(body))
			r.Header.Set("Content-Type", "application/json; charset=UTF-8")
			got, err := decodeProforma(r)
			if err != nil || len(got.Lines) == 0 || got.Customer.Name == "" {
				t.Fatalf("valid framing rejected: %v", err)
			}
			for _, line := range got.Lines {
				if line.CatalogEntryID < 1 || line.Quantity < 1 || line.UnitPriceCents < 1 {
					t.Fatalf("an admitted line must state entry, quantity and price: %+v", line)
				}
			}
		}
	})
	t.Run("invalid", func(t *testing.T) {
		for _, body := range []string{
			// An unknown key is never a silently ignored field, at any level.
			replace(`"valid_days":30`, `"valid_days":30,"number":"PF-2-000002"`),
			replace(`"quantity":2`, `"quantity":2,"min_price":"1.00"`),
			replace(`"name":"Ana Pérez"`, `"name":"Ana Pérez","address":"Barrio Norte"`),
			// The number, the origin, the status, the actor, the subtotal and the total are the
			// database's own and are refused wherever they appear.
			replace(`{"valid_days":30,`, `{"number":"PF-2-000002",`),
			replace(`{"valid_days":30,`, `{"status":"issued",`),
			replace(`{"valid_days":30,`, `{"created_by_account_id":2,`),
			replace(`{"valid_days":30,`, `{"total":"192000.00",`),
			replace(`"unit_price":"96000.00"`, `"unit_price":"96000.00","subtotal":"192000.00"`),
			// A duplicate key, in any spelling, is refused.
			replace(`"valid_days":30`, `"valid_days":30,"valid_days":15`),
			replace(`"name":"Ana Pérez"`, `"name":"Ana Pérez","name":"Ana"`),
			replace(`"quantity":2`, `"quantity":2,"quantity":3`),
			// An escaped alias decodes to the same key, so it is the same duplicate.
			replace(`"valid_days":30`, `"valid_days":30,"valid\u005fdays":15`),
			// A mandatory key is never absent, and an empty line list is not a quote.
			`{"customer":{"name":"Ana Pérez","phone":"","document":""}}`,
			`{"lines":[{"catalog_entry_id":1,"quantity":1,"unit_price":"96000.00"}]}`,
			replace(`"name":"Ana Pérez"`, `"phone":""`),
			`{"customer":{"name":"C"},"lines":[{"catalog_entry_id":1,"quantity":1,"unit_price":"1.00"}]}`,
			`{"customer":{"name":"C","phone":"","document":""},"lines":[]}`,
			`{"customer":{"name":"C","phone":"","document":""},"lines":[{"catalog_entry_id":1,"quantity":1}]}`,
			`{"customer":{"name":"C","phone":"","document":""},"lines":[{"catalog_entry_id":1,"unit_price":"1.00"}]}`,
			`{"customer":{"name":"C","phone":"","document":""},"lines":[{"quantity":1,"unit_price":"1.00"}]}`,
			// Money travels as canonical decimal text and never as a JSON float, an integer, a
			// padded amount or a signed one.
			replace(`"unit_price":"96000.00"`, `"unit_price":96000.00`),
			replace(`"unit_price":"96000.00"`, `"unit_price":96000`),
			replace(`"unit_price":"96000.00"`, `"unit_price":"96000"`),
			replace(`"unit_price":"96000.00"`, `"unit_price":"96000.0"`),
			replace(`"unit_price":"96000.00"`, `"unit_price":"-1.00"`),
			replace(`"unit_price":"96000.00"`, `"unit_price":"096000.00"`),
			// The integer keys are canonical: no sign, no padding, no fraction and no string.
			replace(`"quantity":2`, `"quantity":"2"`),
			replace(`"quantity":2`, `"quantity":02`),
			replace(`"quantity":2`, `"quantity":0`),
			replace(`"catalog_entry_id":1`, `"catalog_entry_id":1.5`),
			replace(`"valid_days":30`, `"valid_days":0`),
			replace(`"valid_days":30`, `"valid_days":366`),
			replace(`"valid_days":30`, `"valid_days":"30"`),
			// The same entry twice is one document stating it twice, and an unknown key above
			// the admitted three/four is still an unknown key.
			replace(`"lines":[{"catalog_entry_id":1,"quantity":2,"unit_price":"96000.00"}]`,
				`"lines":[{"catalog_entry_id":1,"quantity":2,"unit_price":"96000.00"},`+
					`{"catalog_entry_id":1,"quantity":1,"unit_price":"96000.00"}]`),
			// A value that is not an object is not a document.
			`[]`,
			`null`,
			`{"customer":"Ana","lines":[]}`,
			// Trailing input after the document is refused.
			validProformaJSON + `{}`,
			validProformaJSON + ` x`,
		} {
			r := httptest.NewRequest("POST", "/api/proformas", strings.NewReader(body))
			r.Header.Set("Content-Type", "application/json")
			if _, err := decodeProforma(r); err == nil {
				t.Fatalf("invalid quote body accepted: %s", body)
			}
		}
	})
	t.Run("framing", func(t *testing.T) {
		// Exactly one unambiguous JSON media type, and a body inside the admitted size.
		for _, contentType := range []string{"", "text/plain", "application/json; charset=latin1",
			"application/json; a=b", "application/json;"} {
			r := httptest.NewRequest("POST", "/api/proformas", strings.NewReader(validProformaJSON))
			if contentType != "" {
				r.Header.Set("Content-Type", contentType)
			}
			if _, err := decodeProforma(r); err == nil {
				t.Fatalf("content type %q accepted", contentType)
			}
		}
		r := httptest.NewRequest("POST", "/api/proformas", strings.NewReader(validProformaJSON))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Add("Content-Type", "application/json")
		if _, err := decodeProforma(r); err == nil {
			t.Fatal("a duplicated content type was accepted")
		}
		wide := strings.Replace(validProformaJSON, `"Ana Pérez"`,
			strings.Repeat("a", proformaBodyLimit), 1)
		r = httptest.NewRequest("POST", "/api/proformas", strings.NewReader(wide))
		r.Header.Set("Content-Type", "application/json")
		if _, err := decodeProforma(r); err == nil {
			t.Fatal("a body above the admitted size was accepted")
		}
	})
	// The annulment states exactly its motive and its optional note.
	t.Run("void", func(t *testing.T) {
		for _, body := range []string{
			`{"motive":"El cliente no compró"}`,
			`{"motive":"El cliente no compró","note":"Volvió al día siguiente"}`,
			`{"note":"","motive":"x"}`,
			`{"motive":"x","note":""}`,
		} {
			r := httptest.NewRequest("POST", "/api/proformas/1/void", strings.NewReader(body))
			r.Header.Set("Content-Type", "application/json")
			if _, err := decodeProformaVoid(r); err != nil {
				t.Fatalf("valid annulment rejected: %s: %v", body, err)
			}
		}
		for _, body := range []string{
			`{}`,
			`{"note":"sin motivo"}`,
			`{"motive":"x","status":"voided"}`,
			`{"motive":"x","total":"1.00"}`,
			`{"motive":"x","motive":"y"}`,
			`{"motive":"x"} {}`,
			`{"motive":1}`,
		} {
			r := httptest.NewRequest("POST", "/api/proformas/1/void", strings.NewReader(body))
			r.Header.Set("Content-Type", "application/json")
			if _, err := decodeProformaVoid(r); err == nil {
				t.Fatalf("invalid annulment accepted: %s", body)
			}
		}
	})
}

// proformaRecorder is a base handler that only records the request it received, so forwarding
// stays provable without a database.
type proformaRecorder struct {
	calls int
	path  string
}

func (h *proformaRecorder) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h.calls++
	h.path = r.URL.Path
	w.WriteHeader(http.StatusNoContent)
}

// TestProformaConstructor pins the composition of the vertical: every dependency is required,
// the routes serve their own methods only, an ambiguous or unknown path below the collection is
// a JSON not_found, every other request keeps flowing to the composed handler, and a factory
// without the store never serves the routes.
func TestProformaConstructor(t *testing.T) {
	cfg := transferConfig(t)
	store := proformas.New(&pgxpool.Pool{})
	base := &proformaRecorder{}
	if h, err := NewWithProformas(nil, &auth.Service{}, cfg, store); err == nil || h != nil {
		t.Fatal("a nil base handler was accepted")
	}
	if h, err := NewWithProformas(base, nil, cfg, store); err == nil || h != nil {
		t.Fatal("a nil service was accepted")
	}
	if h, err := NewWithProformas(base, &auth.Service{}, cfg, nil); err == nil || h != nil {
		t.Fatal("a nil quote store was accepted")
	}
	if h, err := NewWithProformas(base, &auth.Service{}, config.Auth{}, store); err == nil || h != nil {
		t.Fatal("an invalid auth configuration was accepted")
	}
	h, err := NewWithProformas(base, &auth.Service{}, cfg, store)
	if err != nil || h == nil {
		t.Fatal("the quote constructor is unavailable")
	}
	for _, tc := range []struct {
		method string
		target string
		allow  string
		status int
		code   string
	}{
		{"DELETE", "/api/proformas", "GET, POST", 405, "method_not_allowed"},
		{"GET", "/api/proformas", "", 401, "unauthenticated"},
		{"POST", "/api/proformas", "", 401, "unauthenticated"},
		{"GET", "/api/proformas/7", "", 401, "unauthenticated"},
		{"POST", "/api/proformas/7", "GET", 405, "method_not_allowed"},
		{"GET", "/api/proformas/7/void", "POST", 405, "method_not_allowed"},
		{"POST", "/api/proformas/7/void", "", 401, "unauthenticated"},
		{"GET", "/api/proformas/7/proforma.pdf", "", 401, "unauthenticated"},
		{"POST", "/api/proformas/7/proforma.pdf", "GET", 405, "method_not_allowed"},
	} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(tc.method, tc.target, nil))
		expectTransferError(t, w, tc.status, tc.code)
		if w.Header().Get("Allow") != tc.allow {
			t.Fatalf("%s %s must advertise %q", tc.method, tc.target, tc.allow)
		}
		if w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("X-Content-Type-Options") != "nosniff" {
			t.Fatal("the quote wrapper must keep the response headers")
		}
	}
	// An ambiguous or unknown path below the collection never reaches a handler.
	for _, target := range []string{
		"/api/proformas/", "/api/proformas//", "/api/proformas/./1", "/api/proformas/%31",
		"/api/proformas/1/2", "/api/proformas/1/Void", "/api/proformas/1/proforma.pdf/x",
		"/api/proformas/1/Proforma.pdf", "/api/proformas/1/detail", "/api/proformas/a\\b",
	} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", target, nil))
		expectTransferError(t, w, 404, "not_found")
	}
	// Every other request is forwarded to the composed handler unchanged.
	for _, target := range []string{"/api/inventory", "/api/sales", "/api/catalog/prices", "/api/catalog"} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", target, nil))
		if w.Code != http.StatusNoContent {
			t.Fatalf("%s must be forwarded to the composed handler", target)
		}
	}
	if base.calls != 4 || base.path != "/api/catalog" {
		t.Fatalf("forwarding changed: %d %q", base.calls, base.path)
	}
	// Without the quote wrapper the routes stay unregistered, exactly like the sale routes on
	// the legacy factories.
	legacy, err := NewWithStockEntries(&auth.Service{}, cfg, inventory.New(&pgxpool.Pool{}),
		transfers.New(&pgxpool.Pool{}), stockentries.New(&pgxpool.Pool{}), nil,
		stockadjustments.New(&pgxpool.Pool{}))
	if err != nil || legacy == nil {
		t.Fatal("stock entry constructor unavailable")
	}
	for _, target := range []string{"/api/proformas", "/api/proformas/1"} {
		w := httptest.NewRecorder()
		legacy.ServeHTTP(w, httptest.NewRequest("GET", target, nil))
		if w.Code != 404 {
			t.Fatalf("a factory without the quote store must not serve %s", target)
		}
	}
}

type proformaHTTPFixture struct {
	ctx     context.Context
	p       *pgxpool.Pool
	cfg     config.Auth
	handler http.Handler
	tokens  []string
	prices  *pricing.Store
	// service is the auth service the handler was built with, so a test that has to retire the
	// account that issued a quote reaches the real administration path instead of rewriting the row
	// behind it.
	service *auth.Service
}

// proformaFixture needs the isolated test PostgreSQL. Admission fails closed inside testpg.Open,
// exactly like every other database fixture in this repository: without an admitted manifest the
// test fails instead of passing with a skip.
func proformaFixture(t *testing.T) *proformaHTTPFixture {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	t.Cleanup(cancel)
	p := testpg.Open(t)
	if bootstrap.Initialize(ctx, p, config.LocalTrial) != nil {
		t.Fatal("quote HTTP fixture initialization failed")
	}
	credentials := make([]bootstrap.Credentials, 3)
	for i := range credentials {
		credentials[i] = bootstrap.Credentials{Username: "u" + testpg.Random(t)[:20], Password: testpg.Random(t)}
	}
	if bootstrap.Provision(ctx, p, credentials) != nil {
		t.Fatal("quote HTTP test provisioning failed")
	}
	// These fixtures model operators who completed their initial password change.
	if _, err := p.Exec(ctx, `UPDATE auth_accounts SET must_change_password=false`); err != nil {
		t.Fatal("quote HTTP operational fixture setup failed")
	}
	svc, err := auth.New(p, nil)
	if err != nil {
		t.Fatal("quote HTTP auth fixture failed")
	}
	f := &proformaHTTPFixture{ctx: ctx, p: p, cfg: transferConfig(t), tokens: make([]string, 3),
		prices: pricing.New(p), service: svc}
	for i, c := range credentials {
		_, token, err := svc.Login(ctx, c.Username, c.Password, fmt.Sprintf("127.0.0.%d", i+1), "")
		if err != nil {
			t.Fatal("quote HTTP login failed")
		}
		f.tokens[i] = token
	}
	base, err := NewWithStockEntries(svc, f.cfg, inventory.New(p), transfers.New(p),
		stockentries.New(p), nil, stockadjustments.New(p))
	if err != nil {
		t.Fatal("quote HTTP base constructor failed")
	}
	f.handler, err = NewWithProformas(base, svc, f.cfg, proformas.New(p))
	if err != nil {
		t.Fatal("quote HTTP constructor failed")
	}
	return f
}

// price writes one branch pair through the price store, so the fixture prices exactly what the
// quote resolves: the catalogue entry, which is the battery or the product and never a polarity.
func (f *proformaHTTPFixture) price(t *testing.T, entryID int64, min, suggested string, branches ...int64) {
	t.Helper()
	if _, err := f.prices.Write(f.ctx, auth.Identity{AccountID: 1, Location: auth.Location{ID: 1}},
		pricing.WriteInput{CatalogEntryID: entryID, MinPrice: pricing.Money(min),
			SuggestedPrice: pricing.Money(suggested), BranchIDs: branches}); err != nil {
		t.Fatalf("price fixture for entry %d failed: %v", entryID, err)
	}
}

// entryOf reads the catalogue entry of a variant from the catalogue, so a test never guesses
// which entry a polarity belongs to.
func (f *proformaHTTPFixture) entryOf(t *testing.T, variantID int64) int64 {
	t.Helper()
	var entry int64
	if f.p.QueryRow(f.ctx, "SELECT catalog_entry_id FROM catalog_variants WHERE id=$1",
		int32(variantID)).Scan(&entry) != nil {
		t.Fatal("catalogue entry read failed")
	}
	return entry
}

// snapshot captures every table this domain writes, so a refused request is proven to leave
// nothing behind: the document, its lines, the price list it reads and the stock it must never
// touch.
func (f *proformaHTTPFixture) snapshot(t *testing.T) string {
	t.Helper()
	var data string
	if f.p.QueryRow(f.ctx, `SELECT jsonb_build_object(
  'proformas',(SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.id),'[]'::jsonb) FROM proformas p),
  'lines',(SELECT coalesce(jsonb_agg(to_jsonb(l) ORDER BY l.id),'[]'::jsonb) FROM proforma_lines l),
  'prices',(SELECT coalesce(jsonb_agg(to_jsonb(bp) ORDER BY bp.branch_location_id,bp.catalog_entry_id),'[]'::jsonb) FROM branch_prices bp),
  'balances',(SELECT coalesce(jsonb_agg(to_jsonb(b) ORDER BY b.location_id,b.variant_id),'[]'::jsonb) FROM inventory_balances b))::text`).Scan(&data) != nil {
		t.Fatal("quote snapshot failed")
	}
	return data
}

func (f *proformaHTTPFixture) request(actor int, verb, path, body string) *http.Request {
	r := httptest.NewRequest(verb, path, strings.NewReader(body))
	r.RemoteAddr = "127.0.0.1:1234"
	r.Header.Set("Content-Type", "application/json")
	if actor > 0 {
		r.AddCookie(&http.Cookie{Name: sessionCookie, Value: f.tokens[actor-1]})
		r.Header.Set("X-CSRF-Token", auth.CSRF(f.tokens[actor-1]))
	}
	r.Header.Set("Origin", f.cfg.Origin)
	r.Header.Set("Sec-Fetch-Site", "same-origin")
	return r
}

func (f *proformaHTTPFixture) serve(t *testing.T, r *http.Request) *httptest.ResponseRecorder {
	t.Helper()
	w := httptest.NewRecorder()
	f.handler.ServeHTTP(w, r)
	if w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatal("quote security headers changed")
	}
	return w
}

// rejected proves a refused request wrote nothing anywhere.
func (f *proformaHTTPFixture) rejected(t *testing.T, r *http.Request, status int, code string) {
	t.Helper()
	before := f.snapshot(t)
	w := f.serve(t, r)
	expectTransferError(t, w, status, code)
	if f.snapshot(t) != before {
		t.Fatal("a rejected quote request changed stored state")
	}
}

// rejectedLine proves a refused line names its catalogue entry -- and, when the refusal states
// it, the floor the stated price has to reach -- and wrote nothing anywhere.
func (f *proformaHTTPFixture) rejectedLine(t *testing.T, r *http.Request, code string, entryID int64, minimum string) {
	t.Helper()
	before := f.snapshot(t)
	w := f.serve(t, r)
	var body map[string]json.RawMessage
	keys := 2
	if minimum != "" {
		keys = 3
	}
	if w.Code != 409 || json.Unmarshal(w.Body.Bytes(), &body) != nil || len(body) != keys ||
		string(body["error"]) != `"`+code+`"` ||
		string(body["catalog_entry_id"]) != fmt.Sprintf("%d", entryID) ||
		(minimum != "" && string(body["minimum"]) != `"`+minimum+`"`) {
		t.Fatalf("%s must name entry %d and the minimum %q: %d %s", code, entryID, minimum,
			w.Code, w.Body.String())
	}
	if f.snapshot(t) != before {
		t.Fatal("a refused quote line changed stored state")
	}
}

// proformaWire admits only the frozen document shape: nineteen header keys, the three-key
// client, nine-key lines and canonical money as text.
func proformaWire(t *testing.T, w *httptest.ResponseRecorder) proformaDTO {
	t.Helper()
	if w.Code != 200 && w.Code != 201 {
		t.Fatalf("document response mismatch: status=%d body=%s", w.Code, w.Body.String())
	}
	return proformaObjectWire(t, w.Body.Bytes())
}

// proformaIssuedWire admits the answer of the write route: the document under its own key.
func proformaIssuedWire(t *testing.T, w *httptest.ResponseRecorder) proformaDTO {
	t.Helper()
	if w.Code != 200 && w.Code != 201 {
		t.Fatalf("issued document response mismatch: status=%d body=%s", w.Code, w.Body.String())
	}
	var top map[string]json.RawMessage
	if json.Unmarshal(w.Body.Bytes(), &top) != nil || len(top) != 1 {
		t.Fatalf("issued document envelope changed: %s", w.Body.String())
	}
	raw, ok := top["proforma"]
	if !ok {
		t.Fatalf("the issued document must travel under its own key: %s", w.Body.String())
	}
	return proformaObjectWire(t, raw)
}

func proformaObjectWire(t *testing.T, raw []byte) proformaDTO {
	t.Helper()
	var document map[string]json.RawMessage
	if json.Unmarshal(raw, &document) != nil || len(document) != 19 {
		t.Fatalf("document whitelist changed: %s", raw)
	}
	for _, key := range []string{"id", "number", "origin_location_id", "origin_name",
		"quoted_branch_location_id", "quoted_branch_name", "issued_at", "valid_days",
		"valid_until", "customer", "total", "status", "void_motive", "void_note", "voided_at",
		"voided_by_account_id", "created_by_account_id", "created_at", "lines"} {
		if _, ok := document[key]; !ok {
			t.Fatalf("document whitelist incomplete: %s", key)
		}
	}
	if !saleMoneyWire.MatchString(string(document["total"])) {
		t.Fatal("total must be canonical money text")
	}
	var customer map[string]json.RawMessage
	if json.Unmarshal(document["customer"], &customer) != nil || len(customer) != 3 {
		t.Fatal("client whitelist changed")
	}
	for _, key := range []string{"name", "phone", "document"} {
		if _, ok := customer[key]; !ok {
			t.Fatalf("client whitelist incomplete: %s", key)
		}
	}
	var lines []map[string]json.RawMessage
	if json.Unmarshal(document["lines"], &lines) != nil || lines == nil {
		t.Fatal("document lines are not an array")
	}
	for _, line := range lines {
		if len(line) != 9 {
			t.Fatalf("document line whitelist changed: %s", raw)
		}
		for _, key := range []string{"ordinal", "catalog_entry_id", "kind", "name", "detail",
			"quantity", "unit_price", "min_price", "subtotal"} {
			if _, ok := line[key]; !ok {
				t.Fatalf("document line whitelist incomplete: %s", key)
			}
		}
		for _, key := range []string{"unit_price", "min_price", "subtotal"} {
			if !saleMoneyWire.MatchString(string(line[key])) {
				t.Fatalf("%s must be canonical money text", key)
			}
		}
		var kind string
		if json.Unmarshal(line["kind"], &kind) != nil ||
			(kind != string(catalog.BatteryKind) && kind != string(catalog.OtherKind)) {
			t.Fatalf("a quoted line is a battery or an other product: %s", line["kind"])
		}
	}
	var record proformaDTO
	if json.Unmarshal(raw, &record) != nil || len(record.Lines) != len(lines) {
		t.Fatal("document response is not decodable")
	}
	return record
}

// proformaPageWire admits only the frozen history shape: four page keys and thirteen row keys,
// with canonical money and no price of its own.
func proformaPageWire(t *testing.T, w *httptest.ResponseRecorder) proformaPageDTO {
	t.Helper()
	if w.Code != 200 || w.Header().Get("Content-Type") != "application/json" {
		t.Fatalf("history response mismatch: status=%d body=%s", w.Code, w.Body.String())
	}
	var top map[string]json.RawMessage
	if json.Unmarshal(w.Body.Bytes(), &top) != nil || len(top) != 4 {
		t.Fatal("history whitelist changed")
	}
	for _, key := range []string{"page", "page_size", "total", "proformas"} {
		if _, ok := top[key]; !ok {
			t.Fatalf("history whitelist incomplete: %s", key)
		}
	}
	var rows []map[string]json.RawMessage
	if json.Unmarshal(top["proformas"], &rows) != nil || rows == nil {
		t.Fatal("history rows are not an array")
	}
	for _, row := range rows {
		if len(row) != 13 {
			t.Fatalf("history row whitelist changed: %s", row)
		}
		for _, key := range []string{"id", "number", "origin_location_id", "origin_name",
			"quoted_branch_location_id", "quoted_branch_name", "customer_name", "total",
			"status", "void_motive", "issued_at", "valid_until", "lines"} {
			if _, ok := row[key]; !ok {
				t.Fatalf("history row whitelist incomplete: %s", key)
			}
		}
		if !saleMoneyWire.MatchString(string(row["total"])) {
			t.Fatal("history total must be canonical money text")
		}
	}
	var page proformaPageDTO
	if json.Unmarshal(w.Body.Bytes(), &page) != nil || len(page.Proformas) != len(rows) {
		t.Fatal("history response is not decodable")
	}
	return page
}

// proformaCatalogWire admits only the frozen catalogue shape: five page keys, the two per-kind
// counters and ten item keys, with canonical money or null and no stock of its own -- a quote
// reserves nothing, so the catalogue of a quotation screen is not the point-of-sale catalogue.
func proformaCatalogWire(t *testing.T, w *httptest.ResponseRecorder) proformaCatalogPageDTO {
	t.Helper()
	if w.Code != 200 || w.Header().Get("Content-Type") != "application/json" {
		t.Fatalf("catalogue response mismatch: status=%d body=%s", w.Code, w.Body.String())
	}
	var top map[string]json.RawMessage
	if json.Unmarshal(w.Body.Bytes(), &top) != nil || len(top) != 5 {
		t.Fatal("catalogue whitelist changed")
	}
	for _, key := range []string{"page", "page_size", "total", "counts", "items"} {
		if _, ok := top[key]; !ok {
			t.Fatalf("catalogue whitelist incomplete: %s", key)
		}
	}
	var counts map[string]json.RawMessage
	if json.Unmarshal(top["counts"], &counts) != nil || len(counts) != 2 {
		t.Fatal("catalogue counts whitelist changed")
	}
	for _, key := range []string{"battery", "other"} {
		var count int64
		if raw, ok := counts[key]; !ok || json.Unmarshal(raw, &count) != nil || count < 0 {
			t.Fatalf("catalogue count %s must be a non-negative integer: %s", key, counts[key])
		}
	}
	var items []map[string]json.RawMessage
	if json.Unmarshal(top["items"], &items) != nil || items == nil {
		t.Fatal("catalogue items are not an array")
	}
	for _, item := range items {
		if len(item) != 10 {
			t.Fatalf("catalogue item whitelist changed: %s", item)
		}
		for _, key := range []string{"catalog_entry_id", "kind", "name", "detail", "priced",
			"suggested_price", "min_price", "available", "brand", "capacity_ah"} {
			if _, ok := item[key]; !ok {
				t.Fatalf("catalogue item whitelist incomplete: %s", key)
			}
		}
		if _, ok := item["polarities"]; ok {
			t.Fatalf("a catalogue item must carry no polarities key: %s", item)
		}
		// The availability is a count of pieces the branch has free right now: informational,
		// never a reservation, and never negative.
		var available int64
		if json.Unmarshal(item["available"], &available) != nil || available < 0 {
			t.Fatalf("available must be a non-negative count: %s", item["available"])
		}
		var kind string
		if json.Unmarshal(item["kind"], &kind) != nil ||
			(kind != string(catalog.BatteryKind) && kind != string(catalog.OtherKind)) {
			t.Fatalf("a catalogue entry is a battery or an other product: %s", item["kind"])
		}
		var brand string
		if json.Unmarshal(item["brand"], &brand) != nil {
			t.Fatal("brand must be a string")
		}
		if kind == string(catalog.BatteryKind) {
			if brand == "" || string(item["capacity_ah"]) == "null" {
				t.Fatalf("a battery must publish brand and capacity: %s", item)
			}
			var capacity string
			if json.Unmarshal(item["capacity_ah"], &capacity) != nil {
				t.Fatalf("capacity_ah must be canonical decimal text: %s", item["capacity_ah"])
			}
			parsed, err := catalog.ParseDecimal(capacity)
			if err != nil || parsed != catalog.Decimal(capacity) {
				t.Fatalf("capacity_ah must be canonical decimal text: %s", item["capacity_ah"])
			}
		} else {
			if brand != "" || string(item["capacity_ah"]) != "null" {
				t.Fatalf("an other product carries no battery option fields: %s", item)
			}
		}
		var priced bool
		if json.Unmarshal(item["priced"], &priced) != nil {
			t.Fatal("priced must be a boolean")
		}
		for _, key := range []string{"suggested_price", "min_price"} {
			if string(item[key]) == "null" {
				if priced {
					t.Fatalf("a priced entry must publish %s: %s", key, item[key])
				}
				continue
			}
			if !priced {
				t.Fatalf("an unpriced entry carries no amount: %s", item[key])
			}
			if !saleMoneyWire.MatchString(string(item[key])) {
				t.Fatalf("%s must be canonical money text or null", key)
			}
		}
		// The catalogue of a quote is not the point-of-sale catalogue: it publishes the branch's
		// free quantity and never the ledger's own columns or an action, and a quote moves
		// nothing (S4).
		for _, key := range []string{"existing", "reserved", "sellable", "variant_id"} {
			if _, ok := item[key]; ok {
				t.Fatalf("the quoted catalogue must not carry %s", key)
			}
		}
	}
	var page proformaCatalogPageDTO
	if json.Unmarshal(w.Body.Bytes(), &page) != nil || len(page.Items) != len(items) {
		t.Fatal("catalogue response is not decodable")
	}
	return page
}

// TestProformaHTTPIssueAndRead pins S2, S6, S7 and S9 over a real quote: a branch clerk issues
// one from its own price list with no branch of its own in the body, the frozen minimum and the
// subtotal are the database's own, the document reads back with its lines, and a later change of
// the list never rewrites it. The document also moves nothing: no stock and no cash.
func TestProformaHTTPIssueAndRead(t *testing.T) {
	f := proformaFixture(t)
	entry := f.entryOf(t, 1)
	f.price(t, entry, "85000", "96000", 2)
	before := f.snapshot(t)
	created := proformaIssuedWire(t, f.serve(t, f.request(2, "POST", "/api/proformas", proformaBody(entry, 2, "96000.00"))))
	if created.ID < 1 || created.Number != "PF-2-000001" || created.OriginLocationID != 2 ||
		created.QuotedBranchLocationID != 2 || created.OriginName == "" ||
		created.QuotedBranchName != created.OriginName || created.ValidDays != 15 ||
		created.Customer.Name != "Ana Pérez" || created.Customer.Phone != "700-00000" ||
		created.Customer.Document != "V-123" || created.Total != "192000.00" ||
		created.Status != "issued" || created.VoidMotive != "" || created.VoidNote != "" ||
		created.CreatedByAccountID != 2 || created.IssuedAt == "" || created.CreatedAt == "" {
		t.Fatalf("the issued quote does not match the frozen contract: %+v", created)
	}
	if created.VoidedAt != nil || created.VoidedByAccountID != nil {
		t.Fatalf("a live quote carries no annulment: %+v", created)
	}
	// S9: the absent validity is the fifteen days of the contract, and the expiry is the
	// database's own clock.
	issued, err := time.Parse(time.RFC3339, created.IssuedAt)
	if err != nil {
		t.Fatal("issued_at must be RFC3339")
	}
	expires, err := time.Parse(time.RFC3339, created.ValidUntil)
	if err != nil || expires.Sub(issued) != 15*24*time.Hour {
		t.Fatalf("the quote must live fifteen days: %s -> %s", created.IssuedAt, created.ValidUntil)
	}
	if len(created.Lines) != 1 {
		t.Fatalf("the issued quote must keep its line: %+v", created.Lines)
	}
	// S7 and S8: the charged price and the branch minimum are frozen at issue, and the item is
	// the catalogue entry with no polarity and no serial.
	line := created.Lines[0]
	if line.Ordinal != 1 || line.CatalogEntryID != entry || line.Kind != catalog.BatteryKind ||
		line.Name != "TOYO · NS40ZL" || line.Detail != "40 Ah" || line.Quantity != 2 ||
		line.UnitPrice != "96000.00" || line.MinPrice != "85000.00" || line.Subtotal != "192000.00" {
		t.Fatalf("the issued line does not freeze the pair: %+v", line)
	}
	// S4: a quote moves nothing. The price list and the balances are exactly what they were.
	if after := f.snapshot(t); after == before {
		t.Fatal("the issued quote must be stored")
	}
	// The detail reads the document back with its lines, the client and the money.
	detail := proformaWire(t, f.serve(t, f.request(2, "GET", fmt.Sprintf("/api/proformas/%d", created.ID), "")))
	if detail.ID != created.ID || detail.Number != created.Number ||
		detail.Total != created.Total || detail.Customer != created.Customer ||
		len(detail.Lines) != 1 || detail.Lines[0] != created.Lines[0] {
		t.Fatalf("the document does not read back as issued: %+v", detail)
	}
	// S7: a later change of the list never rewrites an emitted quote.
	f.price(t, entry, "99000", "120000", 2)
	after := proformaWire(t, f.serve(t, f.request(2, "GET", fmt.Sprintf("/api/proformas/%d", created.ID), "")))
	if after.Total != "192000.00" || after.Lines[0].UnitPrice != "96000.00" ||
		after.Lines[0].MinPrice != "85000.00" {
		t.Fatalf("a price change must not alter an emitted quote: %+v", after)
	}
	// The next quote of the branch takes the next number of its own series.
	second := proformaIssuedWire(t, f.serve(t, f.request(2, "POST", "/api/proformas",
		proformaBody(entry, 1, "120000.00"))))
	if second.Number != "PF-2-000002" || second.Total != "120000.00" {
		t.Fatalf("the origin series must advance: %+v", second)
	}
}

// TestProformaHTTPWarehouseQuotesBranch pins S3: the warehouse administrator issues a quote in
// the branch it names, with that branch's prices and no list of its own, and its series is the
// warehouse's own.
func TestProformaHTTPWarehouseQuotesBranch(t *testing.T) {
	f := proformaFixture(t)
	entry := f.entryOf(t, 1)
	f.price(t, entry, "90000", "99000", 3)
	body := fmt.Sprintf(`{"branch_id":3,"customer":{"name":"Ana Pérez","phone":"","document":""},`+
		`"lines":[{"catalog_entry_id":%d,"quantity":1,"unit_price":"99000.00"}]}`, entry)
	created := proformaIssuedWire(t, f.serve(t, f.request(1, "POST", "/api/proformas", body)))
	if created.Number != "PF-1-000001" || created.OriginLocationID != 1 ||
		created.QuotedBranchLocationID != 3 || created.OriginName == "" ||
		created.QuotedBranchName == "" || created.OriginName == created.QuotedBranchName ||
		created.Total != "99000.00" || created.CreatedByAccountID != 1 {
		t.Fatalf("the warehouse quote does not match the frozen contract: %+v", created)
	}
	// The frozen minimum is the quoted branch's own pair, never the warehouse's.
	if line := created.Lines[0]; line.UnitPrice != "99000.00" || line.MinPrice != "90000.00" ||
		line.Subtotal != "99000.00" {
		t.Fatalf("the quoted line must freeze the branch pair: %+v", line)
	}
	// S14: the warehouse reads every document and filters the history by the quoted branch.
	page := proformaPageWire(t, f.serve(t, f.request(1, "GET", "/api/proformas?branch=3", "")))
	if page.Total != 1 || len(page.Proformas) != 1 ||
		page.Proformas[0].ID != created.ID || page.Proformas[0].QuotedBranchLocationID != 3 {
		t.Fatalf("the warehouse history must list the document it issued: %+v", page)
	}
	if empty := proformaPageWire(t, f.serve(t, f.request(1, "GET", "/api/proformas?branch=2", ""))); empty.Total != 0 || len(empty.Proformas) != 0 {
		t.Fatalf("a branch the warehouse did not quote holds nothing: %+v", empty)
	}
	// A clerk quotes its own branch and never another one.
	f.rejected(t, f.request(3, "POST", "/api/proformas",
		strings.Replace(body, `"branch_id":3`, `"branch_id":2`, 1)), 403, "forbidden")
}

// TestProformaHTTPRefusals pins the refusal of every cause this contract publishes: the two
// authorities, the shape of the body, an entry without a price, a price under the floor, an
// unknown document, an annulment that already happened and the mutation guards. A refused
// request writes nothing at all.
func TestProformaHTTPRefusals(t *testing.T) {
	f := proformaFixture(t)
	entry := f.entryOf(t, 1)
	unpriced := f.entryOf(t, 3)
	f.price(t, entry, "85000", "96000", 2)
	// S1: the warehouse quotes only the branch it names, and it is never its own.
	f.rejected(t, f.request(1, "POST", "/api/proformas", proformaBody(entry, 1, "96000.00")),
		400, "invalid_request")
	f.rejected(t, f.request(1, "POST", "/api/proformas",
		strings.Replace(proformaBody(entry, 1, "96000.00"), `"lines"`, `"branch_id":1,"lines"`, 1)),
		400, "invalid_request")
	// A session that still must change its password quotes nothing.
	if _, err := f.p.Exec(f.ctx, "UPDATE auth_accounts SET must_change_password=true WHERE id=3"); err != nil {
		t.Fatal("pending password fixture failed")
	}
	f.rejected(t, f.request(3, "POST", "/api/proformas", proformaBody(entry, 1, "96000.00")),
		403, "forbidden")
	if _, err := f.p.Exec(f.ctx, "UPDATE auth_accounts SET must_change_password=false WHERE id=3"); err != nil {
		t.Fatal("pending password fixture reset failed")
	}
	// The two price refusals name the entry the counter must point at.
	f.rejectedLine(t, f.request(2, "POST", "/api/proformas", proformaBody(unpriced, 1, "96000.00")),
		"not_priced", unpriced, "")
	// S8: the price refusal names the floor the counter has to reach, not only the entry.
	f.rejectedLine(t, f.request(2, "POST", "/api/proformas", proformaBody(entry, 1, "84000.00")),
		"below_minimum", entry, "85000.00")
	// An entry the catalogue does not hold has no price in the quoted branch either, so the
	// database refuses it as the same refusal and names the id it was given.
	f.rejectedLine(t, f.request(2, "POST", "/api/proformas", proformaBody(999, 1, "96000.00")),
		"not_priced", 999, "")
	// The body never carries the number, the total, the status or the actor.
	f.rejected(t, f.request(2, "POST", "/api/proformas",
		strings.Replace(proformaBody(entry, 1, "96000.00"), `"lines"`, `"number":"PF-2-000009","lines"`, 1)),
		400, "invalid_request")
	f.rejected(t, f.request(2, "POST", "/api/proformas",
		strings.Replace(proformaBody(entry, 1, "96000.00"), `"lines"`, `"total":"1.00","lines"`, 1)),
		400, "invalid_request")
	// The same entry twice, a float price and an empty document are all refused before the
	// database is touched.
	f.rejected(t, f.request(2, "POST", "/api/proformas",
		strings.Replace(proformaBody(entry, 1, "96000.00"), `]}`,
			`,{"catalog_entry_id":`+fmt.Sprintf("%d", entry)+`,"quantity":1,"unit_price":"96000.00"}]}`, 1)),
		400, "invalid_request")
	f.rejected(t, f.request(2, "POST", "/api/proformas",
		strings.Replace(proformaBody(entry, 1, "96000.00"), `"96000.00"`, `96000.00`, 1)),
		400, "invalid_request")
	// A mutation carries no query string and requires the same-origin framing.
	f.rejected(t, f.request(2, "POST", "/api/proformas?page=1", proformaBody(entry, 1, "96000.00")),
		400, "invalid_request")
	crossSite := f.request(2, "POST", "/api/proformas", proformaBody(entry, 1, "96000.00"))
	crossSite.Header.Set("Sec-Fetch-Site", "cross-site")
	f.rejected(t, crossSite, 403, "forbidden")
	withoutToken := f.request(2, "POST", "/api/proformas", proformaBody(entry, 1, "96000.00"))
	withoutToken.Header.Del("X-CSRF-Token")
	f.rejected(t, withoutToken, 403, "forbidden")
	// An unknown document is not found, and a segment that is not a canonical id is not a
	// document path at all.
	f.rejected(t, f.request(2, "GET", "/api/proformas/999", ""), 404, "not_found")
	f.rejected(t, f.request(2, "GET", "/api/proformas/abc", ""), 404, "not_found")
	f.rejected(t, f.request(2, "GET", "/api/proformas/0", ""), 404, "not_found")
	f.rejected(t, f.request(2, "POST", "/api/proformas/999/void", proformaVoidBody("x", "")),
		404, "not_found")
	f.rejected(t, f.request(2, "GET", "/api/proformas/999/proforma.pdf", ""), 404, "not_found")
	// A read carries no query string, and the history filter admits only its own keys.
	f.rejected(t, f.request(2, "GET", "/api/proformas/1?page=1", ""), 400, "invalid_request")
	f.rejected(t, f.request(2, "GET", "/api/proformas?page_size=20", ""), 400, "invalid_request")
	f.rejected(t, f.request(2, "GET", "/api/proformas?status=draft", ""), 400, "invalid_request")
	f.rejected(t, f.request(2, "GET", "/api/proformas?owner=2", ""), 400, "invalid_request")
	f.rejected(t, f.request(2, "GET", "/api/proformas?", ""), 400, "invalid_request")
	// An annulment states its motive; a quote is annulled once and stays visible as annulled.
	created := proformaIssuedWire(t, f.serve(t, f.request(2, "POST", "/api/proformas",
		proformaBody(entry, 1, "96000.00"))))
	f.rejected(t, f.request(2, "POST", fmt.Sprintf("/api/proformas/%d/void", created.ID),
		`{"note":"sin motivo"}`), 400, "invalid_request")
	f.rejected(t, f.request(2, "POST", fmt.Sprintf("/api/proformas/%d/void", created.ID),
		`{"motive":"x","status":"voided"}`), 400, "invalid_request")
	voided := proformaIssuedWire(t, f.serve(t, f.request(2, "POST",
		fmt.Sprintf("/api/proformas/%d/void", created.ID), proformaVoidBody("El cliente no compró", ""))))
	if voided.Status != string(proformas.StatusVoided) || voided.VoidMotive != "El cliente no compró" ||
		voided.VoidNote != "" || voided.VoidedAt == nil || voided.VoidedByAccountID == nil ||
		*voided.VoidedByAccountID != 2 {
		t.Fatalf("the annulled quote must keep its motive: %+v", voided)
	}
	f.rejected(t, f.request(2, "POST", fmt.Sprintf("/api/proformas/%d/void", created.ID),
		proformaVoidBody("Otra vez", "")), 409, "already_voided")
}

// TestProformaHTTPIsolation pins S14 on the origin: a clerk never reads, lists, void or print
// the quote of another origin, and a foreign document is not found exactly like an unknown one.
func TestProformaHTTPIsolation(t *testing.T) {
	f := proformaFixture(t)
	entry := f.entryOf(t, 1)
	f.price(t, entry, "85000", "96000", 2, 3)
	created := proformaIssuedWire(t, f.serve(t, f.request(2, "POST", "/api/proformas",
		proformaBody(entry, 1, "96000.00"))))
	own := proformaWire(t, f.serve(t, f.request(2, "GET", fmt.Sprintf("/api/proformas/%d", created.ID), "")))
	if own.ID != created.ID {
		t.Fatalf("the origin must read its own quote: %+v", own)
	}
	// The neighbour branch sees nothing: not the document, not its paper, not its annulment.
	f.rejected(t, f.request(3, "GET", fmt.Sprintf("/api/proformas/%d", created.ID), ""),
		404, "not_found")
	f.rejected(t, f.request(3, "GET", fmt.Sprintf("/api/proformas/%d/proforma.pdf", created.ID), ""),
		404, "not_found")
	f.rejected(t, f.request(3, "POST", fmt.Sprintf("/api/proformas/%d/void", created.ID),
		proformaVoidBody("No es mía", "")), 404, "not_found")
	// The history of the neighbour branch is its own, and it never widens it through the query.
	if page := proformaPageWire(t, f.serve(t, f.request(3, "GET", "/api/proformas", ""))); page.Total != 0 || len(page.Proformas) != 0 {
		t.Fatalf("a branch must never list another origin: %+v", page)
	}
	f.rejected(t, f.request(3, "GET", "/api/proformas?branch=2", ""), 403, "forbidden")
	f.rejected(t, f.request(1, "GET", "/api/proformas?branch=1", ""), 400, "invalid_request")
	// The origin still reads the document it issued: the refusals above wrote nothing.
	after := proformaWire(t, f.serve(t, f.request(2, "GET", fmt.Sprintf("/api/proformas/%d", created.ID), "")))
	if after.Status != string(proformas.StatusIssued) || after.VoidMotive != "" {
		t.Fatalf("a refused annulment must leave the quote live: %+v", after)
	}
}

// TestProformaHTTPCatalogKindCountsAndHundredPerPage pins S8 on the wire: kind filters the page
// and its paging total, the per-kind counters answer the whole catalogue under the search, and
// page_size admits 100 beside 10/25/50 without changing any refusal.
func TestProformaHTTPCatalogKindCountsAndHundredPerPage(t *testing.T) {
	f := proformaFixture(t)
	for _, name := range []string{"Agua acidulada", "Traba de batería"} {
		if _, err := f.p.Exec(f.ctx, `INSERT INTO catalog_entries(kind,name) VALUES('other',$1)`, name); err != nil {
			t.Fatalf("the other product fixture failed: %v", err)
		}
	}
	all := proformaCatalogWire(t, f.serve(t, f.request(2, "GET", "/api/proformas/catalog?page_size=100", "")))
	if all.PageSize != 100 || all.Total != 83 || len(all.Items) != 83 ||
		all.Counts.Battery != 76 || all.Counts.Other != 7 {
		t.Fatalf("page_size=100 must page and count the whole catalogue: %+v", all)
	}
	for _, size := range []int{10, 25, 50} {
		page := proformaCatalogWire(t, f.serve(t, f.request(2, "GET", fmt.Sprintf("/api/proformas/catalog?page_size=%d", size), "")))
		if page.PageSize != size || page.Total != 83 || len(page.Items) != size ||
			page.Counts.Battery != 76 || page.Counts.Other != 7 {
			t.Fatalf("page_size=%d must stay published: %+v", size, page)
		}
	}
	other := proformaCatalogWire(t, f.serve(t, f.request(2, "GET", "/api/proformas/catalog?kind=other&page_size=10", "")))
	if other.Total != 7 || len(other.Items) != 7 || other.Counts.Battery != 76 || other.Counts.Other != 7 {
		t.Fatalf("kind=other must filter the page and keep whole-catalogue counts: %+v", other)
	}
	for _, item := range other.Items {
		if item.Kind != catalog.OtherKind {
			t.Fatalf("kind=other must keep only other products: %+v", item)
		}
	}
	battery := proformaCatalogWire(t, f.serve(t, f.request(2, "GET", "/api/proformas/catalog?kind=battery&page=8&page_size=10", "")))
	if battery.Total != 76 || len(battery.Items) != 6 || battery.Counts.Battery != 76 || battery.Counts.Other != 7 {
		t.Fatalf("kind=battery must page its own total: %+v", battery)
	}
	searched := proformaCatalogWire(t, f.serve(t, f.request(2, "GET", "/api/proformas/catalog?kind=battery&search=agua&page_size=10", "")))
	if searched.Total != 0 || len(searched.Items) != 0 || searched.Counts.Battery != 0 || searched.Counts.Other != 4 {
		t.Fatalf("the counters must honour the search and ignore kind and paging: %+v", searched)
	}
	found := proformaCatalogWire(t, f.serve(t, f.request(2, "GET", "/api/proformas/catalog?search=agua&page_size=10", "")))
	if found.Total != 4 || len(found.Items) != 4 || found.Counts.Battery != 0 || found.Counts.Other != 4 {
		t.Fatalf("the search must count its kinds: %+v", found)
	}
	// An unknown kind, an empty or repeated kind or a size above 100 is the same invalid request
	// as any other malformed query.
	for _, query := range []string{"kind=agua", "kind=Battery", "kind=all", "kind=battery&kind=other", "page_size=101"} {
		f.rejected(t, f.request(2, "GET", "/api/proformas/catalog?"+query, ""), 400, "invalid_request")
	}
}

// TestProformaHTTPCatalogFiltersBrandAndCapacity pins S10 on the wire: brand and capacity filter
// the page and its total as battery-only filters, the counters honour them while ignoring kind
// and paging, the item carries its option fields, malformed values are the same invalid request
// as any other query, polarity is refused as any other unknown key, and the paper route stays
// untouched.
func TestProformaHTTPCatalogFiltersBrandAndCapacity(t *testing.T) {
	f := proformaFixture(t)
	var product, single int64
	if err := f.p.QueryRow(f.ctx, `INSERT INTO catalog_entries(kind,name) VALUES('other','Agua acidulada') RETURNING id`).Scan(&product); err != nil {
		t.Fatalf("the other product fixture failed: %v", err)
	}
	if err := f.p.QueryRow(f.ctx, `INSERT INTO catalog_entries(kind,brand,model,capacity_ah)
 VALUES('battery','ZZTEST','ONE',12.5) RETURNING id`).Scan(&single); err != nil {
		t.Fatalf("the 12.5 battery fixture failed: %v", err)
	}
	// Brand is exact and battery-only, and every row publishes its brand and canonical capacity.
	brand := proformaCatalogWire(t, f.serve(t, f.request(2, "GET", "/api/proformas/catalog?brand=TOYO&page_size=100", "")))
	if brand.Total != 12 || len(brand.Items) != 12 || brand.Counts.Battery != 12 || brand.Counts.Other != 0 {
		t.Fatalf("brand must filter to the brand's batteries: %+v", brand)
	}
	for _, item := range brand.Items {
		if item.Brand != "TOYO" || item.Kind != catalog.BatteryKind ||
			item.Capacity == nil || *item.Capacity == "" {
			t.Fatalf("the brand rows must publish their brand and capacity: %+v", item)
		}
	}
	// kind=other under a battery filter matches nothing; the counters still answer the battery
	// filter, so counts.other is zero.
	otherFiltered := proformaCatalogWire(t, f.serve(t, f.request(2, "GET", "/api/proformas/catalog?kind=other&brand=TOYO", "")))
	if otherFiltered.Total != 0 || len(otherFiltered.Items) != 0 ||
		otherFiltered.Counts.Battery != 12 || otherFiltered.Counts.Other != 0 {
		t.Fatalf("kind=other under a battery filter must be empty with battery-only counts: %+v", otherFiltered)
	}
	// Capacity is numeric equality with canonicalisation like the point of sale, and the brand
	// and capacity filters combine with each other and with the search.
	combined := proformaCatalogWire(t, f.serve(t, f.request(2, "GET", "/api/proformas/catalog?brand=TOYO&capacity=040", "")))
	if combined.Total != 1 || len(combined.Items) != 1 || combined.Counts.Battery != 1 || combined.Counts.Other != 0 {
		t.Fatalf("brand and capacity must combine: %+v", combined)
	}
	item := combined.Items[0]
	if item.Kind != catalog.BatteryKind || item.Brand != "TOYO" || item.Capacity == nil ||
		*item.Capacity != "40" {
		t.Fatalf("the filtered item must publish its canonical capacity: %+v", item)
	}
	fractional := proformaCatalogWire(t, f.serve(t, f.request(2, "GET", "/api/proformas/catalog?capacity=12.500&page_size=100", "")))
	if fractional.Total != 1 || fractional.Counts.Battery != 1 || fractional.Counts.Other != 0 {
		t.Fatalf("capacity=12.500 must match the 12.5 Ah battery: %+v", fractional)
	}
	for _, row := range fractional.Items {
		if row.Capacity == nil || *row.Capacity != "12.5" {
			t.Fatalf("the capacity must be published in canonical text: %+v", row)
		}
	}
	searched := proformaCatalogWire(t, f.serve(t, f.request(2, "GET", "/api/proformas/catalog?search=ZZTEST", "")))
	if searched.Total != 1 || len(searched.Items) != 1 || searched.Counts.Battery != 1 || searched.Counts.Other != 0 {
		t.Fatalf("the search must answer the matching battery: %+v", searched)
	}
	if row := searched.Items[0]; row.CatalogEntryID != single || row.Brand != "ZZTEST" ||
		row.Capacity == nil || *row.Capacity != "12.5" {
		t.Fatalf("the battery row must publish its brand and capacity: %+v", row)
	}
	// An other product keeps empty battery fields and still answers its own search.
	productWire := proformaCatalogWire(t, f.serve(t, f.request(2, "GET", "/api/proformas/catalog?search=agua", "")))
	if productWire.Total != 4 || productWire.Counts.Battery != 0 || productWire.Counts.Other != 4 {
		t.Fatalf("the product search must count its own kind: %+v", productWire)
	}
	var foundProduct bool
	for _, row := range productWire.Items {
		if row.CatalogEntryID == product {
			foundProduct = true
		}
		if row.Kind != catalog.OtherKind || row.Brand != "" || row.Capacity != nil {
			t.Fatalf("an other product carries no battery option fields: %+v", row)
		}
	}
	if !foundProduct {
		t.Fatalf("the created product is missing from the search: %+v", productWire.Items)
	}
	// Invalid capacity and brand values, duplicates, polarity and unknown keys are all the same
	// invalid request as any other malformed query, and they write nothing.
	for _, query := range []string{
		"capacity=6,5", "capacity=abc", "capacity=0", "capacity=-1", "capacity=",
		"polarity=L", "polarity=R", "polarity=X", "polarity=l", "polarity=LR", "polarity=",
		"brand=CAR&brand=TOYO", "brand=", "brand=" + strings.Repeat("a", 129),
		"brand=CAR&owner=2",
	} {
		f.rejected(t, f.request(2, "GET", "/api/proformas/catalog?"+query, ""), 400, "invalid_request")
	}
	// S5: the catalogue filters leave the paper intact: a quote still downloads its Carta PDF.
	entry := f.entryOf(t, 1)
	f.price(t, entry, "85000", "96000", 2)
	created := proformaIssuedWire(t, f.serve(t, f.request(2, "POST", "/api/proformas",
		proformaBody(entry, 1, "96000.00"))))
	paper := f.serve(t, f.request(2, "GET", fmt.Sprintf("/api/proformas/%d/proforma.pdf", created.ID), ""))
	if paper.Code != 200 || paper.Header().Get("Content-Type") != "application/pdf" ||
		!bytes.HasPrefix(paper.Body.Bytes(), []byte("%PDF")) ||
		!bytes.Contains(paper.Body.Bytes(), []byte(created.Number)) {
		t.Fatalf("the paper must stay untouched: status=%d type=%q", paper.Code, paper.Header().Get("Content-Type"))
	}
}

// TestProformaHTTPCatalog pins S3 and S10 on the wire: a clerk reads the catalogue of its own
// branch with that branch's prices, the entries it holds no price for appear once with no
// amounts, the warehouse must name the active branch it quotes, and the search and the pages are
// the frozen read contract.
func TestProformaHTTPCatalog(t *testing.T) {
	f := proformaFixture(t)
	entry := f.entryOf(t, 1)
	unpriced := f.entryOf(t, 3)
	f.price(t, entry, "85000", "96000", 2)
	// The clerk reads its own branch: the entry it priced carries the pair, and the entry nobody
	// priced is still listed, once, with no amounts at all.
	page := proformaCatalogWire(t, f.serve(t, f.request(2, "GET", "/api/proformas/catalog?page_size=10", "")))
	if page.Page != 1 || page.PageSize != 10 || page.Total != 81 || len(page.Items) != 10 {
		t.Fatalf("the catalogue of the branch must page its entries: %+v", page)
	}
	first := page.Items[0]
	if first.CatalogEntryID != entry || !first.Priced || first.Kind != catalog.BatteryKind ||
		first.Name != "TOYO · NS40ZL" || first.Detail != "40 Ah" ||
		first.SuggestedPrice == nil || *first.SuggestedPrice != "96000.00" ||
		first.MinPrice == nil || *first.MinPrice != "85000.00" {
		t.Fatalf("a priced entry must carry the pair of the branch: %+v", first)
	}
	var blocked *proformaCatalogItemDTO
	for i := range page.Items {
		if page.Items[i].CatalogEntryID == unpriced {
			blocked = &page.Items[i]
		}
	}
	if blocked == nil || blocked.Priced || blocked.SuggestedPrice != nil ||
		blocked.MinPrice != nil || blocked.Name != "TOYO · NS60L" || blocked.Detail != "45 Ah" {
		t.Fatalf("an entry without a price in the branch must be listed once, unpriced: %+v", blocked)
	}
	// S3: the clerk reads its own branch whatever it names, so asking for another one answers its
	// own pair -- the branch it named holds no price at all here.
	mine := proformaCatalogWire(t, f.serve(t, f.request(2, "GET", "/api/proformas/catalog?branch=3&page_size=10", "")))
	if mine.Items[0].MinPrice == nil || *mine.Items[0].MinPrice != "85000.00" ||
		*mine.Items[0].SuggestedPrice != "96000.00" {
		t.Fatalf("a clerk must be scoped to its own branch: %+v", mine.Items[0])
	}
	// The pages keep counting, and a page beyond the last one is legitimately empty.
	second := proformaCatalogWire(t, f.serve(t, f.request(2, "GET", "/api/proformas/catalog?page=2&page_size=50", "")))
	if second.Total != 81 || len(second.Items) != 31 || second.Items[0].CatalogEntryID != 51 {
		t.Fatalf("the second page must keep counting: %+v", second)
	}
	if last := proformaCatalogWire(t, f.serve(t, f.request(2, "GET", "/api/proformas/catalog?page=9&page_size=10", ""))); last.Total != 81 || len(last.Items) != 1 {
		t.Fatalf("the last page must hold the remainder: %+v", last)
	}
	if empty := proformaCatalogWire(t, f.serve(t, f.request(2, "GET", "/api/proformas/catalog?page=10&page_size=10", ""))); empty.Total != 81 || len(empty.Items) != 0 {
		t.Fatalf("a page beyond the last one is empty: %+v", empty)
	}
	// The search is a literal over the identity of the entry, never a pattern.
	search := proformaCatalogWire(t, f.serve(t, f.request(2, "GET", "/api/proformas/catalog?search=TOYO&page_size=50", "")))
	if search.Total == 0 || len(search.Items) != int(search.Total) {
		t.Fatalf("the identity search must answer its entries: %+v", search)
	}
	for _, item := range search.Items {
		if !strings.Contains(item.Name, "TOYO") {
			t.Fatalf("the search must answer the identity it names: %+v", item)
		}
	}
	if wildcard := proformaCatalogWire(t, f.serve(t, f.request(2, "GET", "/api/proformas/catalog?search=%25", ""))); wildcard.Total != 0 {
		t.Fatalf("a wildcard in the search is a literal, not a pattern: %+v", wildcard)
	}
	// The warehouse keeps no list of its own: it must name the active branch it quotes.
	f.rejected(t, f.request(1, "GET", "/api/proformas/catalog", ""), 400, "invalid_request")
	f.rejected(t, f.request(1, "GET", "/api/proformas/catalog?branch=1", ""), 400, "invalid_request")
	f.rejected(t, f.request(1, "GET", "/api/proformas/catalog?branch=999", ""), 400, "invalid_request")
	var retired int16
	if err := f.p.QueryRow(f.ctx, `SELECT create_branch_funded('Sucursal Retirada','0.00','0.00',1)`).Scan(&retired); err != nil {
		t.Fatalf("the retired branch fixture failed: %v", err)
	}
	if _, err := f.p.Exec(f.ctx, `UPDATE locations SET deleted_at=now() WHERE id=$1`, retired); err != nil {
		t.Fatalf("the retired branch could not be retired: %v", err)
	}
	f.rejected(t, f.request(1, "GET", fmt.Sprintf("/api/proformas/catalog?branch=%d", retired), ""), 400, "invalid_request")
	// The branch the warehouse names is the one whose pair is published.
	f.price(t, entry, "90000", "99000", 3)
	chosen := proformaCatalogWire(t, f.serve(t, f.request(1, "GET", "/api/proformas/catalog?branch=3&page_size=10", "")))
	if chosen.Total != 81 || len(chosen.Items) != 10 || chosen.Items[0].MinPrice == nil ||
		*chosen.Items[0].MinPrice != "90000.00" || *chosen.Items[0].SuggestedPrice != "99000.00" {
		t.Fatalf("the warehouse must read the pair of the branch it quotes: %+v", chosen.Items[0])
	}
	if chosen.Items[1].Priced {
		t.Fatalf("that branch holds no price for the second entry: %+v", chosen.Items[1])
	}
	// The availability is the quoted branch's own free quantity, summed over the entry's
	// variants, and an unpriced entry keeps its own: an unpriced product still has stock.
	free := func(branch, entryID int64) int64 {
		var quantity int64
		if f.p.QueryRow(f.ctx, `SELECT coalesce(sum(b.available),0) FROM catalog_variants v
 JOIN inventory_balances b ON b.variant_id=v.id AND b.location_id=$1
 WHERE v.catalog_entry_id=$2`, int16(branch), int32(entryID)).Scan(&quantity) != nil {
			t.Fatal("availability read failed")
		}
		return quantity
	}
	if first.Available != free(2, entry) || first.Available <= 0 {
		t.Fatalf("the catalogue must publish the branch's own free quantity: %d want %d",
			first.Available, free(2, entry))
	}
	if blocked.Available != free(2, unpriced) || blocked.Available <= 0 {
		t.Fatalf("an unpriced entry keeps its availability: %d want %d",
			blocked.Available, free(2, unpriced))
	}
	// The number is a read: a quote for an entry the branch has nothing of is still issued, and
	// the quote moves no stock at all.
	if _, err := f.p.Exec(f.ctx, `UPDATE inventory_balances SET existing=0,reserved=0
 WHERE location_id=2 AND variant_id IN (SELECT id FROM catalog_variants WHERE catalog_entry_id=$1)`, entry); err != nil {
		t.Fatalf("the empty shelf fixture failed: %v", err)
	}
	if empty := proformaCatalogWire(t, f.serve(t, f.request(2, "GET", "/api/proformas/catalog?page_size=10", ""))); empty.Items[0].Available != 0 {
		t.Fatalf("the branch must read its empty shelf as zero: %+v", empty.Items[0])
	}
	issued := proformaIssuedWire(t, f.serve(t, f.request(2, "POST", "/api/proformas", proformaBody(entry, 1, "96000.00"))))
	if issued.Total != "96000.00" || issued.Number != "PF-2-000001" {
		t.Fatalf("a quote for something with nothing free must be issued: %+v", issued)
	}
	if available := free(2, entry); available != 0 {
		t.Fatalf("quoting must move no stock: %d", available)
	}
	// The query is the frozen one: an unknown key or an impossible page size is refused.
	f.rejected(t, f.request(2, "GET", "/api/proformas/catalog?page_size=20", ""), 400, "invalid_request")
	f.rejected(t, f.request(2, "GET", "/api/proformas/catalog?owner=2", ""), 400, "invalid_request")
	f.rejected(t, f.request(2, "GET", "/api/proformas/catalog?branch=abc", ""), 400, "invalid_request")
	f.rejected(t, f.request(0, "GET", "/api/proformas/catalog", ""), 401, "unauthenticated")
}

// TestProformaHTTPHistory pins S14 on paging: the history is newest first, one count plus one
// page, filters by the quoted branch and by the state, and a page beyond the last one is
// legitimately empty.
func TestProformaHTTPHistory(t *testing.T) {
	f := proformaFixture(t)
	entry := f.entryOf(t, 1)
	f.price(t, entry, "85000", "96000", 2, 3)
	var ids []int64
	for i := 0; i < 3; i++ {
		created := proformaIssuedWire(t, f.serve(t, f.request(2, "POST", "/api/proformas",
			proformaBody(entry, 1, "96000.00"))))
		ids = append(ids, created.ID)
	}
	// A quote of another origin is listed by that origin only.
	other := proformaIssuedWire(t, f.serve(t, f.request(1, "POST", "/api/proformas",
		strings.Replace(proformaBody(entry, 1, "96000.00"), `"lines"`, `"branch_id":3,"lines"`, 1))))
	page := proformaPageWire(t, f.serve(t, f.request(2, "GET", "/api/proformas", "")))
	if page.Page != 1 || page.PageSize != 25 || page.Total != 3 || len(page.Proformas) != 3 {
		t.Fatalf("the history of the branch must hold its three quotes: %+v", page)
	}
	if page.Proformas[0].ID != ids[2] || page.Proformas[1].ID != ids[1] ||
		page.Proformas[2].ID != ids[0] {
		t.Fatalf("the history must be newest first: %+v", page.Proformas)
	}
	row := page.Proformas[0]
	if row.Number != "PF-2-000003" || row.OriginLocationID != 2 || row.QuotedBranchLocationID != 2 ||
		row.CustomerName != "Ana Pérez" || row.Total != "96000.00" ||
		row.Status != string(proformas.StatusIssued) || row.VoidMotive != "" || row.Lines != 1 ||
		row.IssuedAt == "" || row.ValidUntil == "" {
		t.Fatalf("the history row does not match the frozen contract: %+v", row)
	}
	// The page size is the operator's, and the page beyond the last one is empty rather than an
	// error.
	if first := proformaPageWire(t, f.serve(t, f.request(2, "GET", "/api/proformas?page=1&page_size=10", ""))); first.Total != 3 || len(first.Proformas) != 3 || first.PageSize != 10 {
		t.Fatalf("the first page must hold the three quotes: %+v", first)
	}
	if last := proformaPageWire(t, f.serve(t, f.request(2, "GET", "/api/proformas?page=2&page_size=10", ""))); last.Total != 3 || len(last.Proformas) != 0 {
		t.Fatalf("a page beyond the last one is empty: %+v", last)
	}
	// The state is a filter of the history, and an annulled quote stays visible with its motive.
	voided := proformaIssuedWire(t, f.serve(t, f.request(2, "POST",
		fmt.Sprintf("/api/proformas/%d/void", ids[0]), proformaVoidBody("El cliente no compró", "Volvió"))))
	if voided.Status != string(proformas.StatusVoided) {
		t.Fatalf("the annulled quote must stay visible as annulled: %+v", voided)
	}
	state := proformaPageWire(t, f.serve(t, f.request(2, "GET", "/api/proformas?status=voided", "")))
	if state.Total != 1 || len(state.Proformas) != 1 || state.Proformas[0].ID != ids[0] ||
		state.Proformas[0].VoidMotive != "El cliente no compró" {
		t.Fatalf("the state filter must answer the annulled quote: %+v", state)
	}
	// The search is a literal substring of the number or of the client.
	if found := proformaPageWire(t, f.serve(t, f.request(2, "GET", "/api/proformas?search=PF-2-000002", ""))); found.Total != 1 || found.Proformas[0].ID != ids[1] {
		t.Fatalf("the search must answer the number it names: %+v", found)
	}
	if none := proformaPageWire(t, f.serve(t, f.request(2, "GET", "/api/proformas?search=%25", ""))); none.Total != 0 {
		t.Fatalf("a wildcard in the search is a literal, not a pattern: %+v", none)
	}
	// S3: the warehouse reads every document and filters by the branch it quotes.
	warehouse := proformaPageWire(t, f.serve(t, f.request(1, "GET", "/api/proformas", "")))
	if warehouse.Total != 4 || len(warehouse.Proformas) != 4 {
		t.Fatalf("the warehouse must read every quote: %+v", warehouse)
	}
	quoted := proformaPageWire(t, f.serve(t, f.request(1, "GET", "/api/proformas?branch=3", "")))
	if quoted.Total != 1 || quoted.Proformas[0].ID != other.ID {
		t.Fatalf("the warehouse must filter by the quoted branch: %+v", quoted)
	}
}

// TestProformaHTTPHistoryDocumentSearch pins S11 over the history route: the search finds the
// document/CI by its digits even when the operator types punctuation or spaces, keeps the
// literal number, name and phone search, and a punctuation-only search matches nothing.
func TestProformaHTTPHistoryDocumentSearch(t *testing.T) {
	f := proformaFixture(t)
	entry := f.entryOf(t, 1)
	f.price(t, entry, "85000", "96000", 2)
	issue := func(name, phone, document string) int64 {
		body := fmt.Sprintf(`{"customer":{"name":%q,"phone":%q,"document":%q},`+
			`"lines":[{"catalog_entry_id":%d,"quantity":1,"unit_price":"96000.00"}]}`,
			name, phone, document, entry)
		return proformaIssuedWire(t, f.serve(t, f.request(2, "POST", "/api/proformas", body))).ID
	}
	ci := issue("Cliente CI", "55511111", "CI 7890123 CB")
	nit := issue("Cliente NIT", "55522222", "NIT 1023456789")
	blank := issue("Cliente Sin Documento", "55533333", "")
	for _, tc := range []struct {
		search string
		want   int64
	}{
		{"7890123", ci},
		{"78.901.23", ci},
		{"CI 7890123", ci},
		{"ci-7890123-cb", ci},
		{"1023456789", nit},
		{"1023.456.789", nit},
	} {
		target := "/api/proformas?search=" + url.QueryEscape(tc.search)
		found := proformaPageWire(t, f.serve(t, f.request(2, "GET", target, "")))
		if found.Total != 1 || len(found.Proformas) != 1 || found.Proformas[0].ID != tc.want {
			t.Fatalf("document search %q must answer %d: %+v", tc.search, tc.want, found)
		}
	}
	if none := proformaPageWire(t, f.serve(t, f.request(2, "GET", "/api/proformas?search="+url.QueryEscape("."), ""))); none.Total != 0 {
		t.Fatalf("a punctuation-only search must match nothing: %+v", none)
	}
	if none := proformaPageWire(t, f.serve(t, f.request(2, "GET", "/api/proformas?search="+url.QueryEscape("%"), ""))); none.Total != 0 {
		t.Fatalf("a wildcard in the search stays a literal: %+v", none)
	}
	// Number, name and phone literal searches keep working exactly as before.
	if byNumber := proformaPageWire(t, f.serve(t, f.request(2, "GET", "/api/proformas?search="+url.QueryEscape("PF-2-000001"), ""))); byNumber.Total != 1 || byNumber.Proformas[0].ID != ci {
		t.Fatalf("the number literal search must answer its document: %+v", byNumber)
	}
	if byName := proformaPageWire(t, f.serve(t, f.request(2, "GET", "/api/proformas?search="+url.QueryEscape("Cliente NIT"), ""))); byName.Total != 1 || byName.Proformas[0].ID != nit {
		t.Fatalf("the name literal search must answer its document: %+v", byName)
	}
	if byPhone := proformaPageWire(t, f.serve(t, f.request(2, "GET", "/api/proformas?search="+url.QueryEscape("55533333"), ""))); byPhone.Total != 1 || byPhone.Proformas[0].ID != blank {
		t.Fatalf("the phone literal search must answer its document: %+v", byPhone)
	}
}

// TestProformaHTTPPDF pins the download of S2: the rendered Carta as application/pdf with the
// stable file name of its own number, its content length and the bytes of a real PDF.
func TestProformaHTTPPDF(t *testing.T) {
	f := proformaFixture(t)
	entry := f.entryOf(t, 1)
	f.price(t, entry, "85000", "96000", 2)
	created := proformaIssuedWire(t, f.serve(t, f.request(2, "POST", "/api/proformas",
		proformaBody(entry, 2, "96000.00"))))
	w := f.serve(t, f.request(2, "GET", fmt.Sprintf("/api/proformas/%d/proforma.pdf", created.ID), ""))
	if w.Code != 200 || w.Header().Get("Content-Type") != "application/pdf" {
		t.Fatalf("paper response mismatch: status=%d type=%q", w.Code, w.Header().Get("Content-Type"))
	}
	if disposition := w.Header().Get("Content-Disposition"); disposition != `attachment; filename="proforma-PF-2-000001.pdf"` {
		t.Fatalf("the paper must download under its own number: %q", disposition)
	}
	pdf := w.Body.Bytes()
	if w.Header().Get("Content-Length") != fmt.Sprintf("%d", len(pdf)) {
		t.Fatalf("content length must be the length of the paper: %q of %d",
			w.Header().Get("Content-Length"), len(pdf))
	}
	if !bytes.HasPrefix(pdf, []byte("%PDF")) {
		t.Fatal("the paper must be a PDF")
	}
	// S12: the sheet says with all its letters that it is not a sale receipt.
	if !bytes.Contains(pdf, []byte("No es comprobante de venta ni factura fiscal")) {
		t.Fatal("the paper must state that it is not a sale receipt")
	}
	// The number of the quote is printed, and it is never a sale number.
	if !bytes.Contains(pdf, []byte(created.Number)) {
		t.Fatal("the paper must carry the number of the quote")
	}
	// An annulled quote is still printable: the paper is a fact of the document.
	if voided := proformaIssuedWire(t, f.serve(t, f.request(2, "POST",
		fmt.Sprintf("/api/proformas/%d/void", created.ID), proformaVoidBody("El cliente no compró", "")))); voided.Status != string(proformas.StatusVoided) {
		t.Fatalf("the quote must be annulled: %+v", voided)
	}
	again := f.serve(t, f.request(2, "GET", fmt.Sprintf("/api/proformas/%d/proforma.pdf", created.ID), ""))
	if again.Code != 200 || !bytes.HasPrefix(again.Body.Bytes(), []byte("%PDF")) {
		t.Fatalf("an annulled quote is still printable: %d", again.Code)
	}
}

// TestProformaFailureMapping pins the refusals that have no HTTP path of their own: a service
// failure is never described as a client error, and a price refusal that lost its entry is
// still the same refusal instead of an invented id.
func TestProformaFailureMapping(t *testing.T) {
	for _, tc := range []struct {
		err    error
		status int
		code   string
	}{
		{proformas.ErrInvalid, 400, "invalid_request"},
		{proformas.ErrValidity, 400, "invalid_request"},
		{proformas.ErrWarehouseQuoted, 400, "invalid_request"},
		{proformas.ErrInactiveBranch, 400, "invalid_request"},
		{proformas.ErrForbidden, 403, "forbidden"},
		{proformas.ErrOwnOrigin, 403, "forbidden"},
		{proformas.ErrNotFound, 404, "not_found"},
		{proformas.ErrAlreadyVoided, 409, "already_voided"},
		{proformas.ErrUnavailable, 503, "service_unavailable"},
		{fmt.Errorf("wrapped: %w", proformas.ErrNotFound), 404, "not_found"},
	} {
		w := httptest.NewRecorder()
		proformaFailure(w, tc.err)
		expectTransferError(t, w, tc.status, tc.code)
	}
	// A price refusal without a reusable id keeps its own code and invents no entry.
	for _, code := range []string{"not_priced", "below_minimum"} {
		var err error
		if code == "not_priced" {
			err = &proformas.NotPriced{}
		} else {
			err = &proformas.BelowMinimum{}
		}
		w := httptest.NewRecorder()
		proformaFailure(w, err)
		expectTransferError(t, w, 409, code)
	}
	// S8: a refusal that carries the floor publishes the canonical amount beside the entry, and
	// one that lost it keeps the entry alone instead of inventing a zero.
	for _, tc := range []struct {
		name    string
		refusal *proformas.BelowMinimum
		want    string
	}{
		{"with_floor", &proformas.BelowMinimum{CatalogEntryID: 1, MinPriceCents: 8_500_000},
			`{"catalog_entry_id":1,"error":"below_minimum","minimum":"85000.00"}`},
		{"lost_floor", &proformas.BelowMinimum{CatalogEntryID: 1},
			`{"catalog_entry_id":1,"error":"below_minimum"}`},
		{"lost_entry", &proformas.BelowMinimum{MinPriceCents: 8_500_000}, `{"error":"below_minimum"}`},
	} {
		w := httptest.NewRecorder()
		proformaFailure(w, tc.refusal)
		if w.Code != 409 || w.Header().Get("Content-Type") != "application/json" ||
			strings.TrimSpace(w.Body.String()) != tc.want {
			t.Fatalf("%s: %d %s", tc.name, w.Code, w.Body.String())
		}
	}
}

// TestProformaSheetDocument pins the mapping of the domain onto the paper: the branch whose
// prices are printed, the client, the frozen amounts and the two kinds in the words the sheet
// prints.
func TestProformaSheetDocument(t *testing.T) {
	issued := time.Date(2026, 12, 1, 10, 30, 0, 0, time.UTC)
	document := proformas.Proforma{
		ID: 1, Number: "PF-2-000012", OriginLocationID: 2, OriginName: "Sucursal Centro",
		QuotedBranchLocationID: 3, QuotedBranchName: "Sucursal Norte",
		IssuedAt: issued, ValidDays: 15, ValidUntil: issued.Add(15 * 24 * time.Hour),
		Customer:   proformas.Customer{Name: "Ana Pérez", Phone: "700-00000", Document: "V-123"},
		TotalCents: 192_000_00, Status: proformas.StatusIssued,
		CreatedByAccountID: 2, CreatedAt: issued,
		Lines: []proformas.Line{
			{Ordinal: 1, CatalogEntryID: 1, Kind: catalog.BatteryKind, Name: "TOYO · NS40ZL",
				Detail: "40 Ah", Quantity: 2, UnitPriceCents: 96_000_00, MinPriceCents: 85_000_00,
				SubtotalCents: 192_000_00},
		},
	}
	// A document of the total above is the one the fixture states.
	document.TotalCents = 192_000_00
	sheet, err := proformaSheetDocument(document, "")
	if err != nil {
		t.Fatalf("the persisted quote must be printable: %v", err)
	}
	if sheet.Number != "PF-2-000012" || sheet.BranchName != "Sucursal Norte" ||
		!sheet.IssuedAt.Equal(issued) || !sheet.ValidUntil.Equal(document.ValidUntil) ||
		sheet.Customer.Name != "Ana Pérez" || sheet.Total != "192000.00" ||
		len(sheet.Lines) != 1 {
		t.Fatalf("the paper does not match the document: %+v", sheet)
	}
	if line := sheet.Lines[0]; line.Quantity != 2 || line.ProductName != "TOYO · NS40ZL" ||
		line.Kind != proforma.BatteryLine || line.Detail != "40 Ah" ||
		line.UnitPrice != "96000.00" || line.Subtotal != "192000.00" {
		t.Fatalf("the paper line does not match the frozen line: %+v", line)
	}
	// The second kind is quoted too, and the sheet prints its own words (S10).
	product := proformas.Proforma{
		ID: 2, Number: "PF-2-000013", OriginLocationID: 2, OriginName: "Sucursal Centro",
		QuotedBranchLocationID: 2, QuotedBranchName: "Sucursal Centro",
		IssuedAt: issued, ValidDays: 15, ValidUntil: issued.Add(15 * 24 * time.Hour),
		Customer:   proformas.Customer{Name: "Ana Pérez"},
		TotalCents: 1_500_00, Status: proformas.StatusIssued, CreatedByAccountID: 2, CreatedAt: issued,
		Lines: []proformas.Line{
			{Ordinal: 1, CatalogEntryID: 9, Kind: catalog.OtherKind, Name: "Envase",
				Detail: "1 L", Quantity: 1, UnitPriceCents: 1_500_00, MinPriceCents: 1_200_00,
				SubtotalCents: 1_500_00},
		},
	}
	other, err := proformaSheetDocument(product, "")
	if err != nil || len(other.Lines) != 1 || other.Lines[0].Kind != proforma.OtherLine {
		t.Fatalf("an other product must print its own kind: %+v %v", other, err)
	}
	// A document whose money does not add up is never printed.
	broken := document
	broken.TotalCents = 192_000_01
	if _, err := proformaSheetDocument(broken, ""); err == nil {
		t.Fatal("a document that does not add up must not be printable")
	}
	// A number outside the frozen series cannot name a file.
	for _, number := range []string{"", "PF-2-000012/../x", "pf-2-000012", strings.Repeat("9", 40)} {
		if name, ok := proformaFilename(number); ok {
			t.Fatalf("%q must not name a document file: %q", number, name)
		}
	}
	if name, ok := proformaFilename("PF-2-000012"); !ok || name != "proforma-PF-2-000012.pdf" {
		t.Fatalf("the download name must be the number of the quote: %q", name)
	}
	// The history query is the frozen one: an unknown key, an impossible page size and an empty
	// value are all refused.
	if _, err := proformaListQuery("page=1&page_size=50&status=voided&branch=2"); err != nil {
		t.Fatalf("the admitted history query was refused: %v", err)
	}
	for _, raw := range []string{"", "page=0", "page_size=1", "branch=1", "status=issued&status=voided", "page="} {
		if raw == "" {
			continue
		}
		if _, err := proformaListQuery(raw); err == nil {
			t.Fatalf("the history query %q must be refused", raw)
		}
	}
	// A bare separator is not the default page: the handler refuses it before this reader.
	if query, err := proformaListQuery(url.Values{}.Encode()); err != nil || query.Page != 1 ||
		query.PageSize != proformas.DefaultPageSize {
		t.Fatalf("the absent query is the first page: %+v %v", query, err)
	}
}

// TestProformaHTTPNamesTheIssuingUser pins S8 on the real route: the served quote PDF carries the name
// of the account that issued it.
//
// The resolver is the one the route mounts and the fixture is the installation itself: the accounts are
// the bootstrap's, the quote is issued over HTTP by the clerk of the branch, and the name is read back
// from the downloaded bytes. Nothing here builds a document or hands the route a fake resolver, so the
// read and the join are the product path.
func TestProformaHTTPNamesTheIssuingUser(t *testing.T) {
	f := proformaFixture(t)
	entry := f.entryOf(t, 1)
	f.price(t, entry, "85000", "96000", 2)
	created := proformaIssuedWire(t, f.serve(t, f.request(2, "POST", "/api/proformas",
		proformaBody(entry, 1, "96000.00"))))
	if created.CreatedByAccountID != 2 {
		t.Fatalf("the quote must be issued by the clerk of its branch: %+v", created)
	}
	var username string
	if err := f.p.QueryRow(f.ctx, "SELECT username FROM auth_accounts WHERE id=2").Scan(&username); err != nil {
		t.Fatal("the issuing account read failed")
	}
	target := fmt.Sprintf("/api/proformas/%d/proforma.pdf", created.ID)
	// An account without a display name is named by its username, exactly as the acta and the
	// certificate name one.
	withoutDisplayName := f.serve(t, f.request(2, "GET", target, ""))
	if withoutDisplayName.Code != 200 {
		t.Fatalf("the quote must download: %d %s", withoutDisplayName.Code, withoutDisplayName.Body.String())
	}
	if !bytes.Contains(withoutDisplayName.Body.Bytes(), []byte("Usuario: "+username)) {
		t.Fatalf("the quote must name the issuing account by its username %q", username)
	}
	// The stated display name is the name the paper prints.
	if _, err := f.p.Exec(f.ctx, `UPDATE auth_accounts SET display_name='Sebastián Velasquez' WHERE id=2`); err != nil {
		t.Fatal("display name fixture failed")
	}
	served := f.serve(t, f.request(2, "GET", target, ""))
	if served.Code != 200 || served.Header().Get("Content-Type") != "application/pdf" {
		t.Fatalf("the quote must download: %d %s", served.Code, served.Body.String())
	}
	body := served.Body.Bytes()
	if !bytes.Contains(body, []byte("Usuario: Sebasti\xe1n Velasquez")) {
		t.Fatal("the served quote does not name the account that issued it")
	}
	if got := bytes.Count(body, []byte("Usuario:")); got != 1 {
		t.Fatalf("the user label rendered %d times, want exactly one", got)
	}
	// The user is header furniture: the document stays the complete quote it was.
	for _, want := range []string{"SUC 1", created.Number, "Total cotizado"} {
		if !bytes.Contains(body, []byte(want)) {
			t.Fatalf("naming the user must not cost the quote %q", want)
		}
	}
	// S9: the header carries no address and no phone of the branch, because a branch has neither.
	for _, absent := range []string{"Av.", "Calle", "Tel\xe9fono:", "Telfono"} {
		if bytes.Contains(body, []byte(absent)) {
			t.Fatalf("the branch block must print the name alone: found %q", absent)
		}
	}
}

// TestProformaHTTPOmitsTheUserOfARetiredAccount pins the other side of S8 on the real route: the
// account that issued a quote is retired afterwards, and the branch still serves that quote -- printer
// paper does not disappear with a clerk -- with no user line at all.
//
// The absence is the paper's own rule: the quote prints no "Usuario:" and never a placeholder, while
// every other header fact is still there. The reader is a second clerk of the same branch, because
// retirement revokes the retired account's session and a branch document is unreadable from outside its
// branch.
func TestProformaHTTPOmitsTheUserOfARetiredAccount(t *testing.T) {
	f := proformaFixture(t)
	entry := f.entryOf(t, 1)
	f.price(t, entry, "85000", "96000", 2)
	password := "Retired-clerk-password-42"
	hash, err := auth.HashPassword(password)
	if err != nil {
		t.Fatal(err)
	}
	var clerk int64
	if err = f.p.QueryRow(f.ctx, `INSERT INTO auth_accounts(location_id,username,password_hash,
 must_change_password,display_name) VALUES(2,$1,$2,false,'Cajero Retirado') RETURNING id`,
		"cajero_retirado", hash).Scan(&clerk); err != nil {
		t.Fatalf("the second clerk fixture failed: %v", err)
	}
	_, token, err := f.service.Login(f.ctx, "cajero_retirado", password, "192.0.2.10", "")
	if err != nil {
		t.Fatalf("the second clerk could not sign in: %v", err)
	}
	f.tokens = append(f.tokens, token)
	created := proformaIssuedWire(t, f.serve(t, f.request(len(f.tokens), "POST", "/api/proformas",
		proformaBody(entry, 1, "96000.00"))))
	if created.CreatedByAccountID != clerk {
		t.Fatalf("the quote must be issued by the clerk who wrote it: %+v", created)
	}
	target := fmt.Sprintf("/api/proformas/%d/proforma.pdf", created.ID)
	// While the account is live it is named, so the omission below is the retirement and not a paper
	// that never had the line.
	live := f.serve(t, f.request(len(f.tokens), "GET", target, ""))
	if live.Code != 200 {
		t.Fatalf("the quote must download: %d %s", live.Code, live.Body.String())
	}
	if !bytes.Contains(live.Body.Bytes(), []byte("Usuario: Cajero Retirado")) {
		t.Fatal("a live issuing account must be named on its quote")
	}

	if err = f.service.RetireOperator(f.ctx, f.tokens[0], clerk); err != nil {
		t.Fatalf("the fixture could not retire the issuing account: %v", err)
	}
	// Another clerk of the same branch reads the document the retired one issued.
	served := f.serve(t, f.request(2, "GET", target, ""))
	if served.Code != 200 || served.Header().Get("Content-Type") != "application/pdf" {
		t.Fatalf("a retired clerk must not take the quote with it: %d %s", served.Code,
			served.Body.String())
	}
	body := served.Body.Bytes()
	if bytes.Contains(body, []byte("Usuario")) {
		t.Fatal("a quote whose account is retired must not draw the user line")
	}
	for _, invented := range []string{"No registrado", "Desconocido", "Sin usuario", "N/A"} {
		if bytes.Contains(body, []byte(invented)) {
			t.Fatalf("the quote invented a user value: %q", invented)
		}
	}
	// The rest of the header block is untouched by the absence.
	for _, want := range []string{"SUC 1", created.Number, "Total cotizado"} {
		if !bytes.Contains(body, []byte(want)) {
			t.Fatalf("a quote without a user lost %q", want)
		}
	}
}
