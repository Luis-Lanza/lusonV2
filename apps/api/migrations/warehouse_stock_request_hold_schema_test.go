package migrations_test

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/testpg"
	"luson/api/migrations"
)

const migration099 = "099_warehouse_stock_request_hold.sql"

type holdLine struct {
	variant  int
	quantity int64
}

// holdFixture applies the embedded schema through 099 (which is the prefix alone when
// the migration is absent, so the behavioral tests fail on the missing rule before the
// migration is authored), seeds the three locations and stock at the warehouse and both
// branches, and configures the branch settings a settlement needs.
func holdFixture(t *testing.T) (context.Context, *pgxpool.Pool) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	t.Cleanup(cancel)
	p := testpg.Open(t)
	applyMigrationRange(t, ctx, p, 99)
	seedPrefixCatalog(t, ctx, p)
	if _, err := p.Exec(ctx, `INSERT INTO auth_accounts(location_id,username,password_hash)
 VALUES(1,'almacen','x'),(2,'sucursal_a','x'),(3,'sucursal_b','x')`); err != nil {
		t.Fatal("the accounts could not be provisioned")
	}
	if _, err := p.Exec(ctx, `INSERT INTO inventory_balances(location_id,variant_id,existing,reserved)
 VALUES(1,1,50,0),(1,2,50,0),(1,3,50,0),
       (2,1,10,0),(2,2,10,0),(3,1,10,0),(3,2,10,0)`); err != nil {
		t.Fatal("the balances could not be provisioned")
	}
	if _, err := p.Exec(ctx, `INSERT INTO branch_settings(branch_location_id,commission_rate_percent,updated_by_account_id)
 VALUES(2,12.50,1),(3,12.50,1)`); err != nil {
		t.Fatal("the branch settings could not be provisioned")
	}
	return ctx, p
}

// holdCreatePending creates a pending request of the branch-requests-warehouse direction
// together with its complete active allocation set and the warehouse reservation, in one
// transaction, exactly as T2 must create it.
func holdCreatePending(t *testing.T, ctx context.Context, p *pgxpool.Pool, creator int,
	key string, lines []holdLine) int64 {
	t.Helper()
	tx, err := p.Begin(ctx)
	if err != nil {
		t.Fatal("the pending hold transaction could not start")
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	var id int64
	if err := tx.QueryRow(ctx, `INSERT INTO transfer_requests(creator_location_id,kind,
 origin_location_id,destination_location_id,approver_location_id,retry_key,payload_sha256)
 VALUES($1,'request_stock',1,$1,1,$2,decode(repeat('00',32),'hex')) RETURNING id`,
		creator, key).Scan(&id); err != nil {
		t.Fatalf("the pending request could not be created: %v", err)
	}
	for _, line := range lines {
		if _, err := tx.Exec(ctx, `INSERT INTO transfer_request_items(request_id,variant_id,quantity)
 VALUES($1,$2,$3)`, id, line.variant, line.quantity); err != nil {
			t.Fatalf("the request item could not be created: %v", err)
		}
		if _, err := tx.Exec(ctx, `INSERT INTO transfer_request_allocations(request_id,variant_id,quantity)
 VALUES($1,$2,$3)`, id, line.variant, line.quantity); err != nil {
			t.Fatalf("the pending allocation could not be created: %v", err)
		}
		if tag, err := tx.Exec(ctx, `UPDATE inventory_balances SET reserved=reserved+$2
 WHERE location_id=1 AND variant_id=$1`, line.variant, line.quantity); err != nil || tag.RowsAffected() != 1 {
			t.Fatalf("the warehouse reservation could not be created: %v", err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatalf("the pending hold must be admitted: %v", err)
	}
	return id
}

// holdCreateNoHold creates one pending request with one item and no allocation, which is
// the shape every other direction keeps and the legacy shape of a request created before
// this migration.
func holdCreateNoHold(t *testing.T, ctx context.Context, p *pgxpool.Pool, creator int,
	kind string, origin, destination, approver int, key string, variant int, quantity int64) int64 {
	t.Helper()
	tx, err := p.Begin(ctx)
	if err != nil {
		t.Fatal("the pending request transaction could not start")
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	var id int64
	if err := tx.QueryRow(ctx, `INSERT INTO transfer_requests(creator_location_id,kind,
 origin_location_id,destination_location_id,approver_location_id,retry_key,payload_sha256)
 VALUES($1,$2,$3,$4,$5,$6,decode(repeat('00',32),'hex')) RETURNING id`,
		creator, kind, origin, destination, approver, key).Scan(&id); err != nil {
		t.Fatalf("the pending request could not be created: %v", err)
	}
	if _, err := tx.Exec(ctx, `INSERT INTO transfer_request_items(request_id,variant_id,quantity)
 VALUES($1,$2,$3)`, id, variant, quantity); err != nil {
		t.Fatalf("the request item could not be created: %v", err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatalf("the pending request must be admitted: %v", err)
	}
	return id
}

// holdSnapshot reads every balance and document counter a refused or released write
// could touch: a refused input leaves every stored value and counter unchanged.
func holdSnapshot(t *testing.T, ctx context.Context, p *pgxpool.Pool) string {
	t.Helper()
	var snapshot string
	if err := p.QueryRow(ctx, `SELECT (SELECT string_agg(location_id||':'||variant_id||':'
 ||existing||':'||reserved,',' ORDER BY location_id,variant_id) FROM inventory_balances)
 ||'|'||(SELECT count(*) FROM transfer_requests)
 ||':'||(SELECT count(*) FROM transfer_request_items)
 ||':'||(SELECT count(*) FROM transfer_request_allocations)`).Scan(&snapshot); err != nil {
		t.Fatal("the state snapshot could not be read")
	}
	return snapshot
}

func holdBalance(t *testing.T, ctx context.Context, p *pgxpool.Pool, location, variant int) (int64, int64) {
	t.Helper()
	var existing, reserved int64
	if err := p.QueryRow(ctx, `SELECT existing,reserved FROM inventory_balances
 WHERE location_id=$1 AND variant_id=$2`, location, variant).Scan(&existing, &reserved); err != nil {
		t.Fatalf("the balance %d/%d could not be read: %v", location, variant, err)
	}
	return existing, reserved
}

func holdRequireCode(t *testing.T, err error, code, messagePart string) {
	t.Helper()
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) || pgErr.Code != code {
		t.Fatalf("expected SQLSTATE %s, got %v", code, err)
	}
	if messagePart != "" && !strings.Contains(pgErr.Message, messagePart) {
		t.Fatalf("expected message containing %q, got %q", messagePart, pgErr.Message)
	}
}

// S1/S8: a pending request of the branch-requests-warehouse direction owns its complete
// active allocation set and its reservation while it is still pending, and the schema
// refuses incomplete coverage, wrong quantities and uncovered holds atomically.
func TestWarehouseStockRequestHoldPendingAdmission(t *testing.T) {
	ctx, p := holdFixture(t)

	id := holdCreatePending(t, ctx, p, 2, "hold-admit-accepted-01",
		[]holdLine{{1, 3}, {2, 2}})
	var status string
	var active int
	if err := p.QueryRow(ctx, `SELECT r.status,
 (SELECT count(*) FROM transfer_request_allocations a WHERE a.request_id=r.id
  AND a.consumed_at IS NULL AND a.released_at IS NULL)
 FROM transfer_requests r WHERE r.id=$1`, id).Scan(&status, &active); err != nil {
		t.Fatalf("the admitted pending hold could not be read: %v", err)
	}
	if status != "pending" || active != 2 {
		t.Fatalf("the pending hold must remain pending with two active allocations, got %s/%d", status, active)
	}
	if existing, reserved := holdBalance(t, ctx, p, 1, 1); existing != 50 || reserved != 3 {
		t.Fatalf("the warehouse hold of variant 1 must be 3 of 50, got %d/%d", reserved, existing)
	}
	if existing, reserved := holdBalance(t, ctx, p, 1, 2); existing != 50 || reserved != 2 {
		t.Fatalf("the warehouse hold of variant 2 must be 2 of 50, got %d/%d", reserved, existing)
	}

	for _, tc := range []struct {
		name      string
		build     func(tx pgx.Tx) error
		message   string
		failAtEnd bool
	}{
		{
			name: "missing_item_allocation",
			build: func(tx pgx.Tx) error {
				var request int64
				if err := tx.QueryRow(ctx, `INSERT INTO transfer_requests(creator_location_id,kind,
 origin_location_id,destination_location_id,approver_location_id,retry_key,payload_sha256)
 VALUES(2,'request_stock',1,2,1,'hold-admit-missing-item-01',decode(repeat('00',32),'hex')) RETURNING id`).Scan(&request); err != nil {
					return err
				}
				if _, err := tx.Exec(ctx, `INSERT INTO transfer_request_items(request_id,variant_id,quantity)
 VALUES($1,1,2),($1,2,1)`, request); err != nil {
					return err
				}
				if _, err := tx.Exec(ctx, `INSERT INTO transfer_request_allocations(request_id,variant_id,quantity)
 VALUES($1,1,2)`, request); err != nil {
					return err
				}
				if _, err := tx.Exec(ctx, `UPDATE inventory_balances SET reserved=reserved+quantity
 FROM transfer_request_items i WHERE i.request_id=$1 AND inventory_balances.location_id=1
 AND inventory_balances.variant_id=i.variant_id`, request); err != nil {
					return err
				}
				return nil
			},
			message:   "Pending hold requires one active owned allocation per item",
			failAtEnd: true,
		},
		{
			name: "wrong_item_quantity",
			build: func(tx pgx.Tx) error {
				var request int64
				if err := tx.QueryRow(ctx, `INSERT INTO transfer_requests(creator_location_id,kind,
 origin_location_id,destination_location_id,approver_location_id,retry_key,payload_sha256)
 VALUES(2,'request_stock',1,2,1,'hold-admit-wrong-quantity-01',decode(repeat('00',32),'hex')) RETURNING id`).Scan(&request); err != nil {
					return err
				}
				if _, err := tx.Exec(ctx, `INSERT INTO transfer_request_items(request_id,variant_id,quantity)
 VALUES($1,1,2)`, request); err != nil {
					return err
				}
				_, err := tx.Exec(ctx, `INSERT INTO transfer_request_allocations(request_id,variant_id,quantity)
 VALUES($1,1,3)`, request)
				return err
			},
			message:   "Allocation must match its immutable item and source",
			failAtEnd: false,
		},
		{
			name: "uncovered_reservation",
			build: func(tx pgx.Tx) error {
				var request int64
				if err := tx.QueryRow(ctx, `INSERT INTO transfer_requests(creator_location_id,kind,
 origin_location_id,destination_location_id,approver_location_id,retry_key,payload_sha256)
 VALUES(2,'request_stock',1,2,1,'hold-admit-uncovered-01',decode(repeat('00',32),'hex')) RETURNING id`).Scan(&request); err != nil {
					return err
				}
				if _, err := tx.Exec(ctx, `INSERT INTO transfer_request_items(request_id,variant_id,quantity)
 VALUES($1,1,2)`, request); err != nil {
					return err
				}
				_, err := tx.Exec(ctx, `INSERT INTO transfer_request_allocations(request_id,variant_id,quantity)
 VALUES($1,1,2)`, request)
				return err
			},
			message:   "Source reserved balance must cover active owned allocations",
			failAtEnd: true,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			before := holdSnapshot(t, ctx, p)
			tx, err := p.Begin(ctx)
			if err != nil {
				t.Fatal("the refusal transaction could not start")
			}
			defer func() { _ = tx.Rollback(context.Background()) }()
			err = tc.build(tx)
			if err == nil {
				if tc.failAtEnd {
					err = tx.Commit(ctx)
				} else {
					_ = tx.Rollback(ctx)
				}
			}
			if err == nil {
				t.Fatal("invalid pending hold was admitted")
			}
			holdRequireCode(t, err, "23514", tc.message)
			_ = tx.Rollback(ctx)
			if after := holdSnapshot(t, ctx, p); after != before {
				t.Fatalf("a refused pending hold changed stored state: %s became %s", before, after)
			}
		})
	}
}

// S1/S8: any other pending request -- branch-to-branch request_stock and
// send_to_warehouse -- may own no allocations, while its established approval path still
// reserves at approval.
func TestWarehouseStockRequestHoldPendingOtherDirectionsRefused(t *testing.T) {
	ctx, p := holdFixture(t)

	for _, tc := range []struct {
		name                string
		kind                string
		origin, destination int
		approver            int
		key                 string
	}{
		{"branch_to_branch", "request_stock", 3, 2, 3, "hold-other-branch-b2b-01"},
		{"send_to_warehouse", "send_to_warehouse", 2, 1, 1, "hold-other-send-wh-01"},
	} {
		t.Run(tc.name+"_pending_allocation_refused", func(t *testing.T) {
			before := holdSnapshot(t, ctx, p)
			tx, err := p.Begin(ctx)
			if err != nil {
				t.Fatal("the refusal transaction could not start")
			}
			defer func() { _ = tx.Rollback(context.Background()) }()
			var id int64
			if err := tx.QueryRow(ctx, `INSERT INTO transfer_requests(creator_location_id,kind,
 origin_location_id,destination_location_id,approver_location_id,retry_key,payload_sha256)
 VALUES(2,$1,$2,$3,$4,$5,decode(repeat('00',32),'hex')) RETURNING id`,
				tc.kind, tc.origin, tc.destination, tc.approver, tc.key).Scan(&id); err != nil {
				t.Fatalf("the other-direction request could not be created: %v", err)
			}
			if _, err := tx.Exec(ctx, `INSERT INTO transfer_request_items(request_id,variant_id,quantity)
 VALUES($1,1,2)`, id); err != nil {
				t.Fatalf("the other-direction item could not be created: %v", err)
			}
			if _, err := tx.Exec(ctx, `INSERT INTO transfer_request_allocations(request_id,variant_id,quantity)
 VALUES($1,1,2)`, id); err != nil {
				t.Fatalf("the other-direction allocation could not be made: %v", err)
			}
			if _, err := tx.Exec(ctx, `UPDATE inventory_balances SET reserved=reserved+2
 WHERE location_id=$1 AND variant_id=1`, tc.origin); err != nil {
				t.Fatalf("the other-direction reservation could not be made: %v", err)
			}
			err = tx.Commit(ctx)
			if err == nil {
				t.Fatal("a pending request of another direction owned allocation history")
			}
			holdRequireCode(t, err, "23514", "Requests without approval cannot own allocation history")
			_ = tx.Rollback(ctx)
			if after := holdSnapshot(t, ctx, p); after != before {
				t.Fatalf("a refused pending allocation changed stored state: %s became %s", before, after)
			}
		})
	}

	// The established other-direction path still reserves at approval.
	for _, tc := range []struct {
		name                string
		kind                string
		origin, destination int
		approver            int
		key                 string
	}{
		{"branch_to_branch", "request_stock", 3, 2, 3, "hold-other-branch-b2b-02"},
		{"send_to_warehouse", "send_to_warehouse", 2, 1, 1, "hold-other-send-wh-02"},
	} {
		t.Run(tc.name+"_approval_still_reserves", func(t *testing.T) {
			id := holdCreateNoHold(t, ctx, p, 2, tc.kind, tc.origin, tc.destination, tc.approver,
				tc.key, 1, 2)
			tx, err := p.Begin(ctx)
			if err != nil {
				t.Fatal("the approval transaction could not start")
			}
			defer func() { _ = tx.Rollback(context.Background()) }()
			if _, err := tx.Exec(ctx, `INSERT INTO transfer_request_allocations(request_id,variant_id,quantity)
 SELECT request_id,variant_id,quantity FROM transfer_request_items WHERE request_id=$1`, id); err != nil {
				t.Fatalf("the approval allocation could not be created: %v", err)
			}
			if _, err := tx.Exec(ctx, `UPDATE inventory_balances b SET reserved=b.reserved+i.quantity
 FROM transfer_request_items i WHERE i.request_id=$1 AND b.location_id=$2 AND b.variant_id=i.variant_id`,
				id, tc.origin); err != nil {
				t.Fatalf("the approval reservation could not be made: %v", err)
			}
			if _, err := tx.Exec(ctx, `UPDATE transfer_requests SET status='approved' WHERE id=$1`, id); err != nil {
				t.Fatalf("the other-direction approval was refused: %v", err)
			}
			if err := tx.Commit(ctx); err != nil {
				t.Fatalf("the other-direction approval must commit: %v", err)
			}
			var status string
			if err := p.QueryRow(ctx, `SELECT status FROM transfer_requests WHERE id=$1`, id).Scan(&status); err != nil || status != "approved" {
				t.Fatalf("the other-direction request must be approved, got %s (%v)", status, err)
			}
			if _, reserved := holdBalance(t, ctx, p, tc.origin, 1); reserved != 2 {
				t.Fatalf("the approval must reserve 2 at origin %d, got %d", tc.origin, reserved)
			}
		})
	}
}

// S5/S8: rejecting a pending branch-requests-warehouse hold releases its reservation and
// marks its own allocations released, with no physical stock movement; rejecting any
// other pending request touches no stock.
func TestWarehouseStockRequestHoldRejectionReleases(t *testing.T) {
	ctx, p := holdFixture(t)

	id := holdCreatePending(t, ctx, p, 2, "hold-reject-release-01",
		[]holdLine{{1, 3}, {2, 2}})
	if _, err := p.Exec(ctx, `UPDATE transfer_requests SET status='rejected' WHERE id=$1`, id); err != nil {
		t.Fatalf("rejecting a pending hold was refused: %v", err)
	}
	var headerOK, allocationsOK bool
	if err := p.QueryRow(ctx, `SELECT status='rejected' AND decision_location_id=1 AND decided_at IS NOT NULL
 AND dispatch_location_id IS NULL AND dispatched_at IS NULL
 AND receipt_location_id IS NULL AND received_at IS NULL
 AND cancellation_location_id IS NULL AND cancelled_at IS NULL
 FROM transfer_requests WHERE id=$1`, id).Scan(&headerOK); err != nil || !headerOK {
		t.Fatalf("the rejected pending hold header is wrong: %v", err)
	}
	if err := p.QueryRow(ctx, `SELECT count(*)=2
 AND bool_and(a.released_at=r.decided_at AND a.consumed_at IS NULL AND a.origin_location_id=1)
 FROM transfer_request_allocations a JOIN transfer_requests r ON r.id=a.request_id
 WHERE r.id=$1`, id).Scan(&allocationsOK); err != nil || !allocationsOK {
		t.Fatalf("the rejected pending hold did not release its own allocation history: %v", err)
	}
	for _, variant := range []int{1, 2} {
		if existing, reserved := holdBalance(t, ctx, p, 1, variant); existing != 50 || reserved != 0 {
			t.Fatalf("rejection must restore variant %d to 50/0, got %d/%d", variant, existing, reserved)
		}
	}

	// A legacy pending hold of the direction with no allocation releases nothing and
	// still rejects cleanly.
	legacy := holdCreateNoHold(t, ctx, p, 2, "request_stock", 1, 2, 1,
		"hold-reject-legacy-01", 1, 2)
	before := holdSnapshot(t, ctx, p)
	if _, err := p.Exec(ctx, `UPDATE transfer_requests SET status='rejected' WHERE id=$1`, legacy); err != nil {
		t.Fatalf("rejecting a pending request without a hold was refused: %v", err)
	}
	if after := holdSnapshot(t, ctx, p); strings.SplitN(after, "|", 2)[0] != strings.SplitN(before, "|", 2)[0] {
		t.Fatalf("rejecting a request without a hold changed balances: %s became %s", before, after)
	}

	// Another direction still touches no stock on rejection.
	other := holdCreateNoHold(t, ctx, p, 2, "send_to_warehouse", 2, 1, 1,
		"hold-reject-other-01", 1, 2)
	for _, location := range []int{1, 2, 3} {
		if _, reserved := holdBalance(t, ctx, p, location, 1); reserved != 0 {
			t.Fatalf("fixture balance %d/1 must have no reservation before the other rejection", location)
		}
	}
	if _, err := p.Exec(ctx, `UPDATE transfer_requests SET status='rejected' WHERE id=$1`, other); err != nil {
		t.Fatalf("rejecting another pending direction was refused: %v", err)
	}
	for _, location := range []int{1, 2, 3} {
		if _, reserved := holdBalance(t, ctx, p, location, 1); reserved != 0 {
			t.Fatalf("rejecting another direction changed reserved at %d: %d", location, reserved)
		}
	}
}

// S6/S8: cancelling a pending hold releases exactly like rejection, while a pending
// request of another direction and a legacy pending request without a hold keep their
// no-stock cancellation.
func TestWarehouseStockRequestHoldCancellationReleases(t *testing.T) {
	ctx, p := holdFixture(t)

	id := holdCreatePending(t, ctx, p, 2, "hold-cancel-release-01",
		[]holdLine{{1, 3}, {2, 2}})
	if _, err := p.Exec(ctx, `UPDATE transfer_requests SET status='cancelled' WHERE id=$1`, id); err != nil {
		t.Fatalf("cancelling a pending hold was refused: %v", err)
	}
	var headerOK, allocationsOK bool
	if err := p.QueryRow(ctx, `SELECT status='cancelled' AND cancellation_location_id=creator_location_id
 AND cancelled_at IS NOT NULL AND decision_location_id IS NULL AND decided_at IS NULL
 AND dispatch_location_id IS NULL AND dispatched_at IS NULL
 AND receipt_location_id IS NULL AND received_at IS NULL
 FROM transfer_requests WHERE id=$1`, id).Scan(&headerOK); err != nil || !headerOK {
		t.Fatalf("the cancelled pending hold header is wrong: %v", err)
	}
	if err := p.QueryRow(ctx, `SELECT count(*)=2
 AND bool_and(a.released_at=r.cancelled_at AND a.consumed_at IS NULL AND a.origin_location_id=1)
 FROM transfer_request_allocations a JOIN transfer_requests r ON r.id=a.request_id
 WHERE r.id=$1`, id).Scan(&allocationsOK); err != nil || !allocationsOK {
		t.Fatalf("the cancelled pending hold did not release its own allocation history: %v", err)
	}
	for _, variant := range []int{1, 2} {
		if existing, reserved := holdBalance(t, ctx, p, 1, variant); existing != 50 || reserved != 0 {
			t.Fatalf("cancellation must restore variant %d to 50/0, got %d/%d", variant, existing, reserved)
		}
	}

	legacy := holdCreateNoHold(t, ctx, p, 2, "request_stock", 1, 2, 1,
		"hold-cancel-legacy-01", 1, 2)
	beforeLegacy := holdSnapshot(t, ctx, p)
	if _, err := p.Exec(ctx, `UPDATE transfer_requests SET status='cancelled' WHERE id=$1`, legacy); err != nil {
		t.Fatalf("cancelling a pending request without a hold was refused: %v", err)
	}
	if after := holdSnapshot(t, ctx, p); strings.SplitN(after, "|", 2)[0] != strings.SplitN(beforeLegacy, "|", 2)[0] {
		t.Fatalf("cancelling a request without a hold changed balances")
	}

	other := holdCreateNoHold(t, ctx, p, 2, "send_to_warehouse", 2, 1, 1,
		"hold-cancel-other-01", 1, 2)
	before := holdSnapshot(t, ctx, p)
	if _, err := p.Exec(ctx, `UPDATE transfer_requests SET status='cancelled' WHERE id=$1`, other); err != nil {
		t.Fatalf("cancelling another pending direction was refused: %v", err)
	}
	if after := holdSnapshot(t, ctx, p); strings.SplitN(after, "|", 2)[0] != strings.SplitN(before, "|", 2)[0] {
		t.Fatalf("cancelling another direction changed balances")
	}
}

// S4/S6/S7/S8: approval leaves the existing hold in place without reserving twice or
// inserting a second allocation, approved cancellation still releases it, and dispatch
// and receipt still consume the allocation and move physical stock only at dispatch.
func TestWarehouseStockRequestHoldApprovedCancelAndLifecycle(t *testing.T) {
	ctx, p := holdFixture(t)

	approvedCancel := holdCreatePending(t, ctx, p, 2, "hold-approved-cancel-01",
		[]holdLine{{1, 3}, {2, 2}})
	if _, err := p.Exec(ctx, `UPDATE transfer_requests SET status='approved' WHERE id=$1`, approvedCancel); err != nil {
		t.Fatalf("approving a pending hold was refused: %v", err)
	}
	var status string
	var allocations int
	if err := p.QueryRow(ctx, `SELECT r.status,
 (SELECT count(*) FROM transfer_request_allocations a WHERE a.request_id=r.id
  AND a.consumed_at IS NULL AND a.released_at IS NULL)
 FROM transfer_requests r WHERE r.id=$1`, approvedCancel).Scan(&status, &allocations); err != nil {
		t.Fatalf("the approved hold could not be read: %v", err)
	}
	if status != "approved" || allocations != 2 {
		t.Fatalf("approval must keep the two active allocations and status approved, got %s/%d", status, allocations)
	}
	if _, reserved := holdBalance(t, ctx, p, 1, 1); reserved != 3 {
		t.Fatalf("approval must not reserve twice, variant 1 reserved is %d", reserved)
	}
	if _, reserved := holdBalance(t, ctx, p, 1, 2); reserved != 2 {
		t.Fatalf("approval must not reserve twice, variant 2 reserved is %d", reserved)
	}
	if _, err := p.Exec(ctx, `UPDATE transfer_requests SET status='cancelled' WHERE id=$1`, approvedCancel); err != nil {
		t.Fatalf("approved cancellation was refused: %v", err)
	}
	var released bool
	if err := p.QueryRow(ctx, `SELECT count(*)=2
 AND bool_and(a.released_at=r.cancelled_at AND a.consumed_at IS NULL)
 FROM transfer_request_allocations a JOIN transfer_requests r ON r.id=a.request_id
 WHERE r.id=$1`, approvedCancel).Scan(&released); err != nil || !released {
		t.Fatalf("approved cancellation did not release its own allocation history: %v", err)
	}
	for _, variant := range []int{1, 2} {
		if existing, reserved := holdBalance(t, ctx, p, 1, variant); existing != 50 || reserved != 0 {
			t.Fatalf("approved cancellation must restore variant %d to 50/0, got %d/%d", variant, existing, reserved)
		}
	}

	lifecycle := holdCreatePending(t, ctx, p, 2, "hold-lifecycle-01",
		[]holdLine{{1, 3}, {2, 2}})
	if _, err := p.Exec(ctx, `UPDATE transfer_requests SET status='approved' WHERE id=$1`, lifecycle); err != nil {
		t.Fatalf("approving the lifecycle hold was refused: %v", err)
	}
	if _, err := p.Exec(ctx, `UPDATE transfer_requests SET status='in_transit' WHERE id=$1`, lifecycle); err != nil {
		t.Fatalf("dispatching the lifecycle hold was refused: %v", err)
	}
	var consumed bool
	if err := p.QueryRow(ctx, `SELECT r.status='in_transit' AND r.dispatch_location_id=1 AND r.dispatched_at IS NOT NULL
 AND (SELECT count(*)=2 AND bool_and(a.consumed_at=r.dispatched_at AND a.released_at IS NULL)
      FROM transfer_request_allocations a WHERE a.request_id=r.id)
 FROM transfer_requests r WHERE r.id=$1`, lifecycle).Scan(&consumed); err != nil || !consumed {
		t.Fatalf("dispatch must consume the pending hold allocations: %v", err)
	}
	if existing, reserved := holdBalance(t, ctx, p, 1, 1); existing != 47 || reserved != 0 {
		t.Fatalf("dispatch must move 3 physical units out of warehouse variant 1, got %d/%d", existing, reserved)
	}
	if existing, reserved := holdBalance(t, ctx, p, 1, 2); existing != 48 || reserved != 0 {
		t.Fatalf("dispatch must move 2 physical units out of warehouse variant 2, got %d/%d", existing, reserved)
	}
	tx, err := p.Begin(ctx)
	if err != nil {
		t.Fatal("the receipt transaction could not start")
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	if _, err := tx.Exec(ctx, `INSERT INTO transfer_receipt_lines(request_id,variant_id,
 expected_quantity,actual_quantity,available_quantity)
 SELECT request_id,variant_id,quantity,quantity,quantity FROM transfer_request_items
 WHERE request_id=$1`, lifecycle); err != nil {
		t.Fatalf("the receipt lines could not be recorded: %v", err)
	}
	if _, err := tx.Exec(ctx, `UPDATE transfer_requests SET status='received' WHERE id=$1`, lifecycle); err != nil {
		t.Fatalf("receiving the dispatched hold was refused: %v", err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatalf("receipt must commit: %v", err)
	}
	if err := p.QueryRow(ctx, `SELECT status='received' AND receipt_location_id=2 AND received_at IS NOT NULL
 FROM transfer_requests WHERE id=$1`, lifecycle).Scan(&consumed); err != nil || !consumed {
		t.Fatalf("receipt must finalize the destination history: %v", err)
	}
	if existing, reserved := holdBalance(t, ctx, p, 2, 1); existing != 13 || reserved != 0 {
		t.Fatalf("receipt must credit 3 units to branch 2 variant 1, got %d/%d", existing, reserved)
	}
	if existing, reserved := holdBalance(t, ctx, p, 2, 2); existing != 12 || reserved != 0 {
		t.Fatalf("receipt must credit 2 units to branch 2 variant 2, got %d/%d", existing, reserved)
	}
	if existing, reserved := holdBalance(t, ctx, p, 1, 1); existing != 47 || reserved != 0 {
		t.Fatalf("receipt must not touch the warehouse balance, got %d/%d", existing, reserved)
	}
}

// S9: the frozen-branch creation guard still refuses the branch-requests-warehouse
// request before any hold or allocation can be written.
func TestWarehouseStockRequestHoldFrozenBranchStillRefused(t *testing.T) {
	ctx, p := holdFixture(t)
	openSettlement(t, ctx, p, 2)
	before := holdSnapshot(t, ctx, p)
	tx, err := p.Begin(ctx)
	if err != nil {
		t.Fatal("the frozen creation transaction could not start")
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	_, err = tx.Exec(ctx, `INSERT INTO transfer_requests(creator_location_id,kind,
 origin_location_id,destination_location_id,approver_location_id,retry_key,payload_sha256)
 VALUES(2,'request_stock',1,2,1,'hold-frozen-branch-01',decode(repeat('00',32),'hex'))`)
	if err == nil {
		t.Fatal("a frozen branch created a warehouse stock request")
	}
	holdRequireCode(t, err, "LC001", "open account settlement")
	_ = tx.Rollback(ctx)
	if after := holdSnapshot(t, ctx, p); after != before {
		t.Fatalf("a refused frozen request changed stored state: %s became %s", before, after)
	}
}

// The migration is embedded, additive and owns only the two replaced functions. It never
// rewrites an already-applied file, drops a historical trigger or weakens the older
// lifecycle guards.
func TestWarehouseStockRequestHoldMigrationShape(t *testing.T) {
	b, err := migrations.Files.ReadFile(migration099)
	if err != nil {
		t.Fatal("the warehouse stock request hold migration must be embedded", err)
	}
	sql := string(b)
	code := withoutSQLComments(sql)
	for _, required := range []string{
		"CREATE OR REPLACE FUNCTION admit_transfer_decision()",
		"CREATE OR REPLACE FUNCTION check_transfer_final_request()",
		"kind='request_stock'",
		"origin_location_id=1",
		"released_at=",
		"reserved=reserved-",
		"ERRCODE='23514'",
		"001-098", "S1", "S5", "S6", "S8",
	} {
		if !strings.Contains(code, required) && !strings.Contains(sql, required) {
			t.Errorf("099 must state %q", required)
		}
	}
	for _, forbidden := range []string{
		"CREATE TABLE", "ALTER TABLE", "CREATE TRIGGER", "DROP TRIGGER",
		"DROP FUNCTION", "DROP CONSTRAINT", "TRUNCATE ",
	} {
		if strings.Contains(code, forbidden) {
			t.Errorf("099 must be additive over 001-098 and must not use %q", forbidden)
		}
	}
}
