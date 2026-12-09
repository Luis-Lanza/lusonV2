package wholesale

import (
	"context"
	"errors"
	"regexp"
	"time"

	"github.com/jackc/pgx/v5"
	"luson/api/internal/auth"
	"luson/api/internal/catalog"
)

// saleNumberPattern is the warehouse's own series, exactly as the schema states it
// (VM-<location>-<six digits>). A row that reads as anything else is a document this
// contract did not write and fails closed instead of reaching a screen (S9).
var saleNumberPattern = regexp.MustCompile(`^VM-[1-9][0-9]{0,4}-[0-9]{6}$`)

// Issue writes one wholesale sale (S1, S3, S8, S9, S10, S13). The number, the location, the
// moment and the account are the database's; the price of every line is the warehouse's
// catalogue amount, read under its own row lock and copied into the line by the schema; the
// stock of the warehouse falls in the same transaction, and a refused sale writes nothing at
// all -- no header, no line, no stock movement -- because the whole document is one
// transaction.
func (s *Store) Issue(ctx context.Context, actor auth.Identity, in IssueInput) (Sale, error) {
	if ctx == nil || s == nil || s.pool == nil {
		return Sale{}, ErrUnavailable
	}
	if !WarehouseAdmin(actor) {
		return Sale{}, ErrForbidden
	}
	canonical, err := CanonicalIssue(in)
	if err != nil {
		return Sale{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, writeTimeout)
	defer cancel()
	tx, err := s.beginWrite(ctx)
	if err != nil {
		return Sale{}, err
	}
	defer rollback(tx)
	if err = checkAssignment(ctx, tx, actor); err != nil {
		return Sale{}, err
	}
	// The business is a live record of the registry (S6). The row is read FOR SHARE, so a
	// retirement committing at the same moment waits for this document and a sale never adds
	// debt to a business that is leaving.
	retiredAt, err := shareBusiness(ctx, tx, canonical.BusinessID)
	if err != nil {
		return Sale{}, err
	}
	if retiredAt != nil {
		return Sale{}, &RetiredBusiness{BusinessID: canonical.BusinessID}
	}
	total, lines, err := issueMoney(ctx, tx, canonical.Lines)
	if err != nil {
		return Sale{}, err
	}
	collectedCents, ok := centsOfMoney(canonical.CollectedAtIssue)
	if !ok {
		return Sale{}, ErrInvalid
	}
	totalCents, ok := centsOfMoney(total)
	if !ok || collectedCents > totalCents {
		return Sale{}, ErrInvalid
	}
	// The header is written with the money of its lines: the schema's deferred guard compares
	// the two at commit, so a total that did not match is refused with the whole document.
	var id int64
	if err = tx.QueryRow(ctx, `INSERT INTO wholesale_sales(business_id,total,collected_at_issue,
 issued_by_account_id) VALUES($1,$2::numeric,$3::numeric,$4) RETURNING id`,
		canonical.BusinessID, string(total), string(canonical.CollectedAtIssue),
		int64(actor.AccountID)).Scan(&id); err != nil {
		return Sale{}, saleWriteError(ctx, err)
	}
	// The lines are written in ascending variant order: the schema copies the price, derives
	// the subtotal and decrements the warehouse's shelf under the balance row lock, and the
	// order keeps two documents of one warehouse from taking the rows in opposite directions.
	for _, line := range lines {
		if _, err = tx.Exec(ctx, `INSERT INTO wholesale_sale_lines(sale_id,variant_id,quantity)
 VALUES($1,$2,$3)`, id, line.VariantID, line.Quantity); err != nil {
			return Sale{}, saleWriteError(ctx, err)
		}
	}
	sale, err := readSale(ctx, tx, id)
	if err != nil {
		return Sale{}, err
	}
	// The deferred guard of the document fires here, at the commit that made it one sale.
	if err = tx.Commit(ctx); err != nil {
		return Sale{}, saleWriteError(ctx, err)
	}
	return sale, nil
}

// ListSales reads one page of the warehouse's history, newest first, optionally narrowed to
// one business of the registry. A cancelled sale stays in it with its motive: the document
// never disappears (S14).
func (s *Store) ListSales(ctx context.Context, actor auth.Identity, q SaleQuery) (SalePage, error) {
	if ctx == nil || s == nil || s.pool == nil {
		return SalePage{}, ErrUnavailable
	}
	if !WarehouseAdmin(actor) {
		return SalePage{}, ErrForbidden
	}
	if !ValidSaleQuery(q) {
		return SalePage{}, ErrInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, readTimeout)
	defer cancel()
	if err := checkAssignment(ctx, s.pool, actor); err != nil {
		return SalePage{}, err
	}
	tx, err := s.snapshot(ctx)
	if err != nil {
		return SalePage{}, err
	}
	defer rollback(tx)
	result := SalePage{Page: q.Page, PageSize: q.PageSize, Sales: []SaleSummary{}}
	if tx.QueryRow(ctx, "SELECT count(*)"+saleFrom+saleFilter, q.BusinessID).Scan(&result.Total) != nil {
		return SalePage{}, fail(ctx)
	}
	rows, err := tx.Query(ctx, saleSummarySelect+saleFilter+`
 ORDER BY sale.issued_at DESC,sale.id DESC LIMIT $2 OFFSET $3`,
		q.BusinessID, int64(q.PageSize), int64(q.Page-1)*int64(q.PageSize))
	if err != nil {
		return SalePage{}, fail(ctx)
	}
	for rows.Next() {
		summary, err := scanSaleSummary(rows)
		if err != nil {
			rows.Close()
			return SalePage{}, err
		}
		result.Sales = append(result.Sales, summary)
	}
	if rows.Err() != nil {
		rows.Close()
		return SalePage{}, fail(ctx)
	}
	rows.Close()
	if err = tx.Commit(ctx); err != nil {
		return SalePage{}, fail(ctx)
	}
	return result, nil
}

// ReadSale reads one document with its business, its lines, its payments and the money the
// database derives. A cancelled sale is read exactly like a live one: it keeps its number, its
// lines, its motive and its paper (S14).
func (s *Store) ReadSale(ctx context.Context, actor auth.Identity, id int64) (Sale, error) {
	if ctx == nil || s == nil || s.pool == nil {
		return Sale{}, ErrUnavailable
	}
	if !WarehouseAdmin(actor) {
		return Sale{}, ErrForbidden
	}
	if id < 1 {
		return Sale{}, ErrInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, readTimeout)
	defer cancel()
	if err := checkAssignment(ctx, s.pool, actor); err != nil {
		return Sale{}, err
	}
	tx, err := s.snapshot(ctx)
	if err != nil {
		return Sale{}, err
	}
	defer rollback(tx)
	sale, err := readSale(ctx, tx, id)
	if err != nil {
		return Sale{}, err
	}
	if err = tx.Commit(ctx); err != nil {
		return Sale{}, fail(ctx)
	}
	return sale, nil
}

// ReadSalePaper reads one document for its paper: the sale the reader already owns and the
// name of the warehouse that issues it (`locations.name` of the sale's own location), in one
// snapshot, so the sheet states one moment of one document (S15). A cancelled sale is read
// exactly like a live one: it keeps its number, its lines and its paper (S14).
func (s *Store) ReadSalePaper(ctx context.Context, actor auth.Identity, id int64) (SalePaper, error) {
	if ctx == nil || s == nil || s.pool == nil {
		return SalePaper{}, ErrUnavailable
	}
	if !WarehouseAdmin(actor) {
		return SalePaper{}, ErrForbidden
	}
	if id < 1 {
		return SalePaper{}, ErrInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, readTimeout)
	defer cancel()
	if err := checkAssignment(ctx, s.pool, actor); err != nil {
		return SalePaper{}, err
	}
	tx, err := s.snapshot(ctx)
	if err != nil {
		return SalePaper{}, err
	}
	defer rollback(tx)
	sale, err := readSale(ctx, tx, id)
	if err != nil {
		return SalePaper{}, err
	}
	issuer, err := salePaperIssuer(ctx, tx, id)
	if err != nil {
		return SalePaper{}, err
	}
	if err = tx.Commit(ctx); err != nil {
		return SalePaper{}, fail(ctx)
	}
	return SalePaper{Sale: sale, Issuer: issuer}, nil
}

// salePaperIssuer reads the name of the location the document belongs to, which is the issuer
// the paper states. A sale whose location is not readable is not a paper this contract can
// print, so it fails closed instead of printing an unnamed document.
func salePaperIssuer(ctx context.Context, q querier, saleID int64) (string, error) {
	var issuer string
	err := q.QueryRow(ctx, `SELECT location.name FROM wholesale_sales sale
 JOIN locations location ON location.id=sale.location_id WHERE sale.id=$1`, saleID).Scan(&issuer)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrUnavailable
	}
	if err != nil {
		return "", fail(ctx)
	}
	return issuer, nil
}

// Cancel cancels one sale with its motive (S14). The schema gives the quantity back to the
// warehouse's shelf without touching `reserved`, states the moment and the motive once, and
// leaves the document readable forever. A sale that already has collections is refused: this
// vertical models no refund, because giving that money back would need a till it does not have
// (S12, L7).
func (s *Store) Cancel(ctx context.Context, actor auth.Identity, id int64, motive string) (Sale, error) {
	if ctx == nil || s == nil || s.pool == nil {
		return Sale{}, ErrUnavailable
	}
	if !WarehouseAdmin(actor) {
		return Sale{}, ErrForbidden
	}
	if id < 1 {
		return Sale{}, ErrInvalid
	}
	canonical, err := CanonicalMotive(motive)
	if err != nil {
		return Sale{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, writeTimeout)
	defer cancel()
	tx, err := s.beginWrite(ctx)
	if err != nil {
		return Sale{}, err
	}
	defer rollback(tx)
	if err = checkAssignment(ctx, tx, actor); err != nil {
		return Sale{}, err
	}
	// The header stays locked for the rest of the transaction, so a payment and a cancellation
	// of the same document are ordered and one of them always sees the other.
	status, err := lockSaleStatus(ctx, tx, id)
	if err != nil {
		return Sale{}, err
	}
	if status == SaleCancelled {
		// A wholesale sale is cancelled once.
		return Sale{}, ErrConflict
	}
	var collected int64
	if err = tx.QueryRow(ctx, "SELECT count(*) FROM wholesale_collections WHERE sale_id=$1", id).
		Scan(&collected); err != nil {
		return Sale{}, fail(ctx)
	}
	if collected > 0 {
		return Sale{}, &SaleHasCollections{SaleID: id}
	}
	if _, err = tx.Exec(ctx, `UPDATE wholesale_sales SET status='cancelled',cancellation_motive=$2
 WHERE id=$1`, id, canonical); err != nil {
		return Sale{}, cancelError(ctx, err)
	}
	sale, err := readSale(ctx, tx, id)
	if err != nil {
		return Sale{}, err
	}
	if err = tx.Commit(ctx); err != nil {
		return Sale{}, cancelError(ctx, err)
	}
	return sale, nil
}

// saleFrom is the one source of a document's money: the view carries the total, what was
// collected and what is left, and the table carries the identity and the cancellation fact.
const saleFrom = ` FROM wholesale_sale_balances balance
 JOIN wholesale_sales sale ON sale.id=balance.sale_id`

// saleFilter is shared by the count and the page, so both answer the same question: a zero
// business is the whole history and a stated one narrows it.
const saleFilter = ` WHERE ($1=0 OR sale.business_id=$1)`

// saleSummarySelect is one row of the history, with the business it names.
const saleSummarySelect = `SELECT sale.id,sale.number,sale.business_id,business.name,sale.status,
  balance.total::text,balance.collected::text,balance.balance::text,sale.issued_at,
  sale.cancelled_at,sale.cancellation_motive
 FROM wholesale_sale_balances balance
 JOIN wholesale_sales sale ON sale.id=balance.sale_id
 JOIN businesses business ON business.id=sale.business_id`

// saleSelect is one whole document: its own columns, the money the view derives and the
// account that issued it.
const saleSelect = `SELECT sale.id,sale.number,sale.business_id,sale.status,sale.total::text,
  sale.collected_at_issue::text,balance.collected::text,balance.balance::text,sale.issued_at,
  sale.issued_by_account_id,account.display_name,sale.cancelled_at,sale.cancellation_motive
 FROM wholesale_sales sale
 JOIN wholesale_sale_balances balance ON balance.sale_id=sale.id
 JOIN auth_accounts account ON account.id=sale.issued_by_account_id`

// readSale reads one whole document: the header, the business of the registry, the lines and
// the payments.
func readSale(ctx context.Context, q querier, id int64) (Sale, error) {
	var (
		saleID, businessID, issuedBy int64
		number, status               string
		total, atIssue, collected    string
		balance, displayName         string
		issuedAt                     time.Time
		cancelledAt                  *time.Time
		motive                       string
	)
	err := q.QueryRow(ctx, saleSelect+" WHERE sale.id=$1", id).Scan(&saleID, &number, &businessID,
		&status, &total, &atIssue, &collected, &balance, &issuedAt, &issuedBy, &displayName,
		&cancelledAt, &motive)
	if errors.Is(err, pgx.ErrNoRows) {
		return Sale{}, ErrNotFound
	}
	if err != nil {
		return Sale{}, fail(ctx)
	}
	sale := Sale{ID: saleID, Number: number, Status: SaleStatus(status), IssuedAt: issuedAt.UTC(),
		IssuedByAccountID: issuedBy, IssuedByDisplayName: displayName, Collections: []Collection{},
		Lines: []SaleLine{}}
	if sale.ID < 1 || !saleNumberPattern.MatchString(sale.Number) || sale.IssuedByAccountID < 1 ||
		sale.IssuedAt.IsZero() {
		return Sale{}, ErrUnavailable
	}
	if status != string(SaleIssued) && status != string(SaleCancelled) {
		return Sale{}, ErrUnavailable
	}
	for _, field := range []struct {
		text   string
		target *Money
	}{{total, &sale.Total}, {atIssue, &sale.CollectedAtIssue}, {collected, &sale.Collected},
		{balance, &sale.Balance}} {
		money, err := ParseMoney(field.text)
		if err != nil || string(money) != field.text {
			return Sale{}, ErrUnavailable
		}
		*field.target = money
	}
	cancelled := sale.Status == SaleCancelled
	if cancelled != (cancelledAt != nil) || cancelled != (motive != "") {
		return Sale{}, ErrUnavailable
	}
	if cancelled {
		// The motive is stored trimmed, so the persisted row is its own canonical form.
		canonical, err := CanonicalMotive(motive)
		if err != nil || canonical != motive || cancelledAt.IsZero() {
			return Sale{}, ErrUnavailable
		}
		at := cancelledAt.UTC()
		sale.CancelledAt = &at
		sale.CancellationMotive = motive
	}
	business, err := readBusiness(ctx, q, businessID)
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			return Sale{}, ErrUnavailable
		}
		return Sale{}, err
	}
	sale.Business = business
	if sale.Lines, err = readSaleLines(ctx, q, sale.ID); err != nil {
		return Sale{}, err
	}
	if sale.Collections, err = readSaleCollections(ctx, q, sale.ID); err != nil {
		return Sale{}, err
	}
	return sale, nil
}

// readSaleLines reads the frozen lines of one document: what was sold and the money it was
// issued with.
func readSaleLines(ctx context.Context, q querier, saleID int64) ([]SaleLine, error) {
	rows, err := q.Query(ctx, `SELECT line.variant_id,variant.catalog_entry_id,
  coalesce(entry.brand,''),coalesce(entry.model,''),entry.capacity_ah::text,variant.polarity,
  line.quantity,line.unit_price::text,line.subtotal::text
 FROM wholesale_sale_lines line
 JOIN catalog_variants variant ON variant.id=line.variant_id
 JOIN catalog_entries entry ON entry.id=variant.catalog_entry_id
 WHERE line.sale_id=$1 ORDER BY variant.catalog_entry_id,variant.polarity,line.variant_id`, saleID)
	if err != nil {
		return nil, fail(ctx)
	}
	defer rows.Close()
	lines := make([]SaleLine, 0, 4)
	for rows.Next() {
		var (
			line                   SaleLine
			brand, model, capacity string
			polarity               *string
			unit, subtotal         string
		)
		if rows.Scan(&line.VariantID, &line.CatalogEntryID, &brand, &model, &capacity, &polarity,
			&line.Quantity, &unit, &subtotal) != nil {
			return nil, ErrUnavailable
		}
		decoded, err := catalog.ParseDecimal(capacity)
		if err != nil || polarity == nil || *polarity == "" || brand == "" || model == "" ||
			line.VariantID < 1 || line.CatalogEntryID < 1 ||
			line.Quantity < 1 || line.Quantity > MaxLineQuantity {
			return nil, ErrUnavailable
		}
		line.Brand, line.Model, line.Capacity, line.Polarity = brand, model, decoded, *polarity
		for _, field := range []struct {
			text   string
			target *Money
		}{{unit, &line.UnitPrice}, {subtotal, &line.Subtotal}} {
			money, err := ParseMoney(field.text)
			if err != nil || string(money) != field.text || money == "0.00" {
				return nil, ErrUnavailable
			}
			*field.target = money
		}
		// The line's own money is its own product: a row that does not say so is not a line
		// this document could have written.
		if derived, err := LineTotal(line.UnitPrice, line.Quantity); err != nil || derived != line.Subtotal {
			return nil, ErrUnavailable
		}
		lines = append(lines, line)
	}
	if rows.Err() != nil {
		return nil, fail(ctx)
	}
	return lines, nil
}

// readSaleCollections reads the payments of one document, oldest first.
func readSaleCollections(ctx context.Context, q querier, saleID int64) ([]Collection, error) {
	rows, err := q.Query(ctx, `SELECT id,amount::text,method,collected_at,registered_by_account_id
 FROM wholesale_collections WHERE sale_id=$1 ORDER BY id`, saleID)
	if err != nil {
		return nil, fail(ctx)
	}
	defer rows.Close()
	collections := make([]Collection, 0, 4)
	for rows.Next() {
		var (
			payment Collection
			amount  string
		)
		if rows.Scan(&payment.ID, &amount, &payment.Method, &payment.CollectedAt,
			&payment.RegisteredByAccountID) != nil {
			return nil, ErrUnavailable
		}
		money, err := ParseMoney(amount)
		if err != nil || string(money) != amount || money == "0.00" || payment.ID < 1 ||
			!ValidMethod(payment.Method) || payment.RegisteredByAccountID < 1 ||
			payment.CollectedAt.IsZero() {
			return nil, ErrUnavailable
		}
		payment.SaleID = saleID
		payment.Amount = money
		payment.CollectedAt = payment.CollectedAt.UTC()
		collections = append(collections, payment)
	}
	if rows.Err() != nil {
		return nil, fail(ctx)
	}
	return collections, nil
}

// scanSaleSummary validates one persisted row of the history against the same bounds the
// document states, so a payload can never contradict itself.
func scanSaleSummary(rows pgx.Rows) (SaleSummary, error) {
	var (
		summary     SaleSummary
		status      string
		total       string
		collected   string
		balance     string
		cancelledAt *time.Time
		motive      string
	)
	if rows.Scan(&summary.ID, &summary.Number, &summary.BusinessID, &summary.BusinessName,
		&status, &total, &collected, &balance, &summary.IssuedAt, &cancelledAt, &motive) != nil {
		return SaleSummary{}, ErrUnavailable
	}
	summary.Status = SaleStatus(status)
	if summary.ID < 1 || summary.BusinessID < 1 || summary.BusinessName == "" ||
		!saleNumberPattern.MatchString(summary.Number) || summary.IssuedAt.IsZero() {
		return SaleSummary{}, ErrUnavailable
	}
	if status != string(SaleIssued) && status != string(SaleCancelled) {
		return SaleSummary{}, ErrUnavailable
	}
	for _, field := range []struct {
		text   string
		target *Money
	}{{total, &summary.Total}, {collected, &summary.Collected}, {balance, &summary.Balance}} {
		money, err := ParseMoney(field.text)
		if err != nil || string(money) != field.text {
			return SaleSummary{}, ErrUnavailable
		}
		*field.target = money
	}
	cancelled := summary.Status == SaleCancelled
	if cancelled != (cancelledAt != nil) || cancelled != (motive != "") {
		return SaleSummary{}, ErrUnavailable
	}
	if cancelled {
		canonical, err := CanonicalMotive(motive)
		if err != nil || canonical != motive || cancelledAt.IsZero() {
			return SaleSummary{}, ErrUnavailable
		}
		at := cancelledAt.UTC()
		summary.CancelledAt = &at
		summary.CancellationMotive = motive
	}
	summary.IssuedAt = summary.IssuedAt.UTC()
	return summary, nil
}

// shareBusiness reads one business of the registry and holds it for the rest of the
// transaction, so a retirement and a sale of the same business are ordered against each other.
// An unknown business is not a document (S6); a retired one is answered by its own fact.
func shareBusiness(ctx context.Context, q querier, id int64) (*time.Time, error) {
	var retiredAt *time.Time
	err := q.QueryRow(ctx, "SELECT retired_at FROM businesses WHERE id=$1 FOR SHARE", id).
		Scan(&retiredAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrInvalid
	}
	if err != nil {
		return nil, fail(ctx)
	}
	return retiredAt, nil
}

// lockSaleStatus reads and locks one document for the rest of the transaction.
func lockSaleStatus(ctx context.Context, q querier, id int64) (SaleStatus, error) {
	var status string
	err := q.QueryRow(ctx, "SELECT status FROM wholesale_sales WHERE id=$1 FOR UPDATE", id).
		Scan(&status)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", fail(ctx)
	}
	return SaleStatus(status), nil
}

// issueMoney is the price of the whole document, decided by the catalogue and not by the
// caller (S3). Every line names an active battery (S5) that carries a wholesale amount (S4),
// the amount rows are read FOR SHARE so a catalogue change waits for this document, and the
// subtotals are multiplied in integer cents so the money is exact to the cent (S16).
func issueMoney(ctx context.Context, tx pgx.Tx, lines []SaleLineInput) (Money, []SaleLineInput, error) {
	ordered := orderedLines(lines)
	variants := make([]int32, 0, len(ordered))
	for _, line := range ordered {
		variants = append(variants, int32(line.VariantID))
	}
	// What is sold wholesale is the catalogue's battery and nothing else (S5): a product, a
	// used battery or a retired one is refused here, before any price is read.
	rows, err := tx.Query(ctx, `SELECT variant.id,entry.kind,entry.deleted_at
 FROM catalog_variants variant
 JOIN catalog_entries entry ON entry.id=variant.catalog_entry_id
 WHERE variant.id = ANY($1) ORDER BY variant.id`, variants)
	if err != nil {
		return "", nil, fail(ctx)
	}
	sold := make(map[int32]bool, len(ordered))
	for rows.Next() {
		var id int32
		var kind string
		var retiredAt *time.Time
		if rows.Scan(&id, &kind, &retiredAt) != nil {
			rows.Close()
			return "", nil, ErrUnavailable
		}
		if kind != string(catalog.BatteryKind) || retiredAt != nil {
			rows.Close()
			return "", nil, ErrInvalid
		}
		sold[id] = true
	}
	if rows.Err() != nil {
		rows.Close()
		return "", nil, fail(ctx)
	}
	rows.Close()
	for _, variant := range variants {
		if !sold[variant] {
			return "", nil, ErrInvalid
		}
	}
	// The amount of every line is the warehouse's own, read under its own row lock.
	prices := make(map[int32]int64, len(ordered))
	rows, err = tx.Query(ctx, `SELECT variant.id,wholesale.price::text
 FROM wholesale_prices wholesale
 JOIN catalog_variants variant ON variant.catalog_entry_id=wholesale.catalog_entry_id
 WHERE variant.id = ANY($1) ORDER BY variant.id FOR SHARE OF wholesale`, variants)
	if err != nil {
		return "", nil, fail(ctx)
	}
	for rows.Next() {
		var id int32
		var text string
		if rows.Scan(&id, &text) != nil {
			rows.Close()
			return "", nil, ErrUnavailable
		}
		price, err := ParseMoney(text)
		if err != nil || string(price) != text {
			rows.Close()
			return "", nil, ErrUnavailable
		}
		cents, ok := centsOfMoney(price)
		if !ok || cents < 1 {
			rows.Close()
			return "", nil, ErrUnavailable
		}
		prices[id] = cents
	}
	if rows.Err() != nil {
		rows.Close()
		return "", nil, fail(ctx)
	}
	rows.Close()
	total := int64(0)
	for _, line := range ordered {
		price, ok := prices[int32(line.VariantID)]
		if !ok {
			return "", nil, &NotPriced{VariantID: line.VariantID}
		}
		// The money of the document stays inside numeric(12,2), compared before anything is
		// written instead of overflowing a column.
		if price > maxCents/line.Quantity {
			return "", nil, ErrInvalid
		}
		subtotal := price * line.Quantity
		if total+subtotal > maxCents {
			return "", nil, ErrInvalid
		}
		total += subtotal
	}
	amount, err := moneyOfCents(total)
	if err != nil {
		return "", nil, err
	}
	return amount, ordered, nil
}

// detailIdentity reads the identity a guard names in its DETAIL, so a refusal that the store
// derived can still be published with the row it refused.
func detailIdentity(detail string) int64 {
	if detail == "" || len(detail) > 19 {
		return 0
	}
	value := int64(0)
	for _, ch := range detail {
		if ch < '0' || ch > '9' {
			return 0
		}
		value = value*10 + int64(ch-'0')
	}
	return value
}

// saleWriteError publishes the database's own refusal of a sale. The codes that are the
// caller's own are invalid requests, the two causes the product already publishes keep their
// own refusal -- `not_priced` (LM044) and `insufficient_stock` (LM045) -- and every other
// state fails closed.
func saleWriteError(ctx context.Context, err error) error {
	if err == nil {
		return nil
	}
	if ctxErr := ctx.Err(); ctxErr != nil {
		return ctxErr
	}
	if pg := pgError(err); pg != nil {
		switch pg.Code {
		case "LM020", "LM023", "LM026", "LM027", "LM028", "LM040", "LM041", "LM042", "LM043":
			return ErrInvalid
		case "LM044":
			return &NotPriced{VariantID: detailIdentity(pg.Detail)}
		case "LM045":
			return &InsufficientStock{VariantID: detailIdentity(pg.Detail)}
		case "LM024":
			return &RetiredBusiness{BusinessID: detailIdentity(pg.Detail)}
		// The database's second line for the authority the session already holds.
		case "LM022":
			return ErrForbidden
		case "LM025":
			return ErrConflict
		case "LM021", "LM034":
			return ErrUnavailable
		case "23503", "23514", "22001", "22003", "22P02":
			return ErrInvalid
		case "23505":
			return ErrConflict
		}
	}
	return ErrUnavailable
}

// cancelError publishes the database's refusal of a cancellation: a motive or a transition
// outside the contract is an invalid request, a second cancellation is a conflict, and the
// limit of S14 keeps its own cause.
func cancelError(ctx context.Context, err error) error {
	if err == nil {
		return nil
	}
	if ctxErr := ctx.Err(); ctxErr != nil {
		return ctxErr
	}
	if pg := pgError(err); pg != nil {
		switch pg.Code {
		case "LM029", "LM031", "LM032", "LM035":
			return ErrInvalid
		case "LM030":
			return ErrConflict
		case "LM033":
			return &SaleHasCollections{SaleID: detailIdentity(pg.Detail)}
		case "LM034":
			return ErrUnavailable
		case "23514", "22001", "22P02":
			return ErrInvalid
		}
	}
	return ErrUnavailable
}
