package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/auth"
	"luson/api/internal/bootstrap"
	"luson/api/internal/chatarra"
	"luson/api/internal/config"
	"luson/api/internal/testpg"
	"luson/api/internal/warrantycase"
)

type chatarraHTTPFixture struct {
	ctx     context.Context
	p       *pgxpool.Pool
	cfg     config.Auth
	tokens  []string
	handler http.Handler
}

func chatarraHTTPFixtureNew(t *testing.T) *chatarraHTTPFixture {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	t.Cleanup(cancel)
	p := testpg.Open(t)
	if bootstrap.Initialize(ctx, p, config.LocalTrial) != nil {
		t.Fatal("chatarra HTTP fixture initialization failed")
	}
	credentials := make([]bootstrap.Credentials, 3)
	for i := range credentials {
		credentials[i] = bootstrap.Credentials{Username: "u" + testpg.Random(t)[:20], Password: testpg.Random(t)}
	}
	if bootstrap.Provision(ctx, p, credentials) != nil {
		t.Fatal("chatarra HTTP provisioning failed")
	}
	if _, err := p.Exec(ctx, `UPDATE auth_accounts SET must_change_password=false`); err != nil {
		t.Fatal("chatarra HTTP operational fixture setup failed")
	}
	if _, err := p.Exec(ctx, `INSERT INTO branch_settings(branch_location_id,
 commission_rate_percent,updated_by_account_id) VALUES(2,12.50,1)
 ON CONFLICT (branch_location_id) DO NOTHING`); err != nil {
		t.Fatal("chatarra HTTP branch commission setup failed")
	}
	service, err := auth.New(p, nil)
	if err != nil {
		t.Fatal("chatarra HTTP auth fixture failed")
	}
	f := &chatarraHTTPFixture{ctx: ctx, p: p, cfg: transferConfig(t), tokens: make([]string, 3)}
	for i, c := range credentials {
		_, token, err := service.Login(ctx, c.Username, c.Password, fmt.Sprintf("127.0.0.%d", i+1), "")
		if err != nil {
			t.Fatal("chatarra HTTP login failed")
		}
		f.tokens[i] = token
	}
	base := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusTeapot)
		_, _ = w.Write([]byte("base"))
	})
	withWarranty, err := NewWithWarrantyCases(base, service, f.cfg, warrantycase.New(p))
	if err != nil {
		t.Fatal("warranty mount for chatarra HTTP fixture failed")
	}
	f.handler, err = NewWithChatarra(withWarranty, service, f.cfg, chatarra.New(p))
	if err != nil {
		t.Fatal("chatarra HTTP constructor failed")
	}
	return f
}

func (f *chatarraHTTPFixture) request(actor int, verb, path, body string) *http.Request {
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

func (f *chatarraHTTPFixture) serve(t *testing.T, r *http.Request) *httptest.ResponseRecorder {
	t.Helper()
	w := httptest.NewRecorder()
	f.handler.ServeHTTP(w, r)
	if w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatal("chatarra security headers changed")
	}
	return w
}

func (f *chatarraHTTPFixture) snapshot(t *testing.T) string {
	t.Helper()
	var data string
	if err := f.p.QueryRow(f.ctx, `SELECT jsonb_build_object(
 'sales',(SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.id),'[]'::jsonb) FROM scrap_sales s),
 'scrap',(SELECT coalesce(jsonb_agg(to_jsonb(l) ORDER BY l.sale_id,l.material_id),'[]'::jsonb) FROM scrap_sale_scrap_lines l),
 'used',(SELECT coalesce(jsonb_agg(to_jsonb(l) ORDER BY l.sale_id,l.model),'[]'::jsonb) FROM scrap_sale_used_lines l))::text`).Scan(&data); err != nil {
		t.Fatal("chatarra snapshot failed")
	}
	return data
}

func (f *chatarraHTTPFixture) rejected(t *testing.T, r *http.Request, status int, code string) {
	t.Helper()
	before := f.snapshot(t)
	w := f.serve(t, r)
	expectTransferError(t, w, status, code)
	if f.snapshot(t) != before {
		t.Fatalf("%s %s changed stored state", r.Method, r.URL.Path)
	}
}

func (f *chatarraHTTPFixture) buyer(t *testing.T, name string) int64 {
	t.Helper()
	w := f.serve(t, f.request(1, http.MethodPost, "/api/chatarra/buyers",
		`{"name":`+quote(name)+`,"contact":"Marta Quispe · 2 555 0181"}`))
	if w.Code != http.StatusCreated {
		t.Fatalf("buyer create answered %d %s", w.Code, w.Body.String())
	}
	var record struct {
		ID int64 `json:"id"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &record); err != nil || record.ID < 1 {
		t.Fatalf("buyer create body = %s (%v)", w.Body.String(), err)
	}
	return record.ID
}

// chatarraTestClosing opens one settlement of branch 2 with its material lines counted
// and walks it to the asked status; only closed delivers to the warehouse.
func (f *chatarraHTTPFixture) closing(t *testing.T, status string,
	used map[string]string, scrap map[int]string) int64 {
	t.Helper()
	var closing int64
	if err := f.p.QueryRow(f.ctx, `INSERT INTO branch_closings(branch_location_id,period_start,
 opened_by_account_id) VALUES(2,now(),1) RETURNING id`).Scan(&closing); err != nil {
		t.Fatalf("the settlement cannot open: %v", err)
	}
	for model, units := range used {
		if _, err := f.p.Exec(f.ctx, `INSERT INTO closing_material_lines(closing_id,kind,model,
 expected_quantity,counted_quantity) VALUES($1,'used',$2,0,$3::numeric)`,
			closing, model, units); err != nil {
			t.Fatalf("the used line cannot be counted: %v", err)
		}
	}
	for material, kg := range scrap {
		if _, err := f.p.Exec(f.ctx, `INSERT INTO closing_material_lines(closing_id,kind,
 material_id,expected_quantity,counted_quantity) VALUES($1,'scrap',$2,0,$3::numeric)`,
			closing, material, kg); err != nil {
			t.Fatalf("the scrap line cannot be counted: %v", err)
		}
	}
	if status == "open" {
		return closing
	}
	propose := func(round int) {
		if _, err := f.p.Exec(f.ctx, `INSERT INTO closing_proposals(closing_id,round,
 proposed_payload,proposed_by_account_id) VALUES($1,$2,'{"fund":"0.00"}'::jsonb,1)`,
			closing, round); err != nil {
			t.Fatal(err)
		}
		if _, err := f.p.Exec(f.ctx, `UPDATE branch_closings SET status='proposed',
 counted_cash=0.00,contributed_cash=0.00,closing_cash=0.00 WHERE id=$1`, closing); err != nil {
			t.Fatal(err)
		}
	}
	propose(1)
	if status == "proposed" {
		return closing
	}
	if status == "rejected" {
		if _, err := f.p.Exec(f.ctx, `UPDATE closing_proposals SET decision='rejected',
 decision_reason='se corrige',decided_by_account_id=2 WHERE closing_id=$1`, closing); err != nil {
			t.Fatal(err)
		}
		if _, err := f.p.Exec(f.ctx, `UPDATE branch_closings SET status='rejected' WHERE id=$1`, closing); err != nil {
			t.Fatal(err)
		}
		return closing
	}
	if _, err := f.p.Exec(f.ctx, `UPDATE closing_proposals SET decision='accepted',
 decided_by_account_id=2 WHERE closing_id=$1`, closing); err != nil {
		t.Fatal(err)
	}
	if _, err := f.p.Exec(f.ctx, `UPDATE branch_closings SET status='closed' WHERE id=$1`, closing); err != nil {
		t.Fatal(err)
	}
	return closing
}

func chatarraObject(t *testing.T, w *httptest.ResponseRecorder, status int) map[string]json.RawMessage {
	t.Helper()
	if w.Code != status || w.Header().Get("Content-Type") != "application/json" {
		t.Fatalf("chatarra response mismatch: status=%d body=%s", w.Code, w.Body.String())
	}
	var record map[string]json.RawMessage
	if err := json.Unmarshal(w.Body.Bytes(), &record); err != nil {
		t.Fatalf("chatarra response is not an object: %s (%v)", w.Body.String(), err)
	}
	return record
}

func chatarraString(t *testing.T, record map[string]json.RawMessage, key string) string {
	t.Helper()
	var value string
	if err := json.Unmarshal(record[key], &value); err != nil {
		t.Fatalf("chatarra field %s is not a string: %s", key, record[key])
	}
	return value
}

func chatarraID(t *testing.T, record map[string]json.RawMessage) int64 {
	t.Helper()
	var id int64
	if err := json.Unmarshal(record["id"], &id); err != nil || id < 1 {
		t.Fatalf("chatarra id is not a positive integer: %s", record["id"])
	}
	return id
}

// TestChatarraBalancesIngresosAndClosedOnly proves the balance read and the ingresos
// history: the warehouse scrap and used terms, literal search, strict paging, and that
// only a closed settlement delivers to either read (S2, S3, S11, S14).
func TestChatarraBalancesIngresosAndClosedOnly(t *testing.T) {
	f := chatarraHTTPFixtureNew(t)

	w := f.serve(t, f.request(1, http.MethodGet, "/api/chatarra/balances", ""))
	body := chatarraObject(t, w, 200)
	var scrap, used []map[string]json.RawMessage
	if json.Unmarshal(body["scrap"], &scrap) != nil || len(scrap) != 4 ||
		json.Unmarshal(body["used"], &used) != nil || len(used) != 0 {
		t.Fatalf("empty balances must publish four materials and no used model: %s", w.Body.String())
	}
	for _, key := range []string{"page", "page_size", "total_used", "scrap", "used"} {
		if _, ok := body[key]; !ok {
			t.Fatalf("balance response is missing %s: %s", key, w.Body.String())
		}
	}
	w = f.serve(t, f.request(1, http.MethodGet, "/api/chatarra/ingresos", ""))
	body = chatarraObject(t, w, 200)
	var ingresos []map[string]json.RawMessage
	if json.Unmarshal(body["ingresos"], &ingresos) != nil || len(ingresos) != 0 {
		t.Fatalf("empty ingresos must be an empty array: %s", w.Body.String())
	}

	// A live settlement delivers nothing at any of its live states.
	closing := f.closing(t, "open", map[string]string{"NS60ZL": "6"},
		map[int]string{1: "15.000", 3: "5.000"})
	checkEmpty := func(state string) {
		t.Helper()
		bal := chatarraObject(t, f.serve(t, f.request(1, http.MethodGet, "/api/chatarra/balances", "")), 200)
		var scrapRows, usedRows []map[string]json.RawMessage
		if json.Unmarshal(bal["scrap"], &scrapRows) != nil || len(scrapRows) != 4 ||
			json.Unmarshal(bal["used"], &usedRows) != nil || len(usedRows) != 0 {
			t.Fatalf("%s closing delivered to balances: %s", state, bal)
		}
		hist := chatarraObject(t, f.serve(t, f.request(1, http.MethodGet, "/api/chatarra/ingresos", "")), 200)
		var rows []map[string]json.RawMessage
		if json.Unmarshal(hist["ingresos"], &rows) != nil || len(rows) != 0 {
			t.Fatalf("%s closing delivered to ingresos: %s", state, hist)
		}
	}
	checkEmpty("open")
	if _, err := f.p.Exec(f.ctx, `INSERT INTO closing_proposals(closing_id,round,proposed_payload,
 proposed_by_account_id) VALUES($1,1,'{"fund":"0.00"}'::jsonb,1)`, closing); err != nil {
		t.Fatal(err)
	}
	if _, err := f.p.Exec(f.ctx, `UPDATE branch_closings SET status='proposed',counted_cash=0.00,
 contributed_cash=0.00,closing_cash=0.00 WHERE id=$1`, closing); err != nil {
		t.Fatal(err)
	}
	checkEmpty("proposed")
	if _, err := f.p.Exec(f.ctx, `UPDATE closing_proposals SET decision='rejected',
 decision_reason='se corrige',decided_by_account_id=2 WHERE closing_id=$1`, closing); err != nil {
		t.Fatal(err)
	}
	if _, err := f.p.Exec(f.ctx, `UPDATE branch_closings SET status='rejected' WHERE id=$1`, closing); err != nil {
		t.Fatal(err)
	}
	checkEmpty("rejected")
	if _, err := f.p.Exec(f.ctx, `INSERT INTO closing_proposals(closing_id,round,proposed_payload,
 proposed_by_account_id) VALUES($1,2,'{"fund":"0.00"}'::jsonb,1)`, closing); err != nil {
		t.Fatal(err)
	}
	if _, err := f.p.Exec(f.ctx, `UPDATE branch_closings SET status='proposed' WHERE id=$1`, closing); err != nil {
		t.Fatal(err)
	}
	if _, err := f.p.Exec(f.ctx, `UPDATE closing_proposals SET decision='accepted',
 decided_by_account_id=2 WHERE closing_id=$1 AND round=2`, closing); err != nil {
		t.Fatal(err)
	}
	if _, err := f.p.Exec(f.ctx, `UPDATE branch_closings SET status='closed' WHERE id=$1`, closing); err != nil {
		t.Fatal(err)
	}

	// The closed settlement is now the warehouse's balance and its ingreso.
	w = f.serve(t, f.request(1, http.MethodGet, "/api/chatarra/balances?page=1&page_size=25", ""))
	body = chatarraObject(t, w, 200)
	if json.Unmarshal(body["scrap"], &scrap) != nil || len(scrap) != 4 ||
		json.Unmarshal(body["used"], &used) != nil || len(used) != 1 {
		t.Fatalf("closed balances = %s", w.Body.String())
	}
	if chatarraString(t, scrap[0], "material") != "Cobre" ||
		chatarraString(t, scrap[0], "delivered") != "15.000" ||
		chatarraString(t, scrap[0], "sold") != "0.000" ||
		chatarraString(t, scrap[0], "available") != "15.000" ||
		chatarraString(t, scrap[2], "material") != "Plomo" ||
		chatarraString(t, scrap[2], "delivered") != "5.000" {
		t.Fatalf("scrap balance terms = %s", w.Body.String())
	}
	if chatarraString(t, used[0], "model") != "NS60ZL" ||
		chatarraString(t, used[0], "delivered") != "6" ||
		chatarraString(t, used[0], "factory_returns") != "0" ||
		chatarraString(t, used[0], "loans_returned") != "0" ||
		chatarraString(t, used[0], "loans_given") != "0" ||
		chatarraString(t, used[0], "sold") != "0" ||
		chatarraString(t, used[0], "available") != "6" {
		t.Fatalf("used balance terms = %s", w.Body.String())
	}
	var totalUsed int64
	if json.Unmarshal(body["total_used"], &totalUsed) != nil || totalUsed != 1 {
		t.Fatalf("total_used = %s", body["total_used"])
	}

	w = f.serve(t, f.request(1, http.MethodGet, "/api/chatarra/ingresos?page=1&page_size=25", ""))
	body = chatarraObject(t, w, 200)
	if json.Unmarshal(body["ingresos"], &ingresos) != nil || len(ingresos) != 1 {
		t.Fatalf("closed ingresos = %s", w.Body.String())
	}
	entry := ingresos[0]
	var closingID int64
	var branchID int64
	if json.Unmarshal(entry["closing_id"], &closingID) != nil || closingID != closing ||
		json.Unmarshal(entry["branch_location_id"], &branchID) != nil || branchID != 2 {
		t.Fatalf("ingreso header = %s", w.Body.String())
	}
	branchName := chatarraString(t, entry, "branch_name")
	if branchName == "" || chatarraString(t, entry, "cut_at") == "" ||
		chatarraString(t, entry, "closed_at") == "" {
		t.Fatalf("ingreso metadata = %s", w.Body.String())
	}
	var usedLines, scrapLines []map[string]json.RawMessage
	if json.Unmarshal(entry["used"], &usedLines) != nil || len(usedLines) != 1 ||
		chatarraString(t, usedLines[0], "model") != "NS60ZL" {
		t.Fatalf("ingreso used lines = %s", entry["used"])
	}
	var units int64
	if json.Unmarshal(usedLines[0]["units"], &units) != nil || units != 6 {
		t.Fatalf("ingreso used units = %s", usedLines[0]["units"])
	}
	if json.Unmarshal(entry["scrap"], &scrapLines) != nil || len(scrapLines) != 2 ||
		chatarraString(t, scrapLines[0], "material") != "Cobre" ||
		chatarraString(t, scrapLines[0], "kg") != "15.000" ||
		chatarraString(t, scrapLines[1], "material") != "Plomo" ||
		chatarraString(t, scrapLines[1], "kg") != "5.000" {
		t.Fatalf("ingreso scrap lines = %s", entry["scrap"])
	}
	// Search is a literal filter over the branch name or the closing identity.
	for name, query := range map[string]string{
		"branch":  "search=" + url.QueryEscape(branchName),
		"closing": "search=" + strconv.FormatInt(closing, 10),
		"nomatch": "search=no-existe",
		"lower":   "search=" + url.QueryEscape(strings.ToLower(branchName)),
	} {
		w = f.serve(t, f.request(1, http.MethodGet, "/api/chatarra/ingresos?page=1&page_size=25&"+query, ""))
		body = chatarraObject(t, w, 200)
		var rows []map[string]json.RawMessage
		if json.Unmarshal(body["ingresos"], &rows) != nil {
			t.Fatalf("ingreso search %s = %s", name, w.Body.String())
		}
		if name == "nomatch" && len(rows) != 0 || name != "nomatch" && len(rows) != 1 {
			t.Fatalf("ingreso search %s = %s", name, w.Body.String())
		}
	}
	// Search narrows the used balance page.
	w = f.serve(t, f.request(1, http.MethodGet, "/api/chatarra/balances?search=ns60&page=1&page_size=10", ""))
	body = chatarraObject(t, w, 200)
	if json.Unmarshal(body["used"], &used) != nil || len(used) != 1 {
		t.Fatalf("balance search matched = %s", w.Body.String())
	}
	w = f.serve(t, f.request(1, http.MethodGet, "/api/chatarra/balances?search=ZZZ", ""))
	body = chatarraObject(t, w, 200)
	if json.Unmarshal(body["used"], &used) != nil || len(used) != 0 {
		t.Fatalf("balance search no match = %s", w.Body.String())
	}

	// Strict framing and the warehouse gate.
	for _, path := range []string{
		"/api/chatarra/balances?page=1&page_size=15",
		"/api/chatarra/balances?unknown=1",
		"/api/chatarra/balances?",
		"/api/chatarra/ingresos?page=01",
		"/api/chatarra/ingresos?",
	} {
		f.rejected(t, f.request(1, http.MethodGet, path, ""), 400, "invalid_request")
	}
	for _, path := range []string{"/api/chatarra/balances", "/api/chatarra/ingresos", "/api/chatarra/sales"} {
		f.rejected(t, f.request(2, http.MethodGet, path, ""), 403, "forbidden")
		f.rejected(t, f.request(0, http.MethodGet, path, ""), 401, "unauthenticated")
	}
	for name, tc := range map[string]struct{ method, path, allow string }{
		"balances_post": {http.MethodPost, "/api/chatarra/balances", "GET"},
		"ingresos_post": {http.MethodPost, "/api/chatarra/ingresos", "GET"},
		"sales_put":     {http.MethodPut, "/api/chatarra/sales", "GET, POST"},
		"unknown_below": {http.MethodGet, "/api/chatarra/unknown", ""},
	} {
		w := f.serve(t, f.request(1, tc.method, tc.path, ""))
		if tc.allow == "" {
			expectTransferError(t, w, 404, "not_found")
			continue
		}
		expectTransferError(t, w, 405, "method_not_allowed")
		if got := w.Header().Get("Allow"); got != tc.allow {
			t.Fatalf("%s must advertise %q, got %q", name, tc.allow, got)
		}
	}
}

// TestChatarraSalesCorrectionsAndUsedStock proves the sale document over HTTP: S6's
// numbers and CH series, mixed lines and rounding, idempotent replay and retry conflict,
// overselling refused with its key, the negative counter-document, once-only correction,
// immutability, warehouse gate and the used pool behind GET /api/warranty-cases/used-stock.
func TestChatarraSalesCorrectionsAndUsedStock(t *testing.T) {
	f := chatarraHTTPFixtureNew(t)
	f.closing(t, "closed", map[string]string{"NS60ZL": "6"},
		map[int]string{1: "15.000", 3: "5.000"})
	buyer := f.buyer(t, "Recicladora del Sur")

	saleBody := func(key string) string {
		return `{"operation_key":` + quote(key) + `,"buyer_id":` + strconv.FormatInt(buyer, 10) +
			`,"scrap_lines":[{"material_id":1,"kg":"12.500","price_per_kg":"1200.00"},` +
			`{"material_id":3,"kg":"3.000","price_per_kg":"900.00"}]}`
	}
	w := f.serve(t, f.request(1, http.MethodPost, "/api/chatarra/sales", saleBody("http-chatarra-sale-0001")))
	record := chatarraObject(t, w, 201)
	saleID := chatarraID(t, record)
	if chatarraString(t, record, "number") != "CH-000001" ||
		chatarraString(t, record, "buyer_name") != "Recicladora del Sur" ||
		chatarraString(t, record, "total") != "17700.00" ||
		chatarraString(t, record, "issued_at") == "" ||
		string(record["reverses_sale_id"]) != "null" ||
		string(record["corrected_by"]) != "null" {
		t.Fatalf("S6 sale response = %s", w.Body.String())
	}
	var saleScrap []map[string]json.RawMessage
	if json.Unmarshal(record["scrap_lines"], &saleScrap) != nil || len(saleScrap) != 2 ||
		chatarraString(t, saleScrap[0], "material") != "Cobre" ||
		chatarraString(t, saleScrap[0], "kg") != "12.500" ||
		chatarraString(t, saleScrap[0], "price_per_kg") != "1200.00" ||
		chatarraString(t, saleScrap[0], "amount") != "15000.00" ||
		chatarraString(t, saleScrap[1], "material") != "Plomo" ||
		chatarraString(t, saleScrap[1], "amount") != "2700.00" {
		t.Fatalf("S6 sale lines = %s", record["scrap_lines"])
	}
	var saleUsed []map[string]json.RawMessage
	if json.Unmarshal(record["used_lines"], &saleUsed) != nil || saleUsed == nil || len(saleUsed) != 0 {
		t.Fatalf("a scrap-only sale publishes used_lines as an empty array: %s", record["used_lines"])
	}

	// Exact replay answers 200 with the persisted document; a different payload under
	// the same key is retry_conflict and writes nothing.
	firstSnapshot := f.snapshot(t)
	w = f.serve(t, f.request(1, http.MethodPost, "/api/chatarra/sales", saleBody("http-chatarra-sale-0001")))
	replay := chatarraObject(t, w, 200)
	if chatarraID(t, replay) != saleID || chatarraString(t, replay, "number") != "CH-000001" {
		t.Fatalf("exact replay = %s", w.Body.String())
	}
	if f.snapshot(t) != firstSnapshot {
		t.Fatal("an exact replay changed stored state")
	}
	changed := strings.Replace(saleBody("http-chatarra-sale-0001"), "3.000", "3.001", 1)
	f.rejected(t, f.request(1, http.MethodPost, "/api/chatarra/sales", changed), 409, "retry_conflict")

	// Overselling scrap or used answers 409 insufficient_stock naming the key and writes nothing.
	overScrap := `{"operation_key":"http-chatarra-over-0001","buyer_id":` + strconv.FormatInt(buyer, 10) +
		`,"scrap_lines":[{"material_id":1,"kg":"3.000","price_per_kg":"1200.00"}]}`
	before := f.snapshot(t)
	w = f.serve(t, f.request(1, http.MethodPost, "/api/chatarra/sales", overScrap))
	if w.Code != http.StatusConflict || w.Body.String() != `{"error":"insufficient_stock","material_id":1}`+"\n" {
		t.Fatalf("overselling scrap = %d %s", w.Code, w.Body.String())
	}
	if f.snapshot(t) != before {
		t.Fatal("a refused scrap sale changed stored state")
	}
	overUsed := `{"operation_key":"http-chatarra-over-0002","buyer_id":` + strconv.FormatInt(buyer, 10) +
		`,"used_lines":[{"model":"NS60ZL","units":7,"price_per_unit":"8000.00"}]}`
	w = f.serve(t, f.request(1, http.MethodPost, "/api/chatarra/sales", overUsed))
	if w.Code != http.StatusConflict || w.Body.String() != `{"error":"insufficient_stock","model":"NS60ZL"}`+"\n" {
		t.Fatalf("overselling used = %d %s", w.Code, w.Body.String())
	}
	if f.snapshot(t) != before {
		t.Fatal("a refused used sale changed stored state")
	}

	// Mixed document CH-000002: a scrap line rounding half up and a used line.
	mixed := `{"operation_key":"http-chatarra-sale-0002","buyer_id":` + strconv.FormatInt(buyer, 10) +
		`,"scrap_lines":[{"material_id":1,"kg":"2.500","price_per_kg":"1.01"}],` +
		`"used_lines":[{"model":" ns60zl ","units":4,"price_per_unit":"8000.00"}]}`
	w = f.serve(t, f.request(1, http.MethodPost, "/api/chatarra/sales", mixed))
	record = chatarraObject(t, w, 201)
	if chatarraString(t, record, "number") != "CH-000002" ||
		chatarraString(t, record, "total") != "32002.53" {
		t.Fatalf("mixed sale = %s", w.Body.String())
	}
	if json.Unmarshal(record["scrap_lines"], &saleScrap) != nil || len(saleScrap) != 1 ||
		chatarraString(t, saleScrap[0], "amount") != "2.53" {
		t.Fatalf("mixed scrap rounding = %s", record["scrap_lines"])
	}
	if json.Unmarshal(record["used_lines"], &saleUsed) != nil || len(saleUsed) != 1 ||
		chatarraString(t, saleUsed[0], "model") != "NS60ZL" ||
		chatarraString(t, saleUsed[0], "price_per_unit") != "8000.00" ||
		chatarraString(t, saleUsed[0], "amount") != "32000.00" {
		t.Fatalf("mixed used line = %s", record["used_lines"])
	}

	// Balances follow the sales.
	w = f.serve(t, f.request(1, http.MethodGet, "/api/chatarra/balances", ""))
	balances := chatarraObject(t, w, 200)
	var balanceScrap, balanceUsed []map[string]json.RawMessage
	if json.Unmarshal(balances["scrap"], &balanceScrap) != nil ||
		chatarraString(t, balanceScrap[0], "sold") != "15.000" ||
		chatarraString(t, balanceScrap[0], "available") != "0.000" ||
		json.Unmarshal(balances["used"], &balanceUsed) != nil || len(balanceUsed) != 1 ||
		chatarraString(t, balanceUsed[0], "sold") != "4" ||
		chatarraString(t, balanceUsed[0], "available") != "2" {
		t.Fatalf("post-sale balances = %s", w.Body.String())
	}
	// GET /api/warranty-cases/used-stock keeps its exact published columns after the sale
	// and publishes the same available number.
	w = f.serve(t, f.request(1, http.MethodGet, "/api/warranty-cases/used-stock", ""))
	usedStock := chatarraObject(t, w, 200)
	var stockRows []map[string]json.RawMessage
	if json.Unmarshal(usedStock["stock"], &stockRows) != nil {
		t.Fatalf("used-stock response = %s", w.Body.String())
	}
	found := false
	for _, row := range stockRows {
		var location int64
		if json.Unmarshal(row["location_id"], &location) != nil || location != 1 {
			continue
		}
		if chatarraString(t, row, "model") != "NS60ZL" ||
			chatarraString(t, row, "available") != "2" ||
			chatarraString(t, row, "delivered") != "6" {
			t.Fatalf("warehouse used-stock row = %v", row)
		}
		if _, exists := row["sold"]; exists {
			t.Fatalf("used-stock keeps its published shape without a sold field: %v", row)
		}
		if len(row) != 8 {
			t.Fatalf("used-stock published columns changed: %v", row)
		}
		found = true
	}
	if !found {
		t.Fatalf("warehouse used-stock row not found: %s", w.Body.String())
	}

	// History and detail.
	w = f.serve(t, f.request(1, http.MethodGet, "/api/chatarra/sales?page=1&page_size=25", ""))
	sales := chatarraObject(t, w, 200)
	var summaries []map[string]json.RawMessage
	if json.Unmarshal(sales["sales"], &summaries) != nil || len(summaries) != 2 {
		t.Fatalf("sales history = %s", w.Body.String())
	}
	if chatarraString(t, summaries[0], "number") != "CH-000002" ||
		chatarraString(t, summaries[0], "buyer_name") != "Recicladora del Sur" ||
		chatarraString(t, summaries[0], "total") != "32002.53" ||
		chatarraString(t, summaries[0], "issued_at") == "" {
		t.Fatalf("newest sale summary = %v", summaries[0])
	}
	w = f.serve(t, f.request(1, http.MethodGet, "/api/chatarra/sales/"+strconv.FormatInt(saleID, 10), ""))
	detail := chatarraObject(t, w, 200)
	if chatarraID(t, detail) != saleID || chatarraString(t, detail, "number") != "CH-000001" {
		t.Fatalf("sale detail = %s", w.Body.String())
	}

	// The counter-document negates both the amount and the lines, states its motive and
	// is emitted once per sale; a client cannot state lines or amounts.
	corrBody := `{"operation_key":"http-chatarra-corr-0001","motive":"  se cargó de más  "}`
	w = f.serve(t, f.request(1, http.MethodPost,
		"/api/chatarra/sales/"+strconv.FormatInt(saleID, 10)+"/corrections", corrBody))
	corr := chatarraObject(t, w, 201)
	corrID := chatarraID(t, corr)
	if chatarraString(t, corr, "number") != "CH-000001-C" ||
		chatarraString(t, corr, "total") != "-17700.00" ||
		chatarraString(t, corr, "motive") != "se cargó de más" ||
		chatarraString(t, corr, "buyer_name") != "Recicladora del Sur" {
		t.Fatalf("counter-document = %s", w.Body.String())
	}
	var corrLines []map[string]json.RawMessage
	if json.Unmarshal(corr["scrap_lines"], &corrLines) != nil || len(corrLines) != 2 ||
		chatarraString(t, corrLines[0], "kg") != "-12.500" ||
		chatarraString(t, corrLines[0], "amount") != "-15000.00" ||
		chatarraString(t, corrLines[1], "amount") != "-2700.00" {
		t.Fatalf("counter lines = %s", corr["scrap_lines"])
	}
	before = f.snapshot(t)
	w = f.serve(t, f.request(1, http.MethodPost,
		"/api/chatarra/sales/"+strconv.FormatInt(saleID, 10)+"/corrections", corrBody))
	replayCorr := chatarraObject(t, w, 200)
	if chatarraID(t, replayCorr) != corrID || chatarraString(t, replayCorr, "number") != "CH-000001-C" {
		t.Fatalf("correction replay = %s", w.Body.String())
	}
	if f.snapshot(t) != before {
		t.Fatal("correction replay changed stored state")
	}
	changedCorr := strings.Replace(corrBody, "se cargó de más", "otro motivo", 1)
	f.rejected(t, f.request(1, http.MethodPost,
		"/api/chatarra/sales/"+strconv.FormatInt(saleID, 10)+"/corrections", changedCorr), 409, "retry_conflict")
	secondCorr := `{"operation_key":"http-chatarra-corr-0002","motive":"otra corrección"}`
	f.rejected(t, f.request(1, http.MethodPost,
		"/api/chatarra/sales/"+strconv.FormatInt(saleID, 10)+"/corrections", secondCorr), 409, "already_corrected")
	withLines := `{"operation_key":"http-chatarra-corr-0003","motive":"con líneas","scrap_lines":[]}`
	f.rejected(t, f.request(1, http.MethodPost,
		"/api/chatarra/sales/"+strconv.FormatInt(saleID, 10)+"/corrections", withLines), 400, "invalid_request")

	// The original reports its correction, and the correction is never itself corrected.
	w = f.serve(t, f.request(1, http.MethodGet, "/api/chatarra/sales/"+strconv.FormatInt(saleID, 10), ""))
	detail = chatarraObject(t, w, 200)
	var correctedBy int64
	if json.Unmarshal(detail["corrected_by"], &correctedBy) != nil || correctedBy != corrID {
		t.Fatalf("corrected sale detail = %s", w.Body.String())
	}
	w = f.serve(t, f.request(1, http.MethodGet, "/api/chatarra/sales/"+strconv.FormatInt(corrID, 10), ""))
	corrDetail := chatarraObject(t, w, 200)
	if chatarraString(t, corrDetail, "number") != "CH-000001-C" ||
		string(corrDetail["corrected_by"]) != "null" {
		t.Fatalf("counter detail = %s", w.Body.String())
	}
	f.rejected(t, f.request(1, http.MethodPost,
		"/api/chatarra/sales/"+strconv.FormatInt(corrID, 10)+"/corrections",
		`{"operation_key":"http-chatarra-corr-0004","motive":"revertir el contradoc"}`),
		409, "already_corrected")

	// Correct the mixed sale as well: it restores scrap and used stock together.
	mixedID := chatarraID(t, summaries[0])
	corrMixed := `{"operation_key":"http-chatarra-corr-0005","motive":"se cargaron 4 usadas y cobre de más"}`
	w = f.serve(t, f.request(1, http.MethodPost,
		"/api/chatarra/sales/"+strconv.FormatInt(mixedID, 10)+"/corrections", corrMixed))
	corr2 := chatarraObject(t, w, 201)
	if chatarraString(t, corr2, "number") != "CH-000002-C" ||
		chatarraString(t, corr2, "total") != "-32002.53" {
		t.Fatalf("mixed counter-document = %s", w.Body.String())
	}
	if json.Unmarshal(corr2["used_lines"], &saleUsed) != nil || len(saleUsed) != 1 ||
		chatarraString(t, saleUsed[0], "model") != "NS60ZL" ||
		chatarraString(t, saleUsed[0], "amount") != "-32000.00" {
		t.Fatalf("mixed counter used line = %s", corr2["used_lines"])
	}
	if json.Unmarshal(corr2["scrap_lines"], &corrLines) != nil || len(corrLines) != 1 ||
		chatarraString(t, corrLines[0], "kg") != "-2.500" ||
		chatarraString(t, corrLines[0], "amount") != "-2.53" {
		t.Fatalf("mixed counter scrap line = %s", corr2["scrap_lines"])
	}

	w = f.serve(t, f.request(1, http.MethodGet, "/api/chatarra/balances", ""))
	balances = chatarraObject(t, w, 200)
	if json.Unmarshal(balances["scrap"], &balanceScrap) != nil ||
		chatarraString(t, balanceScrap[0], "sold") != "0.000" ||
		chatarraString(t, balanceScrap[0], "available") != "15.000" ||
		chatarraString(t, balanceScrap[2], "sold") != "0.000" ||
		chatarraString(t, balanceScrap[2], "available") != "5.000" ||
		json.Unmarshal(balances["used"], &balanceUsed) != nil ||
		chatarraString(t, balanceUsed[0], "sold") != "0" ||
		chatarraString(t, balanceUsed[0], "available") != "6" {
		t.Fatalf("post-correction balances = %s", w.Body.String())
	}
	w = f.serve(t, f.request(1, http.MethodGet, "/api/warranty-cases/used-stock", ""))
	usedStock = chatarraObject(t, w, 200)
	if json.Unmarshal(usedStock["stock"], &stockRows) != nil {
		t.Fatal("used-stock after correction")
	}
	for _, row := range stockRows {
		var location int64
		if json.Unmarshal(row["location_id"], &location) == nil && location == 1 &&
			chatarraString(t, row, "model") == "NS60ZL" &&
			chatarraString(t, row, "available") != "6" {
			t.Fatalf("the correction restored used-stock available to 6: %v", row)
		}
	}

	// No update or delete route exists for a sale; only the detail is read and the
	// correction collection posts.
	for name, tc := range map[string]struct{ method, path, allow string }{
		"sale_get":    {http.MethodPut, "/api/chatarra/sales/" + strconv.FormatInt(saleID, 10), "GET"},
		"sale_delete": {http.MethodDelete, "/api/chatarra/sales/" + strconv.FormatInt(saleID, 10), "GET"},
		"corr_get":    {http.MethodGet, "/api/chatarra/sales/" + strconv.FormatInt(saleID, 10) + "/corrections", "POST"},
		"corr_delete": {http.MethodDelete, "/api/chatarra/sales/" + strconv.FormatInt(saleID, 10) + "/corrections", "POST"},
	} {
		w := f.serve(t, f.request(1, tc.method, tc.path, ""))
		expectTransferError(t, w, 405, "method_not_allowed")
		if got := w.Header().Get("Allow"); got != tc.allow {
			t.Fatalf("%s must advertise %q, got %q", name, tc.allow, got)
		}
	}

	// Authority and strict validation across the sale routes.
	for name, r := range map[string]*http.Request{
		"branch_issue":   f.request(2, http.MethodPost, "/api/chatarra/sales", saleBody("http-chatarra-branch-01")),
		"branch_detail":  f.request(2, http.MethodGet, "/api/chatarra/sales/"+strconv.FormatInt(saleID, 10), ""),
		"branch_correct": f.request(2, http.MethodPost, "/api/chatarra/sales/"+strconv.FormatInt(saleID, 10)+"/corrections", corrBody),
		"branch_method":  f.request(2, http.MethodDelete, "/api/chatarra/sales", ""),
		"branch_malform": f.request(2, http.MethodPost, "/api/chatarra/sales", `{"operation_key":`),
	} {
		w := f.serve(t, r)
		if w.Code != 403 {
			t.Fatalf("%s must refuse a branch: %d %s", name, w.Code, w.Body.String())
		}
		expectTransferError(t, w, 403, "forbidden")
	}
	for _, target := range []string{"/api/chatarra/sales", "/api/chatarra/sales/1",
		"/api/chatarra/sales/1/corrections"} {
		f.rejected(t, f.request(0, http.MethodGet, target, ""), 401, "unauthenticated")
	}
	badBodies := map[string]string{
		"malformed":       `{"operation_key":`,
		"unknown_key":     `{"operation_key":"http-chatarra-bad-00001","buyer_id":1,"total":"1.00","scrap_lines":[]}`,
		"no_lines":        `{"operation_key":"http-chatarra-bad-00002","buyer_id":1}`,
		"bad_key":         `{"operation_key":"short","buyer_id":1,"used_lines":[{"model":"NS60ZL","units":1,"price_per_unit":"8000.00"}]}`,
		"bad_buyer":       `{"operation_key":"http-chatarra-bad-00003","buyer_id":999,"scrap_lines":[{"material_id":1,"kg":"1.000","price_per_kg":"1200.00"}]}`,
		"bad_kg":          `{"operation_key":"http-chatarra-bad-00004","buyer_id":1,"scrap_lines":[{"material_id":1,"kg":"1.0000","price_per_kg":"1200.00"}]}`,
		"bad_units":       `{"operation_key":"http-chatarra-bad-00005","buyer_id":1,"used_lines":[{"model":"NS60ZL","units":0,"price_per_unit":"8000.00"}]}`,
		"duplicate_model": `{"operation_key":"http-chatarra-bad-00006","buyer_id":1,"used_lines":[{"model":"NS60ZL","units":1,"price_per_unit":"8000.00"},{"model":"NS60ZL","units":1,"price_per_unit":"8000.00"}]}`,
		"number_kg":       `{"operation_key":"http-chatarra-bad-00007","buyer_id":1,"scrap_lines":[{"material_id":1,"kg":1.5,"price_per_kg":"1200.00"}]}`,
	}
	for name, body := range badBodies {
		// Keep the buyer identity real in the bodies that name one; 1 is the created buyer.
		f.rejected(t, f.request(1, http.MethodPost, "/api/chatarra/sales", body), 400, "invalid_request")
		if name == "bad_key" {
			t.Logf("bad_key refused")
		}
	}
	f.rejected(t, f.request(1, http.MethodPost, "/api/chatarra/sales?x=1", saleBody("http-chatarra-query-001")), 400, "invalid_request")
	f.rejected(t, f.request(1, http.MethodGet, "/api/chatarra/sales?page_size=15", ""), 400, "invalid_request")
	f.rejected(t, f.request(1, http.MethodGet, "/api/chatarra/sales/01", ""), 400, "invalid_request")
	f.rejected(t, f.request(1, http.MethodGet, "/api/chatarra/sales/9999", ""), 404, "not_found")
	f.rejected(t, f.request(1, http.MethodPost, "/api/chatarra/sales/9999/corrections",
		`{"operation_key":"http-chatarra-nf-000001","motive":"no existe"}`), 404, "not_found")
	f.rejected(t, f.request(1, http.MethodPost, "/api/chatarra/sales/"+strconv.FormatInt(saleID, 10)+"/corrections",
		`{"operation_key":"http-chatarra-bad-00008","motive":"   "}`), 400, "invalid_request")
	for name, mutate := range map[string]func(*http.Request){
		"no_csrf":      func(r *http.Request) { r.Header.Del("X-CSRF-Token") },
		"wrong_origin": func(r *http.Request) { r.Header.Set("Origin", "https://elsewhere.example") },
		"cross_site":   func(r *http.Request) { r.Header.Set("Sec-Fetch-Site", "cross-site") },
	} {
		r := f.request(1, http.MethodPost, "/api/chatarra/sales", saleBody("http-chatarra-guard-0001"))
		mutate(r)
		f.rejected(t, r, 403, "forbidden")
		if name == "" {
			t.Fatal("unnamed guard")
		}
	}
	// The full chatarra constructor owns the whole prefix; paths outside it forward.
	for _, target := range []string{"/api/inventory", "/api/warranty-cases/used-stock", "/api/catalog/prices"} {
		w := httptest.NewRecorder()
		f.handler.ServeHTTP(w, f.request(1, http.MethodGet, target, ""))
		if w.Code == http.StatusTeapot && target != "/api/inventory" && target != "/api/catalog/prices" {
			t.Fatalf("%s must be served or refused by its own contract: %d %s", target, w.Code, w.Body.String())
		}
	}
	// Ambiguous chatarra paths are refused before any cleanup or redirect.
	for _, target := range []string{"/api/chatarra/", "/api/chatarra//sales", "/api/chatarra/sales/../sales",
		"/api/chatarra/sales/./1", "/api/chatarra/sales%2f1", "/api/chatarra/%73ales"} {
		f.rejected(t, f.request(1, http.MethodGet, target, ""), 404, "not_found")
	}
}
