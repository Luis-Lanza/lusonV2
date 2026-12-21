package chatarra

import (
	"context"
	"strconv"

	"luson/api/internal/auth"
)

// Balances reads the warehouse's real balances (S3, S11): the four scrap materials with
// closed settlement deliveries, net sold and available, and one page of used models read
// from used_battery_stock() at the warehouse with the sold term and the available sum.
// The search is a literal filter over used model codes.
func (s *Store) Balances(ctx context.Context, actor auth.Identity, q BalanceQuery) (BalancePage, error) {
	if ctx == nil || s == nil || s.pool == nil {
		return BalancePage{}, ErrUnavailable
	}
	if !WarehouseAdmin(actor) {
		return BalancePage{}, ErrForbidden
	}
	if !ValidListQuery(q.Search, q.Page, q.PageSize) {
		return BalancePage{}, ErrInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, readTimeout)
	defer cancel()
	if err := checkAssignment(ctx, s.pool, actor); err != nil {
		return BalancePage{}, err
	}
	tx, err := s.snapshot(ctx)
	if err != nil {
		return BalancePage{}, err
	}
	defer rollback(tx)
	result := BalancePage{Scrap: []ScrapBalance{}, Used: []UsedBalance{}, Page: q.Page,
		PageSize: q.PageSize}
	rows, err := tx.Query(ctx, `SELECT material.id,material.name,
  coalesce(delivered.kg,0)::numeric(12,3)::text,
  coalesce(sold.kg,0)::numeric(12,3)::text,
  (coalesce(delivered.kg,0)-coalesce(sold.kg,0))::numeric(12,3)::text
 FROM materials material
 LEFT JOIN (
  SELECT sheet.material_id,sum(sheet.delivered_quantity) AS kg
  FROM closing_material_delivery sheet
  JOIN branch_closings closing ON closing.id=sheet.closing_id
  WHERE closing.status='closed' AND sheet.kind='scrap'
    AND sheet.delivered_quantity IS NOT NULL
  GROUP BY sheet.material_id
 ) delivered ON delivered.material_id=material.id
 LEFT JOIN (
  SELECT line.material_id,sum(line.kg) AS kg
  FROM scrap_sale_scrap_lines line GROUP BY line.material_id
 ) sold ON sold.material_id=material.id
 ORDER BY material.id`)
	if err != nil {
		return BalancePage{}, fail(ctx)
	}
	for rows.Next() {
		var row ScrapBalance
		if err := rows.Scan(&row.MaterialID, &row.Material, &row.Delivered, &row.Sold,
			&row.Available); err != nil {
			rows.Close()
			return BalancePage{}, fail(ctx)
		}
		if row.MaterialID < 1 || row.Material == "" ||
			!canonicalWeightText(row.Delivered) || !canonicalWeightText(row.Sold) ||
			!canonicalWeightText(row.Available) {
			rows.Close()
			return BalancePage{}, ErrUnavailable
		}
		result.Scrap = append(result.Scrap, row)
	}
	if rows.Err() != nil {
		rows.Close()
		return BalancePage{}, fail(ctx)
	}
	rows.Close()
	pattern := literalPattern(q.Search)
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM used_battery_stock() stock
 WHERE stock.location_id=1 AND ($1='' OR stock.model ILIKE $1 ESCAPE '\')`,
		pattern).Scan(&result.TotalUsed); err != nil {
		return BalancePage{}, fail(ctx)
	}
	rows, err = tx.Query(ctx, `SELECT stock.model,stock.delivered::text,
  stock.factory_returns::text,stock.loans_returned::text,stock.loans_given::text,
  stock.sold::text,stock.available::text
 FROM used_battery_stock() stock
 WHERE stock.location_id=1 AND ($1='' OR stock.model ILIKE $1 ESCAPE '\')
 ORDER BY stock.model COLLATE "C" LIMIT $2 OFFSET $3`,
		pattern, int64(q.PageSize), int64(q.Page-1)*int64(q.PageSize))
	if err != nil {
		return BalancePage{}, fail(ctx)
	}
	for rows.Next() {
		var row UsedBalance
		if err := rows.Scan(&row.Model, &row.Delivered, &row.FactoryReturns,
			&row.LoansReturned, &row.LoansGiven, &row.Sold, &row.Available); err != nil {
			rows.Close()
			return BalancePage{}, fail(ctx)
		}
		model, ok := CanonicalSaleModel(row.Model)
		if !ok || model != row.Model || !canonicalIntegerText(row.Delivered) ||
			!canonicalIntegerText(row.FactoryReturns) ||
			!canonicalIntegerText(row.LoansReturned) ||
			!canonicalIntegerText(row.LoansGiven) ||
			!canonicalIntegerText(row.Sold) ||
			!canonicalIntegerText(row.Available) ||
			(len(result.Used) > 0 && row.Model <= result.Used[len(result.Used)-1].Model) {
			rows.Close()
			return BalancePage{}, ErrUnavailable
		}
		result.Used = append(result.Used, row)
	}
	if rows.Err() != nil {
		rows.Close()
		return BalancePage{}, fail(ctx)
	}
	rows.Close()
	if err = tx.Commit(ctx); err != nil {
		return BalancePage{}, fail(ctx)
	}
	return result, nil
}

// Ingresos reads the history of material deliveries of closed settlements (S2, S3): one
// row per closed settlement with at least one positive delivered line, newest first, with
// the branch, the closing, the cut and closed dates and both line kinds. A live
// settlement (open, proposed or rejected) delivers nothing and is absent.
func (s *Store) Ingresos(ctx context.Context, actor auth.Identity, q IngresoQuery) (IngresoPage, error) {
	if ctx == nil || s == nil || s.pool == nil {
		return IngresoPage{}, ErrUnavailable
	}
	if !WarehouseAdmin(actor) {
		return IngresoPage{}, ErrForbidden
	}
	if !ValidListQuery(q.Search, q.Page, q.PageSize) {
		return IngresoPage{}, ErrInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, readTimeout)
	defer cancel()
	if err := checkAssignment(ctx, s.pool, actor); err != nil {
		return IngresoPage{}, err
	}
	tx, err := s.snapshot(ctx)
	if err != nil {
		return IngresoPage{}, err
	}
	defer rollback(tx)
	result := IngresoPage{Page: q.Page, PageSize: q.PageSize, Ingresos: []Ingreso{}}
	pattern := literalPattern(q.Search)
	const filter = ` WHERE closing.status='closed'
  AND EXISTS (SELECT 1 FROM closing_material_delivery sheet
      WHERE sheet.closing_id=closing.id AND sheet.delivered_quantity IS NOT NULL
        AND sheet.delivered_quantity > 0)
  AND ($1='' OR location.name ILIKE $1 ESCAPE '\' OR closing.id::text ILIKE $1 ESCAPE '\')`
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM branch_closings closing
 JOIN locations location ON location.id=closing.branch_location_id`+filter,
		pattern).Scan(&result.TotalIngresos); err != nil {
		return IngresoPage{}, fail(ctx)
	}
	rows, err := tx.Query(ctx, `SELECT closing.id,closing.branch_location_id,location.name,
  closing.cut_at,closing.closed_at
 FROM branch_closings closing
 JOIN locations location ON location.id=closing.branch_location_id`+filter+`
 ORDER BY closing.cut_at DESC,closing.id DESC LIMIT $2 OFFSET $3`,
		pattern, int64(q.PageSize), int64(q.Page-1)*int64(q.PageSize))
	if err != nil {
		return IngresoPage{}, fail(ctx)
	}
	ids := make([]int64, 0, q.PageSize)
	index := make(map[int64]int)
	for rows.Next() {
		var entry Ingreso
		if err := rows.Scan(&entry.ClosingID, &entry.BranchLocationID, &entry.BranchName,
			&entry.CutAt, &entry.ClosedAt); err != nil {
			rows.Close()
			return IngresoPage{}, fail(ctx)
		}
		if entry.ClosingID < 1 || entry.BranchName == "" || entry.CutAt.IsZero() ||
			entry.ClosedAt == nil || entry.ClosedAt.IsZero() ||
			(len(result.Ingresos) > 0 &&
				entry.CutAt.After(result.Ingresos[len(result.Ingresos)-1].CutAt)) {
			rows.Close()
			return IngresoPage{}, ErrUnavailable
		}
		entry.Scrap = []IngresoScrap{}
		entry.Used = []IngresoUsed{}
		index[entry.ClosingID] = len(result.Ingresos)
		ids = append(ids, entry.ClosingID)
		result.Ingresos = append(result.Ingresos, entry)
	}
	if rows.Err() != nil {
		rows.Close()
		return IngresoPage{}, fail(ctx)
	}
	rows.Close()
	if len(ids) > 0 {
		rows, err = tx.Query(ctx, `SELECT sheet.closing_id,sheet.kind,
  coalesce(sheet.material_id,0),coalesce(material.name,''),coalesce(sheet.model,''),
  sheet.delivered_quantity::numeric(12,3)::text
 FROM closing_material_delivery sheet
 JOIN branch_closings closing ON closing.id=sheet.closing_id
 LEFT JOIN materials material ON material.id=sheet.material_id
 WHERE sheet.closing_id = ANY($1) AND closing.status='closed'
   AND sheet.delivered_quantity IS NOT NULL AND sheet.delivered_quantity > 0
 ORDER BY sheet.closing_id,(sheet.kind <> 'used'),sheet.model COLLATE "C",sheet.material_id`,
			ids)
		if err != nil {
			return IngresoPage{}, fail(ctx)
		}
		for rows.Next() {
			var closingID, materialID int64
			var kind, materialName, model, quantity string
			if err := rows.Scan(&closingID, &kind, &materialID, &materialName, &model,
				&quantity); err != nil {
				rows.Close()
				return IngresoPage{}, fail(ctx)
			}
			position, ok := index[closingID]
			if !ok || !canonicalWeightText(quantity) {
				rows.Close()
				return IngresoPage{}, ErrUnavailable
			}
			entry := &result.Ingresos[position]
			switch kind {
			case "used":
				milli, ok := milliOf(quantity)
				if !ok || milli <= 0 || milli%1000 != 0 {
					rows.Close()
					return IngresoPage{}, ErrUnavailable
				}
				canonical, ok := CanonicalSaleModel(model)
				if !ok || canonical != model {
					rows.Close()
					return IngresoPage{}, ErrUnavailable
				}
				entry.Used = append(entry.Used, IngresoUsed{Model: model, Units: milli / 1000})
			case "scrap":
				if materialID < 1 || materialName == "" {
					rows.Close()
					return IngresoPage{}, ErrUnavailable
				}
				entry.Scrap = append(entry.Scrap, IngresoScrap{MaterialID: materialID,
					Material: materialName, Kg: quantity})
			default:
				rows.Close()
				return IngresoPage{}, ErrUnavailable
			}
		}
		if rows.Err() != nil {
			rows.Close()
			return IngresoPage{}, fail(ctx)
		}
		rows.Close()
	}
	if err = tx.Commit(ctx); err != nil {
		return IngresoPage{}, fail(ctx)
	}
	return result, nil
}

func canonicalWeightText(text string) bool {
	milli, ok := milliOf(text)
	return ok && milli >= 0 && weightText.MatchString(text)
}

func canonicalIntegerText(text string) bool {
	if text == "" || text[0] == '+' || (len(text) > 1 && text[0] == '0') {
		return false
	}
	value, err := strconv.ParseInt(text, 10, 64)
	return err == nil && strconv.FormatInt(value, 10) == text
}
