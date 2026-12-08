package transfers

import (
	"context"
	"fmt"
	"math"
	"time"

	"github.com/jackc/pgx/v5"
)

// WarehouseQuery is the filter of the whole-installation listing of transfers. It carries no
// participant and no client-selectable audience: the listing is every transfer of every branch, in
// every state, and the caller decides who may read it (S2, S3).
type WarehouseQuery struct {
	Page        int64
	PageSize    int
	Status      string
	Origin      int
	Destination int
	// CreatedFrom and CreatedUntil are the two bounds of the creation window: it starts at
	// CreatedFrom and ends where CreatedUntil starts. That half-open form is what makes the two days
	// an operator types inclusive on both ends once they are composed as Bolivia days -- midnight of
	// the first typed day up to midnight of the day after the last one, which is the rule the
	// ledger's own window states and the one the caller composes (S6, S7). The store never
	// recomposes a bound: a window a reader is shown is the window that was read.
	CreatedFrom  *time.Time
	CreatedUntil *time.Time
	// DispatchedFrom and DispatchedUntil are the two bounds of the second, independent window: the one
	// on the transfer's dispatch instant (S12). They have the same optionality and the same half-open
	// meaning as the creation pair, and the caller composes them with the same day rule -- both typed
	// days inclusive, the window ending where the day after the last one starts -- so both windows obey
	// one rule and not two. The two windows intersect when both are stated; neither replaces the other,
	// exactly as every other pair of filters of this read intersects (S7). A transfer that was never
	// dispatched carries no instant at all, so it falls outside every dispatch window without a rule of
	// its own: the schema keeps `dispatched_at` NULL for every state but `in_transit` and `received`
	// (`apps/api/migrations/008_transfer_receipt.sql:14-19`) and NULL is never inside a half-open
	// window. It is listed whenever no dispatch bound is stated.
	DispatchedFrom  *time.Time
	DispatchedUntil *time.Time
}

// WarehouseRow is one transfer as the audit lists it (S4): the reference, the kind, the state, both
// branches, the creation date, the dispatch date, the line count and the total units. It states the
// two facts the acta rule reads -- the state and the dispatch instant -- and decides nothing about
// the paper: whether an acta exists is the screen's call, and serving it stays the acta route's own
// authority (S5).
type WarehouseRow struct {
	ID           int64
	Reference    string
	Kind         Kind
	Status       string
	Origin       Location
	Destination  Location
	CreatedAt    time.Time
	DispatchedAt *time.Time
	LineCount    int64
	Units        int64
}

// WarehousePage is one page of the listing and the total of the whole filtered set, so the count a
// screen prints always describes the list it is printing.
type WarehousePage struct {
	Records  []WarehouseRow
	Total    int64
	Page     int64
	PageSize int
}

// warehouseState is the closed vocabulary every persisted transfer belongs to. It is the same list
// the participant list admits, so the two reads can never offer a different set of states.
func warehouseState(status string) bool {
	switch status {
	case "pending", "approved", "rejected", "in_transit", "received", "cancelled":
		return true
	}
	return false
}

// normalizeWarehouseQuery validates and normalizes the filter the way the participant list does: the
// page and its size keep the same defaults and the same caps, an unstated state is the whole
// universe, and every state this product does not write is refused with the package's own error.
func normalizeWarehouseQuery(q WarehouseQuery) (WarehouseQuery, error) {
	if q.Page == 0 {
		q.Page = 1
	}
	if q.PageSize == 0 {
		q.PageSize = 25
	}
	if q.Status == "" {
		q.Status = "all"
	}
	if q.Status != "all" && !warehouseState(q.Status) {
		return WarehouseQuery{}, ErrInvalid
	}
	// Zero is "every location" for both branches, and the warehouse itself is a location like any
	// other here: a transfer to or from it is one of the transfers this audit lists (S2).
	if q.Origin < 0 || q.Origin > math.MaxInt16 || q.Destination < 0 || q.Destination > math.MaxInt16 {
		return WarehouseQuery{}, ErrInvalid
	}
	if q.CreatedFrom != nil && q.CreatedFrom.IsZero() {
		return WarehouseQuery{}, ErrInvalid
	}
	if q.CreatedUntil != nil && q.CreatedUntil.IsZero() {
		return WarehouseQuery{}, ErrInvalid
	}
	// A bound belongs to a window only beside the other one, in the order that reads as a stretch of
	// time: an instant is never both ends, because the window is half-open. The dispatch pair carries
	// its own copy of that guard on its own two bounds, so it is judged with this window's rule and
	// never folded into it (S12).
	if q.CreatedFrom != nil && q.CreatedUntil != nil && !q.CreatedFrom.Before(*q.CreatedUntil) {
		return WarehouseQuery{}, ErrInvalid
	}
	if q.DispatchedFrom != nil && q.DispatchedFrom.IsZero() {
		return WarehouseQuery{}, ErrInvalid
	}
	if q.DispatchedUntil != nil && q.DispatchedUntil.IsZero() {
		return WarehouseQuery{}, ErrInvalid
	}
	if q.DispatchedFrom != nil && q.DispatchedUntil != nil &&
		!q.DispatchedFrom.Before(*q.DispatchedUntil) {
		return WarehouseQuery{}, ErrInvalid
	}
	if q.Page < 1 || q.Page > 1_000_000 || (q.PageSize != 10 && q.PageSize != 25 && q.PageSize != 50) {
		return WarehouseQuery{}, ErrInvalid
	}
	return q, nil
}

// warehouseFilter is the WHERE clause every statement of this read applies. It is written once, so
// the total and the page of one snapshot can never describe two different sets: no participant
// condition at all (S2), the state with its own "all", both branches, the creation window where
// CreatedFrom belongs to it and CreatedUntil does not (S6, S7), and the dispatch window with that same
// half-open meaning (S12). The two windows are independent terms, so stating both intersects them
// instead of letting either replace the other, and a NULL dispatch instant is never inside a window --
// which is how a transfer that was never dispatched stays outside every dispatch window without a rule
// of its own, and how it stays listed when no dispatch bound is stated at all.
//
// The positional parameters of the creation window keep their exact places: the dispatch pair is
// appended after them, so $1-$5 mean what they always meant, and the page's LIMIT/OFFSET moved to the
// tail. The total and the page read this one literal with one `args` slice, in this one order, so the
// count always describes the rows the page is drawn from.
const warehouseFilter = `
 WHERE ($1::text = 'all' OR r.status = $1)
   AND ($2::smallint = 0 OR r.origin_location_id = $2)
   AND ($3::smallint = 0 OR r.destination_location_id = $3)
   AND ($4::timestamptz IS NULL OR r.created_at >= $4)
   AND ($5::timestamptz IS NULL OR r.created_at < $5)
   AND ($6::timestamptz IS NULL OR r.dispatched_at >= $6)
   AND ($7::timestamptz IS NULL OR r.dispatched_at < $7)`

// warehouseFrom is the FROM of this read: the header, the name each branch reads today, and one
// aggregate join that folds the document's own lines into its line count and its total units. The
// aggregate is LATERAL and per header, so a page of 50 rows is one statement and never a lookup per
// row. It is a LEFT join on purpose: a header with no line states zero of both instead of vanishing
// from the list, and the sum is cast to bigint so a total no bigint can hold fails the read closed
// instead of publishing a truncated number.
const warehouseFrom = ` FROM transfer_requests r
 JOIN locations o ON o.id = r.origin_location_id
 JOIN locations d ON d.id = r.destination_location_id
 LEFT JOIN LATERAL (
  SELECT count(*) AS line_count, coalesce(sum(i.quantity), 0)::bigint AS units
  FROM transfer_request_items i WHERE i.request_id = r.id) w ON true`

// WarehouseList lists every transfer of the installation: not one participant's, every one. It has
// its own SQL on purpose -- the participant projection of actions.go and the per-record re-gate of
// load are exactly what hides a foreign row today, so neither can be reused here (S2, L4).
//
// The read is one read-only repeatable-read snapshot of two statements: the total of the filtered
// set and one page of it, both with the same filter. Nothing here authenticates and nothing here
// mutates: the audience is the caller's decision (S3) and the whole path is a GET-shaped read with
// no write of any kind (S1).
func (s *Store) WarehouseList(ctx context.Context, q WarehouseQuery) (WarehousePage, error) {
	if ctx == nil || s == nil || s.pool == nil {
		return WarehousePage{}, ErrUnavailable
	}
	q, err := normalizeWarehouseQuery(q)
	if err != nil {
		return WarehousePage{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return WarehousePage{}, fail(ctx)
	}
	defer func() {
		cleanup, done := context.WithTimeout(context.Background(), 5*time.Second)
		defer done()
		_ = tx.Rollback(cleanup)
	}()
	args := []any{q.Status, int16(q.Origin), int16(q.Destination), q.CreatedFrom, q.CreatedUntil,
		q.DispatchedFrom, q.DispatchedUntil}
	page := WarehousePage{Records: make([]WarehouseRow, 0), Page: q.Page, PageSize: q.PageSize}
	if tx.QueryRow(ctx, `SELECT count(*)`+warehouseFrom+warehouseFilter, args...).Scan(&page.Total) != nil {
		return WarehousePage{}, fail(ctx)
	}
	offset := (q.Page - 1) * int64(q.PageSize)
	rows, err := tx.Query(ctx, `SELECT r.id,r.kind,r.status,o.id,o.name,d.id,d.name,r.created_at,
  r.dispatched_at,w.line_count,w.units`+warehouseFrom+warehouseFilter+
		` ORDER BY r.created_at DESC, r.id DESC LIMIT $8 OFFSET $9`,
		append(args, int64(q.PageSize), offset)...)
	if err != nil {
		return WarehousePage{}, fail(ctx)
	}
	for rows.Next() {
		var row WarehouseRow
		if rows.Scan(&row.ID, &row.Kind, &row.Status, &row.Origin.ID, &row.Origin.Name,
			&row.Destination.ID, &row.Destination.Name, &row.CreatedAt, &row.DispatchedAt,
			&row.LineCount, &row.Units) != nil {
			rows.Close()
			return WarehousePage{}, fail(ctx)
		}
		page.Records = append(page.Records, row)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return WarehousePage{}, fail(ctx)
	}
	// Every row of the page is in memory before the read publishes anything: a row whose own facts do
	// not describe a transfer this domain writes fails the whole read closed instead of reaching a
	// screen (S4). The reference is derived from the identity, never read from a column, exactly like
	// the participant read derives it.
	for i := range page.Records {
		row := &page.Records[i]
		if row.ID < 1 || !warehouseState(row.Status) ||
			(row.Kind != RequestStock && row.Kind != SendToWarehouse && row.Kind != DirectShipment) ||
			row.Origin.ID < 1 || row.Origin.Name == "" || row.Destination.ID < 1 ||
			row.Destination.Name == "" || row.CreatedAt.IsZero() ||
			row.LineCount < 0 || row.Units < 0 {
			return WarehousePage{}, ErrUnavailable
		}
		row.Reference = fmt.Sprintf("TR-%03d", row.ID)
	}
	if tx.Commit(ctx) != nil {
		return WarehousePage{}, fail(ctx)
	}
	return page, nil
}
