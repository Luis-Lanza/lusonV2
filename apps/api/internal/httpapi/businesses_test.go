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

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/auth"
	"luson/api/internal/bootstrap"
	"luson/api/internal/config"
	"luson/api/internal/inventory"
	"luson/api/internal/stockadjustments"
	"luson/api/internal/stockentries"
	"luson/api/internal/testpg"
	"luson/api/internal/transfers"
	"luson/api/internal/wholesale"
)

// businessHTTPFixture mounts the business registry over an isolated database with the
// three provisioned accounts, so the real session authority, the real store and the
// frozen wire shapes are exercised together.
type businessHTTPFixture struct {
	ctx     context.Context
	p       *pgxpool.Pool
	cfg     config.Auth
	tokens  []string
	handler http.Handler
}

func businessesFixture(t *testing.T) *businessHTTPFixture {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	t.Cleanup(cancel)
	p := testpg.Open(t)
	if bootstrap.Initialize(ctx, p, config.LocalTrial) != nil {
		t.Fatal("business HTTP fixture initialization failed")
	}
	credentials := make([]bootstrap.Credentials, 3)
	for i := range credentials {
		credentials[i] = bootstrap.Credentials{Username: "u" + testpg.Random(t)[:20], Password: testpg.Random(t)}
	}
	if bootstrap.Provision(ctx, p, credentials) != nil {
		t.Fatal("business HTTP provisioning failed")
	}
	// These fixtures model operators who completed their initial password change.
	if _, err := p.Exec(ctx, `UPDATE auth_accounts SET must_change_password=false`); err != nil {
		t.Fatal("business HTTP operational fixture setup failed")
	}
	service, err := auth.New(p, nil)
	if err != nil {
		t.Fatal("business HTTP auth fixture failed")
	}
	f := &businessHTTPFixture{ctx: ctx, p: p, cfg: transferConfig(t), tokens: make([]string, 3)}
	for i, c := range credentials {
		_, token, err := service.Login(ctx, c.Username, c.Password, fmt.Sprintf("127.0.0.%d", i+1), "")
		if err != nil {
			t.Fatal("business HTTP login failed")
		}
		f.tokens[i] = token
	}
	base := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusTeapot)
		_, _ = w.Write([]byte("base"))
	})
	f.handler, err = NewWithBusinesses(base, service, f.cfg, wholesale.New(p))
	if err != nil {
		t.Fatal("business HTTP constructor failed")
	}
	return f
}

// request is one request of this contract with the exact framing GuardMutation admits:
// the session cookie, the same origin, the same-origin fetch metadata and the CSRF
// token derived from the session.
func (f *businessHTTPFixture) request(actor int, verb, path, body string) *http.Request {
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

func (f *businessHTTPFixture) serve(t *testing.T, r *http.Request) *httptest.ResponseRecorder {
	t.Helper()
	w := httptest.NewRecorder()
	f.handler.ServeHTTP(w, r)
	if w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatal("business security headers changed")
	}
	return w
}

// snapshot captures the only table this slice writes, so a refused request is proven to
// leave nothing behind.
func (f *businessHTTPFixture) snapshot(t *testing.T) string {
	t.Helper()
	var data string
	if err := f.p.QueryRow(f.ctx, `SELECT coalesce(jsonb_agg(to_jsonb(b) ORDER BY b.id),'[]'::jsonb)::text
 FROM businesses b`).Scan(&data); err != nil {
		t.Fatal("business snapshot failed")
	}
	return data
}

// balance is the balance the database's own view reports, read straight from the
// database and never from the store's answer.
func (f *businessHTTPFixture) balance(t *testing.T, id int64) string {
	t.Helper()
	var balance string
	if err := f.p.QueryRow(f.ctx, `SELECT balance::text FROM business_balances WHERE business_id=$1`,
		id).Scan(&balance); err != nil {
		t.Fatal("business balance read failed")
	}
	return balance
}

// rejected proves a refused request answered the frozen error and stored nothing.
func (f *businessHTTPFixture) rejected(t *testing.T, r *http.Request, status int, code string) {
	t.Helper()
	before := f.snapshot(t)
	w := f.serve(t, r)
	expectTransferError(t, w, status, code)
	if f.snapshot(t) != before {
		t.Fatalf("%s %s changed stored state", r.Method, r.URL.Path)
	}
}

// created is one business creation through the contract, returning the allocated
// identity.
func (f *businessHTTPFixture) created(t *testing.T, name, phone, document, address string) int64 {
	t.Helper()
	body := `{"name":` + quote(name) + `,"phone":` + quote(phone) + `,"document":` +
		quote(document) + `,"address":` + quote(address) + `}`
	w := f.serve(t, f.request(1, http.MethodPost, businessRoutePath, body))
	record := businessRecordBody(t, w, http.StatusCreated)
	var id int64
	if json.Unmarshal(record["id"], &id) != nil || id < 1 {
		t.Fatalf("create %q answered %q", name, w.Body.String())
	}
	return id
}

// seedWholesaleSale writes one issued wholesale sale of the warehouse directly, so the
// registry is exercised against the schema's own account instead of a second copy of the
// money. The preloaded battery of entry 1 holds warehouse stock.
func (f *businessHTTPFixture) seedWholesaleSale(t *testing.T, businessID, quantity int64) int64 {
	t.Helper()
	if _, err := f.p.Exec(f.ctx, `INSERT INTO wholesale_prices(catalog_entry_id,price,updated_by_account_id)
 VALUES(1,5000.00,1) ON CONFLICT (catalog_entry_id) DO NOTHING`); err != nil {
		t.Fatal("wholesale price fixture setup failed")
	}
	total := strconv.FormatInt(quantity*5000, 10) + ".00"
	tx, err := f.p.BeginTx(f.ctx, pgx.TxOptions{})
	if err != nil {
		t.Fatal("sale fixture transaction failed")
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	var sale int64
	if err = tx.QueryRow(f.ctx, `INSERT INTO wholesale_sales(business_id,total,collected_at_issue,issued_by_account_id)
 VALUES($1,$2::numeric,0.00,1) RETURNING id`, businessID, total).Scan(&sale); err != nil {
		t.Fatal("sale fixture header failed")
	}
	if _, err = tx.Exec(f.ctx, `INSERT INTO wholesale_sale_lines(sale_id,variant_id,quantity)
 VALUES($1,1,$2)`, sale, quantity); err != nil {
		t.Fatal("sale fixture line failed")
	}
	if err = tx.Commit(f.ctx); err != nil {
		t.Fatal("sale fixture commit failed")
	}
	return sale
}

// businessWire admits only the frozen record shape: eight keys, canonical money for the
// balance and a retirement marker that is either a null or an RFC3339 instant in UTC.
func businessWire(t *testing.T, raw []byte) map[string]json.RawMessage {
	t.Helper()
	var record map[string]json.RawMessage
	if json.Unmarshal(raw, &record) != nil || len(record) != 8 {
		t.Fatalf("business whitelist changed: %s", raw)
	}
	for _, key := range []string{"id", "name", "phone", "document", "address", "retired",
		"retired_at", "balance"} {
		if _, ok := record[key]; !ok {
			t.Fatalf("business whitelist incomplete: %s", key)
		}
	}
	// The balance is canonical money text, never a JSON number and never a float.
	if !regexp.MustCompile(`^"[0-9]+\.[0-9]{2}"$`).MatchString(string(record["balance"])) {
		t.Fatalf("the balance must be canonical money text: %s", record["balance"])
	}
	if at := string(record["retired_at"]); at != "null" &&
		!regexp.MustCompile(`^"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z"$`).
			MatchString(at) {
		t.Fatalf("retired_at must be RFC3339 in UTC or null: %s", at)
	}
	return record
}

func businessRecordBody(t *testing.T, w *httptest.ResponseRecorder, status int) map[string]json.RawMessage {
	t.Helper()
	if w.Code != status || w.Header().Get("Content-Type") != "application/json" {
		t.Fatalf("business response mismatch: status=%d body=%s", w.Code, w.Body.String())
	}
	return businessWire(t, w.Body.Bytes())
}

// businessPageBody admits only the frozen page shape: four keys and every row of the
// record shape.
func businessPageBody(t *testing.T, w *httptest.ResponseRecorder) ([]map[string]json.RawMessage, int, int, int64) {
	t.Helper()
	if w.Code != http.StatusOK || w.Header().Get("Content-Type") != "application/json" {
		t.Fatalf("business page mismatch: status=%d body=%s", w.Code, w.Body.String())
	}
	var top map[string]json.RawMessage
	if json.Unmarshal(w.Body.Bytes(), &top) != nil || len(top) != 4 {
		t.Fatalf("business page whitelist changed: %s", w.Body.String())
	}
	for _, key := range []string{"businesses", "page", "page_size", "total_businesses"} {
		if _, ok := top[key]; !ok {
			t.Fatalf("business page whitelist incomplete: %s", key)
		}
	}
	var rows []json.RawMessage
	if json.Unmarshal(top["businesses"], &rows) != nil || rows == nil {
		t.Fatal("businesses are not an array")
	}
	records := make([]map[string]json.RawMessage, 0, len(rows))
	for _, raw := range rows {
		records = append(records, businessWire(t, raw))
	}
	var page, pageSize int
	var total int64
	if json.Unmarshal(top["page"], &page) != nil || json.Unmarshal(top["page_size"], &pageSize) != nil ||
		json.Unmarshal(top["total_businesses"], &total) != nil {
		t.Fatal("business page is not decodable")
	}
	return records, page, pageSize, total
}

// businessJSON is the frozen record as this contract writes it.
func businessJSON(id int64, name, phone, document, address string, retired bool, retiredAt, balance string) string {
	return fmt.Sprintf(`{"id":%d,"name":%s,"phone":%s,"document":%s,"address":%s,`+
		`"retired":%t,"retired_at":%s,"balance":%q}`, id, quote(name), quote(phone), quote(document),
		quote(address), retired, retiredAt, balance)
}

func businessPageJSON(rows string, page, pageSize int, total int64) string {
	return fmt.Sprintf(`{"businesses":[%s],"page":%d,"page_size":%d,"total_businesses":%d}`,
		rows, page, pageSize, total)
}

// TestBusinessesRoutesShapes is the frozen contract of this slice: the record, the page,
// the edit and the retirement answer their exact shapes, and a retirement is a fact the
// record keeps instead of a row that disappears.
func TestBusinessesRoutesShapes(t *testing.T) {
	f := businessesFixture(t)
	norte := businessJSON(1, "Distribuidora Norte", "555-1234", "J-12345678-9", "Av. Principal 100",
		false, "null", "0.00")
	// The record is stored trimmed, because the columns refuse an untrimmed value.
	w := f.serve(t, f.request(1, http.MethodPost, businessRoutePath,
		`{"name":"  Distribuidora Norte  ","phone":" 555-1234 ","document":" J-12345678-9 ","address":" Av. Principal 100 "}`))
	if w.Code != http.StatusCreated || w.Body.String() != norte+"\n" {
		t.Fatalf("create answered %d %q, want 201 %q", w.Code, w.Body.String(), norte+"\n")
	}
	// The name is the one mandatory field: an absent optional field is its absence.
	solo := businessJSON(2, "Solo Nombre", "", "", "", false, "null", "0.00")
	w = f.serve(t, f.request(1, http.MethodPost, businessRoutePath, `{"name":"Solo Nombre"}`))
	if w.Code != http.StatusCreated || w.Body.String() != solo+"\n" {
		t.Fatalf("minimal create answered %d %q, want 201 %q", w.Code, w.Body.String(), solo+"\n")
	}
	// The list answers the active rows first, ordered by name ignoring case.
	w = f.serve(t, f.request(1, http.MethodGet, businessRoutePath, ""))
	if want := businessPageJSON(norte+","+solo, 1, 10, 2) + "\n"; w.Code != http.StatusOK || w.Body.String() != want {
		t.Fatalf("list answered %d %q, want 200 %q", w.Code, w.Body.String(), want)
	}
	// An edit states the whole record.
	edited := businessJSON(1, "Distribuidora Norte CA", "555-9999", "J-99999999-9",
		"Av. Principal 200", false, "null", "0.00")
	w = f.serve(t, f.request(1, http.MethodPatch, businessRoutePath+"/1",
		`{"name":"  Distribuidora Norte CA ","phone":"555-9999","document":"J-99999999-9","address":"Av. Principal 200"}`))
	if w.Code != http.StatusOK || w.Body.String() != edited+"\n" {
		t.Fatalf("edit answered %d %q, want 200 %q", w.Code, w.Body.String(), edited+"\n")
	}
	// An edit states only what it changes.
	partial := businessJSON(1, "Distribuidora Norte CA", "555-0000", "J-99999999-9",
		"Av. Principal 200", false, "null", "0.00")
	w = f.serve(t, f.request(1, http.MethodPatch, businessRoutePath+"/1", `{"phone":"555-0000"}`))
	if w.Code != http.StatusOK || w.Body.String() != partial+"\n" {
		t.Fatalf("partial edit answered %d %q, want 200 %q", w.Code, w.Body.String(), partial+"\n")
	}
	// The retirement answers the record it retired: the row stays, marked, with who and
	// when, and it is never a deletion.
	w = f.serve(t, f.request(1, http.MethodPost, businessRoutePath+"/1/retirement", ""))
	retired := businessRecordBody(t, w, http.StatusOK)
	var flag bool
	var at string
	if json.Unmarshal(retired["retired"], &flag) != nil || !flag ||
		json.Unmarshal(retired["retired_at"], &at) != nil || at == "" ||
		string(retired["name"]) != quote("Distribuidora Norte CA") ||
		string(retired["balance"]) != quote("0.00") {
		t.Fatalf("retirement answered %q", w.Body.String())
	}
	// Retirement is not deletion: the row is still there and the list still shows it,
	// after the active ones and marked.
	var rows int64
	var by int64
	if err := f.p.QueryRow(f.ctx, `SELECT count(*),coalesce(max(retired_by_account_id),0)
 FROM businesses WHERE id=1 AND retired_at IS NOT NULL`).Scan(&rows, &by); err != nil || rows != 1 || by != 1 {
		t.Fatalf("a retired business must keep its row: %d by %d (%v)", rows, by, err)
	}
	w = f.serve(t, f.request(1, http.MethodGet, businessRoutePath, ""))
	records, page, pageSize, total := businessPageBody(t, w)
	if page != 1 || pageSize != 10 || total != 2 || len(records) != 2 {
		t.Fatalf("the list must still describe the whole registry: %s", w.Body.String())
	}
	if string(records[0]["name"]) != quote("Solo Nombre") || string(records[1]["retired"]) != "true" ||
		string(records[1]["name"]) != quote("Distribuidora Norte CA") {
		t.Fatalf("a retired business is listed last and marked: %s", w.Body.String())
	}
}

// TestBusinessesBounds pins the bounds the schema enforces and the framing of this
// contract: a refused document writes nothing.
func TestBusinessesBounds(t *testing.T) {
	f := businessesFixture(t)
	id := f.created(t, "Distribuidora Norte", "555-1234", "J-12345678-9", "Av. Principal 100")
	for name, body := range map[string]string{
		// The name is mandatory and 1..120 characters.
		"missing_name": `{"phone":"555-1234"}`,
		"empty_name":   `{"name":""}`,
		"blank_name":   `{"name":"   "}`,
		"long_name":    `{"name":"` + strings.Repeat("a", 121) + `"}`,
		"null_name":    `{"name":null}`,
		"number_name":  `{"name":123}`,
		// The optional fields are 0..40, 0..40 and 0..200 characters.
		"long_phone":    `{"name":"Norte","phone":"` + strings.Repeat("5", 41) + `"}`,
		"long_document": `{"name":"Norte","document":"` + strings.Repeat("5", 41) + `"}`,
		"long_address":  `{"name":"Norte","address":"` + strings.Repeat("5", 201) + `"}`,
		// The body is the record and nothing else: no identity, no balance, no
		// retirement marker and no authority.
		"actor":       `{"name":"Norte","account_id":1}`,
		"retired":     `{"name":"Norte","retired":true}`,
		"balance":     `{"name":"Norte","balance":"10000.00"}`,
		"id":          `{"id":9,"name":"Norte"}`,
		"duplicate":   `{"name":"Norte","name":"Sur"}`,
		"escaped_dup": `{"name":"Norte","\u006eame":"Sur"}`,
		"empty":       `{}`,
		"array":       `[]`,
		"null":        `null`,
		"trailing":    `{"name":"Norte"}{}`,
		"oversized":   `{"name":"Norte"}` + strings.Repeat(" ", 8<<10),
	} {
		t.Run(name, func(t *testing.T) {
			f.rejected(t, f.request(1, http.MethodPost, businessRoutePath, body), 400, "invalid_request")
		})
	}
	// Content framing is the one the price writes already use.
	r := f.request(1, http.MethodPost, businessRoutePath, `{"name":"Norte"}`)
	r.Header.Set("Content-Type", "text/json")
	f.rejected(t, r, 400, "invalid_request")
	// An edit that states nothing is not an edit, and neither is an empty record.
	for name, body := range map[string]string{
		"nothing":      `{}`,
		"empty_name":   `{"name":""}`,
		"long_address": `{"address":"` + strings.Repeat("5", 201) + `"}`,
		"null_field":   `{"phone":null}`,
		"unknown":      `{"email":"a@b.c"}`,
		"duplicate":    `{"phone":"1","phone":"2"}`,
	} {
		t.Run("edit_"+name, func(t *testing.T) {
			f.rejected(t, f.request(1, http.MethodPatch, businessRoutePath+"/"+strconv.FormatInt(id, 10), body),
				400, "invalid_request")
		})
	}
	// The identity is a canonical positive integer, and an unknown one is not found.
	for name, path := range map[string]string{
		"zero":     businessRoutePath + "/0",
		"padded":   businessRoutePath + "/01",
		"fraction": businessRoutePath + "/1.0",
		"sign":     businessRoutePath + "/+1",
		"text":     businessRoutePath + "/abc",
		"negative": businessRoutePath + "/-1",
		"exponent": businessRoutePath + "/1e3",
	} {
		t.Run(name, func(t *testing.T) {
			f.rejected(t, f.request(1, http.MethodPatch, path, `{"phone":"1"}`), 400, "invalid_request")
		})
	}
	f.rejected(t, f.request(1, http.MethodPatch, businessRoutePath+"/999", `{"phone":"1"}`), 404, "not_found")
	f.rejected(t, f.request(1, http.MethodPost, businessRoutePath+"/999/retirement", ""), 404, "not_found")
	// A write never carries a query string.
	f.rejected(t, f.request(1, http.MethodPost, businessRoutePath+"?page=1", `{"name":"Norte"}`),
		400, "invalid_request")
	f.rejected(t, f.request(1, http.MethodPatch, businessRoutePath+"/"+strconv.FormatInt(id, 10)+"?page=1",
		`{"phone":"1"}`), 400, "invalid_request")
	f.rejected(t, f.request(1, http.MethodPost, businessRoutePath+"/"+strconv.FormatInt(id, 10)+"/retirement?x=1", ""),
		400, "invalid_request")
	// The list query is the price matrix's: the page, one of the three page sizes and a
	// bounded literal search, each exactly once.
	for name, query := range map[string]string{
		"page_zero":     "page=0",
		"page_bound":    "page=1000001",
		"page_padded":   "page=01",
		"size_fifteen":  "page_size=15",
		"size_zero":     "page_size=0",
		"size_unknown":  "page_size=20",
		"empty_search":  "search=",
		"long_search":   "search=" + strings.Repeat("a", 129),
		"duplicate":     "page=1&page=1",
		"unknown":       "status=all",
		"bad_escape":    "search=%ZZ",
		"nul_search":    "search=a%00b",
		"no_value":      "search",
		"trailing":      "search=a&",
		"empty_section": "&&",
	} {
		t.Run("query_"+name, func(t *testing.T) {
			f.rejected(t, f.request(1, http.MethodGet, businessRoutePath+"?"+query, ""), 400, "invalid_request")
		})
	}
	// A bare separator is an ambiguous framing, not the default page.
	f.rejected(t, f.request(1, http.MethodGet, businessRoutePath+"?", ""), 400, "invalid_request")
}

// TestBusinessesRetirement pins S7 and Resolved 9.1 at the wire: a business that owes
// money is refused with its own identity and the balance the view reports, and a
// business with a zero balance is retired normally.
func TestBusinessesRetirement(t *testing.T) {
	f := businessesFixture(t)
	owing := f.created(t, "Distribuidora Deudora", "555-1234", "J-1", "Av. 1")
	f.seedWholesaleSale(t, owing, 2)
	want := f.balance(t, owing)
	if want != "10000.00" {
		t.Fatalf("the fixture sale must leave the debt the view reports: %s", want)
	}
	before := f.snapshot(t)
	w := f.serve(t, f.request(1, http.MethodPost, businessRoutePath+"/"+strconv.FormatInt(owing, 10)+"/retirement", ""))
	if w.Code != 400 || w.Body.String() != fmt.Sprintf(
		`{"error":"outstanding_balance","business_id":%d,"balance":%q}`+"\n", owing, want) {
		t.Fatalf("a business that owes money answered %d %q", w.Code, w.Body.String())
	}
	if f.snapshot(t) != before {
		t.Fatal("a refused retirement must leave the business exactly as it was")
	}
	var retired bool
	if err := f.p.QueryRow(f.ctx, `SELECT retired_at IS NOT NULL FROM businesses WHERE id=$1`,
		owing).Scan(&retired); err != nil || retired {
		t.Fatalf("a refused retirement must not retire the row: %v", err)
	}
	// The balance is the view's, not the endpoint's: a business with no sales retires.
	free := f.created(t, "Distribuidora Libre", "", "", "")
	w = f.serve(t, f.request(1, http.MethodPost, businessRoutePath+"/"+strconv.FormatInt(free, 10)+"/retirement", ""))
	record := businessRecordBody(t, w, http.StatusOK)
	if string(record["retired"]) != "true" || string(record["balance"]) != quote("0.00") {
		t.Fatalf("a business with a zero balance must be retired: %s", w.Body.String())
	}
	// A retirement is taken once.
	f.rejected(t, f.request(1, http.MethodPost, businessRoutePath+"/"+strconv.FormatInt(free, 10)+"/retirement", ""),
		409, "conflict")
	// A retired business leaves the editable list but keeps its record in the book.
	f.rejected(t, f.request(1, http.MethodPatch, businessRoutePath+"/"+strconv.FormatInt(free, 10),
		`{"phone":"555-9999"}`), 404, "not_found")
	records, _, _, total := businessPageBody(t, f.serve(t, f.request(1, http.MethodGet, businessRoutePath, "")))
	if total != 2 || len(records) != 2 {
		t.Fatalf("both businesses must stay readable in the list: %s", f.serve(t, f.request(1, http.MethodGet, businessRoutePath, "")).Body.String())
	}
}

// TestBusinessesListAndBalance is the customer book of S10: one page per read, the
// search of the price matrix over the record's own text, and every row's balance taken
// from the database's own view, including a business with no sales at all.
func TestBusinessesListAndBalance(t *testing.T) {
	f := businessesFixture(t)
	debtor := f.created(t, "alfa Baterías", "555-1111", "J-A", "Calle 1")
	empty := f.created(t, "Beta Mayorista", "555-2222", "J-B", "Calle 2")
	retired := f.created(t, "Zeta Repuestos", "555-3333", "J-Z", "Calle 3")
	f.seedWholesaleSale(t, debtor, 2)
	if w := f.serve(t, f.request(1, http.MethodPost, businessRoutePath+"/"+strconv.FormatInt(retired, 10)+"/retirement", "")); w.Code != 200 {
		t.Fatalf("the retirement fixture failed: %d %s", w.Code, w.Body.String())
	}
	records, page, pageSize, total := businessPageBody(t, f.serve(t, f.request(1, http.MethodGet, businessRoutePath, "")))
	if page != 1 || pageSize != 10 || total != 3 || len(records) != 3 {
		t.Fatalf("the page does not describe the registry: %d of %d", len(records), total)
	}
	// Active rows first by name ignoring case, and the retired one last and marked.
	if string(records[0]["name"]) != quote("alfa Baterías") ||
		string(records[1]["name"]) != quote("Beta Mayorista") ||
		string(records[2]["name"]) != quote("Zeta Repuestos") ||
		string(records[1]["retired"]) != "false" || string(records[2]["retired"]) != "true" {
		t.Fatalf("the list order or the retirement marker changed: %s", f.serve(t, f.request(1, http.MethodGet, businessRoutePath, "")).Body.String())
	}
	// Every balance is the view's own answer, byte for byte.
	for _, row := range records {
		var id int64
		var balance string
		if json.Unmarshal(row["id"], &id) != nil || json.Unmarshal(row["balance"], &balance) != nil {
			t.Fatal("the row is not decodable")
		}
		if got := f.balance(t, id); balance != got {
			t.Fatalf("the row balance must be the view's: %q want %q for %d", balance, got, id)
		}
		if id == empty && balance != "0.00" {
			t.Fatalf("a business with no sales has no balance: %q", balance)
		}
		if id == debtor && balance != "10000.00" {
			t.Fatalf("the debt of the fixture sale must be the row's balance: %q", balance)
		}
		if id == retired && balance != "0.00" {
			t.Fatalf("a retired business keeps its zero balance: %q", balance)
		}
	}
	// The search is the price matrix's: a literal substring of the record's own text.
	for name, tc := range map[string]struct {
		search string
		want   int
	}{
		"name":     {"alfa", 1},
		"upper":    {"REPUESTOS", 1},
		"phone":    {"555-2222", 1},
		"document": {"J-Z", 1},
		"address":  {"Calle", 3},
	} {
		found, _, _, foundTotal := businessPageBody(t, f.serve(t, f.request(1, http.MethodGet,
			businessRoutePath+"?search="+strings.ReplaceAll(tc.search, " ", "%20"), "")))
		if int(foundTotal) != tc.want || len(found) != tc.want {
			t.Fatalf("%s search must answer %d rows, got %d of %d", name, tc.want, len(found), foundTotal)
		}
	}
	// A typed % is a literal character, never a wildcard.
	f.created(t, "Cien por Ciento 100%", "", "", "")
	literal, _, _, literalTotal := businessPageBody(t, f.serve(t, f.request(1, http.MethodGet,
		businessRoutePath+"?search=%25", "")))
	if literalTotal != 1 || len(literal) != 1 || string(literal[0]["name"]) != quote("Cien por Ciento 100%") {
		t.Fatalf("a typed %% must be a literal substring: %s", f.serve(t, f.request(1, http.MethodGet, businessRoutePath+"?search=%25", "")).Body.String())
	}
	// Pagination is the price matrix's, over the database's own count.
	second, page, pageSize, secondTotal := businessPageBody(t, f.serve(t, f.request(1, http.MethodGet,
		businessRoutePath+"?page=2&page_size=10", "")))
	if page != 2 || pageSize != 10 || secondTotal != 4 || len(second) != 0 {
		t.Fatalf("a page beyond the last one is legitimately empty and keeps the total: %d of %d", len(second), secondTotal)
	}
	for _, size := range []int{25, 50} {
		rows, _, gotSize, gotTotal := businessPageBody(t, f.serve(t, f.request(1, http.MethodGet,
			businessRoutePath+"?page=1&page_size="+strconv.Itoa(size), "")))
		if gotSize != size || gotTotal != 4 || len(rows) != 4 {
			t.Fatalf("page_size %d must answer the whole registry: %d of %d", size, len(rows), gotTotal)
		}
	}
}

// TestBusinessesAuthority pins S17 at the wire: the registry belongs to the warehouse
// administrator, a branch receives exactly the refusal the other warehouse surfaces give
// it, and no route deletes a business.
func TestBusinessesAuthority(t *testing.T) {
	f := businessesFixture(t)
	id := f.created(t, "Distribuidora Norte", "555-1234", "J-1", "Av. 1")
	item := businessRoutePath + "/" + strconv.FormatInt(id, 10)
	// A branch account is refused on every route of the contract, with the same refusal
	// the warehouse surfaces already publish.
	for name, r := range map[string]*http.Request{
		"list":       f.request(2, http.MethodGet, businessRoutePath, ""),
		"create":     f.request(2, http.MethodPost, businessRoutePath, `{"name":"Norte"}`),
		"edit":       f.request(2, http.MethodPatch, item, `{"phone":"1"}`),
		"retirement": f.request(2, http.MethodPost, item+"/retirement", ""),
	} {
		w := f.serve(t, r)
		if w.Code != 403 {
			t.Fatalf("%s must refuse a branch: %d %s", name, w.Code, w.Body.String())
		}
		expectTransferError(t, w, 403, "forbidden")
	}
	// No session is unauthenticated, and nothing is written.
	f.rejected(t, f.request(0, http.MethodGet, businessRoutePath, ""), 401, "unauthenticated")
	f.rejected(t, f.request(0, http.MethodPost, businessRoutePath, `{"name":"Norte"}`), 401, "unauthenticated")
	f.rejected(t, f.request(0, http.MethodPost, item+"/retirement", ""), 401, "unauthenticated")
	// The mutation guard of the house is the same one the price list uses.
	for name, mutate := range map[string]func(*http.Request){
		"no_csrf":      func(r *http.Request) { r.Header.Del("X-CSRF-Token") },
		"wrong_origin": func(r *http.Request) { r.Header.Set("Origin", "https://elsewhere.example") },
		"cross_site":   func(r *http.Request) { r.Header.Set("Sec-Fetch-Site", "cross-site") },
	} {
		r := f.request(1, http.MethodPost, businessRoutePath, `{"name":"Norte"}`)
		mutate(r)
		f.rejected(t, r, 403, "forbidden")
		r = f.request(1, http.MethodPatch, item, `{"phone":"1"}`)
		mutate(r)
		f.rejected(t, r, 403, "forbidden")
		r = f.request(1, http.MethodPost, item+"/retirement", "")
		mutate(r)
		f.rejected(t, r, 403, "forbidden")
		if name == "" {
			t.Fatal("unnamed guard case")
		}
	}
	// There is no delete route: retirement is the only way a business leaves, and no
	// method of this contract deletes a row.
	for name, tc := range map[string]struct{ method, path, allow string }{
		"collection_put":    {http.MethodPut, businessRoutePath, "GET, POST"},
		"collection_delete": {http.MethodDelete, businessRoutePath, "GET, POST"},
		"collection_patch":  {http.MethodPatch, businessRoutePath, "GET, POST"},
		"item_get":          {http.MethodGet, item, "PATCH"},
		"item_post":         {http.MethodPost, item, "PATCH"},
		"item_delete":       {http.MethodDelete, item, "PATCH"},
		"item_put":          {http.MethodPut, item, "PATCH"},
		"retirement_get":    {http.MethodGet, item + "/retirement", "POST"},
		"retirement_delete": {http.MethodDelete, item + "/retirement", "POST"},
	} {
		w := f.serve(t, f.request(1, tc.method, tc.path, ""))
		expectTransferError(t, w, 405, "method_not_allowed")
		if got := w.Header().Get("Allow"); got != tc.allow {
			t.Fatalf("%s must advertise %q, got %q", name, tc.allow, got)
		}
	}
	// An ambiguous path never reaches a handler, and an unknown one below the collection
	// is answered as JSON.
	for _, target := range []string{
		businessRoutePath + "/", businessRoutePath + "//", businessRoutePath + "/./",
		businessRoutePath + "/../businesses", item + "/unknown", item + "/retirement/",
		"/api/wholesale/%62usinesses", "/api/wholesale/businesses%2f",
	} {
		f.rejected(t, f.request(1, http.MethodGet, target, ""), 404, "not_found")
	}
	// Every path outside the collection is forwarded to the composed handler unchanged.
	for _, target := range []string{"/api/wholesale", "/api/wholesale/sales",
		"/api/wholesale/businesses-x", "/api/catalog/prices"} {
		w := httptest.NewRecorder()
		f.handler.ServeHTTP(w, f.request(1, http.MethodGet, target, ""))
		if w.Code != http.StatusTeapot || w.Body.String() != "base" {
			t.Fatalf("%s must be forwarded to the composed handler: %d %s", target, w.Code, w.Body.String())
		}
	}
}

// TestBusinessesConstructor pins the mounting of this collection: the three mandatory
// dependencies, the security headers of the house and the forwarding of everything the
// wrapper does not own.
func TestBusinessesConstructor(t *testing.T) {
	cfg := transferConfig(t)
	store := wholesale.New(&pgxpool.Pool{})
	base := &businessRecorder{}
	if _, err := NewWithBusinesses(nil, &auth.Service{}, cfg, store); err == nil {
		t.Fatal("a missing base handler must refuse the mount")
	}
	if _, err := NewWithBusinesses(base, nil, cfg, store); err == nil {
		t.Fatal("a missing auth service must refuse the mount")
	}
	if _, err := NewWithBusinesses(base, &auth.Service{}, cfg, nil); err == nil {
		t.Fatal("a missing business store must refuse the mount")
	}
	handler, err := NewWithBusinesses(base, &auth.Service{}, cfg, store)
	if err != nil || handler == nil {
		t.Fatalf("the business constructor is unavailable: %v", err)
	}
	// The collection needs a session, like every other warehouse surface.
	for _, target := range []string{businessRoutePath, businessRoutePath + "/1/retirement"} {
		method := http.MethodGet
		if strings.HasSuffix(target, "/retirement") {
			method = http.MethodPost
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest(method, target, nil))
		expectTransferError(t, w, 401, "unauthenticated")
	}
	for _, target := range []string{"/api/wholesale", "/api/wholesale/sales", "/api/inventory"} {
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest("GET", target, nil))
		if w.Code != http.StatusNoContent {
			t.Fatalf("%s must be forwarded to the composed handler", target)
		}
	}
	if base.calls != 3 {
		t.Fatalf("forwarding changed: %d", base.calls)
	}
	// Without the wrapper the routes stay unregistered, exactly like the other
	// collections on the legacy factories.
	legacy, err := NewWithStockEntries(&auth.Service{}, cfg, inventory.New(&pgxpool.Pool{}),
		transfers.New(&pgxpool.Pool{}), stockentries.New(&pgxpool.Pool{}), nil,
		stockadjustments.New(&pgxpool.Pool{}))
	if err != nil || legacy == nil {
		t.Fatal("stock entry constructor unavailable")
	}
	w := httptest.NewRecorder()
	legacy.ServeHTTP(w, httptest.NewRequest("GET", businessRoutePath, nil))
	if w.Code != 404 {
		t.Fatal("a factory without the business store must not serve the registry")
	}
}

type businessRecorder struct{ calls int }

func (b *businessRecorder) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	b.calls++
	w.WriteHeader(http.StatusNoContent)
}

// TestBusinessFailureMapping pins the code map of this slice: invalid input is
// invalid_request, a non-warehouse caller keeps the warehouse forbidden, an unknown
// identity is not_found, a retirement taken twice is a conflict, and nothing else leaks.
func TestBusinessFailureMapping(t *testing.T) {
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
		businessFailure(w, fmt.Errorf("wrapped: %w", tc.err))
		expectTransferError(t, w, tc.status, tc.code)
	}
	// A refusal that names the debt keeps its own payload and the 400 of its family.
	w := httptest.NewRecorder()
	businessFailure(w, &wholesale.OutstandingBalance{BusinessID: 7, Balance: "2500.50"})
	if w.Code != 400 || w.Body.String() != `{"error":"outstanding_balance","business_id":7,"balance":"2500.50"}`+"\n" {
		t.Fatalf("the balance refusal changed: %d %q", w.Code, w.Body.String())
	}
}

// TestBusinessRecordValidation pins the fail-closed record and page readers: a record
// this contract could not have produced is never published.
func TestBusinessRecordValidation(t *testing.T) {
	written := time.Date(2026, 11, 4, 10, 0, 0, 0, time.UTC)
	active := wholesale.Business{ID: 1, Name: "Distribuidora Norte", Phone: "555-1234",
		Document: "J-1", Address: "Av. 1", Balance: "0.00"}
	record, err := businessRecord(active)
	if err != nil {
		t.Fatalf("a complete business must be described: %v", err)
	}
	encoded, err := json.Marshal(record)
	if err != nil {
		t.Fatalf("the record is not encodable: %v", err)
	}
	if len(businessWire(t, encoded)) != 8 {
		t.Fatal("the record whitelist changed")
	}
	mutate := func(change func(*wholesale.Business)) wholesale.Business {
		value := active
		change(&value)
		return value
	}
	for name, business := range map[string]wholesale.Business{
		"zero_id":        mutate(func(b *wholesale.Business) { b.ID = 0 }),
		"empty_name":     mutate(func(b *wholesale.Business) { b.Name = "" }),
		"untrimmed_name": mutate(func(b *wholesale.Business) { b.Name = " Norte " }),
		"long_phone":     mutate(func(b *wholesale.Business) { b.Phone = strings.Repeat("5", 41) }),
		"long_address":   mutate(func(b *wholesale.Business) { b.Address = strings.Repeat("5", 201) }),
		"balance_digits": mutate(func(b *wholesale.Business) { b.Balance = "0" }),
		"balance_float":  mutate(func(b *wholesale.Business) { b.Balance = "10.5" }),
		"balance_empty":  mutate(func(b *wholesale.Business) { b.Balance = "" }),
		"retired_flag":   mutate(func(b *wholesale.Business) { b.Retired = true }),
		"retired_empty":  mutate(func(b *wholesale.Business) { b.RetiredAt = written }),
	} {
		if _, err := businessRecord(business); !errors.Is(err, wholesale.ErrUnavailable) {
			t.Fatalf("%s must fail closed", name)
		}
	}
	// A retired record states its moment.
	retired := mutate(func(b *wholesale.Business) { b.Retired = true; b.RetiredAt = written })
	if _, err := businessRecord(retired); err != nil {
		t.Fatalf("a retired business must be described: %v", err)
	}
	// The page fits its own total, keeps the contract's order and never repeats a row.
	page := wholesale.BusinessPage{
		Businesses: []wholesale.Business{active, {ID: 2, Name: "Zeta", Balance: "10000.00"}},
		Page:       1,
		PageSize:   10,
		Total:      2,
	}
	if _, err := businessPageRecord(page); err != nil {
		t.Fatalf("a complete page must be described: %v", err)
	}
	mutatePage := func(change func(*wholesale.BusinessPage)) wholesale.BusinessPage {
		value := warehouseBusinessPage(page)
		change(&value)
		return value
	}
	for name, broken := range map[string]wholesale.BusinessPage{
		"bad_page":      mutatePage(func(p *wholesale.BusinessPage) { p.Page = 0 }),
		"bad_size":      mutatePage(func(p *wholesale.BusinessPage) { p.PageSize = 15 }),
		"negative":      mutatePage(func(p *wholesale.BusinessPage) { p.Total = -1 }),
		"page_overflow": mutatePage(func(p *wholesale.BusinessPage) { p.Total = 1 }),
		"duplicate":     mutatePage(func(p *wholesale.BusinessPage) { p.Businesses[1].ID = 1 }),
		"row_broken":    mutatePage(func(p *wholesale.BusinessPage) { p.Businesses[0].Name = "" }),
		"order": mutatePage(func(p *wholesale.BusinessPage) {
			p.Businesses[0].Retired = true
			p.Businesses[0].RetiredAt = written
		}),
	} {
		if _, err := businessPageRecord(broken); !errors.Is(err, wholesale.ErrUnavailable) {
			t.Fatalf("%s must fail closed", name)
		}
	}
}

// warehouseBusinessPage is a fresh copy of the page fixture, so every mutation below
// starts from the same value.
func warehouseBusinessPage(page wholesale.BusinessPage) wholesale.BusinessPage {
	copied := page
	copied.Businesses = append([]wholesale.Business(nil), page.Businesses...)
	return copied
}
