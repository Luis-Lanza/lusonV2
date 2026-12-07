package httpapi

// The audience and shape contract of the dispatch acta (odd/tasks/acta-de-despacho.md), asked of
// the served route only: no assertion here reads the handler, the store or the renderer.
//
// S5: the origin, the destination and the warehouse download one identical paper, and any other
// branch gets an answer indistinguishable from the one an unknown transfer gets -- never a 403,
// which would confirm that the transfer exists. S1: pending, approved, rejected and cancelled have
// no acta, for the two parties and for the warehouse.

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"testing"
)

// actaRead drives one read through the handler itself: the fixture's serve() re-reads the whole
// stock table after every request, which a read does not need.
func actaRead(f *transferHTTPFixture, actor int, verb, path string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	f.handler.ServeHTTP(w, f.newRequest(actor, verb, path, ""))
	return w
}

// actaCreate makes one transfer and takes it through approve (when it waits for a decision) and
// dispatch, so the document that comes back left its origin.
func actaCreate(t *testing.T, f *transferHTTPFixture, creator, counterparty int, kind, key string) transferDTO {
	t.Helper()
	w := httptest.NewRecorder()
	f.handler.ServeHTTP(w, f.newRequest(creator, "POST", "/api/transfers",
		fmt.Sprintf(`{"kind":%q,"counterparty_location_id":%d,"retry_key":%q,"items":[{"variant_id":1,"quantity":"2"}]}`,
			kind, counterparty, key)))
	if w.Code != 201 {
		t.Fatalf("%s: create answered %d %s", key, w.Code, w.Body.String())
	}
	var created transferDTO
	if err := json.Unmarshal(w.Body.Bytes(), &created); err != nil {
		t.Fatalf("%s: create is not a record: %v", key, err)
	}
	f.baseline = f.stock(t)
	current := created
	if created.Status == "pending" {
		approved := decisionServe(t, f, f.newRequest(created.ApproverLocationID,
			"POST", "/api/transfers/"+created.ID+"/approve", "{}"), created)
		if err := json.Unmarshal(approved.Body.Bytes(), &current); err != nil || current.Status != "approved" {
			t.Fatalf("%s: the approval did not decide the transfer: %s", key, approved.Body.String())
		}
	}
	proof := dispatchProof(t, f, current)
	dispatched := httptest.NewRecorder()
	f.handler.ServeHTTP(dispatched, f.newRequest(current.OriginLocationID,
		"POST", "/api/transfers/"+current.ID+"/dispatch", "{}"))
	proof(dispatched)
	var record transferDTO
	if err := json.Unmarshal(dispatched.Body.Bytes(), &record); err != nil || record.Status != "in_transit" {
		t.Fatalf("%s: the dispatch did not leave its origin: %s", key, dispatched.Body.String())
	}
	return record
}

// TestTransferActAudience pins the three audiences of S5 and the states that have no acta (S1).
func TestTransferActAudience(t *testing.T) {
	const missing = "9223372036854775807"
	f := transferFixture(t)
	if _, err := f.p.Exec(f.ctx, `UPDATE auth_accounts SET display_name='Ana' WHERE id IN (1,2,3)`); err != nil {
		t.Fatal(err)
	}
	// Sucursal A asks Sucursal B: the origin is 3, the destination is 2, and the warehouse is
	// neither party -- the one configuration where the three audiences are three accounts.
	dispatched := actaCreate(t, f, 2, 3, "request_stock", "verifier-regression-acta-key")
	path := "/api/transfers/" + dispatched.ID + transferActPath

	// S5: the origin, the destination and the warehouse download one and the same document.
	var paper []byte
	for _, actor := range []int{3, 2, 1} {
		got := actaRead(f, actor, "GET", path)
		if got.Code != 200 || got.Header().Get("Content-Type") != "application/pdf" ||
			got.Header().Get("Content-Disposition") != `attachment; filename="acta-`+dispatched.Reference+`.pdf"` ||
			!bytes.HasPrefix(got.Body.Bytes(), []byte("%PDF-")) {
			t.Fatalf("account %d must download the paper: %d %q", actor, got.Code, got.Header().Get("Content-Disposition"))
		}
		if paper == nil {
			paper = got.Body.Bytes()
		} else if !bytes.Equal(paper, got.Body.Bytes()) {
			t.Fatalf("account %d downloaded a different paper", actor)
		}
	}

	// S5, S1: a branch that is not a party, and every pre-dispatch state read by anyone, answers
	// exactly what a transfer that does not exist answers, and never 403.
	pendingW := httptest.NewRecorder()
	f.handler.ServeHTTP(pendingW, f.newRequest(2, "POST", "/api/transfers",
		`{"kind":"request_stock","counterparty_location_id":3,"retry_key":"verifier-regression-pending-key","items":[{"variant_id":1,"quantity":"1"}]}`))
	if pendingW.Code != 201 {
		t.Fatalf("the pending document: %d %s", pendingW.Code, pendingW.Body.String())
	}
	var pending transferDTO
	if err := json.Unmarshal(pendingW.Body.Bytes(), &pending); err != nil {
		t.Fatal(err)
	}
	// A direct shipment from the warehouse (1) to Sucursal A (2): Sucursal B is a branch of this
	// business, a party of other transfers, and nobody in this one.
	delivery := actaCreate(t, f, 1, 2, "direct_shipment", "verifier-regression-delivery-key")
	for name, id := range map[string]string{"foreign": delivery.ID, "pending": pending.ID} {
		for _, actor := range []int{1, 2, 3} {
			got := actaRead(f, actor, "GET", "/api/transfers/"+id+transferActPath)
			if name == "foreign" && actor != 3 {
				continue // the origin and the destination download it; Sucursal B is the stranger
			}
			want := actaRead(f, actor, "GET", "/api/transfers/"+missing+transferActPath)
			if bytes.Contains(got.Body.Bytes(), []byte("%PDF-")) {
				t.Fatalf("%s served paper to account %d", name, actor)
			}
			if got.Code == 403 {
				t.Fatalf("%s answered 403 to account %d: the refusal confirms the transfer", name, actor)
			}
			if got.Code != want.Code || !bytes.Equal(got.Body.Bytes(), want.Body.Bytes()) ||
				got.Header().Get("Content-Type") != want.Header().Get("Content-Type") {
				t.Fatalf("%s to account %d answered %d %q, an unknown transfer answers %d %q",
					name, actor, got.Code, got.Body.String(), want.Code, want.Body.String())
			}
		}
	}
	// A third branch (account 3) on the same pre-dispatch document, and on the dispatched one it is
	// a party of: the state, not the caller, decides whether there is a paper.
	for _, actor := range []int{1, 2} {
		got := actaRead(f, actor, "GET", "/api/transfers/"+dispatched.ID+transferActPath)
		if got.Code != 200 {
			t.Fatalf("S5: a party lost the paper: account %d answered %d", actor, got.Code)
		}
	}
}

// TestTransferActGuards pins the shapes and verbs of the route: none of them serves paper, and
// every shape of an id that exists answers what the same shape over an unknown id answers, so a
// shape is never a way to learn that a transfer exists.
func TestTransferActGuards(t *testing.T) {
	const missing = "9223372036854775807"
	f := transferFixture(t)
	if _, err := f.p.Exec(f.ctx, `UPDATE auth_accounts SET display_name='Ana' WHERE id IN (1,2,3)`); err != nil {
		t.Fatal(err)
	}
	dispatched := actaCreate(t, f, 2, 3, "request_stock", "verifier-guards-acta-key")
	path := "/api/transfers/" + dispatched.ID + transferActPath
	unknown := actaRead(f, 2, "GET", "/api/transfers/"+missing+transferActPath)

	// Account 3 is the origin; every shape of the route that is not the document answers what the
	// same shape over an unknown id answers. (The guard runs before the audience, so a shape is never
	// a way to learn that the id exists.)
	for _, shape := range []string{"?copy=1", "?", "?id=3", "/", "/extra", ".bak", "%00"} {
		got := actaRead(f, 3, "GET", path+shape)
		want := actaRead(f, 3, "GET", "/api/transfers/"+missing+transferActPath+shape)
		if bytes.Contains(got.Body.Bytes(), []byte("%PDF-")) {
			t.Fatalf("shape %q served paper: %d", shape, got.Code)
		}
		if got.Code == 403 {
			t.Fatalf("shape %q answered 403", shape)
		}
		if got.Code != want.Code || (!bytes.Equal(got.Body.Bytes(), want.Body.Bytes()) && got.Code == 404) {
			t.Fatalf("shape %q answered %d %q, an unknown id in the same shape answers %d %q",
				shape, got.Code, got.Body.String(), want.Code, want.Body.String())
		}
	}
	for _, verb := range []string{"HEAD", "POST", "PUT", "DELETE", "PATCH", "TRACE", "OPTIONS"} {
		got := actaRead(f, 2, verb, path)
		if got.Code == 200 || (got.Code != 405 && got.Code != 404 && got.Code != 401) {
			t.Fatalf("%s is not a download: %d", verb, got.Code)
		}
		if bytes.Contains(got.Body.Bytes(), []byte("%PDF-")) {
			t.Fatalf("%s served paper", verb)
		}
	}
	for _, id := range []string{"0", "00" + dispatched.ID, "-" + dispatched.ID, dispatched.ID + ".0",
		"abc", "9223372036854775808", "99999999999999999999"} {
		got := actaRead(f, 2, "GET", "/api/transfers/"+id+transferActPath)
		if got.Code != 404 || !bytes.Equal(got.Body.Bytes(), unknown.Body.Bytes()) {
			t.Fatalf("id %q is not a document: %d %q", id, got.Code, got.Body.String())
		}
	}
	if unauth := actaRead(f, 0, "GET", path); unauth.Code != 401 {
		t.Fatalf("an unauthenticated download is 401, got %d", unauth.Code)
	}
}
