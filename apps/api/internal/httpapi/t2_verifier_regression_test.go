package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"luson/api/internal/auth"
)

func assertLiveSessionPayload(t *testing.T, w *httptest.ResponseRecorder, token string, accountID int) {
	t.Helper()
	obj := transferObject(t, w, 200)
	if len(obj) != 3 {
		t.Fatalf("live session payload field count = %d, want 3", len(obj))
	}
	if _, exists := obj["expires_at"]; exists {
		t.Fatal("live session payload still claims a time expiry")
	}
	var authenticated bool
	var identity auth.Identity
	var csrf string
	if json.Unmarshal(obj["authenticated"], &authenticated) != nil || !authenticated ||
		json.Unmarshal(obj["identity"], &identity) != nil || identity.AccountID != accountID || identity.Location.ID != accountID ||
		json.Unmarshal(obj["csrf_token"], &csrf) != nil || csrf != auth.CSRF(token) {
		t.Fatal("live session identity, CSRF or authenticated flag changed")
	}
}

func TestT2VerifierSessionUntilClosedRegression(t *testing.T) {
	env := eventFixture(t)
	f := env.f

	var deadlineColumns int
	if err := f.p.QueryRow(f.ctx, `SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='auth_sessions' AND column_name IN ('absolute_deadline','idle_deadline')`).Scan(&deadlineColumns); err != nil || deadlineColumns != 0 {
		t.Fatalf("session deadline columns remain: count=%d err=%v", deadlineColumns, err)
	}

	token := f.tokens[1]
	f.clock.Add(int64(10 * 365 * 24 * time.Hour))

	assertLiveSessionPayload(t, f.request(t, 2, "GET", "/api/auth/session", ""), token, 2)
	assertLiveSessionPayload(t, f.request(t, 2, "GET", "/api/auth/validate", ""), token, 2)

	replacement := byte('A')
	if token[0] == 'A' {
		replacement = 'B'
	}
	tampered := string(replacement) + token[1:]
	r := f.newRequest(0, "GET", "/api/auth/validate", "")
	r.AddCookie(&http.Cookie{Name: sessionCookie, Value: tampered})
	obj := transferObject(t, f.serve(t, r), 200)
	if len(obj) != 1 || string(obj["authenticated"]) != "false" {
		t.Fatal("tampered token accepted by validate")
	}
	r = f.newRequest(0, "GET", "/api/auth/session", "")
	r.AddCookie(&http.Cookie{Name: sessionCookie, Value: tampered})
	obj = transferObject(t, f.serve(t, r), 200)
	if len(obj) != 2 || string(obj["authenticated"]) != "false" || obj["csrf_token"] == nil || obj["expires_at"] != nil {
		t.Fatal("tampered token restored session authority")
	}
	if _, _, err := f.svc.Peek(f.ctx, tampered); !errors.Is(err, auth.ErrSession) {
		t.Fatal("tampered token remained valid to Peek")
	}

	logout := f.request(t, 2, "POST", "/api/auth/logout", "")
	if logout.Code != 204 || logout.Body.Len() != 0 {
		t.Fatalf("logout response changed: %d %q", logout.Code, logout.Body.String())
	}
	cleared := false
	for _, cookie := range logout.Result().Cookies() {
		if cookie.Name == sessionCookie && cookie.MaxAge == -1 {
			cleared = true
		}
	}
	if !cleared {
		t.Fatal("logout did not clear session cookie")
	}
	if _, _, err := f.svc.Peek(f.ctx, token); !errors.Is(err, auth.ErrSession) {
		t.Fatal("logout left passive authority")
	}
	if _, err := f.svc.Current(f.ctx, token); !errors.Is(err, auth.ErrSession) {
		t.Fatal("logout left active authority")
	}
	obj = transferObject(t, f.request(t, 2, "GET", "/api/auth/validate", ""), 200)
	if len(obj) != 1 || string(obj["authenticated"]) != "false" {
		t.Fatal("logout left validate authority")
	}
	expectTransferError(t, f.request(t, 2, "GET", "/api/inventory?location_id=2", ""), 401, "unauthenticated")
}
