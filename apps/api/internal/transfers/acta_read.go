package transfers

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

// DocumentRecord loads one transfer for a caller whose authority was already decided outside this
// package: it returns exactly what Get returns for the same id -- the same header, the same lines,
// the same receipt, the same personal activity -- without the participant gate of Get.
//
// It exists because the dispatch act of a transfer is printed for the origin branch, the
// destination branch and the warehouse, and the warehouse audits a dispatch between two other
// branches, where it is neither the origin nor the destination. It is never a way to widen Get:
// the HTTP route that uses it asks Get first, so a branch that is not a party of the transfer
// still answers not_found and never reaches this read. Nothing here authenticates, so a caller
// must decide the audience itself and must never pass a client-supplied id it has not admitted.
func (s *Store) DocumentRecord(ctx context.Context, id int64) (Request, error) {
	if ctx == nil || s == nil || s.pool == nil {
		return Request{}, ErrUnavailable
	}
	if id < 1 {
		return Request{}, ErrNotFound
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	// load keeps its participant condition, so the record's own origin is the participant of this
	// read: the authority here is the caller's, and the record is the same one Get would compose.
	var origin int
	err := s.pool.QueryRow(ctx, "SELECT origin_location_id FROM transfer_requests WHERE id=$1", id).Scan(&origin)
	if errors.Is(err, pgx.ErrNoRows) {
		return Request{}, ErrNotFound
	}
	if err != nil {
		return Request{}, fail(ctx)
	}
	return load(ctx, s.pool, origin, id)
}
