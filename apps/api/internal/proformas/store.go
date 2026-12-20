package proformas

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/auth"
	"luson/api/internal/catalog"
)

// Store reads and writes quote documents. It owns no ledger, no stock and no money
// reading: every statement it runs addresses the quote document and its lines, and the
// price list only so the database freezes the floor it resolves.
type Store struct{ pool *pgxpool.Pool }

func New(pool *pgxpool.Pool) *Store { return &Store{pool: pool} }

type querier interface {
	QueryRow(context.Context, string, ...any) pgx.Row
	Query(context.Context, string, ...any) (pgx.Rows, error)
}

// fail retains cancellation semantics but never driver/config/SQL details.
func fail(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	return ErrUnavailable
}

const (
	// warehouseAccountID is the administrator of location 1: the one account that quotes
	// without owning a branch.
	warehouseAccountID = 1
	// maxBranchName is the bound of a location name this store publishes.
	maxBranchName = 200
)

// branchClerk admits a completed branch session: a branch quotes, the warehouse does not
// have a branch of its own to quote in, and a session that still must change its password
// quotes nothing.
func branchClerk(actor auth.Identity) bool {
	return actor.AccountID > 1 && actor.Location.ID > warehouseLocationID &&
		actor.Location.ID <= maxBranchID && !actor.MustChangePassword
}

// warehouseAdmin admits the completed warehouse administrator identity, exactly like the
// branch price list does: account 1 assigned to location 1.
func warehouseAdmin(actor auth.Identity) bool {
	return actor.AccountID == warehouseAccountID && actor.Location.ID == warehouseLocationID &&
		!actor.MustChangePassword
}

// admitted reports whether the identity is one of the two authorities of this domain.
func admitted(actor auth.Identity) bool { return branchClerk(actor) || warehouseAdmin(actor) }

// resolveBranch is the actor-to-branch authority, exactly as the point of sale states it:
// the branch a session quotes in is the account's own provisioned location, never a value
// from the request. An account without a provisioned branch, a retired account and a
// retired or warehouse location are all refused instead of being defaulted.
func resolveBranch(ctx context.Context, q querier, actor auth.Identity) (int16, error) {
	var branch int16
	err := q.QueryRow(ctx, `SELECT a.location_id FROM auth_accounts a
 JOIN locations l ON l.id=a.location_id AND l.deleted_at IS NULL
 WHERE a.id=$1 AND a.location_id=$2 AND a.deleted_at IS NULL AND a.location_id>$3`,
		actor.AccountID, actor.Location.ID, warehouseLocationID).Scan(&branch)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, ErrForbidden
	}
	if err != nil {
		return 0, fail(ctx)
	}
	return branch, nil
}

// checkAssignment reuses the price list's provisioned-account binding: the warehouse
// administrator is account 1 assigned to location 1, not merely a session that claims it.
func checkAssignment(ctx context.Context, q querier, actor auth.Identity) error {
	var provisioned bool
	if err := q.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM auth_accounts
 WHERE id=$1 AND location_id=$2 AND deleted_at IS NULL)`,
		int64(actor.AccountID), int16(actor.Location.ID)).Scan(&provisioned); err != nil {
		return fail(ctx)
	}
	if !provisioned {
		return ErrForbidden
	}
	return nil
}

// Create issues one quote atomically: the header and every line are one transaction, so a
// refused line leaves neither the document nor its lines behind. The actor's authority
// decides the origin and the quoted branch -- a clerk quotes its own branch and the
// warehouse administrator names the branch it quotes -- and the database allocates the
// number, derives the subtotal of every line and freezes the quoted branch's minimum.
func (s *Store) Create(ctx context.Context, actor auth.Identity, input CreateInput) (Proforma, error) {
	if ctx == nil || s == nil || s.pool == nil {
		return Proforma{}, ErrUnavailable
	}
	if !admitted(actor) {
		return Proforma{}, ErrForbidden
	}
	// The document is canonical before the first statement.
	payload, err := Validate(input)
	if err != nil {
		return Proforma{}, err
	}
	origin := int16(warehouseLocationID)
	quoted := int16(0)
	if warehouseAdmin(actor) {
		// The warehouse has no list of its own: it always names the branch it quotes.
		if payload.QuotedBranchLocationID == 0 {
			return Proforma{}, ErrInvalid
		}
		quoted = int16(payload.QuotedBranchLocationID)
	} else if payload.QuotedBranchLocationID != 0 && int(payload.QuotedBranchLocationID) != actor.Location.ID {
		// A clerk quotes its own branch and never another one.
		return Proforma{}, ErrForbidden
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return Proforma{}, fail(ctx)
	}
	defer func() {
		cleanup, done := context.WithTimeout(context.Background(), 5*time.Second)
		defer done()
		_ = tx.Rollback(cleanup)
	}()
	if warehouseAdmin(actor) {
		if err := checkAssignment(ctx, tx, actor); err != nil {
			return Proforma{}, err
		}
	} else {
		branch, err := resolveBranch(ctx, tx, actor)
		if err != nil {
			return Proforma{}, err
		}
		// The clerk's own branch is both the origin and the branch whose prices it quotes.
		origin, quoted = branch, branch
	}
	// The conversion point of this domain: the payload is stated in integer cents, which is
	// the arithmetic of the package, and the document stores the canonical amounts of the
	// house contract, exactly like the point of sale writes them.
	total, err := moneyFromCents(payload.TotalCents)
	if err != nil {
		return Proforma{}, err
	}
	var id int64
	// The number, the sequence, the issue time and the expiry are deliberately omitted: the
	// admission trigger allocates and derives them from its own clock, and the issuing
	// account is the session identity, never a value from the request.
	err = tx.QueryRow(ctx, `INSERT INTO proformas(origin_location_id,quoted_branch_location_id,valid_days,
  customer_name,customer_phone,customer_document,total,created_by_account_id)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
		origin, quoted, int16(payload.ValidDays), payload.Customer.Name, payload.Customer.Phone,
		payload.Customer.Document, string(total), int64(actor.AccountID)).Scan(&id)
	if err != nil {
		return Proforma{}, mapFailure(ctx, err)
	}
	for _, line := range payload.Lines {
		// The frozen minimum and the subtotal are omitted on purpose: the line trigger
		// resolves the quoted branch's stored pair through the entry and derives both.
		unit, err := moneyFromCents(line.UnitPriceCents)
		if err != nil {
			return Proforma{}, err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO proforma_lines(proforma_id,ordinal,catalog_entry_id,quantity,unit_price)
 VALUES($1,$2,$3,$4,$5)`, id, int16(line.Ordinal), int32(line.CatalogEntryID),
			line.Quantity, string(unit)); err != nil {
			return Proforma{}, s.lineRefusal(ctx, quoted, err)
		}
	}
	proforma, err := load(ctx, tx, id, 0)
	if err != nil {
		return Proforma{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Proforma{}, mapFailure(ctx, err)
	}
	return proforma, nil
}

// Read reads one persisted quote with its lines. The warehouse administrator reads every
// document; a branch reads the documents it issued, and a document of another branch is not
// found, exactly like an unknown one.
func (s *Store) Read(ctx context.Context, actor auth.Identity, id int64) (Proforma, error) {
	if ctx == nil || s == nil || s.pool == nil {
		return Proforma{}, ErrUnavailable
	}
	if !admitted(actor) {
		return Proforma{}, ErrForbidden
	}
	// Only a positive document id reaches the database; an aliased or impossible one stays
	// not found exactly like an unknown document.
	if id < 1 {
		return Proforma{}, ErrNotFound
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	scope, err := s.scope(ctx, actor)
	if err != nil {
		return Proforma{}, err
	}
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return Proforma{}, fail(ctx)
	}
	defer func() {
		cleanup, done := context.WithTimeout(context.Background(), 5*time.Second)
		defer done()
		_ = tx.Rollback(cleanup)
	}()
	proforma, err := load(ctx, tx, id, scope)
	if err != nil {
		return Proforma{}, err
	}
	if tx.Commit(ctx) != nil {
		return Proforma{}, fail(ctx)
	}
	return proforma, nil
}

// scope answers the origin a read is limited to: zero for the warehouse administrator,
// which reads every document, and the actor's own branch for a clerk.
func (s *Store) scope(ctx context.Context, actor auth.Identity) (int16, error) {
	if warehouseAdmin(actor) {
		if err := checkAssignment(ctx, s.pool, actor); err != nil {
			return 0, err
		}
		return 0, nil
	}
	if branchClerk(actor) {
		return resolveBranch(ctx, s.pool, actor)
	}
	return 0, ErrForbidden
}

// List reads one newest-first page of the history the actor may see: a branch reads the
// documents it issued, the warehouse administrator reads every document and filters by the
// quoted branch. The page is one count plus one page statement, so the total is the
// database's own number and the line count of a row is aggregated by the same statement.
func (s *Store) List(ctx context.Context, actor auth.Identity, q ListQuery) (Page, error) {
	result := Page{Page: q.Page, PageSize: q.PageSize, Proformas: []Summary{}}
	if ctx == nil || s == nil || s.pool == nil {
		return Page{}, ErrUnavailable
	}
	if !admitted(actor) {
		return Page{}, ErrForbidden
	}
	// Every rejected page or filter stops here, before the first statement.
	if !ValidListQuery(q) {
		return Page{}, ErrInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	origin := int16(0)
	if !warehouseAdmin(actor) {
		branch, err := resolveBranch(ctx, s.pool, actor)
		if err != nil {
			return Page{}, err
		}
		// A clerk never filters the history of another branch.
		if q.QuotedBranchLocationID != 0 && q.QuotedBranchLocationID != int64(branch) {
			return Page{}, ErrForbidden
		}
		origin = branch
	} else if err := checkAssignment(ctx, s.pool, actor); err != nil {
		return Page{}, err
	}
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return Page{}, fail(ctx)
	}
	defer func() {
		cleanup, done := context.WithTimeout(context.Background(), 5*time.Second)
		defer done()
		_ = tx.Rollback(cleanup)
	}()
	args := []any{origin, q.QuotedBranchLocationID, q.Status, literalPattern(q.Search)}
	filter := listFilter
	// The normalized document predicate is appended only when the search carries at least
	// one ASCII alphanumeric, so a punctuation-only search never matches every row through it.
	if needle := documentNeedle(q.Search); needle != "" {
		args = append(args, needle)
		filter += documentFilter
	}
	filter += ")"
	if tx.QueryRow(ctx, "SELECT count(*)"+filter, args...).Scan(&result.Total) != nil {
		return Page{}, fail(ctx)
	}
	limit := len(args) + 1
	args = append(args, int64(q.PageSize), int64(q.Page-1)*int64(q.PageSize))
	rows, err := tx.Query(ctx, `SELECT p.id,p.number,p.origin_location_id,o.name,
  p.quoted_branch_location_id,b.name,p.customer_name,p.total::text,p.status,p.void_motive,
  p.issued_at,p.valid_until,
  (SELECT count(*) FROM proforma_lines l WHERE l.proforma_id=p.id)`+filter+
		fmt.Sprintf(` ORDER BY p.issued_at DESC,p.id DESC LIMIT $%d OFFSET $%d`, limit, limit+1), args...)
	if err != nil {
		return Page{}, fail(ctx)
	}
	defer rows.Close()
	for rows.Next() {
		var summary Summary
		var status, origin_name, quoted_name, total string
		if rows.Scan(&summary.ID, &summary.Number, &summary.OriginLocationID, &origin_name,
			&summary.QuotedBranchLocationID, &quoted_name, &summary.CustomerName,
			&total, &status, &summary.VoidMotive, &summary.IssuedAt,
			&summary.ValidUntil, &summary.Lines) != nil {
			return Page{}, fail(ctx)
		}
		totalCents, canonical := centsOf(Money(total))
		if !canonical || Money(total).String() != total {
			return Page{}, ErrUnavailable
		}
		summary.TotalCents = totalCents
		summary.Status = Status(status)
		summary.OriginName = origin_name
		summary.QuotedBranchName = quoted_name
		if !validSummary(summary) ||
			(len(result.Proformas) > 0 && summary.ID >= result.Proformas[len(result.Proformas)-1].ID) {
			return Page{}, ErrUnavailable
		}
		result.Proformas = append(result.Proformas, summary)
	}
	if rows.Err() != nil {
		return Page{}, fail(ctx)
	}
	if tx.Commit(ctx) != nil {
		return Page{}, fail(ctx)
	}
	return result, nil
}

// listFilter is shared by the count and the page, so both answer the same question. The
// origin is the read scope, the quoted branch and the state are the operator's filters, and
// the search is a literal substring of the number or of the three client data.
const listFilter = ` FROM proformas p
 JOIN locations o ON o.id=p.origin_location_id
 JOIN locations b ON b.id=p.quoted_branch_location_id
 WHERE ($1::smallint=0 OR p.origin_location_id=$1)
 AND ($2::bigint=0 OR p.quoted_branch_location_id=$2)
 AND ($3='' OR p.status=$3)
 AND ($4='' OR p.number ILIKE $4 ESCAPE '\' OR p.customer_name ILIKE $4 ESCAPE '\'
  OR p.customer_phone ILIKE $4 ESCAPE '\' OR p.customer_document ILIKE $4 ESCAPE '\'`

// documentFilter is the punctuation-insensitive document/CI predicate, appended inside the
// literal search disjunction only when the normalized needle is non-empty. Both sides are
// reduced to ASCII alphanumerics uppercased, and the needle carries only alphanumerics, so it
// can never introduce a LIKE wildcard.
const documentFilter = ` OR regexp_replace(upper(coalesce(p.customer_document, '')), '[^0-9A-Z]', '', 'g') LIKE '%'||$5||'%'`

// Void annuls one quote, keeping the document and its lines visible as annulled with the
// motive the operator stated. The warehouse administrator annuls any document; a branch
// annuls the ones it issued, and another branch's document is not found.
func (s *Store) Void(ctx context.Context, actor auth.Identity, id int64, input VoidInput) (Proforma, error) {
	if ctx == nil || s == nil || s.pool == nil {
		return Proforma{}, ErrUnavailable
	}
	if !admitted(actor) {
		return Proforma{}, ErrForbidden
	}
	if id < 1 {
		return Proforma{}, ErrNotFound
	}
	void, err := ValidateVoid(input)
	if err != nil {
		return Proforma{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	scope, err := s.scope(ctx, actor)
	if err != nil {
		return Proforma{}, err
	}
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return Proforma{}, fail(ctx)
	}
	defer func() {
		cleanup, done := context.WithTimeout(context.Background(), 5*time.Second)
		defer done()
		_ = tx.Rollback(cleanup)
	}()
	// Only the annulment columns are written: the document's prices, client, money and
	// number are frozen, and the database refuses anything else.
	var updated int64
	err = tx.QueryRow(ctx, `UPDATE proformas SET status='voided',void_motive=$3,void_note=$4,
  voided_at=now(),voided_by_account_id=$5
 WHERE id=$1 AND ($2::smallint=0 OR origin_location_id=$2) RETURNING id`,
		id, scope, void.Motive, void.Note, int64(actor.AccountID)).Scan(&updated)
	if errors.Is(err, pgx.ErrNoRows) {
		return Proforma{}, ErrNotFound
	}
	if err != nil {
		return Proforma{}, mapFailure(ctx, err)
	}
	proforma, err := load(ctx, tx, id, scope)
	if err != nil {
		return Proforma{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Proforma{}, mapFailure(ctx, err)
	}
	return proforma, nil
}

// load reads one quote with its lines exactly as the database stored it. A non-zero origin
// is the read scope. Every persisted value is re-checked against the contract: a document
// this domain could not have written fails the read closed instead of being described.
func load(ctx context.Context, q querier, id int64, origin int16) (Proforma, error) {
	args := []any{id}
	scope := ""
	if origin != 0 {
		scope = " AND p.origin_location_id=$2"
		args = append(args, origin)
	}
	var proforma Proforma
	var sequence int64
	var status string
	var total string
	var voidedAt *time.Time
	var voidedBy *int64
	err := q.QueryRow(ctx, `SELECT p.id,p.number,p.origin_sequence,p.origin_location_id,o.name,
  p.quoted_branch_location_id,b.name,p.issued_at,p.valid_days,p.valid_until,
  p.customer_name,p.customer_phone,p.customer_document,p.total::text,p.status,
  p.void_motive,p.void_note,p.voided_at,p.voided_by_account_id,
  p.created_by_account_id,p.created_at
 FROM proformas p
 JOIN locations o ON o.id=p.origin_location_id
 JOIN locations b ON b.id=p.quoted_branch_location_id
 WHERE p.id=$1`+scope, args...).Scan(
		&proforma.ID, &proforma.Number, &sequence, &proforma.OriginLocationID, &proforma.OriginName,
		&proforma.QuotedBranchLocationID, &proforma.QuotedBranchName, &proforma.IssuedAt,
		&proforma.ValidDays, &proforma.ValidUntil, &proforma.Customer.Name, &proforma.Customer.Phone,
		&proforma.Customer.Document, &total, &status, &proforma.VoidMotive,
		&proforma.VoidNote, &voidedAt, &voidedBy,
		&proforma.CreatedByAccountID, &proforma.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return Proforma{}, ErrNotFound
	}
	if err != nil {
		return Proforma{}, fail(ctx)
	}
	proforma.Status = Status(status)
	// The document stores the canonical amount; the domain answers cents.
	totalCents, ok := centsOf(Money(total))
	if !ok || Money(total).String() != total {
		return Proforma{}, ErrUnavailable
	}
	proforma.TotalCents = totalCents
	proforma.VoidedAt = voidedAt
	if voidedBy != nil {
		proforma.VoidedByAccountID = *voidedBy
	}
	if !validHeader(proforma, sequence) {
		return Proforma{}, ErrUnavailable
	}
	lines, err := loadLines(ctx, q, proforma)
	if err != nil {
		return Proforma{}, err
	}
	proforma.Lines = lines
	return proforma, nil
}

// validHeader re-checks the persisted header against the contract of this domain: the
// number is the origin's own series, the document is one of the two states with its
// annulment complete or absent, and the prices, the money, the validity and the two
// locations are inside the bounds the migration states.
func validHeader(p Proforma, sequence int64) bool {
	if p.ID < 1 || p.Number != proformaNumber(p.OriginLocationID, sequence) ||
		p.OriginLocationID < 1 || p.OriginLocationID > maxBranchID ||
		p.QuotedBranchLocationID <= warehouseLocationID || p.QuotedBranchLocationID > maxBranchID ||
		!boundedText(p.OriginName, 1, maxBranchName) || !boundedText(p.QuotedBranchName, 1, maxBranchName) ||
		p.IssuedAt.IsZero() || p.CreatedAt.IsZero() || !p.ValidUntil.After(p.IssuedAt) ||
		p.ValidDays < MinValidDays || p.ValidDays > MaxValidDays ||
		p.TotalCents < 1 || p.TotalCents > MaxCents ||
		p.CreatedByAccountID < 1 || !p.Status.Valid() ||
		!boundedText(p.Customer.Name, 1, MaxCustomerName) ||
		!boundedText(p.Customer.Phone, 0, MaxCustomerPhone) ||
		!boundedText(p.Customer.Document, 0, MaxCustomerDocument) ||
		!boundedText(p.VoidMotive, 0, MaxVoidMotive) || !boundedText(p.VoidNote, 0, MaxVoidNote) {
		return false
	}
	// An annulled document carries its whole annulment and a live one carries none of it.
	if p.Status == StatusVoided {
		return p.VoidMotive != "" && p.VoidedAt != nil && p.VoidedByAccountID > 0
	}
	return p.VoidMotive == "" && p.VoidNote == "" && p.VoidedAt == nil && p.VoidedByAccountID == 0
}

// validSummary re-checks one history row against the same contract.
func validSummary(s Summary) bool {
	if s.ID < 1 || s.Number == "" || s.OriginLocationID < 1 ||
		s.QuotedBranchLocationID <= warehouseLocationID || s.QuotedBranchLocationID > maxBranchID ||
		!boundedText(s.OriginName, 1, maxBranchName) || !boundedText(s.QuotedBranchName, 1, maxBranchName) ||
		!boundedText(s.CustomerName, 1, MaxCustomerName) ||
		s.TotalCents < 1 || s.TotalCents > MaxCents || !s.Status.Valid() ||
		!boundedText(s.VoidMotive, 0, MaxVoidMotive) ||
		s.IssuedAt.IsZero() || !s.ValidUntil.After(s.IssuedAt) ||
		s.Lines < 1 || s.Lines > MaxLines {
		return false
	}
	return (s.Status == StatusVoided) == (s.VoidMotive != "")
}

// loadLines reads the persisted lines of one document in their own order and composes the
// catalogue identity of every one of them, so the history and the printed paper describe the
// same quoted item without a second lookup per line.
func loadLines(ctx context.Context, q querier, header Proforma) ([]Line, error) {
	rows, err := q.Query(ctx, `SELECT l.ordinal,l.catalog_entry_id,e.kind,coalesce(e.brand,''),
  coalesce(e.model,''),e.capacity_ah::text,coalesce(e.name,''),
  l.quantity,l.unit_price::text,l.min_price::text,l.subtotal::text
 FROM proforma_lines l
 JOIN catalog_entries e ON e.id=l.catalog_entry_id
 WHERE l.proforma_id=$1 ORDER BY l.ordinal`, header.ID)
	if err != nil {
		return nil, fail(ctx)
	}
	// The rows are read before their typed fields, so the products of the document are one
	// statement and never an N+1 lookup per line.
	type persisted struct {
		line     Line
		kind     string
		brand    string
		model    string
		name     string
		unit     string
		minimum  string
		subtotal string
		capacity *string
	}
	stored := make([]persisted, 0, 4)
	products := make([]int32, 0, 4)
	for rows.Next() {
		var record persisted
		if rows.Scan(&record.line.Ordinal, &record.line.CatalogEntryID, &record.kind, &record.brand,
			&record.model, &record.capacity, &record.name, &record.line.Quantity,
			&record.unit, &record.minimum, &record.subtotal) != nil {
			rows.Close()
			return nil, fail(ctx)
		}
		record.line.Kind = catalog.Kind(record.kind)
		if record.line.Kind == catalog.OtherKind {
			products = append(products, int32(record.line.CatalogEntryID))
		}
		stored = append(stored, record)
		if len(stored) > MaxLines {
			rows.Close()
			return nil, ErrUnavailable
		}
	}
	rows.Close()
	if rows.Err() != nil {
		return nil, fail(ctx)
	}
	if len(stored) == 0 {
		return nil, ErrUnavailable
	}
	fields, err := catalog.ReadFields(ctx, q, products)
	if err != nil {
		return nil, ErrUnavailable
	}
	lines := make([]Line, 0, len(stored))
	var total int64
	for i, record := range stored {
		line := record.line
		// The document stores the canonical amount and the domain works in cents: the three
		// money columns of the line are converted here, at the same boundary as the header.
		unitCents, unitOK := centsOf(Money(record.unit))
		minCents, minOK := centsOf(Money(record.minimum))
		subtotalCents, subtotalOK := centsOf(Money(record.subtotal))
		if !unitOK || !minOK || !subtotalOK ||
			Money(record.unit).String() != record.unit ||
			Money(record.minimum).String() != record.minimum ||
			Money(record.subtotal).String() != record.subtotal {
			return nil, ErrUnavailable
		}
		line.UnitPriceCents, line.MinPriceCents, line.SubtotalCents = unitCents, minCents, subtotalCents
		if line.Ordinal != i+1 || line.CatalogEntryID < 1 ||
			line.Quantity < 1 || line.Quantity > MaxQuantity ||
			line.UnitPriceCents < 1 || line.UnitPriceCents > MaxCents ||
			line.MinPriceCents < 1 || line.MinPriceCents > MaxCents ||
			line.SubtotalCents < 1 || line.SubtotalCents > MaxCents ||
			line.UnitPriceCents < line.MinPriceCents {
			return nil, ErrUnavailable
		}
		// The subtotal is the money of the line: the database derived it from the quantity and
		// the stated price, so a line that does not add up is not what this domain wrote.
		subtotal, err := LineTotal(line.UnitPriceCents, line.Quantity)
		if err != nil || subtotal != line.SubtotalCents {
			return nil, ErrUnavailable
		}
		if total > MaxCents-subtotal {
			return nil, ErrUnavailable
		}
		total += subtotal
		switch line.Kind {
		case catalog.BatteryKind:
			// A battery is quoted as the battery it is: brand, model and capacity, with no
			// polarity, because the branch price belongs to the battery.
			if record.brand == "" || record.model == "" || record.capacity == nil || record.name != "" {
				return nil, ErrUnavailable
			}
			capacity, err := catalog.ParseDecimal(*record.capacity)
			if err != nil {
				return nil, ErrUnavailable
			}
			line.Name = catalog.BatteryName(record.brand, record.model)
			line.Detail = string(capacity) + " Ah"
		case catalog.OtherKind:
			// An other product is its free name and the summary of its typed fields.
			if record.name == "" || record.capacity != nil || record.brand != "" || record.model != "" {
				return nil, ErrUnavailable
			}
			line.Name = record.name
			line.Detail = catalog.ProductDetail(record.name, fields[int(record.line.CatalogEntryID)])
		default:
			return nil, ErrUnavailable
		}
		lines = append(lines, line)
	}
	if total != header.TotalCents {
		return nil, ErrUnavailable
	}
	return lines, nil
}

// Catalog reads the sellable catalogue of the branch being quoted: every entry of the
// catalogue that can be quoted -- batteries and other products, each described by its own
// identity -- with the branch's suggested price and the minimum a quote can never go under.
// An entry the branch holds no price for is listed once with Priced false and no amounts, so
// the counter shows the row with its action disabled instead of hiding it. Stock is not part of
// this read: a quote reserves nothing (S4), so an entry the branch cannot sell right now is
// still quotable.
//
// The scope is the session's, never the argument: a clerk reads the catalogue of its own
// branch whatever branchID says, and the warehouse administrator -- which keeps no price list
// of its own -- names an active branch above location 1. The warehouse is never a quoted
// branch, and a retired one has no prices to quote.
func (s *Store) Catalog(ctx context.Context, actor auth.Identity, branchID int64, q CatalogQuery) (CatalogPage, error) {
	result := CatalogPage{Page: q.Page, PageSize: q.PageSize, Items: []CatalogItem{}}
	if ctx == nil || s == nil || s.pool == nil {
		return CatalogPage{}, ErrUnavailable
	}
	if !admitted(actor) {
		return CatalogPage{}, ErrForbidden
	}
	// Every rejected page or filter stops here, before the first statement.
	if !ValidCatalogQuery(q) {
		return CatalogPage{}, ErrInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	branch := int16(0)
	if warehouseAdmin(actor) {
		// The warehouse quotes a branch it names: it has no list of its own, and it is never
		// the branch whose prices are read.
		if err := checkAssignment(ctx, s.pool, actor); err != nil {
			return CatalogPage{}, err
		}
		if branchID == warehouseLocationID {
			return CatalogPage{}, ErrWarehouseQuoted
		}
		if branchID < 1 || branchID > maxBranchID {
			return CatalogPage{}, ErrInvalid
		}
		if err := s.pool.QueryRow(ctx, `SELECT id FROM locations
 WHERE id=$1 AND deleted_at IS NULL AND id>$2`, int16(branchID), int16(warehouseLocationID)).Scan(&branch); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return CatalogPage{}, ErrInactiveBranch
			}
			return CatalogPage{}, fail(ctx)
		}
	} else {
		// A clerk reads its own branch and nothing else, whichever branch its request names.
		resolved, err := resolveBranch(ctx, s.pool, actor)
		if err != nil {
			return CatalogPage{}, err
		}
		branch = resolved
	}
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return CatalogPage{}, fail(ctx)
	}
	defer func() {
		cleanup, done := context.WithTimeout(context.Background(), 5*time.Second)
		defer done()
		_ = tx.Rollback(cleanup)
	}()
	// The counters honour the same search and battery filters as the rows while ignoring the
	// kind filter and the page, so the tabs answer the whole catalogue the current filters name.
	// The filtered total and the rows both apply the kind when one was stated.
	args := []any{branch, literalPattern(q.Search), string(q.Kind), q.Brand,
		capacityArg(q.Capacity)}
	if tx.QueryRow(ctx, `SELECT
  count(*) FILTER (WHERE ($3='' OR e.kind=$3)),
  count(*) FILTER (WHERE e.kind='battery'),
  count(*) FILTER (WHERE e.kind='other')`+catalogFilter, args...).
		Scan(&result.Total, &result.BatteryCount, &result.OtherCount) != nil {
		return CatalogPage{}, fail(ctx)
	}
	args = append(args, int64(q.PageSize), int64(q.Page-1)*int64(q.PageSize))
	rows, err := tx.Query(ctx, `SELECT e.id,e.kind,coalesce(e.brand,''),coalesce(e.model,''),
  e.capacity_ah::text,coalesce(e.name,''),coalesce(p.suggested_price::text,''),
  coalesce(p.min_price::text,''),
  coalesce((SELECT sum(b.available) FROM catalog_variants v
   JOIN inventory_balances b ON b.variant_id=v.id AND b.location_id=$1
   WHERE v.catalog_entry_id=e.id),0)`+catalogFilter+
		` AND ($3='' OR e.kind=$3) ORDER BY e.id LIMIT $6 OFFSET $7`, args...)
	if err != nil {
		return CatalogPage{}, fail(ctx)
	}
	// The rows are read before their typed fields, so the products of the page are one statement
	// and never an N+1 lookup per row.
	type listed struct {
		entry              int64
		kind               string
		brand              string
		model              string
		name               string
		suggested, minimum string
		capacity           *string
		available          int64
	}
	selected := make([]listed, 0, q.PageSize)
	products := make([]int32, 0, q.PageSize)
	for rows.Next() {
		var row listed
		if rows.Scan(&row.entry, &row.kind, &row.brand, &row.model, &row.capacity, &row.name,
			&row.suggested, &row.minimum, &row.available) != nil {
			rows.Close()
			return CatalogPage{}, fail(ctx)
		}
		if catalog.Kind(row.kind) == catalog.OtherKind {
			products = append(products, int32(row.entry))
		}
		selected = append(selected, row)
		if len(selected) > q.PageSize {
			rows.Close()
			return CatalogPage{}, ErrUnavailable
		}
	}
	rows.Close()
	if rows.Err() != nil {
		return CatalogPage{}, fail(ctx)
	}
	fields, err := catalog.ReadFields(ctx, tx, products)
	if err != nil {
		return CatalogPage{}, ErrUnavailable
	}
	previous := int64(0)
	for _, row := range selected {
		if row.entry < 1 || row.entry > math.MaxInt32 || row.entry <= previous {
			return CatalogPage{}, ErrUnavailable
		}
		previous = row.entry
		// The availability is the branch's own free quantity: the ledger derives available as
		// existing minus reserved, so the sum of the entry's variants is the whole entry, and a
		// missing balance row is the honest zero instead of a failure. Nothing here reserves it:
		// a quote reads the shelf, it does not hold it.
		if row.available < 0 {
			return CatalogPage{}, ErrUnavailable
		}
		item := CatalogItem{CatalogEntryID: row.entry, Kind: catalog.Kind(row.kind),
			Available: row.available}
		// The pair of the branch is present on both columns or on neither: the price list writes
		// it that way, so a half-written pair means the row is not what this contract wrote.
		switch {
		case row.suggested == "" && row.minimum == "":
			item.Priced = false
			item.SuggestedPriceCents, item.MinPriceCents = 0, 0
		case row.suggested != "" && row.minimum != "":
			suggested, suggestedOK := centsOf(Money(row.suggested))
			minimum, minimumOK := centsOf(Money(row.minimum))
			if !suggestedOK || !minimumOK ||
				Money(row.suggested).String() != row.suggested ||
				Money(row.minimum).String() != row.minimum ||
				suggested < minimum || suggested > MaxCents || minimum > MaxCents {
				return CatalogPage{}, ErrUnavailable
			}
			item.Priced = true
			item.SuggestedPriceCents, item.MinPriceCents = suggested, minimum
		default:
			return CatalogPage{}, ErrUnavailable
		}
		switch item.Kind {
		case catalog.BatteryKind:
			// A battery is quoted as the battery it is: brand, model and capacity, with its brand
			// and capacity as option fields because the branch price belongs to the battery.
			if row.brand == "" || row.model == "" || row.capacity == nil || row.name != "" {
				return CatalogPage{}, ErrUnavailable
			}
			capacity, err := catalog.ParseDecimal(*row.capacity)
			if err != nil {
				return CatalogPage{}, ErrUnavailable
			}
			item.Name = catalog.BatteryName(row.brand, row.model)
			item.Detail = string(capacity) + " Ah"
			item.Brand = row.brand
			item.Capacity = capacity
		case catalog.OtherKind:
			// An other product is its free name and the summary of its typed fields, with empty
			// battery option fields.
			if row.name == "" || row.capacity != nil || row.brand != "" || row.model != "" {
				return CatalogPage{}, ErrUnavailable
			}
			item.Name = row.name
			item.Detail = catalog.ProductDetail(row.name, fields[int(row.entry)])
		default:
			return CatalogPage{}, ErrUnavailable
		}
		result.Items = append(result.Items, item)
	}
	if tx.Commit(ctx) != nil {
		return CatalogPage{}, fail(ctx)
	}
	return result, nil
}

// catalogFilter is shared by the count and the page, so both answer the same question. The
// branch is the read scope, the search is a literal substring of the identity of the entry, and
// the pair is joined through the branch: an entry without a price row there is still one row,
// with no pair at all, because the branch must show it blocked instead of hiding it. The brand
// and capacity filters are the point of sale's battery filters: any one of them narrows the set
// to batteries, brand is exact equality and capacity is numeric equality.
const catalogFilter = ` FROM catalog_entries e
 LEFT JOIN branch_prices p ON p.catalog_entry_id=e.id AND p.branch_location_id=$1
 WHERE ($2='' OR e.brand ILIKE $2 ESCAPE '\' OR e.model ILIKE $2 ESCAPE '\'
  OR e.name ILIKE $2 ESCAPE '\')
 AND ($4='' OR e.brand=$4)
 AND ($5::numeric IS NULL OR e.capacity_ah=$5::numeric)
 AND (($4='' AND $5::numeric IS NULL) OR e.kind='battery')
 AND e.kind IN ('battery','other')
 AND e.deleted_at IS NULL`

// capacityArg turns the optional capacity filter into a nullable numeric parameter, so an
// absent filter never casts an empty string.
func capacityArg(capacity catalog.Decimal) any {
	if capacity == "" {
		return nil
	}
	return string(capacity)
}

// lineRefusal publishes the refusal of one line insert. The database's LV114 names the entry it
// refused but not the floor it compared against, so the floor is read back from the quoted
// branch's price list: the boundary can then say how far the stated price is from the list. The
// failed statement left the transaction aborted, so the read is a new one on the pool, and a
// floor that cannot be read keeps the refusal as the database stated it instead of inventing
// one.
func (s *Store) lineRefusal(ctx context.Context, quoted int16, err error) error {
	mapped := mapFailure(ctx, err)
	var below *BelowMinimum
	if !errors.As(mapped, &below) || below.MinPriceCents > 0 ||
		below.CatalogEntryID < 1 || below.CatalogEntryID > math.MaxInt32 {
		return mapped
	}
	var minimum string
	if s.pool.QueryRow(ctx, `SELECT min_price::text FROM branch_prices
 WHERE branch_location_id=$1 AND catalog_entry_id=$2`, quoted,
		int32(below.CatalogEntryID)).Scan(&minimum) != nil {
		return mapped
	}
	cents, canonical := centsOf(Money(minimum))
	if !canonical || Money(minimum).String() != minimum {
		return mapped
	}
	return &BelowMinimum{CatalogEntryID: below.CatalogEntryID, MinPriceCents: cents}
}

// literalPattern turns a free search into a literal substring, so % and _ in the operator's
// own words never become wildcards.
func literalPattern(search string) string {
	if search == "" {
		return ""
	}
	return "%" + strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(search) + "%"
}

// documentNeedle reduces a search term to ASCII alphanumerics uppercased, the same shape the
// stored document is reduced to for the punctuation-insensitive predicate. A term of only
// punctuation or spaces has an empty needle, which skips the normalized predicate entirely.
func documentNeedle(search string) string {
	var b strings.Builder
	for i := 0; i < len(search); i++ {
		c := search[i]
		switch {
		case c >= '0' && c <= '9', c >= 'A' && c <= 'Z':
			b.WriteByte(c)
		case c >= 'a' && c <= 'z':
			b.WriteByte(c - 'a' + 'A')
		}
	}
	return b.String()
}

// mapFailure publishes the database's own decision and nothing else: SQLSTATE is the only
// trusted evidence, the offending entry is read from the database's own detail when the
// refusal names one, and cancellation keeps its semantics.
func mapFailure(ctx context.Context, err error) error {
	if err == nil {
		return nil
	}
	if ctxErr := ctx.Err(); ctxErr != nil {
		return ctxErr
	}
	var pg *pgconn.PgError
	if errors.As(err, &pg) {
		switch pg.Code {
		// LV101: the origin of a document is an active location.
		case "LV101":
			return ErrIssuingLocation
		// LV102: only the account of the origin location issues a document.
		case "LV102":
			return ErrOwnOrigin
		// LV103: the warehouse keeps no price, so it is never the quoted branch.
		case "LV103":
			return ErrWarehouseQuoted
		// LV104: a retired branch has no prices to quote.
		case "LV104":
			return ErrInactiveBranch
		// LV113: the quoted branch holds no price for the entry, so it is not quotable.
		case "LV113":
			return &NotPriced{CatalogEntryID: entryOf(pg)}
		// LV114: the stated price is under the quoted branch's floor.
		case "LV114":
			return &BelowMinimum{CatalogEntryID: entryOf(pg)}
		// LV132: the document is annulled once.
		case "LV132":
			return ErrAlreadyVoided
		// A refused shape, an unknown catalogue entry or an amount the table cannot hold is
		// the same public refusal, because the database decides it.
		case "23503", "23514", "22003":
			return ErrInvalid
		}
		// LV105, LV106, LV111, LV112, LV115, LV121, LV122, LV123, LV131, LV133, LV134, LV141,
		// LV142, LV143 and a unique collision restate invariants this store never states
		// differently: the series bound, a document born issued, a line of a persisted and
		// live document, the money of the document, the frozen columns and the prohibition of
		// deletion. Reaching one means the document is not what this domain wrote, so the read
		// fails closed instead of publishing a refusal nobody can act on.
	}
	return ErrUnavailable
}

// entryOf reads the quoted entry from the database's own detail. A refusal without a
// reusable id keeps a zero id, so the error still names its refusal.
func entryOf(pg *pgconn.PgError) int64 {
	value, err := strconv.ParseInt(pg.Detail, 10, 64)
	if err != nil || value < 1 || value > math.MaxInt32 {
		return 0
	}
	return value
}
