package inventory

import (
	"context"
	"errors"
	"math"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"luson/api/internal/auth"
)

// ErrThresholdForbidden is the refusal of a write of the pair by anyone who is not the
// warehouse administrator (S2).
var ErrThresholdForbidden = errors.New("low stock thresholds are administered by the warehouse administrator")

// ErrThresholdUnavailable is a pair the database cannot answer: a deployment whose seed was
// never written, or a transaction this process could not commit.
var ErrThresholdUnavailable = errors.New("low stock thresholds unavailable")

// Thresholds is the global pair of low stock thresholds (S1): the physical stock
// (`existing`, never `available`) at or below which an entry is low stock, one number for
// every battery and one for every product that is not a battery. It is one pair for the
// whole installation -- the warehouse and every branch read the same numbers (S1) -- and it
// is the pair the database holds, never a value this package assembled.
type Thresholds struct {
	// Battery is the battery threshold: 0 admits a battery that is physically out of stock.
	Battery int64 `json:"battery_threshold"`
	// Other is the threshold of every product whose kind is not a battery.
	Other int64 `json:"other_threshold"`
}

// Valid states the admitted range of both counters: the integers greater than or equal to
// zero (S3), bounded by the `integer` column so an impossible value never reaches a
// statement. Zero is legitimate, because an entry with no physical stock is low stock.
func (t Thresholds) Valid() bool {
	return t.Battery >= 0 && t.Battery <= math.MaxInt32 && t.Other >= 0 && t.Other <= math.MaxInt32
}

// warehouseAdministrator is the write authority of the pair: account 1 at the warehouse,
// exactly the account the administration surface gates a session with (S2), re-checked here
// so a caller outside the HTTP surface cannot write either.
func warehouseAdministrator(actor auth.Identity) bool {
	return resolved(actor) && actor.AccountID == 1
}

// thresholdError publishes the database's own refusal of a write. The pair has one row, so a
// missing row is a deployment this domain never wrote and the caller cannot fix it; an
// authority refusal is the trigger's, in case a caller reached the table without this store.
func thresholdError(err error) error {
	var pg *pgconn.PgError
	if errors.As(err, &pg) {
		switch pg.Code {
		case "LT001", "LT003":
			return ErrThresholdForbidden
		case "23502", "23514", "22003":
			return ErrInvalid
		}
	}
	return err
}

// Thresholds reads the pair. Any authenticated session reads it -- the warehouse, a branch
// and the screens that only display it (S2) -- and the read is a repeatable-read snapshot,
// like every other read of this package.
func (s *Store) Thresholds(ctx context.Context, actor auth.Identity) (Thresholds, error) {
	if ctx == nil || s == nil || s.pool == nil || !resolved(actor) {
		return Thresholds{}, ErrInvalid
	}
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return Thresholds{}, err
	}
	defer tx.Rollback(context.WithoutCancel(ctx))
	stored, err := readThresholds(ctx, tx)
	if err != nil {
		return Thresholds{}, err
	}
	return stored, tx.Commit(ctx)
}

// SetThresholds replaces the pair in one transaction (S2, S10). Both values are validated
// before any statement runs, the write is one UPDATE of the single row and it answers the
// pair the database holds, read back inside the same transaction, so a caller never
// publishes a number it invented. The invalidation the screens listen to is the database's
// own: the trigger of 091 publishes the `inventory` scope inside this transaction.
func (s *Store) SetThresholds(ctx context.Context, actor auth.Identity, pair Thresholds) (Thresholds, error) {
	if ctx == nil || s == nil || s.pool == nil {
		return Thresholds{}, ErrInvalid
	}
	if !warehouseAdministrator(actor) {
		return Thresholds{}, ErrThresholdForbidden
	}
	if !pair.Valid() {
		return Thresholds{}, ErrInvalid
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return Thresholds{}, err
	}
	defer tx.Rollback(context.WithoutCancel(ctx))
	var stored Thresholds
	err = tx.QueryRow(ctx, `UPDATE low_stock_thresholds
 SET battery_threshold=$1,other_threshold=$2,updated_by_account_id=$3
 WHERE id=1 RETURNING battery_threshold,other_threshold`,
		pair.Battery, pair.Other, actor.AccountID).Scan(&stored.Battery, &stored.Other)
	if errors.Is(err, pgx.ErrNoRows) {
		// The seed of 091 is the only row this table ever holds; a deployment without it is
		// not a request a caller can correct.
		return Thresholds{}, ErrThresholdUnavailable
	}
	if err != nil {
		return Thresholds{}, thresholdError(err)
	}
	if err = tx.Commit(ctx); err != nil {
		return Thresholds{}, err
	}
	return stored, nil
}

// readThresholds reads the pair as a value, for the readers that need the two numbers in hand:
// the read of its own and the write that answers the pair the database stored. It is not the
// only reader of the row. The inventory listing judges every row against the pair inside its
// own statement, in SQL, so one statement decides that answer, and a reader that needs the pair
// only to judge rows belongs there: a second read of the row could disagree with the statement
// it was meant to inform.
func readThresholds(ctx context.Context, tx pgx.Tx) (Thresholds, error) {
	var stored Thresholds
	err := tx.QueryRow(ctx, `SELECT battery_threshold,other_threshold FROM low_stock_thresholds WHERE id=1`).
		Scan(&stored.Battery, &stored.Other)
	if errors.Is(err, pgx.ErrNoRows) {
		return Thresholds{}, ErrThresholdUnavailable
	}
	if err != nil {
		return Thresholds{}, err
	}
	return stored, nil
}
