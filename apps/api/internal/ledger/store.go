package ledger

import (
	"context"
	"database/sql"
	"errors"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/auth"
)

// Store is the ledger's read seam over one installation. Every rule it enforces is either a request
// shape judged before the database is touched or a projection of rows the platform already wrote: the
// ledger invents no fact, no total and no balance (S1, S8).
type Store struct{ pool *pgxpool.Pool }

// New returns the ledger store over an existing pool.
func New(pool *pgxpool.Pool) *Store { return &Store{pool: pool} }

type querier interface {
	QueryRow(context.Context, string, ...any) pgx.Row
	Query(context.Context, string, ...any) (pgx.Rows, error)
}

// fail retains cancellation semantics but never driver, SQL or configuration details.
func fail(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	return ErrUnavailable
}

// The bounds this read revalidates before it publishes anything: the page sizes every history of this
// installation freezes, the ceiling of a page, and the text bounds of the facts a line carries.
const (
	maxPage      = 1_000_000
	branchBound  = 200
	conceptBound = 600
	authorBound  = 200
)

// amountPattern is the canonical money this contract publishes: an optional sign and exactly two
// decimals, never a padded, exponent, comma or over-precision spelling. A row that reads as anything
// else is a shape this domain did not write and fails closed.
var amountPattern = regexp.MustCompile(`^-?(0|[1-9][0-9]{0,9})\.[0-9]{2}$`)

// validText admits the text a line publishes: real UTF-8, no NUL, never blank once trimmed and inside the
// bound the source states.
func validText(text string, limit int) bool {
	if text == "" || len(text) > limit || !utf8.ValidString(text) || strings.ContainsRune(text, 0) {
		return false
	}
	return strings.TrimSpace(text) != ""
}

// validKind admits the filter's own vocabulary, which is the closed list of kinds and nothing else.
func validKind(kind string) bool {
	switch kind {
	case KindSale, KindPurchase, KindTransfer, KindSettlement, KindCash, KindAdjustment, KindEntry:
		return true
	}
	return false
}

// validQuery judges what the store is asked instead of trusting the caller: the page, the size, the
// half-open window, the branch and the kind are the contract's own, and a query outside it is refused
// rather than silently widened into every branch, every kind or every moment.
func validQuery(q Query) bool {
	if q.Page < 1 || q.Page > maxPage {
		return false
	}
	if q.PageSize != 10 && q.PageSize != 25 && q.PageSize != 50 {
		return false
	}
	if q.From.IsZero() || q.Until.IsZero() || !q.From.Before(q.Until) {
		return false
	}
	// The warehouse is location 1 and owns no history of a branch: it is not a branch, and a branch
	// filter naming it is a query this contract does not write.
	if q.Branch != nil && (*q.Branch < 2 || *q.Branch > 32767) {
		return false
	}
	return q.Kind == "" || q.Kind == "all" || validKind(q.Kind)
}

// Read publishes one page of the ledger for the warehouse administrator (S1). The gate is checked here
// and not only by the handler, so the store never depends on its caller having done it (S9); the branch
// scope and the total of the whole filtered set are computed by the database, so a page can never be a
// browser-side narrowing of somebody else's list (S6).
func (s *Store) Read(ctx context.Context, actor auth.Identity, q Query) (Page, error) {
	if ctx == nil || s == nil || s.pool == nil {
		return Page{}, ErrUnavailable
	}
	if !isAdministrator(actor) {
		return Page{}, ErrForbidden
	}
	if !validQuery(q) {
		return Page{}, ErrInvalid
	}
	kind := q.Kind
	if kind == "all" {
		kind = ""
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	// One read-only snapshot for the whole answer: the branch the query names, the live directory the
	// scope runs over, the total and the page are read from the same state, so the number beside the list
	// always describes the list that was published.
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return Page{}, fail(ctx)
	}
	defer func() {
		cleanup, done := context.WithTimeout(context.Background(), 5*time.Second)
		defer done()
		_ = tx.Rollback(cleanup)
	}()
	result := Page{Page: q.Page, PageSize: q.PageSize, Lines: make([]Line, 0, q.PageSize)}
	// The branches the scope covers. A named branch is resolved from the locations table by its id and
	// regardless of its deletion state, because a retired branch keeps its history readable (S10); every
	// other read is scoped to the live directory the filter offers, which is the same one Branches
	// publishes -- a branch created after this delivery is in it with no code change (S2), and a retired
	// one leaves it while its history stays readable by its own id.
	scope := make([]int16, 0, 4)
	if q.Branch != nil {
		asked, err := namedBranch(ctx, tx, *q.Branch)
		if err != nil {
			return Page{}, err
		}
		result.Branch = &asked
		scope = append(scope, int16(asked.ID))
	} else {
		live, err := branches(ctx, tx)
		if err != nil {
			return Page{}, err
		}
		for _, branch := range live {
			scope = append(scope, int16(branch.ID))
		}
	}
	sources := ledgerSources()
	if len(sources) == 0 {
		// No source at all is not "a branch with nothing to show": it is a read that cannot state what it
		// is reading, so it fails closed instead of publishing an empty list.
		return Page{}, ErrUnavailable
	}
	union := strings.Join(sources, "\nUNION ALL\n")
	// The total of the WHOLE filtered set, read beside the page of the same snapshot and with the same
	// filter, so an empty page beyond the last one still states how many lines the filter matched.
	var total int64
	if err = tx.QueryRow(ctx, `SELECT count(*) FROM (`+union+`) lines`+ledgerFilter,
		scope, kind, q.From, q.Until).Scan(&total); err != nil {
		return Page{}, fail(ctx)
	}
	result.Total = total
	rows, err := tx.Query(ctx, `SELECT line_id,sort_at,branch_id,branch_name,line_kind,line_class,
  concept,author,amount,code,state
 FROM (`+union+`) lines`+ledgerFilter+`
 ORDER BY sort_at DESC,line_kind ASC,sort_id DESC
 LIMIT $5 OFFSET $6`,
		scope, kind, q.From, q.Until, q.PageSize, (q.Page-1)*q.PageSize)
	if err != nil {
		return Page{}, fail(ctx)
	}
	// Every row of the page is in memory before it publishes anything: a row this domain did not write
	// fails the whole read closed instead of reaching a screen.
	lines := make([]Line, 0, q.PageSize)
	for rows.Next() {
		line, err := scanLine(rows)
		if err != nil {
			rows.Close()
			return Page{}, err
		}
		lines = append(lines, line)
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return Page{}, fail(ctx)
	}
	result.Lines = lines
	return result, nil
}

// Branches publishes every LIVE branch of the installation -- id > 1, not retired -- ordered by id. It is
// the directory the branch filter offers and the definition of what `branch=all` means: a branch created
// later appears here with no code change (S2, S10), and a retired one leaves it while keeping its own
// history readable.
func (s *Store) Branches(ctx context.Context) ([]Branch, error) {
	if ctx == nil || s == nil || s.pool == nil {
		return nil, ErrUnavailable
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	return branches(ctx, s.pool)
}

// branches reads the live directory, so the read and the selector can never define a live branch twice.
func branches(ctx context.Context, q querier) ([]Branch, error) {
	rows, err := q.Query(ctx, `SELECT id,name FROM locations
 WHERE id > $1 AND deleted_at IS NULL ORDER BY id`, int16(administratorLocationID))
	if err != nil {
		return nil, fail(ctx)
	}
	live := make([]Branch, 0, 4)
	for rows.Next() {
		var branch Branch
		if err = rows.Scan(&branch.ID, &branch.Name); err != nil {
			rows.Close()
			return nil, fail(ctx)
		}
		if branch.ID <= administratorLocationID || !validText(branch.Name, branchBound) {
			rows.Close()
			return nil, ErrUnavailable
		}
		live = append(live, branch)
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return nil, fail(ctx)
	}
	return live, nil
}

// namedBranch resolves one branch of the read, retired included: the history of a branch the administrator
// retired is still the history of that branch (S10). A location that does not exist is never an empty
// list, it is ErrUnknownBranch.
func namedBranch(ctx context.Context, q querier, id int64) (Branch, error) {
	branch := Branch{ID: id}
	err := q.QueryRow(ctx, `SELECT name FROM locations WHERE id=$1`, int16(id)).Scan(&branch.Name)
	if errors.Is(err, pgx.ErrNoRows) {
		return Branch{}, ErrUnknownBranch
	}
	if err != nil {
		return Branch{}, fail(ctx)
	}
	if id <= administratorLocationID || !validText(branch.Name, branchBound) {
		return Branch{}, ErrUnavailable
	}
	return branch, nil
}

// ledgerFilter is the filter every statement of the read applies to the union of the sources. It is
// written once, so the total and the page of one query can never describe two different sets: the branch
// scope, the kind scope and the half-open window where From belongs to it and Until does not.
const ledgerFilter = `
 WHERE branch_id = ANY($1::smallint[])
   AND ($2::text = '' OR line_kind = $2)
   AND sort_at >= $3 AND sort_at < $4`

// ledgerSources is the single extension point of this read: every kind family the ledger publishes today,
// as one SELECT of the common line shape each, unioned and paged once.
//
// T1 wires exactly ONE source -- the branch's cash book -- and the other kinds of the filter have NO
// source here. They are absent on purpose and are never stubbed with a SELECT that returns nothing: an
// empty source is indistinguishable from a branch that has nothing to show in the window, and "nothing
// happened" is the one answer this list must never invent (S1, S3). T3-T7 add one statement per kind
// family they wire -- sales, purchases, transfers, settlements, adjustments, entries and the purchase
// fund -- each with its own concept vocabulary and its own sort key, and the read above stays unchanged.
func ledgerSources() []string {
	return []string{cashSource}
}

// cashSource is the branch's cash book as the ledger publishes it: one row of branch_cash_movements read
// through `branch_cash_ledger`, which is the signed reading of the same rows the drawer already sums.
// Reading the view instead of signing the rows here is what keeps the list and the drawer from ever
// disagreeing: a correction carries the opposite direction of the movement it answers, and this source
// publishes that direction without restating the rule (S4, S13).
//
// The six facts are the row's own: its instant, its branch and that branch's current name, the kind's
// word plus the row's description as the concept, the author resolved from the account -- never stored on
// the row, so a renamed account reads as its current name -- and the signed effect. A cash row carries no
// code and no state, so both are stated as NULL and validated as absent on the way out.
const cashSource = `
SELECT ledger.occurred_at AS sort_at,
       'cash'::text AS line_kind,
       ledger.id AS sort_id,
       'cash-' || ledger.id::text AS line_id,
       ledger.branch_location_id AS branch_id,
       location.name AS branch_name,
       'entry'::text AS line_class,
       (CASE ledger.effect_kind
            WHEN 'gasto' THEN 'Gasto'
            WHEN 'aporte' THEN 'Aporte'
            WHEN 'recaudacion' THEN 'Recaudación'
        END) ||
       (CASE WHEN btrim(ledger.description) = '' THEN ''
             ELSE ': ' || btrim(ledger.description) END) AS concept,
       account.username AS author,
       ledger.effective::text AS amount,
       NULL::text AS code,
       NULL::text AS state
  FROM branch_cash_ledger ledger
  JOIN locations location ON location.id = ledger.branch_location_id
  JOIN auth_accounts account ON account.id = ledger.created_by_account_id`

// scanLine reads and revalidates one row of the union. Nothing is trusted: the class decides which facts
// must be present, an entry states a signed amount and no document facts, a document states a code and a
// state and no amount, and every text is a text this contract could have written. A row that reads as
// anything else fails the read closed.
func scanLine(rows pgx.Rows) (Line, error) {
	var (
		line                    Line
		at                      time.Time
		branchID                int16
		branchName, kind, class string
		concept, author         string
		amount, code, state     sql.NullString
	)
	if err := rows.Scan(&line.ID, &at, &branchID, &branchName, &kind, &class, &concept, &author,
		&amount, &code, &state); err != nil {
		return Line{}, ErrUnavailable
	}
	line.At, line.Branch = at, Branch{ID: int64(branchID), Name: branchName}
	line.Kind, line.Class, line.Concept, line.Author = kind, class, concept, author
	if line.ID == "" || len(line.ID) > 64 || line.At.IsZero() ||
		line.Branch.ID <= administratorLocationID || !validText(line.Branch.Name, branchBound) ||
		!validKind(line.Kind) || !validText(line.Concept, conceptBound) ||
		!validText(line.Author, authorBound) {
		return Line{}, ErrUnavailable
	}
	switch line.Class {
	case ClassEntry:
		if !amount.Valid || code.Valid || state.Valid || !amountPattern.MatchString(amount.String) {
			return Line{}, ErrUnavailable
		}
		money := Money(amount.String)
		line.Amount = &money
	case ClassDocument:
		if amount.Valid || !code.Valid || !state.Valid ||
			!validText(code.String, branchBound) || !validText(state.String, branchBound) {
			return Line{}, ErrUnavailable
		}
		document, current := code.String, state.String
		line.Code, line.State = &document, &current
	default:
		return Line{}, ErrUnavailable
	}
	return line, nil
}
