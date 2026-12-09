package wholesale

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"luson/api/internal/auth"
)

const (
	// writeTimeout bounds one mutation well below the HTTP write timeout.
	writeTimeout = 10 * time.Second
	// readTimeout bounds one read the same way.
	readTimeout = 10 * time.Second
)

// beginWrite opens the transaction one mutation owns.
func (s *Store) beginWrite(ctx context.Context) (pgx.Tx, error) {
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return nil, fail(ctx)
	}
	return tx, nil
}

// rollback releases the transaction even when the request was cancelled, so a failure
// never leaves the connection holding locks.
func rollback(tx pgx.Tx) {
	cleanup, done := context.WithTimeout(context.Background(), 5*time.Second)
	defer done()
	_ = tx.Rollback(cleanup)
}

// snapshot opens the read-only, repeatable-read transaction one page read owns, so the
// count and the page answer the same question.
func (s *Store) snapshot(ctx context.Context) (pgx.Tx, error) {
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return nil, fail(ctx)
	}
	return tx, nil
}

// Create writes one business. The database allocates the identity and the writing account
// is the session identity, never a value from the request. The answered record is read
// back from the written row and its balance from the database's own view, so nothing is
// assembled from the input.
func (s *Store) Create(ctx context.Context, actor auth.Identity, in CreateInput) (Business, error) {
	if ctx == nil || s == nil || s.pool == nil {
		return Business{}, ErrUnavailable
	}
	if !WarehouseAdmin(actor) {
		return Business{}, ErrForbidden
	}
	canonical, err := CanonicalCreate(in)
	if err != nil {
		return Business{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, writeTimeout)
	defer cancel()
	tx, err := s.beginWrite(ctx)
	if err != nil {
		return Business{}, err
	}
	defer rollback(tx)
	if err = checkAssignment(ctx, tx, actor); err != nil {
		return Business{}, err
	}
	var id int64
	if err = tx.QueryRow(ctx, `INSERT INTO businesses(name,phone,document,address,created_by_account_id)
 VALUES($1,$2,$3,$4,$5) RETURNING id`,
		canonical.Name, canonical.Phone, canonical.Document, canonical.Address,
		int64(actor.AccountID)).Scan(&id); err != nil {
		return Business{}, writeError(ctx, err)
	}
	business, err := readBusiness(ctx, tx, id)
	if err != nil {
		return Business{}, err
	}
	if err = tx.Commit(ctx); err != nil {
		return Business{}, fail(ctx)
	}
	return business, nil
}

// Edit replaces the fields one edit states and leaves the rest exactly as they were. A
// retired business has left the editable list, so it is answered exactly like an unknown
// one and the record guard never has to refuse a half-written state. The row is read
// FOR UPDATE first, so two edits are ordered and the read-back is the row that was
// written.
func (s *Store) Edit(ctx context.Context, actor auth.Identity, id int64, in EditInput) (Business, error) {
	if ctx == nil || s == nil || s.pool == nil {
		return Business{}, ErrUnavailable
	}
	if !WarehouseAdmin(actor) {
		return Business{}, ErrForbidden
	}
	if id < 1 {
		return Business{}, ErrInvalid
	}
	canonical, err := CanonicalEdit(in)
	if err != nil {
		return Business{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, writeTimeout)
	defer cancel()
	tx, err := s.beginWrite(ctx)
	if err != nil {
		return Business{}, err
	}
	defer rollback(tx)
	if err = checkAssignment(ctx, tx, actor); err != nil {
		return Business{}, err
	}
	retiredAt, err := lockBusiness(ctx, tx, id)
	if err != nil {
		return Business{}, err
	}
	if retiredAt != nil {
		return Business{}, ErrNotFound
	}
	// The stated fields are the only columns this statement writes; an absent field keeps
	// the value the row holds, and no column of this record is nullable.
	if _, err = tx.Exec(ctx, `UPDATE businesses SET
  name=coalesce($2,name),phone=coalesce($3,phone),
  document=coalesce($4,document),address=coalesce($5,address)
 WHERE id=$1`, id, fieldArg(canonical.Name), fieldArg(canonical.Phone),
		fieldArg(canonical.Document), fieldArg(canonical.Address)); err != nil {
		return Business{}, writeError(ctx, err)
	}
	business, err := readBusiness(ctx, tx, id)
	if err != nil {
		return Business{}, err
	}
	if err = tx.Commit(ctx); err != nil {
		return Business{}, fail(ctx)
	}
	return business, nil
}

// Retire retires a business one way: the row stays, marked with who retired it and when,
// because its sales keep naming it and its history is evidence. Retirement is refused
// while the business's balance is not zero, and the refusal names the identity and the
// balance the database's own view reports. A repeated retirement is a conflict, not a
// second success, because the retirement is an operating decision taken once.
func (s *Store) Retire(ctx context.Context, actor auth.Identity, id int64) (Business, error) {
	if ctx == nil || s == nil || s.pool == nil {
		return Business{}, ErrUnavailable
	}
	if !WarehouseAdmin(actor) {
		return Business{}, ErrForbidden
	}
	if id < 1 {
		return Business{}, ErrInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, writeTimeout)
	defer cancel()
	tx, err := s.beginWrite(ctx)
	if err != nil {
		return Business{}, err
	}
	defer rollback(tx)
	if err = checkAssignment(ctx, tx, actor); err != nil {
		return Business{}, err
	}
	// The business row stays locked for the rest of the transaction, so a sale being
	// issued at the same moment (which reads the same row FOR SHARE) is ordered against
	// this retirement and can never add debt to a business that is leaving.
	retiredAt, err := lockBusiness(ctx, tx, id)
	if err != nil {
		return Business{}, err
	}
	if retiredAt != nil {
		return Business{}, ErrConflict
	}
	balance, err := storedBalance(ctx, tx, id)
	if err != nil {
		return Business{}, err
	}
	if balance != "0.00" {
		return Business{}, &OutstandingBalance{BusinessID: id, Balance: balance}
	}
	if _, err = tx.Exec(ctx, `UPDATE businesses
 SET retired_at=now(),retired_by_account_id=$2 WHERE id=$1`,
		id, int64(actor.AccountID)); err != nil {
		return Business{}, retirementError(ctx, err)
	}
	business, err := readBusiness(ctx, tx, id)
	if err != nil {
		return Business{}, err
	}
	if err = tx.Commit(ctx); err != nil {
		return Business{}, fail(ctx)
	}
	return business, nil
}

// List reads one page of the book: the active businesses first by name and the retired
// ones last, each marked, and each with the balance the database's own view reports. One
// count and one page statement answer the same question, so the total is the database's
// own number and never a sum invented here.
func (s *Store) List(ctx context.Context, actor auth.Identity, q BusinessQuery) (BusinessPage, error) {
	if ctx == nil || s == nil || s.pool == nil {
		return BusinessPage{}, ErrUnavailable
	}
	if !WarehouseAdmin(actor) {
		return BusinessPage{}, ErrForbidden
	}
	// Every rejected page or filter stops here, before the first statement.
	if !ValidQuery(q) {
		return BusinessPage{}, ErrInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, readTimeout)
	defer cancel()
	if err := checkAssignment(ctx, s.pool, actor); err != nil {
		return BusinessPage{}, err
	}
	tx, err := s.snapshot(ctx)
	if err != nil {
		return BusinessPage{}, err
	}
	defer rollback(tx)
	result := BusinessPage{Page: q.Page, PageSize: q.PageSize, Businesses: []Business{}}
	pattern := literalPattern(q.Search)
	if tx.QueryRow(ctx, "SELECT count(*)"+businessFrom+businessFilter, pattern).Scan(&result.Total) != nil {
		return BusinessPage{}, fail(ctx)
	}
	rows, err := tx.Query(ctx, businessSelect+businessFilter+
		` ORDER BY (v.retired_at IS NOT NULL),lower(v.name),v.business_id LIMIT $2 OFFSET $3`,
		pattern, int64(q.PageSize), int64(q.Page-1)*int64(q.PageSize))
	if err != nil {
		return BusinessPage{}, fail(ctx)
	}
	for rows.Next() {
		business, err := scanBusiness(rows)
		if err != nil {
			rows.Close()
			return BusinessPage{}, err
		}
		result.Businesses = append(result.Businesses, business)
	}
	if rows.Err() != nil {
		rows.Close()
		return BusinessPage{}, fail(ctx)
	}
	rows.Close()
	if err = tx.Commit(ctx); err != nil {
		return BusinessPage{}, fail(ctx)
	}
	return result, nil
}

// businessFrom is the one source of a record of the book: the view carries the identity,
// the name, the retirement fact and the balance, and the table carries the three fields the
// view does not publish. The balance is the view's own money and is never summed here.
const businessFrom = ` FROM business_balances v
 JOIN businesses b ON b.id=v.business_id`

// businessSelect is one record of the book with the balance the database's own view
// reports for it.
const businessSelect = `SELECT v.business_id,v.name,b.phone,b.document,b.address,
  v.retired_at,v.balance::text` + businessFrom

// businessFilter is shared by the count and the page, so both answer the same question:
// the literal search over the record's own text. A retired business is never filtered
// out, because it keeps its record readable in the same listing.
const businessFilter = ` WHERE ($1='' OR v.name ILIKE $1 ESCAPE '\' OR b.phone ILIKE $1 ESCAPE '\'
  OR b.document ILIKE $1 ESCAPE '\' OR b.address ILIKE $1 ESCAPE '\')`

// readBusiness reads one record of the book, retired or not, with the balance the view
// reports for it.
func readBusiness(ctx context.Context, q querier, id int64) (Business, error) {
	rows, err := q.Query(ctx, businessSelect+" WHERE v.business_id=$1", id)
	if err != nil {
		return Business{}, fail(ctx)
	}
	defer rows.Close()
	if !rows.Next() {
		if rows.Err() != nil {
			return Business{}, fail(ctx)
		}
		return Business{}, ErrNotFound
	}
	business, err := scanBusiness(rows)
	if err != nil {
		return Business{}, err
	}
	rows.Close()
	return business, nil
}

// scanBusiness validates one persisted record and returns the shape this contract
// publishes. A row this contract could not publish is a store failure, never a business
// with an untrimmed name, an over-long field or a balance that is not money.
func scanBusiness(rows pgx.Rows) (Business, error) {
	var (
		id        int64
		name      string
		phone     string
		document  string
		address   string
		retiredAt *time.Time
		balance   string
	)
	if rows.Scan(&id, &name, &phone, &document, &address, &retiredAt, &balance) != nil {
		return Business{}, ErrUnavailable
	}
	return storedBusiness(id, name, phone, document, address, retiredAt, balance)
}

// storedBusiness validates the persisted record against the same bounds the write
// accepts, so a payload can never contradict the columns.
func storedBusiness(id int64, name, phone, document, address string, retiredAt *time.Time,
	balance string) (Business, error) {
	if id < 1 {
		return Business{}, ErrUnavailable
	}
	canonicalName, err := CanonicalName(name)
	if err != nil || canonicalName != name {
		return Business{}, ErrUnavailable
	}
	canonicalPhone, err := CanonicalPhone(phone)
	if err != nil || canonicalPhone != phone {
		return Business{}, ErrUnavailable
	}
	canonicalDocument, err := CanonicalDocument(document)
	if err != nil || canonicalDocument != document {
		return Business{}, ErrUnavailable
	}
	canonicalAddress, err := CanonicalAddress(address)
	if err != nil || canonicalAddress != address {
		return Business{}, ErrUnavailable
	}
	money, err := ParseMoney(balance)
	if err != nil || string(money) != balance {
		return Business{}, ErrUnavailable
	}
	business := Business{ID: id, Name: name, Phone: phone, Document: document, Address: address,
		Balance: money}
	if retiredAt != nil {
		if retiredAt.IsZero() {
			return Business{}, ErrUnavailable
		}
		business.Retired = true
		business.RetiredAt = retiredAt.UTC()
	}
	return business, nil
}

// lockBusiness reads and locks one record of the book for the rest of the transaction. It
// answers the retirement fact and ErrNotFound for an identity the book does not hold, so
// both write paths decide on the row they already hold instead of on a read that could
// have moved.
func lockBusiness(ctx context.Context, q querier, id int64) (*time.Time, error) {
	var retiredAt *time.Time
	err := q.QueryRow(ctx, "SELECT retired_at FROM businesses WHERE id=$1 FOR UPDATE", id).
		Scan(&retiredAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, fail(ctx)
	}
	return retiredAt, nil
}

// storedBalance reads the balance of one business from the database's own view, which is
// the one place the money of this vertical is derived.
func storedBalance(ctx context.Context, q querier, id int64) (Money, error) {
	var text string
	err := q.QueryRow(ctx, "SELECT balance::text FROM business_balances WHERE business_id=$1", id).
		Scan(&text)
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

// fieldArg turns a field an edit states into a parameter, so an absent field is a NULL
// the statement leaves alone instead of a second query that writes it.
func fieldArg(value *string) any {
	if value == nil {
		return nil
	}
	return *value
}

// literalPattern makes the search a literal substring instead of a pattern, so a typed %
// or _ never widens the book.
func literalPattern(search string) string {
	if search == "" {
		return ""
	}
	return "%" + strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(search) + "%"
}
