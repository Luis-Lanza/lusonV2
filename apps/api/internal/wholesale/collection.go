package wholesale

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"luson/api/internal/auth"
)

// Collect registers one payment against one named sale (S10). The amount may not exceed the
// outstanding balance of that sale, the method is one payment of the product's own vocabulary
// -- cash or transfer, never `card` or `mixed` -- and the moment is the database's clock. The
// header row is locked for the rest of the transaction, so two payments of one sale are
// serialised and can never spend the same money; the balance is read from the view the sale's
// own detail publishes, so a screen and a refusal can never disagree.
//
// There is no credit limit and no due date here (S11): a payment is refused only for what it
// does not fit -- above the balance of its sale, or against a cancelled document -- and never
// because the business owes money.
func (s *Store) Collect(ctx context.Context, actor auth.Identity, saleID int64, in CollectInput) (Collection, error) {
	if ctx == nil || s == nil || s.pool == nil {
		return Collection{}, ErrUnavailable
	}
	if !WarehouseAdmin(actor) {
		return Collection{}, ErrForbidden
	}
	if saleID < 1 {
		return Collection{}, ErrInvalid
	}
	canonical, err := CanonicalCollect(in)
	if err != nil {
		return Collection{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, writeTimeout)
	defer cancel()
	tx, err := s.beginWrite(ctx)
	if err != nil {
		return Collection{}, err
	}
	defer rollback(tx)
	if err = checkAssignment(ctx, tx, actor); err != nil {
		return Collection{}, err
	}
	status, err := lockSaleStatus(ctx, tx, saleID)
	if err != nil {
		return Collection{}, err
	}
	if status != SaleIssued {
		// A cancelled sale left the business's books: its debt is cancelled, not collectable.
		return Collection{}, &CancelledSale{SaleID: saleID}
	}
	outstanding, err := saleBalance(ctx, tx, saleID)
	if err != nil {
		return Collection{}, err
	}
	amount, ok := centsOfMoney(canonical.Amount)
	if !ok {
		return Collection{}, ErrInvalid
	}
	balance, ok := centsOfMoney(outstanding)
	if !ok {
		return Collection{}, ErrUnavailable
	}
	if amount > balance {
		return Collection{}, &Overpayment{SaleID: saleID, Balance: outstanding}
	}
	payment := Collection{SaleID: saleID, Amount: canonical.Amount, Method: canonical.Method,
		RegisteredByAccountID: int64(actor.AccountID)}
	if err = tx.QueryRow(ctx, `INSERT INTO wholesale_collections(sale_id,amount,method,
 registered_by_account_id) VALUES($1,$2::numeric,$3,$4) RETURNING id,collected_at`,
		saleID, string(canonical.Amount), canonical.Method, int64(actor.AccountID)).
		Scan(&payment.ID, &payment.CollectedAt); err != nil {
		return Collection{}, collectionError(ctx, err)
	}
	if payment.ID < 1 || payment.CollectedAt.IsZero() {
		return Collection{}, ErrUnavailable
	}
	payment.CollectedAt = payment.CollectedAt.UTC()
	if err = tx.Commit(ctx); err != nil {
		return Collection{}, collectionError(ctx, err)
	}
	return payment, nil
}

// saleBalance reads the outstanding balance of one sale from the database's own view, which is
// the one place the money of this vertical is derived.
func saleBalance(ctx context.Context, q querier, saleID int64) (Money, error) {
	var text string
	err := q.QueryRow(ctx, "SELECT balance::text FROM wholesale_sale_balances WHERE sale_id=$1",
		saleID).Scan(&text)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", fail(ctx)
	}
	balance, err := ParseMoney(text)
	if err != nil || string(balance) != text {
		return "", ErrUnavailable
	}
	return balance, nil
}

// collectionError publishes the database's refusal of a payment. The balance guard (LM052) is
// answered from the view under the same header lock before the statement runs, so a guard that
// fires here is a state the lock could not order and the conflict is the fail-closed answer.
func collectionError(ctx context.Context, err error) error {
	if err == nil {
		return nil
	}
	if ctxErr := ctx.Err(); ctxErr != nil {
		return ctxErr
	}
	if pg := pgError(err); pg != nil {
		switch pg.Code {
		case "LM050":
			return ErrInvalid
		case "LM051":
			return &CancelledSale{SaleID: detailIdentity(pg.Detail)}
		case "LM052":
			return ErrConflict
		case "LM053":
			return ErrUnavailable
		case "23503", "23514", "22001", "22003", "22P02":
			return ErrInvalid
		}
	}
	return ErrUnavailable
}
