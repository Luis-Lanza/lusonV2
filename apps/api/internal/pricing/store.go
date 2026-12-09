package pricing

import (
	"context"
	"errors"
	"strings"
	"sync"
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

// checkAssignment reuses creation's provisioned-account binding: a positive
// location id alone is not evidence that this account is assigned to it.
func checkAssignment(ctx context.Context, q querier, actor auth.Identity) error {
	var provisioned bool
	if err := q.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM auth_accounts WHERE id=$1 AND location_id=$2)", actor.AccountID, actor.Location.ID).Scan(&provisioned); err != nil {
		return fail(ctx)
	}
	if !provisioned {
		return ErrForbidden
	}
	return nil
}

// Matrix reads one page of the price list: the active branches, the catalogue
// identity of every admitted entry of one kind together with the attributes that kind
// has, and the prices the active branches hold. The actor guard and the
// provisioned-account binding are the write's, and the page is one count plus one page
// statement, so the total is the database's own number.
func (s *Store) Matrix(ctx context.Context, actor auth.Identity, q BranchQuery) (Matrix, error) {
	result := Matrix{Page: q.Page, PageSize: q.PageSize, Branches: []Branch{}, Rows: []Row{}}
	if ctx == nil || s == nil || s.pool == nil {
		return Matrix{}, ErrUnavailable
	}
	if !warehouseAdmin(actor) {
		return Matrix{}, ErrForbidden
	}
	// Every rejected page, size or filter stops here, before the first statement.
	if !ValidQuery(q) {
		return Matrix{}, ErrInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if err := checkAssignment(ctx, s.pool, actor); err != nil {
		return Matrix{}, err
	}
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return Matrix{}, fail(ctx)
	}
	defer func() {
		cleanup, done := context.WithTimeout(context.Background(), 5*time.Second)
		defer done()
		_ = tx.Rollback(cleanup)
	}()
	branches, err := loadBranches(ctx, tx)
	if err != nil {
		return Matrix{}, err
	}
	result.Branches = branches
	args := []any{literalPattern(q.Search), q.Brand, capacityArg(q.Capacity), string(q.Kind.Filter())}
	if tx.QueryRow(ctx, "SELECT count(*)"+matrixFilter, args...).Scan(&result.Total) != nil {
		return Matrix{}, fail(ctx)
	}
	args = append(args, int64(q.PageSize), int64(q.Page-1)*int64(q.PageSize))
	// A battery row aggregates its polarities in ascending order, so one matrix row
	// carries every polarity the battery exists in instead of one row per polarity. A
	// product declares no polarity, so the aggregate skips it instead of publishing an
	// array with a null inside.
	rows, err := tx.Query(ctx, `SELECT e.id,e.kind,coalesce(e.brand,''),coalesce(e.model,''),
  e.capacity_ah::text,coalesce(e.name,''),
  (SELECT array_agg(v.polarity ORDER BY v.polarity) FROM catalog_variants v
   WHERE v.catalog_entry_id=e.id AND v.polarity IS NOT NULL)`+
		matrixFilter+` ORDER BY e.id LIMIT $5 OFFSET $6`, args...)
	if err != nil {
		return Matrix{}, fail(ctx)
	}
	admitted := make([]Row, 0, q.PageSize)
	ids := make([]int32, 0, q.PageSize)
	products := make([]int32, 0, q.PageSize)
	for rows.Next() {
		var item Row
		var entryKind, brand, model, name string
		var capacity *string
		if rows.Scan(&item.CatalogEntryID, &entryKind, &brand, &model, &capacity, &name,
			&item.Polarities) != nil {
			rows.Close()
			return Matrix{}, fail(ctx)
		}
		if item.CatalogEntryID < 1 ||
			(len(admitted) > 0 && item.CatalogEntryID <= admitted[len(admitted)-1].CatalogEntryID) {
			rows.Close()
			return Matrix{}, ErrUnavailable
		}
		item.Kind = catalog.Kind(entryKind)
		switch item.Kind {
		case catalog.BatteryKind:
			// A battery row is its battery attributes: a battery without them is a row
			// this contract could not have produced.
			if brand == "" || model == "" || capacity == nil || !validPolarities(item.Polarities) {
				rows.Close()
				return Matrix{}, ErrUnavailable
			}
			item.Brand, item.Model = brand, model
			if item.Capacity, err = catalog.ParseDecimal(*capacity); err != nil {
				rows.Close()
				return Matrix{}, ErrUnavailable
			}
			if item.Cells, err = cellsOf(item.CatalogEntryID); err != nil {
				rows.Close()
				return Matrix{}, err
			}
		case catalog.OtherKind:
			// A product row is its free name and the summary of its typed fields, and it
			// carries no battery attribute: a product with one is not a row this
			// catalogue could have produced.
			if name == "" || capacity != nil || brand != "" || model != "" || len(item.Polarities) != 0 {
				rows.Close()
				return Matrix{}, ErrUnavailable
			}
			item.Name = name
			products = append(products, int32(item.CatalogEntryID))
		default:
			rows.Close()
			return Matrix{}, ErrUnavailable
		}
		item.Prices = []Price{}
		admitted = append(admitted, item)
		ids = append(ids, int32(item.CatalogEntryID))
	}
	if rows.Err() != nil {
		rows.Close()
		return Matrix{}, fail(ctx)
	}
	rows.Close()
	// A product's detail is the summary of its typed fields, read in one statement for
	// the whole page, so a row shows what the catalogue holds instead of a second
	// composition of it.
	if len(products) > 0 {
		fields, err := catalog.ReadFields(ctx, tx, products)
		if err != nil {
			return Matrix{}, ErrUnavailable
		}
		for i := range admitted {
			if admitted[i].Kind != catalog.OtherKind {
				continue
			}
			admitted[i].Detail = catalog.ProductDetail(admitted[i].Name, fields[int(admitted[i].CatalogEntryID)])
		}
	}
	if len(ids) > 0 {
		if err := loadPrices(ctx, tx, branches, ids, admitted); err != nil {
			return Matrix{}, err
		}
	}
	result.Rows = admitted
	if tx.Commit(ctx) != nil {
		return Matrix{}, fail(ctx)
	}
	return result, nil
}

// validPolarities admits the aggregated polarities of one battery: at least one, at
// most both, each of them L or R and in ascending order, so the client never has to
// sort or de-duplicate them.
func validPolarities(polarities []string) bool {
	if len(polarities) < 1 || len(polarities) > 2 {
		return false
	}
	previous := ""
	for _, polarity := range polarities {
		if (polarity != "L" && polarity != "R") || polarity <= previous {
			return false
		}
		previous = polarity
	}
	return true
}

// matrixFilter is shared by the count and the page, so both answer the same question.
// One page is one kind, and the absent kind is the battery listing every caller had.
// The capacity is a nullable numeric parameter: an absent filter never casts an empty
// string. The search reads the battery columns every caller already had, plus the free
// name and everything a product row displays of its typed fields - the name of the
// field, its unit and its value - because a term a row shows must answer that row. A
// typed field only ever belongs to a product, so the battery page answers exactly what
// it answered before. The matrix is a list of entries, so the filter never looks at a
// polarity and never lists a retired entry.
const matrixFilter = ` FROM catalog_entries e
 WHERE e.deleted_at IS NULL AND e.kind = $4
 AND ($1='' OR e.brand ILIKE $1 ESCAPE '\' OR e.model ILIKE $1 ESCAPE '\' OR e.name ILIKE $1 ESCAPE '\'
  OR EXISTS (SELECT 1 FROM catalog_entry_fields f WHERE f.catalog_entry_id=e.id
   AND (f.name ILIKE $1 ESCAPE '\' OR f.unit ILIKE $1 ESCAPE '\'
    OR f.text_value ILIKE $1 ESCAPE '\' OR (f.kind='number' AND f.number_value::text ILIKE $1 ESCAPE '\')
    OR (f.kind='number' AND f.unit IS NOT NULL
     AND (trim_scale(f.number_value)::text || ' ' || f.unit) ILIKE $1 ESCAPE '\'))))
 AND ($2='' OR e.brand=$2) AND ($3::numeric IS NULL OR e.capacity_ah=$3::numeric)`

// loadBranches reads the active branches of the matrix in id order. The warehouse is
// not a sale branch and a retired branch has no sale prices, so neither is listed.
func loadBranches(ctx context.Context, q querier) ([]Branch, error) {
	rows, err := q.Query(ctx, "SELECT id,name FROM locations WHERE id>=$1 AND deleted_at IS NULL ORDER BY id", firstBranchID)
	if err != nil {
		return nil, fail(ctx)
	}
	defer rows.Close()
	branches := make([]Branch, 0, 4)
	for rows.Next() {
		var item Branch
		if rows.Scan(&item.ID, &item.Name) != nil {
			return nil, fail(ctx)
		}
		if item.ID < firstBranchID || item.Name == "" ||
			(len(branches) > 0 && item.ID <= branches[len(branches)-1].ID) {
			return nil, ErrUnavailable
		}
		branches = append(branches, item)
	}
	if rows.Err() != nil {
		return nil, fail(ctx)
	}
	return branches, nil
}

// loadPrices attaches the persisted pairs of one page to its rows. Only the listed
// active branches are read: a price of a retired branch is still persisted (prices are
// never deleted) but it is no longer a sale price of this matrix.
func loadPrices(ctx context.Context, q querier, branches []Branch, ids []int32, page []Row) error {
	index := make(map[int64]int, len(page))
	for i, item := range page {
		index[item.CatalogEntryID] = i
	}
	active := make(map[int64]bool, len(branches))
	for _, item := range branches {
		active[item.ID] = true
	}
	rows, err := q.Query(ctx, `SELECT p.catalog_entry_id,p.branch_location_id,p.min_price::text,p.suggested_price::text,
  p.updated_at,p.updated_by_account_id,a.display_name
 FROM branch_prices p
 JOIN locations l ON l.id=p.branch_location_id AND l.deleted_at IS NULL
 JOIN auth_accounts a ON a.id=p.updated_by_account_id
 WHERE p.catalog_entry_id = ANY($1::integer[])
 ORDER BY p.catalog_entry_id,p.branch_location_id`, ids)
	if err != nil {
		return fail(ctx)
	}
	defer rows.Close()
	var previousEntry int64
	var previousBranch int64
	for rows.Next() {
		var entryID int64
		var price Price
		var min, suggested string
		if rows.Scan(&entryID, &price.BranchLocationID, &min, &suggested, &price.UpdatedAt,
			&price.UpdatedByAccountID, &price.UpdatedByDisplayName) != nil {
			return fail(ctx)
		}
		money, err := ParseMoney(min)
		if err != nil || string(money) != min {
			return ErrUnavailable
		}
		price.MinPrice = money
		if money, err = ParseMoney(suggested); err != nil || string(money) != suggested ||
			!money.AtLeast(price.MinPrice) {
			return ErrUnavailable
		}
		price.SuggestedPrice = money
		position, known := index[entryID]
		if !known || !active[price.BranchLocationID] || price.BranchLocationID < firstBranchID ||
			price.UpdatedAt.IsZero() || price.UpdatedByAccountID < 1 ||
			(entryID == previousEntry && price.BranchLocationID <= previousBranch) {
			return ErrUnavailable
		}
		previousEntry, previousBranch = entryID, price.BranchLocationID
		page[position].Prices = append(page[position].Prices, price)
	}
	if rows.Err() != nil {
		return fail(ctx)
	}
	return nil
}

// Write applies one price assignment atomically: every chosen branch receives the
// pair, or nothing is written at all. The warehouse administrator is the only
// admitted actor and the writing account is the session identity, never a value from
// the request. Rows are written in ascending branch order, which is the database's
// own lock order.
func (s *Store) Write(ctx context.Context, actor auth.Identity, input WriteInput) (WriteResult, error) {
	if ctx == nil || s == nil || s.pool == nil {
		return WriteResult{}, ErrUnavailable
	}
	if !warehouseAdmin(actor) {
		return WriteResult{}, ErrForbidden
	}
	canonical, err := ValidateWrite(input)
	if err != nil {
		return WriteResult{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return WriteResult{}, fail(ctx)
	}
	defer func() {
		cleanup, done := context.WithTimeout(context.Background(), 5*time.Second)
		defer done()
		_ = tx.Rollback(cleanup)
	}()
	if err := checkAssignment(ctx, tx, actor); err != nil {
		return WriteResult{}, err
	}
	known, err := entryExists(ctx, tx, canonical.CatalogEntryID)
	if err != nil {
		return WriteResult{}, err
	}
	if !known {
		return WriteResult{}, ErrInvalid
	}
	if err := checkBranches(ctx, tx, canonical.BranchIDs); err != nil {
		return WriteResult{}, err
	}
	for _, branchID := range canonical.BranchIDs {
		// The key is the catalogue entry, so one row per (branch, entry) is written and a
		// second write replaces it: the two polarities of a battery can never diverge, and
		// the single variant of a product needs no row of its own.
		if _, err := tx.Exec(ctx, `INSERT INTO branch_prices(branch_location_id,catalog_entry_id,min_price,suggested_price,updated_by_account_id,updated_at)
 VALUES($1,$2,$3,$4,$5,now())
 ON CONFLICT (branch_location_id,catalog_entry_id) DO UPDATE
 SET min_price=EXCLUDED.min_price,suggested_price=EXCLUDED.suggested_price,
     updated_by_account_id=EXCLUDED.updated_by_account_id,updated_at=EXCLUDED.updated_at`,
			int16(branchID), int32(canonical.CatalogEntryID), string(canonical.MinPrice),
			string(canonical.SuggestedPrice), int64(actor.AccountID)); err != nil {
			return WriteResult{}, mapFailure(ctx, err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return WriteResult{}, mapFailure(ctx, err)
	}
	return WriteResult{
		CatalogEntryID: canonical.CatalogEntryID,
		BranchIDs:      canonical.BranchIDs,
		MinPrice:       canonical.MinPrice,
		SuggestedPrice: canonical.SuggestedPrice,
	}, nil
}

// WholesaleMatrix reads one page of the wholesale list: every active battery of the
// catalogue with the amount the warehouse set for it, or its absence. The read reuses
// the matrix filter, so the search, the brand and the capacity answer exactly the
// batteries the price matrix answers; it reads no branch at all, because the amount
// belongs to the battery and to the warehouse. One page is always the battery kind, so
// the total is the database's own count of the batteries matching the filters.
func (s *Store) WholesaleMatrix(ctx context.Context, actor auth.Identity, q WholesaleQuery) (WholesaleMatrix, error) {
	result := WholesaleMatrix{Page: q.Page, PageSize: q.PageSize, Rows: []WholesaleRow{}}
	if ctx == nil || s == nil || s.pool == nil {
		return WholesaleMatrix{}, ErrUnavailable
	}
	if !warehouseAdmin(actor) {
		return WholesaleMatrix{}, ErrForbidden
	}
	// Every rejected page, size or filter stops here, before the first statement.
	if !ValidWholesaleQuery(q) {
		return WholesaleMatrix{}, ErrInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if err := checkAssignment(ctx, s.pool, actor); err != nil {
		return WholesaleMatrix{}, err
	}
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return WholesaleMatrix{}, fail(ctx)
	}
	defer func() {
		cleanup, done := context.WithTimeout(context.Background(), 5*time.Second)
		defer done()
		_ = tx.Rollback(cleanup)
	}()
	args := []any{literalPattern(q.Search), q.Brand, capacityArg(q.Capacity), string(catalog.BatteryKind)}
	if tx.QueryRow(ctx, "SELECT count(*)"+matrixFilter, args...).Scan(&result.Total) != nil {
		return WholesaleMatrix{}, fail(ctx)
	}
	args = append(args, int64(q.PageSize), int64(q.Page-1)*int64(q.PageSize))
	// The row is the battery, so its polarities are aggregated in ascending order and the
	// page carries one row per battery instead of one per polarity.
	rows, err := tx.Query(ctx, `SELECT e.id,coalesce(e.brand,''),coalesce(e.model,''),e.capacity_ah::text,
  (SELECT array_agg(v.polarity ORDER BY v.polarity) FROM catalog_variants v
   WHERE v.catalog_entry_id=e.id AND v.polarity IS NOT NULL)`+
		matrixFilter+` ORDER BY e.id LIMIT $5 OFFSET $6`, args...)
	if err != nil {
		return WholesaleMatrix{}, fail(ctx)
	}
	admitted := make([]WholesaleRow, 0, q.PageSize)
	ids := make([]int32, 0, q.PageSize)
	for rows.Next() {
		var item WholesaleRow
		var brand, model string
		var capacity *string
		if rows.Scan(&item.CatalogEntryID, &brand, &model, &capacity, &item.Polarities) != nil {
			rows.Close()
			return WholesaleMatrix{}, fail(ctx)
		}
		if item.CatalogEntryID < 1 ||
			(len(admitted) > 0 && item.CatalogEntryID <= admitted[len(admitted)-1].CatalogEntryID) {
			rows.Close()
			return WholesaleMatrix{}, ErrUnavailable
		}
		// A wholesale row is a battery: a row without its battery attributes is not a row
		// this contract could have produced, so it is never published partially.
		if brand == "" || model == "" || capacity == nil || !validPolarities(item.Polarities) {
			rows.Close()
			return WholesaleMatrix{}, ErrUnavailable
		}
		item.Brand, item.Model = brand, model
		if item.Capacity, err = catalog.ParseDecimal(*capacity); err != nil {
			rows.Close()
			return WholesaleMatrix{}, ErrUnavailable
		}
		if item.Cells, err = cellsOf(item.CatalogEntryID); err != nil {
			rows.Close()
			return WholesaleMatrix{}, err
		}
		admitted = append(admitted, item)
		ids = append(ids, int32(item.CatalogEntryID))
	}
	if rows.Err() != nil {
		rows.Close()
		return WholesaleMatrix{}, fail(ctx)
	}
	rows.Close()
	if len(ids) > 0 {
		if err := loadWholesale(ctx, tx, ids, admitted); err != nil {
			return WholesaleMatrix{}, err
		}
	}
	result.Rows = admitted
	if tx.Commit(ctx) != nil {
		return WholesaleMatrix{}, fail(ctx)
	}
	return result, nil
}

// loadWholesale attaches the persisted amount of one page to its rows. Only the batteries
// of the page are read, so a battery that was retired between two reads is never
// published from an amount it still holds. The amount is read with the account that wrote
// it, because the warehouse must be able to see who set it and when.
func loadWholesale(ctx context.Context, q querier, ids []int32, page []WholesaleRow) error {
	index := make(map[int64]int, len(page))
	for i, item := range page {
		index[item.CatalogEntryID] = i
	}
	rows, err := q.Query(ctx, `SELECT w.catalog_entry_id,w.price::text,w.updated_at,
  w.updated_by_account_id,a.display_name
 FROM wholesale_prices w
 JOIN auth_accounts a ON a.id=w.updated_by_account_id
 WHERE w.catalog_entry_id = ANY($1::integer[])
 ORDER BY w.catalog_entry_id`, ids)
	if err != nil {
		return fail(ctx)
	}
	defer rows.Close()
	var previousEntry int64
	for rows.Next() {
		var entryID int64
		var amount WholesalePrice
		var price string
		if rows.Scan(&entryID, &price, &amount.UpdatedAt, &amount.UpdatedByAccountID,
			&amount.UpdatedByDisplayName) != nil {
			return fail(ctx)
		}
		money, err := ParseMoney(price)
		if err != nil || string(money) != price {
			return ErrUnavailable
		}
		amount.Price = money
		position, known := index[entryID]
		if !known || entryID <= previousEntry || amount.UpdatedAt.IsZero() ||
			amount.UpdatedByAccountID < 1 {
			return ErrUnavailable
		}
		previousEntry = entryID
		page[position].Wholesale = &amount
	}
	if rows.Err() != nil {
		return fail(ctx)
	}
	return nil
}

// WriteWholesale sets the wholesale amount of one battery, atomically and idempotently.
// The warehouse administrator is the only admitted actor and the writing account is the
// session identity, never a value from the request. The amount is replaced in place: this
// store offers no deletion, because a wholesale price is replaced and never deleted
// (LM003), and a screen expresses an unticked destination by simply not calling it.
func (s *Store) WriteWholesale(ctx context.Context, actor auth.Identity, input WholesaleWrite) (WholesaleResult, error) {
	if ctx == nil || s == nil || s.pool == nil {
		return WholesaleResult{}, ErrUnavailable
	}
	if !warehouseAdmin(actor) {
		return WholesaleResult{}, ErrForbidden
	}
	canonical, err := ValidateWholesaleWrite(input)
	if err != nil {
		return WholesaleResult{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return WholesaleResult{}, fail(ctx)
	}
	defer func() {
		cleanup, done := context.WithTimeout(context.Background(), 5*time.Second)
		defer done()
		_ = tx.Rollback(cleanup)
	}()
	if err := checkAssignment(ctx, tx, actor); err != nil {
		return WholesaleResult{}, err
	}
	// The key is the catalogue entry, so a second write replaces the amount of the same
	// battery: the two polarities of one battery can never hold different wholesale
	// amounts, and what a battery was sold at wholesale is never erased.
	if _, err := tx.Exec(ctx, `INSERT INTO wholesale_prices(catalog_entry_id,price,updated_by_account_id,updated_at)
 VALUES($1,$2,$3,now())
 ON CONFLICT (catalog_entry_id) DO UPDATE
 SET price=EXCLUDED.price,updated_by_account_id=EXCLUDED.updated_by_account_id,
     updated_at=EXCLUDED.updated_at`,
		int32(canonical.CatalogEntryID), string(canonical.Price), int64(actor.AccountID)); err != nil {
		return WholesaleResult{}, mapFailure(ctx, err)
	}
	if err := tx.Commit(ctx); err != nil {
		return WholesaleResult{}, mapFailure(ctx, err)
	}
	return WholesaleResult{CatalogEntryID: canonical.CatalogEntryID, Price: canonical.Price}, nil
}

// entryExists refuses an unknown catalogue entry before any pair is written: an
// unknown id is a request error, and one assignment is applied completely or not at
// all. Both kinds are admitted, because a price belongs to the entry and an other
// product is one entry with one polarity-less variant.
func entryExists(ctx context.Context, q querier, entryID int64) (bool, error) {
	var known bool
	if err := q.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM catalog_entries WHERE id=$1)", int32(entryID)).Scan(&known); err != nil {
		return false, fail(ctx)
	}
	return known, nil
}

// checkBranches admits only the requested branches that exist and are still active.
// A retired branch is named by its id, because the client must know exactly which
// row to drop; an id that is not a branch at all is an invalid request.
func checkBranches(ctx context.Context, q querier, ids []int64) error {
	requested := make([]int16, len(ids))
	for i, id := range ids {
		requested[i] = int16(id)
	}
	rows, err := q.Query(ctx, "SELECT id,deleted_at IS NOT NULL FROM locations WHERE id = ANY($1::smallint[]) ORDER BY id", requested)
	if err != nil {
		return fail(ctx)
	}
	defer rows.Close()
	active := make(map[int64]bool, len(ids))
	retired := make(map[int64]bool, len(ids))
	for rows.Next() {
		var id int64
		var isRetired bool
		if rows.Scan(&id, &isRetired) != nil {
			return fail(ctx)
		}
		if isRetired {
			retired[id] = true
		} else {
			active[id] = true
		}
	}
	if rows.Err() != nil {
		return fail(ctx)
	}
	for _, id := range ids {
		if retired[id] {
			return &RetiredBranch{BranchID: id}
		}
		if !active[id] {
			return ErrInvalid
		}
	}
	return nil
}

// capacityArg turns the optional capacity filter into a nullable numeric parameter,
// so an absent filter never casts an empty string.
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

// cellsOf reads the three source cells of a catalogue entry. Cells belong to the
// preloaded source catalogue, so they are loaded and validated once there. A battery
// created after the seed has no source cells: an empty list is its correct answer, not
// a store failure. A broken embedded fixture keeps failing.
func cellsOf(entryID int64) ([]string, error) {
	cells.cache.Do(func() {
		source, err := catalog.Load()
		if err != nil {
			cells.err = err
			return
		}
		byEntry := make(map[int64][]string, len(source.Entries))
		for _, entry := range source.Entries {
			if len(entry.Cells) != 3 {
				cells.err = ErrUnavailable
				return
			}
			byEntry[int64(entry.ID)] = entry.Cells
		}
		cells.byEntry = byEntry
	})
	if cells.err != nil {
		return nil, ErrUnavailable
	}
	value, known := cells.byEntry[entryID]
	if !known {
		return []string{}, nil
	}
	return append([]string(nil), value...), nil
}

var cells struct {
	cache   sync.Once
	byEntry map[int64][]string
	err     error
}

// mapFailure publishes the database's own decision and nothing else: SQLSTATE is the
// only trusted evidence, and cancellation keeps its semantics.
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
		// LP00N: the sale scope guard and the replace-not-delete guard. A refused
		// amount, an unknown battery or an inactive branch is the same public
		// refusal, because the database decides it and the client cannot act on a
		// different answer.
		case "LP00N", "23503", "23514", "22003":
			return ErrInvalid
		// The wholesale price family of 088. LM001 (the entry is not a battery) and LM002
		// (the battery is retired) are the same public refusal as an unknown entry, because
		// the client cannot act on a different answer and nothing was written. LM004 is the
		// database's own copy of the store's actor guard, so it answers the refusal the
		// branch price matrix already gives a non-warehouse account instead of a new one.
		case "LM001", "LM002":
			return ErrInvalid
		case "LM004":
			return ErrForbidden
		}
	}
	return ErrUnavailable
}
