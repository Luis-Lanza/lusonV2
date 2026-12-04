package httpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/auth"
	"luson/api/internal/config"
	"luson/api/internal/ledger"
	"luson/api/internal/pricing"
	"luson/api/internal/testpg"
)

// The ledger contract is tested in three layers: the framing of its own path and constructor without a
// database, the authorization it shares with the rest of the administration over a real PostgreSQL, and
// the exact shape of what it publishes. Nothing is proven by a fake: the rows are the ones the branch's
// own cash book stores.

// The frozen key sets of the answer. A key this contract did not write is a failure and not something a
// screen could quietly read, and a set with no money total, no balance and no cross-branch figure is what
// keeps the list from publishing arithmetic nobody asked for (S8).
var (
	ledgerWireKeys   = []string{"window", "filter", "page", "page_size", "total", "lines"}
	ledgerWindowKeys = []string{"from", "to", "label"}
	ledgerFilterKeys = []string{"branch", "branch_name", "kind"}
	ledgerLineKeys   = []string{"id", "at", "branch", "kind", "class", "concept", "author",
		"amount", "quantity", "unit", "code", "state"}
	ledgerLineBranchKeys = []string{"id", "name"}
)

// ledgerAnswerWire is the answer as a client reads it. Decoding it with DisallowUnknownFields is the
// test's whole contract: a key that is not here is a key this server never wrote.
type ledgerAnswerWire struct {
	Window struct {
		From  string `json:"from"`
		To    string `json:"to"`
		Label string `json:"label"`
	} `json:"window"`
	Filter struct {
		Branch     json.RawMessage `json:"branch"`
		BranchName *string         `json:"branch_name"`
		Kind       string          `json:"kind"`
	} `json:"filter"`
	Page     int   `json:"page"`
	PageSize int   `json:"page_size"`
	Total    int64 `json:"total"`
	Lines    []struct {
		ID     string `json:"id"`
		At     string `json:"at"`
		Branch struct {
			ID   int64  `json:"id"`
			Name string `json:"name"`
		} `json:"branch"`
		Kind     string  `json:"kind"`
		Class    string  `json:"class"`
		Concept  string  `json:"concept"`
		Author   string  `json:"author"`
		Amount   *string `json:"amount"`
		Quantity *string `json:"quantity"`
		Unit     *string `json:"unit"`
		Code     *string `json:"code"`
		State    *string `json:"state"`
	} `json:"lines"`
}

// ledgerHTTPFixture mounts the ledger on the same composed chain the server builds, so a test drives
// the handler the administrator actually reaches and can prove the pre-existing guards still answer.
type ledgerHTTPFixture struct {
	*closingHTTPFixture
	handler http.Handler
	// accounts maps a location id to the account the fixture signs its rows with.
	accounts map[int64]int64
}

// ledgerFixture needs the isolated test PostgreSQL, admitted by testpg.Open inside closingFixture.
func ledgerFixture(t *testing.T) *ledgerHTTPFixture {
	t.Helper()
	f := &ledgerHTTPFixture{closingHTTPFixture: closingFixture(t),
		accounts: map[int64]int64{1: 1, 2: 2, 3: 3}}
	handler, err := NewWithLedger(f.closingHTTPFixture.handler, f.service, f.cfg, ledger.New(f.p))
	if err != nil {
		t.Fatalf("the ledger constructor is unavailable: %v", err)
	}
	f.handler = handler
	return f
}

// serve drives one request through the composed chain, so the wrapper's own headers are proven on every
// answer.
func (f *ledgerHTTPFixture) serve(t *testing.T, r *http.Request) *httptest.ResponseRecorder {
	t.Helper()
	w := httptest.NewRecorder()
	f.handler.ServeHTTP(w, r)
	if w.Header().Get("Cache-Control") != "no-store" ||
		w.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatal("the ledger wrapper must keep the response headers")
	}
	return w
}

// cash writes one cash movement of the fixture at an instant the test chooses. The instant is the read's
// only axis, and since 046 the database stamps every movement of the period with its own now(), so placing
// a row inside a chosen window means holding that one trigger off for the length of the insert and putting
// it back immediately. Nothing else is relaxed: the admission of the ledger and the drawer's bound answer
// exactly as they always do.
func (f *ledgerHTTPFixture) cash(t *testing.T, branch int64, kind, amount, description string, at time.Time) int64 {
	t.Helper()
	account, ok := f.accounts[branch]
	if !ok {
		t.Fatalf("branch %d has no account in the fixture", branch)
	}
	if _, err := f.p.Exec(f.ctx, `ALTER TABLE branch_cash_movements
 DISABLE TRIGGER stamp_branch_expense_before_insert`); err != nil {
		t.Fatalf("the fixture could not state the instant of a cash movement: %v", err)
	}
	var id int64
	err := f.p.QueryRow(f.ctx, `INSERT INTO branch_cash_movements
  (branch_location_id,kind,amount,description,occurred_at,created_by_account_id)
 VALUES($1,$2,$3::numeric,$4,$5,$6) RETURNING id`,
		int16(branch), kind, amount, description, at, account).Scan(&id)
	if _, restore := f.p.Exec(f.ctx, `ALTER TABLE branch_cash_movements
 ENABLE TRIGGER stamp_branch_expense_before_insert`); restore != nil {
		t.Fatalf("the fixture could not restore the ledger's stamping trigger: %v", restore)
	}
	if err != nil {
		t.Fatalf("the cash movement of branch %d could not be written: %v", branch, err)
	}
	return id
}

// newBranch creates one branch that did not exist when this delivery was written, with its own account:
// the ledger has to include it with no code change (S2).
func (f *ledgerHTTPFixture) newBranch(t *testing.T, name string) int64 {
	t.Helper()
	var branch int64
	err := f.p.QueryRow(f.ctx, `INSERT INTO locations(id,name)
 VALUES((SELECT max(id)+1 FROM locations),$1) RETURNING id`, name).Scan(&branch)
	if err != nil {
		t.Fatalf("the branch could not be created: %v", err)
	}
	var account int64
	err = f.p.QueryRow(f.ctx, `INSERT INTO auth_accounts(location_id,username,password_hash)
 VALUES($1,$2,'fixture') RETURNING id`, int16(branch), "u"+testpg.Random(t)[:20]).Scan(&account)
	if err != nil {
		t.Fatalf("the branch account could not be created: %v", err)
	}
	f.accounts[branch] = account
	return branch
}

// answer drives one read of the ledger and decodes it strictly, so a key this contract did not write
// fails here instead of reaching a screen.
func (f *ledgerHTTPFixture) answer(t *testing.T, query string) ledgerAnswerWire {
	t.Helper()
	w := f.serve(t, f.request(1, "GET", ledgerPath+query, ""))
	if w.Code != http.StatusOK {
		t.Fatalf("the ledger read answered %d: %s", w.Code, w.Body.String())
	}
	decoder := json.NewDecoder(strings.NewReader(w.Body.String()))
	decoder.DisallowUnknownFields()
	var answer ledgerAnswerWire
	if err := decoder.Decode(&answer); err != nil {
		t.Fatalf("the ledger answer is not the contract's: %v (%s)", err, w.Body.String())
	}
	return answer
}

// ledgerObject admits one JSON object of the answer with exactly the listed keys.
func ledgerObject(t *testing.T, raw json.RawMessage, keys []string) map[string]json.RawMessage {
	t.Helper()
	var object map[string]json.RawMessage
	if json.Unmarshal(raw, &object) != nil {
		t.Fatalf("the object is not decodable: %s", raw)
	}
	if len(object) != len(keys) {
		t.Fatalf("the published key set changed: %s", raw)
	}
	for _, key := range keys {
		if _, ok := object[key]; !ok {
			t.Fatalf("key %q is missing from the answer: %s", key, raw)
		}
	}
	return object
}

// ledgerRange is the explicit window of a test: the half-open instants the read is asked for, in UTC.
func ledgerRange(from, until time.Time) string {
	return fmt.Sprintf("?window=range&from=%s&to=%s", from.UTC().Format(time.RFC3339), until.UTC().Format(time.RFC3339))
}

// TestTheRangeAcceptsThePercentEncodedSpellingOfAnInstant proves the query is decoded before it is judged.
// RFC3339 states its instants with colons, and a colon in a query value is the one byte every standard
// encoder percent-encodes; a server that reads RawQuery and never unescapes it therefore accepts only the
// spelling a browser happens not to produce, and every conforming client is answered 400. The two
// spellings name the same instants and must both be read, while a NUL or a broken escape stays refused.
func TestTheRangeAcceptsThePercentEncodedSpellingOfAnInstant(t *testing.T) {
	f := ledgerFixture(t)
	from := time.Date(2026, 3, 14, 0, 0, 0, 0, time.UTC)
	until := from.AddDate(0, 0, 1)
	moment := from.Add(12 * time.Hour)
	id := f.cash(t, 2, "aporte", "30.00", "cambio del mediodia", moment)

	// The same two instants, with every colon percent-encoded, as URLSearchParams and encodeURIComponent
	// state them. The parentheses are the spelling a conforming client sends.
	encoded := fmt.Sprintf("?window=range&from=%s&to=%s",
		url.QueryEscape(from.Format(time.RFC3339)), url.QueryEscape(until.Format(time.RFC3339)))
	if !strings.Contains(encoded, "%3A") {
		t.Fatalf("the fixture does not exercise the escaped spelling: %s", encoded)
	}
	answer := f.answer(t, encoded)
	if answer.Total != 1 || len(answer.Lines) != 1 || answer.Lines[0].ID != fmt.Sprintf("cash-%d", id) {
		t.Fatalf("the percent-encoded range read %d of %d lines", len(answer.Lines), answer.Total)
	}
	// A plus sign is a positive offset and never a space: an instant written in +02:00 keeps its offset.
	positive := fmt.Sprintf("?window=range&from=%s&to=%s",
		url.QueryEscape("2026-03-14T00:00:00+02:00"), url.QueryEscape("2026-03-15T00:00:00+02:00"))
	if got := f.serve(t, f.request(1, "GET", ledgerPath+positive, "")).Code; got != 200 {
		t.Fatalf("a range written in a positive offset answered %d", got)
	}
	// And the refusals a decoded query must still make: a NUL and an unterminated escape.
	for _, query := range []string{
		"?window=range&from=2026-03-14T00%3A00%3A00Z%00&to=2026-03-15T00:00:00Z",
		"?window=range&from=2026-03-14T00%3A00%3A00Z%zz&to=2026-03-15T00:00:00Z",
		"?window=range&from=2026-03-14T00:00:00Z&to=2026-03-15T00:00:00Z&kind=cash%00",
	} {
		before := f.snapshot(t)
		w := f.serve(t, f.request(1, "GET", ledgerPath+query, ""))
		closingFailureBody(t, w, 400, `{"error":"invalid_request"}`)
		if f.snapshot(t) != before {
			t.Fatalf("a refused ledger request changed stored state")
		}
	}
}

func TestLedgerConstructor(t *testing.T) {
	cfg := transferConfig(t)
	store := ledger.New(&pgxpool.Pool{})
	base := &closingRecorder{}
	// A missing base, service or store is a broken composition and never a silently unwrapped handler,
	// exactly like the sibling contracts.
	if h, err := NewWithLedger(nil, &auth.Service{}, cfg, store); !errors.Is(err, ledger.ErrUnavailable) || h != nil {
		t.Fatal("a nil base handler must be refused")
	}
	if h, err := NewWithLedger(base, nil, cfg, store); !errors.Is(err, ledger.ErrUnavailable) || h != nil {
		t.Fatal("a nil service must be refused")
	}
	if h, err := NewWithLedger(base, &auth.Service{}, cfg, nil); !errors.Is(err, ledger.ErrUnavailable) || h != nil {
		t.Fatal("a nil ledger store must be refused")
	}
	if h, err := NewWithLedger(base, &auth.Service{}, config.Auth{}, store); !errors.Is(err, ledger.ErrUnavailable) || h != nil {
		t.Fatal("a configuration that does not round-trip must be refused")
	}
	handler, err := NewWithLedger(base, &auth.Service{}, cfg, store)
	if err != nil || handler == nil {
		t.Fatalf("the ledger constructor is unavailable: %v", err)
	}
	// A path this contract does not own keeps flowing to the handler it wrapped, unchanged.
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, httptest.NewRequest("GET", "/api/inventory", nil))
	if base.calls != 1 || base.path != "/api/inventory" || w.Code != http.StatusNoContent {
		t.Fatalf("a foreign path was claimed by the ledger wrapper: %d %s", w.Code, base.path)
	}
	if w.Header().Get("Cache-Control") != "no-store" ||
		w.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatal("the wrapper must set its headers on every request")
	}
}

// TestLedgerAmbiguousPathsNeverReachTheHandler proves the one literal this wrapper owns is the only
// spelling it admits: a doubled slash, a dot segment, a trailing slash, a backslash, a NUL and an encoded
// alias of the same path are not_found and never a cleaned path that reaches the handler.
func TestLedgerAmbiguousPathsNeverReachTheHandler(t *testing.T) {
	base := &closingRecorder{}
	handler, err := NewWithLedger(base, &auth.Service{}, transferConfig(t), ledger.New(&pgxpool.Pool{}))
	if err != nil {
		t.Fatalf("the ledger constructor is unavailable: %v", err)
	}
	for _, target := range []string{
		"/api/ledger/", "/api//ledger", "/api/./ledger", "/api/../api/ledger", "/api/ledger%2F",
		"/api/%6Cedger", "/api/ledger\\", "/api/ledger//",
	} {
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest("GET", target, nil))
		if w.Code != http.StatusNotFound || w.Body.String() != "{\"error\":\"not_found\"}\n" {
			t.Fatalf("%s must be refused as ambiguous, got %d %s", target, w.Code, w.Body.String())
		}
	}
	// A NUL cannot travel through httptest.NewRequest, so the path is stated as the server would hold it.
	nul := httptest.NewRecorder()
	handler.ServeHTTP(nul, &http.Request{Method: "GET", URL: &url.URL{Path: "/api/ledger\x00"}})
	if nul.Code != http.StatusNotFound || nul.Body.String() != "{\"error\":\"not_found\"}\n" {
		t.Fatalf("a NUL in the ledger path must be refused, got %d %s", nul.Code, nul.Body.String())
	}
	if base.calls != 0 {
		t.Fatalf("an ambiguous ledger path reached the wrapped handler %d times", base.calls)
	}
	// The same wrapper keeps forwarding a path that is not a spelling of its own, even when it is close.
	for _, target := range []string{"/api/ledgerx", "/api/inventory", "/api/admin/accounts"} {
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest("GET", target, nil))
		if w.Code != http.StatusNoContent {
			t.Fatalf("%s must be forwarded to the composed handler, got %d", target, w.Code)
		}
	}
	if base.calls != 3 {
		t.Fatalf("the wrapper did not forward every foreign path: %d", base.calls)
	}
}

// TestTheLedgerIsOnlyTheWarehouseAdministrator proves the gate (S1, S9) through the composed handler and
// that the guards around it are untouched: the branch is refused here, the administrator is still
// refused a branch's own drawer, and the branch is still refused the administration.
func TestTheLedgerIsOnlyTheWarehouseAdministrator(t *testing.T) {
	f := ledgerFixture(t)
	cases := []struct {
		name  string
		actor int
		want  int
		body  string
	}{
		{"a branch account", 2, 403, `{"error":"forbidden"}`},
		{"the other branch account", 3, 403, `{"error":"forbidden"}`},
		{"a request with no session", 0, 401, `{"error":"unauthenticated"}`},
	}
	for _, c := range cases {
		w := f.serve(t, f.request(c.actor, "GET", ledgerPath+"?window=today", ""))
		closingFailureBody(t, w, c.want, c.body)
	}
	// The warehouse administrator reads the ledger.
	if w := f.serve(t, f.request(1, "GET", ledgerPath+"?window=today", "")); w.Code != http.StatusOK {
		t.Fatalf("the administrator must read the ledger, got %d %s", w.Code, w.Body.String())
	}
	// The same composed handler still refuses the administrator a branch-only read...
	adminOnDrawer := f.serve(t, f.request(1, "GET", "/api/closings/cash-ledger", ""))
	closingFailureBody(t, adminOnDrawer, 403, `{"error":"forbidden"}`)
	// ...and still refuses a branch account the administration, so mounting the ledger relaxed nothing.
	branchOnAdmin := f.serve(t, f.request(2, "GET", "/api/admin/accounts", ""))
	closingFailureBody(t, branchOnAdmin, 403, `{"error":"forbidden"}`)
}

// TestTheBranchFilterRunsInTheServer proves the filter and its total run in the server (S6) through the
// handler an administrator reaches: a filtered list publishes the count of its own set, its pages cover
// only that set, and a branch created after this delivery is included with no code change (S2).
func TestTheBranchFilterRunsInTheServer(t *testing.T) {
	f := ledgerFixture(t)
	now := time.Now().UTC().Truncate(time.Second)
	created := f.newBranch(t, "Sucursal C")
	f.cash(t, 2, "aporte", "100.00", "cambio", now.Add(-3*time.Hour))
	f.cash(t, 2, "aporte", "20.00", "más cambio", now.Add(-2*time.Hour))
	f.cash(t, 3, "aporte", "300.00", "cambio de la tarde", now.Add(-time.Hour))
	f.cash(t, created, "aporte", "50.00", "fondo inicial", now.Add(-30*time.Minute))
	window := ledgerRange(now.Add(-6*time.Hour), now.Add(time.Hour))

	// The cash family is asked for on its own, so the count below is the cash this test wrote and not the
	// fund openings the fixture states for every branch (the fund is a family of its own, published by its
	// own source). The branch filter is proven over every family separately, below.
	one := f.answer(t, window+"&branch=2&kind=cash")
	if one.Total != 2 || len(one.Lines) != 2 {
		t.Fatalf("branch=2 must publish its own two lines and its own total, got %d of %d",
			len(one.Lines), one.Total)
	}
	if string(one.Filter.Branch) != "2" || one.Filter.BranchName == nil || *one.Filter.BranchName != "Sucursal A" {
		t.Fatalf("the filter's branch was not published with its resolved name: %+v", one.Filter)
	}
	for _, line := range one.Lines {
		if line.Branch.ID != 2 || line.Branch.Name != "Sucursal A" {
			t.Fatalf("a line outside branch=2 was published: %+v", line)
		}
	}
	if one.Page != 1 || one.PageSize != 25 {
		t.Fatalf("the page of the read was not published: %d of %d", one.Page, one.PageSize)
	}

	all := f.answer(t, window+"&branch=all&kind=cash")
	if all.Total != 4 || len(all.Lines) != 4 {
		t.Fatalf("branch=all must publish the total of every live branch, got %d of %d",
			len(all.Lines), all.Total)
	}
	if string(all.Filter.Branch) != `"all"` || all.Filter.BranchName != nil {
		t.Fatalf("branch=all names no branch and no name: %+v", all.Filter)
	}
	published := false
	for _, line := range all.Lines {
		published = published || line.Branch.ID == created
	}
	if !published {
		t.Fatal("the line of a branch created after this delivery is missing from branch=all")
	}

	// The branch filter runs in the server over EVERY family, not only over the cash the table above
	// states: the fund opening of each branch is scoped the same way, and the total of one branch is the
	// total of its own lines (S6).
	every := f.answer(t, window+"&branch=2")
	if every.Filter.BranchName == nil {
		t.Fatalf("branch=2 must be resolved: %+v", every.Filter)
	}
	funded := 0
	for _, line := range every.Lines {
		if line.Branch.ID != 2 {
			t.Fatalf("a line outside branch=2 was published: %+v", line)
		}
		if line.Kind == ledger.KindFund {
			funded++
		}
	}
	if funded == 0 {
		t.Fatalf("the branch's fund is a family of its own and is scoped by the branch: %+v", every.Lines)
	}
	if every.Total != int64(len(every.Lines)) {
		t.Fatalf("the total must count the whole filtered set of the branch, got %d of %d",
			len(every.Lines), every.Total)
	}

	// The kind filter is the server's too: the same window asked for the stock entries the ledger does not
	// wire -- a stock ingress is the warehouse's document and the warehouse is not a branch -- publishes
	// nothing, and never a second list that a reader could mistake for activity.
	none := f.answer(t, window+"&kind=stock_entry")
	if none.Total != 0 || len(none.Lines) != 0 {
		t.Fatalf("an unwired kind published %d lines", len(none.Lines))
	}
	if none.Filter.Kind != ledger.KindEntry {
		t.Fatalf("the filter's kind was not published: %+v", none.Filter)
	}
}

// TestTheWindowIsABoliviaDayAndNotAUTCDay proves the window is placed on the Bolivia calendar and not on
// UTC: a movement at 23:30 Bolivia belongs to the Bolivia day it happened in, and the instants the answer
// publishes carry that offset. The same instant falls outside a UTC-composed day of the same date, so
// this is the test that fails if the window is ever rewritten in UTC.
func TestTheWindowIsABoliviaDayAndNotAUTCDay(t *testing.T) {
	f := ledgerFixture(t)
	zone := time.FixedZone("America/La_Paz", -4*60*60)
	now := time.Now().In(zone)
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, zone)
	yesterday := today.AddDate(0, 0, -1)
	late := yesterday.Add(23*time.Hour + 30*time.Minute)
	id := f.cash(t, 2, "aporte", "12.00", "cambio de la noche", late)

	answer := f.answer(t, "?window=yesterday")
	if answer.Total != 1 || len(answer.Lines) != 1 {
		t.Fatalf("the movement of 23:30 in Bolivia belongs to yesterday, got %d of %d",
			len(answer.Lines), answer.Total)
	}
	if answer.Lines[0].ID != fmt.Sprintf("cash-%d", id) {
		t.Fatalf("a line of another movement was published: %+v", answer.Lines[0])
	}
	for _, value := range []string{answer.Window.From, answer.Window.To, answer.Lines[0].At} {
		parsed, err := time.Parse(time.RFC3339, value)
		if err != nil {
			t.Fatalf("the answer publishes an instant that does not parse: %q", value)
		}
		if parsed.Format("-07:00") != "-04:00" {
			t.Fatalf("the published instant is not in the Bolivia offset: %q", value)
		}
	}
	from, _ := time.Parse(time.RFC3339, answer.Window.From)
	if !from.UTC().Equal(yesterday.UTC()) {
		t.Fatalf("yesterday starts at 00:00 in Bolivia and not at %v", from.UTC())
	}
	// The reason this test exists: the UTC-composed day of the same date ends before this movement.
	utcStart := time.Date(yesterday.Year(), yesterday.Month(), yesterday.Day(), 0, 0, 0, 0, time.UTC)
	if !late.UTC().After(utcStart.AddDate(0, 0, 1)) {
		t.Fatalf("the fixture instant %v is inside the UTC day, so it proves nothing", late.UTC())
	}
}

// TestEveryLedgerRefusalIsAnInvalidRequest proves the query is judged and never widened: every refusal
// answers the contract's own token and leaves the stored rows untouched.
func TestEveryLedgerRefusalIsAnInvalidRequest(t *testing.T) {
	f := ledgerFixture(t)
	f.cash(t, 2, "aporte", "10.00", "cambio", time.Now().UTC().Add(-time.Hour))
	cases := []struct {
		name  string
		query string
	}{
		{"kind outside the vocabulary", "?kind=nope"},
		{"window outside the vocabulary", "?window=nope"},
		{"range without its start", "?window=range&to=2026-01-02T00:00:00Z"},
		{"range without its end", "?window=range&from=2026-01-01T00:00:00Z"},
		{"range whose end is not after its start", "?window=range&from=2026-01-02T00:00:00Z&to=2026-01-01T00:00:00Z"},
		{"range whose end equals its start", "?window=range&from=2026-01-01T00:00:00Z&to=2026-01-01T00:00:00Z"},
		{"bounds beside another window", "?window=today&from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z"},
		{"a start beside today", "?window=today&from=2026-01-01T00:00:00Z"},
		{"a bound that is not an instant", "?window=range&from=ayer&to=2026-01-02T00:00:00Z"},
		{"page zero", "?page=0"},
		{"page beyond the contract", "?page=1000001"},
		{"page size outside the list", "?page_size=7"},
		{"branch that is not a number", "?branch=abc"},
		{"branch zero", "?branch=0"},
		{"the warehouse named as a branch", "?branch=1"},
		{"an unknown key", "?filter=branch"},
		{"a repeated key", "?page=1&page=1"},
		{"a bare separator", "?page"},
		{"an empty value", "?kind="},
		// A trailing, leading or doubled separator is the same refusal: `url.ParseQuery` drops the empty
		// segment in silence, so a query the contract refuses would otherwise be read as its clean spelling.
		{"a trailing separator", "?window=today&"},
		{"a leading separator", "?&window=today"},
		{"a doubled separator", "?window=today&&page=1"},
		{"nothing but a separator", "?&"},
		{"a separator beside a kind", "?kind=cash&"},
		{"a branch written with padding", "?branch=007"},
		{"a branch written with a sign", "?branch=+7"},
		{"a branch beyond the column", "?branch=32768"},
	}
	for _, c := range cases {
		before := f.snapshot(t)
		w := f.serve(t, f.request(1, "GET", ledgerPath+c.query, ""))
		closingFailureBody(t, w, 400, `{"error":"invalid_request"}`)
		if f.snapshot(t) != before {
			t.Fatalf("%s: a refused ledger request changed stored state", c.name)
		}
	}
	// A branch that names no location is not found, and not an empty list either.
	before := f.snapshot(t)
	w := f.serve(t, f.request(1, "GET", ledgerPath+"?branch=30", ""))
	closingFailureBody(t, w, 404, `{"error":"not_found"}`)
	if f.snapshot(t) != before {
		t.Fatal("a refused ledger request changed stored state")
	}
	// Only GET is a read of the ledger.
	for _, verb := range []string{"POST", "PUT", "DELETE"} {
		w := f.serve(t, f.request(1, verb, ledgerPath, ""))
		closingFailureBody(t, w, 405, `{"error":"method_not_allowed"}`)
		if w.Header().Get("Allow") != "GET" {
			t.Fatalf("%s must state the admitted method", verb)
		}
	}
}

// TestTheAnswerPublishesExactlyTheAgreedKeys proves the shape of the answer is the frozen one: the six
// facts of a line and nothing else, and no total of money, no balance and no cross-branch figure beside
// the list (S3, S8).
func TestTheAnswerPublishesExactlyTheAgreedKeys(t *testing.T) {
	f := ledgerFixture(t)
	now := time.Now().UTC().Truncate(time.Second)
	f.cash(t, 2, "aporte", "100.00", "cambio", now.Add(-time.Hour))
	// One family, so the frozen key sets below describe one line and not the fixture's own openings: the
	// shape of an entry is the shape of every entry, and the quantity field of the other class of entry is
	// proven by TestTheAnswerPublishesEveryWiredFamily.
	w := f.serve(t, f.request(1, "GET", ledgerPath+
		ledgerRange(now.Add(-6*time.Hour), now.Add(time.Hour))+"&kind=cash", ""))
	if w.Code != http.StatusOK {
		t.Fatalf("the ledger read answered %d: %s", w.Code, w.Body.String())
	}
	var body json.RawMessage = w.Body.Bytes()
	top := ledgerObject(t, body, ledgerWireKeys)
	window := ledgerObject(t, top["window"], ledgerWindowKeys)
	if window["label"] == nil {
		t.Fatal("the window publishes no label")
	}
	filter := ledgerObject(t, top["filter"], ledgerFilterKeys)
	if string(filter["branch"]) != `"all"` || string(filter["kind"]) != `"cash"` {
		t.Fatalf("the filter does not publish its own values: %s", top["filter"])
	}
	var lines []json.RawMessage
	if json.Unmarshal(top["lines"], &lines) != nil || len(lines) != 1 {
		t.Fatalf("the list is not one decodable array: %s", top["lines"])
	}
	line := ledgerObject(t, lines[0], ledgerLineKeys)
	ledgerObject(t, line["branch"], ledgerLineBranchKeys)
	if string(line["amount"]) != `"100.00"` || string(line["code"]) != "null" || string(line["state"]) != "null" {
		t.Fatalf("an entry publishes its signed amount and no document facts: %s", lines[0])
	}
	// A money entry states no quantity and no unit: the two shapes cannot be confused on the wire.
	if string(line["quantity"]) != "null" || string(line["unit"]) != "null" {
		t.Fatalf("a money entry published a quantity: %s", lines[0])
	}
	if string(line["class"]) != `"entry"` || string(line["kind"]) != `"cash"` {
		t.Fatalf("an entry publishes its class and kind: %s", lines[0])
	}
	// The page and the total are the only numbers beside the list: no aggregate can hide in the frozen
	// key sets above, and the value of every published number is the server's own count.
	var total float64
	if json.Unmarshal(top["total"], &total) != nil || total != 1 {
		t.Fatalf("the total is not the count of the filtered set: %s", top["total"])
	}
}

// ---------------------------------------------------------------------------------
// The remaining kind families over the wire (T3-T7)
// ---------------------------------------------------------------------------------

// sell issues one real sale through the point of sale's own HTTP contract, so the ledger publishes a
// document the counter wrote and not a row this fixture invented.
func (f *ledgerHTTPFixture) sell(t *testing.T, branch, variant int64, unitPrice string) int64 {
	t.Helper()
	var entry int64
	if err := f.p.QueryRow(f.ctx, `SELECT catalog_entry_id FROM catalog_variants WHERE id=$1`,
		int32(variant)).Scan(&entry); err != nil {
		t.Fatalf("the catalogue entry of variant %d could not be read: %v", variant, err)
	}
	if _, err := f.prices.Write(f.ctx, auth.Identity{AccountID: 1, Location: auth.Location{ID: 1}},
		pricing.WriteInput{CatalogEntryID: entry, MinPrice: pricing.Money(unitPrice),
			SuggestedPrice: pricing.Money(unitPrice), BranchIDs: []int64{branch}}); err != nil {
		t.Fatalf("the price of variant %d could not be stated: %v", variant, err)
	}
	if _, err := f.p.Exec(f.ctx, `UPDATE inventory_balances SET existing=existing+5
 WHERE location_id=$1 AND variant_id=$2`, int16(branch), int32(variant)); err != nil {
		t.Fatalf("the stock of variant %d could not be stated: %v", variant, err)
	}
	body := fmt.Sprintf(`{"payments":[{"method":"cash","amount":%q}],`+
		`"customer":{"name":"Cliente del libro","phone":"700-00000","document":"V-123",`+
		`"address":"Av. Colón 1234"},"lines":[{"variant_id":%d,"quantity":1,`+
		`"unit_price":%q,"units":[{"serial_number":%q,"warranty_months":6}]}]}`,
		unitPrice, variant, unitPrice, "LIB-"+testpg.Random(t)[:12])
	if w := f.serve(t, f.request(int(branch), "POST", "/api/sales", body)); w.Code != 201 {
		t.Fatalf("the sale of branch %d must be issued: %d %s", branch, w.Code, w.Body.String())
	}
	var sale int64
	if err := f.p.QueryRow(f.ctx, `SELECT id FROM sales WHERE branch_location_id=$1
 ORDER BY id DESC LIMIT 1`, int16(branch)).Scan(&sale); err != nil {
		t.Fatalf("the sale of branch %d could not be read back: %v", branch, err)
	}
	return sale
}

// returnOf states one return of a sale through the counter's own HTTP contract: a partial return of
// the whole line, or the cancellation of the sale.
func (f *ledgerHTTPFixture) returnOf(t *testing.T, branch, sale, variant int64, kind, unitPrice string) {
	t.Helper()
	body := fmt.Sprintf(`{"kind":%q,"operation_key":%q,"reason":"Devolución del libro"`,
		kind, "http-return-"+testpg.Random(t)[:20])
	if kind == "devolucion" {
		body += fmt.Sprintf(`,"lines":[{"variant_id":%d,"quantity":1}]`, variant)
	}
	body += "}"
	if w := f.serve(t, f.request(int(branch), "POST",
		fmt.Sprintf("/api/sales/%d/returns", sale), body)); w.Code != 201 {
		t.Fatalf("the %s of sale %d must be stated: %d %s", kind, sale, w.Code, w.Body.String())
	}
	_ = unitPrice
}

// TestTheAnswerPublishesEveryWiredFamily proves the remaining families over the wire (T3-T7): each
// family publishes its own line class, an entry states an amount OR a quantity with its unit and a
// document states a code and a state, and a quantity is never published in the money field.
func TestTheAnswerPublishesEveryWiredFamily(t *testing.T) {
	f := ledgerFixture(t)
	now := time.Now().UTC().Truncate(time.Second)
	window := ledgerRange(now.Add(-6*time.Hour), now.Add(time.Hour))
	f.cash(t, 2, "aporte", "40.00", "cambio del libro", now.Add(-time.Hour))
	// The warehouse counts its own stock first: an adjustment of location 1 is the warehouse's document,
	// and the warehouse is not a branch (L14), so the ledger never publishes it.
	if w := f.serve(t, f.request(1, "POST", "/api/stock-adjustments",
		`{"operation_key":"http-ledger-adjustment-0","reason":"Conteo del Almacén",`+
			`"detail":"","lines":[{"variant_id":2,"counted_quantity":1}]}`)); w.Code != 201 {
		t.Fatalf("the warehouse's adjustment must be recorded: %d %s", w.Code, w.Body.String())
	}
	if warehouse := f.answer(t, window+"&kind=adjustment"); warehouse.Total != 0 || len(warehouse.Lines) != 0 {
		t.Fatalf("an adjustment of the warehouse must not be published: %+v", warehouse.Lines)
	}
	// The branch counts its own shelf: since 075 an adjustment is the branch's own document (S10).
	if w := f.serve(t, f.request(2, "POST", "/api/stock-adjustments",
		`{"operation_key":"http-ledger-adjustment-1","reason":"Conteo del libro",`+
			`"detail":"","lines":[{"variant_id":1,"counted_quantity":3}]}`)); w.Code != 201 {
		t.Fatalf("the branch adjustment must be recorded: %d %s", w.Code, w.Body.String())
	}

	answer := f.answer(t, window)
	if answer.Total != int64(len(answer.Lines)) {
		t.Fatalf("the total must count the whole filtered set, got %d of %d", len(answer.Lines), answer.Total)
	}
	var adjusted, money int
	for _, line := range answer.Lines {
		switch line.Kind {
		case ledger.KindAdjustment:
			adjusted++
			if line.Class != "entry" || line.Quantity == nil || line.Unit == nil {
				t.Fatalf("an adjustment states its signed units and their unit: %+v", line)
			}
			if *line.Unit != ledger.UnitUnit {
				t.Fatalf("a quantity is counted in whole units, got %q", *line.Unit)
			}
			// T7: a quantity is never published in the money field.
			if line.Amount != nil {
				t.Fatalf("a quantity claimed a money amount: %+v", line)
			}
			if line.Code != nil || line.State != nil {
				t.Fatalf("an entry states no document facts: %+v", line)
			}
		case ledger.KindCash:
			money++
			if line.Amount == nil || line.Quantity != nil || line.Unit != nil {
				t.Fatalf("a cash movement states money and never a quantity: %+v", line)
			}
		}
	}
	if adjusted != 1 || money == 0 {
		t.Fatalf("the answer publishes the adjustment and the cash of the fixture: %+v", answer.Lines)
	}
	// The kind filter of a quantity family answers only that family.
	only := f.answer(t, window+"&kind=adjustment")
	if only.Total != 1 || len(only.Lines) != 1 || only.Lines[0].Kind != ledger.KindAdjustment {
		t.Fatalf("kind=adjustment must publish its own line, got %d of %d", len(only.Lines), only.Total)
	}
}

// TestACancelledSaleIsOneDocumentOverTheWire proves S4 through the handler: a sale that came back whole
// is published once, as a document whose state says cancelled, with its warranty number as its code and
// with no amount at all -- never as a second negative entry.
func TestACancelledSaleIsOneDocumentOverTheWire(t *testing.T) {
	f := ledgerFixture(t)
	now := time.Now().UTC().Truncate(time.Second)
	sale := f.sell(t, 2, 1, "96000.00")
	f.returnOf(t, 2, sale, 1, "cancelacion", "96000.00")
	answer := f.answer(t, ledgerRange(now.Add(-6*time.Hour), now.Add(time.Hour)))

	var documents, entries int
	for _, line := range answer.Lines {
		if line.Kind != ledger.KindSale {
			continue
		}
		switch line.Class {
		case "document":
			documents++
			if line.State == nil || *line.State != "cancelled" {
				t.Fatalf("the cancelled sale states cancelled, got %v", line.State)
			}
			if line.Amount != nil {
				t.Fatalf("a cancelled sale is never a negative entry, got %v", *line.Amount)
			}
			if line.Code == nil || *line.Code != fmt.Sprintf("2-%06d", branchSequence(t, f, sale)) {
				t.Fatalf("the sale publishes the warranty number as its code, got %v", line.Code)
			}
		case "entry":
			entries++
		}
	}
	if documents != 1 || entries != 0 {
		t.Fatalf("a cancelled sale is one document and no entry of its family, got %d and %d",
			documents, entries)
	}
}

// branchSequence reads the sequence the database allocated for one sale, so a test never composes the
// warranty number itself.
func branchSequence(t *testing.T, f *ledgerHTTPFixture, sale int64) int64 {
	t.Helper()
	var sequence int64
	if err := f.p.QueryRow(f.ctx, `SELECT branch_sequence FROM sales WHERE id=$1`, sale).Scan(&sequence); err != nil {
		t.Fatalf("the sequence of sale %d could not be read: %v", sale, err)
	}
	return sequence
}

// TestADevolucionIsAnEntryOverTheWire proves the other half of the decision through the handler: the
// money leaving the drawer while the sale stands is an entry with a negative amount, no code, and the
// sale itself stays published as issued.
func TestADevolucionIsAnEntryOverTheWire(t *testing.T) {
	f := ledgerFixture(t)
	now := time.Now().UTC().Truncate(time.Second)
	sale := f.sell(t, 2, 1, "96000.00")
	f.returnOf(t, 2, sale, 1, "devolucion", "96000.00")
	answer := f.answer(t, ledgerRange(now.Add(-6*time.Hour), now.Add(time.Hour)))

	var returned *struct {
		amount string
		code   *string
		state  *string
	}
	for i, line := range answer.Lines {
		if strings.HasPrefix(line.ID, "return-") {
			var code, state *string
			if line.Code != nil {
				code = line.Code
			}
			if line.State != nil {
				state = line.State
			}
			returned = &struct {
				amount string
				code   *string
				state  *string
			}{amount: *line.Amount, code: code, state: state}
			if line.Kind != ledger.KindSale || line.Class != "entry" {
				t.Fatalf("a devolución is an entry of the sale family: %+v", answer.Lines[i])
			}
		}
		if line.Class == "document" && line.Kind == ledger.KindSale {
			if line.State == nil || *line.State != "issued" {
				t.Fatalf("the sale of a devolución keeps standing, got %v", line.State)
			}
		}
	}
	if returned == nil {
		t.Fatalf("the devolución must be published: %+v", answer.Lines)
	}
	if returned.amount != "-96000.00" || returned.code != nil || returned.state != nil {
		t.Fatalf("a devolución states a negative amount and no document facts: %+v", returned)
	}
}
