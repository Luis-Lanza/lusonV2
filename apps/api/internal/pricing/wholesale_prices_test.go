package pricing_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/auth"
	"luson/api/internal/catalog"
	"luson/api/internal/pricing"
)

// wholesaleSnapshot captures the only table this slice writes, so a refused write is
// proven to leave the stored amount exactly as it was.
func wholesaleSnapshot(t *testing.T, ctx context.Context, p *pgxpool.Pool) string {
	t.Helper()
	var data string
	if p.QueryRow(ctx, `SELECT coalesce(jsonb_agg(to_jsonb(w) ORDER BY w.catalog_entry_id),'[]'::jsonb)::text
 FROM wholesale_prices w`).Scan(&data) != nil {
		t.Fatal("wholesale snapshot failed")
	}
	return data
}

// storedWholesale reads the durable amount of one battery straight from the database.
func storedWholesale(t *testing.T, ctx context.Context, p *pgxpool.Pool, entryID int64) (string, int64) {
	t.Helper()
	var price string
	var account int64
	if p.QueryRow(ctx, `SELECT price::text,updated_by_account_id FROM wholesale_prices
 WHERE catalog_entry_id=$1`, int32(entryID)).Scan(&price, &account) != nil {
		t.Fatal("persisted wholesale price read failed")
	}
	return price, account
}

func wholesaleCount(t *testing.T, ctx context.Context, p *pgxpool.Pool) int64 {
	t.Helper()
	var n int64
	if p.QueryRow(ctx, "SELECT count(*) FROM wholesale_prices").Scan(&n) != nil {
		t.Fatal("wholesale count read failed")
	}
	return n
}

// batteryEntry seeds one battery with both polarities but no stock anywhere, so a
// fixture can retire it: a retired battery is never a wholesale target.
func batteryEntry(t *testing.T, ctx context.Context, p *pgxpool.Pool, model string) int64 {
	t.Helper()
	var entry int64
	if p.QueryRow(ctx, `INSERT INTO catalog_entries(kind,brand,model,capacity_ah)
 VALUES('battery','NUEVA',$1,40) RETURNING id`, model).Scan(&entry) != nil {
		t.Fatal("battery fixture setup failed")
	}
	for _, polarity := range []string{"L", "R"} {
		if _, err := p.Exec(ctx, `INSERT INTO catalog_variants(catalog_entry_id,polarity)
 VALUES($1,$2)`, entry, polarity); err != nil {
			t.Fatal("battery variant fixture setup failed")
		}
	}
	return entry
}

// TestWholesalePriceValidateWrite pins the pure write contract before any SQL is sent:
// one battery and one positive canonical amount, and nothing else.
func TestWholesalePriceValidateWrite(t *testing.T) {
	canonical, err := pricing.ValidateWholesaleWrite(pricing.WholesaleWrite{CatalogEntryID: 7, Price: "77777.7"})
	if err != nil || canonical.CatalogEntryID != 7 || canonical.Price != "77777.70" {
		t.Fatalf("a valid wholesale amount must be admitted and canonicalized: %+v %v", canonical, err)
	}
	for _, price := range []string{"77777", "77777.05", "0.01", "9999999999"} {
		if _, err := pricing.ValidateWholesaleWrite(pricing.WholesaleWrite{CatalogEntryID: 1, Price: pricing.Money(price)}); err != nil {
			t.Fatalf("%q must be an admitted amount: %v", price, err)
		}
	}
	for name, in := range map[string]pricing.WholesaleWrite{
		"zero_entry":        {CatalogEntryID: 0, Price: "1"},
		"negative_entry":    {CatalogEntryID: -1, Price: "1"},
		"entry_above_int32": {CatalogEntryID: 2147483648, Price: "1"},
		"empty_price":       {CatalogEntryID: 1, Price: ""},
		"zero_price":        {CatalogEntryID: 1, Price: "0"},
		"zero_decimals":     {CatalogEntryID: 1, Price: "0.00"},
		"negative_price":    {CatalogEntryID: 1, Price: "-1"},
		"signed_price":      {CatalogEntryID: 1, Price: "+1"},
		"padded_price":      {CatalogEntryID: 1, Price: "077777"},
		"precision_price":   {CatalogEntryID: 1, Price: "77777.777"},
		"exponent_price":    {CatalogEntryID: 1, Price: "7.7e4"},
		"grouped_price":     {CatalogEntryID: 1, Price: "77,777.77"},
		"wide_price":        {CatalogEntryID: 1, Price: "99999999999.00"},
	} {
		if _, err := pricing.ValidateWholesaleWrite(in); !errors.Is(err, pricing.ErrInvalid) {
			t.Fatalf("%s must be refused by validation", name)
		}
	}
}

// TestWholesalePriceValidQuery pins the read filter bounds of the wholesale list.
func TestWholesalePriceValidQuery(t *testing.T) {
	for name, tc := range map[string]struct {
		query pricing.WholesaleQuery
		ok    bool
	}{
		"defaults":     {pricing.WholesaleQuery{Page: 1, PageSize: 10}, true},
		"filters":      {pricing.WholesaleQuery{Search: "ns60", Brand: "TOYO", Capacity: "45", Page: 2, PageSize: 25}, true},
		"capacity_dec": {pricing.WholesaleQuery{Capacity: "6.5", Page: 1, PageSize: 50}, true},
		"bound_page":   {pricing.WholesaleQuery{Page: 1_000_000, PageSize: 10}, true},
		"zero_page":    {pricing.WholesaleQuery{Page: 0, PageSize: 10}, false},
		"page_bound":   {pricing.WholesaleQuery{Page: 1_000_001, PageSize: 10}, false},
		"size":         {pricing.WholesaleQuery{Page: 1, PageSize: 15}, false},
		"zero_size":    {pricing.WholesaleQuery{Page: 1, PageSize: 0}, false},
		"long_search":  {pricing.WholesaleQuery{Search: strings.Repeat("a", 129), Page: 1, PageSize: 10}, false},
		"nul_search":   {pricing.WholesaleQuery{Search: "a\x00b", Page: 1, PageSize: 10}, false},
		"bad_capacity": {pricing.WholesaleQuery{Capacity: "6,5", Page: 1, PageSize: 10}, false},
		"long_brand":   {pricing.WholesaleQuery{Brand: strings.Repeat("ñ", 129), Page: 1, PageSize: 10}, false},
	} {
		if got := pricing.ValidWholesaleQuery(tc.query); got != tc.ok {
			t.Fatalf("%s must be %v", name, tc.ok)
		}
	}
}

// TestWholesalePriceStoreGuards proves the wholesale surface fails closed on a missing
// dependency and that only the warehouse administrator is admitted, on the read and on
// the write, without touching the stored amount.
func TestWholesalePriceStoreGuards(t *testing.T) {
	ctx, p, s := fixture(t)
	in := pricing.WholesaleWrite{CatalogEntryID: 1, Price: "77777"}
	query := pricing.WholesaleQuery{Page: 1, PageSize: 10}
	nilPool := pricing.New(nil)
	var nilStore *pricing.Store
	for name, call := range map[string]func() error{
		"read_nil_pool":  func() error { _, err := nilPool.WholesaleMatrix(ctx, warehouse(), query); return err },
		"read_nil_ctx":   func() error { _, err := nilPool.WholesaleMatrix(nil, warehouse(), query); return err },
		"read_nil_store": func() error { _, err := nilStore.WholesaleMatrix(ctx, warehouse(), query); return err },
		"write_nil_pool": func() error { _, err := nilPool.WriteWholesale(ctx, warehouse(), in); return err },
		"write_nil_ctx":  func() error { _, err := nilPool.WriteWholesale(nil, warehouse(), in); return err },
		"write_nil_store": func() error {
			_, err := nilStore.WriteWholesale(ctx, warehouse(), in)
			return err
		},
	} {
		if err := call(); !errors.Is(err, pricing.ErrUnavailable) {
			t.Fatalf("%s must fail closed", name)
		}
	}
	pending := warehouse()
	pending.MustChangePassword = true
	for name, actor := range map[string]auth.Identity{
		"branch":          branch(),
		"branch_third":    {AccountID: 3, Location: auth.Location{ID: 3}},
		"warehouse_label": {AccountID: 2, Location: auth.Location{ID: 1}},
		"clerk":           {AccountID: 1, Location: auth.Location{ID: 2}},
		"unassigned":      {},
		"password_change": pending,
	} {
		before := wholesaleSnapshot(t, ctx, p)
		if _, err := s.WholesaleMatrix(ctx, actor, query); !errors.Is(err, pricing.ErrForbidden) {
			t.Fatalf("%s wholesale read must be forbidden", name)
		}
		if _, err := s.WriteWholesale(ctx, actor, in); !errors.Is(err, pricing.ErrForbidden) {
			t.Fatalf("%s wholesale write must be forbidden", name)
		}
		if wholesaleSnapshot(t, ctx, p) != before {
			t.Fatalf("%s must not change a stored wholesale amount", name)
		}
	}
	// The read and the write refuse an inadmissible query and an inadmissible amount
	// before the database is touched.
	if _, err := s.WriteWholesale(ctx, warehouse(), pricing.WholesaleWrite{CatalogEntryID: 1, Price: "0"}); !errors.Is(err, pricing.ErrInvalid) {
		t.Fatal("a zero amount must be an invalid request")
	}
	if _, err := s.WholesaleMatrix(ctx, warehouse(), pricing.WholesaleQuery{Page: 1, PageSize: 15}); !errors.Is(err, pricing.ErrInvalid) {
		t.Fatal("an inadmissible page size must be an invalid request")
	}
}

// TestWholesalePriceWrite is the write of S2: one amount per battery, replaced in place
// and never appended, with the writing account taken from the session.
func TestWholesalePriceWrite(t *testing.T) {
	ctx, p, s := fixture(t)
	result, err := s.WriteWholesale(ctx, warehouse(), pricing.WholesaleWrite{CatalogEntryID: 3, Price: "77777.7"})
	if err != nil {
		t.Fatalf("a wholesale amount was not applied: %v", err)
	}
	if result.CatalogEntryID != 3 || result.Price != "77777.70" {
		t.Fatalf("the applied amount must be canonical: %+v", result)
	}
	if price, account := storedWholesale(t, ctx, p, 3); price != "77777.70" || account != 1 {
		t.Fatalf("persisted wholesale amount mismatch: %s by %d", price, account)
	}
	// The unit of the amount is the battery: entry 3 has both polarities and still holds
	// exactly one row, because the key is the catalogue entry.
	if n := scalar(t, ctx, p, "SELECT count(*) FROM catalog_variants WHERE catalog_entry_id=3"); n != 2 {
		t.Fatalf("the fixture battery must have both polarities, got %d", n)
	}
	if n := wholesaleCount(t, ctx, p); n != 1 {
		t.Fatalf("one battery must hold exactly one wholesale row, got %d", n)
	}
	// A second write replaces the amount: it never appends a second row and it never
	// removes the stored one.
	if _, err := s.WriteWholesale(ctx, warehouse(), pricing.WholesaleWrite{CatalogEntryID: 3, Price: "88888"}); err != nil {
		t.Fatalf("the replacement was not applied: %v", err)
	}
	if n := wholesaleCount(t, ctx, p); n != 1 {
		t.Fatalf("a replacement must not append a second row, got %d", n)
	}
	if price, _ := storedWholesale(t, ctx, p, 3); price != "88888.00" {
		t.Fatalf("the amount was not replaced: %s", price)
	}
	// The database keeps the deletion rule of T1 (LM003) and this slice offers no path to
	// it: the amount is replaced, never deleted.
	if _, err := p.Exec(ctx, "DELETE FROM wholesale_prices WHERE catalog_entry_id=3"); err == nil {
		t.Fatal("a wholesale amount must never be deleted")
	}
	if n := wholesaleCount(t, ctx, p); n != 1 {
		t.Fatal("a refused deletion left no amount behind")
	}
}

// TestWholesalePriceWriteRefusals pins S5 and LM001/LM002: the amount belongs to an
// active battery, so a product, a retired battery and an unknown entry are refused and
// no row appears.
func TestWholesalePriceWriteRefusals(t *testing.T) {
	ctx, p, s := fixture(t)
	if _, err := s.WriteWholesale(ctx, warehouse(), pricing.WholesaleWrite{CatalogEntryID: 1, Price: "77777"}); err != nil {
		t.Fatalf("the baseline amount was not applied: %v", err)
	}
	product := otherProduct(t, ctx, p, "Agua acidulada", "volumen en L", "L", "5")
	retired := batteryEntry(t, ctx, p, "RETIRADA")
	if _, err := p.Exec(ctx, `UPDATE catalog_entries SET deleted_at=CURRENT_TIMESTAMP WHERE id=$1`, int32(retired)); err != nil {
		t.Fatalf("the battery retirement fixture failed: %v", err)
	}
	before := wholesaleSnapshot(t, ctx, p)
	for name, entryID := range map[string]int64{
		"product":      product,
		"retired":      retired,
		"unknown":      300,
		"unknown_high": 2147483647,
	} {
		if _, err := s.WriteWholesale(ctx, warehouse(), pricing.WholesaleWrite{
			CatalogEntryID: entryID, Price: "1500"}); !errors.Is(err, pricing.ErrInvalid) {
			t.Fatalf("%s must be an invalid request", name)
		}
		if wholesaleSnapshot(t, ctx, p) != before {
			t.Fatalf("%s must not write a wholesale amount", name)
		}
	}
	// The amount written before the refusals is untouched.
	if price, _ := storedWholesale(t, ctx, p, 1); price != "77777.00" {
		t.Fatalf("a refused write changed a stored amount: %s", price)
	}
}

// TestWholesalePriceMatrixShape pins the read of S2: one row per active battery of the
// catalogue with its identity and its amount or its absence, never a row per polarity
// and never a product.
func TestWholesalePriceMatrixShape(t *testing.T) {
	ctx, p, s := fixture(t)
	product := otherProduct(t, ctx, p, "Agua acidulada", "volumen en L", "L", "5")
	empty, err := s.WholesaleMatrix(ctx, warehouse(), pricing.WholesaleQuery{Page: 1, PageSize: 10})
	if err != nil {
		t.Fatalf("wholesale read failed: %v", err)
	}
	if empty.Page != 1 || empty.PageSize != 10 || empty.Total != 95 || len(empty.Rows) != 10 {
		t.Fatalf("the wholesale page does not match the frozen contract: %+v", empty)
	}
	first := empty.Rows[0]
	if first.CatalogEntryID != 1 || first.Brand == "" || first.Model == "" ||
		first.Capacity == "" || len(first.Cells) != 3 ||
		len(first.Polarities) != 2 || first.Polarities[0] != "L" || first.Polarities[1] != "R" {
		t.Fatalf("the wholesale row must carry the battery identity: %+v", first)
	}
	for _, item := range empty.Rows {
		if item.Wholesale != nil {
			t.Fatalf("a battery without an amount must report its absence: %+v", item)
		}
		if item.CatalogEntryID == product {
			t.Fatalf("a product is never a wholesale row: %+v", item)
		}
	}
	// The written amount is read back with who wrote it and when.
	if _, err := s.WriteWholesale(ctx, warehouse(), pricing.WholesaleWrite{CatalogEntryID: 1, Price: "77777.7"}); err != nil {
		t.Fatalf("the wholesale amount was not applied: %v", err)
	}
	var displayName string
	if p.QueryRow(ctx, "SELECT display_name FROM auth_accounts WHERE id=1").Scan(&displayName) != nil {
		t.Fatal("display name read failed")
	}
	page, err := s.WholesaleMatrix(ctx, warehouse(), pricing.WholesaleQuery{Page: 1, PageSize: 10})
	if err != nil {
		t.Fatalf("wholesale read failed: %v", err)
	}
	written := page.Rows[0]
	if written.Wholesale == nil || written.Wholesale.Price != "77777.70" ||
		written.Wholesale.UpdatedByAccountID != 1 || written.Wholesale.UpdatedAt.IsZero() {
		t.Fatalf("the written amount is not read back: %+v", written.Wholesale)
	}
	if page.Rows[1].Wholesale != nil {
		t.Fatalf("writing one battery must not price another: %+v", page.Rows[1])
	}
	// A page beyond the last one is legitimately empty and keeps the total.
	last, err := s.WholesaleMatrix(ctx, warehouse(), pricing.WholesaleQuery{Page: 1_000_000, PageSize: 50})
	if err != nil || last.Rows == nil || len(last.Rows) != 0 || last.Total != 95 {
		t.Fatal("an empty wholesale page must be non-null and keep the total")
	}
}

// TestWholesalePriceMatrixFilters walks the filters and the pagination of the read: the
// wholesale list answers the same active battery catalogue the price matrix answers.
func TestWholesalePriceMatrixFilters(t *testing.T) {
	ctx, _, s := fixture(t)
	if _, err := s.WriteWholesale(ctx, warehouse(), pricing.WholesaleWrite{CatalogEntryID: 2, Price: "45000"}); err != nil {
		t.Fatalf("the filter fixture write failed: %v", err)
	}
	source, err := catalog.Load()
	if err != nil {
		t.Fatal("catalogue source load failed")
	}
	for _, size := range []int{10, 25, 50} {
		seen := map[int64]bool{}
		for index := 1; (index-1)*size < 95; index++ {
			page, err := s.WholesaleMatrix(ctx, warehouse(), pricing.WholesaleQuery{Page: index, PageSize: size})
			if err != nil || page.Total != 95 || page.Page != index || page.PageSize != size {
				t.Fatalf("wholesale pagination contract failed for size %d", size)
			}
			for i, item := range page.Rows {
				id := int64((index-1)*size + i + 1)
				if seen[id] || item.CatalogEntryID != id {
					t.Fatalf("wholesale page %d of size %d is not the stable battery order", index, size)
				}
				seen[id] = true
			}
		}
		if len(seen) != 95 {
			t.Fatalf("wholesale pagination of size %d lost a battery", size)
		}
	}
	// The filters are the matrix filters, so a term a row shows answers that row.
	brand := source.Entries[0].Brand
	page, err := s.WholesaleMatrix(ctx, warehouse(), pricing.WholesaleQuery{
		Brand: brand, Capacity: catalog.Decimal(source.Entries[0].Capacity), Page: 1, PageSize: 50})
	if err != nil || page.Total < 1 || len(page.Rows) < 1 {
		t.Fatalf("the battery filters must answer the catalogue: %v %+v", err, page)
	}
	for _, item := range page.Rows {
		if item.Brand != brand {
			t.Fatalf("the brand filter must be applied: %+v", item)
		}
	}
	// The amount of the priced battery travels with its row through the filters.
	filtered, err := s.WholesaleMatrix(ctx, warehouse(), pricing.WholesaleQuery{
		Search: source.Entries[1].Model, Page: 1, PageSize: 10})
	if err != nil || len(filtered.Rows) < 1 {
		t.Fatalf("the search filter must answer the catalogue: %v", err)
	}
	found := false
	for _, item := range filtered.Rows {
		if item.CatalogEntryID == 2 {
			found = true
			if item.Wholesale == nil || item.Wholesale.Price != "45000.00" {
				t.Fatalf("the amount must travel with its filtered row: %+v", item)
			}
		}
	}
	if !found {
		t.Fatalf("the priced battery is missing from its own search: %+v", filtered.Rows)
	}
}
