package chatarra

import (
	"context"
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

// Create writes one buyer. The database allocates the identity and the writing account is
// the session identity, never a value from the request. The answered record is read back
// from the written row, so nothing is assembled from the input.
func (s *Store) Create(ctx context.Context, actor auth.Identity, in CreateInput) (Buyer, error) {
	if ctx == nil || s == nil || s.pool == nil {
		return Buyer{}, ErrUnavailable
	}
	if !WarehouseAdmin(actor) {
		return Buyer{}, ErrForbidden
	}
	canonical, err := CanonicalCreate(in)
	if err != nil {
		return Buyer{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, writeTimeout)
	defer cancel()
	tx, err := s.beginWrite(ctx)
	if err != nil {
		return Buyer{}, err
	}
	defer rollback(tx)
	if err = checkAssignment(ctx, tx, actor); err != nil {
		return Buyer{}, err
	}
	var id int64
	account := int64(actor.AccountID)
	if err = tx.QueryRow(ctx, `INSERT INTO scrap_buyers(name,contact,created_by_account_id,
 updated_by_account_id) VALUES($1,$2,$3,$3) RETURNING id`,
		canonical.Name, canonical.Contact, account).Scan(&id); err != nil {
		return Buyer{}, writeError(ctx, err)
	}
	buyer, err := readBuyer(ctx, tx, id)
	if err != nil {
		return Buyer{}, err
	}
	if err = tx.Commit(ctx); err != nil {
		return Buyer{}, fail(ctx)
	}
	return buyer, nil
}

// Edit replaces the whole buyer document. The row is read back after the update so the
// answer is the persisted record; an unknown identity is answered ErrNotFound.
func (s *Store) Edit(ctx context.Context, actor auth.Identity, id int64, in EditInput) (Buyer, error) {
	if ctx == nil || s == nil || s.pool == nil {
		return Buyer{}, ErrUnavailable
	}
	if !WarehouseAdmin(actor) {
		return Buyer{}, ErrForbidden
	}
	if id < 1 {
		return Buyer{}, ErrInvalid
	}
	canonical, err := CanonicalEdit(in)
	if err != nil {
		return Buyer{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, writeTimeout)
	defer cancel()
	tx, err := s.beginWrite(ctx)
	if err != nil {
		return Buyer{}, err
	}
	defer rollback(tx)
	if err = checkAssignment(ctx, tx, actor); err != nil {
		return Buyer{}, err
	}
	tag, err := tx.Exec(ctx, `UPDATE scrap_buyers SET name=$2,contact=$3,updated_by_account_id=$4
 WHERE id=$1`, id, canonical.Name, canonical.Contact, int64(actor.AccountID))
	if err != nil {
		return Buyer{}, writeError(ctx, err)
	}
	if tag.RowsAffected() == 0 {
		return Buyer{}, ErrNotFound
	}
	buyer, err := readBuyer(ctx, tx, id)
	if err != nil {
		return Buyer{}, err
	}
	if err = tx.Commit(ctx); err != nil {
		return Buyer{}, fail(ctx)
	}
	return buyer, nil
}

// List reads one page of the registry ordered by name ignoring case, with the identity as
// tie-break. One count and one page statement answer the same question, so the total is
// the database's own number and never a sum invented here.
func (s *Store) List(ctx context.Context, actor auth.Identity, q BuyerQuery) (BuyerPage, error) {
	if ctx == nil || s == nil || s.pool == nil {
		return BuyerPage{}, ErrUnavailable
	}
	if !WarehouseAdmin(actor) {
		return BuyerPage{}, ErrForbidden
	}
	// Every rejected page or filter stops here, before the first statement.
	if !ValidQuery(q) {
		return BuyerPage{}, ErrInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, readTimeout)
	defer cancel()
	if err := checkAssignment(ctx, s.pool, actor); err != nil {
		return BuyerPage{}, err
	}
	tx, err := s.snapshot(ctx)
	if err != nil {
		return BuyerPage{}, err
	}
	defer rollback(tx)
	result := BuyerPage{Page: q.Page, PageSize: q.PageSize, Buyers: []Buyer{}}
	pattern := literalPattern(q.Search)
	if tx.QueryRow(ctx, "SELECT count(*)"+buyerFrom+buyerFilter, pattern).Scan(&result.Total) != nil {
		return BuyerPage{}, fail(ctx)
	}
	rows, err := tx.Query(ctx, buyerSelect+buyerFilter+
		` ORDER BY lower(name),id LIMIT $2 OFFSET $3`,
		pattern, int64(q.PageSize), int64(q.Page-1)*int64(q.PageSize))
	if err != nil {
		return BuyerPage{}, fail(ctx)
	}
	for rows.Next() {
		buyer, err := scanBuyer(rows)
		if err != nil {
			rows.Close()
			return BuyerPage{}, err
		}
		result.Buyers = append(result.Buyers, buyer)
	}
	if rows.Err() != nil {
		rows.Close()
		return BuyerPage{}, fail(ctx)
	}
	rows.Close()
	if err = tx.Commit(ctx); err != nil {
		return BuyerPage{}, fail(ctx)
	}
	return result, nil
}

const buyerFrom = ` FROM scrap_buyers`

const buyerSelect = `SELECT id,name,contact` + buyerFrom

// buyerFilter is shared by the count and the page, so both answer the same question:
// the literal search over the record's own text.
const buyerFilter = ` WHERE ($1='' OR name ILIKE $1 ESCAPE '\' OR contact ILIKE $1 ESCAPE '\')`

// literalPattern makes the search a literal substring instead of a pattern, so a typed %
// or _ never widens the registry query.
func literalPattern(search string) string {
	if search == "" {
		return ""
	}
	return "%" + strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(search) + "%"
}

// readBuyer reads one persisted record of the registry.
func readBuyer(ctx context.Context, q querier, id int64) (Buyer, error) {
	rows, err := q.Query(ctx, buyerSelect+" WHERE id=$1", id)
	if err != nil {
		return Buyer{}, fail(ctx)
	}
	defer rows.Close()
	if !rows.Next() {
		if rows.Err() != nil {
			return Buyer{}, fail(ctx)
		}
		return Buyer{}, ErrNotFound
	}
	buyer, err := scanBuyer(rows)
	if err != nil {
		return Buyer{}, err
	}
	rows.Close()
	return buyer, nil
}

// scanBuyer validates one persisted record and returns the shape this contract publishes.
func scanBuyer(rows pgx.Rows) (Buyer, error) {
	var id int64
	var name, contact string
	if rows.Scan(&id, &name, &contact) != nil {
		return Buyer{}, ErrUnavailable
	}
	return storedBuyer(id, name, contact)
}

// storedBuyer validates the persisted record against the same bounds the write accepts, so
// a payload can never contradict the columns.
func storedBuyer(id int64, name, contact string) (Buyer, error) {
	if id < 1 {
		return Buyer{}, ErrUnavailable
	}
	canonicalName, err := CanonicalName(name)
	if err != nil || canonicalName != name {
		return Buyer{}, ErrUnavailable
	}
	canonicalContact, err := CanonicalContact(contact)
	if err != nil || canonicalContact != contact {
		return Buyer{}, ErrUnavailable
	}
	return Buyer{ID: id, Name: canonicalName, Contact: canonicalContact}, nil
}
