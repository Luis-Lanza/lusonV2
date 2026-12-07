package httpapi

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"luson/api/internal/transfers"
)

// TestTransferActFilename pins the stable download name of the act (S7): the reference the
// transfer already has, ASCII only, exactly as the design artboard names it. A reference that is
// not the frozen format cannot name a file, so it fails closed instead of writing a path.
func TestTransferActFilename(t *testing.T) {
	for _, test := range []struct {
		reference string
		want      string
	}{
		{"TR-418", "acta-TR-418.pdf"},
		{"TR-006", "acta-TR-006.pdf"},
		{"TR-9007199254740993", "acta-TR-9007199254740993.pdf"},
	} {
		name, ok := transferActFilename(test.reference)
		if !ok || name != test.want {
			t.Fatalf("%q must name the file %q, got %q %v", test.reference, test.want, name, ok)
		}
	}
	for _, reference := range []string{"", " ", "TR-", "TR-18", "TR-A18", "TR-418.pdf", "TR-418\n",
		"TR-418/../x", "../TR-418", "acta-TR-418.pdf", strings.Repeat("9", 33)} {
		if name, ok := transferActFilename(reference); ok {
			t.Fatalf("%q must not name a file, got %q", reference, name)
		}
	}
}

// transferActDispatched provisions one dispatched request of stock: the creator asks the
// counterparty for it, and the origin -- the counterparty, which is also the approver of a request
// of stock -- approves and dispatches it. Both branches have a name on the paper.
func transferActDispatched(t *testing.T, f *transferHTTPFixture, creator, counterparty int, key string) transferDTO {
	t.Helper()
	body := fmt.Sprintf(`{"kind":"request_stock","counterparty_location_id":%d,"retry_key":%q,`+
		`"items":[{"variant_id":2,"quantity":"1"},{"variant_id":1,"quantity":"1"}]}`, counterparty, key)
	created := transferWireRecord(t, f.request(t, creator, "POST", "/api/transfers", body), 201)
	if created.OriginLocationID != counterparty || created.DestinationLocationID != creator || created.Status != "pending" {
		t.Fatalf("the fixture's transfer is not the one it asked for: %+v", created)
	}
	path := "/api/transfers/" + created.ID
	approved := decisionServe(t, f, f.newRequest(counterparty, "POST", path+"/approve", "{}"), created)
	var outcome transferDTO
	if err := json.Unmarshal(approved.Body.Bytes(), &outcome); err != nil {
		t.Fatalf("the fixture's approval is not the transfer record: %v", err)
	}
	proof := dispatchProof(t, f, outcome)
	w := httptest.NewRecorder()
	f.handler.ServeHTTP(w, f.newRequest(counterparty, "POST", path+"/dispatch", "{}"))
	proof(w)
	var dispatched transferDTO
	if err := json.Unmarshal(w.Body.Bytes(), &dispatched); err != nil || dispatched.Status != "in_transit" {
		t.Fatalf("the fixture's dispatch did not leave the origin: %v", err)
	}
	return dispatched
}

// transferActDownload downloads the act and asserts the whole download contract of the paper: the
// document itself, its stable file name and the headers a client saves it with.
func transferActDownload(t *testing.T, f *transferHTTPFixture, actor int, path, reference string) []byte {
	t.Helper()
	w := f.serve(t, f.newRequest(actor, "GET", path, ""))
	if w.Code != 200 {
		t.Fatalf("account %d must download the act: %d %s", actor, w.Code, w.Body.String())
	}
	if got := w.Header().Get("Content-Type"); got != "application/pdf" {
		t.Fatalf("the act is a PDF, got %q", got)
	}
	if got, want := w.Header().Get("Content-Disposition"), `attachment; filename="acta-`+reference+`.pdf"`; got != want {
		t.Fatalf("the act has no stable file name: got %q, want %q", got, want)
	}
	if got := w.Header().Get("Content-Length"); got != fmt.Sprint(w.Body.Len()) {
		t.Fatalf("the act publishes the wrong length: %q for %d bytes", got, w.Body.Len())
	}
	pdf := w.Body.Bytes()
	if !bytes.HasPrefix(pdf, []byte("%PDF-")) {
		t.Fatalf("the act is not a PDF: %q", string(pdf[:min(16, len(pdf))]))
	}
	return pdf
}

// transferActID reads the decimal id the API publishes as the store's own int64, so a test can name
// the same row through the package's reads.
func transferActID(t *testing.T, id string) int64 {
	t.Helper()
	value, err := strconv.ParseInt(id, 10, 64)
	if err != nil || value < 1 {
		t.Fatalf("the published transfer id is not a positive number: %q %v", id, err)
	}
	return value
}

// TestTransferActOverPostgreSQL proves the contract of the route on the admitted fixture: the act
// of a dispatched transfer is downloadable by its origin branch, its destination branch and the
// warehouse, a branch that is none of the three answers exactly what an unknown transfer answers,
// and a transfer that never left its origin has no act at all (S1, S5, S6, S14).
func TestTransferActOverPostgreSQL(t *testing.T) {
	f := transferFixture(t)
	// The paper prints the person who dispatched, so this fixture names the two dispatchers before
	// their dispatch.
	if _, err := f.p.Exec(f.ctx, `UPDATE auth_accounts SET display_name='Ana' WHERE id IN (1,2)`); err != nil {
		t.Fatalf("the dispatchers of the fixture could not be named: %v", err)
	}

	// A transfer between the two branches, where the warehouse is neither the origin nor the
	// destination: it is the third audience of S5, which audits it without being a party.
	branchToBranch := transferActDispatched(t, f, 3, 2, "transfer-act-key-0001")
	acta := "/api/transfers/" + branchToBranch.ID + transferActPath
	origin := transferActDownload(t, f, 2, acta, branchToBranch.Reference)
	destination := transferActDownload(t, f, 3, acta, branchToBranch.Reference)
	warehouse := transferActDownload(t, f, 1, acta, branchToBranch.Reference)
	if !bytes.Equal(origin, destination) || !bytes.Equal(origin, warehouse) {
		t.Fatal("the three audiences downloaded different papers")
	}
	// The paper is the act of that transfer and of no other: the reference the transfer already has,
	// the two branch names, and the legend that says what this paper is and is not (S7, S8, S14).
	drawn := receiptDrawn(origin)
	for _, want := range []string{branchToBranch.Reference, "Sucursal A", "Sucursal B", "ACTA DE DESPACHO",
		"No es comprobante de venta ni factura fiscal"} {
		if !strings.Contains(drawn, want) {
			t.Fatalf("the downloaded act does not draw %q:\n%s", want, drawn)
		}
	}

	// A transfer from the warehouse to a branch, where the third branch is neither side and is not
	// the warehouse either: it learns nothing, with the answer an unknown transfer answers.
	fromWarehouse := transferActDispatched(t, f, 2, 1, "transfer-act-key-0002")
	warehouseActa := "/api/transfers/" + fromWarehouse.ID + transferActPath
	transferActDownload(t, f, 1, warehouseActa, fromWarehouse.Reference)
	transferActDownload(t, f, 2, warehouseActa, fromWarehouse.Reference)
	before := fenceSnapshot(t, f)
	foreign := f.serve(t, f.newRequest(3, "GET", warehouseActa, ""))
	expectTransferError(t, foreign, 404, "not_found")
	missing := f.serve(t, f.newRequest(2, "GET", "/api/transfers/9223372036854775807"+transferActPath, ""))
	expectTransferError(t, missing, 404, "not_found")
	// The warehouse's own read refuses a transfer that is not there instead of loading nothing.
	expectTransferError(t, f.request(t, 1, "GET", "/api/transfers/9223372036854775807"+transferActPath, ""), 404, "not_found")
	if foreign.Body.String() != missing.Body.String() || bytes.Contains(foreign.Body.Bytes(), []byte("%PDF-")) {
		t.Fatal("the refusal revealed that the transfer exists or carried paper")
	}
	// The guards of the other documents: no query string, one method, a session, and a segment that
	// is not a transfer id is a document that does not exist.
	expectTransferError(t, f.request(t, 2, "GET", acta+"?copy=branch", ""), 400, "invalid_request")
	expectTransferError(t, f.request(t, 2, "GET", acta+"?", ""), 400, "invalid_request")
	expectTransferError(t, f.request(t, 2, "GET", "/api/transfers/01"+transferActPath, ""), 404, "not_found")
	if w := f.request(t, 2, "POST", acta, "{}"); w.Code != 405 || w.Header().Get("Allow") != "GET" {
		t.Fatalf("the act admits one method: %d %q", w.Code, w.Header().Get("Allow"))
	}
	expectTransferError(t, f.request(t, 0, "GET", acta, ""), 401, "unauthenticated")
	if fenceSnapshot(t, f) != before {
		t.Fatal("a refused act changed the persisted state")
	}

	// A transfer that never left its origin has no act (S1): pending is not a paper, and the answer
	// is the same not-found, for the branch that asked and for the warehouse that holds the stock.
	pending := transferWireRecord(t, f.request(t, 2, "POST", "/api/transfers",
		strings.Replace(validTransferJSON, "http-retry-key-00001", "transfer-act-pending-key", 1)), 201)
	for _, actor := range []int{1, 2} {
		expectTransferError(t, f.request(t, actor, "GET", "/api/transfers/"+pending.ID+transferActPath, ""), 404, "not_found")
	}

	// The warehouse's unscoped read is the audience and never the state: a cancelled transfer between
	// two other branches loads through it and still has no act, because nothing was dispatched.
	cancelled := transferWireRecord(t, f.request(t, 3, "POST", "/api/transfers",
		`{"kind":"request_stock","counterparty_location_id":2,"retry_key":"transfer-act-cancelled-key",`+
			`"items":[{"variant_id":1,"quantity":"1"}]}`), 201)
	if cancelled.OriginLocationID != 2 || cancelled.DestinationLocationID != 3 || cancelled.Status != "pending" {
		t.Fatalf("the fixture's cancelled transfer is not the branch-to-branch one: %+v", cancelled)
	}
	if w := f.request(t, 3, "POST", "/api/transfers/"+cancelled.ID+"/cancel", "{}"); w.Code != 200 {
		t.Fatalf("the fixture's cancellation is not admitted: %d %s", w.Code, w.Body.String())
	}
	unscoped := transfers.New(f.p)
	if record, err := unscoped.DocumentRecord(f.ctx, transferActID(t, cancelled.ID)); err != nil || record.Status != "cancelled" {
		t.Fatalf("the unscoped read must load the cancelled row: %v %+v", err, record)
	}
	for _, actor := range []int{1, 2, 3} {
		expectTransferError(t, f.request(t, actor, "GET", "/api/transfers/"+cancelled.ID+transferActPath, ""), 404, "not_found")
	}

	// The unscoped read is never reachable by a branch account: branch 3 is not a party of the
	// dispatched transfer it answers not_found for, even though that read loads the very same row.
	dispatchedID := transferActID(t, fromWarehouse.ID)
	if record, err := unscoped.DocumentRecord(f.ctx, dispatchedID); err != nil || record.Status != "in_transit" {
		t.Fatalf("the unscoped read must load the dispatched row: %v %+v", err, record)
	}
	expectTransferError(t, f.request(t, 3, "GET", warehouseActa, ""), 404, "not_found")
	// The same row and the same guard for the account that audits it: the warehouse does download it.
	transferActDownload(t, f, 1, warehouseActa, fromWarehouse.Reference)

	// A dispatched transfer really happened, so it always has a paper: an account created without a
	// display name is named by its username, exactly as the screen names it, and the act is a
	// download like any other (S6).
	if _, err := f.p.Exec(f.ctx, `UPDATE auth_accounts SET display_name='' WHERE id=2`); err != nil {
		t.Fatalf("the nameless dispatcher of the fixture could not be set: %v", err)
	}
	var dispatcherUsername string
	if err := f.p.QueryRow(f.ctx, `SELECT username FROM auth_accounts WHERE id=2`).Scan(&dispatcherUsername); err != nil {
		t.Fatalf("the dispatcher's username could not be read: %v", err)
	}
	nameless := transferActDispatched(t, f, 3, 2, "transfer-act-key-0003")
	namelessPaper := transferActDownload(t, f, 2, "/api/transfers/"+nameless.ID+transferActPath, nameless.Reference)
	if drawn := receiptDrawn(namelessPaper); !strings.Contains(drawn, dispatcherUsername) {
		t.Fatalf("the act of a nameless account does not draw the username %q:\n%s", dispatcherUsername, drawn)
	}

	// The state that really has no person -- a dispatch whose own activity is gone -- cannot print a
	// paper, and the client can do nothing about it: the refusal is the house envelope's outage.
	transferActDropDispatchActivity(t, f, transferActID(t, nameless.ID))
	expectTransferError(t, f.request(t, 2, "GET", "/api/transfers/"+nameless.ID+transferActPath, ""), 503, "service_unavailable")
}

// transferActDropDispatchActivity states the one dispatched shape the product never writes: the
// transfer left its origin but the activity that says who dispatched is gone, so the paper has no
// person at all. The history is append-only, so the fixture disables its own trigger for the one
// delete and restores it before the route is asked anything.
func transferActDropDispatchActivity(t *testing.T, f *transferHTTPFixture, id int64) {
	t.Helper()
	if _, err := f.p.Exec(f.ctx, `ALTER TABLE transfer_personal_activity
 DISABLE TRIGGER protect_transfer_personal_activity`); err != nil {
		t.Fatalf("the fixture could not state a dispatch without its activity: %v", err)
	}
	_, deleteErr := f.p.Exec(f.ctx, `DELETE FROM transfer_personal_activity WHERE request_id=$1 AND action='dispatch'`, id)
	if _, restore := f.p.Exec(f.ctx, `ALTER TABLE transfer_personal_activity
 ENABLE TRIGGER protect_transfer_personal_activity`); restore != nil {
		t.Fatalf("the fixture could not restore the history's protection: %v", restore)
	}
	if deleteErr != nil {
		t.Fatalf("the fixture could not remove the dispatch activity: %v", deleteErr)
	}
}
