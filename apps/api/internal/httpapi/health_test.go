package httpapi_test

import (
	"context"
	"encoding/json"
	"luson/api/internal/auth"
	"luson/api/internal/auth/testpg"
	"luson/api/internal/bootstrap"
	"luson/api/internal/config"
	"luson/api/internal/httpapi"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// TestHealthPostgres pins the one unauthenticated probe of the service against
// the real PostgreSQL fixture this package already uses: it answers healthy only
// while PostgreSQL answers, needs no session, sets no cookie, writes nothing and
// publishes nothing beyond the fixed status document.
func TestHealthPostgres(t *testing.T) {
	p := testpg.Open(t)
	ctx := context.Background()
	if err := bootstrap.Initialize(ctx, p, config.LocalTrial); err != nil {
		t.Fatal("fixture initialization")
	}
	service, err := auth.New(p, nil)
	if err != nil {
		t.Fatal("auth service failed")
	}
	cfg, err := config.ParseAuth(config.LocalTrial, "http://localhost:8080", "127.0.0.1:8080", "", "")
	if err != nil {
		t.Fatal(err)
	}
	handler, err := httpapi.NewWithHealth(httpapi.New(service, cfg), p)
	if err != nil {
		t.Fatal("health composition refused a live database")
	}
	request := func(method, target string) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, target, nil)
		req.RemoteAddr = "127.0.0.1:3210"
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		return w
	}
	expectHealth := func(w *httptest.ResponseRecorder, status int, body string) {
		t.Helper()
		if w.Code != status || w.Body.String() != body {
			t.Fatalf("health = %d %q, want %d %q", w.Code, w.Body.String(), status, body)
		}
		if w.Header().Get("Content-Type") != "application/json" || w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("X-Content-Type-Options") != "nosniff" {
			t.Fatal("health response headers")
		}
		if len(w.Result().Cookies()) != 0 || w.Header().Get("Set-Cookie") != "" {
			t.Fatal("health request set a cookie")
		}
	}
	var migrations, sessions int
	if err := p.QueryRow(ctx, "SELECT count(*) FROM schema_migrations").Scan(&migrations); err != nil {
		t.Fatal(err)
	}
	// No credential of any kind: the probe is session-free, twice in a row.
	for range 2 {
		expectHealth(request(http.MethodGet, "/api/health"), 200, `{"status":"ok"}`+"\n")
	}
	// A health request must not write: the schema tracking and the session store
	// are exactly where they were before the requests.
	if err := p.QueryRow(ctx, "SELECT count(*) FROM auth_sessions").Scan(&sessions); err != nil {
		t.Fatal(err)
	}
	if after := 0; p.QueryRow(ctx, "SELECT count(*) FROM schema_migrations").Scan(&after) != nil || after != migrations || sessions != 0 {
		t.Fatal("health request wrote to the database")
	}
	// The document is fixed and minimal: no DSN, version, row count or migration
	// state, and exactly one field.
	body := strings.ToLower(request(http.MethodGet, "/api/health").Body.String())
	for _, forbidden := range []string{"postgres", "database", "dsn", "version", "migration", "schema", "rows", "count", "password", "build"} {
		if strings.Contains(body, forbidden) {
			t.Fatalf("health document published %q: %q", forbidden, body)
		}
	}
	var document map[string]any
	if json.Unmarshal([]byte(body), &document) != nil || len(document) != 1 || document["status"] != "ok" {
		t.Fatalf("health document = %q", body)
	}
	// Only GET is the probe; the fixed failure document keeps no cookie either.
	if w := request(http.MethodPost, "/api/health"); w.Code != 405 || w.Header().Get("Allow") != "GET" || len(w.Result().Cookies()) != 0 {
		t.Fatal("health method contract")
	}
	// An ambiguous health path is not_found, never a cleaned alias.
	if w := request(http.MethodGet, "/api/health/"); w.Code != 404 || w.Body.String() != `{"error":"not_found"}`+"\n" {
		t.Fatalf("ambiguity = %d %q", w.Code, w.Body.String())
	}
	// The composed auth surface is forwarded unchanged.
	if w := request(http.MethodGet, "/api/auth/session"); w.Code != 200 {
		t.Fatal("health composition changed the auth contract")
	}
	// The same handler answers unavailable while PostgreSQL does not: the ping
	// fails instead of hanging or publishing a driver detail.
	p.Close()
	expectHealth(request(http.MethodGet, "/api/health"), 503, `{"status":"unavailable"}`+"\n")
}

// hungPinger blocks like an unresponsive database and records the deadline the
// handler gave it. The safety bound only keeps a missing deadline from hanging
// the test forever; it is never reached by a bounded ping.
type hungPinger struct {
	remaining time.Duration
}

func (p *hungPinger) Ping(ctx context.Context) error {
	if deadline, ok := ctx.Deadline(); ok {
		p.remaining = time.Until(deadline)
	}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(5 * time.Second):
		return context.DeadlineExceeded
	}
}

// TestHealthPingTimeout pins the short ping budget: a hung database answers
// unavailable instead of holding the probe open, and the request still sets no
// cookie and publishes no driver detail.
func TestHealthPingTimeout(t *testing.T) {
	hung := &hungPinger{}
	handler, err := httpapi.NewWithHealth(http.NotFoundHandler(), hung)
	if err != nil {
		t.Fatal("health composition failed")
	}
	req := httptest.NewRequest(http.MethodGet, "/api/health", nil)
	w := httptest.NewRecorder()
	start := time.Now()
	handler.ServeHTTP(w, req)
	if w.Code != 503 || w.Body.String() != `{"status":"unavailable"}`+"\n" {
		t.Fatalf("bounded health = %d %q", w.Code, w.Body.String())
	}
	if len(w.Result().Cookies()) != 0 {
		t.Fatal("bounded health set a cookie")
	}
	if hung.remaining <= 0 || hung.remaining > 5*time.Second || time.Since(start) > 5*time.Second {
		t.Fatalf("ping budget = %v after %v", hung.remaining, time.Since(start))
	}
}
