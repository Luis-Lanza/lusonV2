package chatarra

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
	"luson/api/internal/auth"
)

// saleLock serializes one operation key of this vertical, so an identical concurrent
// submission resolves to a replay instead of a unique violation.
func saleLock(key string) int64 {
	h := sha256.Sum256([]byte("luson.chatarra/retry/v1:" + key))
	return int64(binary.BigEndian.Uint64(h[:8]))
}

func sameSalePayload(s Sale, c canonicalSale) bool {
	if s.ReversesSaleID != nil || s.BuyerID != c.BuyerID || s.Total != c.Total ||
		len(s.ScrapLines) != len(c.ScrapLines) || len(s.UsedLines) != len(c.UsedLines) {
		return false
	}
	for i, line := range s.ScrapLines {
		want := c.ScrapLines[i]
		if line.MaterialID != want.MaterialID || line.Kg != want.Kg ||
			line.PricePerKg != want.PricePerKg {
			return false
		}
	}
	for i, line := range s.UsedLines {
		want := c.UsedLines[i]
		if line.Model != want.Model || line.Units != want.Units ||
			line.PricePerUnit != want.PricePerUnit {
			return false
		}
	}
	return true
}

// CreateSale issues one CH document for the warehouse (S1-S11). The canonical payload is
// checked first: an exact replay returns the persisted document (200 at the boundary), and
// a different payload under the same operation key is retry_conflict. The buyer, the
// number, the series, the amounts and the balances are the database's.
func (s *Store) CreateSale(ctx context.Context, actor auth.Identity, in SaleInput) (Sale, bool, error) {
	if ctx == nil || s == nil || s.pool == nil {
		return Sale{}, false, ErrUnavailable
	}
	if !WarehouseAdmin(actor) {
		return Sale{}, false, ErrForbidden
	}
	canonical, err := ValidateSale(in)
	if err != nil {
		return Sale{}, false, err
	}
	ctx, cancel := context.WithTimeout(ctx, writeTimeout)
	defer cancel()
	tx, err := s.beginWrite(ctx)
	if err != nil {
		return Sale{}, false, err
	}
	defer rollback(tx)
	if err = checkAssignment(ctx, tx, actor); err != nil {
		return Sale{}, false, err
	}
	if _, err = tx.Exec(ctx, "SELECT pg_advisory_xact_lock($1)", saleLock(canonical.OperationKey)); err != nil {
		return Sale{}, false, fail(ctx)
	}
	var existingID int64
	err = tx.QueryRow(ctx, "SELECT id FROM scrap_sales WHERE operation_key=$1",
		canonical.OperationKey).Scan(&existingID)
	if err == nil {
		existing, err := readSale(ctx, tx, existingID)
		if err != nil {
			return Sale{}, false, err
		}
		if !sameSalePayload(existing, canonical) {
			return Sale{}, false, ErrRetryConflict
		}
		if err = tx.Commit(ctx); err != nil {
			return Sale{}, false, fail(ctx)
		}
		return existing, true, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return Sale{}, false, fail(ctx)
	}
	var id int64
	if err = tx.QueryRow(ctx, `INSERT INTO scrap_sales(operation_key,buyer_id,total,
 issued_by_account_id) VALUES($1,$2,$3::numeric,$4) RETURNING id`,
		canonical.OperationKey, canonical.BuyerID, canonical.Total,
		int64(actor.AccountID)).Scan(&id); err != nil {
		return Sale{}, false, saleWriteError(ctx, err)
	}
	for _, line := range canonical.ScrapLines {
		if _, err = tx.Exec(ctx, `INSERT INTO scrap_sale_scrap_lines(sale_id,material_id,
 kg,price_per_kg) VALUES($1,$2,$3::numeric,$4::numeric)`,
			id, int16(line.MaterialID), line.Kg, line.PricePerKg); err != nil {
			return Sale{}, false, saleWriteError(ctx, err)
		}
	}
	for _, line := range canonical.UsedLines {
		if _, err = tx.Exec(ctx, `INSERT INTO scrap_sale_used_lines(sale_id,model,units,
 price_per_unit) VALUES($1,$2,$3,$4::numeric)`,
			id, line.Model, line.Units, line.PricePerUnit); err != nil {
			return Sale{}, false, saleWriteError(ctx, err)
		}
	}
	sale, err := readSale(ctx, tx, id)
	if err != nil {
		return Sale{}, false, err
	}
	if err = tx.Commit(ctx); err != nil {
		return Sale{}, false, saleWriteError(ctx, err)
	}
	return sale, false, nil
}

// CorrectSale appends the negative counter-document of one persisted sale (S8). The client
// never supplies lines or amounts: they are derived from the persisted original, so a
// partial reversal is impossible. The operation key is replay-aware, the target is locked
// before it is judged, and a sale is corrected at most once.
func (s *Store) CorrectSale(ctx context.Context, actor auth.Identity, id int64,
	operationKey, motive string) (Sale, bool, error) {
	if ctx == nil || s == nil || s.pool == nil {
		return Sale{}, false, ErrUnavailable
	}
	if !WarehouseAdmin(actor) {
		return Sale{}, false, ErrForbidden
	}
	if id < 1 {
		return Sale{}, false, ErrInvalid
	}
	if !ValidOperationKey(operationKey) {
		return Sale{}, false, ErrInvalid
	}
	canonicalMotive, ok := CanonicalMotive(motive)
	if !ok {
		return Sale{}, false, ErrInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, writeTimeout)
	defer cancel()
	tx, err := s.beginWrite(ctx)
	if err != nil {
		return Sale{}, false, err
	}
	defer rollback(tx)
	if err = checkAssignment(ctx, tx, actor); err != nil {
		return Sale{}, false, err
	}
	if _, err = tx.Exec(ctx, "SELECT pg_advisory_xact_lock($1)", saleLock(operationKey)); err != nil {
		return Sale{}, false, fail(ctx)
	}
	var existingID int64
	err = tx.QueryRow(ctx, "SELECT id FROM scrap_sales WHERE operation_key=$1",
		operationKey).Scan(&existingID)
	if err == nil {
		existing, err := readSale(ctx, tx, existingID)
		if err != nil {
			return Sale{}, false, err
		}
		if existing.ReversesSaleID == nil || *existing.ReversesSaleID != id ||
			existing.Motive != canonicalMotive {
			return Sale{}, false, ErrRetryConflict
		}
		if err = tx.Commit(ctx); err != nil {
			return Sale{}, false, fail(ctx)
		}
		return existing, true, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return Sale{}, false, fail(ctx)
	}
	var buyerID int64
	var total string
	var reverses *int64
	var alreadyCorrected bool
	err = tx.QueryRow(ctx, `SELECT sale.buyer_id,sale.total::text,sale.reverses_sale_id,
  EXISTS(SELECT 1 FROM scrap_sales counter WHERE counter.reverses_sale_id=sale.id)
 FROM scrap_sales sale WHERE sale.id=$1 FOR UPDATE`, id).
		Scan(&buyerID, &total, &reverses, &alreadyCorrected)
	if errors.Is(err, pgx.ErrNoRows) {
		return Sale{}, false, ErrNotFound
	}
	if err != nil {
		return Sale{}, false, fail(ctx)
	}
	if reverses != nil || alreadyCorrected {
		return Sale{}, false, ErrAlreadyCorrected
	}
	original, err := readSale(ctx, tx, id)
	if err != nil {
		return Sale{}, false, err
	}
	negativeTotal := "-" + total
	var newID int64
	if err = tx.QueryRow(ctx, `INSERT INTO scrap_sales(operation_key,buyer_id,total,
 reverses_sale_id,motive,issued_by_account_id) VALUES($1,$2,$3::numeric,$4,$5,$6) RETURNING id`,
		operationKey, buyerID, negativeTotal, id, canonicalMotive,
		int64(actor.AccountID)).Scan(&newID); err != nil {
		return Sale{}, false, saleWriteError(ctx, err)
	}
	for _, line := range original.ScrapLines {
		if _, err = tx.Exec(ctx, `INSERT INTO scrap_sale_scrap_lines(sale_id,material_id,
 kg,price_per_kg) VALUES($1,$2,$3::numeric,$4::numeric)`,
			newID, int16(line.MaterialID), "-"+line.Kg, line.PricePerKg); err != nil {
			return Sale{}, false, saleWriteError(ctx, err)
		}
	}
	for _, line := range original.UsedLines {
		if _, err = tx.Exec(ctx, `INSERT INTO scrap_sale_used_lines(sale_id,model,units,
 price_per_unit) VALUES($1,$2,$3,$4::numeric)`,
			newID, line.Model, -line.Units, line.PricePerUnit); err != nil {
			return Sale{}, false, saleWriteError(ctx, err)
		}
	}
	counter, err := readSale(ctx, tx, newID)
	if err != nil {
		return Sale{}, false, err
	}
	if err = tx.Commit(ctx); err != nil {
		return Sale{}, false, saleWriteError(ctx, err)
	}
	return counter, false, nil
}

// ReadSalePaper reads one persisted CH document for its paper: the sale and its lines in
// the same snapshot as the buyer's contact, the issuing location's name, the issuing
// account's display name and the numbers of the sale and counter-document they point at.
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
	var paper SalePaper
	paper.Sale = sale
	err = tx.QueryRow(ctx, `SELECT coalesce(buyer.contact,''),account.display_name,location.name,
  coalesce((SELECT original.number FROM scrap_sales original WHERE original.id=sale.reverses_sale_id),''),
  coalesce((SELECT counter.number FROM scrap_sales counter WHERE counter.reverses_sale_id=sale.id),'')
 FROM scrap_sales sale
 JOIN scrap_buyers buyer ON buyer.id=sale.buyer_id
 JOIN auth_accounts account ON account.id=sale.issued_by_account_id
 JOIN locations location ON location.id=sale.location_id
 WHERE sale.id=$1`, id).Scan(&paper.BuyerContact, &paper.IssuedByDisplayName, &paper.Issuer,
		&paper.ReversesSaleNumber, &paper.CorrectedByNumber)
	if errors.Is(err, pgx.ErrNoRows) {
		return SalePaper{}, ErrNotFound
	}
	if err != nil {
		return SalePaper{}, fail(ctx)
	}
	if err = tx.Commit(ctx); err != nil {
		return SalePaper{}, fail(ctx)
	}
	return paper, nil
}

// ListSales reads one newest-first page of the warehouse sales history (sales and their
// counter-documents).
func (s *Store) ListSales(ctx context.Context, actor auth.Identity, q SaleQuery) (SalePage, error) {
	if ctx == nil || s == nil || s.pool == nil {
		return SalePage{}, ErrUnavailable
	}
	if !WarehouseAdmin(actor) {
		return SalePage{}, ErrForbidden
	}
	if !ValidPage(q.Page, q.PageSize) {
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
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM scrap_sales`).Scan(&result.TotalSales); err != nil {
		return SalePage{}, fail(ctx)
	}
	rows, err := tx.Query(ctx, `SELECT sale.id,sale.number,sale.buyer_id,buyer.name,sale.issued_at,
  sale.total::text,sale.reverses_sale_id,
  (SELECT counter.id FROM scrap_sales counter WHERE counter.reverses_sale_id=sale.id)
 FROM scrap_sales sale JOIN scrap_buyers buyer ON buyer.id=sale.buyer_id
 ORDER BY sale.issued_at DESC,sale.id DESC LIMIT $1 OFFSET $2`,
		int64(q.PageSize), int64(q.Page-1)*int64(q.PageSize))
	if err != nil {
		return SalePage{}, fail(ctx)
	}
	for rows.Next() {
		var row SaleSummary
		if err := rows.Scan(&row.ID, &row.Number, &row.BuyerID, &row.BuyerName, &row.IssuedAt,
			&row.Total, &row.ReversesSaleID, &row.CorrectedBy); err != nil {
			rows.Close()
			return SalePage{}, fail(ctx)
		}
		result.Sales = append(result.Sales, row)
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

// ReadSale reads one persisted CH document with its lines and its correction state.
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

func readSale(ctx context.Context, q querier, id int64) (Sale, error) {
	var sale Sale
	err := q.QueryRow(ctx, `SELECT sale.id,sale.number,sale.buyer_id,buyer.name,sale.issued_at,
  sale.issued_by_account_id,sale.total::text,sale.reverses_sale_id,sale.motive,
  (SELECT counter.id FROM scrap_sales counter WHERE counter.reverses_sale_id=sale.id)
 FROM scrap_sales sale JOIN scrap_buyers buyer ON buyer.id=sale.buyer_id WHERE sale.id=$1`, id).
		Scan(&sale.ID, &sale.Number, &sale.BuyerID, &sale.BuyerName, &sale.IssuedAt,
			&sale.IssuedByAccountID, &sale.Total, &sale.ReversesSaleID, &sale.Motive,
			&sale.CorrectedBy)
	if errors.Is(err, pgx.ErrNoRows) {
		return Sale{}, ErrNotFound
	}
	if err != nil {
		return Sale{}, fail(ctx)
	}
	sale.ScrapLines = []SaleScrapLine{}
	rows, err := q.Query(ctx, `SELECT line.material_id,material.name,line.kg::text,
  line.price_per_kg::text,line.amount::text
 FROM scrap_sale_scrap_lines line JOIN materials material ON material.id=line.material_id
 WHERE line.sale_id=$1 ORDER BY line.material_id`, id)
	if err != nil {
		return Sale{}, fail(ctx)
	}
	for rows.Next() {
		var line SaleScrapLine
		if err := rows.Scan(&line.MaterialID, &line.Material, &line.Kg, &line.PricePerKg,
			&line.Amount); err != nil {
			rows.Close()
			return Sale{}, fail(ctx)
		}
		sale.ScrapLines = append(sale.ScrapLines, line)
	}
	if rows.Err() != nil {
		rows.Close()
		return Sale{}, fail(ctx)
	}
	rows.Close()
	sale.UsedLines = []SaleUsedLine{}
	rows, err = q.Query(ctx, `SELECT model,units,price_per_unit::text,amount::text
 FROM scrap_sale_used_lines WHERE sale_id=$1 ORDER BY model COLLATE "C"`, id)
	if err != nil {
		return Sale{}, fail(ctx)
	}
	for rows.Next() {
		var line SaleUsedLine
		if err := rows.Scan(&line.Model, &line.Units, &line.PricePerUnit, &line.Amount); err != nil {
			rows.Close()
			return Sale{}, fail(ctx)
		}
		sale.UsedLines = append(sale.UsedLines, line)
	}
	if rows.Err() != nil {
		rows.Close()
		return Sale{}, fail(ctx)
	}
	rows.Close()
	if sale.ID < 1 || sale.IssuedAt.IsZero() || sale.BuyerID < 1 || sale.Number == "" {
		return Sale{}, ErrUnavailable
	}
	return sale, nil
}

// saleWriteError publishes the database's own decision of a sale write. LM077 is the
// insufficient-stock refusal and carries the key and the two numbers in its detail; the
// second correction is already_corrected; every other domain refusal is invalid.
func saleWriteError(ctx context.Context, err error) error {
	if err == nil {
		return nil
	}
	if ctxErr := ctx.Err(); ctxErr != nil {
		return ctxErr
	}
	if pg := pgError(err); pg != nil {
		switch pg.Code {
		case "LM077":
			parts := strings.SplitN(pg.Detail, ":", 4)
			if len(parts) == 4 && (parts[0] == "scrap" || parts[0] == "used") {
				insufficient := &InsufficientStock{Kind: parts[0], Available: parts[2],
					Requested: parts[3]}
				if parts[0] == "scrap" {
					id, err := strconv.ParseInt(parts[1], 10, 64)
					if err != nil || id < 1 {
						return ErrUnavailable
					}
					insufficient.MaterialID = id
				} else {
					insufficient.Model = parts[1]
				}
				return insufficient
			}
			return ErrUnavailable
		case "LM080":
			return ErrAlreadyCorrected
		case "LM070", "LM071", "LM072", "LM073", "LM074", "LM075", "LM076", "LM078",
			"23503", "23514", "22001", "22003", "22P02":
			return ErrInvalid
		}
		if pg.Code == "23505" {
			switch pg.ConstraintName {
			case "scrap_sales_single_reversal":
				return ErrAlreadyCorrected
			case "scrap_sales_operation_key_key":
				return ErrRetryConflict
			case "scrap_sales_number_key":
				return ErrConflict
			default:
				return ErrInvalid
			}
		}
	}
	return ErrUnavailable
}
