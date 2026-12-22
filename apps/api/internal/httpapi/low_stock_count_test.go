package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/auth"
	"luson/api/internal/auth/testpg"
	"luson/api/internal/bootstrap"
	"luson/api/internal/catalog"
	"luson/api/internal/config"
	"luson/api/internal/db"
	"luson/api/internal/inventory"
)

// lowStockCountTarget is the one resource of this contract (S7, S8).
const lowStockCountTarget = "/api/inventory/low-stock/counts"

// lowStockCountFixture mounts the low stock counter on a handler built by the real
// factories, exactly as the server composes it: the session, the inventory routes and the
// security middleware come from the base, and this delivery adds its own resource.
type lowStockCountFixture struct {
	ctx     context.Context
	p       *pgxpool.Pool
	handler http.Handler
	// warehouse counts the assigned location of the warehouse administrator and branch
	// the assigned location of a branch operator. Neither can name another location, and
	// neither can state one: forced is the session that still owes its password change,
	// which every inventory read refuses before it answers anything.
	warehouse string
	branch    string
	forced    string
}

// lowStockCounter builds the fixture over an installation prepared by the caller: the
// counter reads whichever catalogue that installation holds.
func lowStockCounter(t *testing.T, prepare func(context.Context, *pgxpool.Pool)) *lowStockCountFixture {
	t.Helper()
	p := testpg.Open(t)
	ctx := context.Background()
	prepare(ctx, p)
	credentials := make([]bootstrap.Credentials, 3)
	for i := range credentials {
		credentials[i] = bootstrap.Credentials{Username: "u" + testpg.Random(t)[:20], Password: testpg.Random(t)}
	}
	if err := bootstrap.Provision(ctx, p, credentials); err != nil {
		p.Close()
		t.Fatal("low stock count fixture provisioning failed")
	}
	if _, err := p.Exec(ctx, `UPDATE auth_accounts SET must_change_password=false WHERE id IN (1,2)`); err != nil {
		p.Close()
		t.Fatal("low stock count fixture session setup failed")
	}
	service, err := auth.New(p, nil)
	if err != nil {
		p.Close()
		t.Fatal("low stock count fixture auth initialization failed")
	}
	cfg := transferConfig(t)
	// The composition is the server's own: the inventory routes and the threshold pair the
	// base already carries, and this delivery on top of them, so the counter is compared
	// against the neighbours it has to answer exactly like.
	base := New(service, cfg, inventory.New(p))
	settings, err := NewWithLowStockSettings(base, service, cfg, inventory.New(p))
	if err != nil {
		p.Close()
		t.Fatal("low stock settings constructor failed")
	}
	handler, err := NewWithLowStockCount(settings, service, cfg, inventory.New(p))
	if err != nil {
		p.Close()
		t.Fatal("low stock count constructor failed")
	}
	tokens := make([]string, 3)
	for i := range tokens {
		if _, tokens[i], err = service.Login(ctx, credentials[i].Username, credentials[i].Password,
			fmt.Sprintf("127.0.0.%d", i+1), ""); err != nil {
			p.Close()
			t.Fatalf("low stock count fixture login %d failed: %v", i, err)
		}
	}
	t.Cleanup(p.Close)
	return &lowStockCountFixture{ctx: ctx, p: p, handler: handler, warehouse: tokens[0],
		branch: tokens[1], forced: tokens[2]}
}

// serve writes one request the way the browser writes it: the session cookie and nothing
// else, because this contract carries no body and no query.
func (f *lowStockCountFixture) serve(token, verb, target string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(verb, target, nil)
	if token != "" {
		r.AddCookie(&http.Cookie{Name: sessionCookie, Value: token})
	}
	w := httptest.NewRecorder()
	f.handler.ServeHTTP(w, r)
	return w
}

// counts reads one answer: the three counters as the panel receives them, as strings, and
// the raw keys of the payload so an invented field is visible.
func (f *lowStockCountFixture) counts(t *testing.T, token string) (map[string]json.RawMessage, map[string]int64) {
	t.Helper()
	w := f.serve(token, http.MethodGet, lowStockCountTarget)
	if w.Code != 200 {
		t.Fatalf("the counter must be answered: %d %s", w.Code, w.Body.String())
	}
	raw := map[string]json.RawMessage{}
	if err := json.Unmarshal(w.Body.Bytes(), &raw); err != nil || len(raw) != 3 {
		t.Fatalf("the counter must carry exactly three counters: %s", w.Body.String())
	}
	values := map[string]int64{}
	for _, key := range []string{"battery_count", "other_count", "total_count"} {
		var text string
		if err := json.Unmarshal(raw[key], &text); err != nil {
			t.Fatalf("the %s counter must be decimal text: %s", key, w.Body.String())
		}
		number, err := strconv.ParseInt(text, 10, 64)
		if err != nil || strconv.FormatInt(number, 10) != text {
			t.Fatalf("the %s counter must be a canonical decimal integer: %q", key, text)
		}
		values[key] = number
	}
	return raw, values
}

// lowStockRows reads the count the `low` filter answers for one location and one kind, so
// the counter is judged against the same fixture and the same predicate instead of against
// a hand-written number.
func (f *lowStockCountFixture) lowStockRows(t *testing.T, token string, location int64, kind string) int64 {
	t.Helper()
	target := fmt.Sprintf("/api/inventory?location_id=%d&stock=low", location)
	if kind != "" {
		target += "&kind=" + kind
	}
	w := f.serve(token, http.MethodGet, target)
	var page struct {
		TotalVariants int64 `json:"total_variants"`
	}
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &page) != nil {
		t.Fatalf("the low stock listing of location %d must be answered: %d %s", location, w.Code, w.Body.String())
	}
	return page.TotalVariants
}

// TestLowStockCountHTTP proves the wire contract of S7 and S8: the counter answers the
// session's own assigned location and nothing else, its three numbers are exactly the rows
// the `low` filter returns there, no parameter can name another location, and every
// refusal keeps the neighbours' shape and method discipline.
func TestLowStockCountHTTP(t *testing.T) {
	f := lowStockCounter(t, func(ctx context.Context, p *pgxpool.Pool) {
		if err := bootstrap.Initialize(ctx, p, config.LocalTrial); err != nil {
			t.Fatal("low stock count fixture initialization failed")
		}
		// One other product, written the way the catalog route writes it: the balance
		// fan-out stocks it with zero everywhere, so it is low stock in the class of its
		// own threshold and both counters are non-trivially exercised.
		var entry int64
		if err := p.QueryRow(ctx, `INSERT INTO catalog_entries(kind,name)
 VALUES('other','Agua acidulada') RETURNING id`).Scan(&entry); err != nil {
			t.Fatal("product fixture setup failed")
		}
		if _, err := p.Exec(ctx, `INSERT INTO catalog_variants(catalog_entry_id) VALUES($1)`, entry); err != nil {
			t.Fatal("product variant fixture setup failed")
		}
		// The warehouse holds no low stock at all and the branch keeps the trial's own
		// zeros: the two locations answer differently on purpose, so a counter that read
		// the wrong location, or the location of the screen, could not pass.
		if _, err := p.Exec(ctx, `UPDATE inventory_balances SET existing=100,reserved=0 WHERE location_id=1`); err != nil {
			t.Fatal("warehouse balance fixture failed")
		}
	})
	expectError := func(name string, w *httptest.ResponseRecorder, status int, code string) {
		t.Helper()
		if w.Code != status || w.Body.String() != fmt.Sprintf("{\"error\":\"%s\"}\n", code) ||
			w.Header().Get("Content-Type") != "application/json" {
			t.Fatalf("%s: status %d body %q", name, w.Code, w.Body.String())
		}
	}

	// The warehouse's assigned location holds no low stock while the branch holds some:
	// the counters say so, and they are the rows the filter answers for the same location.
	_, warehouse := f.counts(t, f.warehouse)
	if warehouse["battery_count"] != 0 || warehouse["other_count"] != 0 || warehouse["total_count"] != 0 {
		t.Fatalf("the warehouse holds no low stock, got %v", warehouse)
	}
	if rows := f.lowStockRows(t, f.warehouse, 1, string(catalog.AllKinds)); rows != 0 {
		t.Fatalf("the low filter must answer no row at the warehouse, got %d", rows)
	}
	_, branch := f.counts(t, f.branch)
	if branch["total_count"] <= 0 {
		t.Fatalf("the branch must hold low stock for this invariant to be observable: %v", branch)
	}
	for kind, key := range map[string]string{"": "battery_count", "battery": "battery_count", "other": "other_count", "all": "total_count"} {
		if rows := f.lowStockRows(t, f.branch, 2, kind); rows != branch[key] {
			t.Fatalf("the %s counter must be the rows the low filter answers at the branch: %d of %d",
				key, branch[key], rows)
		}
	}
	if branch["battery_count"]+branch["other_count"] != branch["total_count"] {
		t.Fatalf("the total must be the sum of the classes: %v", branch)
	}

	// The assigned location is the session's, so no parameter names one: a query string is
	// not part of this contract, and neither is an empty one.
	for _, query := range []string{"?location_id=1", "?location_id=2", "?branch=2", "?"} {
		expectError("query "+query, f.serve(f.warehouse, http.MethodGet, lowStockCountTarget+query), 400, "invalid_request")
	}
	// The passive read header belongs to this read -- the counter refreshes on its own --
	// and a duplicated selector is malformed, exactly like the transfers counter.
	passive := httptest.NewRequest(http.MethodGet, lowStockCountTarget, nil)
	passive.AddCookie(&http.Cookie{Name: sessionCookie, Value: f.warehouse})
	passive.Header.Add(passiveHeader, "1")
	recorder := httptest.NewRecorder()
	f.handler.ServeHTTP(recorder, passive)
	if recorder.Code != 200 || recorder.Body.String() != "{\"battery_count\":\"0\",\"other_count\":\"0\",\"total_count\":\"0\"}\n" {
		t.Fatalf("a passive read must answer the counters: %d %s", recorder.Code, recorder.Body.String())
	}
	duplicated := httptest.NewRequest(http.MethodGet, lowStockCountTarget, nil)
	duplicated.AddCookie(&http.Cookie{Name: sessionCookie, Value: f.warehouse})
	duplicated.Header.Add(passiveHeader, "1")
	duplicated.Header.Add(passiveHeader, "1")
	recorder = httptest.NewRecorder()
	f.handler.ServeHTTP(recorder, duplicated)
	expectError("duplicated passive header", recorder, 400, "invalid_request")

	// Without a session there is no assigned location to count.
	expectError("anonymous", f.serve("", http.MethodGet, lowStockCountTarget), 401, "unauthenticated")
	expectError("invalid session", f.serve("invalid", http.MethodGet, lowStockCountTarget), 401, "unauthenticated")

	// A session that still owes its password change is refused exactly where and how the
	// neighbouring inventory reads refuse it: same status, same body, and no counters. The
	// counter is judged against /api/inventory and /api/inventory/metadata on the very same
	// session, never against a hand-written shape alone.
	forced := f.serve(f.forced, http.MethodGet, lowStockCountTarget)
	for name, target := range map[string]string{
		"inventory": "/api/inventory?location_id=1",
		"metadata":  "/api/inventory/metadata",
	} {
		neighbour := f.serve(f.forced, http.MethodGet, target)
		if neighbour.Code != 403 || neighbour.Body.String() != "{\"error\":\"password_change_required\"}\n" ||
			forced.Code != neighbour.Code || forced.Body.String() != neighbour.Body.String() {
			t.Fatalf("the counter must refuse the forced password change like %s: %d %q against %d %q",
				name, forced.Code, forced.Body.String(), neighbour.Code, neighbour.Body.String())
		}
	}

	// Only the read exists, and it advertises itself.
	for _, verb := range []string{http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete, http.MethodHead} {
		w := f.serve(f.warehouse, verb, lowStockCountTarget)
		expectError(verb, w, 405, "method_not_allowed")
		if w.Header().Get("Allow") != "GET" {
			t.Fatalf("%s must advertise the only method, got %q", verb, w.Header().Get("Allow"))
		}
	}
	// There is no resource below the counter, and an ambiguous spelling of it is refused
	// before the handler can answer anything else.
	expectError("below the resource", f.serve(f.warehouse, http.MethodGet, lowStockCountTarget+"/1"), 404, "not_found")
	for _, path := range []string{"/api/inventory/low-stock/counts//", "/api/inventory/low-stock/counts/./", "/api/inventory/low-stock/counts/%2e"} {
		expectError("ambiguous path", f.serve(f.warehouse, http.MethodGet, path), 404, "not_found")
	}
	// Every other request is forwarded to the handler this contract was mounted on.
	forwarded := f.serve(f.warehouse, http.MethodGet, "/api/inventory/metadata")
	if forwarded.Code != 200 || !strings.Contains(forwarded.Body.String(), "\"brands\"") {
		t.Fatalf("an unrelated inventory read must be forwarded unchanged, got %d %q",
			forwarded.Code, forwarded.Body.String())
	}
}

// TestLowStockCountEmptyCatalog proves the counter of an installation that holds no
// catalogue at all: the payload is still the three counters, in the same numeric
// representation, and they add up to the rows the `low` filter answers.
func TestLowStockCountEmptyCatalog(t *testing.T) {
	f := lowStockCounter(t, func(ctx context.Context, p *pgxpool.Pool) {
		// Schema only: the versioned locations the sessions are assigned to and no entry,
		// variant or balance of any kind.
		if err := db.Apply(ctx, p); err != nil {
			t.Fatal("empty catalogue schema failed")
		}
		for _, location := range catalog.Locations() {
			if _, err := p.Exec(ctx, `INSERT INTO locations(id,name) VALUES($1,$2)`, location.ID, location.Name); err != nil {
				t.Fatal("empty catalogue location fixture failed")
			}
		}
	})
	expect := func(name, token string) {
		t.Helper()
		w := f.serve(token, http.MethodGet, lowStockCountTarget)
		if w.Code != 200 || w.Body.String() != "{\"battery_count\":\"0\",\"other_count\":\"0\",\"total_count\":\"0\"}\n" {
			t.Fatalf("%s: the empty catalogue must answer three zeros, got %d %s",
				name, w.Code, w.Body.String())
		}
	}
	expect("warehouse", f.warehouse)
	expect("branch", f.branch)
	for location := int64(1); location <= 2; location++ {
		if rows := f.lowStockRows(t, f.warehouse, location, string(catalog.AllKinds)); rows != 0 {
			t.Fatalf("an empty catalogue has no low stock row at location %d, got %d", location, rows)
		}
	}
}
