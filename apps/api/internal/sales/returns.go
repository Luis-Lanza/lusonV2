package sales

// The return of a sale: the document that undoes one.
//
// A sale is history and never changes. What corrects it is a document of its own, stated once:
// a `cancelacion` is the whole sale coming back at once and a `devolucion` is part of it, and a
// sale may be returned in parts until nothing is left (S1, S15). Both state a mandatory motive,
// both carry the caller's operation key, and neither touches the sale it answers.
//
// The database owns every rule (080, 081): the branch that sold and its own cashier, the month,
// the sale issued before the sold units, the claim open on a unit, the quantity each line still
// holds, the price it was sold for, the money of the document against its own lines, one unit
// per returned battery, and a drawer that holds the cash. This file is the door that states one
// document in one transaction and translates each SQLSTATE into the domain error of that rule;
// a pre-check appears only where it produces a better message, and the database still decides.
//
// The money is computed here from the lines and the sale's own `unit_price` (S14, S18): a return
// never revalues what was sold and never takes an amount from the caller. The units are the
// sale's own, in ascending ordinal among those no return names yet (S6): the counter does not
// choose serials, because the serial is not the identity of a returned battery. The document is
// stated under an advisory lock of its operation key, so an uncertain retry answers the stored
// document instead of stating a second one (S16).

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"math"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"luson/api/internal/auth"
)

const (
	// MaxReason is the bound of the motive a return states: the same one to five hundred
	// characters the database checks, after trimming.
	MaxReason = 500
	// returnWindow is the month of S5: thirty running days from the sale, counted by the
	// server and never by the screen.
	returnWindow = 30 * 24 * time.Hour
)

// operationKeyPattern is the shape the database states for an operation key, so a key that
// could never be stored never reaches a statement.
var operationKeyPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{16,128}$`)

// ValidOperationKey reports whether the caller's key has the shape of 080: sixteen to a hundred
// and twenty-eight characters of letters, digits, dash and underscore.
func ValidOperationKey(key string) bool { return operationKeyPattern.MatchString(key) }

// CanonicalReason returns the motive of a return trimmed, and refuses one outside the frozen
// bounds. A return states why the money left, so an absent motive is never admitted.
func CanonicalReason(reason string) (string, bool) {
	trimmed := strings.TrimSpace(reason)
	if !boundedText(trimmed, 1, MaxReason) {
		return "", false
	}
	return trimmed, true
}

// ReturnKind is one of the two words the counter has for a sale coming back (S1): the whole
// sale at once, or part of it.
type ReturnKind string

const (
	// ReturnCancellation is the whole sale coming back at once. It is the sale's only return.
	ReturnCancellation ReturnKind = "cancelacion"
	// ReturnPartial is part of a sale coming back. A sale admits successive partial returns
	// until nothing is left (S15).
	ReturnPartial ReturnKind = "devolucion"
)

// Valid reports whether the kind is one the document admits.
func (k ReturnKind) Valid() bool { return k == ReturnCancellation || k == ReturnPartial }

// ReturnLineInput is one line the counter asks to bring back: the variant and how many units of
// it. The price is never stated by the caller: it is the price the sale was sold for (S14).
type ReturnLineInput struct {
	VariantID int64
	Quantity  int64
}

// ReturnInput is one partial return the counter states: the motive, the caller's operation key
// and the lines that come back. A cancellation states no lines of its own.
type ReturnInput struct {
	OperationKey string
	Reason       string
	Lines        []ReturnLineInput
}

// ReturnUnit is one physical battery a document brings back: the ordinal the sale gave it and
// the serial the seller read at the counter, read back from the sale and never from a caller.
type ReturnUnit struct {
	Ordinal      int
	SerialNumber SerialNumber
}

// ReturnLine is one persisted line of a return: the variant, how many units come back, the price
// of the sale, the exact subtotal of the line and the units that came back with it.
type ReturnLine struct {
	VariantID int64
	Quantity  int64
	UnitPrice Money
	Subtotal  Money
	Units     []ReturnUnit
}

// Return is one persisted return document. The branch, the actor and the money are the
// database's own reading of the document it stored, and the units are the sale's own.
type Return struct {
	ID                 int64
	SaleID             int64
	BranchLocationID   int64
	Kind               ReturnKind
	Amount             Money
	Reason             string
	CreatedByAccountID int64
	CreatedAt          time.Time
	Lines              []ReturnLine
}

// ReturnStatusLine is what one line of a sale already returned and what it still holds, so the
// detail of the sale (T3) and the modal of the return (T4) read one answer instead of deriving
// it twice.
type ReturnStatusLine struct {
	VariantID int64
	Sold      int64
	Returned  int64
	Remaining int64
}

// ReturnStatusUnit is one sold battery of the sale: the ordinal the sale gave it, the serial the
// seller read, and whether a return already named it -- the fact that frees the serial and kills
// its warranty (S6).
type ReturnStatusUnit struct {
	VariantID    int64
	Ordinal      int
	SerialNumber SerialNumber
	Returned     bool
}

// ReturnStatus is what a sale already returned and what is left, per line and per unit, together
// with the month the return lives in. ReturnedAmount is the database's own text: the canonical
// zero "0.00" while nothing came back, because zero is not an amount of this domain.
type ReturnStatus struct {
	SaleID           int64
	BranchLocationID int64
	SoldAt           time.Time
	Deadline         time.Time
	Expired          bool
	ReturnedAmount   Money
	FullyReturned    bool
	Lines            []ReturnStatusLine
	Units            []ReturnStatusUnit
}

// returnLock serializes one operation key, so an identical concurrent submission resolves to a
// replay instead of a unique violation. Transaction scoped: the database releases it on commit,
// rollback or disconnect. It is the same shape the reverse of a purchase takes for the same
// problem.
func returnLock(key string) int64 {
	digest := sha256.Sum256([]byte("luson.sale-return/retry/v1:" + key))
	return int64(binary.BigEndian.Uint64(digest[:8]))
}

// Cancel states the whole sale coming back at once (S1, S2). The caller states the operation key
// and the motive and never the lines: a cancellation is the sale, so its lines, its quantities,
// its prices and its units are the sale's own.
//
// A cancellation is the sale's first and only answer, so a sale that already has a return is
// refused before anything is written, and the refusal says why; the database states the same
// rule with LV023. Everything the document moves -- the stock, the money of the drawer and the
// serials of the returned units -- is stated in one transaction.
func (s *Store) Cancel(ctx context.Context, actor auth.Identity, saleID int64, operationKey, reason string) (Return, error) {
	if ctx == nil || s == nil || s.pool == nil {
		return Return{}, ErrUnavailable
	}
	if !branchClerk(actor) {
		return Return{}, ErrForbidden
	}
	motive, valid := CanonicalReason(reason)
	if !ValidOperationKey(operationKey) || !valid {
		return Return{}, ErrInvalid
	}
	return s.stateReturn(ctx, actor, saleID, ReturnCancellation, operationKey, motive, nil)
}

// Return states one partial return of a sale (S1, S2). The caller states the motive, the
// operation key and the lines that come back; the price of every line is the price the sale was
// sold for and the money of the document is computed here from those lines (S14, S18).
//
// The units are not chosen by the counter (S6): the store states the sale's own units of every
// line, in ascending ordinal among those no return names yet, because the unit rows are what put
// the battery back on the shelf, free its serial and cancel its warranty.
func (s *Store) Return(ctx context.Context, actor auth.Identity, saleID int64, input ReturnInput) (Return, error) {
	if ctx == nil || s == nil || s.pool == nil {
		return Return{}, ErrUnavailable
	}
	if !branchClerk(actor) {
		return Return{}, ErrForbidden
	}
	motive, valid := CanonicalReason(input.Reason)
	if !ValidOperationKey(input.OperationKey) || !valid {
		return Return{}, ErrInvalid
	}
	asked, admitted := canonicalReturnLines(input.Lines)
	if !admitted {
		return Return{}, ErrInvalid
	}
	return s.stateReturn(ctx, actor, saleID, ReturnPartial, input.OperationKey, motive, asked)
}

// canonicalReturnLines admits the lines of a partial return: one to MaxLines distinct variants,
// each with one to MaxQuantity units, sorted ascending by variant, which is also the order the
// document is written and read in. The caller's slice is never modified.
func canonicalReturnLines(input []ReturnLineInput) ([]ReturnLineInput, bool) {
	if len(input) < 1 || len(input) > MaxLines {
		return nil, false
	}
	seen := make(map[int64]bool, len(input))
	lines := make([]ReturnLineInput, 0, len(input))
	for _, line := range input {
		if line.VariantID < 1 || line.VariantID > math.MaxInt32 || seen[line.VariantID] ||
			line.Quantity < 1 || line.Quantity > MaxQuantity {
			return nil, false
		}
		seen[line.VariantID] = true
		lines = append(lines, ReturnLineInput{VariantID: line.VariantID, Quantity: line.Quantity})
	}
	sort.Slice(lines, func(i, j int) bool { return lines[i].VariantID < lines[j].VariantID })
	return lines, true
}

// stateReturn states one return document in one transaction: the replay of its operation key,
// the cancellation that is the only return of its sale, the header, every line, every unit and
// the commit that makes the deferred triggers state the whole document. Nothing is written
// outside it, so a refused line leaves the stock, the till and the document unwritten.
func (s *Store) stateReturn(ctx context.Context, actor auth.Identity, saleID int64, kind ReturnKind,
	operationKey, reason string, asked []ReturnLineInput) (Return, error) {
	// Only a positive document id reaches the database; an aliased or impossible one stays not
	// found exactly like an unknown sale.
	if saleID < 1 {
		return Return{}, ErrNotFound
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return Return{}, fail(ctx)
	}
	defer func() {
		cleanup, done := context.WithTimeout(context.Background(), 5*time.Second)
		defer done()
		_ = tx.Rollback(cleanup)
	}()
	// The key is serialized before it is read, so two identical submissions cannot both state a
	// document and the second one answers the first one's instead of colliding on the index.
	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock($1)", returnLock(operationKey)); err != nil {
		return Return{}, fail(ctx)
	}
	branch, err := resolveBranch(ctx, tx, actor)
	if err != nil {
		return Return{}, err
	}
	// An operation key that already exists is answered, never repeated. The same key with
	// another target, another motive or another set of lines is a conflict, never a second
	// document (S16).
	existingID, err := reservedReturn(ctx, tx, operationKey)
	if err != nil {
		return Return{}, err
	}
	if existingID != 0 {
		stored, err := loadReturn(ctx, tx, existingID)
		if err != nil {
			return Return{}, err
		}
		if !sameReturn(stored, branch, saleID, kind, reason, asked) {
			return Return{}, ErrRetryConflict
		}
		if err := tx.Commit(ctx); err != nil {
			return Return{}, fail(ctx)
		}
		return stored, nil
	}
	// A cancellation is the whole sale coming back at once, so it is the sale's first and only
	// answer: a sale that already has a return is refused here, before a row is written, and the
	// database states the same rule as LV023.
	if kind == ReturnCancellation {
		var returns int64
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM sale_returns WHERE sale_id=$1`, saleID).Scan(&returns); err != nil {
			return Return{}, fail(ctx)
		}
		if returns > 0 {
			return Return{}, ErrCancellationOnly
		}
	}
	sold, err := loadReturnable(ctx, tx, saleID)
	if err != nil {
		return Return{}, err
	}
	stated, err := statedReturn(kind, sold, asked)
	if err != nil {
		return Return{}, err
	}
	var id int64
	// The amount is the money of the lines, computed here and compared by the deferred trigger of
	// the document at commit; the branch and the actor are the session's own, never the caller's.
	if err := tx.QueryRow(ctx, `INSERT INTO sale_returns(
  operation_key,sale_id,branch_location_id,kind,amount,reason,created_by_account_id)
 VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
		operationKey, saleID, branch, string(kind), string(stated.total), reason,
		int64(actor.AccountID)).Scan(&id); err != nil {
		return Return{}, mapReturnFailure(ctx, err)
	}
	for _, line := range stated.lines {
		// The price is the sale's own and the stock comes back at this very insert, so a line the
		// database refuses never touched a shelf.
		if _, err := tx.Exec(ctx, `INSERT INTO sale_return_lines(
  return_id,sale_id,variant_id,quantity,unit_price)
 VALUES($1,$2,$3,$4,$5)`, id, saleID, int32(line.VariantID), line.Quantity,
			string(line.UnitPrice)); err != nil {
			return Return{}, mapReturnLineFailure(ctx, err, line.VariantID)
		}
		// One row per returned battery: the unit is what frees the serial and cancels the
		// warranty, and a product line carries none.
		for _, unit := range line.Units {
			if _, err := tx.Exec(ctx, `INSERT INTO sale_return_units(
  return_id,sale_id,variant_id,unit_ordinal)
 VALUES($1,$2,$3,$4)`, id, saleID, int32(line.VariantID), int32(unit.Ordinal)); err != nil {
				return Return{}, mapReturnUnitFailure(ctx, err, unit.SerialNumber)
			}
		}
	}
	document, err := loadReturn(ctx, tx, id)
	if err != nil {
		return Return{}, err
	}
	// The document is judged whole here, by the deferred triggers of 080: the money of its lines,
	// the units of every battery line, and the cancellation that leaves no line standing.
	if err := tx.Commit(ctx); err != nil {
		return Return{}, mapReturnFailure(ctx, err)
	}
	return document, nil
}

// reservedReturn reads the document already persisted under one operation key, if any. A key
// never repeats across documents, so at most one row is answered, and the caller compares the
// document instead of trusting the key alone.
func reservedReturn(ctx context.Context, q querier, key string) (int64, error) {
	var id int64
	err := q.QueryRow(ctx, "SELECT id FROM sale_returns WHERE operation_key=$1", key).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, nil
	}
	if err != nil {
		return 0, fail(ctx)
	}
	return id, nil
}

// sameReturn reports whether a stored document is the one the caller asked for again: the same
// sale, the same branch, the same kind and the same canonical motive and, for a partial return,
// the same lines. A cancellation states no lines of its own because it states the whole sale, so
// its key is compared without them; the sale is immutable, so the lines of the stored document
// are the sale's.
func sameReturn(document Return, branch int16, saleID int64, kind ReturnKind, reason string,
	asked []ReturnLineInput) bool {
	if document.SaleID != saleID || document.BranchLocationID != int64(branch) ||
		document.Kind != kind || document.Reason != reason {
		return false
	}
	if kind == ReturnCancellation {
		return true
	}
	if len(document.Lines) != len(asked) {
		return false
	}
	for i, line := range document.Lines {
		if line.VariantID != asked[i].VariantID || line.Quantity != asked[i].Quantity {
			return false
		}
	}
	return true
}

// returnableLine is one line of the sale as the door reads it: what it sold, at which price, what
// already came back and the units no return named yet, in ordinal order inside the line.
type returnableLine struct {
	variantID int64
	quantity  int64
	unitPrice Money
	returned  int64
	units     []ReturnUnit
}

// returnable is one sale as the door reads it: the branch that sold it, its own clock and its
// lines. The clock is the sale's, and the month of the return is counted against it.
type returnable struct {
	branch int16
	soldAt time.Time
	lines  []returnableLine
}

// loadReturnable reads the sale a return answers: its branch, its own clock, every line at the
// price it was sold for and with what it still holds, and the units no return named yet in
// ordinal order. The units are the sale's own rows, never a caller's choice: two batteries of one
// line are interchangeable and the ordinal is the whole identity a return needs.
func loadReturnable(ctx context.Context, q querier, saleID int64) (returnable, error) {
	var sold returnable
	err := q.QueryRow(ctx, `SELECT s.branch_location_id,s.created_at FROM sales s WHERE s.id=$1`,
		saleID).Scan(&sold.branch, &sold.soldAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return returnable{}, ErrNotFound
	}
	if err != nil {
		return returnable{}, fail(ctx)
	}
	rows, err := q.Query(ctx, `SELECT l.variant_id,l.quantity,l.unit_price::text,
  coalesce((SELECT sum(returned.quantity) FROM sale_return_lines returned
             WHERE returned.sale_id=l.sale_id AND returned.variant_id=l.variant_id),0)
 FROM sale_lines l WHERE l.sale_id=$1 ORDER BY l.variant_id`, saleID)
	if err != nil {
		return returnable{}, fail(ctx)
	}
	defer rows.Close()
	for rows.Next() {
		var line returnableLine
		var price string
		if rows.Scan(&line.variantID, &line.quantity, &price, &line.returned) != nil {
			return returnable{}, fail(ctx)
		}
		line.unitPrice = Money(price)
		// A line outside the shape this domain writes means the ledger is not the one this
		// contract read, so the door fails closed instead of stating a document from it.
		if line.unitPrice.String() != price || line.variantID < 1 ||
			line.variantID > math.MaxInt32 || line.quantity < 1 || line.quantity > MaxQuantity ||
			line.returned < 0 || line.returned > line.quantity ||
			(len(sold.lines) > 0 && line.variantID <= sold.lines[len(sold.lines)-1].variantID) {
			return returnable{}, ErrUnavailable
		}
		sold.lines = append(sold.lines, line)
		if len(sold.lines) > MaxLines {
			return returnable{}, ErrUnavailable
		}
	}
	rows.Close()
	if rows.Err() != nil {
		return returnable{}, fail(ctx)
	}
	units, err := q.Query(ctx, `SELECT u.variant_id,u.unit_ordinal,u.serial_number
 FROM sale_units u
 WHERE u.sale_id=$1 AND NOT EXISTS (
   SELECT 1 FROM sale_return_units returned
    WHERE returned.sale_id=u.sale_id AND returned.variant_id=u.variant_id
      AND returned.unit_ordinal=u.unit_ordinal)
 ORDER BY u.variant_id,u.unit_ordinal`, saleID)
	if err != nil {
		return returnable{}, fail(ctx)
	}
	defer units.Close()
	position := 0
	var ordinal, previous int64
	for units.Next() {
		var variantID, stored int64
		var serial string
		if units.Scan(&variantID, &stored, &serial) != nil {
			return returnable{}, fail(ctx)
		}
		for position < len(sold.lines) && sold.lines[position].variantID < variantID {
			position++
		}
		if position >= len(sold.lines) || sold.lines[position].variantID != variantID {
			return returnable{}, ErrUnavailable
		}
		// The ordinals of one line are ascending and distinct, and the serial is the canonical
		// one the sale stored: anything else is not a unit this domain wrote.
		if variantID != previous {
			previous, ordinal = variantID, 0
		}
		serials, ok := CanonicalSerial(SerialNumber(serial))
		if !ok || serials != SerialNumber(serial) || stored < 1 || stored > MaxQuantity ||
			stored <= ordinal {
			return returnable{}, ErrUnavailable
		}
		ordinal = stored
		line := &sold.lines[position]
		line.units = append(line.units, ReturnUnit{Ordinal: int(stored), SerialNumber: serials})
		if len(line.units) > MaxUnits {
			return returnable{}, ErrUnavailable
		}
	}
	if units.Err() != nil {
		return returnable{}, fail(ctx)
	}
	return sold, nil
}

// stated is the document the store is about to write: the lines it states and the money those
// lines are worth, which is what the deferred trigger of the header compares.
type stated struct {
	lines []ReturnLine
	total Money
}

// statedReturn derives the document from the sale and the caller's request. A cancellation states
// every line of the sale up to what it still holds; a partial return states the lines the caller
// asked for, at the price the sale was sold for (S14). Every line brings back the sale's own units
// in ascending ordinal among those no return names yet (S6), and the money is computed in integer
// cents from the lines and never taken from the caller (S18).
func statedReturn(kind ReturnKind, sold returnable, asked []ReturnLineInput) (stated, error) {
	// A sale of this domain always carries at least one line (LV006), so a sale without one is
	// not a document this contract read and nothing is stated from it.
	if len(sold.lines) == 0 {
		return stated{}, ErrUnavailable
	}
	var document stated
	byVariant := make(map[int64]int, len(sold.lines))
	for i, line := range sold.lines {
		byVariant[line.variantID] = i
	}
	if kind == ReturnCancellation {
		for _, line := range sold.lines {
			if remaining := line.quantity - line.returned; remaining > 0 {
				document.lines = append(document.lines, statedLine(line, remaining))
			}
		}
	} else {
		for _, line := range asked {
			index, exists := byVariant[line.VariantID]
			if !exists {
				// A line that is not a line of the sale is the request's own refusal (LV022).
				return stated{}, ErrInvalid
			}
			// What the sale still holds is the database's rule (LV025) and this pre-check only
			// states it before the document asks the till for money it may not have: a return of
			// units that never existed must read as what it is and not as a shortage of the
			// drawer. The line is still stated below if the database disagrees.
			if held := sold.lines[index]; line.Quantity > held.quantity-held.returned {
				return stated{}, &ReturnExceeds{VariantID: line.VariantID}
			}
			document.lines = append(document.lines, statedLine(sold.lines[index], line.Quantity))
		}
	}
	// A cancellation whose sale holds nothing left is the sale that already came back whole: it is
	// the same refusal the same rule answers before anything is written.
	if len(document.lines) == 0 {
		return stated{}, ErrCancellationOnly
	}
	// The money is the exact sum of the lines in integer cents, so nothing is ever rounded; the
	// database states the same number again at commit (S18).
	var cents int64
	for i := range document.lines {
		line := &document.lines[i]
		subtotal, err := LineTotal(line.UnitPrice, line.Quantity)
		if err != nil {
			return stated{}, err
		}
		line.Subtotal = subtotal
		part, ok := centsOf(subtotal)
		if !ok || cents > maxCents-part {
			return stated{}, ErrInvalid
		}
		cents += part
	}
	total, err := moneyFromCents(cents)
	if err != nil {
		return stated{}, err
	}
	document.total = total
	return document, nil
}

// statedLine is one line of the document with the units it brings back: the sale's own, in
// ascending ordinal, up to the quantity it states. A line that holds fewer units than it states
// is left as the sale states it, so the deferred unit rule of the document refuses it instead of
// this door inventing a battery.
func statedLine(line returnableLine, quantity int64) ReturnLine {
	taken := quantity
	if int64(len(line.units)) < taken {
		taken = int64(len(line.units))
	}
	units := make([]ReturnUnit, 0, taken)
	for _, unit := range line.units[:int(taken)] {
		units = append(units, ReturnUnit{Ordinal: unit.Ordinal, SerialNumber: unit.SerialNumber})
	}
	return ReturnLine{VariantID: line.variantID, Quantity: quantity, UnitPrice: line.unitPrice,
		Units: units}
}

// loadReturn reads one persisted return document with its lines and the units it brought back,
// exactly as the database stored them. It is the answer of every path, so a replay and a fresh
// document are legible in the same shape.
func loadReturn(ctx context.Context, q querier, id int64) (Return, error) {
	var document Return
	var kind, amount string
	err := q.QueryRow(ctx, `SELECT r.id,r.sale_id,r.branch_location_id,r.kind,r.amount::text,
  r.reason,r.created_by_account_id,r.created_at FROM sale_returns r WHERE r.id=$1`, id).Scan(
		&document.ID, &document.SaleID, &document.BranchLocationID, &kind, &amount,
		&document.Reason, &document.CreatedByAccountID, &document.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return Return{}, ErrNotFound
	}
	if err != nil {
		return Return{}, fail(ctx)
	}
	document.Kind = ReturnKind(kind)
	document.Amount = Money(amount)
	// A stored document outside the shape this contract writes is not described: the read fails
	// closed instead of publishing a return nobody could have stated.
	if !document.Kind.Valid() || document.Amount.String() != amount ||
		document.BranchLocationID <= warehouseLocationID || document.SaleID < 1 ||
		document.CreatedByAccountID < 1 || document.CreatedAt.IsZero() || document.Reason == "" {
		return Return{}, ErrUnavailable
	}
	rows, err := q.Query(ctx, `SELECT l.variant_id,l.quantity,l.unit_price::text
 FROM sale_return_lines l WHERE l.return_id=$1 ORDER BY l.variant_id`, id)
	if err != nil {
		return Return{}, fail(ctx)
	}
	defer rows.Close()
	for rows.Next() {
		var line ReturnLine
		var price string
		if rows.Scan(&line.VariantID, &line.Quantity, &price) != nil {
			return Return{}, fail(ctx)
		}
		line.UnitPrice = Money(price)
		if line.UnitPrice.String() != price || line.VariantID < 1 ||
			line.VariantID > math.MaxInt32 || line.Quantity < 1 || line.Quantity > MaxQuantity ||
			(len(document.Lines) > 0 && line.VariantID <= document.Lines[len(document.Lines)-1].VariantID) {
			return Return{}, ErrUnavailable
		}
		document.Lines = append(document.Lines, line)
		if len(document.Lines) > MaxLines {
			return Return{}, ErrUnavailable
		}
	}
	rows.Close()
	if rows.Err() != nil {
		return Return{}, fail(ctx)
	}
	if len(document.Lines) == 0 {
		return Return{}, ErrUnavailable
	}
	units, err := q.Query(ctx, `SELECT returned.variant_id,returned.unit_ordinal,sold.serial_number
 FROM sale_return_units returned
 JOIN sale_units sold ON sold.sale_id=returned.sale_id AND sold.variant_id=returned.variant_id
  AND sold.unit_ordinal=returned.unit_ordinal
 WHERE returned.return_id=$1 ORDER BY returned.variant_id,returned.unit_ordinal`, id)
	if err != nil {
		return Return{}, fail(ctx)
	}
	defer units.Close()
	position := 0
	for units.Next() {
		var variantID, ordinal int64
		var serial string
		if units.Scan(&variantID, &ordinal, &serial) != nil {
			return Return{}, fail(ctx)
		}
		for position < len(document.Lines) && document.Lines[position].VariantID < variantID {
			position++
		}
		serials, ok := CanonicalSerial(SerialNumber(serial))
		if position >= len(document.Lines) || document.Lines[position].VariantID != variantID ||
			ordinal < 1 || ordinal > MaxQuantity || !ok || serials != SerialNumber(serial) {
			return Return{}, ErrUnavailable
		}
		line := &document.Lines[position]
		line.Units = append(line.Units, ReturnUnit{Ordinal: int(ordinal), SerialNumber: serials})
		if len(line.Units) > int(line.Quantity) {
			return Return{}, ErrUnavailable
		}
	}
	if units.Err() != nil {
		return Return{}, fail(ctx)
	}
	// The document states the money of its lines, and every line states its own subtotal, which
	// the header is compared against here so the answer never describes a return the database
	// would have refused (S18).
	var cents int64
	for i := range document.Lines {
		line := &document.Lines[i]
		subtotal, err := LineTotal(line.UnitPrice, line.Quantity)
		if err != nil {
			return Return{}, ErrUnavailable
		}
		part, ok := centsOf(subtotal)
		if !ok || cents > maxCents-part {
			return Return{}, ErrUnavailable
		}
		line.Subtotal = subtotal
		cents += part
	}
	if total, err := moneyFromCents(cents); err != nil || total != document.Amount {
		return Return{}, ErrUnavailable
	}
	return document, nil
}

// Status reads what one sale of the actor's own branch already returned and what is left, per
// line and per unit, together with the month the return lives in. It is the read model the
// detail of the sale and the modal of the return publish; a sale of another branch is not found,
// exactly like its detail.
func (s *Store) Status(ctx context.Context, actor auth.Identity, saleID int64) (ReturnStatus, error) {
	if ctx == nil || s == nil || s.pool == nil {
		return ReturnStatus{}, ErrUnavailable
	}
	if !branchClerk(actor) {
		return ReturnStatus{}, ErrForbidden
	}
	if saleID < 1 {
		return ReturnStatus{}, ErrNotFound
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	branch, err := resolveBranch(ctx, s.pool, actor)
	if err != nil {
		return ReturnStatus{}, err
	}
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return ReturnStatus{}, fail(ctx)
	}
	defer func() {
		cleanup, done := context.WithTimeout(context.Background(), 5*time.Second)
		defer done()
		_ = tx.Rollback(cleanup)
	}()
	status := ReturnStatus{SaleID: saleID, BranchLocationID: int64(branch),
		Lines: []ReturnStatusLine{}, Units: []ReturnStatusUnit{}}
	err = tx.QueryRow(ctx, `SELECT s.created_at FROM sales s
 WHERE s.id=$1 AND s.branch_location_id=$2`, saleID, int64(branch)).Scan(&status.SoldAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return ReturnStatus{}, ErrNotFound
	}
	if err != nil {
		return ReturnStatus{}, fail(ctx)
	}
	// One statement for the money of the sale and one for its lines: the returned quantity of a
	// line is the database's own sum, never a second reading of the documents.
	var returned string
	if err := tx.QueryRow(ctx, `SELECT coalesce(sum(amount),0)::numeric(12,2)::text
 FROM sale_returns WHERE sale_id=$1`, saleID).Scan(&returned); err != nil {
		return ReturnStatus{}, fail(ctx)
	}
	status.ReturnedAmount = Money(returned)
	if returned != string(zeroAmount) && status.ReturnedAmount.String() != returned {
		return ReturnStatus{}, ErrUnavailable
	}
	rows, err := tx.Query(ctx, `SELECT l.variant_id,l.quantity,
  coalesce((SELECT sum(returned.quantity) FROM sale_return_lines returned
             WHERE returned.sale_id=l.sale_id AND returned.variant_id=l.variant_id),0)
 FROM sale_lines l WHERE l.sale_id=$1 ORDER BY l.variant_id`, saleID)
	if err != nil {
		return ReturnStatus{}, fail(ctx)
	}
	defer rows.Close()
	for rows.Next() {
		var line ReturnStatusLine
		if rows.Scan(&line.VariantID, &line.Sold, &line.Returned) != nil {
			return ReturnStatus{}, fail(ctx)
		}
		line.Remaining = line.Sold - line.Returned
		if line.VariantID < 1 || line.VariantID > math.MaxInt32 || line.Sold < 1 ||
			line.Sold > MaxQuantity || line.Returned < 0 || line.Returned > line.Sold ||
			(len(status.Lines) > 0 && line.VariantID <= status.Lines[len(status.Lines)-1].VariantID) {
			return ReturnStatus{}, ErrUnavailable
		}
		status.Lines = append(status.Lines, line)
		if len(status.Lines) > MaxLines {
			return ReturnStatus{}, ErrUnavailable
		}
	}
	rows.Close()
	if rows.Err() != nil {
		return ReturnStatus{}, fail(ctx)
	}
	if len(status.Lines) == 0 {
		return ReturnStatus{}, ErrUnavailable
	}
	units, err := tx.Query(ctx, `SELECT u.variant_id,u.unit_ordinal,u.serial_number,
  EXISTS(SELECT 1 FROM sale_return_units returned
          WHERE returned.sale_id=u.sale_id AND returned.variant_id=u.variant_id
            AND returned.unit_ordinal=u.unit_ordinal)
 FROM sale_units u WHERE u.sale_id=$1 ORDER BY u.variant_id,u.unit_ordinal`, saleID)
	if err != nil {
		return ReturnStatus{}, fail(ctx)
	}
	defer units.Close()
	position, ordinal := 0, int64(0)
	for units.Next() {
		var unit ReturnStatusUnit
		var variantID, stored int64
		var serial string
		if units.Scan(&variantID, &stored, &serial, &unit.Returned) != nil {
			return ReturnStatus{}, fail(ctx)
		}
		for position < len(status.Lines) && status.Lines[position].VariantID < variantID {
			position++
			ordinal = 0
		}
		serials, ok := CanonicalSerial(SerialNumber(serial))
		if position >= len(status.Lines) || status.Lines[position].VariantID != variantID ||
			stored < 1 || stored <= ordinal || stored > MaxQuantity || !ok ||
			serials != SerialNumber(serial) {
			return ReturnStatus{}, ErrUnavailable
		}
		ordinal = stored
		unit.VariantID = variantID
		unit.Ordinal = int(stored)
		unit.SerialNumber = serials
		status.Units = append(status.Units, unit)
		if len(status.Units) > MaxUnits {
			return ReturnStatus{}, ErrUnavailable
		}
	}
	units.Close()
	if units.Err() != nil {
		return ReturnStatus{}, fail(ctx)
	}
	// The month is the server's own answer: thirty running days from the sale, and the screen
	// neither computes it nor decides it (S5).
	status.Deadline = status.SoldAt.Add(returnWindow)
	status.Expired = time.Now().After(status.Deadline)
	status.FullyReturned = true
	for _, line := range status.Lines {
		if line.Remaining > 0 {
			status.FullyReturned = false
		}
	}
	if tx.Commit(ctx) != nil {
		return ReturnStatus{}, fail(ctx)
	}
	return status, nil
}

// mapReturnFailure publishes the database's own decision about a return document and nothing
// else: SQLSTATE is the only trusted evidence, cancellation keeps its semantics, and every
// refusal keeps its own error so the boundary never collapses two of them into one code. A code
// this store already derived before writing means the ledger is not what this domain wrote, so it
// fails closed instead of being published as the request's fault.
func mapReturnFailure(ctx context.Context, err error) error {
	if err == nil {
		return nil
	}
	if ctxErr := ctx.Err(); ctxErr != nil {
		return ctxErr
	}
	var pg *pgconn.PgError
	if errors.As(err, &pg) {
		switch pg.Code {
		// LC001: the freeze of 035. The branch has an open account settlement, and the return is
		// refused before a row of it is written; the cashier acts on it by closing the settlement,
		// so it is the same frozen-branch refusal the rest of this package publishes.
		case "LC001":
			return ErrBranchFrozen
		// LC032: the bound of the drawer (060). The return spends money the till does not hold,
		// and it is no exception to the rule of the period (S19).
		case "LC032":
			return ErrDrawerInsufficient
		// LV020: the account or the sale the document answers does not exist. The store reads the
		// sale before writing, so this is the not-found class of every other read.
		case "LV020":
			return ErrNotFound
		// LV021: the sale belongs to another branch, or the account is not the branch's own
		// cashier. Only the branch that sold returns, and only its own till signs (S4).
		case "LV021":
			return ErrOtherBranch
		// LV023: a cancellation is the only return of its sale, and it returns every line of it
		// (S1). The store derives the same rule before touching anything.
		case "LV023":
			return ErrCancellationOnly
		// LV024: the month of the sale, thirty running days decided by the server (S5).
		case "LV024":
			return ErrReturnWindow
		// LV025: the line asks for more units than the sale still holds (S15). The refusal names
		// the line the store was writing, because the database states the remainder and not the
		// variant.
		case "LV025":
			return &ReturnExceeds{}
		// LV026: the battery is in custody for an open warranty claim (S7). The database names the
		// serial it refused, so the refusal names the battery.
		case "LV026":
			return &UnitClaimed{Serial: SerialNumber(pg.Detail)}
		// LV027: a sale issued before the sold units has no unit to put back on a shelf (S11).
		case "LV027":
			return ErrPreUnitsSale
		// LV028: a return states the price the sale was sold for, never today's price (S14).
		case "LV028":
			return ErrReturnPrice
		// LV030: the deferred money of the document is the money of its lines (S18).
		case "LV030":
			return ErrReturnTotal
		// LV031: the deferred unit rule, one unit per returned battery and none per product (S6).
		case "LV031":
			return ErrReturnUnits
		// LV032: one physical unit comes back once (S6). The guard states no serial, so the
		// insertion names the unit it was writing.
		case "LV032":
			return &UnitAlreadyReturned{}
		// LV022, LV029 and LV033 restate invariants this store already stated before writing: a
		// sale with lines, a line of that sale, a balance row of the branch, the provenance of the
		// movement of the till. Reaching one means the ledger is not what this contract wrote.
		case "LV022", "LV029", "LV033":
			return ErrUnavailable
		// A unique violation of the operation key is the same replay resolved by a concurrent
		// writer that the advisory lock did not see; the unit index is the unit that came back
		// twice. Any other unique violation stays unmapped.
		case "23505":
			switch pg.ConstraintName {
			case "sale_returns_operation_key_key":
				return ErrRetryConflict
			case "sale_return_units_once":
				return &UnitAlreadyReturned{}
			}
		// A refused amount or a refused document shape is the same public refusal, because the
		// database decides it.
		case "23503", "23514", "22003":
			return ErrInvalid
		}
	}
	return ErrUnavailable
}

// mapReturnLineFailure publishes the refusal of one line insert and names the line it was
// writing, because the database's own detail states the remainder and never the variant.
func mapReturnLineFailure(ctx context.Context, err error, variantID int64) error {
	mapped := mapReturnFailure(ctx, err)
	var exceeded *ReturnExceeds
	if errors.As(mapped, &exceeded) && exceeded.VariantID < 1 {
		exceeded.VariantID = variantID
	}
	return mapped
}

// mapReturnUnitFailure publishes the refusal of one unit insert and names the unit it was
// writing: the claim's refusal already carries the serial in its own detail, and the "a unit
// comes back once" guard states none.
func mapReturnUnitFailure(ctx context.Context, err error, serial SerialNumber) error {
	mapped := mapReturnFailure(ctx, err)
	var claimed *UnitClaimed
	if errors.As(mapped, &claimed) && claimed.Serial == "" {
		claimed.Serial = serial
	}
	var returned *UnitAlreadyReturned
	if errors.As(mapped, &returned) && returned.Serial == "" {
		returned.Serial = serial
	}
	return mapped
}
