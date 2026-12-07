package httpapi

// The one 403 this route can answer comes from the account guard, which runs before the id is
// read. An existing transfer and an unknown one must be indistinguishable there: a session with a
// forced password rotation learns nothing about which ids exist.
import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestTransferActBlindRefusal(t *testing.T) {
	const missing = "9223372036854775807"
	f := transferFixture(t)
	if _, err := f.p.Exec(f.ctx, `UPDATE auth_accounts SET display_name='Ana' WHERE id IN (1,2,3)`); err != nil {
		t.Fatal(err)
	}
	dispatched := actaCreate(t, f, 2, 3, "request_stock", "verifier-forbidden-blind")
	existing := "/api/transfers/" + dispatched.ID + transferActPath
	unknown := "/api/transfers/" + missing + transferActPath

	// The account of the live session is now flagged for a forced password rotation.
	if _, err := f.p.Exec(f.ctx, `UPDATE auth_accounts SET must_change_password=true WHERE id=2`); err != nil {
		t.Fatal(err)
	}
	request := func(path string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		r := f.newRequest(0, "GET", path, "")
		r.AddCookie(&http.Cookie{Name: sessionCookie, Value: f.tokens[1]})
		f.handler.ServeHTTP(w, r)
		return w
	}
	a, b := request(existing), request(unknown)
	t.Logf("gated account: existing -> %d %q ; missing -> %d %q", a.Code, a.Body.String(), b.Code, b.Body.String())
	if a.Code == 200 || bytes.Contains(a.Body.Bytes(), []byte("%PDF-")) {
		t.Errorf("a gated account downloaded the paper")
	}
	if a.Code != b.Code || !bytes.Equal(a.Body.Bytes(), b.Body.Bytes()) {
		t.Errorf("a gated account distinguishes existing (%d %q) from missing (%d %q)",
			a.Code, a.Body.String(), b.Code, b.Body.String())
	}
	// And an anonymous caller is the same for both ids.
	anonA := httptest.NewRecorder()
	f.handler.ServeHTTP(anonA, f.newRequest(0, "GET", existing, ""))
	anonB := httptest.NewRecorder()
	f.handler.ServeHTTP(anonB, f.newRequest(0, "GET", unknown, ""))
	if anonA.Code != anonB.Code || !bytes.Equal(anonA.Body.Bytes(), anonB.Body.Bytes()) {
		t.Errorf("an anonymous caller distinguishes existing from missing")
	}
	t.Logf("anonymous: existing -> %d ; missing -> %d", anonA.Code, anonB.Code)
	f.baseline = f.stock(t)
}
