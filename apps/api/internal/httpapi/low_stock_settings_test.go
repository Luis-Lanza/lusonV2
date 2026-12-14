package httpapi

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/auth"
	"luson/api/internal/auth/testpg"
	"luson/api/internal/bootstrap"
	"luson/api/internal/config"
	"luson/api/internal/inventory"
)

// lowStockSettingsTarget is the one resource of this contract (S1, S2).
const lowStockSettingsTarget = "/api/inventory/thresholds"

// lowStockSettingsFixture mounts the threshold contract on a handler built by the real
// factories, exactly as the server composes it: the session, the inventory routes and the
// security middleware come from the base, and this delivery adds its own resource.
type lowStockSettingsFixture struct {
	ctx     context.Context
	p       *pgxpool.Pool
	cfg     config.Auth
	handler http.Handler
	admin   string
	branch  string
	forced  string
}

func lowStockSettings(t *testing.T) *lowStockSettingsFixture {
	t.Helper()
	p := testpg.Open(t)
	ctx := context.Background()
	if err := bootstrap.Initialize(ctx, p, config.LocalTrial); err != nil {
		p.Close()
		t.Fatal("low stock settings fixture initialization failed")
	}
	credentials := make([]bootstrap.Credentials, 3)
	for i := range credentials {
		credentials[i] = bootstrap.Credentials{Username: "u" + testpg.Random(t)[:20], Password: testpg.Random(t)}
	}
	if err := bootstrap.Provision(ctx, p, credentials); err != nil {
		p.Close()
		t.Fatal("low stock settings fixture provisioning failed")
	}
	// The two operating accounts already changed their mandatory password; the third one is
	// the session that still owes that change.
	if _, err := p.Exec(ctx, `UPDATE auth_accounts SET must_change_password=false WHERE id IN (1,2)`); err != nil {
		p.Close()
		t.Fatal("low stock settings fixture session setup failed")
	}
	service, err := auth.New(p, nil)
	if err != nil {
		p.Close()
		t.Fatal("low stock settings fixture auth initialization failed")
	}
	cfg := transferConfig(t)
	base := New(service, cfg, inventory.New(p))
	handler, err := NewWithLowStockSettings(base, service, cfg, inventory.New(p))
	if err != nil {
		p.Close()
		t.Fatal("low stock settings constructor failed")
	}
	tokens := make([]string, 3)
	for i := range tokens {
		if _, tokens[i], err = service.Login(ctx, credentials[i].Username, credentials[i].Password,
			fmt.Sprintf("127.0.0.%d", i+1), ""); err != nil {
			p.Close()
			t.Fatalf("low stock settings fixture login %d failed: %v", i, err)
		}
	}
	t.Cleanup(p.Close)
	return &lowStockSettingsFixture{ctx: ctx, p: p, cfg: cfg, handler: handler,
		admin: tokens[0], branch: tokens[1], forced: tokens[2]}
}

// serve writes one request the way the browser writes it: the session cookie, the CSRF
// token of that session and the same-origin framing every mutation route demands.
func (f *lowStockSettingsFixture) serve(t *testing.T, token, verb, target, body string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(verb, target, strings.NewReader(body))
	r.RemoteAddr = "127.0.0.1:1234"
	r.Header.Set("Content-Type", "application/json")
	if token != "" {
		r.AddCookie(&http.Cookie{Name: sessionCookie, Value: token})
		r.Header.Set("X-CSRF-Token", auth.CSRF(token))
	}
	r.Header.Set("Origin", f.cfg.Origin)
	r.Header.Set("Sec-Fetch-Site", "same-origin")
	w := httptest.NewRecorder()
	f.handler.ServeHTTP(w, r)
	return w
}

// stored reads the pair the database holds, so a refusal is judged by what it left behind
// and not only by the status it answered.
func (f *lowStockSettingsFixture) stored(t *testing.T) (int64, int64) {
	t.Helper()
	var battery, other int64
	if err := f.p.QueryRow(f.ctx, `SELECT battery_threshold,other_threshold FROM low_stock_thresholds`).
		Scan(&battery, &other); err != nil {
		t.Fatalf("the stored pair must be readable: %v", err)
	}
	return battery, other
}

// revision reads one realtime counter: the pair is published on the scope the stock screen
// and the panel already listen to (S10).
func (f *lowStockSettingsFixture) revision(t *testing.T, scope string) int64 {
	t.Helper()
	var n int64
	if err := f.p.QueryRow(f.ctx, `SELECT revision FROM realtime_revisions WHERE scope=$1`, scope).Scan(&n); err != nil {
		t.Fatalf("the %s counter must exist: %v", scope, err)
	}
	return n
}

// TestLowStockSettingsHTTP proves the wire contract of S1, S2 and S10: the GET answers the
// pair to any authenticated session and refuses a query string, the PUT replaces it for the
// warehouse administrator only, every refusal keeps the stored pair and the published
// counter exactly as they were, and a successful write publishes the change.
func TestLowStockSettingsHTTP(t *testing.T) {
	f := lowStockSettings(t)
	expect := func(name string, w *httptest.ResponseRecorder, status int, body string) {
		t.Helper()
		if w.Code != status || w.Body.String() != body || w.Header().Get("Content-Type") != "application/json" {
			t.Fatalf("%s: status %d body %q", name, w.Code, w.Body.String())
		}
	}
	expectError := func(name string, w *httptest.ResponseRecorder, status int, code string) {
		t.Helper()
		expect(name, w, status, fmt.Sprintf("{\"error\":\"%s\"}\n", code))
	}

	// The read: the installation's pair, for the warehouse and for a branch alike.
	for name, token := range map[string]string{"warehouse": f.admin, "branch": f.branch} {
		expect("GET "+name, f.serve(t, token, http.MethodGet, lowStockSettingsTarget, ""), 200,
			"{\"battery_threshold\":3,\"other_threshold\":3}\n")
	}
	// The passive read header belongs to the GET and never renews activity; a duplicated
	// selector is malformed.
	passive := httptest.NewRequest(http.MethodGet, lowStockSettingsTarget, nil)
	passive.AddCookie(&http.Cookie{Name: sessionCookie, Value: f.admin})
	passive.Header.Add(passiveHeader, "1")
	recorder := httptest.NewRecorder()
	f.handler.ServeHTTP(recorder, passive)
	expect("passive GET", recorder, 200, "{\"battery_threshold\":3,\"other_threshold\":3}\n")
	duplicated := httptest.NewRequest(http.MethodGet, lowStockSettingsTarget, nil)
	duplicated.AddCookie(&http.Cookie{Name: sessionCookie, Value: f.admin})
	duplicated.Header.Add(passiveHeader, "1")
	duplicated.Header.Add(passiveHeader, "1")
	recorder = httptest.NewRecorder()
	f.handler.ServeHTTP(recorder, duplicated)
	expectError("duplicated passive header", recorder, 400, "invalid_request")
	// A query string is not part of this contract, and neither is an absent session.
	for _, query := range []string{"?battery_threshold=3", "?"} {
		expectError("GET query "+query, f.serve(t, f.admin, http.MethodGet, lowStockSettingsTarget+query, ""),
			400, "invalid_request")
	}
	expectError("GET anonymous", f.serve(t, "", http.MethodGet, lowStockSettingsTarget, ""), 401, "unauthenticated")

	// A session that still owes its password change is refused exactly where and how the
	// neighbouring inventory reads refuse it -- same status, same body, and before the method
	// check, so neither method tells that session anything about this resource. The answer is
	// judged against /api/inventory and /api/inventory/metadata on the very same session.
	for _, verb := range []string{http.MethodGet, http.MethodPut} {
		refused := f.serve(t, f.forced, verb, lowStockSettingsTarget, `{"battery_threshold":1,"other_threshold":1}`)
		for name, target := range map[string]string{
			"inventory": "/api/inventory?location_id=1",
			"metadata":  "/api/inventory/metadata",
		} {
			neighbour := f.serve(t, f.forced, verb, target, "")
			if neighbour.Code != 403 || neighbour.Body.String() != "{\"error\":\"password_change_required\"}\n" ||
				refused.Code != neighbour.Code || refused.Body.String() != neighbour.Body.String() {
				t.Fatalf("%s of the pair must refuse the pending password change like %s: %d %q against %d %q",
					verb, name, refused.Code, refused.Body.String(), neighbour.Code, neighbour.Body.String())
			}
		}
	}

	// The write: the administrator replaces the pair, and the screens learn it without a
	// reload (S10).
	inventory, transfers := f.revision(t, "inventory"), f.revision(t, "transfers:2")
	expect("PUT", f.serve(t, f.admin, http.MethodPut, lowStockSettingsTarget,
		`{"battery_threshold":5,"other_threshold":0}`), 200, "{\"battery_threshold\":5,\"other_threshold\":0}\n")
	if battery, other := f.stored(t); battery != 5 || other != 0 {
		t.Fatalf("the administrator's pair must be stored, got %d and %d", battery, other)
	}
	if got := f.revision(t, "inventory"); got != inventory+1 {
		t.Fatalf("a write must publish the inventory scope once, got %d from %d", got, inventory)
	}
	if got := f.revision(t, "transfers:2"); got != transfers {
		t.Fatalf("a write must not publish a branch scope, got %d from %d", got, transfers)
	}

	// Every refusal leaves the stored pair and the published counter untouched.
	refusals := []struct {
		name   string
		token  string
		body   string
		status int
		code   string
	}{
		{"no session", "", `{"battery_threshold":9,"other_threshold":9}`, 401, "unauthenticated"},
		{"branch operator", f.branch, `{"battery_threshold":9,"other_threshold":9}`, 403, "forbidden"},
		// The pending password change is refused before the administrator gate, in the
		// position the composition gives it, so this session never reaches the gate's own
		// forbidden: the same 403, with the composition's body.
		{"forced password change", f.forced, `{"battery_threshold":9,"other_threshold":9}`, 403, "password_change_required"},
		{"negative battery", f.admin, `{"battery_threshold":-1,"other_threshold":9}`, 400, "invalid_request"},
		{"negative other", f.admin, `{"battery_threshold":9,"other_threshold":-1}`, 400, "invalid_request"},
		{"fraction", f.admin, `{"battery_threshold":3.5,"other_threshold":9}`, 400, "invalid_request"},
		{"text", f.admin, `{"battery_threshold":"3","other_threshold":9}`, 400, "invalid_request"},
		{"padded", f.admin, `{"battery_threshold":03,"other_threshold":9}`, 400, "invalid_request"},
		{"missing", f.admin, `{"battery_threshold":3}`, 400, "invalid_request"},
		{"unknown key", f.admin, `{"battery_threshold":3,"other_threshold":9,"kind":"battery"}`, 400, "invalid_request"},
		{"duplicate key", f.admin, `{"battery_threshold":3,"battery_threshold":4,"other_threshold":9}`, 400, "invalid_request"},
		{"trailing input", f.admin, `{"battery_threshold":3,"other_threshold":9}{}`, 400, "invalid_request"},
		{"beyond column", f.admin, `{"battery_threshold":2147483648,"other_threshold":9}`, 400, "invalid_request"},
	}
	for _, refusal := range refusals {
		expectError(refusal.name, f.serve(t, refusal.token, http.MethodPut, lowStockSettingsTarget, refusal.body),
			refusal.status, refusal.code)
		if battery, other := f.stored(t); battery != 5 || other != 0 {
			t.Fatalf("%s must leave the pair at five and zero, got %d and %d", refusal.name, battery, other)
		}
		if got := f.revision(t, "inventory"); got != inventory+1 {
			t.Fatalf("%s must publish nothing, got %d from %d", refusal.name, got, inventory+1)
		}
	}

	// A write of the same two numbers is an audited restatement and publishes nothing.
	expect("PUT restatement", f.serve(t, f.admin, http.MethodPut, lowStockSettingsTarget,
		`{"battery_threshold":5,"other_threshold":0}`), 200, "{\"battery_threshold\":5,\"other_threshold\":0}\n")
	if got := f.revision(t, "inventory"); got != inventory+1 {
		t.Fatalf("a restatement must publish nothing, got %d from %d", got, inventory+1)
	}

	// The framing guards of every mutation route: a query string, an absent CSRF token and a
	// foreign origin are refused before the body is read.
	expectError("PUT query", f.serve(t, f.admin, http.MethodPut, lowStockSettingsTarget+"?x=1",
		`{"battery_threshold":1,"other_threshold":1}`), 400, "invalid_request")
	noCSRF := httptest.NewRequest(http.MethodPut, lowStockSettingsTarget,
		strings.NewReader(`{"battery_threshold":1,"other_threshold":1}`))
	noCSRF.AddCookie(&http.Cookie{Name: sessionCookie, Value: f.admin})
	noCSRF.Header.Set("Origin", f.cfg.Origin)
	recorder = httptest.NewRecorder()
	f.handler.ServeHTTP(recorder, noCSRF)
	expectError("PUT without CSRF", recorder, 403, "forbidden")
	foreign := httptest.NewRequest(http.MethodPut, lowStockSettingsTarget,
		strings.NewReader(`{"battery_threshold":1,"other_threshold":1}`))
	foreign.AddCookie(&http.Cookie{Name: sessionCookie, Value: f.admin})
	foreign.Header.Set("X-CSRF-Token", auth.CSRF(f.admin))
	foreign.Header.Set("Origin", "http://elsewhere.test")
	recorder = httptest.NewRecorder()
	f.handler.ServeHTTP(recorder, foreign)
	expectError("PUT foreign origin", recorder, 403, "forbidden")
	if battery, other := f.stored(t); battery != 5 || other != 0 {
		t.Fatalf("the framing refusals must leave the pair at five and zero, got %d and %d", battery, other)
	}

	// Only the two methods of this resource exist.
	for _, verb := range []string{http.MethodPost, http.MethodPatch, http.MethodDelete, http.MethodHead} {
		w := f.serve(t, f.admin, verb, lowStockSettingsTarget, "")
		expectError(verb, w, 405, "method_not_allowed")
		if w.Header().Get("Allow") != "GET, PUT" {
			t.Fatalf("%s must advertise the two methods, got %q", verb, w.Header().Get("Allow"))
		}
	}
	// A path below the resource is not part of the contract, and an ambiguous one is refused
	// before the handler can answer anything else.
	expectError("below the resource", f.serve(t, f.admin, http.MethodGet, lowStockSettingsTarget+"/1", ""), 404, "not_found")
	for _, path := range []string{"/api/inventory/thresholds//", "/api/inventory/thresholds/./", "/api/inventory/thresholds/%2e"} {
		expectError("ambiguous path", f.serve(t, f.admin, http.MethodGet, path, ""), 404, "not_found")
	}
	// Every other request is forwarded to the handler this contract was mounted on.
	forwarded := f.serve(t, f.admin, http.MethodGet, "/api/inventory/metadata", "")
	if forwarded.Code != 200 || !strings.Contains(forwarded.Body.String(), "\"brands\"") {
		t.Fatalf("an unrelated inventory read must be forwarded unchanged, got %d %q",
			forwarded.Code, forwarded.Body.String())
	}
}
