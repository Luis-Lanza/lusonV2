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

// quantityPattern is the canonical whole number a stock entry publishes: an optional sign and no
// padding, no decimal part and no exponent (T7). A quantity is counted in whole units, so a row that
// reads as anything else is not the effect of a stock movement of this domain.
var quantityPattern = regexp.MustCompile(`^-?(0|[1-9][0-9]{0,18})$`)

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
	case KindSale, KindPurchase, KindTransfer, KindSettlement, KindCash, KindAdjustment, KindEntry, KindFund:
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
  concept,author,amount,quantity,unit,code,state
 FROM (`+union+`) lines`+ledgerFilter+`
 ORDER BY sort_at DESC,line_kind ASC,sort_id DESC,line_id ASC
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
// One statement per kind family, each with its own concept vocabulary and its own sort key, and the read
// above stays unchanged.
//
// A kind is wired only when it publishes a fact of a branch: an unwired kind has NO source here and is never
// stubbed with a SELECT that returns nothing, because an empty source is indistinguishable from a branch
// that has nothing to show in the window and "nothing happened" is the one answer this list must never
// invent (S1, S3).
//
// `stock_entry` is deliberately absent and it is not a missing source: a stock ingress is the WAREHOUSE's
// document -- 021 refuses any other location and the ingress store pins location 1 -- and this list never
// publishes the warehouse as a branch (L14). Its rows can therefore never be a line of a branch, and a
// source here would be one that returns nothing for ever. Its kind token stays admitted by the filter, so a
// client asking for it is answered the same way as any other branch that has nothing of that kind.
func ledgerSources() []string {
	return []string{
		cashSource, saleSource, returnSource, purchaseSource, settlementSource, transferSource,
		adjustmentSource, fundSource,
	}
}

// cashSource is the branch's cash book as the ledger publishes it: one row of branch_cash_movements read
// through `branch_cash_ledger`, which is the signed reading of the same rows the drawer already sums.
// Reading the view instead of signing the rows here is what keeps the list and the drawer from ever
// disagreeing: a correction carries the opposite direction of the movement it answers, and this source
// publishes that direction without restating the rule (S4).
//
// The six facts are the row's own: its instant, its branch and that branch's current name, the kind's
// word plus the row's description as the concept, the author resolved from the account -- never stored on
// the row, so a renamed account reads as its current name -- and the signed effect. A cash row carries no
// code and no state, so both are stated as NULL and validated as absent on the way out.
//
// `closing_id IS NULL` is the L15 rule, and it is the fix for a double count: the aporte and the
// recaudación a settlement writes are a cash row of the branch's book AND the money of the settlement
// itself. They are published once, by the settlement source (a document carries no amount at all), and
// this source leaves them out. Nothing is hidden: the transfer of an acta is a fact of the acta, and the
// acta is the document this list opens (S5, S8).
//
// `kind <> 'devolucion'` is the same rule for a sale coming back, and it is the one the shape of the
// schema forces: since 080 the document that states a return writes its own row of the drawer's book, so
// the money leaving the till exists twice -- as that row and as the return document itself. Both words of
// a return are published once, by the source that knows what the money was for (S4):
//
//   - a `devolucion` is the negative entry `return-<id>`, and never a second, nameless drawer row;
//   - a `cancelacion` is the sale's own cancelled STATE, and it is deliberately not a money line at all:
//     S4 states that a cancelled document is published as a document whose state says cancelled and is
//     never a negative entry, so its drawer row is left out of this list rather than restated as cash.
//
// The `devolucion` word stays in the concept vocabulary below because an older database may hold a
// correction that answers such a row (082 refuses it from then on, but a stored row is never rewritten):
// that correction carries `effect_kind = 'devolucion'` and must still publish a concept instead of
// failing the whole read closed.
//
// The concept of an expense is the L15b rule: since migration 061 the note of an expense is optional and
// the motive carries the meaning, so the label the motive had when the row was written is the fallback of
// an empty note. A row with neither -- impossible today, since the database demands one of the two --
// still publishes the kind's word alone instead of an empty text the read would refuse.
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
            WHEN 'devolucion' THEN 'Devolución'
        END) ||
       (CASE WHEN coalesce(nullif(btrim(ledger.description), ''), ledger.category_label) IS NULL
             THEN ''
             ELSE ': ' || coalesce(nullif(btrim(ledger.description), ''), ledger.category_label)
        END) AS concept,
       account.username AS author,
       ledger.effective::text AS amount,
       NULL::text AS quantity,
       NULL::text AS unit,
       NULL::text AS code,
       NULL::text AS state
  FROM branch_cash_ledger ledger
  JOIN locations location ON location.id = ledger.branch_location_id
  JOIN auth_accounts account ON account.id = ledger.created_by_account_id
 WHERE ledger.closing_id IS NULL
   AND ledger.kind <> 'devolucion'`

// saleSource is one sale of the branch as the ledger publishes it: a DOCUMENT, because a sale is a
// numbered document a person reads, states its money to the settlement and never is a signed movement of
// the drawer (S4). It carries no amount here -- the money of a sale is its own four payments and it is the
// settlement's fact, not this list's (S8) -- and it carries the code the product prints and the branch
// dictates: the sale's own warranty number.
//
// The state is the ledger's own vocabulary, decided by the returns of the sale and by nothing else: a sale
// with a `cancelacion` is Anulada and one without is Emitida. A `devolucion` does not change it -- the sale
// stands and the money that left is published as its own entry (see returnSource). What was sold is stated
// by the sale itself: the sale lines' quantities by catalogue kind, and the concept never lists products,
// which belong to the document the line opens (S3, S5).
//
// The concept is what the counter reads on the document's own paper (the point of sale prints «Venta
// N · Efectivo»): the branch's sequence as a number and the payment method in the words the product uses.
const saleSource = `
SELECT sale.created_at AS sort_at,
       'sale'::text AS line_kind,
       sale.id AS sort_id,
       'sale-' || sale.id::text AS line_id,
       sale.branch_location_id AS branch_id,
       location.name AS branch_name,
       'document'::text AS line_class,
       'Venta ' || sale.branch_sequence::text || ' · ' ||
       (CASE sale.payment_method
            WHEN 'cash' THEN 'Efectivo'
            WHEN 'card' THEN 'Tarjeta'
            WHEN 'transfer' THEN 'Transferencia'
            WHEN 'cheque' THEN 'Cheque'
            WHEN 'mixed' THEN 'Mixto'
        END) AS concept,
       account.username AS author,
       NULL::text AS amount,
       NULL::text AS quantity,
       NULL::text AS unit,
       sale.warranty_number AS code,
       (CASE WHEN EXISTS (SELECT 1 FROM sale_returns answer
                          WHERE answer.sale_id = sale.id AND answer.kind = 'cancelacion')
             THEN 'cancelled' ELSE 'issued' END) AS state
  FROM sales sale
  JOIN locations location ON location.id = sale.branch_location_id
  JOIN auth_accounts account ON account.id = sale.created_by_account_id`

// returnSource is a `devolucion` as the ledger publishes it: money leaving the drawer while the sale
// stands, so an ENTRY with a negative signed effect and no code a person dictates (S4). The line id is its
// own ('return-<id>') and its concept names the motive the counter stated, because a return without a
// story is not a document of this domain (080).
//
// A `cancelacion` is deliberately NOT published here. It is the sale's own state -- the sale line says
// Anulada -- and publishing it again would state the same fact twice and turn a document's state into a
// negative money movement, which is what S4 forbids. The filter is the kind's own word and not a state,
// which is why it lives in the WHERE of this statement. The sign is stated here and nowhere else because
// there is no view of a return: it is a document that moves money out of the drawer, which is the
// direction `branch_cash_effective` gives every kind that is not an aporte.
const returnSource = `
SELECT answer.created_at AS sort_at,
       'sale'::text AS line_kind,
       answer.id AS sort_id,
       'return-' || answer.id::text AS line_id,
       answer.branch_location_id AS branch_id,
       location.name AS branch_name,
       'entry'::text AS line_class,
       'Devolución: ' || btrim(answer.reason) AS concept,
       account.username AS author,
       (-answer.amount)::text AS amount,
       NULL::text AS quantity,
       NULL::text AS unit,
       NULL::text AS code,
       NULL::text AS state
  FROM sale_returns answer
  JOIN locations location ON location.id = answer.branch_location_id
  JOIN auth_accounts account ON account.id = answer.created_by_account_id
 WHERE answer.kind = 'devolucion'`

// purchaseSource is one purchase of the branch: a DOCUMENT with its own number -- the identity the Compras
// screen shows as `#<id>` -- and its own state. Nothing about the money is published (S8): what a purchase
// paid lives in its own document and in the fund's book, which is a fact of its own (fundSource).
//
// A reversal is published as its OWN state and never as a negative amount (S4): a counter-document is a
// document that states the reversal, and the document it answers states that it was reversed. The
// vocabulary is the one the screen already paints: `reversal` for a counter-document, `reversed` for an
// original a counter-document answers, and `registered` for the rest.
//
// The concept names what the document bought, as its own lines state it: the units of used batteries and
// the lines of scrap, never the amount and never the supplier, which this document does not store.
const purchaseSource = `
SELECT purchase.created_at AS sort_at,
       'purchase'::text AS line_kind,
       purchase.id AS sort_id,
       'purchase-' || purchase.id::text AS line_id,
       purchase.location_id AS branch_id,
       location.name AS branch_name,
       'document'::text AS line_class,
       'Compra: ' ||
       (CASE WHEN used.units = 0 AND scrap.lines = 0 THEN 'sin líneas'
             ELSE concat_ws(', ',
                  CASE WHEN used.units > 0
                       THEN used.units::text || ' usadas' END,
                  CASE WHEN scrap.lines > 0
                       THEN scrap.lines::text || ' chatarra' END)
        END) AS concept,
       account.username AS author,
       NULL::text AS amount,
       NULL::text AS quantity,
       NULL::text AS unit,
       '#' || purchase.id::text AS code,
       (CASE WHEN purchase.reverses_purchase_id IS NOT NULL THEN 'reversal'
             WHEN EXISTS (SELECT 1 FROM purchases counter
                          WHERE counter.reverses_purchase_id = purchase.id) THEN 'reversed'
             ELSE 'registered' END) AS state
  FROM purchases purchase
  JOIN locations location ON location.id = purchase.location_id
  JOIN auth_accounts account ON account.id = purchase.created_by_account_id
  LEFT JOIN LATERAL (SELECT abs(coalesce(sum(line.quantity), 0)) AS units
                       FROM purchase_used_lines line
                      WHERE line.purchase_id = purchase.id) used ON true
  LEFT JOIN LATERAL (SELECT count(*) AS lines
                       FROM purchase_scrap_lines line
                      WHERE line.purchase_id = purchase.id) scrap ON true`

// settlementSource is one settlement of the branch: a DOCUMENT with the identity the acta screen states
// (`Rendición <id>`) and its own state -- open, proposed, rejected or closed, the four words the database
// records. It publishes NO amount (S8): the money of a settlement is the settlement, and its aporte and
// recaudación are its own rows of the drawer's book, which the cash source leaves out for exactly that
// reason (L15). The author is the account that opened the acta.
//
// The instant of the line is the one the document became a fact: the instant it was closed once it is
// closed, and the cut of the period it states while it is still open. The period's own start is not that
// instant -- the first settlement of a branch starts where the branch's history starts, which is years
// before the acta exists -- so a line placed there would be published in a window nobody asked for.
const settlementSource = `
SELECT coalesce(settlement.closed_at, settlement.cut_at) AS sort_at,
       'settlement'::text AS line_kind,
       settlement.id AS sort_id,
       'settlement-' || settlement.id::text AS line_id,
       settlement.branch_location_id AS branch_id,
       location.name AS branch_name,
       'document'::text AS line_class,
       'Rendición ' || settlement.id::text AS concept,
       account.username AS author,
       NULL::text AS amount,
       NULL::text AS quantity,
       NULL::text AS unit,
       '#' || settlement.id::text AS code,
       settlement.status AS state
  FROM branch_closings settlement
  JOIN locations location ON location.id = settlement.branch_location_id
  JOIN auth_accounts account ON account.id = settlement.opened_by_account_id`

// transferSource is one transfer the branch took part in: a DOCUMENT with its own reference -- the identity
// the transfer screen prints, `TR-<id>` -- and its recorded lifecycle state. A transfer moves UNITS and not
// money, so no amount is published and none is derived from any stock value (S8, S11).
//
// The branch of the line is the branch the fact happened in, resolved among the branches the FILTER names:
// the branch whose request it is (the creator) when both ends are covered, and the covered end otherwise.
// The fence `origin`/`destination` is applied inside the lateral join and against the filter's own scope, so
// a page can never be a browser-side narrowing of another branch's list (S6) and one transfer is never two
// lines of one answer -- which is why the line id is the transfer's and not the pair's.
//
// The author is the account the platform recorded for the request (`transfer_personal_activity`, the
// immutable snapshot the transfer domain already writes on creation), and the branch's own account when an
// older document recorded none: the request table stores a LOCATION and not an account, which is the one
// fact this source cannot resolve as the other sources do.
const transferSource = `
SELECT transfer.created_at AS sort_at,
       'transfer'::text AS line_kind,
       transfer.id AS sort_id,
       'transfer-' || transfer.id::text AS line_id,
       participant.id AS branch_id,
       participant.name AS branch_name,
       'document'::text AS line_class,
       (CASE transfer.kind
            WHEN 'request_stock' THEN 'Pedido de stock '
            WHEN 'send_to_warehouse' THEN 'Envío al Almacén '
            WHEN 'direct_shipment' THEN 'Envío directo '
        END) || 'TR-' || transfer.id::text AS concept,
       coalesce(recorded.username, signer.username) AS author,
       NULL::text AS amount,
       NULL::text AS quantity,
       NULL::text AS unit,
       'TR-' || transfer.id::text AS code,
       transfer.status AS state
  FROM transfer_requests transfer
  JOIN LATERAL (SELECT scope.id, scope.name
                  FROM locations scope
                 WHERE scope.id = ANY($1::smallint[])
                   AND scope.id IN (transfer.origin_location_id, transfer.destination_location_id)
                 ORDER BY (scope.id = transfer.creator_location_id) DESC, scope.id
                 LIMIT 1) participant ON true
  -- The account the platform recorded when it created the request: the immutable snapshot of 016, which
  -- exists exactly when the creation ran through the product's own door.
  LEFT JOIN transfer_personal_activity recorded
         ON recorded.request_id = transfer.id AND recorded.category = 'transfer'
        AND recorded.action = 'create'
  -- The branch's own account, for a document recorded before that snapshot existed: an identity of the
  -- location that stated the fact, never an invented person.
  LEFT JOIN LATERAL (SELECT account.username
                       FROM auth_accounts account
                      WHERE account.location_id = transfer.creator_location_id
                      ORDER BY account.id LIMIT 1) signer ON true`

// adjustmentSource is one physical count of the branch's stock: an ENTRY of a signed whole quantity, and
// never money (T7).
//
// The quantity of a document is ONE line, and that is the smallest honest extension of the shape: the source
// states the net of the document instead of publishing a row per variant, because the list is a list of
// FACTS and the products of a document belong to the document (S3, S5). The units an adjustment moved are
// its counted differences, summed -- a quantity, not an amount, and never a `Money` (S8 forbids a stock
// balance here, and the sum of the differences of one document is not one).
//
// Since 075 an adjustment is the branch's own document, so this source publishes the branches' rows. An
// adjustment of the warehouse is not published: the warehouse is location 1 and is not a branch (L14), and
// the filter's own scope drops it instead of the row reaching the shape and failing the read closed.
const adjustmentSource = `
SELECT adjustment.created_at AS sort_at,
       'adjustment'::text AS line_kind,
       adjustment.id AS sort_id,
       'adjustment-' || adjustment.id::text AS line_id,
       adjustment.location_id AS branch_id,
       location.name AS branch_name,
       'entry'::text AS line_class,
       (CASE WHEN adjustment.reverses_adjustment_id IS NOT NULL
             THEN 'Contra-ajuste: ' ELSE 'Ajuste: ' END) || btrim(adjustment.reason) AS concept,
       account.username AS author,
       NULL::text AS amount,
       (SELECT coalesce(sum(line.counted_quantity - line.expected_quantity), 0)::text
          FROM stock_adjustment_lines line
         WHERE line.adjustment_id = adjustment.id) AS quantity,
       'unit'::text AS unit,
       NULL::text AS code,
       NULL::text AS state
  FROM stock_adjustments adjustment
  JOIN locations location ON location.id = adjustment.location_id
  JOIN auth_accounts account ON account.id = adjustment.created_by_account_id`

// fundSource is the branch's purchase fund as its own book states it: an ENTRY of the signed money that
// entered or left the fund, read through `purchase_fund_ledger`, which is the one arithmetic of that book.
//
// It is wired as its own kind and not folded into the cash source because the two books are two different
// money: a fund movement is not a row of `branch_cash_movements` -- the drawer never held it -- and
// publishing it as cash would state a drawer the branch does not have. The kind is the book's, the concept
// is the book's own description, and no balance is published (S8): the fund's balance lives in the settlement.
const fundSource = `
SELECT ledger.occurred_at AS sort_at,
       'fund'::text AS line_kind,
       ledger.id AS sort_id,
       'fund-' || ledger.id::text AS line_id,
       ledger.branch_location_id AS branch_id,
       location.name AS branch_name,
       'entry'::text AS line_class,
       (CASE ledger.effect_kind
            WHEN 'aporte' THEN 'Aporte del fondo'
            WHEN 'compra' THEN 'Compra del fondo'
            WHEN 'reposicion' THEN 'Reposición del fondo'
            WHEN 'devolucion' THEN 'Devolución del fondo'
        END) || ': ' || btrim(ledger.description) AS concept,
       account.username AS author,
       ledger.effective::text AS amount,
       NULL::text AS quantity,
       NULL::text AS unit,
       NULL::text AS code,
       NULL::text AS state
  FROM purchase_fund_ledger ledger
  JOIN locations location ON location.id = ledger.branch_location_id
  JOIN auth_accounts account ON account.id = ledger.created_by_account_id`

// scanLine reads and revalidates one row of the union. Nothing is trusted: the class decides which facts
// must be present, a document states a code and a state and no amount and no quantity, a money entry
// states a signed amount and no code, no state and no quantity, and a quantity entry states a signed whole
// number with its unit and NO money at all -- so a quantity can never be published in a money field (T7).
// Every text is a text this contract could have written; a row that reads as anything else fails closed.
func scanLine(rows pgx.Rows) (Line, error) {
	var (
		line                    Line
		at                      time.Time
		branchID                int16
		branchName, kind, class string
		concept, author         string
		amount, quantity, unit  sql.NullString
		code, state             sql.NullString
	)
	if err := rows.Scan(&line.ID, &at, &branchID, &branchName, &kind, &class, &concept, &author,
		&amount, &quantity, &unit, &code, &state); err != nil {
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
		if code.Valid || state.Valid {
			return Line{}, ErrUnavailable
		}
		switch {
		case amount.Valid && !quantity.Valid && !unit.Valid:
			if !amountPattern.MatchString(amount.String) {
				return Line{}, ErrUnavailable
			}
			money := Money(amount.String)
			line.Amount = &money
		case !amount.Valid && quantity.Valid && unit.Valid:
			if !quantityPattern.MatchString(quantity.String) || unit.String != UnitUnit {
				return Line{}, ErrUnavailable
			}
			units := Quantity(quantity.String)
			stated := unit.String
			line.Quantity, line.Unit = &units, &stated
		default:
			// An entry is money OR a quantity: one of the two, with its own unit, and never both, because
			// an amount that could be read either way is exactly the confusion this shape forbids (T7).
			return Line{}, ErrUnavailable
		}
	case ClassDocument:
		if amount.Valid || quantity.Valid || unit.Valid || !code.Valid || !state.Valid ||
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
