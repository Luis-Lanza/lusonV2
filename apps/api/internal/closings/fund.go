package closings

import (
	"context"
	"errors"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"luson/api/internal/auth"
)

const (
	// fundMovementAporte is the one kind the branch records itself in the purchase fund book (S1,
	// S3): money the branch puts into the fund. The other kinds are the purchase's `compra`, the
	// closure's `reposicion`/`devolucion` and the `correccion` that answers a movement.
	fundMovementAporte     = "aporte"
	fundMovementCompra     = "compra"
	fundMovementReposicion = "reposicion"
	fundMovementDevolucion = "devolucion"
	fundMovementCorrection = "correccion"
	// fundLedgerMovements is how many rows the fund book publishes in one window: the newest ones are
	// kept, exactly like the operational drawer's book, while the balance counts the whole book.
	fundLedgerMovements = 500
)

// FundMovement is one row of the branch purchase fund book as the fund ledger publishes it: the kind
// the movement carries, the kind whose direction its effect follows, the positive amount it states
// (a legacy `reposicion` of migration 051 may carry its sign), the signed effect `purchase_fund_ledger`
// publishes, what it says, who signed it and the movement a correction answers.
type FundMovement struct {
	ID                 int64
	BranchID           int64
	Kind               string
	EffectKind         string
	Amount             Money
	Effective          Signed
	Description        string
	OccurredAt         time.Time
	CreatedByAccountID int64
	CreatedByUsername  string
	CorrectsID         *int64
	ClosingID          *int64
}

// FundLedger is the branch purchase fund over one window (S5): the bounds the window states, the
// signed sum of the WHOLE book as its balance, whether the window holds more rows than the newest 500
// published, and the movements oldest first. The balance is not the sum of the listed rows when the
// window truncates: it is always the whole book.
type FundLedger struct {
	Since     *time.Time
	Until     *time.Time
	Balance   Signed
	Truncated bool
	Movements []FundMovement
}

// FundInsufficient is the refusal of a fund movement that would leave the purchase fund below zero
// (LF003, S8): the signed balance of the book and the amount the movement requests travel beside the
// code in the same pattern as the drawer's own refusal. It unwraps to ErrStateConflict so the class
// is a conflict and never an outage.
type FundInsufficient struct {
	Balance   Signed
	Requested Money
}

func (e *FundInsufficient) Error() string {
	return "the purchase fund holds " + string(e.Balance) + " and the movement requests " +
		string(e.Requested)
}

// Unwrap keeps errors.Is(err, ErrStateConflict) true for the named refusal.
func (e *FundInsufficient) Unwrap() error { return ErrStateConflict }

// RecordFundMovement records one `aporte` in the branch's own purchase fund book (S1, S3). The only
// kind admitted here is `aporte`: a manual money-out kind is never offered (S2) and a `correccion`
// answers a target through CorrectFundMovement. The branch is always the session's own account, never
// a value of the request, and the database decides the freeze and every admission rule.
func (s *Store) RecordFundMovement(ctx context.Context, actor auth.Identity, kind string, amount Money,
	description string) (FundMovement, error) {
	if kind != fundMovementAporte {
		return FundMovement{}, ErrInvalid
	}
	return s.recordFundMovement(ctx, actor, kind, amount, description, nil)
}

// CorrectFundMovement appends the `correccion` that answers one movement of the branch's own fund
// book (S4): the opposite effect of the movement it answers, with its tope and target shape decided by
// the database's own admission (LF001/LF002) and the fund never going negative (LF003).
func (s *Store) CorrectFundMovement(ctx context.Context, actor auth.Identity, correctsID int64,
	amount Money, description string) (FundMovement, error) {
	// A correction always names the movement it answers, and a movement id is never zero.
	if correctsID < 1 {
		return FundMovement{}, ErrInvalid
	}
	return s.recordFundMovement(ctx, actor, fundMovementCorrection, amount, description, &correctsID)
}

// recordFundMovement is the one write of the purchase fund book: a canonical positive amount, the
// mandatory text, the branch of the session, the database's instant and -- only for a correction --
// the movement it answers. Nothing here restates the freeze, the target shape, the tope or the bound:
// those are the admission of migration 048/052/053/054 and this maps its own SQLSTATE.
func (s *Store) recordFundMovement(ctx context.Context, actor auth.Identity, kind string, amount Money,
	description string, corrects *int64) (FundMovement, error) {
	if ctx == nil || s == nil || s.pool == nil {
		return FundMovement{}, ErrUnavailable
	}
	canonicalAmount, err := ParseAmount(string(amount))
	if err != nil {
		return FundMovement{}, err
	}
	// A movement of zero is not a movement: the fund admission requires a positive amount.
	if cents, ok := amountCents(canonicalAmount); !ok || cents < 1 {
		return FundMovement{}, ErrInvalid
	}
	canonicalText, ok := CanonicalDescription(description)
	if !ok {
		return FundMovement{}, ErrInvalid
	}
	// The warehouse has no purchase fund of its own, and a session still forced to change its
	// password moves no branch money.
	if !branchAccount(actor) {
		return FundMovement{}, ErrForbidden
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if err := checkAccount(ctx, s.pool, actor); err != nil {
		return FundMovement{}, err
	}
	var movement FundMovement
	var stored string
	err = s.pool.QueryRow(ctx, `INSERT INTO branch_fund_movements(
  branch_location_id,kind,amount,description,created_by_account_id,corrects_id)
 VALUES($1,$2,$3,$4,$5,$6)
 RETURNING id,branch_location_id,kind,amount::text,description,occurred_at,created_by_account_id,
  corrects_id`,
		int16(actor.Location.ID), kind, string(canonicalAmount), canonicalText, int64(actor.AccountID),
		corrects).
		Scan(&movement.ID, &movement.BranchID, &movement.Kind, &stored, &movement.Description,
			&movement.OccurredAt, &movement.CreatedByAccountID, &movement.CorrectsID)
	if err != nil {
		return FundMovement{}, s.fundWriteRefusal(ctx, int(actor.Location.ID), canonicalAmount,
			kind == fundMovementCorrection, err)
	}
	if movement.Amount, err = ParseAmount(stored); err != nil {
		return FundMovement{}, ErrUnavailable
	}
	if movement.ID < 1 || movement.BranchID != int64(actor.Location.ID) || movement.Kind != kind ||
		movement.Amount != canonicalAmount || movement.Description != canonicalText ||
		movement.CreatedByAccountID != int64(actor.AccountID) || movement.OccurredAt.IsZero() {
		return FundMovement{}, ErrUnavailable
	}
	if (movement.CorrectsID != nil) != (corrects != nil) ||
		(corrects != nil && *movement.CorrectsID != *corrects) {
		return FundMovement{}, ErrUnavailable
	}
	return movement, nil
}

// fundWriteRefusal maps the admission's SQLSTATE for the one write of the fund book: the target shape
// (LF001) is the correction route's named request error, the tope (LF002) is its conflict, and the
// balance bound (LF003) reads the book's own sum to publish both numbers the operator acts on. Any
// other refusal keeps the plain mapping, so the freeze (LC001) still answers 409 branch_frozen and an
// unexpected state fails closed.
func (s *Store) fundWriteRefusal(ctx context.Context, branchID int, requested Money, correction bool,
	err error) error {
	var pg *pgconn.PgError
	if errors.As(err, &pg) {
		switch pg.Code {
		case "LF001":
			if correction {
				return &CorrectionTargetInvalid{}
			}
			// Every ordinary fund write is signed by the branch itself, so the admission's actor
			// refusal is an authorization failure and never an outage.
			return ErrForbidden
		case "LF002":
			return &CorrectionExceeds{}
		case "LF003":
			balance, readErr := s.fundBalanceOf(ctx, branchID)
			if readErr != nil {
				return readErr
			}
			return &FundInsufficient{Balance: balance, Requested: requested}
		}
	}
	return mapFailure(ctx, err)
}

// fundBalanceOf reads the purchase fund balance from `purchase_fund_ledger`, the one place that
// computes it, so the refusal names the same number the admission measured.
func (s *Store) fundBalanceOf(ctx context.Context, branchID int) (Signed, error) {
	var stored string
	if err := s.pool.QueryRow(ctx, `SELECT coalesce(sum(effective),0)::numeric(12,2)::text
 FROM purchase_fund_ledger WHERE branch_location_id=$1`, int16(branchID)).Scan(&stored); err != nil {
		return "", mapFailure(ctx, err)
	}
	balance := Signed(stored)
	if _, ok := balance.Cents(); !ok {
		return "", ErrUnavailable
	}
	return balance, nil
}

// FundLedger reads the purchase fund book of the session's branch over one window (S5). The branch is
// always the account's own location and never a query value; the window bounds are optional and
// half-open `[from, to)`, and an inverted window is a request error. The balance is always the signed
// sum of the whole book, while the list publishes the newest 500 rows of the window oldest first with
// `truncated` stating when the window holds more.
func (s *Store) FundLedger(ctx context.Context, actor auth.Identity, from, to *time.Time) (FundLedger, error) {
	if ctx == nil || s == nil || s.pool == nil {
		return FundLedger{}, ErrUnavailable
	}
	if !branchAccount(actor) {
		return FundLedger{}, ErrForbidden
	}
	if from != nil && to != nil && from.After(*to) {
		return FundLedger{}, ErrInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if err := checkAccount(ctx, s.pool, actor); err != nil {
		return FundLedger{}, err
	}
	branch := int16(actor.Location.ID)
	book := FundLedger{Since: from, Until: to, Movements: make([]FundMovement, 0, 8)}
	var balance string
	if err := s.pool.QueryRow(ctx, `SELECT coalesce(sum(effective),0)::numeric(12,2)::text
 FROM purchase_fund_ledger WHERE branch_location_id=$1`, branch).Scan(&balance); err != nil {
		return FundLedger{}, fail(ctx)
	}
	book.Balance = Signed(balance)
	if _, ok := book.Balance.Cents(); !ok {
		return FundLedger{}, ErrUnavailable
	}
	rows, err := s.pool.Query(ctx, `SELECT l.id,l.branch_location_id,l.kind,l.effect_kind,
  l.amount::text,l.effective::text,l.description,l.occurred_at,l.created_by_account_id,a.username,
  l.corrects_id,movement.closing_id,count(*) OVER ()
 FROM purchase_fund_ledger l
 JOIN branch_fund_movements movement ON movement.id=l.id
 JOIN auth_accounts a ON a.id=l.created_by_account_id
 WHERE l.branch_location_id=$1
   AND ($2::timestamptz IS NULL OR l.occurred_at >= $2)
   AND ($3::timestamptz IS NULL OR l.occurred_at < $3)
 ORDER BY l.occurred_at DESC,l.id DESC LIMIT `+strconv.Itoa(fundLedgerMovements),
		branch, book.Since, book.Until)
	if err != nil {
		return FundLedger{}, fail(ctx)
	}
	defer rows.Close()
	var window int64
	for rows.Next() {
		var movement FundMovement
		var amount, stored string
		if rows.Scan(&movement.ID, &movement.BranchID, &movement.Kind, &movement.EffectKind,
			&amount, &stored, &movement.Description, &movement.OccurredAt,
			&movement.CreatedByAccountID, &movement.CreatedByUsername, &movement.CorrectsID,
			&movement.ClosingID, &window) != nil {
			return FundLedger{}, fail(ctx)
		}
		if !movement.stored(branch, amount, stored) {
			return FundLedger{}, ErrUnavailable
		}
		book.Movements = append(book.Movements, movement)
	}
	if rows.Err() != nil {
		return FundLedger{}, fail(ctx)
	}
	if window < int64(len(book.Movements)) {
		return FundLedger{}, ErrUnavailable
	}
	book.Truncated = window > int64(len(book.Movements))
	// The rows were read newest first and are published oldest first: a book is read in the order it
	// happened, exactly like the operational drawer's book.
	for left, right := 0, len(book.Movements)-1; left < right; left, right = left+1, right-1 {
		book.Movements[left], book.Movements[right] = book.Movements[right], book.Movements[left]
	}
	for index := 1; index < len(book.Movements); index++ {
		if !fundMovementAfter(book.Movements[index-1], book.Movements[index]) {
			return FundLedger{}, ErrUnavailable
		}
	}
	return book, nil
}

// stored revalidates one row of the fund ledger view and publishes it as money: the branch, the
// author's name, the five fund kinds, the non-correction effect kinds, the correction shape, canonical
// text and an amount whose magnitude the effect carries with the direction the kind (or the answered
// kind) states. A row this domain did not write fails closed.
func (m *FundMovement) stored(branch int16, amount, effect string) bool {
	if m.ID < 1 || m.BranchID != int64(branch) || m.CreatedByAccountID < 1 ||
		m.OccurredAt.IsZero() || !AccountUsername(m.CreatedByUsername) {
		return false
	}
	if !fundMovementKind(m.Kind) || !fundMovementEffectKind(m.EffectKind) {
		return false
	}
	if (m.Kind == fundMovementCorrection) != (m.CorrectsID != nil) ||
		(m.CorrectsID != nil && *m.CorrectsID < 1) {
		return false
	}
	if canonical, ok := CanonicalDescription(m.Description); !ok || canonical != m.Description {
		return false
	}
	amountSigned := Signed(amount)
	amountCentsValue, ok := amountSigned.Cents()
	if !ok || amountCentsValue == 0 || amountCentsValue > maxCents || amountCentsValue < -maxCents {
		return false
	}
	// Every kind states a positive amount except the legacy negative `reposicion` of migration 051,
	// which the append-only book keeps readable as money out of the fund.
	if amountCentsValue < 0 && m.Kind != fundMovementReposicion {
		return false
	}
	effectSigned := Signed(effect)
	effectCents, ok := effectSigned.Cents()
	if !ok || effectCents == 0 || effectCents > maxCents || effectCents < -maxCents {
		return false
	}
	magnitude := func(value int64) int64 {
		if value < 0 {
			return -value
		}
		return value
	}
	if magnitude(effectCents) != magnitude(amountCentsValue) {
		return false
	}
	if m.Kind != fundMovementCorrection && m.EffectKind != m.Kind {
		return false
	}
	if m.Kind == fundMovementCorrection {
		into := m.EffectKind == fundMovementAporte || m.EffectKind == fundMovementReposicion
		expectedPositive := !into
		// Answering a legacy negative reposicion gives money back, so a positive effect is admitted
		// for a correction whose answered kind is a reposicion.
		if m.EffectKind == fundMovementReposicion && effectCents > 0 {
			expectedPositive = true
		}
		if (effectCents > 0) != expectedPositive {
			return false
		}
	} else {
		into := m.EffectKind == fundMovementAporte || m.EffectKind == fundMovementReposicion
		legacyNegative := m.EffectKind == fundMovementReposicion && amountCentsValue < 0
		if legacyNegative {
			into = false
		}
		if (effectCents > 0) != into {
			return false
		}
	}
	m.Amount, m.Effective = Money(amount), Signed(effect)
	return true
}

// fundMovementKind admits the five kinds the purchase fund book states.
func fundMovementKind(kind string) bool {
	switch kind {
	case fundMovementAporte, fundMovementCompra, fundMovementReposicion, fundMovementDevolucion,
		fundMovementCorrection:
		return true
	}
	return false
}

// fundMovementEffectKind admits the four directions a fund row can carry: a correction carries the
// kind of the movement it answers and never itself.
func fundMovementEffectKind(kind string) bool {
	switch kind {
	case fundMovementAporte, fundMovementCompra, fundMovementReposicion, fundMovementDevolucion:
		return true
	}
	return false
}

// fundMovementAfter reports whether one row of the fund book strictly follows another in the order it
// is published: the instant first and the id among the rows of one instant.
func fundMovementAfter(previous, movement FundMovement) bool {
	if !previous.OccurredAt.Equal(movement.OccurredAt) {
		return previous.OccurredAt.Before(movement.OccurredAt)
	}
	return movement.ID > previous.ID
}
