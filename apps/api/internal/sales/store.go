package sales

import (
	"context"
	"errors"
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

type Store struct{ pool *pgxpool.Pool }

func New(pool *pgxpool.Pool) *Store { return &Store{pool: pool} }

// fail retains cancellation semantics but never driver/config/SQL details.
func fail(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	return ErrUnavailable
}

type querier interface {
	QueryRow(context.Context, string, ...any) pgx.Row
	Query(context.Context, string, ...any) (pgx.Rows, error)
}

// resolveBranch is the actor-to-branch authority: the branch a session sells in is
// the account's own provisioned location, never a value from the request. An account
// without a provisioned branch assignment, a retired account and a retired branch are
// all refused instead of being defaulted to some other branch.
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

// Create applies one immutable sale atomically in the actor's own branch: the header,
// every line, every physical unit and the stock decrement are one transaction, so a refused
// line or a repeated serial leaves the ledger exactly as it was. The client supplies how the
// total was settled, the client, the address and the lines with their units; the branch, the
// actor, the per-branch correlative, the warranty number, the frozen minimum, the subtotal
// and the payment label are the database's own.
//
// The catalogue kind of every requested variant is read in the same transaction, before a row
// is written, so the units of each line are judged by the rule of its own kind: a battery line
// carries exactly one unit per sold piece and a product line carries none. A line that breaks
// the rule of its kind is refused with the refusal of that rule, and nothing is written. A
// battery line also makes the document a warranty, so the client it prints must be complete
// before the first row is written; a product-only sale names nobody.
//
// Lines are inserted in ascending variant order, which is the database's balance-row
// lock order, and each line is followed by its units in ordinal order, so the trigger that
// admits a unit finds the line it belongs to. The document completeness, the sold-piece
// count and the total are deferred triggers, so a document that does not add up is still
// refused at commit, and the database's own LV012/LV014 stay the last authority for the units
// of a battery line and of a product line.
func (s *Store) Create(ctx context.Context, actor auth.Identity, input CreateInput) (Sale, error) {
	if ctx == nil || s == nil || s.pool == nil {
		return Sale{}, ErrUnavailable
	}
	if !branchClerk(actor) {
		return Sale{}, ErrForbidden
	}
	// The document is canonical before the first statement: its client, its settlement, its
	// amounts and its unit texts are judged without the catalogue. How many units each line
	// admits is the rule of its catalogue kind, which the store reads inside the transaction.
	payload, _, err := canonical(input, false)
	if err != nil {
		return Sale{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return Sale{}, fail(ctx)
	}
	defer func() {
		cleanup, done := context.WithTimeout(context.Background(), 5*time.Second)
		defer done()
		_ = tx.Rollback(cleanup)
	}()
	branch, err := resolveBranch(ctx, tx, actor)
	if err != nil {
		return Sale{}, err
	}
	// The kind of every requested variant is read in the same transaction, before a single row
	// is written, so a battery line without its units and a product line with them are refused
	// precisely instead of being discovered by the database at commit.
	kinds, err := readKinds(ctx, tx, payload.Lines)
	if err != nil {
		return Sale{}, err
	}
	if err := judgeUnits(payload.Lines, kinds); err != nil {
		return Sale{}, err
	}
	// A battery line makes the document a warranty, so the client it prints must be complete
	// before the first row is written; a product-only sale names nobody and passes here.
	if err := judgeCustomer(payload.Customer, payload.Lines, kinds); err != nil {
		return Sale{}, err
	}
	var id int64
	// The branch correlative, the warranty number and the payment label are omitted on
	// purpose: the admission trigger allocates the first two and the third is a generated
	// column. created_by_account_id is the session identity, never a value from the
	// request, and each amount is written under its own method so the database can judge
	// the sum.
	cash, card, transfer, cheque := amountsOf(payload.Payments)
	err = tx.QueryRow(ctx, `INSERT INTO sales(branch_location_id,cash_amount,card_amount,transfer_amount,cheque_amount,
  customer_name,customer_phone,customer_document,customer_address,total,created_by_account_id)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
		branch, string(cash), string(card), string(transfer), string(cheque), payload.Customer.Name,
		payload.Customer.Phone, payload.Customer.Document, payload.Customer.Address,
		string(payload.Total), int64(actor.AccountID)).Scan(&id)
	if err != nil {
		return Sale{}, mapFailure(ctx, err)
	}
	for _, line := range payload.Lines {
		// The frozen floor and the subtotal are omitted on purpose: the line trigger
		// writes them from the branch's stored pair of the sold variant's battery (brand
		// + model + capacity), so both polarities of one battery are sold at the same
		// pair, and it derives the subtotal from the sold quantity. The line keeps the
		// polarity it sells and carries no term: the promise belongs to the unit now.
		if _, err := tx.Exec(ctx, `INSERT INTO sale_lines(sale_id,variant_id,quantity,unit_price)
 VALUES($1,$2,$3,$4)`, id, int32(line.VariantID), line.Quantity,
			string(line.UnitPrice)); err != nil {
			return Sale{}, mapFailure(ctx, err)
		}
		// One unit per sold piece, in the order the seller registered them: the ordinal is
		// the position inside its own line and the term is either stated or absent.
		for i, unit := range line.Units {
			var term any
			if unit.WarrantyMonths != nil {
				term = int16(*unit.WarrantyMonths)
			}
			if _, err := tx.Exec(ctx, `INSERT INTO sale_units(sale_id,variant_id,unit_ordinal,serial_number,warranty_months)
 VALUES($1,$2,$3,$4,$5)`, id, int32(line.VariantID), int32(i+1),
				string(unit.SerialNumber), term); err != nil {
				return Sale{}, mapUnitFailure(ctx, err, unit.SerialNumber)
			}
		}
	}
	sale, err := loadSale(ctx, tx, id)
	if err != nil {
		return Sale{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Sale{}, mapFailure(ctx, err)
	}
	return sale, nil
}

// readKinds reads the catalogue kind of every variant the document names, in one statement
// inside the writing transaction, so every line is judged by its own kind before anything is
// written. A variant absent from the answer is an unknown variant, which the line rule refuses.
func readKinds(ctx context.Context, q querier, lines []Line) (map[int64]catalog.Kind, error) {
	ids := make([]int32, 0, len(lines))
	for _, line := range lines {
		ids = append(ids, int32(line.VariantID))
	}
	rows, err := q.Query(ctx, `SELECT v.id,e.kind FROM catalog_variants v
 JOIN catalog_entries e ON e.id=v.catalog_entry_id WHERE v.id=ANY($1::integer[])`, ids)
	if err != nil {
		return nil, fail(ctx)
	}
	defer rows.Close()
	kinds := make(map[int64]catalog.Kind, len(ids))
	for rows.Next() {
		var id int64
		var kind string
		if rows.Scan(&id, &kind) != nil {
			return nil, fail(ctx)
		}
		switch catalog.Kind(kind) {
		case catalog.BatteryKind, catalog.OtherKind:
			kinds[id] = catalog.Kind(kind)
		default:
			return nil, ErrUnavailable
		}
	}
	if rows.Err() != nil {
		return nil, fail(ctx)
	}
	return kinds, nil
}

// readUnits reads the units of one sale grouped by the variant of their line, in ordinal
// order inside it, so a line is rebuilt exactly as the counter registered it. A row outside
// the frozen shape means the ledger is not what this domain wrote, so the read fails closed
// instead of describing it.
func readUnits(ctx context.Context, q querier, id int64) (map[int64][]Unit, error) {
	rows, err := q.Query(ctx, `SELECT variant_id,unit_ordinal,serial_number,warranty_months
 FROM sale_units WHERE sale_id=$1 ORDER BY variant_id,unit_ordinal`, id)
	if err != nil {
		return nil, fail(ctx)
	}
	defer rows.Close()
	units := make(map[int64][]Unit, 4)
	var previous, ordinal int64
	for rows.Next() {
		var variantID, stored int64
		var serial string
		var months *int16
		if rows.Scan(&variantID, &stored, &serial, &months) != nil {
			return nil, fail(ctx)
		}
		if variantID < 1 || variantID > math.MaxInt32 {
			return nil, ErrUnavailable
		}
		// The ordinals of one line are 1..n in order, so a gap or a repeat is refused.
		if variantID != previous {
			if stored != 1 {
				return nil, ErrUnavailable
			}
			previous, ordinal = variantID, 0
		}
		ordinal++
		if stored != ordinal {
			return nil, ErrUnavailable
		}
		// The serial is stored trimmed and bounded: anything else is not this domain's row.
		canonical, ok := CanonicalSerial(SerialNumber(serial))
		if !ok || canonical != SerialNumber(serial) {
			return nil, ErrUnavailable
		}
		unit := Unit{SerialNumber: canonical}
		if months != nil {
			term := int(*months)
			if term < MinWarrantyMonths || term > MaxWarrantyMonths {
				return nil, ErrUnavailable
			}
			unit.WarrantyMonths = &term
		}
		units[variantID] = append(units[variantID], unit)
		if len(units[variantID]) > MaxUnits {
			return nil, ErrUnavailable
		}
	}
	if rows.Err() != nil {
		return nil, fail(ctx)
	}
	return units, nil
}

// admitUnits rebuilds the units of every line from the sale's own rows. A pre-vertical
// document -- one or more lines and not one unit between them -- was stored by the contract
// that had no units, so every line answers its empty units array and the document is shown.
// Any other disagreement with the rule of the line's own kind -- a battery line whose units
// are not exactly its sold pieces, a product line that carries any unit, a unit for a line
// the document does not hold or a total above MaxUnits -- is not a document this domain
// wrote, so the read fails closed.
func admitUnits(units map[int64][]Unit, variants, quantities []int64,
	kinds []catalog.Kind) ([][]Unit, error) {
	if len(variants) != len(quantities) || len(variants) != len(kinds) {
		return nil, ErrUnavailable
	}
	named := make(map[int64]bool, len(variants))
	for _, variant := range variants {
		named[variant] = true
	}
	total := 0
	for variant, line := range units {
		if !named[variant] {
			return nil, ErrUnavailable
		}
		total += len(line)
	}
	if PreVertical(len(variants), total) {
		empty := make([][]Unit, len(variants))
		for i := range empty {
			empty[i] = []Unit{}
		}
		return empty, nil
	}
	rebuilt := make([][]Unit, len(variants))
	total = 0
	for i, variant := range variants {
		line := units[variant]
		switch kinds[i] {
		case catalog.BatteryKind:
			if int64(len(line)) != quantities[i] {
				return nil, ErrUnavailable
			}
		case catalog.OtherKind:
			if len(line) != 0 {
				return nil, ErrUnavailable
			}
		default:
			return nil, ErrUnavailable
		}
		rebuilt[i] = line
		total += len(line)
	}
	if total > MaxUnits {
		return nil, ErrUnavailable
	}
	return rebuilt, nil
}

// loadSale reads one persisted sale with its lines and units exactly as the database stored
// them: the document numbers, the frozen prices, the units the seller registered and the
// derived subtotals.
func loadSale(ctx context.Context, q querier, id int64) (Sale, error) {
	sale, err := readHeader(ctx, q, id, 0)
	if err != nil {
		return Sale{}, err
	}
	rows, err := q.Query(ctx, `SELECT l.variant_id,l.quantity,l.unit_price::text,l.min_price::text,
  l.subtotal::text,e.kind FROM sale_lines l
 JOIN catalog_variants v ON v.id=l.variant_id
 JOIN catalog_entries e ON e.id=v.catalog_entry_id
 WHERE l.sale_id=$1 ORDER BY l.variant_id`, id)
	if err != nil {
		return Sale{}, fail(ctx)
	}
	defer rows.Close()
	lines := make([]SaleLine, 0, 4)
	for rows.Next() {
		var line SaleLine
		var unit, minimum, subtotal, kind string
		if rows.Scan(&line.VariantID, &line.Quantity, &unit, &minimum, &subtotal, &kind) != nil {
			return Sale{}, fail(ctx)
		}
		// A persisted line outside the admitted bounds means the ledger is not what this
		// domain wrote, so the read fails closed instead of describing it.
		line.Kind = catalog.Kind(kind)
		line.UnitPrice = Money(unit)
		line.MinPrice = Money(minimum)
		line.Subtotal = Money(subtotal)
		if line.UnitPrice.String() != unit || line.MinPrice.String() != minimum ||
			line.Subtotal.String() != subtotal ||
			!line.UnitPrice.AtLeast(line.MinPrice) ||
			line.VariantID < 1 || line.VariantID > math.MaxInt32 ||
			line.Quantity < 1 || line.Quantity > MaxQuantity ||
			(line.Kind != catalog.BatteryKind && line.Kind != catalog.OtherKind) ||
			(len(lines) > 0 && line.VariantID <= lines[len(lines)-1].VariantID) {
			return Sale{}, ErrUnavailable
		}
		lines = append(lines, line)
		if len(lines) > MaxLines {
			return Sale{}, ErrUnavailable
		}
	}
	if rows.Err() != nil {
		return Sale{}, fail(ctx)
	}
	if len(lines) == 0 {
		return Sale{}, ErrUnavailable
	}
	units, err := readUnits(ctx, q, id)
	if err != nil {
		return Sale{}, err
	}
	variants := make([]int64, len(lines))
	quantities := make([]int64, len(lines))
	kinds := make([]catalog.Kind, len(lines))
	for i, line := range lines {
		variants[i], quantities[i], kinds[i] = line.VariantID, line.Quantity, line.Kind
	}
	sold, err := admitUnits(units, variants, quantities, kinds)
	if err != nil {
		return Sale{}, err
	}
	for i := range lines {
		lines[i].Units = sold[i]
	}
	sale.Lines = lines
	return sale, nil
}

// readHeader reads one sale header. A non-zero branch is the read scope: a sale of
// another branch is not found, exactly like an unknown document. The four amount columns
// are read back as canonical text and rebuilt into the frozen-order payments, and the
// label is the generated column the database derived from them.
func readHeader(ctx context.Context, q querier, id, branch int64) (Sale, error) {
	var sale Sale
	var method, cash, card, transfer, cheque, total string
	scope := ""
	args := []any{id}
	if branch != 0 {
		scope = " AND s.branch_location_id=$2"
		args = append(args, branch)
	}
	err := q.QueryRow(ctx, `SELECT s.id,s.branch_location_id,s.branch_sequence,s.warranty_number,
  s.payment_method,s.cash_amount::text,s.card_amount::text,s.transfer_amount::text,
  s.cheque_amount::text,s.customer_name,s.customer_phone,s.customer_document,s.customer_address,
  s.total::text,s.created_by_account_id,s.created_at FROM sales s WHERE s.id=$1`+scope, args...).Scan(
		&sale.ID, &sale.BranchLocationID, &sale.BranchSequence, &sale.WarrantyNumber, &method,
		&cash, &card, &transfer, &cheque, &sale.Customer.Name, &sale.Customer.Phone,
		&sale.Customer.Document, &sale.Customer.Address, &total, &sale.CreatedByAccountID,
		&sale.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return Sale{}, ErrNotFound
	}
	if err != nil {
		return Sale{}, fail(ctx)
	}
	payments, paid, ok := paymentsOf(cash, card, transfer, cheque)
	sale.PaymentMethod = PaymentMethod(method)
	sale.Payments = payments
	sale.Total = Money(total)
	totalCents, canonical := centsOf(sale.Total)
	// A persisted sale always carries one to four payments that close against its total,
	// and its derived label agrees with them: a record outside that shape is not what this
	// domain wrote, so the read fails closed instead of describing it.
	if !ok || !canonical || sale.Total.String() != total || len(payments) < 1 ||
		paid != totalCents || !sale.PaymentMethod.Recorded() ||
		(len(payments) > 1) != (sale.PaymentMethod == PaymentMixed) ||
		sale.BranchLocationID <= warehouseLocationID ||
		sale.BranchSequence < 1 || sale.WarrantyNumber == "" ||
		sale.CreatedByAccountID < 1 || sale.CreatedAt.IsZero() {
		return Sale{}, ErrUnavailable
	}
	return sale, nil
}

// maxBranchName is the bound of a branch name this store publishes: the column has no
// stored bound, so the read keeps a text it can print.
const maxBranchName = 200

// liveSerialKey is the unique key of the projection of the live sold units (083), and its name is
// part of the contract between the database and this package: a collision of this key is the
// already-sold refusal, whether the trigger states it with LV009 or the engine states it with a
// 23505 of its own.
const liveSerialKey = "sale_live_serials_serial_key"

// Read reads one persisted sale of the actor's own branch with its lines joined to the
// catalogue, so the emitted document stays legible with the prices of the sale. The
// snapshot is the history read's, and the document is resolved by one header statement
// plus one variant-ordered line statement, so the catalogue identity of a line is never
// an N+1 lookup. A sale of another branch is not found.
func (s *Store) Read(ctx context.Context, actor auth.Identity, id int64) (Detail, error) {
	if ctx == nil || s == nil || s.pool == nil {
		return Detail{}, ErrUnavailable
	}
	if !branchClerk(actor) {
		return Detail{}, ErrForbidden
	}
	// Only a positive document id reaches the database; an aliased or impossible one
	// stays not found exactly like an unknown document.
	if id < 1 {
		return Detail{}, ErrNotFound
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	branch, err := resolveBranch(ctx, s.pool, actor)
	if err != nil {
		return Detail{}, err
	}
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return Detail{}, fail(ctx)
	}
	defer func() {
		cleanup, done := context.WithTimeout(context.Background(), 5*time.Second)
		defer done()
		_ = tx.Rollback(cleanup)
	}()
	sale, err := readHeader(ctx, tx, id, int64(branch))
	if err != nil {
		return Detail{}, err
	}
	detail := Detail{
		ID: sale.ID, BranchLocationID: sale.BranchLocationID, BranchSequence: sale.BranchSequence,
		WarrantyNumber: sale.WarrantyNumber, PaymentMethod: sale.PaymentMethod,
		Payments: sale.Payments, Customer: sale.Customer, Total: sale.Total,
		CreatedByAccountID: sale.CreatedByAccountID, CreatedAt: sale.CreatedAt,
	}
	// The name of the branch that sold is resolved by joining the document's own branch
	// row, so the warranty is printed with the branch it belongs to. A missing or retired
	// branch row means the document is not what this domain wrote, so the read fails
	// closed instead of describing an empty branch.
	var branchName string
	switch err := tx.QueryRow(ctx, `SELECT l.name FROM sales s
 JOIN locations l ON l.id=s.branch_location_id AND l.deleted_at IS NULL
 WHERE s.id=$1 AND s.branch_location_id=$2`, id, int64(branch)).Scan(&branchName); {
	case errors.Is(err, pgx.ErrNoRows):
		return Detail{}, ErrUnavailable
	case err != nil:
		return Detail{}, fail(ctx)
	}
	if strings.TrimSpace(branchName) == "" || !boundedText(branchName, 1, maxBranchName) {
		return Detail{}, ErrUnavailable
	}
	detail.BranchName = branchName
	rows, err := tx.Query(ctx, `SELECT l.variant_id,l.quantity,l.unit_price::text,l.min_price::text,
  l.subtotal::text,e.id,e.kind,coalesce(e.brand,''),coalesce(e.model,''),e.capacity_ah::text,
  coalesce(v.polarity,''),coalesce(e.name,'')
 FROM sale_lines l
 JOIN catalog_variants v ON v.id=l.variant_id
 JOIN catalog_entries e ON e.id=v.catalog_entry_id
 WHERE l.sale_id=$1 ORDER BY l.variant_id`, id)
	if err != nil {
		return Detail{}, fail(ctx)
	}
	defer rows.Close()
	// Every line is read before its typed fields, so the products of the document are one
	// statement and never an N+1 lookup per line.
	type persisted struct {
		variant       catalog.Row
		quantity      int64
		unit, minimum string
		subtotal      string
	}
	stored := make([]persisted, 0, 4)
	entries := make([]int32, 0, 4)
	for rows.Next() {
		var record persisted
		var capacity *string
		if rows.Scan(&record.variant.VariantID, &record.quantity, &record.unit, &record.minimum,
			&record.subtotal, &record.variant.CatalogEntryID, &record.variant.Kind,
			&record.variant.Brand, &record.variant.Model, &capacity, &record.variant.Polarity,
			&record.variant.Name) != nil {
			return Detail{}, fail(ctx)
		}
		// A numeric column never travels as a float: its own text is parsed back into the
		// canonical decimal of the contract.
		if capacity != nil {
			record.variant.Capacity = *capacity
		}
		if record.variant.Kind == catalog.OtherKind {
			entries = append(entries, int32(record.variant.CatalogEntryID))
		}
		stored = append(stored, record)
		if len(stored) > MaxLines {
			return Detail{}, ErrUnavailable
		}
	}
	rows.Close()
	if rows.Err() != nil {
		return Detail{}, fail(ctx)
	}
	if len(stored) == 0 {
		return Detail{}, ErrUnavailable
	}
	fields, err := catalog.ReadFields(ctx, tx, entries)
	if err != nil {
		return Detail{}, ErrUnavailable
	}
	lines := make([]DetailLine, 0, len(stored))
	for _, record := range stored {
		// The line renders by its own identity: a battery as brand · model and capacity Ah ·
		// polarity, a product as its free name and the summary of its typed fields. A row this
		// contract could not have written fails the read closed instead of being described.
		identity, err := record.variant.Identity(fields[record.variant.CatalogEntryID])
		if err != nil {
			return Detail{}, ErrUnavailable
		}
		line := DetailLine{
			SaleLine: SaleLine{VariantID: int64(identity.VariantID), Kind: identity.Kind,
				Quantity: record.quantity, UnitPrice: Money(record.unit),
				MinPrice: Money(record.minimum), Subtotal: Money(record.subtotal)},
			CatalogEntryID: int64(record.variant.CatalogEntryID),
			Identity:       identity,
		}
		if line.UnitPrice.String() != record.unit || line.MinPrice.String() != record.minimum ||
			line.Subtotal.String() != record.subtotal ||
			!line.UnitPrice.AtLeast(line.MinPrice) ||
			line.Quantity < 1 || line.Quantity > MaxQuantity ||
			line.CatalogEntryID < 1 ||
			(len(lines) > 0 && line.VariantID <= lines[len(lines)-1].VariantID) {
			return Detail{}, ErrUnavailable
		}
		lines = append(lines, line)
	}
	units, err := readUnits(ctx, tx, id)
	if err != nil {
		return Detail{}, err
	}
	variants := make([]int64, len(lines))
	quantities := make([]int64, len(lines))
	kinds := make([]catalog.Kind, len(lines))
	for i, line := range lines {
		variants[i], quantities[i], kinds[i] = line.VariantID, line.Quantity, line.Kind
	}
	sold, err := admitUnits(units, variants, quantities, kinds)
	if err != nil {
		return Detail{}, err
	}
	for i := range lines {
		lines[i].Units = sold[i]
	}
	detail.Lines = lines
	if tx.Commit(ctx) != nil {
		return Detail{}, fail(ctx)
	}
	return detail, nil
}

// List reads one newest-first page of the actor's own branch history. The page is one
// count plus one page statement, so the total is the database's own number and the line
// count of each row is summed by the database, never by a Go loop over every line. What a
// sale already returned is that same statement's own aggregate -- two sums of the sale's own
// quantities, one sold and one returned -- so a row reads as returned without a second
// statement, without the detail's block of lines and units and without a lookup per row. The
// month of the sale is the same statement's own fact: the sale's deadline and whether the
// database's clock is already past it, so the row decides whether to offer a return at all (S5).
func (s *Store) List(ctx context.Context, actor auth.Identity, q ListQuery) (Page, error) {
	result := Page{Page: q.Page, PageSize: q.PageSize, Sales: []Summary{}}
	if ctx == nil || s == nil || s.pool == nil {
		return Page{}, ErrUnavailable
	}
	if !branchClerk(actor) {
		return Page{}, ErrForbidden
	}
	// Every rejected page or filter stops here, before the first statement.
	if !ValidListQuery(q) {
		return Page{}, ErrInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	branch, err := resolveBranch(ctx, s.pool, actor)
	if err != nil {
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
	args := []any{branch, literalPattern(q.Search), q.PaymentMethod}
	if tx.QueryRow(ctx, "SELECT count(*)"+listFilter, args...).Scan(&result.TotalSales) != nil {
		return Page{}, fail(ctx)
	}
	args = append(args, int64(q.PageSize), int64(q.Page-1)*int64(q.PageSize))
	// The two sums at the end are what the sale returned (S15). The money is served by
	// sale_returns_of_sale (sale_id,id): one range of that index per row of the page, and one range of
	// sale_return_lines' own key per return of the sale, never a walk over the branch or over the
	// returns table. The quantities are served by sale_lines' key, whose first column is the sale. The
	// warranted units are the ones that are still live: a unit a return already named is on the shelf
	// again and its warranty died with the document (S12), so the row never counts it as covered. That
	// exclusion is served by sale_return_units_once, the key of the unit that came back.
	//
	// The month of the sale is the last three columns, and the interval is the door's own: 080/081
	// refuse a return whose created_at is past `sold.created_at + interval '30 days'` (LV024), so this
	// thirty days and that one are the same window and have to move together -- whoever lengthens one
	// without the other leaves the row offering a return the door refuses, or hiding one it admits. The
	// clock is the database's (`now()`), never the browser's and never this process's, so a branch whose
	// clock is wrong still gets the server's answer.
	rows, err := tx.Query(ctx, `SELECT s.id,s.branch_sequence,s.warranty_number,s.payment_method,
  s.customer_name,s.total::text,s.created_at,
  (SELECT count(*) FROM sale_lines l WHERE l.sale_id=s.id),
  (SELECT count(*) FROM sale_units u WHERE u.sale_id=s.id),
  (SELECT count(*) FROM sale_units u WHERE u.sale_id=s.id AND u.warranty_months IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM sale_return_units back
     WHERE back.sale_id=u.sale_id AND back.variant_id=u.variant_id
       AND back.unit_ordinal=u.unit_ordinal)),
  (SELECT coalesce(sum(l.quantity),0) FROM sale_lines l
   JOIN catalog_variants v ON v.id=l.variant_id
   JOIN catalog_entries e ON e.id=v.catalog_entry_id
   WHERE l.sale_id=s.id AND e.kind='battery'),
  (SELECT coalesce(sum(r.amount),0)::numeric(12,2)::text FROM sale_returns r WHERE r.sale_id=s.id),
  (SELECT coalesce(sum(l.quantity),0) FROM sale_lines l WHERE l.sale_id=s.id),
  (SELECT coalesce(sum(back.quantity),0) FROM sale_returns headed
    JOIN sale_return_lines back ON back.return_id=headed.id AND back.sale_id=headed.sale_id
   WHERE headed.sale_id=s.id),
  s.created_at + interval '30 days',
  now(),
  now() > s.created_at + interval '30 days'`+listFilter+
		` ORDER BY s.id DESC LIMIT $4 OFFSET $5`, args...)
	if err != nil {
		return Page{}, fail(ctx)
	}
	defer rows.Close()
	for rows.Next() {
		var summary Summary
		var method, total, returned string
		var deadline, checkedAt time.Time
		var lines, unitsTotal, unitsWithWarranty, batteryUnits, soldUnits, returnedUnits int64
		if rows.Scan(&summary.ID, &summary.BranchSequence, &summary.WarrantyNumber, &method,
			&summary.CustomerName, &total, &summary.CreatedAt, &lines, &unitsTotal,
			&unitsWithWarranty, &batteryUnits, &returned, &soldUnits, &returnedUnits,
			&deadline, &checkedAt, &summary.Expired) != nil {
			return Page{}, fail(ctx)
		}
		summary.PaymentMethod = PaymentMethod(method)
		summary.Total = Money(total)
		summary.ReturnedAmount = Money(returned)
		// S15: a sale has nothing left exactly when the pieces that came back are the pieces it sold.
		// The database refuses a line that returns more than it sold (LV025), so the two sums agree
		// with the line-by-line reading the detail states and never hide a line half returned.
		summary.FullyReturned = returnedUnits == soldUnits
		// The money of the row is the canonical text the database wrote: the canonical zero while
		// nothing came back, because zero is not an amount of this domain, and never a rounded figure.
		if returned != string(zeroAmount) && summary.ReturnedAmount.String() != returned {
			return Page{}, ErrUnavailable
		}
		backCents, backCanonical := returnedCents(summary.ReturnedAmount)
		totalCents, totalCanonical := centsOf(summary.Total)
		// A persisted sale always has between one and MaxLines lines, never more than MaxUnits
		// units, and its label is one the database derived from its own amounts. The units of
		// the document are exactly the pieces sold on battery lines, because a product line
		// carries none: a sale with no unit at all was stored before the sold unit existed, so
		// it is history with zero units rather than corruption, while a sale whose units do not
		// match its battery pieces is corrupt and fails the page closed.
		if !summary.PaymentMethod.Recorded() || summary.Total.String() != total ||
			summary.BranchSequence < 1 || summary.WarrantyNumber == "" ||
			summary.CreatedAt.IsZero() || lines < 1 || lines > MaxLines ||
			unitsTotal > MaxUnits || batteryUnits < 0 || batteryUnits > MaxUnits ||
			(!PreVertical(int(lines), int(unitsTotal)) && unitsTotal != batteryUnits) ||
			unitsWithWarranty < 0 || unitsWithWarranty > unitsTotal ||
			// The money a row says it returned is the canonical amount the database holds, it never
			// exceeds the total the sale was charged, and a sale with nothing left returned the whole
			// of it: the money, the quantities and the row itself are one fact, so a row that does not
			// close against itself fails the page closed instead of being described.
			!backCanonical || !totalCanonical || backCents > totalCents ||
			returnedUnits < 0 || soldUnits < 1 || returnedUnits > soldUnits ||
			(summary.FullyReturned && backCents != totalCents) ||
			// S5: the row's month is the deadline the statement derived plus the answer of the same
			// statement's own flag. A row that says the month is over for a sale whose deadline the
			// database's clock has not reached -- or the opposite -- is not what this domain wrote, so
			// the page fails closed instead of offering a return the door refuses.
			!deadline.After(summary.CreatedAt) || checkedAt.IsZero() ||
			summary.Expired != checkedAt.After(deadline) ||
			(len(result.Sales) > 0 && summary.ID >= result.Sales[len(result.Sales)-1].ID) {
			return Page{}, ErrUnavailable
		}
		summary.Lines = int(lines)
		summary.UnitsTotal = int(unitsTotal)
		summary.UnitsWithWarranty = int(unitsWithWarranty)
		summary.BatteryUnits = int(batteryUnits)
		result.Sales = append(result.Sales, summary)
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
// search is a literal substring of the warranty number or the client name, and the
// history is always scoped to the actor's own branch.
const listFilter = ` FROM sales s
 WHERE s.branch_location_id=$1
 AND ($2='' OR s.warranty_number ILIKE $2 ESCAPE '\' OR s.customer_name ILIKE $2 ESCAPE '\')
 AND ($3='' OR s.payment_method=$3)`

// Sellable reads the point-of-sale catalogue of the actor's own branch: every variant of
// the requested kind once, each with its shared catalogue identity, the stock of the branch,
// whether the branch can sell it right now, and the suggested price the counter starts from
// plus the minimum it can never go under. The absent kind is the battery-only listing every
// caller had; kind=other lists the products with their price and their own name and detail,
// and kind=all lists both, each row described by its own identity. The pair belongs to the
// catalogue entry of the variant, so the two polarities of one battery are offered together
// at the same pair and a product is offered at its own. A variant whose entry has no price in
// this branch is still listed, with empty prices and Sellable=false, because the counter must
// show the row with its action disabled (S7) instead of hiding it. The warranty term is not
// read here: the seller states it on the sale.
func (s *Store) Sellable(ctx context.Context, actor auth.Identity, q SellableQuery) (SellablePage, error) {
	result := SellablePage{Page: q.Page, PageSize: q.PageSize, Items: []SellableItem{}}
	if ctx == nil || s == nil || s.pool == nil {
		return SellablePage{}, ErrUnavailable
	}
	if !branchClerk(actor) {
		return SellablePage{}, ErrForbidden
	}
	if !ValidSellableQuery(q) {
		return SellablePage{}, ErrInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	branch, err := resolveBranch(ctx, s.pool, actor)
	if err != nil {
		return SellablePage{}, err
	}
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return SellablePage{}, fail(ctx)
	}
	defer func() {
		cleanup, done := context.WithTimeout(context.Background(), 5*time.Second)
		defer done()
		_ = tx.Rollback(cleanup)
	}()
	args := []any{branch, literalPattern(q.Search), q.Brand, capacityArg(q.Capacity), q.Polarity,
		string(q.Kind.Filter())}
	if tx.QueryRow(ctx, "SELECT count(*)"+sellableFilter, args...).Scan(&result.TotalVariants) != nil {
		return SellablePage{}, fail(ctx)
	}
	args = append(args, int64(q.PageSize), int64(q.Page-1)*int64(q.PageSize))
	rows, err := tx.Query(ctx, `SELECT v.id,e.id,e.kind,coalesce(e.brand,''),coalesce(e.model,''),
  e.capacity_ah::text,coalesce(v.polarity,''),coalesce(e.name,''),
  coalesce(p.suggested_price::text,''),coalesce(p.min_price::text,''),
  coalesce(b.existing,0),coalesce(b.reserved,0),coalesce(b.available,0)`+sellableFilter+
		` ORDER BY v.id LIMIT $7 OFFSET $8`, args...)
	if err != nil {
		return SellablePage{}, fail(ctx)
	}
	// The rows are read before their typed fields, so the products of the page are one
	// statement and never an N+1 lookup per row.
	type listed struct {
		variant            catalog.Row
		suggested, minimum string
		existing, reserved int64
		available          int64
	}
	selected := make([]listed, 0, q.PageSize)
	entries := make([]int32, 0, q.PageSize)
	for rows.Next() {
		var row listed
		var capacity *string
		if rows.Scan(&row.variant.VariantID, &row.variant.CatalogEntryID, &row.variant.Kind,
			&row.variant.Brand, &row.variant.Model, &capacity, &row.variant.Polarity,
			&row.variant.Name, &row.suggested, &row.minimum, &row.existing, &row.reserved,
			&row.available) != nil {
			rows.Close()
			return SellablePage{}, fail(ctx)
		}
		if capacity != nil {
			row.variant.Capacity = *capacity
		}
		if row.variant.Kind == catalog.OtherKind {
			entries = append(entries, int32(row.variant.CatalogEntryID))
		}
		selected = append(selected, row)
		if len(selected) > q.PageSize {
			rows.Close()
			return SellablePage{}, ErrUnavailable
		}
	}
	rows.Close()
	if rows.Err() != nil {
		return SellablePage{}, fail(ctx)
	}
	fields, err := catalog.ReadFields(ctx, tx, entries)
	if err != nil {
		return SellablePage{}, ErrUnavailable
	}
	previous := int64(0)
	for _, row := range selected {
		identity, err := row.variant.Identity(fields[row.variant.CatalogEntryID])
		if err != nil {
			return SellablePage{}, ErrUnavailable
		}
		item := SellableItem{Identity: identity, CatalogEntryID: int64(row.variant.CatalogEntryID),
			Existing: row.existing, Reserved: row.reserved, Available: row.available}
		if int64(row.variant.VariantID) <= previous {
			return SellablePage{}, ErrUnavailable
		}
		previous = int64(row.variant.VariantID)
		// The price is the branch's own reading of the entry: it is present on both columns
		// or on neither, and a published pair is canonical and never under its own floor. A
		// branch pair the price list could not have written is not described.
		switch {
		case row.suggested == "" && row.minimum == "":
			item.Sellable = false
			item.SuggestedPrice, item.MinPrice = "", ""
		case row.suggested != "" && row.minimum != "":
			item.SuggestedPrice = Money(row.suggested)
			item.MinPrice = Money(row.minimum)
			if item.SuggestedPrice.String() != row.suggested || item.MinPrice.String() != row.minimum ||
				!item.SuggestedPrice.AtLeast(item.MinPrice) {
				return SellablePage{}, ErrUnavailable
			}
			item.Sellable = true
		default:
			return SellablePage{}, ErrUnavailable
		}
		// The availability is the branch's own balance row: a missing row is the honest
		// zero, and a shape the ledger could not hold is not described.
		if item.Existing < 0 || item.Reserved < 0 || item.Reserved > item.Existing ||
			item.Available != item.Existing-item.Reserved {
			return SellablePage{}, ErrUnavailable
		}
		result.Items = append(result.Items, item)
	}
	if tx.Commit(ctx) != nil {
		return SellablePage{}, fail(ctx)
	}
	return result, nil
}

// sellableFilter is shared by the count and the page, so both answer the same question.
// Every variant of the requested kind matched by the filters is one row, priced or not: the
// pair is joined through the catalogue entry and the balance through the branch, both as LEFT
// JOINs, so a variant without a price in this branch -- the row the counter must show blocked
// -- and a variant without a balance row still appear exactly once. The join on the entry also
// gives both polarities of one battery the same pair, and no row here is duplicated, because
// an entry has at most one price per branch and a variant one balance per branch. The absent
// kind is the battery-only listing every existing caller had; a product shares this catalog
// table with a NULL brand, model, capacity and polarity, so its own columns are selected with
// coalesce and its identity is composed from its kind, name and typed fields.
const sellableFilter = ` FROM catalog_variants v
 JOIN catalog_entries e ON e.id=v.catalog_entry_id
 LEFT JOIN branch_prices p ON p.catalog_entry_id=e.id AND p.branch_location_id=$1
 LEFT JOIN inventory_balances b ON b.location_id=$1 AND b.variant_id=v.id
 WHERE ($2='' OR e.brand ILIKE $2 ESCAPE '\' OR e.model ILIKE $2 ESCAPE '\'
  OR e.name ILIKE $2 ESCAPE '\')
 AND ($3='' OR e.brand=$3) AND ($4::numeric IS NULL OR e.capacity_ah=$4::numeric)
 AND ($5='' OR v.polarity=$5)
 AND ($6='all' OR e.kind=$6)
 AND e.deleted_at IS NULL`

// capacityArg turns the optional capacity filter into a nullable numeric parameter, so
// an absent filter never casts an empty string.
func capacityArg(capacity catalog.Decimal) any {
	if capacity == "" {
		return nil
	}
	return string(capacity)
}

// literalPattern turns a free search into a literal substring, so % and _ in the
// operator's own words never become wildcards.
func literalPattern(search string) string {
	if search == "" {
		return ""
	}
	return "%" + strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(search) + "%"
}

// mapUnitFailure publishes the refusal of one unit insert, and it is the second producer of
// the already-sold refusal: a serial already committed is refused by the unit guard, which
// names it in its detail, while the same battery is refused by the projection's unique key
// (083, `sale_live_serials_serial_key`), whose error carries no key at all. The insertion knows
// the serial it was writing, so that producer names the same battery the guard's does and the
// counter never receives a refusal it cannot act on.
func mapUnitFailure(ctx context.Context, err error, serial SerialNumber) error {
	mapped := mapFailure(ctx, err)
	var refused *SerialAlreadySold
	if errors.As(mapped, &refused) && refused.Serial == "" {
		return &SerialAlreadySold{Serial: serial}
	}
	return mapped
}

// mapFailure publishes the database's own decision and nothing else: SQLSTATE is the
// only trusted evidence, the offending variant is read from the database's own detail
// when the refusal names one, and cancellation keeps its semantics.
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
		// LV001: the sale scope guard. The warehouse never sells, a sale belongs to an
		// active branch and only that branch's own account registers it.
		case "LV001":
			return ErrForbidden
		// LC001: the freeze of 035. The branch has an open account settlement, and
		// admit_frozen_branch_sale refuses the document before a row of it is written. The
		// counter acts on it by closing the settlement, so it is published as the same
		// frozen-branch refusal the purchase, transfer and adjustment stores publish.
		case "LC001":
			return ErrBranchFrozen
		// LV003: the variant has no price in this branch, so it is not sellable.
		case "LV003":
			return &NotSellable{VariantID: variantOf(pg)}
		// LV004: the charged price is under the branch's frozen minimum.
		case "LV004":
			return &BelowMinimum{VariantID: variantOf(pg)}
		// LV005: the branch cannot cover the sale.
		case "LV005":
			return &InsufficientStock{VariantID: variantOf(pg)}
		// LV009: the serial number was already sold. The database names the serial it
		// refused, so the counter can point at the exact battery instead of guessing. This is the
		// domain's own refusal and it is published unchanged: the unit's door holds the serial's
		// own lock and answers first, and the projection of the live serials (083) answers behind
		// it with the same code, so the mapping never overwrites a serial the database stated.
		case "LV009":
			return &SerialAlreadySold{Serial: SerialNumber(pg.Detail)}
		// 23505: the engine's own unique violation. One key of this schema is a fact of this
		// domain and not an accident of another door: `sale_live_serials_serial_key` (083) states
		// "at most one live sale per serial", so its collision is the already-sold refusal. The
		// engine's error carries no key, and the insertion knows the serial it was writing, so
		// `mapUnitFailure` publishes the refusal naming that battery. Every other unique
		// violation -- the serial index 080 retired, or a key of another domain -- is not a
		// serial, and stays unmapped so it fails closed.
		case "23505":
			if pg.ConstraintName == liveSerialKey {
				return &SerialAlreadySold{}
			}
		// LV015: the document issues a warranty without its complete client. The database names
		// the missing fields in its own detail, so the refusal is published as the same refusal
		// this domain derives before writing, never as a service failure.
		case "LV015":
			return &WarrantyCustomerIncomplete{Missing: customerFieldsOf(pg.Detail)}
		// A refused amount, a refused document shape or an unknown variant is the same
		// public refusal, because the database decides it.
		case "23503", "23514", "22003":
			return ErrInvalid
		}
		// LV006, LV007, LV008, LV010, LV011, LV012 and LV013 restate invariants this store
		// already derived (at least one line, the exact total, the correlative bound, one
		// unit per sold piece), so reaching them means the ledger is not what this domain
		// wrote: fail closed, never publish them.
	}
	return ErrUnavailable
}

// variantOf reads the offending variant from the database's own detail. A refusal
// without a reusable id keeps a zero id, so the error still names the refusal.
func variantOf(pg *pgconn.PgError) int64 {
	value, err := strconv.ParseInt(pg.Detail, 10, 64)
	if err != nil || value < 1 || value > math.MaxInt32 {
		return 0
	}
	return value
}

// customerFieldsOf reads the missing client fields from the database's own detail and answers
// them in the paper's order, name, phone, document. A detail that names no field this contract
// publishes keeps the empty list, so a refusal never invents a field the paper does not carry.
func customerFieldsOf(detail string) []string {
	present := make(map[string]bool, 3)
	for _, field := range strings.Split(detail, ",") {
		switch trimmed := strings.TrimSpace(field); trimmed {
		case CustomerNameField, CustomerPhoneField, CustomerDocumentField:
			present[trimmed] = true
		}
	}
	missing := make([]string, 0, len(present))
	for _, field := range []string{CustomerNameField, CustomerPhoneField, CustomerDocumentField} {
		if present[field] {
			missing = append(missing, field)
		}
	}
	return missing
}

// CoveredMoney is the money of what a sale still covers once its returns are stated (S12): the frozen
// total while nothing came back, and otherwise the money of the units that stayed -- the frozen total
// minus the money the returns of the sale stated. Both sides are the database's own canonical text and
// a return states exactly the money of its own lines at the price of the sale (LV030), so the
// difference is the money the paper of the remaining units prints, computed in whole cents and never
// rounded. A difference this domain cannot state -- a return above the total, or a sale with nothing
// left, whose warranty is gone instead of empty -- is refused rather than printed.
func CoveredMoney(total, returned Money) (Money, error) {
	totalCents, ok := centsOf(total)
	if !ok {
		return "", ErrUnavailable
	}
	backCents, ok := returnedCents(returned)
	if !ok || backCents > totalCents || backCents == totalCents {
		return "", ErrUnavailable
	}
	if backCents == 0 {
		return total, nil
	}
	covered, err := moneyFromCents(totalCents - backCents)
	if err != nil {
		return "", ErrUnavailable
	}
	return covered, nil
}
