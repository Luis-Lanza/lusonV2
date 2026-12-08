package transfers_test

import (
	"context"
	"errors"
	"fmt"
	"math"
	"reflect"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/testpg"
	"luson/api/internal/transfers"
)

// warehouseBolivia is the fixed offset the whole product places the calendar on: the production
// image is built from scratch with no time/tzdata, so a Bolivia day is composed from the offset and
// never looked up by name. It is the rule the ledger's window already applies, stated here so the
// fixture writes the same days the read is asked for.
var warehouseBolivia = time.FixedZone("America/La_Paz", -4*60*60)

// boliviaDay is midnight of one Bolivia calendar day, read in the fixed offset above.
func boliviaDay(day time.Time) time.Time {
	local := day.In(warehouseBolivia)
	return time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, warehouseBolivia)
}

// boliviaWindow is the window covering the whole Bolivia days from the first to the last, both
// inclusive: it starts at the first day's midnight and ends where the day after the last one starts.
func boliviaWindow(first, last time.Time) (time.Time, time.Time) {
	return boliviaDay(first), boliviaDay(last).AddDate(0, 0, 1)
}

// warehouseSeed inserts one Pending branch request with the creation instant the test pins and the
// lines it carries: the header and its items in the same transaction, which is the only way the
// schema admits a request. A nil created is now()'s transaction timestamp, shared by every row
// written in that transaction.
func warehouseSeed(t *testing.T, ctx context.Context, tx pgx.Tx, created *time.Time,
	origin, destination int, items ...transfers.Line) int64 {
	t.Helper()
	var id int64
	if tx.QueryRow(ctx, `INSERT INTO transfer_requests(creator_location_id,kind,origin_location_id,
 destination_location_id,approver_location_id,retry_key,payload_sha256,created_at)
 VALUES($1,'request_stock',$2,$3,$2,$4,decode(repeat('00',32),'hex'),
 coalesce($5::timestamptz,now())) RETURNING id`,
		destination, origin, destination, "warehouse-seed-"+testpg.Random(t)[:24], created).Scan(&id) != nil {
		t.Fatal("warehouse seed header failed")
	}
	for _, line := range items {
		if _, err := tx.Exec(ctx,
			"INSERT INTO transfer_request_items(request_id,variant_id,quantity) VALUES($1,$2,$3)",
			id, int32(line.VariantID), line.Quantity); err != nil {
			t.Fatal("warehouse seed line failed")
		}
	}
	return id
}

// warehouseSeedCommit is the committed form of warehouseSeed, one transaction per request.
func warehouseSeedCommit(t *testing.T, ctx context.Context, p *pgxpool.Pool, created *time.Time,
	origin, destination int, items ...transfers.Line) int64 {
	t.Helper()
	tx, err := p.Begin(ctx)
	if err != nil {
		t.Fatal("warehouse seed begin failed")
	}
	defer tx.Rollback(ctx)
	id := warehouseSeed(t, ctx, tx, created, origin, destination, items...)
	if err := tx.Commit(ctx); err != nil {
		t.Fatal("warehouse seed commit failed")
	}
	return id
}

// warehouseInstant reads one RFC3339 instant of a fixture, which is how every instant of this file is
// stated: a wall-clock moment of a real zone, never a wall-clock guess of the server's.
func warehouseInstant(t *testing.T, text string) time.Time {
	t.Helper()
	moment, err := time.Parse(time.RFC3339, text)
	if err != nil {
		t.Fatal("warehouse fixture instant is not RFC3339:", text)
	}
	return moment
}

// warehouseStamp is the layout these fixtures write an instant with: PostgreSQL's own, with the
// offset spelled out.
func warehouseStamp(at time.Time) string {
	return at.UTC().Format("2006-01-02 15:04:05.999999-07:00")
}

// warehouseCreatedAt states the creation instant of one header, which the schema stamps from now().
// An UPDATE of a transfer is refused by its own guards, so this fixture disables the row triggers for
// the length of that single statement and leaves every other rule exactly as it was.
func warehouseCreatedAt(t *testing.T, ctx context.Context, p *pgxpool.Pool, id int64, created time.Time) {
	t.Helper()
	a01Exec(t, ctx, p, fmt.Sprintf(`DO $$
 BEGIN
  ALTER TABLE transfer_requests DISABLE TRIGGER USER;
  UPDATE transfer_requests SET created_at='%s' WHERE id=%d;
  ALTER TABLE transfer_requests ENABLE TRIGGER USER;
 END $$`, warehouseStamp(created), id))
}

// warehouseDispatchedAt states the three instants a dispatched transfer carries -- created, decided
// and dispatched, in the order the schema requires of them -- together with the consumption instant of
// its own allocations, which a real dispatch binds to the dispatch instant. It is one SQL statement
// with the row triggers disabled for its own length, exactly like warehouseCreatedAt, and the decision
// instant is derived: an hour before the dispatch, or the creation itself when that is later.
func warehouseDispatchedAt(t *testing.T, ctx context.Context, p *pgxpool.Pool, id int64,
	created, dispatched time.Time) {
	t.Helper()
	decided := dispatched.Add(-time.Hour)
	if decided.Before(created) {
		decided = created
	}
	a01Exec(t, ctx, p, fmt.Sprintf(`DO $$
 BEGIN
  ALTER TABLE transfer_requests DISABLE TRIGGER USER;
  ALTER TABLE transfer_request_allocations DISABLE TRIGGER USER;
  UPDATE transfer_requests SET created_at='%s', decided_at='%s', dispatched_at='%s' WHERE id=%d;
  UPDATE transfer_request_allocations SET consumed_at='%s' WHERE request_id=%d;
  ALTER TABLE transfer_requests ENABLE TRIGGER USER;
  ALTER TABLE transfer_request_allocations ENABLE TRIGGER USER;
 END $$`, warehouseStamp(created), warehouseStamp(decided), warehouseStamp(dispatched), id,
		warehouseStamp(dispatched), id))
}

// warehouseIDs is the page's own order as ids: the order is part of the contract, so a test states
// the list it expects instead of a set that any order would satisfy.
func warehouseIDs(page transfers.WarehousePage) []int64 {
	ids := make([]int64, 0, len(page.Records))
	for _, row := range page.Records {
		ids = append(ids, row.ID)
	}
	return ids
}

// warehouseAssert pins the total of the filtered set and the exact order of the page.
func warehouseAssert(t *testing.T, page transfers.WarehousePage, total int64, want ...int64) {
	t.Helper()
	if page.Total != total || page.Records == nil || !reflect.DeepEqual(warehouseIDs(page), want) {
		t.Fatalf("warehouse list = total %d %v, want total %d %v",
			page.Total, warehouseIDs(page), total, want)
	}
}

// warehouseEqual pins one row: the facts of S4 and nothing derived from them.
func warehouseEqual(t *testing.T, got, want transfers.WarehouseRow) {
	t.Helper()
	same := got.ID == want.ID && got.Reference == want.Reference && got.Kind == want.Kind &&
		got.Status == want.Status && got.Origin == want.Origin && got.Destination == want.Destination &&
		got.CreatedAt.Equal(want.CreatedAt) && got.LineCount == want.LineCount && got.Units == want.Units &&
		(got.DispatchedAt == nil) == (want.DispatchedAt == nil) &&
		(got.DispatchedAt == nil || got.DispatchedAt.Equal(*want.DispatchedAt))
	if !same {
		t.Fatalf("warehouse row = %+v, want %+v", got, want)
	}
}

// TestWA1WarehouseListDependencies pins the read model's boundary: a dependency or a query this
// contract does not write is refused before any SQL runs, on a pool that is never connected.
func TestWA1WarehouseListDependencies(t *testing.T) {
	for _, tc := range []struct {
		name  string
		store *transfers.Store
		ctx   context.Context
	}{
		{"nil_context", transfers.New(&pgxpool.Pool{}), nil},
		{"nil_pool", transfers.New(nil), context.Background()},
		{"zero_store", &transfers.Store{}, context.Background()},
		{"nil_receiver", nil, context.Background()},
	} {
		t.Run(tc.name, func(t *testing.T) {
			defer func() {
				if recover() != nil {
					t.Error("WarehouseList dependency boundary panicked")
				}
			}()
			got, err := tc.store.WarehouseList(tc.ctx, transfers.WarehouseQuery{})
			if err != transfers.ErrUnavailable || !reflect.DeepEqual(got, transfers.WarehousePage{}) {
				t.Fatal("WarehouseList dependency boundary not sanitized/zero")
			}
		})
	}
	day := time.Date(2026, 12, 1, 0, 0, 0, 0, warehouseBolivia)
	later := day.AddDate(0, 0, 6)
	nilInstant := time.Time{}
	for _, tc := range []struct {
		name  string
		query transfers.WarehouseQuery
	}{
		{"negative_page", transfers.WarehouseQuery{Page: -1}},
		{"page_bound", transfers.WarehouseQuery{Page: 1_000_001}},
		{"page_overflow", transfers.WarehouseQuery{Page: math.MaxInt64}},
		{"negative_size", transfers.WarehouseQuery{PageSize: -1}},
		{"arbitrary_size", transfers.WarehouseQuery{PageSize: 11}},
		{"unsupported_status", transfers.WarehouseQuery{Status: "dispatched"}},
		{"status_case", transfers.WarehouseQuery{Status: "Pending"}},
		{"status_space", transfers.WarehouseQuery{Status: " pending"}},
		{"status_blank", transfers.WarehouseQuery{Status: " "}},
		{"origin_negative", transfers.WarehouseQuery{Origin: -1}},
		{"origin_overflow", transfers.WarehouseQuery{Origin: 32768}},
		{"destination_negative", transfers.WarehouseQuery{Destination: -2}},
		{"destination_overflow", transfers.WarehouseQuery{Destination: 32768}},
		{"inverted_range", transfers.WarehouseQuery{CreatedFrom: &later, CreatedUntil: &day}},
		{"empty_range", transfers.WarehouseQuery{CreatedFrom: &day, CreatedUntil: &day}},
		{"zero_from", transfers.WarehouseQuery{CreatedFrom: &nilInstant}},
		{"zero_until", transfers.WarehouseQuery{CreatedUntil: &nilInstant}},
		// S12 states the same two rules for the dispatch window: zero is never a bound and a pair
		// belongs to a window only in the order that reads as a stretch of time.
		{"inverted_dispatch_range", transfers.WarehouseQuery{DispatchedFrom: &later, DispatchedUntil: &day}},
		{"empty_dispatch_range", transfers.WarehouseQuery{DispatchedFrom: &day, DispatchedUntil: &day}},
		{"zero_dispatched_from", transfers.WarehouseQuery{DispatchedFrom: &nilInstant}},
		{"zero_dispatched_until", transfers.WarehouseQuery{DispatchedUntil: &nilInstant}},
		{"inverted_dispatch_range_beside_a_creation_window",
			transfers.WarehouseQuery{CreatedFrom: &day, CreatedUntil: &later, DispatchedFrom: &later, DispatchedUntil: &day}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			defer func() {
				if recover() != nil {
					t.Error("WarehouseList input guard accessed placeholder pool")
				}
			}()
			got, err := transfers.New(&pgxpool.Pool{}).WarehouseList(context.Background(), tc.query)
			if !errors.Is(err, transfers.ErrInvalid) || !reflect.DeepEqual(got, transfers.WarehousePage{}) {
				t.Fatal("WarehouseList query guard did not reject before SQL")
			}
		})
	}
}

// TestWA1WarehouseListUniverse is S2: every transfer in every state, between any two branches, and
// the ones the warehouse is not a party to are the point of the read. It also pins the two facts S5
// needs back -- the state and the dispatch instant -- and proves the read mutates nothing.
func TestWA1WarehouseListUniverse(t *testing.T) {
	ctx, p, s := fixture(t)
	// A branch-to-branch request: the warehouse is neither the origin nor the destination.
	foreign := input()
	foreign.CounterpartyID = 3
	foreign.RetryKey = "wa1-branch-to-branch-key-01"
	foreignRequest := create(t, ctx, s, 2, foreign).Request
	if foreignRequest.Origin.ID != 3 || foreignRequest.Destination.ID != 2 {
		t.Fatal("branch-to-branch fixture direction changed")
	}
	request := func(key string, counterparty int) transfers.Request {
		t.Helper()
		in := input()
		in.CounterpartyID = counterparty
		in.RetryKey = key
		return create(t, ctx, s, 2, in).Request
	}
	approve := func(r transfers.Request) transfers.Request {
		t.Helper()
		got, err := s.Approve(ctx, actor(r.Approver.ID), r.ID)
		if err != nil {
			t.Fatal("warehouse universe approval failed:", err)
		}
		return got
	}
	pending := request("wa1-pending-key-000001", 1)
	approved := approve(request("wa1-approved-key-00001", 1))
	rejectedRequest := request("wa1-rejected-key-00001", 1)
	if _, err := s.Reject(ctx, actor(1), rejectedRequest.ID); err != nil {
		t.Fatal("warehouse universe rejection failed:", err)
	}
	cancelledRequest := request("wa1-cancelled-key-0001", 1)
	if _, err := s.Cancel(ctx, actor(2), cancelledRequest.ID); err != nil {
		t.Fatal("warehouse universe cancellation failed:", err)
	}
	inTransit := approve(request("wa1-transit-key-000001", 1))
	inTransit, err := s.Dispatch(ctx, actor(inTransit.Origin.ID), inTransit.ID)
	if err != nil {
		t.Fatal("warehouse universe dispatch failed:", err)
	}
	received := approve(request("wa1-received-key-00001", 1))
	received, err = s.Dispatch(ctx, actor(received.Origin.ID), received.ID)
	if err != nil {
		t.Fatal("warehouse universe dispatch failed:", err)
	}
	received, err = s.Receive(ctx, actor(received.Destination.ID), received.ID, receiptInput(received))
	if err != nil {
		t.Fatal("warehouse universe receipt failed:", err)
	}
	direct := input()
	direct.Kind, direct.CounterpartyID = transfers.DirectShipment, 3
	direct.RetryKey = "wa1-direct-key-00000001"
	directRequest := create(t, ctx, s, 1, direct).Request
	after := outcomeSnapshot(t, ctx, p)
	page, err := s.WarehouseList(ctx, transfers.WarehouseQuery{})
	if err != nil {
		t.Fatal("warehouse list of every transfer failed:", err)
	}
	if page.Page != 1 || page.PageSize != 25 {
		t.Fatal("warehouse list defaults changed")
	}
	if want := []int64{directRequest.ID, received.ID, inTransit.ID, cancelledRequest.ID,
		rejectedRequest.ID, approved.ID, pending.ID, foreignRequest.ID}; !reflect.DeepEqual(warehouseIDs(page), want) {
		t.Fatalf("warehouse universe order = %v, want %v", warehouseIDs(page), want)
	}
	states := map[int64]struct {
		status     string
		kind       transfers.Kind
		dispatched bool
	}{
		foreignRequest.ID:   {"pending", transfers.RequestStock, false},
		pending.ID:          {"pending", transfers.RequestStock, false},
		approved.ID:         {"approved", transfers.RequestStock, false},
		rejectedRequest.ID:  {"rejected", transfers.RequestStock, false},
		cancelledRequest.ID: {"cancelled", transfers.RequestStock, false},
		inTransit.ID:        {"in_transit", transfers.RequestStock, true},
		received.ID:         {"received", transfers.RequestStock, true},
		directRequest.ID:    {"approved", transfers.DirectShipment, false},
	}
	byID := map[int64]transfers.Request{
		foreignRequest.ID: foreignRequest, pending.ID: pending, approved.ID: approved,
		rejectedRequest.ID: rejectedRequest, cancelledRequest.ID: cancelledRequest,
		inTransit.ID: inTransit, received.ID: received, directRequest.ID: directRequest,
	}
	for _, row := range page.Records {
		want, published := states[row.ID]
		if !published {
			t.Fatalf("warehouse list published an unexpected transfer %d", row.ID)
		}
		source := byID[row.ID]
		expected := transfers.WarehouseRow{
			ID: row.ID, Reference: fmt.Sprintf("TR-%03d", row.ID), Kind: want.kind,
			Status: want.status, Origin: source.Origin, Destination: source.Destination,
			CreatedAt: source.CreatedAt, DispatchedAt: source.DispatchedAt,
			LineCount: int64(len(source.Items)), Units: 3,
		}
		warehouseEqual(t, row, expected)
		// S5: the row states the two facts the rule reads and decides nothing. A dispatched
		// transfer carries the instant, a rejected or pending one carries none at all.
		if (row.DispatchedAt != nil) != want.dispatched {
			t.Fatalf("transfer %d dispatch instant = %v, want present %t", row.ID, row.DispatchedAt, want.dispatched)
		}
	}
	// A read that mutates is not this path: nothing moved between the flows and the answer.
	if outcomeSnapshot(t, ctx, p) != after {
		t.Fatal("warehouse list mutated persisted state")
	}
	foreignRow := transfers.WarehouseRow{}
	for _, row := range page.Records {
		if row.ID == foreignRequest.ID {
			foreignRow = row
		}
	}
	if foreignRow.Origin.ID != 3 || foreignRow.Destination.ID != 2 ||
		foreignRow.Origin.Name != "Sucursal B" || foreignRow.Destination.Name != "Sucursal A" {
		t.Fatal("a transfer between two other branches was hidden or misread")
	}
}

// TestWA1WarehouseListFilters is S6: every filter narrows on its own, the state "all" is the whole
// universe, and the total always counts the same filtered set the page shows. The fixture is written
// through the store's own flows, so every state of the closed vocabulary is a real one.
func TestWA1WarehouseListFilters(t *testing.T) {
	ctx, _, s := fixture(t)
	request := func(account, counterparty int, kind transfers.Kind, key string) transfers.Request {
		t.Helper()
		in := input()
		in.Kind, in.CounterpartyID, in.RetryKey = kind, counterparty, key
		return create(t, ctx, s, account, in).Request
	}
	pending12 := request(2, 1, transfers.RequestStock, "wa1-filter-pending-12---01")
	pending13 := request(3, 1, transfers.RequestStock, "wa1-filter-pending-13---01")
	pending23 := request(3, 2, transfers.RequestStock, "wa1-filter-pending-23---01")
	pending32 := request(2, 3, transfers.RequestStock, "wa1-filter-pending-32---01")
	approved32 := request(2, 3, transfers.RequestStock, "wa1-filter-approved-32---01")
	if _, err := s.Approve(ctx, actor(3), approved32.ID); err != nil {
		t.Fatal("warehouse filter approval setup failed:", err)
	}
	rejected13 := request(3, 1, transfers.RequestStock, "wa1-filter-rejected-13---01")
	if _, err := s.Reject(ctx, actor(1), rejected13.ID); err != nil {
		t.Fatal("warehouse filter rejection setup failed:", err)
	}
	cancelled23 := request(3, 2, transfers.RequestStock, "wa1-filter-cancelled-23--01")
	if _, err := s.Cancel(ctx, actor(3), cancelled23.ID); err != nil {
		t.Fatal("warehouse filter cancellation setup failed:", err)
	}
	inTransit := request(2, 1, transfers.RequestStock, "wa1-filter-transit-12---01")
	if _, err := s.Approve(ctx, actor(1), inTransit.ID); err != nil {
		t.Fatal("warehouse filter approval setup failed:", err)
	}
	if _, err := s.Dispatch(ctx, actor(1), inTransit.ID); err != nil {
		t.Fatal("warehouse filter dispatch setup failed:", err)
	}
	received := request(3, 1, transfers.SendToWarehouse, "wa1-filter-received-31--01")
	if _, err := s.Approve(ctx, actor(1), received.ID); err != nil {
		t.Fatal("warehouse filter approval setup failed:", err)
	}
	dispatched, err := s.Dispatch(ctx, actor(3), received.ID)
	if err != nil {
		t.Fatal("warehouse filter dispatch setup failed:", err)
	}
	if _, err := s.Receive(ctx, actor(1), received.ID, receiptInput(dispatched)); err != nil {
		t.Fatal("warehouse filter receipt setup failed:", err)
	}
	direct := request(1, 2, transfers.DirectShipment, "wa1-filter-direct-12-----01")
	// Each request is its own transaction and carries its own creation instant, so the list is the
	// reverse of the creation order and the state filter is a narrowing of that same list.
	for _, tc := range []struct {
		name  string
		query transfers.WarehouseQuery
		want  []int64
	}{
		{"no_filter", transfers.WarehouseQuery{},
			[]int64{direct.ID, received.ID, inTransit.ID, cancelled23.ID, rejected13.ID,
				approved32.ID, pending32.ID, pending23.ID, pending13.ID, pending12.ID}},
		{"status_all", transfers.WarehouseQuery{Status: "all"},
			[]int64{direct.ID, received.ID, inTransit.ID, cancelled23.ID, rejected13.ID,
				approved32.ID, pending32.ID, pending23.ID, pending13.ID, pending12.ID}},
		{"status_pending", transfers.WarehouseQuery{Status: "pending"},
			[]int64{pending32.ID, pending23.ID, pending13.ID, pending12.ID}},
		{"status_approved", transfers.WarehouseQuery{Status: "approved"},
			[]int64{direct.ID, approved32.ID}},
		{"status_rejected", transfers.WarehouseQuery{Status: "rejected"}, []int64{rejected13.ID}},
		{"status_cancelled", transfers.WarehouseQuery{Status: "cancelled"}, []int64{cancelled23.ID}},
		{"status_in_transit", transfers.WarehouseQuery{Status: "in_transit"}, []int64{inTransit.ID}},
		{"status_received", transfers.WarehouseQuery{Status: "received"}, []int64{received.ID}},
		{"origin_warehouse", transfers.WarehouseQuery{Origin: 1},
			[]int64{direct.ID, inTransit.ID, rejected13.ID, pending13.ID, pending12.ID}},
		{"origin_branch_b", transfers.WarehouseQuery{Origin: 3},
			[]int64{received.ID, approved32.ID, pending32.ID}},
		{"destination_warehouse", transfers.WarehouseQuery{Destination: 1}, []int64{received.ID}},
		{"destination_branch_b", transfers.WarehouseQuery{Destination: 3},
			[]int64{cancelled23.ID, rejected13.ID, pending23.ID, pending13.ID}},
		{"origin_branch_a_destination_branch_b",
			transfers.WarehouseQuery{Origin: 2, Destination: 3}, []int64{cancelled23.ID, pending23.ID}},
		{"status_and_destination", transfers.WarehouseQuery{Status: "pending", Destination: 2},
			[]int64{pending32.ID, pending12.ID}},
		{"status_and_origin_destination",
			transfers.WarehouseQuery{Status: "approved", Origin: 3, Destination: 2},
			[]int64{approved32.ID}},
		{"unknown_branch_is_empty", transfers.WarehouseQuery{Origin: 4}, []int64{}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			page, err := s.WarehouseList(ctx, tc.query)
			if err != nil {
				t.Fatal("filtered warehouse list failed:", err)
			}
			warehouseAssert(t, page, int64(len(tc.want)), tc.want...)
		})
	}
	// An unstated state and the explicit "all" are the same read of the same universe, never two
	// different answers of one filter.
	all, err := s.WarehouseList(ctx, transfers.WarehouseQuery{Status: "all", PageSize: 50})
	if err != nil {
		t.Fatal("warehouse list of every state failed:", err)
	}
	unstated, err := s.WarehouseList(ctx, transfers.WarehouseQuery{PageSize: 50})
	if err != nil || !reflect.DeepEqual(all.Records, unstated.Records) {
		t.Fatal("the explicit all state and the unstated one disagree")
	}
}

// TestWA1WarehouseListCreationRange is S7 and the range of S6: the window filters the creation
// instant, both typed days are whole Bolivia days and both are inclusive, an open end stays open,
// and the dispatch instant is published but never filtered.
func TestWA1WarehouseListCreationRange(t *testing.T) {
	ctx, p, s := fixture(t)
	item := transfers.Line{VariantID: 1, Quantity: 1}
	instant := func(text string) *time.Time {
		t.Helper()
		moment, err := time.Parse(time.RFC3339, text)
		if err != nil {
			t.Fatal("warehouse range fixture instant is not RFC3339")
		}
		return &moment
	}
	// The instants are the boundary of the Bolivia calendar, not of UTC: 04:00Z is 00:00 in
	// Bolivia, and 02:00Z of the 2nd is 22:00 of the 1st there.
	before := warehouseSeedCommit(t, ctx, p, instant("2026-12-01T03:59:59Z"), 1, 2, item)
	first := warehouseSeedCommit(t, ctx, p, instant("2026-12-01T04:00:00Z"), 1, 2, item)
	lastOfSixth := warehouseSeedCommit(t, ctx, p, instant("2026-12-07T03:59:59Z"), 1, 2, item)
	firstOfSeventh := warehouseSeedCommit(t, ctx, p, instant("2026-12-07T04:00:00Z"), 1, 2, item)
	lastOfSeventh := warehouseSeedCommit(t, ctx, p, instant("2026-12-08T03:59:59Z"), 1, 2, item)
	utcMismatch := warehouseSeedCommit(t, ctx, p, instant("2026-12-02T02:00:00Z"), 1, 2, item)
	secondDay := warehouseSeedCommit(t, ctx, p, instant("2026-12-02T15:00:00Z"), 1, 2, item)
	// The one dispatched transfer of the fixture is created on the 1st of November -- outside every
	// December window -- and dispatched today, which is exactly the pair S7 separates.
	dispatchable := input()
	dispatchable.RetryKey = "wa1-range-dispatch-key-0001"
	dispatchedToday := create(t, ctx, s, 2, dispatchable).Request
	// One SQL statement backdates the header and nothing else -- an UPDATE of a transfer is refused
	// by its own guards, so this fixture disables them for the length of that single statement and
	// leaves every other rule exactly as it was.
	a01Exec(t, ctx, p, fmt.Sprintf(`DO $$
 BEGIN
  ALTER TABLE transfer_requests DISABLE TRIGGER USER;
  UPDATE transfer_requests SET created_at='%s' WHERE id=%d;
  ALTER TABLE transfer_requests ENABLE TRIGGER USER;
 END $$`, instant("2026-11-01T15:00:00Z").UTC().Format("2006-01-02 15:04:05.999999-07:00"),
		dispatchedToday.ID))
	if _, err := s.Approve(ctx, actor(1), dispatchedToday.ID); err != nil {
		t.Fatal("warehouse range approval setup failed:", err)
	}
	dispatched, err := s.Dispatch(ctx, actor(1), dispatchedToday.ID)
	if err != nil {
		t.Fatal("warehouse range dispatch setup failed:", err)
	}
	if dispatched.DispatchedAt == nil {
		t.Fatal("warehouse range dispatch setup published no instant")
	}
	decemberFirst := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	decemberSixth := time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC)
	wholeFrom, wholeUntil := boliviaWindow(decemberFirst, decemberSixth)
	singleFrom, singleUntil := boliviaWindow(decemberFirst, decemberFirst)
	seventhFrom, _ := boliviaWindow(decemberSixth.AddDate(0, 0, 1), decemberSixth)
	_, firstUntil := boliviaWindow(decemberFirst, decemberFirst)
	for _, tc := range []struct {
		name        string
		from, until *time.Time
		want        []int64
	}{
		{"whole_days_both_ends", &wholeFrom, &wholeUntil,
			[]int64{lastOfSixth, secondDay, utcMismatch, first}},
		{"single_day", &singleFrom, &singleUntil, []int64{utcMismatch, first}},
		{"open_from", &seventhFrom, nil, []int64{lastOfSeventh, firstOfSeventh}},
		{"open_until", nil, &firstUntil,
			[]int64{utcMismatch, first, before, dispatchedToday.ID}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			page, err := s.WarehouseList(ctx, transfers.WarehouseQuery{
				CreatedFrom: tc.from, CreatedUntil: tc.until})
			if err != nil {
				t.Fatal("windowed warehouse list failed:", err)
			}
			warehouseAssert(t, page, int64(len(tc.want)), tc.want...)
		})
	}
	// S7: the dispatch instant is a column and never a filter. The one created on the 1st of
	// November and dispatched now is outside a December window; the one created on the 2nd and
	// never dispatched is inside it, and still states that it has no dispatch.
	page, err := s.WarehouseList(ctx, transfers.WarehouseQuery{CreatedFrom: &wholeFrom, CreatedUntil: &wholeUntil})
	if err != nil {
		t.Fatal("windowed warehouse list failed:", err)
	}
	warehouseAssert(t, page, 4, lastOfSixth, secondDay, utcMismatch, first)
	for _, row := range page.Records {
		switch row.ID {
		case dispatchedToday.ID:
			t.Fatal("the window filtered the dispatch instant instead of the creation instant")
		case secondDay:
			if row.DispatchedAt != nil || row.Status != "pending" {
				t.Fatal("a never-dispatched transfer published a dispatch instant")
			}
		}
	}
	if page.Records[1].ID != secondDay || page.Records[1].DispatchedAt != nil {
		t.Fatal("the creation-order row of the window is not the expected one")
	}
}

// TestWA1WarehouseListPaging is S8: newest first by creation with the id descending as tie-break,
// paged with the page and page size the existing list already caps, and a total that counts the
// whole filtered set rather than the page.
func TestWA1WarehouseListPaging(t *testing.T) {
	ctx, p, s := fixture(t)
	item := transfers.Line{VariantID: 1, Quantity: 1}
	pin := func(day int) *time.Time {
		moment := time.Date(2026, 1, day, 12, 0, 0, 0, warehouseBolivia)
		return &moment
	}
	// The creation instant orders the list and never the id alone: the middle id carries the newest
	// creation and the newest id the second one.
	second := warehouseSeedCommit(t, ctx, p, pin(2), 1, 2, item)
	third := warehouseSeedCommit(t, ctx, p, pin(3), 1, 2, item)
	first := warehouseSeedCommit(t, ctx, p, pin(1), 1, 2, item)
	// Fifty requests written by one transaction share one creation instant, so their order is the
	// id tie-break alone.
	tx, err := p.Begin(ctx)
	if err != nil {
		t.Fatal("warehouse paging begin failed")
	}
	defer tx.Rollback(ctx)
	same := make([]int64, 50)
	for i := range same {
		same[i] = warehouseSeed(t, ctx, tx, nil, 1, 2, item)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal("warehouse paging commit failed")
	}
	newest := make([]int64, 0, 50)
	for i := len(same) - 1; i >= 0; i-- {
		newest = append(newest, same[i])
	}
	want := append(append([]int64{}, newest...), third, second, first)
	for _, tc := range []struct {
		name        string
		query       transfers.WarehouseQuery
		first, last int
		page        int64
		size        int
	}{
		{"defaults", transfers.WarehouseQuery{}, 0, 25, 1, 25},
		{"size10_first", transfers.WarehouseQuery{PageSize: 10}, 0, 10, 1, 10},
		{"size10_second", transfers.WarehouseQuery{Page: 2, PageSize: 10}, 10, 20, 2, 10},
		{"size25_second", transfers.WarehouseQuery{Page: 2, PageSize: 25}, 25, 50, 2, 25},
		{"size25_third", transfers.WarehouseQuery{Page: 3, PageSize: 25}, 50, 53, 3, 25},
		{"size50_first", transfers.WarehouseQuery{PageSize: 50}, 0, 50, 1, 50},
		{"size50_last", transfers.WarehouseQuery{Page: 2, PageSize: 50}, 50, 53, 2, 50},
		{"empty_far_page", transfers.WarehouseQuery{Page: 1_000_000, PageSize: 50}, 53, 53, 1_000_000, 50},
	} {
		t.Run(tc.name, func(t *testing.T) {
			page, err := s.WarehouseList(ctx, tc.query)
			if err != nil {
				t.Fatal("paged warehouse list failed:", err)
			}
			if page.Total != 53 || page.Page != tc.page || page.PageSize != tc.size ||
				page.Records == nil || !reflect.DeepEqual(warehouseIDs(page), want[tc.first:tc.last]) {
				t.Fatalf("paged warehouse list = total %d page %d/%d %v, want total 53 page %d/%d %v",
					page.Total, page.Page, page.PageSize, warehouseIDs(page), tc.page, tc.size,
					want[tc.first:tc.last])
			}
		})
	}
}

// TestWA1WarehouseListLineTotals is the S4 aggregate: the line count and the units are the
// document's own, read in the same statement instead of a lookup per row, and a document with no
// line at all states zero instead of disappearing from the list.
func TestWA1WarehouseListLineTotals(t *testing.T) {
	ctx, p, s := fixture(t)
	severalInput := input()
	severalInput.RetryKey = "wa1-line-totals-several-001"
	severalInput.Items = []transfers.Line{
		{VariantID: 1, Quantity: 3}, {VariantID: 2, Quantity: 5}, {VariantID: 3, Quantity: 1}}
	several := create(t, ctx, s, 2, severalInput).Request
	singleInput := input()
	singleInput.RetryKey = "wa1-line-totals-single--001"
	singleInput.Items = []transfers.Line{{VariantID: 1, Quantity: 1}}
	single := create(t, ctx, s, 2, singleInput).Request
	// A header with no line at all is not a document this API writes, and it is not a row the read
	// may drop either: the aggregate join is a LEFT join, so such a header states zero of both
	// instead of vanishing from the list. The completeness trigger is relaxed for this fixture only.
	a01Exec(t, ctx, p, "ALTER TABLE transfer_requests DISABLE TRIGGER check_transfer_request_complete")
	empty := warehouseSeedCommit(t, ctx, p, nil, 1, 2)
	page, err := s.WarehouseList(ctx, transfers.WarehouseQuery{})
	if err != nil {
		t.Fatal("warehouse list of line totals failed:", err)
	}
	warehouseAssert(t, page, 3, empty, single.ID, several.ID)
	for _, row := range page.Records {
		switch row.ID {
		case several.ID:
			if row.LineCount != 3 || row.Units != 9 {
				t.Fatalf("several-line aggregate = %d lines %d units, want 3 and 9",
					row.LineCount, row.Units)
			}
		case single.ID:
			if row.LineCount != 1 || row.Units != 1 {
				t.Fatalf("single-line aggregate = %d lines %d units, want 1 and 1",
					row.LineCount, row.Units)
			}
		case empty:
			if row.LineCount != 0 || row.Units != 0 {
				t.Fatalf("empty document aggregate = %d lines %d units, want 0 and 0",
					row.LineCount, row.Units)
			}
		}
	}
}

// TestWA1WarehouseListDispatchRange is S12: the second, independent window filters the transfer's
// dispatch instant, composed exactly like the creation window and never in its place. A transfer that
// was never dispatched has no instant at all, so it is outside every dispatch window and appears only
// when no dispatch bound is stated -- not by an extra rule, but because `dispatched_at IS NULL` is
// outside a half-open window.
func TestWA1WarehouseListDispatchRange(t *testing.T) {
	ctx, p, s := fixture(t)
	// Every row is written by the store's own flows and then pinned in time, so the two axes of this
	// read are the calendar and never the wall clock.
	dispatch := func(key string, counterparty int) transfers.Request {
		t.Helper()
		in := input()
		in.CounterpartyID, in.RetryKey = counterparty, key
		r := create(t, ctx, s, 2, in).Request
		if _, err := s.Approve(ctx, actor(r.Approver.ID), r.ID); err != nil {
			t.Fatal("warehouse dispatch-range approval failed:", err)
		}
		got, err := s.Dispatch(ctx, actor(r.Origin.ID), r.ID)
		if err != nil {
			t.Fatal("warehouse dispatch-range dispatch failed:", err)
		}
		return got
	}
	at := func(month time.Month, day, hour, minute, second int) time.Time {
		return time.Date(2026, month, day, hour, minute, second, 0, warehouseBolivia)
	}
	// startOfWindow is dispatched at midnight of the first typed day and lastMinute in the final second
	// of the last one: both ends of the window are inclusive. nextMidnight is dispatches where the day
	// after the window starts, and beforeWindow one second before it does: the window is half-open.
	startOfWindow := dispatch("wa1-dispatch-start-000001", 1)
	lastMinute := dispatch("wa1-dispatch-last-0000001", 1)
	nextMidnight := dispatch("wa1-dispatch-next-0000001", 1)
	beforeWindow := dispatch("wa1-dispatch-before-00001", 3)
	receivedInside := dispatch("wa1-dispatch-received-001", 1)
	if _, err := s.Receive(ctx, actor(receivedInside.Destination.ID), receivedInside.ID,
		receiptInput(receivedInside)); err != nil {
		t.Fatal("warehouse dispatch-range receipt failed:", err)
	}
	// createdInDispatchedOut shares the creation window with beforeWindow and is dispatched long after
	// every dispatch window below, so the two axes can never be confused for one another.
	createdInDispatchedOut := dispatch("wa1-dispatch-created-in-01", 3)
	neverDispatchedInput := input()
	neverDispatchedInput.RetryKey = "wa1-dispatch-never-000001"
	neverDispatched := create(t, ctx, s, 2, neverDispatchedInput).Request
	for _, pin := range []struct {
		id                  int64
		created, dispatched time.Time
	}{
		{startOfWindow.ID, at(time.November, 1, 12, 0, 0), at(time.December, 1, 0, 0, 0)},
		{lastMinute.ID, at(time.November, 2, 12, 0, 0), at(time.December, 7, 23, 59, 59)},
		{nextMidnight.ID, at(time.November, 3, 12, 0, 0), at(time.December, 8, 0, 0, 0)},
		{beforeWindow.ID, at(time.November, 4, 12, 0, 0), at(time.November, 30, 23, 59, 59)},
		{receivedInside.ID, at(time.November, 5, 12, 0, 0), at(time.December, 3, 12, 0, 0)},
		{createdInDispatchedOut.ID, at(time.November, 4, 18, 0, 0), at(time.December, 20, 12, 0, 0)},
	} {
		warehouseDispatchedAt(t, ctx, p, pin.id, pin.created, pin.dispatched)
	}
	warehouseCreatedAt(t, ctx, p, neverDispatched.ID, at(time.December, 3, 12, 0, 0))
	// The two typed windows of the table below, as the handler would compose them: whole Bolivia days,
	// inclusive on both ends.
	dispatchFrom, dispatchUntil := boliviaWindow(at(time.December, 1, 0, 0, 0), at(time.December, 7, 0, 0, 0))
	createdFrom, createdUntil := boliviaWindow(at(time.November, 4, 0, 0, 0), at(time.November, 5, 0, 0, 0))
	_, openUntil := boliviaWindow(at(time.November, 30, 0, 0, 0), at(time.November, 30, 0, 0, 0))
	openFrom, _ := boliviaWindow(at(time.December, 7, 0, 0, 0), at(time.December, 7, 0, 0, 0))
	singleFrom, singleUntil := boliviaWindow(at(time.December, 7, 0, 0, 0), at(time.December, 7, 0, 0, 0))
	for _, tc := range []struct {
		name  string
		query transfers.WarehouseQuery
		want  []int64
	}{
		// No dispatch bound is stated, so the never-dispatched transfer is one of the rows.
		{"no_dispatch_window", transfers.WarehouseQuery{PageSize: 50},
			[]int64{neverDispatched.ID, receivedInside.ID, createdInDispatchedOut.ID, beforeWindow.ID,
				nextMidnight.ID, lastMinute.ID, startOfWindow.ID}},
		// This is the S12 window: only the transfers dispatched inside it, never the ones dispatched
		// outside, and never the one that was never dispatched.
		{"whole_days_both_ends", transfers.WarehouseQuery{PageSize: 50,
			DispatchedFrom: &dispatchFrom, DispatchedUntil: &dispatchUntil},
			[]int64{receivedInside.ID, lastMinute.ID, startOfWindow.ID}},
		{"single_day", transfers.WarehouseQuery{PageSize: 50,
			DispatchedFrom: &singleFrom, DispatchedUntil: &singleUntil}, []int64{lastMinute.ID}},
		// An open end stays open, and neither open end reads the absent instant as a match: the open
		// start stops where the day after 2026-12-07 starts, and the open end stops at midnight of
		// 2026-12-01, which is exactly where startOfWindow was dispatched and is therefore excluded.
		{"open_from", transfers.WarehouseQuery{PageSize: 50, DispatchedFrom: &openFrom},
			[]int64{createdInDispatchedOut.ID, nextMidnight.ID, lastMinute.ID}},
		{"open_until", transfers.WarehouseQuery{PageSize: 50, DispatchedUntil: &openUntil},
			[]int64{beforeWindow.ID}},
		// The dispatch window intersects with the state filter instead of replacing it.
		{"dispatch_and_state_received", transfers.WarehouseQuery{PageSize: 50, Status: "received",
			DispatchedFrom: &dispatchFrom, DispatchedUntil: &dispatchUntil}, []int64{receivedInside.ID}},
		{"dispatch_and_state_in_transit", transfers.WarehouseQuery{PageSize: 50, Status: "in_transit",
			DispatchedFrom: &dispatchFrom, DispatchedUntil: &dispatchUntil},
			[]int64{lastMinute.ID, startOfWindow.ID}},
		{"dispatch_and_state_pending_is_empty", transfers.WarehouseQuery{PageSize: 50, Status: "pending",
			DispatchedFrom: &dispatchFrom, DispatchedUntil: &dispatchUntil}, []int64{}},
		// The creation window alone, on the same fixture, keeps working exactly as it did: it reads the
		// creation instant, holds the never-dispatched transfer, and says nothing about dispatch.
		{"creation_window_alone", transfers.WarehouseQuery{PageSize: 50,
			CreatedFrom: &createdFrom, CreatedUntil: &createdUntil},
			[]int64{receivedInside.ID, createdInDispatchedOut.ID, beforeWindow.ID}},
		// The two windows intersect rather than replace one another: only the transfer created inside
		// the creation window AND dispatched inside the dispatch window survives both.
		{"both_windows", transfers.WarehouseQuery{PageSize: 50,
			CreatedFrom: &createdFrom, CreatedUntil: &createdUntil,
			DispatchedFrom: &dispatchFrom, DispatchedUntil: &dispatchUntil},
			[]int64{receivedInside.ID}},
		{"both_windows_and_state", transfers.WarehouseQuery{PageSize: 50, Status: "received",
			CreatedFrom: &createdFrom, CreatedUntil: &createdUntil,
			DispatchedFrom: &dispatchFrom, DispatchedUntil: &dispatchUntil},
			[]int64{receivedInside.ID}},
		{"both_windows_and_state_conflict", transfers.WarehouseQuery{PageSize: 50, Status: "pending",
			CreatedFrom: &createdFrom, CreatedUntil: &createdUntil,
			DispatchedFrom: &dispatchFrom, DispatchedUntil: &dispatchUntil}, []int64{}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			page, err := s.WarehouseList(ctx, tc.query)
			if err != nil {
				t.Fatal("dispatch-windowed warehouse list failed:", err)
			}
			// warehouseAssert pins the total of the filtered set against the page of the same read, so
			// every row below is also the proof that `total_count` shares the dispatch terms.
			warehouseAssert(t, page, int64(len(tc.want)), tc.want...)
		})
	}
	// A page smaller than the filtered set keeps the whole count: the dispatch terms belong to the
	// filter the count describes, never to the page alone.
	paged, err := s.WarehouseList(ctx, transfers.WarehouseQuery{Page: 2, PageSize: 10,
		DispatchedFrom: &dispatchFrom, DispatchedUntil: &dispatchUntil})
	if err != nil {
		t.Fatal("paged dispatch-windowed warehouse list failed:", err)
	}
	warehouseAssert(t, paged, 3, []int64{}...)
	// The rows the window publishes state their own instant, so a screen reads the fact the filter
	// applied instead of inferring it.
	inside, err := s.WarehouseList(ctx, transfers.WarehouseQuery{PageSize: 50,
		DispatchedFrom: &dispatchFrom, DispatchedUntil: &dispatchUntil})
	if err != nil {
		t.Fatal("dispatch-windowed warehouse list failed:", err)
	}
	for _, row := range inside.Records {
		if row.DispatchedAt == nil {
			t.Fatalf("a row of the dispatch window states no dispatch instant: %+v", row)
		}
		if row.DispatchedAt.Before(dispatchFrom) || !row.DispatchedAt.Before(dispatchUntil) {
			t.Fatalf("a row of the dispatch window falls outside it: %v not in [%v, %v)",
				row.DispatchedAt, dispatchFrom, dispatchUntil)
		}
	}
}
