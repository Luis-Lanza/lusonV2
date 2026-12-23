package transfers_test

import (
	"context"
	"errors"
	"reflect"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/transfers"
)

func holdStock(before []stockRow, origin int, items []transfers.Line, reserve bool) []stockRow {
	want := append([]stockRow(nil), before...)
	for i := range want {
		for _, item := range items {
			if want[i].Location != origin || int64(want[i].Variant) != item.VariantID {
				continue
			}
			if reserve {
				want[i].Reserved += item.Quantity
				want[i].Available -= item.Quantity
			} else {
				want[i].Reserved -= item.Quantity
				want[i].Available += item.Quantity
			}
		}
	}
	return want
}

func holdLines(items []transfers.Item) []transfers.Line {
	lines := make([]transfers.Line, 0, len(items))
	for _, item := range items {
		lines = append(lines, transfers.Line{VariantID: int64(item.VariantID), Quantity: item.Quantity})
	}
	return lines
}

func holdScalar(t *testing.T, ctx context.Context, p *pgxpool.Pool, query string, args ...any) int64 {
	t.Helper()
	var n int64
	if p.QueryRow(ctx, query, args...).Scan(&n) != nil {
		t.Fatal("test scalar query failed")
	}
	return n
}

func activeAllocationEvidence(t *testing.T, ctx context.Context, p *pgxpool.Pool, id int64) string {
	t.Helper()
	var value string
	if p.QueryRow(ctx, `SELECT coalesce(jsonb_agg(jsonb_build_object(
 'variant',variant_id,'quantity',quantity,'origin',origin_location_id,
 'active',consumed_at IS NULL AND released_at IS NULL,
 'consumed',consumed_at IS NOT NULL,'released',released_at IS NOT NULL) ORDER BY variant_id),'[]')::text
 FROM transfer_request_allocations WHERE request_id=$1`, id).Scan(&value) != nil {
		t.Fatal("allocation evidence query failed")
	}
	return value
}

func rawPendingWarehouse(t *testing.T, ctx context.Context, p *pgxpool.Pool, key string, lines []transfers.Line) int64 {
	t.Helper()
	intent, err := transfers.Validate(actor(2), transfers.CreateInput{
		Kind: transfers.RequestStock, CounterpartyID: 1, RetryKey: key, Items: lines,
	})
	if err != nil {
		t.Fatal("raw pending intent setup failed")
	}
	tx, err := p.Begin(ctx)
	if err != nil {
		t.Fatal("raw pending transaction failed")
	}
	defer tx.Rollback(ctx)
	var id int64
	if tx.QueryRow(ctx, `INSERT INTO transfer_requests
 (creator_location_id,kind,origin_location_id,destination_location_id,approver_location_id,retry_key,payload_sha256)
 VALUES(2,'request_stock',1,2,1,$1,$2) RETURNING id`, key, intent.Fingerprint[:]).Scan(&id) != nil {
		t.Fatal("raw pending header failed")
	}
	for _, line := range lines {
		if _, err := tx.Exec(ctx, "INSERT INTO transfer_request_items(request_id,variant_id,quantity) VALUES($1,$2,$3)",
			id, int32(line.VariantID), line.Quantity); err != nil {
			t.Fatal("raw pending item failed")
		}
	}
	if tx.Commit(ctx) != nil {
		t.Fatal("raw pending commit failed")
	}
	return id
}

func TestWarehouseHoldCreation(t *testing.T) {
	t.Run("reserves_pending_request_with_exact_active_allocations", func(t *testing.T) {
		ctx, p, s := fixture(t)
		before := stocks(t, ctx, p)
		in := input()
		created, err := s.Create(ctx, actor(2), in)
		if err != nil || created.Replayed || created.Request.Status != "pending" ||
			created.Request.Origin.ID != 1 || created.Request.Destination.ID != 2 || created.Request.Approver.ID != 1 {
			t.Fatal("warehouse request creation did not persist pending direction", err)
		}
		id := created.Request.ID
		want := holdStock(before, 1, holdLines(created.Request.Items), true)
		if !reflect.DeepEqual(stocks(t, ctx, p), want) {
			t.Fatal("warehouse creation did not reserve exactly its origin quantities")
		}
		var exact bool
		if p.QueryRow(ctx, `SELECT count(*)=2 AND bool_and(
 origin_location_id=1 AND consumed_at IS NULL AND released_at IS NULL)
 FROM transfer_request_allocations WHERE request_id=$1`, id).Scan(&exact) != nil || !exact ||
			scalar(t, ctx, p, "SELECT count(*) FROM transfer_request_allocations") != 2 ||
			holdScalar(t, ctx, p, "SELECT count(*) FROM transfer_request_allocations a JOIN transfer_request_items i USING(request_id,variant_id) WHERE a.request_id=$1 AND a.quantity=i.quantity", id) != 2 {
			t.Fatal("warehouse creation did not insert one exact active allocation per item")
		}
		// Replay keeps idempotency and never reserves a second time.
		settled := outcomeSnapshot(t, ctx, p)
		replay, err := s.Create(ctx, actor(2), in)
		if err != nil || !replay.Replayed || !reflect.DeepEqual(replay.Request, created.Request) {
			t.Fatal("warehouse creation replay changed the record", err)
		}
		if outcomeSnapshot(t, ctx, p) != settled {
			t.Fatal("warehouse creation replay reserved or allocated a second time")
		}
		changed := in
		changed.Items = append([]transfers.Line(nil), in.Items...)
		changed.Items[0].Quantity++
		if _, err := s.Create(ctx, actor(2), changed); !errors.Is(err, transfers.ErrRetryConflict) {
			t.Fatal("changed warehouse creation payload did not conflict")
		}
		if outcomeSnapshot(t, ctx, p) != settled {
			t.Fatal("conflicting replay changed warehouse hold state")
		}
	})
	t.Run("shortage_refuses_whole_without_partial_state", func(t *testing.T) {
		for _, tc := range []struct {
			name, setup string
			want        error
		}{
			{"first_item_shortage", "UPDATE inventory_balances SET existing=1,reserved=0 WHERE location_id=1 AND variant_id=1", transfers.ErrInsufficientStock},
			{"later_item_shortage", "UPDATE inventory_balances SET existing=0,reserved=0 WHERE location_id=1 AND variant_id=2", transfers.ErrInsufficientStock},
			{"missing_balance", "DELETE FROM inventory_balances WHERE location_id=1 AND variant_id=2", transfers.ErrInvalid},
		} {
			t.Run(tc.name, func(t *testing.T) {
				ctx, p, s := fixture(t)
				if _, err := p.Exec(ctx, tc.setup); err != nil {
					t.Fatal("warehouse shortage fixture setup failed")
				}
				before := outcomeSnapshot(t, ctx, p)
				got, err := s.Create(ctx, actor(2), input())
				if !errors.Is(err, tc.want) || !reflect.DeepEqual(got, transfers.CreateResult{}) {
					t.Fatal("warehouse shortage did not return the existing refusal", err)
				}
				if outcomeSnapshot(t, ctx, p) != before {
					t.Fatal("failed warehouse creation left headers, allocations or balances")
				}
			})
		}
	})
	t.Run("midwrite_failure_rolls_back_reservation_and_allocation", func(t *testing.T) {
		ctx, p, s := fixture(t)
		before := outcomeSnapshot(t, ctx, p)
		if _, err := p.Exec(ctx, `CREATE FUNCTION wh_fail_second() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN IF NEW.variant_id=2 THEN RAISE EXCEPTION 'injected warehouse hold failure'; END IF; RETURN NEW; END $$;
 CREATE TRIGGER wh_fail_second BEFORE INSERT ON transfer_request_allocations FOR EACH ROW EXECUTE FUNCTION wh_fail_second()`); err != nil {
			t.Fatal("warehouse hold failure trigger setup failed")
		}
		if _, err := s.Create(ctx, actor(2), input()); !errors.Is(err, transfers.ErrUnavailable) {
			t.Fatal("injected warehouse hold failure did not sanitize as unavailable")
		}
		if outcomeSnapshot(t, ctx, p) != before {
			t.Fatal("injected warehouse hold failure did not roll back the whole transaction")
		}
	})
}

func TestWarehouseHoldApproval(t *testing.T) {
	t.Run("approve_confirms_existing_hold_without_second_reservation", func(t *testing.T) {
		ctx, p, s := fixture(t)
		before := stocks(t, ctx, p)
		created, err := s.Create(ctx, actor(2), input())
		if err != nil {
			t.Fatal("warehouse hold setup failed", err)
		}
		allocations := activeAllocationEvidence(t, ctx, p, created.Request.ID)
		held := holdStock(before, 1, holdLines(created.Request.Items), true)
		approved, err := s.Approve(ctx, actor(1), created.Request.ID)
		if err != nil || approved.Status != "approved" || approved.DecisionLocationID == nil || *approved.DecisionLocationID != 1 || approved.DecidedAt == nil {
			t.Fatal("warehouse hold approval failed", err)
		}
		if !reflect.DeepEqual(stocks(t, ctx, p), held) {
			t.Fatal("warehouse hold approval changed balances or reserved stock twice")
		}
		if activeAllocationEvidence(t, ctx, p, created.Request.ID) != allocations ||
			scalar(t, ctx, p, "SELECT count(*) FROM transfer_request_allocations") != 2 {
			t.Fatal("warehouse hold approval inserted, released or altered allocations")
		}
		// Same-status approve replay is a no-op even after availability vanishes.
		if _, err := p.Exec(ctx, "UPDATE inventory_balances SET reserved=existing WHERE location_id=1"); err != nil {
			t.Fatal("approval replay availability setup failed")
		}
		settled := outcomeSnapshot(t, ctx, p)
		retry, err := s.Approve(ctx, actor(1), created.Request.ID)
		if err != nil || !reflect.DeepEqual(retry, approved) {
			t.Fatal("warehouse approval replay changed outcome", err)
		}
		if outcomeSnapshot(t, ctx, p) != settled {
			t.Fatal("warehouse approval replay changed balances or allocations")
		}
	})
	t.Run("exhausted_remaining_availability_does_not_refuse_existing_hold", func(t *testing.T) {
		ctx, p, s := fixture(t)
		created, err := s.Create(ctx, actor(2), input())
		if err != nil {
			t.Fatal("exhausted hold setup failed", err)
		}
		if _, err := p.Exec(ctx, "UPDATE inventory_balances SET reserved=existing WHERE location_id=1"); err != nil {
			t.Fatal("exhausted availability setup failed")
		}
		exhausted := stocks(t, ctx, p)
		allocations := activeAllocationEvidence(t, ctx, p, created.Request.ID)
		approved, err := s.Approve(ctx, actor(1), created.Request.ID)
		if err != nil || approved.Status != "approved" {
			t.Fatal("approval of an existing hold rechecked stock as new demand", err)
		}
		if !reflect.DeepEqual(stocks(t, ctx, p), exhausted) ||
			activeAllocationEvidence(t, ctx, p, created.Request.ID) != allocations {
			t.Fatal("exhausted hold approval changed stock or inserted another allocation")
		}
	})
	t.Run("missing_allocation_fails_closed", func(t *testing.T) {
		ctx, p, _ := fixture(t)
		lines := []transfers.Line{{VariantID: 2, Quantity: 1}, {VariantID: 1, Quantity: 2}}
		id := rawPendingWarehouse(t, ctx, p, "warehouse-hold-missing-alloc-0001", lines)
		before := outcomeSnapshot(t, ctx, p)
		traced, probe, _ := a02Gated(t, ctx, p, "inventory_balances", false)
		got, err := traced.Approve(ctx, actor(1), id)
		a02Error(t, got, err, transfers.ErrUnavailable)
		if len(probe.arrived) != 0 {
			t.Fatal("hold approval with missing allocations queried stock as new demand")
		}
		if outcomeSnapshot(t, ctx, p) != before {
			t.Fatal("failed-closed hold approval changed state")
		}
	})
	t.Run("broken_allocation_fails_closed_without_stock_query", func(t *testing.T) {
		ctx, p, s := fixture(t)
		created, err := s.Create(ctx, actor(2), input())
		if err != nil {
			t.Fatal("broken allocation hold setup failed", err)
		}
		a01Exec(t, ctx, p, "ALTER TABLE transfer_request_allocations DISABLE TRIGGER USER")
		a01Exec(t, ctx, p, "UPDATE transfer_request_allocations SET quantity=quantity+1 WHERE request_id=$1 AND variant_id=1", created.Request.ID)
		a01Exec(t, ctx, p, "ALTER TABLE transfer_request_allocations ENABLE TRIGGER USER")
		before := outcomeSnapshot(t, ctx, p)
		traced, probe, _ := a02Gated(t, ctx, p, "inventory_balances", false)
		got, err := traced.Approve(ctx, actor(1), created.Request.ID)
		a02Error(t, got, err, transfers.ErrUnavailable)
		if len(probe.arrived) != 0 {
			t.Fatal("hold approval with broken allocations queried stock or reserved")
		}
		if outcomeSnapshot(t, ctx, p) != before {
			t.Fatal("broken hold allocation approval changed state")
		}
	})
}

func TestWarehouseHoldRejection(t *testing.T) {
	t.Run("reject_releases_hold_and_releases_allocations", func(t *testing.T) {
		ctx, p, s := fixture(t)
		before := stocks(t, ctx, p)
		created, err := s.Create(ctx, actor(2), input())
		if err != nil {
			t.Fatal("warehouse rejection hold setup failed", err)
		}
		rejected, err := s.Reject(ctx, actor(1), created.Request.ID)
		if err != nil || rejected.Status != "rejected" || rejected.DecisionLocationID == nil || *rejected.DecisionLocationID != 1 || rejected.DecidedAt == nil {
			t.Fatal("warehouse hold rejection failed", err)
		}
		if !reflect.DeepEqual(stocks(t, ctx, p), before) {
			t.Fatal("warehouse hold rejection did not return origin reserved and available exactly")
		}
		var exact bool
		if p.QueryRow(ctx, `SELECT count(*)=2 AND bool_and(a.released_at=r.decided_at AND a.consumed_at IS NULL)
 FROM transfer_request_allocations a JOIN transfer_requests r ON r.id=a.request_id WHERE r.id=$1`, created.Request.ID).Scan(&exact) != nil || !exact {
			t.Fatal("warehouse hold rejection did not mark its owned allocations released")
		}
		settled := outcomeSnapshot(t, ctx, p)
		retry, err := s.Reject(ctx, actor(1), created.Request.ID)
		if err != nil || !reflect.DeepEqual(retry, rejected) {
			t.Fatal("warehouse rejection retry changed outcome", err)
		}
		if outcomeSnapshot(t, ctx, p) != settled {
			t.Fatal("warehouse rejection retry released or changed stock twice")
		}
	})
	t.Run("legacy_pending_without_hold_releases_nothing", func(t *testing.T) {
		ctx, p, s := fixture(t)
		lines := []transfers.Line{{VariantID: 2, Quantity: 1}, {VariantID: 1, Quantity: 2}}
		id := rawPendingWarehouse(t, ctx, p, "warehouse-legacy-reject-000001", lines)
		before := stocks(t, ctx, p)
		rejected, err := s.Reject(ctx, actor(1), id)
		if err != nil || rejected.Status != "rejected" {
			t.Fatal("legacy pending rejection failed", err)
		}
		if !reflect.DeepEqual(stocks(t, ctx, p), before) ||
			holdScalar(t, ctx, p, "SELECT count(*) FROM transfer_request_allocations WHERE request_id=$1", id) != 0 {
			t.Fatal("legacy pending rejection touched stock or created allocations")
		}
	})
}

func TestWarehouseHoldCancellation(t *testing.T) {
	t.Run("pending_cancel_releases_hold", func(t *testing.T) {
		ctx, p, s := fixture(t)
		before := stocks(t, ctx, p)
		created, err := s.Create(ctx, actor(2), input())
		if err != nil {
			t.Fatal("pending cancel hold setup failed", err)
		}
		cancelled, err := s.Cancel(ctx, actor(2), created.Request.ID)
		if err != nil || cancelled.Status != "cancelled" || cancelled.CancellationLocationID == nil || *cancelled.CancellationLocationID != 2 || cancelled.CancelledAt == nil {
			t.Fatal("pending warehouse hold cancellation failed", err)
		}
		if cancelled.DecisionLocationID != nil || cancelled.DecidedAt != nil {
			t.Fatal("pending cancellation fabricated decision metadata")
		}
		if !reflect.DeepEqual(stocks(t, ctx, p), before) {
			t.Fatal("pending cancellation did not release the warehouse hold exactly")
		}
		var exact bool
		if p.QueryRow(ctx, `SELECT count(*)=2 AND bool_and(a.released_at=r.cancelled_at AND a.consumed_at IS NULL)
 FROM transfer_request_allocations a JOIN transfer_requests r ON r.id=a.request_id WHERE r.id=$1`, created.Request.ID).Scan(&exact) != nil || !exact {
			t.Fatal("pending cancellation did not mark owned allocations released")
		}
		settled := outcomeSnapshot(t, ctx, p)
		retry, err := s.Cancel(ctx, actor(2), created.Request.ID)
		if err != nil || !reflect.DeepEqual(retry, cancelled) {
			t.Fatal("pending cancellation retry changed outcome", err)
		}
		if outcomeSnapshot(t, ctx, p) != settled {
			t.Fatal("pending cancellation retry changed stock or allocations")
		}
	})
	t.Run("approved_cancel_keeps_today_release_path", func(t *testing.T) {
		ctx, p, s := fixture(t)
		before := stocks(t, ctx, p)
		created, err := s.Create(ctx, actor(2), input())
		if err != nil {
			t.Fatal("approved cancel hold setup failed", err)
		}
		approved, err := s.Approve(ctx, actor(1), created.Request.ID)
		if err != nil {
			t.Fatal("approved cancel approval setup failed", err)
		}
		if !reflect.DeepEqual(stocks(t, ctx, p), holdStock(before, 1, holdLines(created.Request.Items), true)) {
			t.Fatal("approval changed the creation hold before cancellation")
		}
		cancelled, err := s.Cancel(ctx, actor(2), created.Request.ID)
		if err != nil || cancelled.Status != "cancelled" || !reflect.DeepEqual(cancelled.DecisionLocationID, approved.DecisionLocationID) || !reflect.DeepEqual(cancelled.DecidedAt, approved.DecidedAt) {
			t.Fatal("approved warehouse cancellation lost approval history", err)
		}
		if !reflect.DeepEqual(stocks(t, ctx, p), before) {
			t.Fatal("approved warehouse cancellation released the wrong reservation")
		}
		var exact bool
		if p.QueryRow(ctx, `SELECT count(*)=2 AND bool_and(a.released_at=r.cancelled_at AND a.consumed_at IS NULL)
 FROM transfer_request_allocations a JOIN transfer_requests r ON r.id=a.request_id WHERE r.id=$1`, created.Request.ID).Scan(&exact) != nil || !exact {
			t.Fatal("approved cancellation did not retain released allocation history")
		}
	})
	t.Run("legacy_pending_without_hold_cancels_without_stock", func(t *testing.T) {
		ctx, p, s := fixture(t)
		lines := []transfers.Line{{VariantID: 2, Quantity: 1}, {VariantID: 1, Quantity: 2}}
		id := rawPendingWarehouse(t, ctx, p, "warehouse-legacy-cancel-000001", lines)
		before := stocks(t, ctx, p)
		cancelled, err := s.Cancel(ctx, actor(2), id)
		if err != nil || cancelled.Status != "cancelled" {
			t.Fatal("legacy pending cancellation failed", err)
		}
		if !reflect.DeepEqual(stocks(t, ctx, p), before) ||
			holdScalar(t, ctx, p, "SELECT count(*) FROM transfer_request_allocations WHERE request_id=$1", id) != 0 {
			t.Fatal("legacy pending cancellation touched stock or created allocations")
		}
	})
}

func TestWarehouseHoldOtherDirectionsUnchanged(t *testing.T) {
	t.Run("send_to_warehouse_still_reserves_at_approval", func(t *testing.T) {
		ctx, p, s := fixture(t)
		before := stocks(t, ctx, p)
		in := input()
		in.Kind, in.CounterpartyID = transfers.SendToWarehouse, 1
		created, err := s.Create(ctx, actor(2), in)
		if err != nil || created.Request.Status != "pending" || created.Request.Origin.ID != 2 {
			t.Fatal("send_to_warehouse pending creation changed", err)
		}
		if !reflect.DeepEqual(stocks(t, ctx, p), before) ||
			holdScalar(t, ctx, p, "SELECT count(*) FROM transfer_request_allocations WHERE request_id=$1", created.Request.ID) != 0 {
			t.Fatal("send_to_warehouse creation reserved stock before approval")
		}
		approved, err := s.Approve(ctx, actor(1), created.Request.ID)
		if err != nil || approved.Status != "approved" {
			t.Fatal("send_to_warehouse approval failed", err)
		}
		want := holdStock(before, 2, holdLines(created.Request.Items), true)
		if !reflect.DeepEqual(stocks(t, ctx, p), want) ||
			holdScalar(t, ctx, p, `SELECT count(*) FROM transfer_request_allocations
 WHERE request_id=$1 AND origin_location_id=2 AND consumed_at IS NULL AND released_at IS NULL`, created.Request.ID) != 2 {
			t.Fatal("send_to_warehouse approval did not reserve its branch origin")
		}
	})
	t.Run("branch_to_branch_request_stock_still_reserves_at_approval", func(t *testing.T) {
		ctx, p, s := fixture(t)
		before := stocks(t, ctx, p)
		in := input()
		in.CounterpartyID = 3
		created, err := s.Create(ctx, actor(2), in)
		if err != nil || created.Request.Status != "pending" || created.Request.Origin.ID != 3 {
			t.Fatal("branch request_stock pending creation changed", err)
		}
		if !reflect.DeepEqual(stocks(t, ctx, p), before) ||
			holdScalar(t, ctx, p, "SELECT count(*) FROM transfer_request_allocations WHERE request_id=$1", created.Request.ID) != 0 {
			t.Fatal("branch request_stock creation reserved stock before approval")
		}
		approved, err := s.Approve(ctx, actor(3), created.Request.ID)
		if err != nil || approved.Status != "approved" {
			t.Fatal("branch request_stock approval failed", err)
		}
		want := holdStock(before, 3, holdLines(created.Request.Items), true)
		if !reflect.DeepEqual(stocks(t, ctx, p), want) ||
			holdScalar(t, ctx, p, `SELECT count(*) FROM transfer_request_allocations
 WHERE request_id=$1 AND origin_location_id=3 AND consumed_at IS NULL AND released_at IS NULL`, created.Request.ID) != 2 {
			t.Fatal("branch request_stock approval did not reserve its branch origin")
		}
	})
	t.Run("direct_shipment_still_reserves_at_creation", func(t *testing.T) {
		ctx, p, s := fixture(t)
		before := stocks(t, ctx, p)
		in := input()
		in.Kind, in.CounterpartyID = transfers.DirectShipment, 2
		created, err := s.Create(ctx, actor(1), in)
		if err != nil || created.Request.Status != "approved" {
			t.Fatal("direct_shipment creation changed", err)
		}
		want := holdStock(before, 1, holdLines(created.Request.Items), true)
		if !reflect.DeepEqual(stocks(t, ctx, p), want) ||
			holdScalar(t, ctx, p, "SELECT count(*) FROM transfer_request_allocations WHERE request_id=$1 AND released_at IS NULL AND consumed_at IS NULL", created.Request.ID) != 2 {
			t.Fatal("direct_shipment creation no longer reserves at creation")
		}
	})
}
