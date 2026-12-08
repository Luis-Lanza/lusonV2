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
	"luson/api/internal/config"
	"luson/api/internal/inventory"
	"luson/api/internal/ledger"
	"luson/api/internal/testpg"
	"luson/api/internal/transfers"
)

// The warehouse audit contract is tested in three layers: the framing of its own path and constructor
// without a database, the audience and filters it shares with the ledger over a real PostgreSQL, and
// the exact shape of what it publishes. Nothing is proven by a fake: the rows are the transfers the
// product's own HTTP contract wrote.

// warehouseRowKeys is the frozen key set of one row. A key this contract did not write is a failure and
// not something a screen could quietly read -- and, on purpose, there is no "acta available" boolean in
// it: whether an acta exists stays the acta route's own authority (S5).
var (
	warehousePageKeys = []string{"page", "page_size", "status", "total_count", "records"}
	warehouseRowKeys  = []string{"id", "reference", "kind", "status", "origin_location_id",
		"origin_location_name", "destination_location_id", "destination_location_name", "created_at",
		"line_count", "units"}
	// warehouseDispatchedRowKeys is the same set plus the one optional fact S5 reads back.
	warehouseDispatchedRowKeys = append(append([]string{}, warehouseRowKeys...), "dispatched_at")
)

// warehouseBolivia is the fixed offset the whole product places the calendar on, stated here so the
// fixture writes the same days the read is asked for.
var warehouseBolivia = time.FixedZone("America/La_Paz", -4*60*60)

// boliviaInstant reads one Bolivia wall-clock instant of a named day.
func boliviaInstant(year int, month time.Month, day, hour, minute int) time.Time {
	return time.Date(year, month, day, hour, minute, 0, 0, warehouseBolivia)
}

// warehouseHTTPFixture mounts this contract on the same composed chain the server builds, wrapped
// exactly like the ledger, so a test drives the handler the warehouse actually reaches.
type warehouseHTTPFixture struct {
	ctx     context.Context
	p       *pgxpool.Pool
	cfg     config.Auth
	handler http.Handler
	// ledger is the neighbouring contract, mounted on the same composed chain, so a refusal is read
	// from the surface that states it instead of being retyped here.
	ledger http.Handler
	tokens []string
}

func warehouseFixture(t *testing.T) *warehouseHTTPFixture {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	t.Cleanup(cancel)
	p := testpg.Open(t)
	if bootstrap.Initialize(ctx, p, config.LocalTrial) != nil {
		t.Fatal("warehouse audit HTTP fixture initialization failed")
	}
	credentials := make([]bootstrap.Credentials, 3)
	for i := range credentials {
		credentials[i] = bootstrap.Credentials{Username: "u" + testpg.Random(t)[:20], Password: testpg.Random(t)}
	}
	if bootstrap.Provision(ctx, p, credentials) != nil {
		t.Fatal("warehouse audit HTTP provisioning failed")
	}
	// These fixtures model operators who completed their initial password change; the temporary session
	// is proven separately, by flipping the flag of a real session.
	if _, err := p.Exec(ctx, `UPDATE auth_accounts SET must_change_password=false`); err != nil {
		t.Fatal("warehouse audit HTTP operational setup failed")
	}
	svc, err := auth.New(p, nil)
	if err != nil {
		t.Fatal("warehouse audit HTTP auth fixture failed")
	}
	f := &warehouseHTTPFixture{ctx: ctx, p: p, cfg: transferConfig(t), tokens: make([]string, 3)}
	for i, c := range credentials {
		_, token, err := svc.Login(ctx, c.Username, c.Password, fmt.Sprintf("127.0.0.%d", i+1), "")
		if err != nil {
			t.Fatal("warehouse audit HTTP login failed")
		}
		f.tokens[i] = token
	}
	base, err := NewWithTransfers(svc, f.cfg, inventory.New(p), transfers.New(p))
	if err != nil {
		t.Fatal("warehouse audit HTTP base constructor failed")
	}
	f.handler, err = NewWithWarehouseTransfers(base, svc, f.cfg, transfers.New(p))
	if err != nil {
		t.Fatal("warehouse audit HTTP constructor failed")
	}
	// The ledger is mounted beside this contract on the same chain, so a refusal can be read from the
	// contract that states it instead of being retyped here.
	f.ledger, err = NewWithLedger(f.handler, svc, f.cfg, ledger.New(p))
	if err != nil {
		t.Fatal("warehouse audit HTTP ledger mount failed")
	}
	return f
}

func (f *warehouseHTTPFixture) request(actor int, verb, path, body string) *http.Request {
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

func (f *warehouseHTTPFixture) serve(t *testing.T, r *http.Request) *httptest.ResponseRecorder {
	t.Helper()
	w := httptest.NewRecorder()
	f.handler.ServeHTTP(w, r)
	if w.Header().Get("Cache-Control") != "no-store" ||
		w.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatal("the warehouse audit wrapper must keep the response headers")
	}
	return w
}

// snapshot captures the headers and lines of the universe, so a refused request and an admitted read
// are both proven to leave the transfers untouched.
func (f *warehouseHTTPFixture) snapshot(t *testing.T) string {
	t.Helper()
	var data string
	err := f.p.QueryRow(f.ctx, `SELECT jsonb_build_object(
  'requests',(SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.id),'[]'::jsonb) FROM transfer_requests r),
  'items',(SELECT coalesce(jsonb_agg(to_jsonb(i) ORDER BY i.request_id,i.variant_id),'[]'::jsonb) FROM transfer_request_items i))::text`).Scan(&data)
	if err != nil {
		t.Fatal("warehouse audit snapshot failed")
	}
	return data
}

// create writes one real branch request through the product's own HTTP contract and returns its id.
func (f *warehouseHTTPFixture) create(t *testing.T, actor, counterparty int, key string) int64 {
	t.Helper()
	body := fmt.Sprintf(`{"kind":"request_stock","counterparty_location_id":%d,`+
		`"retry_key":%q,"items":[{"variant_id":1,"quantity":"1"}]}`, counterparty, key)
	w := f.serve(t, f.request(actor, "POST", "/api/transfers", body))
	if w.Code != 201 {
		t.Fatalf("the transfer of actor %d must be created: %d %s", actor, w.Code, w.Body.String())
	}
	var record struct {
		ID string `json:"id"`
	}
	if json.Unmarshal(w.Body.Bytes(), &record) != nil {
		t.Fatalf("the created transfer is not decodable: %s", w.Body.String())
	}
	id, err := strconv.ParseInt(record.ID, 10, 64)
	if err != nil || id < 1 {
		t.Fatalf("the created transfer published no identity: %q", record.ID)
	}
	return id
}

// approve and dispatch move one request through the lifecycle the product already writes, so every
// state of the universe is a real one.
func (f *warehouseHTTPFixture) approve(t *testing.T, actor int, id int64) {
	t.Helper()
	if w := f.serve(t, f.request(actor, "POST",
		fmt.Sprintf("/api/transfers/%d/approve", id), "{}")); w.Code != 200 {
		t.Fatalf("the approval of transfer %d must be stated: %d %s", id, w.Code, w.Body.String())
	}
}

func (f *warehouseHTTPFixture) dispatch(t *testing.T, actor int, id int64) {
	t.Helper()
	if w := f.serve(t, f.request(actor, "POST",
		fmt.Sprintf("/api/transfers/%d/dispatch", id), "{}")); w.Code != 200 {
		t.Fatalf("the dispatch of transfer %d must be stated: %d %s", id, w.Code, w.Body.String())
	}
}

// backdate states the creation instant of one header, which the schema stamps from now(): one SQL
// statement disables the row triggers for its own length and leaves every other rule exactly as it was.
// It is how the calendar, and never the wall clock, becomes the axis of a range test.
func (f *warehouseHTTPFixture) backdate(t *testing.T, id int64, at time.Time) {
	t.Helper()
	statement := fmt.Sprintf(`DO $$
 BEGIN
  ALTER TABLE transfer_requests DISABLE TRIGGER USER;
  UPDATE transfer_requests SET created_at='%s' WHERE id=%d;
  ALTER TABLE transfer_requests ENABLE TRIGGER USER;
 END $$`, at.UTC().Format("2006-01-02 15:04:05.999999-07:00"), id)
	if _, err := f.p.Exec(f.ctx, statement); err != nil {
		t.Fatalf("the creation instant of transfer %d could not be stated: %v", id, err)
	}
}

// warehouseAnswer is the answer as a client reads it, decoded strictly.
type warehouseAnswer struct {
	Page       int64             `json:"page"`
	PageSize   int               `json:"page_size"`
	Status     string            `json:"status"`
	TotalCount string            `json:"total_count"`
	Records    []json.RawMessage `json:"records"`
}

// answer drives one read and decodes it strictly, so a key this contract did not write fails here
// instead of reaching a screen.
func (f *warehouseHTTPFixture) answer(t *testing.T, query string) warehouseAnswer {
	t.Helper()
	w := f.serve(t, f.request(1, "GET", warehouseTransfersPath+query, ""))
	if w.Code != http.StatusOK {
		t.Fatalf("the warehouse audit read answered %d: %s", w.Code, w.Body.String())
	}
	decoder := json.NewDecoder(strings.NewReader(w.Body.String()))
	decoder.DisallowUnknownFields()
	var decoded warehouseAnswer
	if err := decoder.Decode(&decoded); err != nil {
		t.Fatalf("the warehouse audit answer is not the contract's: %v (%s)", err, w.Body.String())
	}
	return decoded
}

// ids is the page's own order as identities: the order is part of the contract, so a test states the
// list it expects instead of a set any order would satisfy.
func (a warehouseAnswer) ids(t *testing.T) []string {
	t.Helper()
	ids := make([]string, 0, len(a.Records))
	for _, raw := range a.Records {
		var row struct {
			ID string `json:"id"`
		}
		if json.Unmarshal(raw, &row) != nil {
			t.Fatalf("a row of the answer is not decodable: %s", raw)
		}
		ids = append(ids, row.ID)
	}
	return ids
}

// total reads the published count of the whole filtered set.
func (a warehouseAnswer) total(t *testing.T) int64 {
	t.Helper()
	total, err := strconv.ParseInt(a.TotalCount, 10, 64)
	if err != nil || total < 0 {
		t.Fatalf("the answer publishes no count of its filtered set: %q", a.TotalCount)
	}
	return total
}

// warehouseIdentity is the one identity this contract writes on the wire for a row.
func warehouseIdentity(id int64) string { return strconv.FormatInt(id, 10) }

// ledgerRefusal drives the ledger's own read for the same actor and returns the exact refusal it gives,
// so a test proves the two refusals are one pair instead of two behaviours that merely look alike.
func (f *warehouseHTTPFixture) ledgerRefusal(t *testing.T, actor int) (int, string) {
	t.Helper()
	w := httptest.NewRecorder()
	f.ledger.ServeHTTP(w, f.request(actor, "GET", ledgerPath+"?window=today", ""))
	return w.Code, w.Body.String()
}

// TestWarehouseTransfersConstructor proves the composition contract without a database: a missing
// dependency and a configuration that does not round-trip are broken compositions and never a silently
// unwrapped handler, and a path this contract does not own keeps flowing to the handler it wrapped.
func TestWarehouseTransfersConstructor(t *testing.T) {
	cfg := transferConfig(t)
	store := transfers.New(&pgxpool.Pool{})
	base := &closingRecorder{}
	if h, err := NewWithWarehouseTransfers(nil, &auth.Service{}, cfg, store); err == nil || h != nil {
		t.Fatal("a nil base handler must be refused")
	}
	if h, err := NewWithWarehouseTransfers(base, nil, cfg, store); err == nil || h != nil {
		t.Fatal("a nil auth service must be refused")
	}
	if h, err := NewWithWarehouseTransfers(base, &auth.Service{}, cfg, nil); err == nil || h != nil {
		t.Fatal("a nil transfer store must be refused")
	}
	if h, err := NewWithWarehouseTransfers(base, &auth.Service{}, config.Auth{}, store); err == nil || h != nil {
		t.Fatal("an inconsistent auth configuration must be refused")
	}
	handler, err := NewWithWarehouseTransfers(base, &auth.Service{}, cfg, store)
	if err != nil || handler == nil {
		t.Fatalf("the audit constructor is unavailable: %v", err)
	}
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, httptest.NewRequest("GET", "/api/inventory", nil))
	if base.calls != 1 || base.path != "/api/inventory" || w.Code != http.StatusNoContent {
		t.Fatalf("a foreign path was claimed by the audit wrapper: %d %s", w.Code, base.path)
	}
	if w.Header().Get("Cache-Control") != "no-store" ||
		w.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatal("the wrapper must set its headers on every request")
	}
}

// TestWarehouseTransfersAmbiguousPathsNeverReachTheHandler proves the one literal this wrapper owns is
// the only spelling it admits, exactly like the ledger: an ambiguous alias is not_found and never a
// cleaned path that reaches the handler.
func TestWarehouseTransfersAmbiguousPathsNeverReachTheHandler(t *testing.T) {
	base := &closingRecorder{}
	handler, err := NewWithWarehouseTransfers(base, &auth.Service{}, transferConfig(t),
		transfers.New(&pgxpool.Pool{}))
	if err != nil {
		t.Fatalf("the audit constructor is unavailable: %v", err)
	}
	for _, target := range []string{
		"/api/warehouse/transfers/", "/api/warehouse//transfers", "/api/./warehouse/transfers",
		"/api/warehouse/transfers%2F", "/api/warehouse/%74ransfers", "/api/warehouse/transfers\\",
		"/api/warehouse/transfers//", "/api/../api/warehouse/transfers",
		"/api/warehouse/transfers/../transfers", "/api/warehouse/transfers/.",
	} {
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest("GET", target, nil))
		if w.Code != http.StatusNotFound || w.Body.String() != "{\"error\":\"not_found\"}\n" {
			t.Fatalf("%s must be refused as ambiguous, got %d %s", target, w.Code, w.Body.String())
		}
	}
	// A NUL cannot travel through httptest.NewRequest, so the path is stated as the server would hold it.
	nul := httptest.NewRecorder()
	handler.ServeHTTP(nul, &http.Request{Method: "GET", URL: &url.URL{Path: warehouseTransfersPath + "\x00"}})
	if nul.Code != http.StatusNotFound || nul.Body.String() != "{\"error\":\"not_found\"}\n" {
		t.Fatalf("a NUL in the audit path must be refused, got %d %s", nul.Code, nul.Body.String())
	}
	if base.calls != 0 {
		t.Fatalf("an ambiguous audit path reached the wrapped handler %d times", base.calls)
	}
	// A path that is not a spelling of this literal is forwarded even when it is close.
	for _, target := range []string{"/api/warehouse/transfersx", "/api/warehouse", "/api/inventory",
		"/api/ledger", "/api/transfers"} {
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest("GET", target, nil))
		if w.Code != http.StatusNoContent {
			t.Fatalf("%s must be forwarded to the composed handler, got %d", target, w.Code)
		}
	}
	if base.calls != 5 {
		t.Fatalf("the wrapper did not forward every foreign path: %d", base.calls)
	}
}

// TestTheAuditRefusesWhatTheLedgerRefuses proves S3 through the composed handler: a branch, a session
// that must still change its password and a request with no session get exactly the refusal
// `GET /api/ledger` gives them -- the same status code and the same body -- because there is one
// permission and therefore one refusal.
func TestTheAuditRefusesWhatTheLedgerRefuses(t *testing.T) {
	f := warehouseFixture(t)
	for _, actor := range []int{2, 3, 0} {
		wantStatus, wantBody := f.ledgerRefusal(t, actor)
		if wantStatus != 403 && wantStatus != 401 {
			t.Fatalf("actor %d must be refused by the ledger: %d %s", actor, wantStatus, wantBody)
		}
		w := f.serve(t, f.request(actor, "GET", warehouseTransfersPath, ""))
		if w.Code != wantStatus || w.Body.String() != wantBody {
			t.Fatalf("actor %d: the audit answered %d %s, the ledger answers %d %s",
				actor, w.Code, w.Body.String(), wantStatus, wantBody)
		}
	}
	// The administrator reads this contract when the session is complete, and that read is what the
	// pending case is compared against.
	if w := f.serve(t, f.request(1, "GET", warehouseTransfersPath, "")); w.Code != 200 {
		t.Fatalf("the administrator must read the audit, got %d %s", w.Code, w.Body.String())
	}
	// A warehouse session whose password change is still pending is refused exactly like a branch.
	if _, err := f.p.Exec(f.ctx, `UPDATE auth_accounts SET must_change_password=true WHERE id=1`); err != nil {
		t.Fatal("the fixture could not withhold the warehouse password change")
	}
	// The token was issued with the flag clear, so the pending state is read from the session the account
	// still holds: the read is the one that judges it, and nothing about the account's credential changes.
	t.Cleanup(func() {
		if _, err := f.p.Exec(context.Background(),
			`UPDATE auth_accounts SET must_change_password=false WHERE id=1`); err != nil {
			t.Log("the fixture could not restore the warehouse password state")
		}
	})
	// The pending refusal is the ledger's own, whatever it is: read it from the ledger and demand the
	// audit answer the same pair.
	pendingStatus, pendingBody := f.ledgerRefusal(t, 1)
	w := f.serve(t, f.request(1, "GET", warehouseTransfersPath, ""))
	if w.Code != pendingStatus || w.Body.String() != pendingBody {
		t.Fatalf("a password-pending warehouse session answered %d %s, the ledger answers %d %s",
			w.Code, w.Body.String(), pendingStatus, pendingBody)
	}
	if pendingStatus != 403 || pendingBody != "{\"error\":\"forbidden\"}\n" {
		t.Fatalf("the ledger must forbid a password-pending session: %d %s", pendingStatus, pendingBody)
	}
	// The flag is restored at once, not at the end of the test: every assertion below describes a
	// completed session, and the composed chain answers a pending one with its own preflight code.
	if _, err := f.p.Exec(f.ctx, `UPDATE auth_accounts SET must_change_password=false WHERE id=1`); err != nil {
		t.Fatal("the fixture could not restore the warehouse password state")
	}
	// A non-provisioned session -- a well-formed token the service cannot resolve -- is that same pair.
	stray := func() *http.Request {
		r := f.request(0, "GET", warehouseTransfersPath, "")
		r.AddCookie(&http.Cookie{Name: sessionCookie, Value: strings.Repeat("A", 43)})
		return r
	}
	ledgerStray := httptest.NewRecorder()
	f.ledger.ServeHTTP(ledgerStray, func() *http.Request {
		r := f.request(0, "GET", ledgerPath+"?window=today", "")
		r.AddCookie(&http.Cookie{Name: sessionCookie, Value: strings.Repeat("A", 43)})
		return r
	}())
	if got := f.serve(t, stray()); got.Code != ledgerStray.Code || got.Body.String() != ledgerStray.Body.String() {
		t.Fatalf("a non-provisioned session answered %d %s, the ledger answers %d %s",
			got.Code, got.Body.String(), ledgerStray.Code, ledgerStray.Body.String())
	}
	// Mounting the audit relaxed nothing (S9): a branch is still refused the administration, and the
	// participant list still refuses the warehouse a transfer it is not a party to -- which is exactly the
	// gap this route exists to close, stated against the surface that keeps it.
	branchOnAdmin := f.serve(t, f.request(2, "GET", "/api/admin/accounts", ""))
	closingFailureBody(t, branchOnAdmin, 403, `{"error":"forbidden"}`)
	foreign := f.create(t, 2, 3, "wh-http-refusals-foreign-0001")
	participant := f.serve(t, f.request(1, "GET", "/api/transfers?status=all", ""))
	if participant.Code != 200 {
		t.Fatalf("the participant list must answer its own contract: %d %s", participant.Code, participant.Body.String())
	}
	if strings.Contains(participant.Body.String(), fmt.Sprintf(`"id":"%s"`, warehouseIdentity(foreign))) {
		t.Fatalf("the participant list must keep hiding a transfer the warehouse is not a party to: %s",
			participant.Body.String())
	}
	// The audit publishes it, which is the whole difference this contract states.
	if answer := f.answer(t, ""); len(answer.ids(t)) != 1 || answer.ids(t)[0] != warehouseIdentity(foreign) {
		t.Fatalf("the audit must publish the foreign transfer: %v", answer.ids(t))
	}
}

// TestTheAuditListsEveryTransferIncludingForeignOnes is the point of the route (S2): the warehouse reads
// a transfer between two other branches, asserted by id, in every state of the universe, and the read
// leaves the stored rows exactly as they were.
func TestTheAuditListsEveryTransferIncludingForeignOnes(t *testing.T) {
	f := warehouseFixture(t)
	// Actor 2 is Sucursal A and its counterparty is Sucursal B: the warehouse is neither the origin nor
	// the destination of this request.
	foreign := f.create(t, 2, 3, "wh-http-foreign-to-branch-0001")
	towards := f.create(t, 2, 1, "wh-http-towards-warehouse-01")
	approved := f.create(t, 3, 1, "wh-http-approved-request-001")
	f.approve(t, 1, approved)
	rejected := f.create(t, 3, 1, "wh-http-rejected-request-001")
	if w := f.serve(t, f.request(1, "POST", fmt.Sprintf("/api/transfers/%d/reject", rejected), "{}")); w.Code != 200 {
		t.Fatalf("the rejection must be stated: %d %s", w.Code, w.Body.String())
	}
	cancelled := f.create(t, 2, 1, "wh-http-cancelled-request-01")
	if w := f.serve(t, f.request(2, "POST", fmt.Sprintf("/api/transfers/%d/cancel", cancelled), "{}")); w.Code != 200 {
		t.Fatalf("the cancellation must be stated: %d %s", w.Code, w.Body.String())
	}
	inTransit := f.create(t, 2, 1, "wh-http-in-transit-request-01")
	f.approve(t, 1, inTransit)
	f.dispatch(t, 1, inTransit)
	before := f.snapshot(t)
	answer := f.answer(t, "")
	if answer.TotalCount != "6" || answer.total(t) != 6 || len(answer.Records) != 6 {
		t.Fatalf("the audit must list every transfer of the installation, got %d of %q",
			len(answer.Records), answer.TotalCount)
	}
	if answer.Page != 1 || answer.PageSize != 25 || answer.Status != "all" {
		t.Fatalf("the page of the read was not published: %+v", answer)
	}
	// Most recent first by creation, which is the order S8 states.
	want := []int64{inTransit, cancelled, rejected, approved, towards, foreign}
	got := answer.ids(t)
	if len(got) != len(want) {
		t.Fatalf("the audit published %d rows, want %d", len(got), len(want))
	}
	for i, id := range want {
		if got[i] != warehouseIdentity(id) {
			t.Fatalf("the audit order is %v, want %v", got, want)
		}
	}
	// The foreign transfer is published by its own id, which is the whole reason this route exists.
	published := false
	for _, raw := range answer.Records {
		var row struct {
			ID                      string  `json:"id"`
			Status                  string  `json:"status"`
			OriginLocationID        int     `json:"origin_location_id"`
			DestinationLocationID   int     `json:"destination_location_id"`
			OriginLocationName      string  `json:"origin_location_name"`
			DestinationLocationName string  `json:"destination_location_name"`
			DispatchedAt            *string `json:"dispatched_at"`
			LineCount               string  `json:"line_count"`
			Units                   string  `json:"units"`
		}
		if json.Unmarshal(raw, &row) != nil {
			t.Fatalf("a row of the answer is not decodable: %s", raw)
		}
		switch row.ID {
		case warehouseIdentity(foreign):
			published = true
			// A transfer between two other branches, read by name and by direction.
			if row.OriginLocationID != 3 || row.DestinationLocationID != 2 ||
				row.OriginLocationName != "Sucursal B" || row.DestinationLocationName != "Sucursal A" {
				t.Fatalf("a transfer between two other branches was misread: %s", raw)
			}
			if row.LineCount != "1" || row.Units != "1" {
				t.Fatalf("the aggregates of a foreign transfer are wrong: %s", raw)
			}
		case warehouseIdentity(inTransit):
			// S5: the two facts the acta rule reads, and nothing that decides for it.
			if row.Status != "in_transit" || row.DispatchedAt == nil {
				t.Fatalf("a dispatched transfer must publish its instant: %s", raw)
			}
		}
	}
	if !published {
		t.Fatalf("the transfer between two other branches is missing from the audit")
	}
	if f.snapshot(t) != before {
		t.Fatal("reading the audit wrote something")
	}
	// A transfer the warehouse is a party to is listed from the same universe, so the route is additive
	// to the participant list and never narrower.
	if answer := f.answer(t, "?origin=1"); answer.total(t) != 5 {
		t.Fatalf("origin=1 must list the five warehouse-side transfers, got %q", answer.TotalCount)
	}
}

// TestEveryAuditFilterNarrowsThroughTheHTTPLayer is S6 over the wire: status (with its "all"), both
// branches, and the creation range. The filters run in the server, so the total always counts the set
// the page shows.
func TestEveryAuditFilterNarrowsThroughTheHTTPLayer(t *testing.T) {
	f := warehouseFixture(t)
	pending12 := f.create(t, 2, 1, "wh-http-filter-pending-12-01")
	pending13 := f.create(t, 3, 1, "wh-http-filter-pending-13-01")
	pending23 := f.create(t, 3, 2, "wh-http-filter-pending-23-01")
	approved32 := f.create(t, 2, 3, "wh-http-filter-approved-32-1")
	f.approve(t, 3, approved32)
	inTransit := f.create(t, 2, 1, "wh-http-filter-transit-12-1")
	f.approve(t, 1, inTransit)
	f.dispatch(t, 1, inTransit)
	for _, tc := range []struct {
		name  string
		query string
		want  []int64
	}{
		{"no_filter", "", []int64{inTransit, approved32, pending23, pending13, pending12}},
		{"status_all", "?status=all", []int64{inTransit, approved32, pending23, pending13, pending12}},
		{"status_pending", "?status=pending", []int64{pending23, pending13, pending12}},
		{"status_approved", "?status=approved", []int64{approved32}},
		{"status_in_transit", "?status=in_transit", []int64{inTransit}},
		{"status_received_has_none", "?status=received", []int64{}},
		{"origin_warehouse", "?origin=1", []int64{inTransit, pending13, pending12}},
		// A branch request travels from its counterparty to its creator, so the pair below states both
		// directions of the same document.
		{"origin_branch_b", "?origin=3", []int64{approved32}},
		{"destination_branch_b", "?destination=3", []int64{pending23, pending13}},
		{"both_branches", "?origin=3&destination=2", []int64{approved32}},
		{"status_and_destination", "?status=pending&destination=2", []int64{pending12}},
		{"origin_all_names_nothing", "?origin=all", []int64{inTransit, approved32, pending23, pending13, pending12}},
		{"unknown_branch_is_empty", "?origin=30", []int64{}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			answer := f.answer(t, tc.query)
			got := answer.ids(t)
			if answer.total(t) != int64(len(tc.want)) || len(got) != len(tc.want) {
				t.Fatalf("%s published %d of %q, want %d", tc.name, len(got), answer.TotalCount, len(tc.want))
			}
			for i, id := range tc.want {
				if got[i] != warehouseIdentity(id) {
					t.Fatalf("%s published %v, want %v", tc.name, got, tc.want)
				}
			}
		})
	}
	// The page size is the participant list's own list, and it pages the filtered set instead of the
	// whole universe.
	paged := f.answer(t, "?page=2&page_size=10")
	if paged.Page != 2 || paged.PageSize != 10 || paged.total(t) != 5 || len(paged.Records) != 0 {
		t.Fatalf("page 2 of ten must be empty over a set of five: %+v", paged)
	}
	// A state filter says so in the answer, so a screen never has to remember what it asked for.
	if answer := f.answer(t, "?status=pending"); answer.Status != "pending" {
		t.Fatalf("the answer must publish the state it applied, got %q", answer.Status)
	}
}

// TestTheCreationRangeIsAWholeBoliviaDayOnBothEnds is S7 over the wire: the two typed days are whole
// Bolivia calendar days and both are inclusive, so a transfer created at 23:59 Bolivia of the first day
// and one at 00:01 Bolivia of the last day both belong to the range. A naive UTC window fails this by
// construction, which is exactly why the assertion needs no comment about offsets.
func TestTheCreationRangeIsAWholeBoliviaDayOnBothEnds(t *testing.T) {
	f := warehouseFixture(t)
	midnightOfFirst := f.create(t, 2, 1, "wh-http-range-midnight-first-1")
	lateFirst := f.create(t, 2, 1, "wh-http-range-late-first-0001")
	earlyLast := f.create(t, 2, 1, "wh-http-range-early-last-0001")
	lateLast := f.create(t, 2, 1, "wh-http-range-late-last-00001")
	beforeRange := f.create(t, 2, 1, "wh-http-range-before-000001")
	afterRange := f.create(t, 2, 1, "wh-http-range-after-0000001")
	// The instants are the boundary of the Bolivia calendar and not of UTC: 04:00Z is 00:00 in Bolivia,
	// and 03:59Z of the next day is 23:59 of the previous one there.
	f.backdate(t, midnightOfFirst, boliviaInstant(2026, 12, 1, 0, 0))
	f.backdate(t, lateFirst, boliviaInstant(2026, 12, 1, 23, 59))
	f.backdate(t, earlyLast, boliviaInstant(2026, 12, 7, 0, 1))
	f.backdate(t, lateLast, boliviaInstant(2026, 12, 7, 23, 59))
	f.backdate(t, beforeRange, boliviaInstant(2026, 11, 30, 23, 59))
	f.backdate(t, afterRange, boliviaInstant(2026, 12, 8, 0, 1))
	// The two typed days compose into the Bolivia half-open pair before any row is read, and this is the
	// assertion that fails if the range is ever recomposed in UTC. midnight of 2026-12-01 in Bolivia is
	// 04:00Z, and the exclusive end is midnight of the day after the last typed one -- 04:00Z of
	// 2026-12-08 -- so a window read as UTC would state 00:00Z on both bounds, four hours earlier, and the
	// transfer created at 23:59 Bolivia of 2026-12-07 (03:59Z of the 8th) would fall outside it.
	fromDay, untilDay := boliviaInstant(2026, 12, 1, 0, 0), boliviaInstant(2026, 12, 7, 0, 0)
	windowStart, windowEnd, err := warehouseTransfersWindow(&fromDay, &untilDay)
	if err != nil || windowStart == nil || windowEnd == nil {
		t.Fatalf("the two typed days must compose into a window: %v", err)
	}
	utcStart, utcEnd := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC), time.Date(2026, 12, 8, 0, 0, 0, 0, time.UTC)
	if !windowStart.Equal(fromDay) || windowStart.Equal(utcStart) {
		t.Fatalf("the creation range does not start at Bolivia midnight of the first typed day: %s (%s in UTC)",
			windowStart, utcStart)
	}
	if !windowEnd.Equal(boliviaInstant(2026, 12, 8, 0, 0)) || windowEnd.Equal(utcEnd) {
		t.Fatalf("the creation range does not end where the day after the last typed one starts: %s (%s in UTC)",
			windowEnd, utcEnd)
	}
	// The last minute of the last typed day is therefore inside the window, while the UTC reading of the
	// same dates excludes it -- 03:59Z of the 8th is not before 00:00Z of the 8th. That exclusion is what
	// makes the assertion above falsifiable: were the bounds ever composed in UTC, this is the row that
	// would disappear from the page asserted below.
	late := boliviaInstant(2026, 12, 7, 23, 59)
	if late.Before(utcEnd) {
		t.Fatalf("the boundary fixture is not the fixture this assertion describes: %s is inside %s", late, utcEnd)
	}
	if !late.Before(*windowEnd) {
		t.Fatalf("the last minute of the typed day (%s) falls outside the window that ends at %s: the range "+
			"was recomposed in UTC", late, windowEnd)
	}
	// The range the operator types is the two calendar days, and the whole of both of them belongs to it.
	answer := f.answer(t, "?created_from=2026-12-01&created_until=2026-12-07")
	got := answer.ids(t)
	want := []int64{lateLast, earlyLast, lateFirst, midnightOfFirst}
	if answer.total(t) != int64(len(want)) || len(got) != len(want) {
		t.Fatalf("the range published %d of %q rows: %v", len(got), answer.TotalCount, got)
	}
	for i, id := range want {
		if got[i] != warehouseIdentity(id) {
			t.Fatalf("the range published %v, want %v", got, want)
		}
	}
	// Each typed day on its own is that whole day, both ends included: the single first day holds the
	// transfer created at its last minute, and the single last day holds the one created at its first.
	single := f.answer(t, "?created_from=2026-12-01&created_until=2026-12-01")
	if single.total(t) != 2 || len(single.ids(t)) != 2 {
		t.Fatalf("a single typed day must be that whole day, got %q %v", single.TotalCount, single.ids(t))
	}
	// An open end stays open: the start alone is everything from that day on.
	open := f.answer(t, "?created_from=2026-12-08")
	if open.total(t) != 1 || len(open.ids(t)) != 1 || open.ids(t)[0] != warehouseIdentity(afterRange) {
		t.Fatalf("an open start must stay open, got %q %v", open.TotalCount, open.ids(t))
	}
	// The dispatch instant is shown as a column and never filtered: a transfer created inside the range
	// is listed whether or not it was dispatched, and one created outside is not.
	inRange := f.create(t, 2, 1, "wh-http-range-dispatched-0001")
	f.approve(t, 1, inRange)
	f.dispatch(t, 1, inRange)
	f.backdate(t, inRange, boliviaInstant(2026, 12, 3, 12, 0))
	withDispatch := f.answer(t, "?created_from=2026-12-03&created_until=2026-12-03")
	if withDispatch.total(t) != 1 || len(withDispatch.ids(t)) != 1 ||
		withDispatch.ids(t)[0] != warehouseIdentity(inRange) {
		t.Fatalf("a dispatched transfer must be listed by its creation day: %q %v",
			withDispatch.TotalCount, withDispatch.ids(t))
	}
}

// TestEveryAuditRefusalIsAnInvalidRequest proves the query is judged and never widened: an invalid state,
// an unparseable day, a page outside the contract, an unknown key, a repeated key and a bare separator
// are all the neighbouring routes' own refusal, and none of them changes stored state.
func TestEveryAuditRefusalIsAnInvalidRequest(t *testing.T) {
	f := warehouseFixture(t)
	f.create(t, 2, 1, "wh-http-refusals-fixture-0001")
	for _, tc := range []struct{ name, query string }{
		{"status outside the vocabulary", "?status=dispatched"},
		{"status in another case", "?status=Pending"},
		{"status blank", "?status=%20"},
		{"a day that is not a day", "?created_from=ayer"},
		{"a day that the calendar does not hold", "?created_from=2026-02-30"},
		{"a day with padding", "?created_from=2026-12-1"},
		{"an instant instead of a day", "?created_from=2026-12-01T00:00:00Z"},
		{"an inverted range", "?created_from=2026-12-07&created_until=2026-12-01"},
		{"an empty range", "?created_from=2026-12-01&created_until=2026-11-30"},
		// S12: the dispatch pair takes the creation pair's own path, refusal for refusal.
		{"a dispatch day that is not a day", "?dispatched_from=ayer"},
		{"a dispatch day the calendar does not hold", "?dispatched_until=2026-02-30"},
		{"a dispatch day with padding", "?dispatched_from=2026-12-1"},
		{"a dispatch instant instead of a day", "?dispatched_until=2026-12-01T00:00:00Z"},
		{"an inverted dispatch range", "?dispatched_from=2026-12-07&dispatched_until=2026-12-01"},
		{"an empty dispatch range", "?dispatched_from=2026-12-01&dispatched_until=2026-11-30"},
		{"a dispatch pair stating the same instant",
			"?dispatched_from=2026-12-01&dispatched_until=2026-12-01T00:00:00Z"},
		{"a repeated dispatch key", "?dispatched_from=2026-12-01&dispatched_from=2026-12-01"},
		{"an empty dispatch value", "?dispatched_until="},
		{"a dispatch key beside an inverted creation range",
			"?dispatched_from=2026-12-01&created_from=2026-12-07&created_until=2026-12-01"},
		{"a branch that is not a number", "?origin=abc"},
		{"a branch that is the zero", "?origin=0"},
		{"a branch beyond the column", "?destination=32768"},
		{"a branch written with padding", "?origin=02"},
		{"a branch written with a sign", "?origin=+2"},
		{"page zero", "?page=0"},
		{"page beyond the contract", "?page=1000001"},
		{"page size outside the list", "?page_size=7"},
		{"an unknown key", "?filter=branch"},
		{"the participant actor", "?actor=2"},
		{"a repeated key", "?page=1&page=1"},
		{"a bare separator", "?page"},
		{"an empty value", "?status="},
		{"a trailing separator", "?status=all&"},
		{"a leading separator", "?&status=all"},
		{"a doubled separator", "?status=all&&page=1"},
		{"a NUL in a value", "?status=all%00"},
		{"a broken escape", "?status=all%zz"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			before := f.snapshot(t)
			w := f.serve(t, f.request(1, "GET", warehouseTransfersPath+tc.query, ""))
			closingFailureBody(t, w, 400, `{"error":"invalid_request"}`)
			if f.snapshot(t) != before {
				t.Fatalf("%s: a refused audit request changed stored state", tc.name)
			}
		})
	}
	// The route is GET-only: a method that would write through a read path lists nothing and says so.
	for _, verb := range []string{"POST", "PUT", "PATCH", "DELETE"} {
		w := f.serve(t, f.request(1, verb, warehouseTransfersPath, ""))
		closingFailureBody(t, w, 405, `{"error":"method_not_allowed"}`)
		if w.Header().Get("Allow") != "GET" {
			t.Fatalf("%s must state the admitted method, got %q", verb, w.Header().Get("Allow"))
		}
	}
	// A refusal is a refusal before the method is even read: a branch posting here learns nothing.
	branchPost := f.serve(t, f.request(2, "POST", warehouseTransfersPath, ""))
	wantStatus, wantBody := f.ledgerRefusal(t, 2)
	if branchPost.Code != wantStatus || branchPost.Body.String() != wantBody {
		t.Fatalf("a branch must be refused before the method: %d %s", branchPost.Code, branchPost.Body.String())
	}
}

// TestTheAuditAnswerPublishesExactlyTheAgreedKeys proves the shape of the answer is the frozen one (S4): the
// wire names and the timestamp format are the transfer DTOs' own, an undispatched row publishes no
// instant at all, and there is no "acta available" boolean anywhere in it (S5).
func TestTheAuditAnswerPublishesExactlyTheAgreedKeys(t *testing.T) {
	f := warehouseFixture(t)
	pending := f.create(t, 2, 3, "wh-http-keys-pending-000001")
	dispatched := f.create(t, 2, 1, "wh-http-keys-dispatched-0001")
	f.approve(t, 1, dispatched)
	f.dispatch(t, 1, dispatched)
	w := f.serve(t, f.request(1, "GET", warehouseTransfersPath, ""))
	if w.Code != http.StatusOK {
		t.Fatalf("the audit read answered %d: %s", w.Code, w.Body.String())
	}
	var body json.RawMessage = w.Body.Bytes()
	top := ledgerObject(t, body, warehousePageKeys)
	var records []json.RawMessage
	if json.Unmarshal(top["records"], &records) != nil || len(records) != 2 {
		t.Fatalf("the list is not two decodable rows: %s", top["records"])
	}
	for _, raw := range records {
		var row struct {
			ID           string  `json:"id"`
			Reference    string  `json:"reference"`
			Status       string  `json:"status"`
			CreatedAt    string  `json:"created_at"`
			DispatchedAt *string `json:"dispatched_at"`
			Kind         string  `json:"kind"`
		}
		if json.Unmarshal(raw, &row) != nil {
			t.Fatalf("a row is not decodable: %s", raw)
		}
		// The reference is the transfer's own, the identity a decimal text, and the kind one token of the
		// domain's closed vocabulary.
		if row.Reference != fmt.Sprintf("TR-%03d", mustInt(t, row.ID)) || row.Kind != "request_stock" {
			t.Fatalf("the row does not state its reference and kind: %s", raw)
		}
		// The creation date is the format the transfer DTOs publish: UTC, RFC3339 with nanoseconds.
		if moment, err := time.Parse(time.RFC3339Nano, row.CreatedAt); err != nil || moment.IsZero() ||
			!strings.HasSuffix(row.CreatedAt, "Z") {
			t.Fatalf("the row publishes a creation date the DTOs never write: %s", raw)
		}
		switch row.Status {
		case "pending":
			// An undispatched transfer publishes no instant at all: the key is absent, not null.
			ledgerObject(t, raw, warehouseRowKeys)
			if row.DispatchedAt != nil {
				t.Fatalf("an undispatched transfer published an instant: %s", raw)
			}
			if row.ID != warehouseIdentity(pending) {
				t.Fatalf("the pending row is not the pending transfer: %s", raw)
			}
		case "in_transit":
			ledgerObject(t, raw, warehouseDispatchedRowKeys)
			if row.DispatchedAt == nil {
				t.Fatalf("a dispatched transfer published no instant: %s", raw)
			}
			if moment, err := time.Parse(time.RFC3339Nano, *row.DispatchedAt); err != nil || moment.IsZero() ||
				!strings.HasSuffix(*row.DispatchedAt, "Z") {
				t.Fatalf("the dispatch instant is not the DTOs' format: %s", raw)
			}
			if row.ID != warehouseIdentity(dispatched) {
				t.Fatalf("the in-transit row is not the dispatched transfer: %s", raw)
			}
		default:
			t.Fatalf("the fixture published an unexpected state: %s", raw)
		}
		// S5, stated as an absence: nothing in a row decides whether an acta exists.
		for _, forbidden := range []string{"acta", "acta_available", "dispatch_act"} {
			if _, present := map[string]json.RawMessage{}[forbidden]; present {
				t.Fatalf("the row grew an acta decision")
			}
			if strings.Contains(string(raw), `"`+forbidden+`"`) {
				t.Fatalf("the row publishes an acta fact of its own: %s", raw)
			}
		}
	}
	// The counts are decimal text, like every other bigint of this API.
	if total, ok := top["total_count"]; !ok || string(total) != `"2"` {
		t.Fatalf("the count of the filtered set is not published: %s", top["total_count"])
	}
}

// mustInt reads a published decimal identity.
func mustInt(t *testing.T, value string) int64 {
	t.Helper()
	n, err := strconv.ParseInt(value, 10, 64)
	if err != nil {
		t.Fatalf("a published identity is not decimal text: %q", value)
	}
	return n
}

// backdateDispatch states the creation, decision and dispatch instants of one already-dispatched
// transfer, plus the consumption instant of its allocations, which the schema binds to the dispatch.
// It is one SQL statement with the row triggers disabled for its own length -- an UPDATE of a transfer
// is refused by its own guards -- so the calendar, and never the wall clock, becomes the axis of the
// dispatch window below.
func (f *warehouseHTTPFixture) backdateDispatch(t *testing.T, id int64, created, dispatched time.Time) {
	t.Helper()
	decided := dispatched.Add(-time.Hour)
	if decided.Before(created) {
		decided = created
	}
	stamp := func(at time.Time) string {
		return at.UTC().Format("2006-01-02 15:04:05.999999-07:00")
	}
	statement := fmt.Sprintf(`DO $$
 BEGIN
  ALTER TABLE transfer_requests DISABLE TRIGGER USER;
  ALTER TABLE transfer_request_allocations DISABLE TRIGGER USER;
  UPDATE transfer_requests SET created_at='%s', decided_at='%s', dispatched_at='%s' WHERE id=%d;
  UPDATE transfer_request_allocations SET consumed_at='%s' WHERE request_id=%d;
  ALTER TABLE transfer_requests ENABLE TRIGGER USER;
  ALTER TABLE transfer_request_allocations ENABLE TRIGGER USER;
 END $$`, stamp(created), stamp(decided), stamp(dispatched), id, stamp(dispatched), id)
	if _, err := f.p.Exec(f.ctx, statement); err != nil {
		t.Fatalf("the dispatch instants of transfer %d could not be stated: %v", id, err)
	}
}

// TestTheDispatchRangeIsAWholeBoliviaDayOnBothEnds is S12 over the wire: the two new parameters are
// composed by the very same helper the creation pair uses, so they are whole Bolivia calendar days and
// both are inclusive, and the two typed days reach the read model as the same half-open pair.
func TestTheDispatchRangeIsAWholeBoliviaDayOnBothEnds(t *testing.T) {
	f := warehouseFixture(t)
	// The composition itself, read from the one helper both windows use: the dispatch pair must not
	// grow a second rule of its own.
	fromDay, untilDay := boliviaInstant(2026, 12, 1, 0, 0), boliviaInstant(2026, 12, 7, 0, 0)
	windowStart, windowEnd, err := warehouseTransfersWindow(&fromDay, &untilDay)
	if err != nil || windowStart == nil || windowEnd == nil {
		t.Fatalf("the two typed days must compose into a window: %v", err)
	}
	dispatched := func(t *testing.T, key string, created, at time.Time) int64 {
		t.Helper()
		id := f.create(t, 2, 1, key)
		f.approve(t, 1, id)
		f.dispatch(t, 1, id)
		f.backdateDispatch(t, id, created, at)
		return id
	}
	november := boliviaInstant(2026, 11, 15, 12, 0)
	midnightOfFirst := dispatched(t, "wh-http-dispatch-midnight-1", november, boliviaInstant(2026, 12, 1, 0, 0))
	lateLast := dispatched(t, "wh-http-dispatch-late-last-1", november, boliviaInstant(2026, 12, 7, 23, 59))
	exclusive := dispatched(t, "wh-http-dispatch-exclusive-1", november, boliviaInstant(2026, 12, 8, 0, 0))
	beforeWindow := dispatched(t, "wh-http-dispatch-before-001", november, boliviaInstant(2026, 11, 30, 23, 59))
	// A transfer created inside the dispatch window and dispatched long after it: the two axes disagree
	// on purpose, and only the dispatch axis may decide the answer below.
	createdInside := dispatched(t, "wh-http-dispatch-created-in-1",
		boliviaInstant(2026, 12, 3, 12, 0), boliviaInstant(2026, 12, 20, 12, 0))
	// A pending transfer created inside the window and never dispatched: no instant at all, so it is
	// outside every dispatch window and inside the creation one.
	neverDispatched := f.create(t, 2, 1, "wh-http-dispatch-never-0001")
	f.backdate(t, neverDispatched, boliviaInstant(2026, 12, 3, 12, 0))
	answer := f.answer(t, "?dispatched_from=2026-12-01&dispatched_until=2026-12-07")
	want := []int64{lateLast, midnightOfFirst}
	if answer.total(t) != int64(len(want)) || len(answer.ids(t)) != len(want) {
		t.Fatalf("the dispatch range published %d of %q rows: %v",
			len(answer.ids(t)), answer.TotalCount, answer.ids(t))
	}
	for i, id := range want {
		if answer.ids(t)[i] != warehouseIdentity(id) {
			t.Fatalf("the dispatch range published %v, want %v", answer.ids(t), want)
		}
	}
	for _, id := range answer.ids(t) {
		for _, outside := range []int64{exclusive, beforeWindow, createdInside, neverDispatched} {
			if id == warehouseIdentity(outside) {
				t.Fatalf("the dispatch range published transfer %d, which it must exclude: %v", outside, answer.ids(t))
			}
		}
	}
	// Each typed day on its own is that whole day, both ends included.
	single := f.answer(t, "?dispatched_from=2026-12-07&dispatched_until=2026-12-07")
	if single.total(t) != 1 || len(single.ids(t)) != 1 || single.ids(t)[0] != warehouseIdentity(lateLast) {
		t.Fatalf("a single typed dispatch day must be that whole day, got %q %v",
			single.TotalCount, single.ids(t))
	}
	// An open end stays open, and an open start begins at midnight of the typed day -- inclusive, so the
	// transfer dispatched at exactly 00:00 Bolivia of 2026-12-08 is the first row it publishes.
	openStart := f.answer(t, "?dispatched_from=2026-12-08")
	openWant := []int64{createdInside, exclusive}
	if openStart.total(t) != int64(len(openWant)) || len(openStart.ids(t)) != len(openWant) {
		t.Fatalf("an open dispatch start must stay open, got %q %v",
			openStart.TotalCount, openStart.ids(t))
	}
	for i, id := range openWant {
		if openStart.ids(t)[i] != warehouseIdentity(id) {
			t.Fatalf("an open dispatch start published %v, want %v", openStart.ids(t), openWant)
		}
	}
	// An open end is everything from the beginning up to the exclusive midnight, both typed in
	// Bolivia: 2026-12-01 ends where 2026-12-02 starts, so both the transfer dispatched a second before
	// that midnight and the one dispatched exactly at midnight of the typed day are inside.
	openEnd := f.answer(t, "?dispatched_until=2026-12-01")
	// Both share a creation instant, so the identity's descending tie-break orders them.
	openEndWant := []int64{beforeWindow, midnightOfFirst}
	if openEnd.total(t) != int64(len(openEndWant)) || len(openEnd.ids(t)) != len(openEndWant) {
		t.Fatalf("an open dispatch end must stop at the exclusive midnight, got %q %v",
			openEnd.TotalCount, openEnd.ids(t))
	}
	for i, id := range openEndWant {
		if openEnd.ids(t)[i] != warehouseIdentity(id) {
			t.Fatalf("an open dispatch end published %v, want %v", openEnd.ids(t), openEndWant)
		}
	}
	// The row keeps the shape it had: the dispatch instant is already a column and gains no field.
	for _, raw := range answer.Records {
		ledgerObject(t, raw, warehouseDispatchedRowKeys)
	}
	// The creation window is untouched by the new pair (S9): the same fixture read by creation states
	// the never-dispatched transfer, excludes the one created outside it, and never reads dispatch.
	created := f.answer(t, "?created_from=2026-12-03&created_until=2026-12-03")
	if created.total(t) != 2 || len(created.ids(t)) != 2 {
		t.Fatalf("the creation window must still read creation only, got %q %v",
			created.TotalCount, created.ids(t))
	}
	// The two windows intersect when both are stated: only a transfer inside both survives.
	both := f.answer(t, "?created_from=2026-12-03&created_until=2026-12-03"+
		"&dispatched_from=2026-12-01&dispatched_until=2026-12-07")
	if both.total(t) != 0 || len(both.ids(t)) != 0 {
		t.Fatalf("the two windows must intersect, not replace one another, got %q %v",
			both.TotalCount, both.ids(t))
	}
}
