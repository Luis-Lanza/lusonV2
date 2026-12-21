package httpapi

import (
	"context"
	"encoding/json"
	"errors"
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
)

type chatarraBuyerHTTPFixture struct {
	ctx     context.Context
	p       *pgxpool.Pool
	cfg     config.Auth
	tokens  []string
	handler http.Handler
}

func chatarraBuyersFixture(t *testing.T) *chatarraBuyerHTTPFixture {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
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
	service, err := auth.New(p, nil)
	if err != nil {
		t.Fatal("chatarra HTTP auth fixture failed")
	}
	f := &chatarraBuyerHTTPFixture{ctx: ctx, p: p, cfg: transferConfig(t), tokens: make([]string, 3)}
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
	f.handler, err = NewWithChatarraBuyers(base, service, f.cfg, chatarra.New(p))
	if err != nil {
		t.Fatal("chatarra HTTP constructor failed")
	}
	return f
}

func (f *chatarraBuyerHTTPFixture) request(actor int, verb, path, body string) *http.Request {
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

func (f *chatarraBuyerHTTPFixture) serve(t *testing.T, r *http.Request) *httptest.ResponseRecorder {
	t.Helper()
	w := httptest.NewRecorder()
	f.handler.ServeHTTP(w, r)
	if w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatal("chatarra security headers changed")
	}
	return w
}

func (f *chatarraBuyerHTTPFixture) snapshot(t *testing.T) string {
	t.Helper()
	var data string
	if err := f.p.QueryRow(f.ctx, `SELECT coalesce(jsonb_agg(to_jsonb(b) ORDER BY b.id),'[]'::jsonb)::text
 FROM scrap_buyers b`).Scan(&data); err != nil {
		t.Fatal("scrap buyer snapshot failed")
	}
	return data
}

func (f *chatarraBuyerHTTPFixture) rejected(t *testing.T, r *http.Request, status int, code string) {
	t.Helper()
	before := f.snapshot(t)
	w := f.serve(t, r)
	expectTransferError(t, w, status, code)
	if f.snapshot(t) != before {
		t.Fatalf("%s %s changed stored state", r.Method, r.URL.Path)
	}
}

func (f *chatarraBuyerHTTPFixture) created(t *testing.T, name, contact string) int64 {
	t.Helper()
	body := `{"name":` + quote(name)
	if contact != "" {
		body += `,"contact":` + quote(contact)
	}
	body += `}`
	w := f.serve(t, f.request(1, http.MethodPost, chatarraBuyersRoutePath, body))
	record := chatarraBuyerBody(t, w, http.StatusCreated)
	var id int64
	if json.Unmarshal(record["id"], &id) != nil || id < 1 {
		t.Fatalf("create %q answered %q", name, w.Body.String())
	}
	return id
}

func chatarraBuyerWire(t *testing.T, raw []byte) map[string]json.RawMessage {
	t.Helper()
	var record map[string]json.RawMessage
	if json.Unmarshal(raw, &record) != nil || len(record) != 3 {
		t.Fatalf("scrap buyer whitelist changed: %s", raw)
	}
	for _, key := range []string{"id", "name", "contact"} {
		if _, ok := record[key]; !ok {
			t.Fatalf("scrap buyer whitelist incomplete: %s", key)
		}
	}
	var id int64
	if json.Unmarshal(record["id"], &id) != nil || id < 1 {
		t.Fatalf("the scrap buyer id is not a positive integer: %s", record["id"])
	}
	var name, contact string
	if json.Unmarshal(record["name"], &name) != nil || json.Unmarshal(record["contact"], &contact) != nil {
		t.Fatalf("the scrap buyer text is not a string pair: %s", raw)
	}
	return record
}

func chatarraBuyerBody(t *testing.T, w *httptest.ResponseRecorder, status int) map[string]json.RawMessage {
	t.Helper()
	if w.Code != status || w.Header().Get("Content-Type") != "application/json" {
		t.Fatalf("scrap buyer response mismatch: status=%d body=%s", w.Code, w.Body.String())
	}
	return chatarraBuyerWire(t, w.Body.Bytes())
}

func chatarraBuyerPageBody(t *testing.T, w *httptest.ResponseRecorder) ([]map[string]json.RawMessage, int, int, int64) {
	t.Helper()
	if w.Code != http.StatusOK || w.Header().Get("Content-Type") != "application/json" {
		t.Fatalf("scrap buyer page mismatch: status=%d body=%s", w.Code, w.Body.String())
	}
	var top map[string]json.RawMessage
	if json.Unmarshal(w.Body.Bytes(), &top) != nil || len(top) != 4 {
		t.Fatalf("scrap buyer page whitelist changed: %s", w.Body.String())
	}
	for _, key := range []string{"buyers", "page", "page_size", "total_buyers"} {
		if _, ok := top[key]; !ok {
			t.Fatalf("scrap buyer page whitelist incomplete: %s", key)
		}
	}
	var rawRows []json.RawMessage
	if json.Unmarshal(top["buyers"], &rawRows) != nil || rawRows == nil {
		t.Fatal("buyers are not an array")
	}
	records := make([]map[string]json.RawMessage, 0, len(rawRows))
	for _, raw := range rawRows {
		records = append(records, chatarraBuyerWire(t, raw))
	}
	var page, pageSize int
	var total int64
	if json.Unmarshal(top["page"], &page) != nil || json.Unmarshal(top["page_size"], &pageSize) != nil ||
		json.Unmarshal(top["total_buyers"], &total) != nil {
		t.Fatal("scrap buyer page is not decodable")
	}
	return records, page, pageSize, total
}

func chatarraBuyerJSON(id int64, name, contact string) string {
	return fmt.Sprintf(`{"id":%d,"name":%s,"contact":%s}`, id, quote(name), quote(contact))
}

func chatarraBuyerPageJSON(rows string, page, pageSize int, total int64) string {
	return fmt.Sprintf(`{"buyers":[%s],"page":%d,"page_size":%d,"total_buyers":%d}`,
		rows, page, pageSize, total)
}

func TestChatarraBuyersRoutesShapes(t *testing.T) {
	f := chatarraBuyersFixture(t)
	// Empty list first: one page of an empty registry, with the canonical page shape.
	w := f.serve(t, f.request(1, http.MethodGet, chatarraBuyersRoutePath, ""))
	if want := chatarraBuyerPageJSON("", 1, 10, 0) + "\n"; w.Code != http.StatusOK || w.Body.String() != want {
		t.Fatalf("empty list answered %d %q, want 200 %q", w.Code, w.Body.String(), want)
	}
	// The record is stored trimmed; the contact is optional.
	sur := chatarraBuyerJSON(1, "Recicladora del Sur", "Marta Quispe · 2 555 0181")
	w = f.serve(t, f.request(1, http.MethodPost, chatarraBuyersRoutePath,
		`{"name":"  Recicladora del Sur  ","contact":"  Marta Quispe · 2 555 0181  "}`))
	if w.Code != http.StatusCreated || w.Body.String() != sur+"\n" {
		t.Fatalf("create answered %d %q, want 201 %q", w.Code, w.Body.String(), sur+"\n")
	}
	solo := chatarraBuyerJSON(2, "Metales del Sur", "")
	w = f.serve(t, f.request(1, http.MethodPost, chatarraBuyersRoutePath, `{"name":"Metales del Sur"}`))
	if w.Code != http.StatusCreated || w.Body.String() != solo+"\n" {
		t.Fatalf("minimal create answered %d %q, want 201 %q", w.Code, w.Body.String(), solo+"\n")
	}
	// The list orders by name ignoring case and answers the whole page shape.
	w = f.serve(t, f.request(1, http.MethodGet, chatarraBuyersRoutePath, ""))
	if want := chatarraBuyerPageJSON(solo+","+sur, 1, 10, 2) + "\n"; w.Code != http.StatusOK || w.Body.String() != want {
		t.Fatalf("list answered %d %q, want 200 %q", w.Code, w.Body.String(), want)
	}
	// PUT replaces the whole document; the contact may be cleared.
	edited := chatarraBuyerJSON(1, "Recicladora del Sur SA", "")
	w = f.serve(t, f.request(1, http.MethodPut, chatarraBuyersRoutePath+"/1",
		`{"name":"  Recicladora del Sur SA  ","contact":""}`))
	if w.Code != http.StatusOK || w.Body.String() != edited+"\n" {
		t.Fatalf("update answered %d %q, want 200 %q", w.Code, w.Body.String(), edited+"\n")
	}
	// A PUT with the contact absent is a whole replacement that leaves it empty too.
	w = f.serve(t, f.request(1, http.MethodPut, chatarraBuyersRoutePath+"/1",
		`{"name":"Recicladora del Sur SA"}`))
	if w.Code != http.StatusOK || w.Body.String() != edited+"\n" {
		t.Fatalf("update without contact answered %d %q, want 200 %q", w.Code, w.Body.String(), edited+"\n")
	}
	// The stored audit origin is the session's warehouse account, never the body.
	var createdBy, updatedBy int64
	if err := f.p.QueryRow(f.ctx, `SELECT created_by_account_id,updated_by_account_id
 FROM scrap_buyers WHERE id=1`).Scan(&createdBy, &updatedBy); err != nil || createdBy != 1 || updatedBy != 1 {
		t.Fatalf("the audit origin must be the session account: %d/%d (%v)", createdBy, updatedBy, err)
	}
}

func TestChatarraBuyersBoundsAndFraming(t *testing.T) {
	f := chatarraBuyersFixture(t)
	id := f.created(t, "Recicladora del Sur", "Marta Quispe · 2 555 0181")
	for name, body := range map[string]string{
		"missing_name": `{"contact":"Marta"}`,
		"empty_name":   `{"name":""}`,
		"blank_name":   `{"name":"   "}`,
		"long_name":    `{"name":"` + strings.Repeat("a", 121) + `"}`,
		"null_name":    `{"name":null}`,
		"number_name":  `{"name":123}`,
		"long_contact": `{"name":"Norte","contact":"` + strings.Repeat("5", 201) + `"}`,
		"null_contact": `{"name":"Norte","contact":null}`,
		"unknown_key":  `{"name":"Norte","phone":"555"}`,
		"actor":        `{"name":"Norte","account_id":1}`,
		"id":           `{"id":9,"name":"Norte"}`,
		"duplicate":    `{"name":"Norte","name":"Sur"}`,
		"escaped_dup":  `{"name":"Norte","\u006eame":"Sur"}`,
		"empty":        `{}`,
		"array":        `[]`,
		"null":         `null`,
		"trailing":     `{"name":"Norte"}{}`,
		"oversized":    `{"name":"Norte"}` + strings.Repeat(" ", 8<<10),
	} {
		t.Run(name, func(t *testing.T) {
			f.rejected(t, f.request(1, http.MethodPost, chatarraBuyersRoutePath, body), 400, "invalid_request")
		})
	}
	// Content framing is the one the other warehouse writes use.
	r := f.request(1, http.MethodPost, chatarraBuyersRoutePath, `{"name":"Norte"}`)
	r.Header.Set("Content-Type", "text/json")
	f.rejected(t, r, 400, "invalid_request")
	// A PUT is the whole buyer document, so the name is mandatory and the contact optional.
	for name, body := range map[string]string{
		"missing_name": `{}`,
		"empty_name":   `{"name":""}`,
		"blank_name":   `{"name":" "}`,
		"long_name":    `{"name":"` + strings.Repeat("a", 121) + `"}`,
		"long_contact": `{"name":"Norte","contact":"` + strings.Repeat("5", 201) + `"}`,
		"null_contact": `{"name":"Norte","contact":null}`,
		"unknown":      `{"name":"Norte","email":"a@b.c"}`,
		"duplicate":    `{"name":"Norte","name":"Sur"}`,
		"trailing":     `{"name":"Norte"}{}`,
	} {
		t.Run("edit_"+name, func(t *testing.T) {
			f.rejected(t, f.request(1, http.MethodPut, chatarraBuyersRoutePath+"/"+
				strconv.FormatInt(id, 10), body), 400, "invalid_request")
		})
	}
	// The identity is a canonical positive integer, and an unknown one is not found.
	for name, path := range map[string]string{
		"zero":     chatarraBuyersRoutePath + "/0",
		"padded":   chatarraBuyersRoutePath + "/01",
		"fraction": chatarraBuyersRoutePath + "/1.0",
		"sign":     chatarraBuyersRoutePath + "/+1",
		"text":     chatarraBuyersRoutePath + "/abc",
		"negative": chatarraBuyersRoutePath + "/-1",
		"exponent": chatarraBuyersRoutePath + "/1e3",
	} {
		t.Run(name, func(t *testing.T) {
			f.rejected(t, f.request(1, http.MethodPut, path, `{"name":"Norte"}`), 400, "invalid_request")
		})
	}
	f.rejected(t, f.request(1, http.MethodPut, chatarraBuyersRoutePath+"/999", `{"name":"Norte"}`),
		404, "not_found")
	// A write never carries a query string.
	f.rejected(t, f.request(1, http.MethodPost, chatarraBuyersRoutePath+"?page=1", `{"name":"Norte"}`),
		400, "invalid_request")
	f.rejected(t, f.request(1, http.MethodPut, chatarraBuyersRoutePath+"/"+
		strconv.FormatInt(id, 10)+"?page=1", `{"name":"Norte"}`), 400, "invalid_request")
	// The list query is the warehouse registries' contract: page, one of the three page
	// sizes and a bounded literal search, each exactly once.
	for name, query := range map[string]string{
		"page_zero":     "page=0",
		"page_bound":    "page=1000001",
		"page_padded":   "page=01",
		"size_fifteen":  "page_size=15",
		"size_zero":     "page_size=0",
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
			f.rejected(t, f.request(1, http.MethodGet, chatarraBuyersRoutePath+"?"+query, ""), 400, "invalid_request")
		})
	}
	f.rejected(t, f.request(1, http.MethodGet, chatarraBuyersRoutePath+"?", ""), 400, "invalid_request")
}

func TestChatarraBuyersListSearchAndPaging(t *testing.T) {
	f := chatarraBuyersFixture(t)
	sur := f.created(t, "alfa Reciclaje", "Ana")
	met := f.created(t, "Metales del Sur", "Luis")
	per := f.created(t, "Cien 100%", "Rosa")
	records, page, pageSize, total := chatarraBuyerPageBody(t, f.serve(t, f.request(1, http.MethodGet,
		chatarraBuyersRoutePath, "")))
	if page != 1 || pageSize != 10 || total != 3 || len(records) != 3 {
		t.Fatalf("the page does not describe the registry: %d of %d", len(records), total)
	}
	if string(records[0]["name"]) != quote("alfa Reciclaje") ||
		string(records[1]["name"]) != quote("Cien 100%") ||
		string(records[2]["name"]) != quote("Metales del Sur") {
		t.Fatalf("the list order changed: %s", f.serve(t, f.request(1, http.MethodGet, chatarraBuyersRoutePath, "")).Body.String())
	}
	for _, tc := range []struct {
		search string
		want   int64
	}{
		{"ALFA", 1},
		{"ana", 1},
		{"sur", 1},
		{"100%", 1},
		{"_", 0},
	} {
		target := chatarraBuyersRoutePath + "?search=" + url.QueryEscape(tc.search)
		rows, _, _, gotTotal := chatarraBuyerPageBody(t, f.serve(t, f.request(1, http.MethodGet,
			target, "")))
		if gotTotal != tc.want || int64(len(rows)) != tc.want {
			t.Fatalf("search %q answered %d of %d, want %d", tc.search, len(rows), gotTotal, tc.want)
		}
	}
	// A typed % is a literal character, never a wildcard.
	literal, _, _, literalTotal := chatarraBuyerPageBody(t, f.serve(t, f.request(1, http.MethodGet,
		chatarraBuyersRoutePath+"?search=%25", "")))
	if literalTotal != 1 || len(literal) != 1 || string(literal[0]["name"]) != quote("Cien 100%") {
		t.Fatalf("a typed %% must be a literal substring: %s", f.serve(t, f.request(1, http.MethodGet,
			chatarraBuyersRoutePath+"?search=%25", "")).Body.String())
	}
	// Pagination: a page beyond the last one is legitimately empty and keeps the total.
	second, page, pageSize, secondTotal := chatarraBuyerPageBody(t, f.serve(t, f.request(1, http.MethodGet,
		chatarraBuyersRoutePath+"?page=2&page_size=10", "")))
	if page != 2 || pageSize != 10 || secondTotal != 3 || len(second) != 0 {
		t.Fatalf("a page beyond the last one is empty with total 3: %d of %d", len(second), secondTotal)
	}
	for _, size := range []int{25, 50} {
		rows, _, gotSize, gotTotal := chatarraBuyerPageBody(t, f.serve(t, f.request(1, http.MethodGet,
			chatarraBuyersRoutePath+"?page=1&page_size="+strconv.Itoa(size), "")))
		if gotSize != size || gotTotal != 3 || len(rows) != 3 {
			t.Fatalf("page_size %d must answer the whole registry: %d of %d", size, len(rows), gotTotal)
		}
	}
	for _, id := range []int64{sur, met, per} {
		if id < 1 {
			t.Fatalf("created id = %d", id)
		}
	}
}

func TestChatarraBuyersAuthorityAndMethods(t *testing.T) {
	f := chatarraBuyersFixture(t)
	id := f.created(t, "Recicladora del Sur", "Marta Quispe · 2 555 0181")
	item := chatarraBuyersRoutePath + "/" + strconv.FormatInt(id, 10)
	// A branch account is refused on every route of the contract, before method, framing or
	// body: even an otherwise unknown method or malformed document receives forbidden.
	for name, r := range map[string]*http.Request{
		"list":           f.request(2, http.MethodGet, chatarraBuyersRoutePath, ""),
		"create":         f.request(2, http.MethodPost, chatarraBuyersRoutePath, `{"name":"Norte"}`),
		"update":         f.request(2, http.MethodPut, item, `{"name":"Norte"}`),
		"unknown_method": f.request(2, http.MethodDelete, chatarraBuyersRoutePath, ""),
		"malformed_body": f.request(2, http.MethodPost, chatarraBuyersRoutePath, `{"name":`),
		"bad_id":         f.request(2, http.MethodPut, chatarraBuyersRoutePath+"/abc", `{"name":"Norte"}`),
	} {
		w := f.serve(t, r)
		if w.Code != 403 {
			t.Fatalf("%s must refuse a branch: %d %s", name, w.Code, w.Body.String())
		}
		expectTransferError(t, w, 403, "forbidden")
	}
	// No session is unauthenticated, and nothing is written.
	f.rejected(t, f.request(0, http.MethodGet, chatarraBuyersRoutePath, ""), 401, "unauthenticated")
	f.rejected(t, f.request(0, http.MethodPost, chatarraBuyersRoutePath, `{"name":"Norte"}`), 401, "unauthenticated")
	f.rejected(t, f.request(0, http.MethodPut, item, `{"name":"Norte"}`), 401, "unauthenticated")
	// The mutation guard of the house is the same one the other warehouse registries use.
	for name, mutate := range map[string]func(*http.Request){
		"no_csrf":      func(r *http.Request) { r.Header.Del("X-CSRF-Token") },
		"wrong_origin": func(r *http.Request) { r.Header.Set("Origin", "https://elsewhere.example") },
		"cross_site":   func(r *http.Request) { r.Header.Set("Sec-Fetch-Site", "cross-site") },
	} {
		r := f.request(1, http.MethodPost, chatarraBuyersRoutePath, `{"name":"Norte"}`)
		mutate(r)
		f.rejected(t, r, 403, "forbidden")
		r = f.request(1, http.MethodPut, item, `{"name":"Norte"}`)
		mutate(r)
		f.rejected(t, r, 403, "forbidden")
		if name == "" {
			t.Fatal("unnamed guard case")
		}
	}
	// The contract has no delete route: the collection admits GET/POST and the identity
	// admits PUT only.
	for name, tc := range map[string]struct{ method, path, allow string }{
		"collection_put":    {http.MethodPut, chatarraBuyersRoutePath, "GET, POST"},
		"collection_patch":  {http.MethodPatch, chatarraBuyersRoutePath, "GET, POST"},
		"collection_delete": {http.MethodDelete, chatarraBuyersRoutePath, "GET, POST"},
		"item_get":          {http.MethodGet, item, "PUT"},
		"item_post":         {http.MethodPost, item, "PUT"},
		"item_patch":        {http.MethodPatch, item, "PUT"},
		"item_delete":       {http.MethodDelete, item, "PUT"},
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
		chatarraBuyersRoutePath + "/", chatarraBuyersRoutePath + "//", chatarraBuyersRoutePath + "/./",
		chatarraBuyersRoutePath + "/../buyers", item + "/unknown",
		"/api/chatarra/%62uyers", "/api/chatarra/buyers%2f",
	} {
		f.rejected(t, f.request(1, http.MethodGet, target, ""), 404, "not_found")
	}
	// Every path outside the collection is forwarded to the composed handler unchanged.
	for _, target := range []string{"/api/chatarra", "/api/chatarra/sales",
		"/api/chatarra/buyers-x", "/api/catalog/prices"} {
		w := httptest.NewRecorder()
		f.handler.ServeHTTP(w, f.request(1, http.MethodGet, target, ""))
		if w.Code != http.StatusTeapot || w.Body.String() != "base" {
			t.Fatalf("%s must be forwarded to the composed handler: %d %s", target, w.Code, w.Body.String())
		}
	}
}

func TestChatarraBuyersConstructorAndFailureMapping(t *testing.T) {
	cfg := transferConfig(t)
	store := chatarra.New(&pgxpool.Pool{})
	base := &chatarraRecorder{}
	if _, err := NewWithChatarraBuyers(nil, &auth.Service{}, cfg, store); !errors.Is(err, chatarra.ErrUnavailable) {
		t.Fatal("a missing base handler must refuse the mount")
	}
	if _, err := NewWithChatarraBuyers(base, nil, cfg, store); !errors.Is(err, chatarra.ErrUnavailable) {
		t.Fatal("a missing auth service must refuse the mount")
	}
	if _, err := NewWithChatarraBuyers(base, &auth.Service{}, cfg, nil); !errors.Is(err, chatarra.ErrUnavailable) {
		t.Fatal("a missing scrap buyer store must refuse the mount")
	}
	bad := cfg
	bad.Origin = "http://evil.example"
	if _, err := NewWithChatarraBuyers(base, &auth.Service{}, bad, store); !errors.Is(err, chatarra.ErrUnavailable) {
		t.Fatal("an invalid configuration must refuse the mount")
	}
	handler, err := NewWithChatarraBuyers(base, &auth.Service{}, cfg, store)
	if err != nil || handler == nil {
		t.Fatalf("the scrap buyer constructor is unavailable: %v", err)
	}
	for _, target := range []string{chatarraBuyersRoutePath, chatarraBuyersRoutePath + "/1"} {
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, target, nil))
		expectTransferError(t, w, 401, "unauthenticated")
	}
	for _, target := range []string{"/api/chatarra", "/api/chatarra/sales", "/api/inventory"} {
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest("GET", target, nil))
		if w.Code != http.StatusNoContent {
			t.Fatalf("%s must be forwarded to the composed handler", target)
		}
	}
	if base.calls != 3 {
		t.Fatalf("forwarding changed: %d", base.calls)
	}
	// The failure map publishes the domain's own decision and nothing else.
	for _, tc := range []struct {
		err    error
		status int
		code   string
	}{
		{chatarra.ErrInvalid, 400, "invalid_request"},
		{chatarra.ErrForbidden, 403, "forbidden"},
		{chatarra.ErrNotFound, 404, "not_found"},
		{chatarra.ErrConflict, 409, "conflict"},
		{chatarra.ErrUnavailable, 503, "service_unavailable"},
		{fmt.Errorf("opaque failure"), 503, "service_unavailable"},
	} {
		w := httptest.NewRecorder()
		chatarraBuyerFailure(w, fmt.Errorf("wrapped: %w", tc.err))
		expectTransferError(t, w, tc.status, tc.code)
	}
	// The record reader fails closed on any value this contract could not have produced.
	for name, buyer := range map[string]chatarra.Buyer{
		"zero_id":           {ID: 0, Name: "Norte"},
		"empty_name":        {ID: 1, Name: ""},
		"untrimmed_name":    {ID: 1, Name: " Norte "},
		"untrimmed_contact": {ID: 1, Name: "Norte", Contact: " Marta "},
		"long_contact":      {ID: 1, Name: "Norte", Contact: strings.Repeat("x", 201)},
	} {
		if _, err := chatarraBuyerRecord(buyer); !errors.Is(err, chatarra.ErrUnavailable) {
			t.Fatalf("%s must fail closed", name)
		}
	}
	if _, err := chatarraBuyerRecord(chatarra.Buyer{ID: 1, Name: "Norte", Contact: "Marta"}); err != nil {
		t.Fatal("a complete buyer must be described:", err)
	}
}

type chatarraRecorder struct{ calls int }

func (c *chatarraRecorder) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	c.calls++
	w.WriteHeader(http.StatusNoContent)
}
