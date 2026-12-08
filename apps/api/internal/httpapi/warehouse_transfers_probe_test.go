package httpapi

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
)

// This file is the audit of the audit: four probes an independent verifier ran from scratch, kept as
// durable regression tests beside the contract's own suite. Each one pins a property the contract states
// but does not obviously state through the tests that already exist -- the schema fact that makes the
// guard's second term unreachable-but-harmless, the refusal pair extended to a branch POST and to two
// authority cookies, the exclusive midnight of the creation range, and the count sharing the page's
// filter. They use the same fixture, the same helpers and the same real PostgreSQL the rest of the suite
// uses; nothing here is a fake and nothing here touches the shared database.

// TestProbeAuditLocationOneIsAccountOneBySchema pins the invariant that makes the guard's location term
// unreachable-but-harmless: account 1 exists only at location 1, because migration 014 refuses every
// other pair (`apps/api/migrations/014_account_administration.sql:16`). The guard
// `auth.Service.Administrator` states both terms -- account 1 AND location 1 -- and the second can only
// ever agree with the first. The test attempts the inserts and the updates that would break it and
// asserts the refusal by its own constraint, so the day that constraint admits an account 1 somewhere
// else this test fails and says the location term became load-bearing.
func TestProbeAuditLocationOneIsAccountOneBySchema(t *testing.T) {
	f := warehouseFixture(t)
	ctx := f.ctx
	// The constraint is discovered from the catalogue, never guessed here: the name the schema gives the
	// tuple rule is the name the refusal has to carry. A renamed, rewritten or dropped rule therefore
	// fails this test at its first statement instead of quietly proving nothing.
	var rule string
	if err := f.p.QueryRow(ctx, `SELECT conname FROM pg_constraint
 WHERE conrelid = 'auth_accounts'::regclass AND contype = 'c'
   AND pg_get_constraintdef(oid) LIKE '%id = 1%'
   AND pg_get_constraintdef(oid) LIKE '%location_id = 1%'
   AND pg_get_constraintdef(oid) LIKE '%location_id <> 1%'`).Scan(&rule); err != nil {
		t.Fatalf("the schema no longer states the account/location tuple rule of migration 014: %v", err)
	}
	// The pair of every account, so a refusal is proven to leave the fixture exactly as it was.
	pairs := func() string {
		t.Helper()
		var state string
		if err := f.p.QueryRow(ctx, `SELECT coalesce(string_agg(id::text||'@'||location_id::text, ',' ORDER BY id), '')
 FROM auth_accounts`).Scan(&state); err != nil {
			t.Fatal("the account fixture could not be read")
		}
		return state
	}
	before := pairs()
	if before != "1@1,2@2,3@3" {
		t.Fatalf("the fixture no longer provisions one account per location: %q", before)
	}
	for _, attempt := range []struct{ name, sql string }{
		// The shape the schema must never admit: the administrator placed at a branch. This is the case
		// the guard's location term would have to judge on its own.
		{"account 1 at a branch", `UPDATE auth_accounts SET location_id=2 WHERE id=1`},
		// The mirror of the same rule: any other account placed at the warehouse.
		{"another account at the warehouse", `INSERT INTO auth_accounts(id,location_id,username,password_hash)
 VALUES(20,1,'second_warehouse','opaque-hash')`},
		{"a second account moved to the warehouse", `UPDATE auth_accounts SET location_id=1 WHERE id=2`},
	} {
		t.Run(attempt.name, func(t *testing.T) {
			_, err := f.p.Exec(ctx, attempt.sql)
			var refused *pgconn.PgError
			if err == nil {
				t.Fatalf("%s was admitted: %s no longer holds, so auth.Service.Administrator's location "+
					"term became load-bearing and needs its own test", attempt.name, rule)
			}
			if !errors.As(err, &refused) || refused.Code != "23514" || refused.ConstraintName != rule {
				t.Fatalf("%s was not refused by %s: %v", attempt.name, rule, err)
			}
			if after := pairs(); after != before {
				t.Fatalf("%s changed the accounts: %q", attempt.name, after)
			}
		})
	}
	// The two terms the guard reads are therefore one fact in the schema: exactly one account is the
	// administrator and exactly one account is assigned to the warehouse, and it is the same row.
	var administrators, atWarehouse int
	if err := f.p.QueryRow(ctx, `SELECT count(*) FILTER (WHERE id = 1 AND location_id = 1),
  count(*) FILTER (WHERE location_id = 1) FROM auth_accounts`).Scan(&administrators, &atWarehouse); err != nil {
		t.Fatal("the administrator invariant could not be read")
	}
	if administrators != 1 || atWarehouse != 1 {
		t.Fatalf("the administrator is not the only account at location 1: %d of %d",
			administrators, atWarehouse)
	}
}

// ledgerAnswer drives the ledger's own read for one prepared request and returns exactly what it
// published, so a refusal is read from the contract that states it instead of being retyped here.
func (f *warehouseHTTPFixture) ledgerAnswer(t *testing.T, r *http.Request) (int, string) {
	t.Helper()
	w := httptest.NewRecorder()
	f.ledger.ServeHTTP(w, r)
	return w.Code, w.Body.String()
}

// TestProbeAuditRefusalPair extends the byte-equality of the refusal to the two cases the contract's own
// suite does not state: a branch POST to the audit path, paired against the ledger's own POST, and a
// request carrying two authority cookies, paired against the ledger's answer to the same request. One
// permission means one refusal (S3), so the pair is the whole assertion: same status, same bytes.
func TestProbeAuditRefusalPair(t *testing.T) {
	f := warehouseFixture(t)
	// A branch posting here must learn nothing, and it must learn exactly what the ledger's POST teaches
	// it: neither the method nor the audit's own path adds a word to the refusal.
	for _, actor := range []int{2, 1} {
		audit := f.serve(t, f.request(actor, "POST", warehouseTransfersPath, ""))
		status, body := f.ledgerAnswer(t, f.request(actor, "POST", ledgerPath, ""))
		if audit.Code != status || audit.Body.String() != body {
			t.Fatalf("actor %d POST: the audit answered %d %s, the ledger answers %d %s",
				actor, audit.Code, audit.Body.String(), status, body)
		}
		if actor == 2 && (audit.Code != 403 || audit.Body.String() != "{\"error\":\"forbidden\"}\n") {
			t.Fatalf("a branch POST must be forbidden before the method is read: %d %s",
				audit.Code, audit.Body.String())
		}
	}
	// The refusal of a branch does not depend on the verb it used: the POST pair above and the GET pair
	// below are the same refusal, which is what "before the method" means on the wire.
	auditGet := f.serve(t, f.request(2, "GET", warehouseTransfersPath, ""))
	auditPost := f.serve(t, f.request(2, "POST", warehouseTransfersPath, ""))
	if auditGet.Code != auditPost.Code || auditGet.Body.String() != auditPost.Body.String() {
		t.Fatalf("a branch's GET answered %d %s, its POST answered %d %s",
			auditGet.Code, auditGet.Body.String(), auditPost.Code, auditPost.Body.String())
	}
	// Two authority cookies are never a way in: the pair is the crate's own refusal, "multiple authority
	// cookies are never equivalent to absence", and the ledger states it identically. The pair that
	// matters is the smuggled one -- an administrator cookie beside another -- so it is tried first.
	cookies := func(actor int, verb, target string, values ...string) *http.Request {
		r := f.request(actor, verb, target, "")
		// The fixture's own cookie is replaced by the exact pair a smuggler would send: the request keeps
		// the origin and the CSRF token of the actor it claims to be, so the only thing under test is the
		// duplicated authority cookie.
		r.Header.Del("Cookie")
		for _, value := range values {
			r.AddCookie(&http.Cookie{Name: sessionCookie, Value: value})
		}
		return r
	}
	for _, tc := range []struct {
		name   string
		actor  int
		verb   string
		values []string
	}{
		{"the administrator beside itself", 1, "GET", []string{f.tokens[0], f.tokens[0]}},
		{"an administrator smuggled beside a branch", 2, "GET", []string{f.tokens[0], f.tokens[1]}},
		{"the branch beside itself", 2, "GET", []string{f.tokens[1], f.tokens[1]}},
		{"an administrator smuggled into a POST", 2, "POST", []string{f.tokens[0], f.tokens[1]}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			before := f.snapshot(t)
			audit := f.serve(t, cookies(tc.actor, tc.verb, warehouseTransfersPath, tc.values...))
			status, body := f.ledgerAnswer(t, cookies(tc.actor, tc.verb, ledgerPath, tc.values...))
			if audit.Code != status || audit.Body.String() != body {
				t.Fatalf("%s: the audit answered %d %s, the ledger answers %d %s",
					tc.name, audit.Code, audit.Body.String(), status, body)
			}
			closingFailureBody(t, audit, 400, `{"error":"invalid_request"}`)
			if f.snapshot(t) != before {
				t.Fatalf("%s: a doubled authority cookie changed stored state", tc.name)
			}
		})
	}
	// The administrator still reads the audit with one cookie: the doubled pairing is what was refused,
	// never the session itself.
	if w := f.serve(t, f.request(1, "GET", warehouseTransfersPath, "")); w.Code != http.StatusOK {
		t.Fatalf("the administrator must still read the audit: %d %s", w.Code, w.Body.String())
	}
}

// TestProbeAuditUpperBoundIsHalfOpen pins the instants that decide both date windows of this contract,
// end to end through the route, and says which axis each one belongs to.
//
// The creation window (S7): a transfer created at 23:59:59 Bolivia of the last typed day is inside it
// and one created at 00:00:00 of the day after is outside, so the upper term `$5` is exclusive; a
// transfer created at 00:00:00 of the first typed day is inside while one created a second earlier is
// outside, so the start `$4` is inclusive. It also pins that the creation window reads nothing but the
// creation instant: a transfer created before the range and dispatched inside it is absent, which is
// the assertion that catches a window filtering the dispatch instant instead.
//
// The dispatch window (S12), the second, independent axis Task T7 added: a dispatch instant at exactly
// midnight of the first typed day is inside the window and one a second earlier is outside, so `$6` is
// inclusive; a dispatch instant at 23:59:59 Bolivia of the last typed day is inside and one at midnight
// of the day after is outside, so `$7` is exclusive (and each bound is pinned both with the other one
// typed and alone, because an open end stays open); and a transfer whose dispatch instant was never
// stated is outside every dispatch window, closed or half-typed.
//
// What this probe does not cover, and leaves to the store: the instants read from the query fields
// instead of over the wire, and the read model's own guard on a dispatch pair that is empty or inverted
// (`apps/api/internal/transfers/warehouse_list.go:114-123`), which no request reaches through this route
// because the handler composes the pair first. Those are `TestWA1WarehouseListDispatchRange` in
// `apps/api/internal/transfers/warehouse_list_test.go`.
func TestProbeAuditUpperBoundIsHalfOpen(t *testing.T) {
	f := warehouseFixture(t)
	lastSecond := f.create(t, 2, 1, "wh-probe-upper-last-second-1")
	exclusive := f.create(t, 2, 1, "wh-probe-upper-exclusive-0001")
	firstSecond := f.create(t, 2, 1, "wh-probe-upper-first-second-1")
	beforeStart := f.create(t, 2, 1, "wh-probe-upper-before-start-1")
	// A dispatched transfer whose creation is outside the range but whose dispatch instant is inside it,
	// so a filter reading the dispatch instant instead of the creation instant would list it and fail here.
	dispatchedOutside := f.create(t, 2, 1, "wh-probe-upper-dispatched-out-1")
	f.approve(t, 1, dispatchedOutside)
	f.dispatch(t, 1, dispatchedOutside)
	f.backdate(t, lastSecond, time.Date(2026, 12, 7, 23, 59, 59, 0, warehouseBolivia))
	f.backdate(t, exclusive, time.Date(2026, 12, 8, 0, 0, 0, 0, warehouseBolivia))
	f.backdate(t, firstSecond, time.Date(2026, 12, 1, 0, 0, 0, 0, warehouseBolivia))
	f.backdate(t, beforeStart, time.Date(2026, 11, 30, 23, 59, 59, 0, warehouseBolivia))
	// The schema keeps a decided row's decision after its creation (`transfer_requests_decision_check`),
	// so this one is created before the range and dispatched today, inside it: the two axes disagree on
	// purpose and only the creation axis may decide.
	f.backdate(t, dispatchedOutside, time.Date(2026, 11, 15, 12, 0, 0, 0, warehouseBolivia))
	answer := f.answer(t, "?created_from=2026-12-01&created_until=2026-12-07")
	got := answer.ids(t)
	want := []int64{lastSecond, firstSecond}
	if answer.total(t) != int64(len(want)) || len(got) != len(want) {
		t.Fatalf("the half-open range published %d of %q rows: %v", len(got), answer.TotalCount, got)
	}
	for i, id := range want {
		if got[i] != warehouseIdentity(id) {
			t.Fatalf("the half-open range published %v, want %v", got, want)
		}
	}
	published := make(map[string]bool, len(got))
	for _, id := range got {
		published[id] = true
	}
	if !published[warehouseIdentity(lastSecond)] {
		t.Fatalf("a transfer created at 23:59:59 Bolivia of the last typed day must be inside the range: %v", got)
	}
	if published[warehouseIdentity(exclusive)] {
		t.Fatalf("a transfer created at 00:00:00 Bolivia of the day after the range must be outside it: %v", got)
	}
	if !published[warehouseIdentity(firstSecond)] {
		t.Fatalf("a transfer created at 00:00:00 Bolivia of the first typed day must be inside the range: %v", got)
	}
	if published[warehouseIdentity(beforeStart)] {
		t.Fatalf("a transfer created at 23:59:59 Bolivia of the day before the range must be outside it: %v", got)
	}
	if published[warehouseIdentity(dispatchedOutside)] {
		t.Fatalf("the range filters the creation and never the dispatch instant: %v", got)
	}
	// The dispatch window is its own axis, stated beside the creation one: pin its instant inside the
	// same typed days and it is the one row a dispatch window publishes, while the transfers whose
	// dispatch instant was never stated are outside every dispatch window.
	f.backdateDispatch(t, dispatchedOutside, time.Date(2026, 11, 15, 12, 0, 0, 0, warehouseBolivia),
		time.Date(2026, 12, 3, 12, 0, 0, 0, warehouseBolivia))
	dispatchedRange := f.answer(t, "?dispatched_from=2026-12-01&dispatched_until=2026-12-07")
	if total := dispatchedRange.total(t); total != 1 || len(dispatchedRange.ids(t)) != 1 ||
		dispatchedRange.ids(t)[0] != warehouseIdentity(dispatchedOutside) {
		t.Fatalf("the dispatch window must hold exactly the transfer dispatched inside it: %q %v",
			dispatchedRange.TotalCount, dispatchedRange.ids(t))
	}
	// The upper bound is exclusive on its own, without a start typed beside it: an open start keeps the
	// whole past -- including the transfer created in November and dispatched today -- and still stops
	// where the day after the last typed one starts.
	open := f.answer(t, "?created_until=2026-12-07")
	openWant := []int64{lastSecond, firstSecond, beforeStart, dispatchedOutside}
	openIDs := open.ids(t)
	if open.total(t) != int64(len(openWant)) || len(openIDs) != len(openWant) {
		t.Fatalf("an open start below the exclusive midnight must hold %d rows, got %q %v",
			len(openWant), open.TotalCount, openIDs)
	}
	for i, id := range openWant {
		if openIDs[i] != warehouseIdentity(id) {
			t.Fatalf("the open start published %v, want %v", openIDs, openWant)
		}
	}
	for _, id := range openIDs {
		if id == warehouseIdentity(exclusive) {
			t.Fatalf("the exclusive midnight must hold without a typed start too: %v", openIDs)
		}
	} // The dispatch bound is half-open on its own too: a dispatch instant that is exactly midnight of
	// the day after the last typed one is outside it, and one a second earlier is inside it.
	edge := f.create(t, 2, 1, "wh-probe-upper-dispatch-edge-1")
	f.approve(t, 1, edge)
	f.dispatch(t, 1, edge)
	f.backdateDispatch(t, edge, time.Date(2026, 11, 10, 12, 0, 0, 0, warehouseBolivia),
		time.Date(2026, 12, 8, 0, 0, 0, 0, warehouseBolivia))
	inside := f.create(t, 2, 1, "wh-probe-upper-dispatch-inside-1")
	f.approve(t, 1, inside)
	f.dispatch(t, 1, inside)
	f.backdateDispatch(t, inside, time.Date(2026, 11, 10, 12, 0, 0, 0, warehouseBolivia),
		time.Date(2026, 12, 7, 23, 59, 59, 0, warehouseBolivia))
	halfOpen := f.answer(t, "?dispatched_until=2026-12-07")
	openDispatch := make(map[string]bool, len(halfOpen.ids(t)))
	for _, id := range halfOpen.ids(t) {
		openDispatch[id] = true
	}
	if !openDispatch[warehouseIdentity(inside)] {
		t.Fatalf("a transfer dispatched at 23:59:59 Bolivia of the last typed day must be inside: %v", halfOpen.ids(t))
	}
	if openDispatch[warehouseIdentity(edge)] {
		t.Fatalf("a transfer dispatched at 00:00:00 Bolivia of the day after must be outside: %v", halfOpen.ids(t))
	}
	if openDispatch[warehouseIdentity(lastSecond)] || openDispatch[warehouseIdentity(firstSecond)] ||
		openDispatch[warehouseIdentity(beforeStart)] {
		t.Fatalf("a transfer with no dispatch instant is outside every dispatch window: %v", halfOpen.ids(t))
	}
	// The dispatch window's start is inclusive, and this is the pair that pins it: a dispatch instant of
	// exactly midnight of the first typed day is inside the window, one a second earlier is outside it.
	// Narrow the start term to `>` and the midnight row falls out of the window, so the first assertion
	// below fails; open the term and the row a second earlier is the one that fails.
	startEdge := f.create(t, 2, 1, "wh-probe-upper-dispatch-start1")
	f.approve(t, 1, startEdge)
	f.dispatch(t, 1, startEdge)
	f.backdateDispatch(t, startEdge, time.Date(2026, 11, 10, 12, 0, 0, 0, warehouseBolivia),
		time.Date(2026, 12, 1, 0, 0, 0, 0, warehouseBolivia))
	startBefore := f.create(t, 2, 1, "wh-probe-upper-dispatch-before1")
	f.approve(t, 1, startBefore)
	f.dispatch(t, 1, startBefore)
	f.backdateDispatch(t, startBefore, time.Date(2026, 11, 10, 12, 0, 0, 0, warehouseBolivia),
		time.Date(2026, 11, 30, 23, 59, 59, 0, warehouseBolivia))
	fromWindow := f.answer(t, "?dispatched_from=2026-12-01&dispatched_until=2026-12-07")
	started := make(map[string]bool, len(fromWindow.ids(t)))
	for _, id := range fromWindow.ids(t) {
		started[id] = true
	}
	if !started[warehouseIdentity(startEdge)] {
		t.Fatalf("a transfer dispatched at 00:00:00 Bolivia of the first typed day must be inside: %v",
			fromWindow.ids(t))
	}
	if started[warehouseIdentity(startBefore)] {
		t.Fatalf("a transfer dispatched a second before the first typed day must be outside: %v",
			fromWindow.ids(t))
	}
	if total := fromWindow.total(t); total != int64(len(started)) {
		t.Fatalf("the count must describe the same dispatch window: %q of %d rows",
			fromWindow.TotalCount, len(started))
	}
}

// TestProbeAuditTotalSharesTheFilter proves `total_count` and the page are one read of one filter: for
// every term of S6, and for the terms combined, the count of the whole filtered set equals the rows the
// page shows and the per-term totals partition the universe. A count that dropped a term shows up as a
// mismatch, and an `origin` that kept the foreign rows shows up in the ids.
func TestProbeAuditTotalSharesTheFilter(t *testing.T) {
	f := warehouseFixture(t)
	// One transfer between two other branches, and three the warehouse is a party to, in three states:
	// the universe of the audit is all four (S2) and the filters of S6 have to narrow it exactly. A branch
	// request travels from its counterparty to its creator, so `origin` and `destination` name the side of
	// the document each one is: the foreign one is created by branch B and travels from A to B.
	foreign := f.create(t, 3, 2, "wh-probe-total-foreign-00001")
	toWarehouse := f.create(t, 2, 1, "wh-probe-total-to-warehouse-1")
	approved := f.create(t, 3, 1, "wh-probe-total-approved-0001")
	inTransit := f.create(t, 2, 1, "wh-probe-total-transit-00001")
	f.approve(t, 1, approved)
	f.approve(t, 1, inTransit)
	f.dispatch(t, 1, inTransit)
	for _, tc := range []struct {
		name  string
		query string
		want  []int64
	}{
		{"no_filter", "", []int64{inTransit, approved, toWarehouse, foreign}},
		{"status_all", "?status=all", []int64{inTransit, approved, toWarehouse, foreign}},
		{"status_pending", "?status=pending", []int64{toWarehouse, foreign}},
		{"status_approved", "?status=approved", []int64{approved}},
		{"status_in_transit", "?status=in_transit", []int64{inTransit}},
		{"status_received_has_none", "?status=received", []int64{}},
		{"origin_warehouse_excludes_the_foreign_row", "?origin=1", []int64{inTransit, approved, toWarehouse}},
		{"destination_branch_b_holds_the_foreign_row", "?destination=3", []int64{approved, foreign}},
		{"both_branches", "?origin=1&destination=3", []int64{approved}},
		{"status_and_origin", "?status=pending&origin=1", []int64{toWarehouse}},
		{"status_and_destination", "?status=pending&destination=2", []int64{toWarehouse}},
		{"every_filter_at_once", "?origin=2&destination=3&status=pending", []int64{foreign}},
		{"terms_that_name_nothing", "?origin=3&status=approved", []int64{}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			answer := f.answer(t, tc.query)
			got := answer.ids(t)
			// The count and the page share the filter or they do not: over a set that fits one page, the
			// published total is the number of rows the same read published, term by term.
			if total := answer.total(t); total != int64(len(got)) {
				t.Fatalf("%s published %d rows but counts %d", tc.name, len(got), total)
			}
			if len(got) != len(tc.want) {
				t.Fatalf("%s published %v, want %v", tc.name, got, tc.want)
			}
			for i, id := range tc.want {
				if got[i] != warehouseIdentity(id) {
					t.Fatalf("%s published %v, want %v", tc.name, got, tc.want)
				}
			}
		})
	}
	// The foreign transfer is a term of every filter: an `origin` that names the warehouse excludes it,
	// and the total has to shrink with the page instead of counting the universe.
	warehouseOnly := f.answer(t, "?origin=1")
	published := make(map[string]bool, len(warehouseOnly.ids(t)))
	for _, id := range warehouseOnly.ids(t) {
		published[id] = true
	}
	if published[warehouseIdentity(foreign)] {
		t.Fatalf("origin=1 published a transfer between two other branches: %v", warehouseOnly.ids(t))
	}
	if warehouseOnly.total(t) != 3 || len(published) != 3 {
		t.Fatalf("origin=1 must count exactly the three warehouse-side transfers, got %q of %d rows",
			warehouseOnly.TotalCount, len(published))
	}
	// The per-term totals partition the universe: a count that dropped a term would exceed it, and one
	// that kept a dropped term on the page would not add up.
	universe := f.answer(t, "").total(t)
	var byStatus, byOrigin, byDestination int64
	for _, status := range []string{"pending", "approved", "in_transit", "received", "cancelled", "rejected"} {
		byStatus += f.answer(t, "?status="+status).total(t)
	}
	for _, origin := range []string{"1", "2", "3"} {
		byOrigin += f.answer(t, "?origin="+origin).total(t)
	}
	for _, destination := range []string{"1", "2", "3"} {
		byDestination += f.answer(t, "?destination="+destination).total(t)
	}
	if byStatus != universe || byOrigin != universe || byDestination != universe {
		t.Fatalf("the filter terms no longer partition the universe of %d: status %d, origin %d, destination %d",
			universe, byStatus, byOrigin, byDestination)
	}
	// A page smaller than the set keeps the whole count: the total describes the filter, never the page.
	paged := f.answer(t, "?page=1&page_size=10&origin=1")
	if paged.PageSize != 10 || paged.total(t) != 3 || len(paged.ids(t)) != 3 {
		t.Fatalf("the count must describe the filter and not the page: %q %v", paged.TotalCount, paged.ids(t))
	}
}
