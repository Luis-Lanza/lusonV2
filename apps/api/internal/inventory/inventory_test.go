package inventory

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/auth"
	"luson/api/internal/auth/testpg"
	"luson/api/internal/bootstrap"
	"luson/api/internal/catalog"
	"luson/api/internal/config"
	"strings"
	"testing"
)

func TestInventoryPostgres(t *testing.T) {
	p := testpg.Open(t)
	ctx := context.Background()
	if err := bootstrap.Initialize(ctx, p, config.LocalTrial); err != nil {
		t.Fatal("initialize fixture failed")
	}
	s := New(p)
	actor := auth.Identity{AccountID: 1, Location: auth.Location{ID: 1}}
	metadata, err := s.Metadata(ctx, actor)
	if err != nil || len(metadata.Locations) != 7 || len(metadata.Brands) != 8 {
		t.Fatal("PostgreSQL metadata counts")
	}
	source, err := catalog.Load()
	if err != nil {
		t.Fatal(err)
	}
	for _, l := range catalog.Locations() {
		if metadata.Locations[l.ID-1] != (Location{l.ID, l.Name}) {
			t.Fatal("protected location spelling")
		}
	}
	for _, size := range []int{10, 25, 50} {
		ids := map[int]bool{}
		for page := 1; (page-1)*size < 152; page++ {
			result, err := s.List(ctx, actor, Query{LocationID: 2, Page: page, PageSize: size})
			if err != nil || result.TotalVariants != 152 || result.Page != page || result.PageSize != size || result.Location != metadata.Locations[1] {
				t.Fatal("pagination contract")
			}
			expected := size
			if 152-(page-1)*size < size {
				expected = 152 - (page-1)*size
			}
			if len(result.Items) != expected {
				t.Fatal("page length")
			}
			for i, item := range result.Items {
				id := (page-1)*size + i + 1
				entry := source.Entries[(id-1)/2]
				polarity := "L"
				if id%2 == 0 {
					polarity = "R"
				}
				if ids[id] || item.VariantID != id || item.CatalogEntryID != entry.ID || item.Brand != entry.Brand || item.Model != entry.Model || item.Capacity != entry.Capacity || item.Polarity != polarity || item.Existing != int64((id*7+2*11)%31) || item.Reserved != 0 || item.Available != item.Existing {
					t.Fatal("exact stable variant/balance/source contract")
				}
				ids[id] = true
			}
		}
		if len(ids) != 152 {
			t.Fatal("missing variants")
		}
	}
	for _, q := range []Query{
		{Search: "moto"}, {Search: "6,5"}, {Search: "6.5"}, {Search: "%"}, {Search: "_"}, {Search: `\`}, {Search: "' OR 1=1 --"},
		{Brand: source.Entries[0].Brand}, {Polarity: "R"}, {Search: strings.ToLower(source.Entries[0].Model), Brand: source.Entries[0].Brand, Polarity: "L"},
	} {
		q.LocationID, q.Page, q.PageSize = 3, 1, 50
		expected := []int{}
		for _, e := range source.Entries {
			if e.Kind != catalog.BatteryKind {
				continue
			}
			if q.Brand != "" && q.Brand != e.Brand || q.Search != "" && !strings.Contains(strings.ToLower(e.Brand), strings.ToLower(q.Search)) && !strings.Contains(strings.ToLower(e.Model), strings.ToLower(q.Search)) {
				continue
			}
			for _, v := range []struct {
				id int
				p  string
			}{{e.ID*2 - 1, "L"}, {e.ID * 2, "R"}} {
				if q.Polarity == "" || q.Polarity == v.p {
					expected = append(expected, v.id)
				}
			}
		}
		result, err := s.List(ctx, actor, q)
		if err != nil || result.TotalVariants != len(expected) {
			t.Fatal("literal AND count mismatch")
		}
		count := len(expected)
		if count > 50 {
			count = 50
		}
		if len(result.Items) != count {
			t.Fatal("literal result length")
		}
		for i, item := range result.Items {
			if item.VariantID != expected[i] {
				t.Fatal("literal filter order")
			}
		}
	}
	for _, q := range []Query{{LocationID: 1, Page: 1000000, PageSize: 50}, {LocationID: 1, Search: "no matching model", Page: 1, PageSize: 10}} {
		result, err := s.List(ctx, actor, q)
		if err != nil || result.Items == nil || len(result.Items) != 0 {
			t.Fatal("empty non-null items")
		}
		want := 152
		if q.Search != "" {
			want = 0
		}
		if result.TotalVariants != want {
			t.Fatal("empty page count")
		}
	}
	result, err := s.List(ctx, actor, Query{LocationID: 1, Search: "50B24MF", Page: 1, PageSize: 10})
	b, _ := json.Marshal(result)
	// The identity carries the capacity as the canonical decimal text of the
	// contract, never a binary float.
	if err != nil || len(result.Items) != 2 || strings.Count(string(b), `"capacity_ah":"50"`) != 2 {
		t.Fatal("exact canonical numeric JSON")
	}
	// Test-owned holds only: no production or initializer hold seed is added.
	if _, err := p.Exec(ctx, `UPDATE inventory_balances SET existing=7,reserved=7 WHERE location_id=1`); err != nil {
		t.Fatal("test balance update")
	}
	result, err = s.List(ctx, actor, Query{LocationID: 1, Page: 1, PageSize: 50})
	if err != nil {
		t.Fatal("read zero availability")
	}
	for _, item := range result.Items {
		if item.Existing != 7 || item.Reserved != 7 || item.Available != 0 {
			t.Fatal("generated availability")
		}
	}
	if err := bootstrap.Initialize(ctx, p, config.LocalTrial); err != nil {
		t.Fatal("replay failed")
	}
	var changed int
	if err := p.QueryRow(ctx, `SELECT count(*) FROM inventory_balances WHERE location_id=1 AND (existing<>7 OR reserved<>7 OR available<>0)`).Scan(&changed); err != nil || changed != 0 {
		t.Fatal("reads/replay mutated holds")
	}
	if _, err := s.List(ctx, auth.Identity{}, Query{LocationID: 1, Page: 1, PageSize: 10}); !errors.Is(err, ErrInvalid) {
		t.Fatal("unresolved identity accepted")
	}
	// Force a committed stock update precisely between count and item queries.
	// The consulted items must still see the snapshot established by count/location.
	if _, err := p.Exec(ctx, `UPDATE inventory_balances SET existing=5,reserved=0 WHERE location_id=3`); err != nil {
		t.Fatal("snapshot setup")
	}
	trace := &snapshotUpdate{pool: p}
	tracedConfig := p.Config()
	tracedConfig.ConnConfig.Tracer = trace
	tracedPool, err := pgxpool.NewWithConfig(ctx, tracedConfig)
	if err != nil {
		t.Fatal("traced pool configuration")
	}
	defer tracedPool.Close()
	result, err = New(tracedPool).List(ctx, actor, Query{LocationID: 3, Page: 1, PageSize: 50})
	if err != nil || trace.err != nil || !trace.updated || result.TotalVariants != 152 {
		t.Fatal("concurrent read snapshot")
	}
	for _, item := range result.Items {
		if item.Existing != 5 || item.Reserved != 0 || item.Available != 5 {
			t.Fatal("mixed snapshots across count/items")
		}
	}
	after, err := s.List(ctx, actor, Query{LocationID: 3, Page: 1, PageSize: 10})
	if err != nil {
		t.Fatal("post-update read")
	}
	for _, item := range after.Items {
		if item.Existing != 9 || item.Reserved != 2 || item.Available != 7 {
			t.Fatal("committed update absent from next snapshot")
		}
	}
	canceled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := s.List(canceled, actor, Query{LocationID: 1, Page: 1, PageSize: 10}); err == nil {
		t.Fatal("cancellation ignored")
	}
	p.Close()
	if _, err := s.Metadata(ctx, actor); err == nil {
		t.Fatal("closed pool succeeded")
	}
}

// Query tracing is test-only orchestration: no production hook or stock writer.
type snapshotKey struct{}
type snapshotUpdate struct {
	pool    *pgxpool.Pool
	updated bool
	err     error
}

func (s *snapshotUpdate) TraceQueryStart(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryStartData) context.Context {
	return context.WithValue(ctx, snapshotKey{}, strings.HasPrefix(data.SQL, "SELECT count(*) FROM inventory_balances b"))
}
func (s *snapshotUpdate) TraceQueryEnd(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryEndData) {
	if count, _ := ctx.Value(snapshotKey{}).(bool); count && data.Err == nil && !s.updated {
		s.updated = true
		_, s.err = s.pool.Exec(ctx, `UPDATE inventory_balances SET existing=9,reserved=2 WHERE location_id=3`)
	}
}

// S4, S5 and S6 at the store boundary: the stock selection is one dimension of the same
// listing. `low` compares `existing` -- never `available` -- against the threshold of the
// entry's class, inside the statements that count and that page, so the pager and the rows
// never disagree. A variant exactly at the threshold is low, a variant at zero is low, the
// two polarities of one battery are two rows, and a retired entry never counts.
func TestInventoryLowStockSelection(t *testing.T) {
	p := testpg.Open(t)
	ctx := context.Background()
	if err := bootstrap.Initialize(ctx, p, config.LocalTrial); err != nil {
		t.Fatal("initialize fixture failed")
	}
	creds := make([]bootstrap.Credentials, 3)
	for i := range creds {
		creds[i] = bootstrap.Credentials{Username: "u" + testpg.Random(t)[:20], Password: testpg.Random(t)}
	}
	if err := bootstrap.Provision(ctx, p, creds); err != nil {
		t.Fatal("private test provisioning failed")
	}
	// The pair is the administrator's and it is written the way the catalogue screen
	// writes it. The two numbers differ on purpose: each class reading the column of its
	// own class is observable only when they are not the same number.
	if _, err := p.Exec(ctx, `UPDATE low_stock_thresholds
 SET battery_threshold=2,other_threshold=5,updated_by_account_id=1 WHERE id=1`); err != nil {
		t.Fatal("threshold fixture failed")
	}
	s := New(p)
	actor := auth.Identity{AccountID: 1, Location: auth.Location{ID: 1}}
	set := func(variant, existing, reserved int64) {
		t.Helper()
		if _, err := p.Exec(ctx, `UPDATE inventory_balances SET existing=$1,reserved=$2
 WHERE location_id=1 AND variant_id=$3`, existing, reserved, variant); err != nil {
			t.Fatal("balance fixture failed")
		}
	}
	// Both polarities of one battery entry straddle the boundary by one unit: the left
	// one is exactly at the battery threshold and the right one is one above it.
	var entry int64
	if err := p.QueryRow(ctx, `SELECT e.id FROM catalog_entries e
 JOIN catalog_variants v ON v.catalog_entry_id=e.id
 WHERE e.kind='battery' AND e.deleted_at IS NULL
 GROUP BY e.id HAVING count(*)=2 ORDER BY e.id LIMIT 1`).Scan(&entry); err != nil {
		t.Fatal("the trial catalogue has no battery entry with two polarities")
	}
	polarities := make([]int64, 0, 2)
	rows, err := p.Query(ctx, `SELECT id FROM catalog_variants WHERE catalog_entry_id=$1 ORDER BY id`, entry)
	if err != nil {
		t.Fatal("battery variant read failed")
	}
	for rows.Next() {
		var variant int64
		if err = rows.Scan(&variant); err != nil {
			rows.Close()
			t.Fatal("battery variant read failed")
		}
		polarities = append(polarities, variant)
	}
	rows.Close()
	if err = rows.Err(); err != nil || len(polarities) != 2 {
		t.Fatal("the shaped battery entry must keep both polarities")
	}
	set(polarities[0], 2, 0)
	set(polarities[1], 3, 0)
	// Two more batteries: one at zero, and one whose physical stock is above the battery
	// threshold while its whole quantity is reserved, so its available stock is zero and
	// it is still not low stock (S4: the compared number is `existing`).
	candidates := make([]int64, 0, 2)
	rows, err = p.Query(ctx, `SELECT b.variant_id FROM inventory_balances b
 JOIN catalog_variants v ON v.id=b.variant_id
 JOIN catalog_entries e ON e.id=v.catalog_entry_id
 WHERE b.location_id=1 AND e.kind='battery' AND e.deleted_at IS NULL AND e.id<>$1
 ORDER BY b.variant_id LIMIT 2`, entry)
	if err != nil {
		t.Fatal("battery candidate read failed")
	}
	for rows.Next() {
		var variant int64
		if err = rows.Scan(&variant); err != nil {
			rows.Close()
			t.Fatal("battery candidate read failed")
		}
		candidates = append(candidates, variant)
	}
	rows.Close()
	if err = rows.Err(); err != nil || len(candidates) != 2 {
		t.Fatal("the trial catalogue must keep more batteries")
	}
	set(candidates[0], 0, 0)
	set(candidates[1], 5, 5)
	// Two products, one exactly at the other-product threshold and one above it: the
	// class of a product reads its own column, which is larger than the battery one.
	_, atOther := otherProduct(t, ctx, p, "Agua acidulada", "volumen en L", "L", "5")
	_, aboveOther := otherProduct(t, ctx, p, "Refrigerante listo", "volumen en L", "L", "1")
	set(int64(atOther), 5, 0)
	set(int64(aboveOther), 6, 0)
	// A retired entry never counts, even though every balance of its variant is zero and
	// therefore at or below the threshold of its class.
	var retired, retiredVariant int64
	if err := p.QueryRow(ctx, `INSERT INTO catalog_entries(kind,brand,model,capacity_ah)
 VALUES('battery','RETIRADA','40Ah',40) RETURNING id`).Scan(&retired); err != nil {
		t.Fatal("retirable battery fixture failed")
	}
	if err := p.QueryRow(ctx, `INSERT INTO catalog_variants(catalog_entry_id,polarity)
 VALUES($1,'L') RETURNING id`, retired).Scan(&retiredVariant); err != nil {
		t.Fatal("retirable variant fixture failed")
	}
	if _, err := p.Exec(ctx, `UPDATE catalog_entries SET deleted_at=CURRENT_TIMESTAMP WHERE id=$1`, retired); err != nil {
		t.Fatal("a battery without stock must be retirable")
	}

	page := func(kind catalog.KindFilter, stock StockFilter, number int) Page {
		t.Helper()
		result, err := s.List(ctx, actor, Query{LocationID: 1, Kind: kind, Stock: stock,
			Page: number, PageSize: 50})
		if err != nil {
			t.Fatalf("the %q/%q listing must be answered: %v", kind, stock, err)
		}
		return result
	}
	low := page(catalog.AllKinds, LowStock, 1)
	listed := map[int64]bool{}
	for _, item := range low.Items {
		listed[int64(item.VariantID)] = true
	}
	if low.TotalVariants != len(low.Items) {
		t.Fatalf("the low listing must fit one page here: %d of %d", len(low.Items), low.TotalVariants)
	}
	for name, variant := range map[string]int64{
		"at the battery threshold":       polarities[0],
		"at zero":                        candidates[0],
		"at the other-product threshold": int64(atOther),
	} {
		if !listed[variant] {
			t.Fatalf("a variant %s must be low stock: %d in %v", name, variant, low.Items)
		}
	}
	for name, variant := range map[string]int64{
		"one above the battery threshold":       polarities[1],
		"fully reserved above the threshold":    candidates[1],
		"one above the other-product threshold": int64(aboveOther),
		"of a retired entry":                    retiredVariant,
	} {
		if listed[variant] {
			t.Fatalf("a variant %s must not be low stock: %d", name, variant)
		}
	}
	// The class of a row decides which threshold it is compared against, on both sides.
	for _, kind := range []catalog.KindFilter{catalog.BatteryOnly, catalog.OtherOnly} {
		class := page(kind, LowStock, 1)
		if class.TotalVariants == 0 {
			t.Fatalf("the %q low listing must answer the shaped variants", kind)
		}
		for _, item := range class.Items {
			if item.Kind != catalog.BatteryKind && item.Kind != catalog.OtherKind {
				t.Fatalf("a low row must keep its own kind: %+v", item)
			}
		}
	}
	if batteries, products := page(catalog.BatteryOnly, LowStock, 1), page(catalog.OtherOnly, LowStock, 1); batteries.TotalVariants+products.TotalVariants != low.TotalVariants {
		t.Fatalf("the classes must add up to the total: %d+%d of %d",
			batteries.TotalVariants, products.TotalVariants, low.TotalVariants)
	}
	// The pager and the rows share the predicate: every page of the low listing holds
	// exactly the rows its own count promised.
	for _, size := range []int{10, 25} {
		seen := 0
		for number := 1; (number-1)*size < low.TotalVariants; number++ {
			result, err := s.List(ctx, actor, Query{LocationID: 1, Kind: catalog.AllKinds,
				Stock: LowStock, Page: number, PageSize: size})
			if err != nil || result.TotalVariants != low.TotalVariants {
				t.Fatalf("the low count must not depend on the page: %d %v", result.TotalVariants, err)
			}
			seen += len(result.Items)
		}
		if seen != low.TotalVariants {
			t.Fatalf("the low pages must hold the counted rows: %d of %d", seen, low.TotalVariants)
		}
	}
	// The absent stock selection and `all` are the listing every caller already had.
	unfiltered := page(catalog.BatteryOnly, "", 1)
	if explicit := page(catalog.BatteryOnly, AllStock, 1); unfiltered.TotalVariants != 152 ||
		explicit.TotalVariants != unfiltered.TotalVariants ||
		explicit.Items[0].VariantID != unfiltered.Items[0].VariantID ||
		explicit.Items[0].Existing != unfiltered.Items[0].Existing {
		t.Fatalf("the absent stock selection must stay the unfiltered listing: %d and %d",
			unfiltered.TotalVariants, explicit.TotalVariants)
	}
	// An unknown state never reaches the database.
	dead, err := pgxpool.NewWithConfig(ctx, p.Config())
	if err != nil {
		t.Fatal("closed-pool fixture failed")
	}
	dead.Close()
	closed := New(dead)
	for _, stock := range []StockFilter{"", AllStock, LowStock} {
		if _, err := closed.List(ctx, actor, Query{LocationID: 1, Stock: stock, Page: 1, PageSize: 10}); err == nil {
			t.Fatalf("an admitted stock selection %q must reach the database", stock)
		}
	}
	for _, stock := range []StockFilter{"LOW", "empty", "low ", "0"} {
		if _, err := closed.List(ctx, actor, Query{LocationID: 1, Stock: stock, Page: 1, PageSize: 10}); !errors.Is(err, ErrInvalid) {
			t.Fatalf("the stock selection %q must be refused before the database", stock)
		}
	}
}
