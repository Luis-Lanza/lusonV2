package proformas_test

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/auth"
	"luson/api/internal/bootstrap"
	"luson/api/internal/catalog"
	"luson/api/internal/config"
	"luson/api/internal/proformas"
	"luson/api/internal/testpg"
)

// fixture provisions the isolated database exactly like the branch price store does: the
// admitted trial catalogue, the three provisioned accounts and the price list the quote
// freezes. Without an admitted LUSON_TEST_PG_MANIFEST every test below fails closed at
// testpg.Open, which is the expected local outcome.
func fixture(t *testing.T) (context.Context, *pgxpool.Pool, *proformas.Store) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	t.Cleanup(cancel)
	p := testpg.Open(t)
	if err := bootstrap.Initialize(ctx, p, config.LocalTrial); err != nil {
		t.Fatal("test initialization failed")
	}
	credentials := make([]bootstrap.Credentials, 3)
	for i := range credentials {
		credentials[i] = bootstrap.Credentials{Username: "u" + testpg.Random(t)[:20], Password: testpg.Random(t)}
	}
	if err := bootstrap.Provision(ctx, p, credentials); err != nil {
		t.Fatal("test account provisioning failed")
	}
	// Entry 1 is priced differently in the two branches, so a frozen price always says
	// which branch's list it came from; entry 2 has no price in branch 3, which is the
	// entry the branch cannot quote.
	if _, err := p.Exec(ctx, `INSERT INTO branch_prices(branch_location_id,catalog_entry_id,min_price,suggested_price,updated_by_account_id) VALUES
 (2,1,2000.00,2500.00,1),(2,2,5000.00,6000.00,1),(3,1,1100.00,1300.00,1)`); err != nil {
		t.Fatal("the price fixture failed")
	}
	return ctx, p, proformas.New(p)
}

// warehouse is the completed warehouse administrator identity (account 1 at location 1).
func warehouse() auth.Identity {
	return auth.Identity{AccountID: 1, Location: auth.Location{ID: 1}}
}

// clerk is the completed identity of one branch: the branch id is its own account id in
// the admitted fixture.
func clerk(branch int) auth.Identity {
	return auth.Identity{AccountID: branch, Location: auth.Location{ID: branch}}
}

// branchQuote is one admitted document for the given quoted branch: one line of two units of
// entry 1 at the price branch 2 holds for it.
func branchQuote(quoted int64) proformas.CreateInput {
	return proformas.CreateInput{
		QuotedBranchLocationID: quoted,
		ValidDays:              15,
		Customer:               proformas.Customer{Name: "Ana Pérez", Phone: "70012345", Document: "CI-123"},
		Lines:                  []proformas.LineInput{{CatalogEntryID: 1, Quantity: 2, UnitPriceCents: 200_000}},
	}
}

// scalar reads one number from the database, never from the store's own answer.
func scalar(t *testing.T, ctx context.Context, p *pgxpool.Pool, query string, args ...any) int64 {
	t.Helper()
	var n int64
	if err := p.QueryRow(ctx, query, args...).Scan(&n); err != nil {
		t.Fatalf("scalar query failed: %v", err)
	}
	return n
}

// TestStoreCreateFreezesTheQuotedBranchesPrices proves a created quote is the database's
// own document: the number is the origin's series, the minimum of the quoted branch is
// resolved and frozen with the line, the subtotal and the total are derived in integer
// cents, and a later change of the price list never rewrites the printed quote.
func TestStoreCreateFreezesTheQuotedBranchesPrices(t *testing.T) {
	ctx, p, store := fixture(t)
	created, err := store.Create(ctx, clerk(2), branchQuote(0))
	if err != nil {
		t.Fatalf("the branch clerk must be able to quote: %v", err)
	}
	if created.Number != "PF-2-000001" {
		t.Fatalf("the first quote of branch 2 must be PF-2-000001, got %s", created.Number)
	}
	if created.OriginLocationID != 2 || created.QuotedBranchLocationID != 2 ||
		created.OriginName != "SUC 1" || created.QuotedBranchName != "SUC 1" {
		t.Fatalf("the clerk quotes its own branch as origin and quoted branch: %+v", created)
	}
	if created.Status != proformas.StatusIssued || created.ValidDays != proformas.DefaultValidDays {
		t.Fatalf("the quote must be issued for the default validity: %s/%d", created.Status, created.ValidDays)
	}
	// The validity is the life the document states, always in the future.
	if !created.ValidUntil.After(created.IssuedAt.Add(13*24*time.Hour)) ||
		!created.ValidUntil.Before(created.IssuedAt.Add(17*24*time.Hour)) {
		t.Fatalf("the quote must expire fifteen days after issue: %s → %s", created.IssuedAt, created.ValidUntil)
	}
	if created.TotalCents != 400_000 || len(created.Lines) != 1 {
		t.Fatalf("the total must be the money of the lines in cents: %d/%d", created.TotalCents, len(created.Lines))
	}
	line := created.Lines[0]
	if line.Ordinal != 1 || line.CatalogEntryID != 1 || line.Kind != catalog.BatteryKind ||
		line.Name == "" || line.Detail == "" || line.Quantity != 2 ||
		line.UnitPriceCents != 200_000 || line.MinPriceCents != 200_000 || line.SubtotalCents != 400_000 {
		t.Fatalf("the line must be frozen in integer cents: %+v", line)
	}
	// The price list changes after the quote was issued: the printed quote keeps its own
	// prices, and the new floor is what a new quote is judged against.
	if _, err := p.Exec(ctx, `UPDATE branch_prices SET min_price=900000.00,suggested_price=900000.00
 WHERE branch_location_id=2 AND catalog_entry_id=1`); err != nil {
		t.Fatalf("the price list must be updatable: %v", err)
	}
	read, err := store.Read(ctx, clerk(2), created.ID)
	if err != nil {
		t.Fatalf("the issued quote must be readable: %v", err)
	}
	if read.Lines[0].MinPriceCents != 200_000 || read.Lines[0].UnitPriceCents != 200_000 ||
		read.TotalCents != 400_000 || read.Number != created.Number {
		t.Fatalf("the quote must keep the prices it was issued with: %+v", read)
	}
	if _, err := store.Create(ctx, clerk(2), branchQuote(0)); !errors.Is(err, proformas.ErrBelowMinimum) {
		t.Fatalf("the new floor must judge a new quote, got %v", err)
	}
}

// TestStoreReadKeepsTheFrozenAmountsAfterTheListWasRaised proves S7 against the price list
// this store now reads under a share lock: a quote that was issued at the branch's pair keeps
// every frozen amount after the list is raised, the catalogue publishes the new pair, and the
// new floor is what the next line is judged against.
func TestStoreReadKeepsTheFrozenAmountsAfterTheListWasRaised(t *testing.T) {
	ctx, p, store := fixture(t)
	created, err := store.Create(ctx, clerk(2), branchQuote(0))
	if err != nil {
		t.Fatalf("the quote must be issued: %v", err)
	}
	if created.Lines[0].UnitPriceCents != 200_000 || created.Lines[0].MinPriceCents != 200_000 ||
		created.TotalCents != 400_000 {
		t.Fatalf("the quote must freeze the branch pair: %+v", created.Lines[0])
	}
	// The branch raises both sides of the pair after the quote was issued.
	if _, err := p.Exec(ctx, `UPDATE branch_prices SET min_price=3500.00,suggested_price=4200.00
 WHERE branch_location_id=2 AND catalog_entry_id=1`); err != nil {
		t.Fatalf("the price list must be updatable: %v", err)
	}
	read, err := store.Read(ctx, clerk(2), created.ID)
	if err != nil {
		t.Fatalf("the issued quote must stay readable: %v", err)
	}
	if line := read.Lines[0]; line.UnitPriceCents != 200_000 || line.MinPriceCents != 200_000 ||
		line.SubtotalCents != 400_000 || read.TotalCents != 400_000 || read.Number != created.Number {
		t.Fatalf("the quote must keep the amounts it was issued at: %+v", read)
	}
	// The catalogue of the branch is the live list, never the frozen document.
	page, err := store.Catalog(ctx, clerk(2), 0, proformas.CatalogQuery{Page: 1, PageSize: 10})
	if err != nil || !page.Items[0].Priced || page.Items[0].MinPriceCents != 350_000 ||
		page.Items[0].SuggestedPriceCents != 420_000 {
		t.Fatalf("the catalogue must publish the live pair: %v/%+v", err, page.Items[0])
	}
	// A line at the price the quote was issued at is now under the floor, and the refusal names
	// the new minimum.
	_, err = store.Create(ctx, clerk(2), branchQuote(0))
	var refused *proformas.BelowMinimum
	if !errors.As(err, &refused) || refused.CatalogEntryID != 1 || refused.MinPriceCents != 350_000 {
		t.Fatalf("the raised floor must judge the next line, got %#v", err)
	}
}

// TestStoreWarehouseQuotesTheChosenBranch proves S3: the warehouse administrator quotes
// an active branch it names and the document carries that branch's prices, while the
// warehouse is never a quoted branch itself.
func TestStoreWarehouseQuotesTheChosenBranch(t *testing.T) {
	ctx, p, store := fixture(t)
	created, err := store.Create(ctx, warehouse(), branchQuote(2))
	if err != nil {
		t.Fatalf("the warehouse must be able to quote a branch: %v", err)
	}
	if created.Number != "PF-1-000001" || created.OriginLocationID != 1 || created.QuotedBranchName != "SUC 1" {
		t.Fatalf("the warehouse has its own series and quotes the chosen branch: %+v", created)
	}
	if created.Lines[0].MinPriceCents != 200_000 {
		t.Fatalf("the line must freeze the quoted branch's price, got %d", created.Lines[0].MinPriceCents)
	}
	// The warehouse keeps no sale price, so it is never a quoted branch.
	if _, err := store.Create(ctx, warehouse(), branchQuote(1)); !errors.Is(err, proformas.ErrWarehouseQuoted) {
		t.Fatalf("the warehouse must never be the quoted branch, got %v", err)
	}
	// A quote without a branch means nothing: the warehouse has to name one.
	if _, err := store.Create(ctx, warehouse(), branchQuote(0)); !errors.Is(err, proformas.ErrInvalid) {
		t.Fatalf("the warehouse must name the quoted branch, got %v", err)
	}
	// A retired branch is not a branch whose prices can be quoted.
	var retired int16
	if err := p.QueryRow(ctx, `SELECT create_branch_funded('Sucursal Retirada','0.00','0.00',1)`).Scan(&retired); err != nil {
		t.Fatalf("the retired branch fixture failed: %v", err)
	}
	if _, err := p.Exec(ctx, `UPDATE locations SET deleted_at=now() WHERE id=$1`, retired); err != nil {
		t.Fatalf("the retired branch could not be retired: %v", err)
	}
	if _, err := store.Create(ctx, warehouse(), branchQuote(int64(retired))); !errors.Is(err, proformas.ErrInactiveBranch) {
		t.Fatalf("a retired branch must be refused, got %v", err)
	}
	if n := scalar(t, ctx, p, "SELECT count(*) FROM proformas"); n != 1 {
		t.Fatalf("the refused quotes must write nothing, found %d", n)
	}
}

// TestStoreClerkQuotesOnlyItsOwnBranch proves the branch authority: a clerk never names
// another branch, and it never reads one either, while the warehouse reads every quote.
func TestStoreClerkQuotesOnlyItsOwnBranch(t *testing.T) {
	ctx, _, store := fixture(t)
	if _, err := store.Create(ctx, clerk(2), branchQuote(3)); !errors.Is(err, proformas.ErrForbidden) {
		t.Fatalf("a clerk must not quote another branch, got %v", err)
	}
	// Naming its own branch is the same document.
	own, err := store.Create(ctx, clerk(2), branchQuote(2))
	if err != nil {
		t.Fatalf("a clerk quoting its own branch must be admitted: %v", err)
	}
	other, err := store.Create(ctx, clerk(3), branchQuote(0))
	if err != nil {
		t.Fatalf("the second branch must be able to quote: %v", err)
	}
	if _, err := store.Read(ctx, clerk(2), other.ID); !errors.Is(err, proformas.ErrNotFound) {
		t.Fatalf("a clerk must not read another branch's quote, got %v", err)
	}
	if _, err := store.Read(ctx, warehouse(), other.ID); err != nil {
		t.Fatalf("the warehouse must read every quote: %v", err)
	}
	if read, err := store.Read(ctx, clerk(2), own.ID); err != nil || read.Number != own.Number {
		t.Fatalf("a clerk must read its own quote: %v", err)
	}
}

// TestStoreCatalogReadsTheQuotedBranchesCatalogue proves the read behind the quotation screen:
// every sellable entry of the branch once, each with the branch's suggested price and minimum,
// and the entries the branch holds no price for listed with no amounts at all instead of hidden,
// because the screen must show them with their action disabled.
func TestStoreCatalogReadsTheQuotedBranchesCatalogue(t *testing.T) {
	ctx, _, store := fixture(t)
	page, err := store.Catalog(ctx, clerk(2), 0, proformas.CatalogQuery{Page: 1, PageSize: 10})
	if err != nil {
		t.Fatalf("the branch catalogue must be readable: %v", err)
	}
	if page.Page != 1 || page.PageSize != 10 || page.Total != 81 || len(page.Items) != 10 {
		t.Fatalf("the catalogue must page the entries of the branch: %+v", page)
	}
	first := page.Items[0]
	if first.CatalogEntryID != 1 || !first.Priced || first.Kind != catalog.BatteryKind ||
		first.Name != "TOYO · NS40ZL" || first.Detail != "40 Ah" ||
		first.MinPriceCents != 200_000 || first.SuggestedPriceCents != 250_000 {
		t.Fatalf("a priced entry must carry the pair of the branch: %+v", first)
	}
	if second := page.Items[1]; second.CatalogEntryID != 2 || !second.Priced ||
		second.MinPriceCents != 500_000 || second.SuggestedPriceCents != 600_000 {
		t.Fatalf("the second priced entry must carry its own pair: %+v", second)
	}
	// Everything else in this branch has no price row: it is still one row, with no amounts.
	previous := first.CatalogEntryID
	for _, item := range page.Items[1:] {
		if item.CatalogEntryID <= previous {
			t.Fatalf("the catalogue must be ascending: %+v", page.Items)
		}
		previous = item.CatalogEntryID
	}
	for _, item := range page.Items[2:] {
		if item.Priced || item.MinPriceCents != 0 || item.SuggestedPriceCents != 0 ||
			item.Name == "" || item.Detail == "" {
			t.Fatalf("an entry without a price belongs to the page, unpriced: %+v", item)
		}
	}
	// The pages keep counting, and a page beyond the last one is legitimately empty.
	second, err := store.Catalog(ctx, clerk(2), 0, proformas.CatalogQuery{Page: 2, PageSize: 50})
	if err != nil || second.Total != 81 || len(second.Items) != 31 || second.Items[0].CatalogEntryID != 51 {
		t.Fatalf("the second page must keep counting: %v/%+v", err, second)
	}
	if last, err := store.Catalog(ctx, clerk(2), 0, proformas.CatalogQuery{Page: 9, PageSize: 10}); err != nil ||
		last.Total != 81 || len(last.Items) != 1 {
		t.Fatalf("the last page must hold the remainder: %v/%d", err, last.Total)
	}
	if empty, err := store.Catalog(ctx, clerk(2), 0, proformas.CatalogQuery{Page: 10, PageSize: 10}); err != nil ||
		empty.Total != 81 || len(empty.Items) != 0 {
		t.Fatalf("a page beyond the last one is empty: %v/%d", err, empty.Total)
	}
	// The search is a literal substring of the identity of the entry.
	search, err := store.Catalog(ctx, clerk(2), 0, proformas.CatalogQuery{Page: 1, PageSize: 50, Search: "toyo"})
	if err != nil || search.Total == 0 || len(search.Items) != int(search.Total) {
		t.Fatalf("the identity search must answer its entries: %v/%d", err, search.Total)
	}
	for _, item := range search.Items {
		if !strings.Contains(item.Name, "TOYO") {
			t.Fatalf("the search must answer the identity it names: %+v", item)
		}
	}
	if wildcard, err := store.Catalog(ctx, clerk(2), 0, proformas.CatalogQuery{Page: 1, PageSize: 10, Search: "%"}); err != nil ||
		wildcard.Total != 0 || len(wildcard.Items) != 0 {
		t.Fatalf("a wildcard in the search is a literal, not a pattern: %v/%d", err, wildcard.Total)
	}
	// An impossible page is refused before the database is touched.
	if _, err := store.Catalog(ctx, clerk(2), 0, proformas.CatalogQuery{Page: 1, PageSize: 20}); !errors.Is(err, proformas.ErrInvalid) {
		t.Fatalf("an impossible page size must be refused, got %v", err)
	}
	if _, err := store.Catalog(ctx, clerk(2), 0, proformas.CatalogQuery{Page: 1, PageSize: 10, Search: strings.Repeat("x", 129)}); !errors.Is(err, proformas.ErrInvalid) {
		t.Fatalf("a search above the bound must be refused, got %v", err)
	}
}

// TestStoreCatalogScopesTheActor proves S3 on the read: a clerk gets the catalogue of its own
// branch whatever branch it names, the warehouse names the active branch it quotes, and the
// warehouse is never a quoted branch because it keeps no sale price.
func TestStoreCatalogScopesTheActor(t *testing.T) {
	ctx, p, store := fixture(t)
	// A clerk asking for another branch reads its own: branch 3 holds a different pair for the
	// same entry and no pair at all for the second one.
	own, err := store.Catalog(ctx, clerk(3), 2, proformas.CatalogQuery{Page: 1, PageSize: 10})
	if err != nil {
		t.Fatalf("the clerk catalogue must be readable: %v", err)
	}
	if own.Items[0].MinPriceCents != 110_000 || own.Items[0].SuggestedPriceCents != 130_000 {
		t.Fatalf("a clerk must be scoped to its own branch: %+v", own.Items[0])
	}
	if own.Items[1].Priced {
		t.Fatalf("that branch holds no price for the second entry: %+v", own.Items[1])
	}
	// The warehouse reads the pair of the branch it names.
	chosen, err := store.Catalog(ctx, warehouse(), 2, proformas.CatalogQuery{Page: 1, PageSize: 10})
	if err != nil || chosen.Items[0].MinPriceCents != 200_000 || chosen.Items[0].SuggestedPriceCents != 250_000 {
		t.Fatalf("the warehouse must read the pair of the chosen branch: %v/%+v", err, chosen.Items[0])
	}
	// The warehouse has no list of its own: it has to name a branch, and it is never the quoted
	// branch itself.
	if _, err := store.Catalog(ctx, warehouse(), 0, proformas.CatalogQuery{Page: 1, PageSize: 10}); !errors.Is(err, proformas.ErrInvalid) {
		t.Fatalf("the warehouse must name the quoted branch, got %v", err)
	}
	if _, err := store.Catalog(ctx, warehouse(), 1, proformas.CatalogQuery{Page: 1, PageSize: 10}); !errors.Is(err, proformas.ErrWarehouseQuoted) {
		t.Fatalf("the warehouse must never be the quoted branch, got %v", err)
	}
	// A branch that does not exist, or one that was retired, has no prices to quote.
	if _, err := store.Catalog(ctx, warehouse(), 99, proformas.CatalogQuery{Page: 1, PageSize: 10}); !errors.Is(err, proformas.ErrInactiveBranch) {
		t.Fatalf("an unknown branch must be refused as inactive, got %v", err)
	}
	var retired int16
	if err := p.QueryRow(ctx, `SELECT create_branch_funded('Sucursal Retirada','0.00','0.00',1)`).Scan(&retired); err != nil {
		t.Fatalf("the retired branch fixture failed: %v", err)
	}
	if _, err := p.Exec(ctx, `UPDATE locations SET deleted_at=now() WHERE id=$1`, retired); err != nil {
		t.Fatalf("the retired branch could not be retired: %v", err)
	}
	if _, err := store.Catalog(ctx, warehouse(), int64(retired), proformas.CatalogQuery{Page: 1, PageSize: 10}); !errors.Is(err, proformas.ErrInactiveBranch) {
		t.Fatalf("a retired branch must be refused, got %v", err)
	}
	// A clerk naming a retired branch is not refused: its own branch is the answer, always.
	if resolved, err := store.Catalog(ctx, clerk(2), int64(retired), proformas.CatalogQuery{Page: 1, PageSize: 10}); err != nil ||
		resolved.Items[0].MinPriceCents != 200_000 {
		t.Fatalf("a clerk must read its own branch whatever it names: %v/%+v", err, resolved.Items[0])
	}
	// Every other identity is refused.
	for name, actor := range map[string]auth.Identity{
		"warehouse_must_change_password": {AccountID: 1, Location: auth.Location{ID: 1}, MustChangePassword: true},
		"clerk_must_change_password":     {AccountID: 2, Location: auth.Location{ID: 2}, MustChangePassword: true},
		"warehouse_at_a_branch":          {AccountID: 2, Location: auth.Location{ID: 1}},
		"branch_at_the_warehouse":        {AccountID: 1, Location: auth.Location{ID: 2}},
		"unassigned":                     {AccountID: 99, Location: auth.Location{ID: 9}},
	} {
		if _, err := store.Catalog(ctx, actor, 2, proformas.CatalogQuery{Page: 1, PageSize: 10}); !errors.Is(err, proformas.ErrForbidden) {
			t.Errorf("%s must not read the catalogue, got %v", name, err)
		}
	}
}

// TestStoreCatalogReadsAProductByItsOwnIdentity proves the catalogue covers everything the
// branch quotes: an other product is one row with its own name and detail and its own pair,
// never a battery column and never a stock row.
func TestStoreCatalogReadsAProductByItsOwnIdentity(t *testing.T) {
	ctx, p, store := fixture(t)
	var entry int64
	if err := p.QueryRow(ctx, `INSERT INTO catalog_entries(kind,name) VALUES('other','Agua acidulada')
 RETURNING id`).Scan(&entry); err != nil {
		t.Fatalf("the product fixture failed: %v", err)
	}
	if _, err := p.Exec(ctx, `INSERT INTO branch_prices(branch_location_id,catalog_entry_id,min_price,suggested_price,updated_by_account_id)
 VALUES(2,$1,800.00,1000.00,1)`, entry); err != nil {
		t.Fatalf("the product price fixture failed: %v", err)
	}
	page, err := store.Catalog(ctx, clerk(2), 0, proformas.CatalogQuery{Page: 1, PageSize: 25, Search: "agua"})
	if err != nil {
		t.Fatalf("the product must be in the catalogue: %v", err)
	}
	if page.Total != 4 || len(page.Items) != 4 {
		t.Fatalf("the search must answer the seeded products and the created one: %+v", page)
	}
	var item proformas.CatalogItem
	for _, row := range page.Items {
		if row.CatalogEntryID == entry {
			item = row
		} else if row.Kind != catalog.OtherKind || row.Priced || row.MinPriceCents != 0 ||
			row.SuggestedPriceCents != 0 || row.Name == "" || row.Detail == "" {
			t.Fatalf("a seeded product row must be unpriced with its own identity: %+v", row)
		}
	}
	if item.CatalogEntryID != entry || item.Kind != catalog.OtherKind || !item.Priced ||
		item.Name != "Agua acidulada" || item.Detail != "Agua acidulada" ||
		item.MinPriceCents != 80_000 || item.SuggestedPriceCents != 100_000 {
		t.Fatalf("the product row must be its own identity and pair: %+v", item)
	}
	// A product the branch holds no balance row for is not a failure: it has nothing free, and
	// the catalogue says so instead of hiding the row.
	if item.Available != 0 {
		t.Fatalf("an entry with no balance row has nothing free, got %d", item.Available)
	}
}

// TestStoreCatalogFiltersKindCountsAndAcceptsHundredPerPage proves the additive catalogue
// contract: kind filters the page and the paging total, the per-kind counters answer the whole
// catalogue under the same search while ignoring kind and paging, and page_size admits 100
// beside the published 10/25/50 without widening the old bounds.
func TestStoreCatalogFiltersKindCountsAndAcceptsHundredPerPage(t *testing.T) {
	ctx, p, store := fixture(t)
	for _, name := range []string{"Agua acidulada", "Traba de batería"} {
		if _, err := p.Exec(ctx, `INSERT INTO catalog_entries(kind,name) VALUES('other',$1)`, name); err != nil {
			t.Fatalf("the other product fixture failed: %v", err)
		}
	}
	all, err := store.Catalog(ctx, clerk(2), 0, proformas.CatalogQuery{Page: 1, PageSize: 100})
	if err != nil {
		t.Fatalf("the catalogue must page a hundred entries: %v", err)
	}
	if all.PageSize != 100 || all.Total != 83 || all.BatteryCount != 76 || all.OtherCount != 7 ||
		len(all.Items) != 83 {
		t.Fatalf("the catalogue must count every kind over the whole catalogue: %+v", all)
	}
	// Each existing page size is still admitted alongside 100.
	for _, size := range []int{10, 25, 50, 100} {
		want := size
		if want > 83 {
			want = 83
		}
		page, err := store.Catalog(ctx, clerk(2), 0, proformas.CatalogQuery{Page: 1, PageSize: size})
		if err != nil || page.PageSize != size || page.Total != 83 || len(page.Items) != want ||
			page.BatteryCount != 76 || page.OtherCount != 7 {
			t.Fatalf("page_size=%d must still be admitted: %v/%+v", size, err, page)
		}
	}
	other, err := store.Catalog(ctx, clerk(2), 0, proformas.CatalogQuery{Page: 1, PageSize: 10, Kind: catalog.OtherKind})
	if err != nil || other.Total != 7 || len(other.Items) != 7 ||
		other.BatteryCount != 76 || other.OtherCount != 7 {
		t.Fatalf("kind=other must page and count only the other products: %v/%+v", err, other)
	}
	for _, item := range other.Items {
		if item.Kind != catalog.OtherKind {
			t.Fatalf("kind=other must keep only other products: %+v", item)
		}
	}
	battery, err := store.Catalog(ctx, clerk(2), 0, proformas.CatalogQuery{Page: 8, PageSize: 10, Kind: catalog.BatteryKind})
	if err != nil || battery.Total != 76 || len(battery.Items) != 6 ||
		battery.BatteryCount != 76 || battery.OtherCount != 7 {
		t.Fatalf("kind=battery must page its own total: %v/%+v", err, battery)
	}
	for _, item := range battery.Items {
		if item.Kind != catalog.BatteryKind {
			t.Fatalf("kind=battery must keep only batteries: %+v", item)
		}
	}
	// The counters answer the same search as the rows, ignoring kind and paging.
	searched, err := store.Catalog(ctx, clerk(2), 0, proformas.CatalogQuery{Page: 1, PageSize: 10, Search: "agua", Kind: catalog.BatteryKind})
	if err != nil || searched.Total != 0 || len(searched.Items) != 0 ||
		searched.BatteryCount != 0 || searched.OtherCount != 4 {
		t.Fatalf("the counters must honour the search and ignore kind: %v/%+v", err, searched)
	}
	found, err := store.Catalog(ctx, clerk(2), 0, proformas.CatalogQuery{Page: 1, PageSize: 10, Search: "agua"})
	if err != nil || found.Total != 4 || len(found.Items) != 4 ||
		found.BatteryCount != 0 || found.OtherCount != 4 {
		t.Fatalf("the unfiltered search must count its kinds: %v/%+v", err, found)
	}
	// The frozen page bounds stay: 100 is the top and an unknown kind never reaches SQL.
	if _, err := store.Catalog(ctx, clerk(2), 0, proformas.CatalogQuery{Page: 1, PageSize: 101}); !errors.Is(err, proformas.ErrInvalid) {
		t.Fatalf("a page size above 100 must be refused, got %v", err)
	}
	if _, err := store.Catalog(ctx, clerk(2), 0, proformas.CatalogQuery{Page: 1, PageSize: 10, Kind: catalog.Kind("agua")}); !errors.Is(err, proformas.ErrInvalid) {
		t.Fatalf("an unknown kind must be refused, got %v", err)
	}
}

// TestStoreCatalogFiltersBrandAndCapacity proves S10 on the catalogue read: brand is exact
// equality, capacity is numeric equality over the canonical catalogue decimal, the two are
// battery-only filters exactly like the point of sale, and the per-kind counters honour them
// while ignoring kind and paging.
func TestStoreCatalogFiltersBrandAndCapacity(t *testing.T) {
	ctx, p, store := fixture(t)
	var product, first, second int64
	if err := p.QueryRow(ctx, `INSERT INTO catalog_entries(kind,name) VALUES('other','Agua acidulada') RETURNING id`).Scan(&product); err != nil {
		t.Fatalf("the other product fixture failed: %v", err)
	}
	if err := p.QueryRow(ctx, `INSERT INTO catalog_entries(kind,brand,model,capacity_ah)
 VALUES('battery','ZZTEST','ONE',12.50) RETURNING id`).Scan(&first); err != nil {
		t.Fatalf("the 12.5 battery fixture failed: %v", err)
	}
	if err := p.QueryRow(ctx, `INSERT INTO catalog_entries(kind,brand,model,capacity_ah)
 VALUES('battery','ZZTEST','TWO',12.500) RETURNING id`).Scan(&second); err != nil {
		t.Fatalf("the second 12.5 battery fixture failed: %v", err)
	}
	// Brand is exact equality and battery-only: the catalogue holds twelve TOYO batteries and
	// other products, so the other products never appear and counts.other is zero.
	brand, err := store.Catalog(ctx, clerk(2), 0, proformas.CatalogQuery{Page: 1, PageSize: 100, Brand: "TOYO"})
	if err != nil || brand.Total != 12 || len(brand.Items) != 12 ||
		brand.BatteryCount != 12 || brand.OtherCount != 0 {
		t.Fatalf("the brand filter must match only the brand's batteries: %v/%+v", err, brand)
	}
	for _, item := range brand.Items {
		if item.Brand != "TOYO" || item.Kind != catalog.BatteryKind {
			t.Fatalf("the brand filter must keep exact brand batteries: %+v", item)
		}
	}
	// kind=other with a battery filter matches nothing while the counters keep answering the
	// battery filter; with kind absent the battery filter still narrows the set to batteries.
	none, err := store.Catalog(ctx, clerk(2), 0, proformas.CatalogQuery{Page: 1, PageSize: 100, Brand: "TOYO", Kind: catalog.OtherKind})
	if err != nil || none.Total != 0 || len(none.Items) != 0 ||
		none.BatteryCount != 12 || none.OtherCount != 0 {
		t.Fatalf("kind=other under a battery filter must be empty with battery-only counts: %v/%+v", err, none)
	}
	narrowed, err := store.Catalog(ctx, clerk(2), 0, proformas.CatalogQuery{Page: 1, PageSize: 100, Brand: "TOYO", Kind: catalog.BatteryKind})
	if err != nil || narrowed.Total != 12 || narrowed.BatteryCount != 12 || narrowed.OtherCount != 0 {
		t.Fatalf("kind=battery under a brand filter must page the matching batteries: %v/%+v", err, narrowed)
	}
	// Capacity is numeric equality over the catalogue decimal. The seeded 40 Ah batteries are
	// five entries, and the two fixtures of 12.5 Ah match even when spelled with trailing zeros.
	capacity, err := store.Catalog(ctx, clerk(2), 0, proformas.CatalogQuery{Page: 1, PageSize: 100, Capacity: catalog.Decimal("40")})
	if err != nil || capacity.Total != 5 || capacity.BatteryCount != 5 || capacity.OtherCount != 0 {
		t.Fatalf("the capacity filter must match the numeric capacity: %v/%+v", err, capacity)
	}
	for _, item := range capacity.Items {
		if item.Capacity != "40" || item.Brand == "" {
			t.Fatalf("a capacity match must publish its brand and canonical capacity: %+v", item)
		}
	}
	fractional, err := store.Catalog(ctx, clerk(2), 0, proformas.CatalogQuery{Page: 1, PageSize: 100, Capacity: catalog.Decimal("12.500")})
	if err != nil || fractional.Total != 2 || fractional.BatteryCount != 2 || fractional.OtherCount != 0 {
		t.Fatalf("the fractional capacity must match numerically: %v/%+v", err, fractional)
	}
	// The battery filters combine with the search, and the new item fields let the screen offer
	// its options: canonical capacity and exact brand.
	searched, err := store.Catalog(ctx, clerk(2), 0, proformas.CatalogQuery{Page: 1, PageSize: 100, Search: "ZZTEST"})
	if err != nil || searched.Total != 2 || searched.BatteryCount != 2 || searched.OtherCount != 0 {
		t.Fatalf("the search must answer the matching batteries: %v/%+v", err, searched)
	}
	items := map[int64]proformas.CatalogItem{}
	for _, item := range searched.Items {
		items[item.CatalogEntryID] = item
	}
	for _, id := range []int64{first, second} {
		if got := items[id]; got.Brand != "ZZTEST" || got.Capacity != "12.5" {
			t.Fatalf("the battery entry must publish its brand and canonical capacity: %+v", got)
		}
	}
	if combined, err := store.Catalog(ctx, clerk(2), 0, proformas.CatalogQuery{Page: 1, PageSize: 100, Search: "NS40ZL", Brand: "TOYO", Capacity: "40"}); err != nil ||
		combined.Total != 1 || combined.BatteryCount != 1 || combined.OtherCount != 0 {
		t.Fatalf("the two filters must combine with the search: %v/%+v", err, combined)
	}
	// An other product keeps its empty battery fields: no brand and no capacity.
	productPage, err := store.Catalog(ctx, clerk(2), 0, proformas.CatalogQuery{Page: 1, PageSize: 100, Search: "agua"})
	if err != nil || productPage.Total != 4 || productPage.BatteryCount != 0 || productPage.OtherCount != 4 {
		t.Fatalf("the product search must count its own kind: %v/%+v", err, productPage)
	}
	var foundProduct bool
	for _, item := range productPage.Items {
		if item.CatalogEntryID == product {
			foundProduct = true
		}
		if item.Brand != "" || item.Capacity != "" {
			t.Fatalf("an other product carries no battery option fields: %+v", item)
		}
	}
	if !foundProduct {
		t.Fatalf("the created product is missing from its search: %+v", productPage.Items)
	}
	// Invalid brand and capacity values are refused before the database is touched.
	for _, q := range []proformas.CatalogQuery{
		{Page: 1, PageSize: 10, Capacity: catalog.Decimal("0")},
		{Page: 1, PageSize: 10, Capacity: catalog.Decimal("6,5")},
		{Page: 1, PageSize: 10, Brand: strings.Repeat("a", 129)},
	} {
		if _, err := store.Catalog(ctx, clerk(2), 0, q); !errors.Is(err, proformas.ErrInvalid) {
			t.Fatalf("the invalid catalogue filter %+v must be refused, got %v", q, err)
		}
	}
}

// TestStoreCatalogPublishesTheBranchesAvailability proves the availability of the catalogue is
// a read of the quoted branch's own shelf: the free quantity of the entry summed over its
// variants, reduced by what the branch reserved, unaffected by another branch's movement, zero
// when the branch holds no row, and never a refusal -- a quote for something out of stock today
// is legitimate, because a quote reserves nothing.
func TestStoreCatalogPublishesTheBranchesAvailability(t *testing.T) {
	ctx, p, store := fixture(t)
	free := func(branch, entry int64) int64 {
		return scalar(t, ctx, p, `SELECT coalesce(sum(b.available),0) FROM catalog_variants v
 JOIN inventory_balances b ON b.variant_id=v.id AND b.location_id=$1
 WHERE v.catalog_entry_id=$2`, int16(branch), int32(entry))
	}
	entry := func(page proformas.CatalogPage, id int64) proformas.CatalogItem {
		for _, item := range page.Items {
			if item.CatalogEntryID == id {
				return item
			}
		}
		t.Fatalf("entry %d is not on the page: %+v", id, page.Items)
		return proformas.CatalogItem{}
	}
	page, err := store.Catalog(ctx, clerk(2), 0, proformas.CatalogQuery{Page: 1, PageSize: 10})
	if err != nil {
		t.Fatalf("the branch catalogue must be readable: %v", err)
	}
	// The free quantity of the entry is the sum of its variants in this branch, and the second
	// entry -- the one whose price the branch does not hold -- keeps its own availability.
	if got, want := entry(page, 1).Available, free(2, 1); got != want || got <= 0 {
		t.Fatalf("the entry must read the free quantity of the branch: %d want %d", got, want)
	}
	if got, want := entry(page, 2).Available, free(2, 2); got != want || got <= 0 {
		t.Fatalf("an unpriced entry keeps its availability: %d want %d", got, want)
	}
	// What the branch reserved is not free: the ledger derives available as existing minus
	// reserved, so a reservation in this branch reduces the number.
	var existing, reserved int64
	if p.QueryRow(ctx, `SELECT existing,reserved FROM inventory_balances
 WHERE location_id=2 AND variant_id=1`).Scan(&existing, &reserved) != nil {
		t.Fatal("balance read failed")
	}
	if existing < reserved+1 {
		t.Fatalf("the fixture expects stock to reserve, got %d/%d", existing, reserved)
	}
	if _, err := p.Exec(ctx, `UPDATE inventory_balances SET reserved=reserved+1
 WHERE location_id=2 AND variant_id=1`); err != nil {
		t.Fatalf("the reservation fixture failed: %v", err)
	}
	reservedPage, err := store.Catalog(ctx, clerk(2), 0, proformas.CatalogQuery{Page: 1, PageSize: 10})
	if err != nil || entry(reservedPage, 1).Available != entry(page, 1).Available-1 {
		t.Fatalf("a reservation in this branch must reduce the free quantity: %v/%d",
			err, entry(reservedPage, 1).Available)
	}
	// Another branch is another shelf: a sale there decrements its own existing, and the
	// catalogue of this branch does not move.
	var elsewhere int64
	if p.QueryRow(ctx, `SELECT existing FROM inventory_balances
 WHERE location_id=3 AND variant_id=1`).Scan(&elsewhere) != nil || elsewhere < 1 {
		t.Fatalf("the fixture expects stock in the other branch, got %d", elsewhere)
	}
	if _, err := p.Exec(ctx, `UPDATE inventory_balances SET existing=existing-1
 WHERE location_id=3 AND variant_id=1`); err != nil {
		t.Fatalf("the other branch movement fixture failed: %v", err)
	}
	after, err := store.Catalog(ctx, clerk(2), 0, proformas.CatalogQuery{Page: 1, PageSize: 10})
	if err != nil || entry(after, 1).Available != entry(reservedPage, 1).Available {
		t.Fatalf("another branch's movement must not change this shelf: %v/%d",
			err, entry(after, 1).Available)
	}
	// The warehouse reads the free quantity of the branch it names, never of its own location.
	if chosen, err := store.Catalog(ctx, warehouse(), 3, proformas.CatalogQuery{Page: 1, PageSize: 10}); err != nil ||
		entry(chosen, 1).Available != free(3, 1) {
		t.Fatalf("the warehouse must read the availability of the quoted branch: %v", err)
	}
	// An entry whose variants hold no balance row at all has nothing free, and the row is still
	// one row of the page.
	var bare int64
	if err := p.QueryRow(ctx, `INSERT INTO catalog_entries(kind,name) VALUES('other','Traba de batería')
 RETURNING id`).Scan(&bare); err != nil {
		t.Fatalf("the bare entry fixture failed: %v", err)
	}
	if _, err := p.Exec(ctx, `INSERT INTO catalog_variants(catalog_entry_id) VALUES($1)`, bare); err != nil {
		t.Fatalf("the bare variant fixture failed: %v", err)
	}
	search, err := store.Catalog(ctx, clerk(2), 0, proformas.CatalogQuery{Page: 1, PageSize: 10, Search: "traba"})
	if err != nil || search.Total != 1 || len(search.Items) != 1 || search.Items[0].Available != 0 {
		t.Fatalf("an entry with no balance row has nothing free: %v/%+v", err, search.Items)
	}
	// Nothing is reserved by reading, and nothing has moved: the quote of an entry with nothing
	// free is still legitimate.
	if _, err := p.Exec(ctx, `UPDATE inventory_balances SET existing=0,reserved=0
 WHERE location_id=2 AND variant_id IN (SELECT id FROM catalog_variants WHERE catalog_entry_id=1)`); err != nil {
		t.Fatalf("the empty shelf fixture failed: %v", err)
	}
	empty, err := store.Catalog(ctx, clerk(2), 0, proformas.CatalogQuery{Page: 1, PageSize: 10})
	if err != nil || entry(empty, 1).Available != 0 {
		t.Fatalf("the branch must read its empty shelf as zero: %v/%d", err, entry(empty, 1).Available)
	}
	created, err := store.Create(ctx, clerk(2), branchQuote(0))
	if err != nil {
		t.Fatalf("a quote for an entry with nothing free must be issued: %v", err)
	}
	if created.TotalCents != 400_000 || created.Lines[0].MinPriceCents != 200_000 {
		t.Fatalf("the quote of an empty shelf is the same document: %+v", created)
	}
	if leftExisting, leftReserved := scalar(t, ctx, p, `SELECT existing FROM inventory_balances
 WHERE location_id=2 AND variant_id=1`), scalar(t, ctx, p, `SELECT reserved FROM inventory_balances
 WHERE location_id=2 AND variant_id=1`); leftExisting != 0 || leftReserved != 0 {
		t.Fatalf("quoting must move no stock: %d/%d", leftExisting, leftReserved)
	}
}

// TestStoreBelowMinimumCarriesTheFloor proves S8 on the refusal itself: it names the entry and
// the frozen minimum the stated price has to reach, and it leaves nothing written.
func TestStoreBelowMinimumCarriesTheFloor(t *testing.T) {
	ctx, p, store := fixture(t)
	input := branchQuote(2)
	input.Lines[0].UnitPriceCents = 199_999
	_, err := store.Create(ctx, clerk(2), input)
	var refused *proformas.BelowMinimum
	if !errors.As(err, &refused) || refused.CatalogEntryID != 1 || refused.MinPriceCents != 200_000 {
		t.Fatalf("the refusal must name the entry and its floor, got %#v", err)
	}
	// The floor is the quoted branch's own, not another branch's and not the suggested price.
	other := branchQuote(3)
	other.Lines[0].UnitPriceCents = 109_999
	_, err = store.Create(ctx, clerk(3), other)
	if !errors.As(err, &refused) || refused.MinPriceCents != 110_000 {
		t.Fatalf("the refusal must carry the quoted branch's floor, got %#v", err)
	}
	// A refused line writes nothing at all.
	if n := scalar(t, ctx, p, "SELECT count(*) FROM proformas"); n != 0 {
		t.Fatalf("the refused quotes must write no document, found %d", n)
	}
	if n := scalar(t, ctx, p, "SELECT count(*) FROM proforma_lines"); n != 0 {
		t.Fatalf("the refused quotes must write no line, found %d", n)
	}
}

// TestStoreRefusesBelowTheQuotedMinimum proves S8: a line under the quoted branch's
// minimum is refused by the database and leaves neither a document nor a line behind.
func TestStoreRefusesBelowTheQuotedMinimum(t *testing.T) {
	ctx, p, store := fixture(t)
	input := branchQuote(2)
	input.Lines[0].UnitPriceCents = 199_999
	_, err := store.Create(ctx, clerk(2), input)
	if !errors.Is(err, proformas.ErrBelowMinimum) {
		t.Fatalf("a price under the quoted minimum must be refused, got %v", err)
	}
	var refused *proformas.BelowMinimum
	if !errors.As(err, &refused) || refused.CatalogEntryID != 1 {
		t.Fatalf("the refusal must name the quoted entry, got %#v", err)
	}
	if n := scalar(t, ctx, p, "SELECT count(*) FROM proformas"); n != 0 {
		t.Fatalf("a refused quote must write no document, found %d", n)
	}
	if n := scalar(t, ctx, p, "SELECT count(*) FROM proforma_lines"); n != 0 {
		t.Fatalf("a refused quote must write no line, found %d", n)
	}
}

// TestStoreRefusesAnEntryWithoutAPriceInTheQuotedBranch proves S10's floor of the other
// side: an entry the quoted branch holds no price for is not quotable, because there is no
// real list price to print.
func TestStoreRefusesAnEntryWithoutAPriceInTheQuotedBranch(t *testing.T) {
	ctx, p, store := fixture(t)
	input := branchQuote(0)
	input.Lines[0] = proformas.LineInput{CatalogEntryID: 2, Quantity: 1, UnitPriceCents: 100_000}
	_, err := store.Create(ctx, clerk(3), input)
	if !errors.Is(err, proformas.ErrNotPriced) {
		t.Fatalf("an entry without a price in the quoted branch must be refused, got %v", err)
	}
	var refused *proformas.NotPriced
	if !errors.As(err, &refused) || refused.CatalogEntryID != 2 {
		t.Fatalf("the refusal must name the entry, got %#v", err)
	}
	if n := scalar(t, ctx, p, "SELECT count(*) FROM proformas"); n != 0 {
		t.Fatalf("a refused quote must write no document, found %d", n)
	}
}

// TestStoreVoidKeepsTheDocumentReadable proves S14: annulling keeps the document and its
// lines readable as annulled with the motive the operator stated, and a quote is annulled
// once.
func TestStoreVoidKeepsTheDocumentReadable(t *testing.T) {
	ctx, p, store := fixture(t)
	created, err := store.Create(ctx, clerk(2), branchQuote(0))
	if err != nil {
		t.Fatalf("the clerk must be able to quote: %v", err)
	}
	voided, err := store.Void(ctx, clerk(2), created.ID,
		proformas.VoidInput{Motive: "Error de digitación", Note: "el cliente pidió otro producto"})
	if err != nil {
		t.Fatalf("a clerk must annul its own quote: %v", err)
	}
	if voided.Status != proformas.StatusVoided || voided.VoidMotive != "Error de digitación" ||
		voided.VoidNote != "el cliente pidió otro producto" || voided.VoidedAt == nil ||
		voided.VoidedByAccountID != 2 {
		t.Fatalf("the annulment must be recorded on the document: %+v", voided)
	}
	if voided.Number != created.Number || voided.TotalCents != created.TotalCents ||
		len(voided.Lines) != 1 || voided.Lines[0].MinPriceCents != 200_000 {
		t.Fatalf("annulling must not rewrite the document: %+v", voided)
	}
	// An annulled quote is still there, and it says so.
	read, err := store.Read(ctx, clerk(2), created.ID)
	if err != nil {
		t.Fatalf("an annulled quote must stay readable: %v", err)
	}
	if read.Status != proformas.StatusVoided || read.VoidMotive != "Error de digitación" || len(read.Lines) != 1 {
		t.Fatalf("the annulled quote must be reported as annulled: %+v", read)
	}
	if n := scalar(t, ctx, p, "SELECT count(*) FROM proformas WHERE id=$1", created.ID); n != 1 {
		t.Fatal("annulling must keep the row")
	}
	// Annulling twice is refused, and another branch cannot annul it at all.
	if _, err := store.Void(ctx, clerk(2), created.ID, proformas.VoidInput{Motive: "Otra vez"}); !errors.Is(err, proformas.ErrAlreadyVoided) {
		t.Fatalf("a quote must be annulled once, got %v", err)
	}
	if _, err := store.Void(ctx, clerk(3), created.ID, proformas.VoidInput{Motive: "Otra vez"}); !errors.Is(err, proformas.ErrNotFound) {
		t.Fatalf("another branch must not annul a quote it cannot see, got %v", err)
	}
	// The motive is mandatory.
	live, err := store.Create(ctx, clerk(2), branchQuote(0))
	if err != nil {
		t.Fatalf("the second quote must be issued: %v", err)
	}
	if _, err := store.Void(ctx, clerk(2), live.ID, proformas.VoidInput{Motive: "   "}); !errors.Is(err, proformas.ErrInvalid) {
		t.Fatalf("an annulment without a motive must be refused, got %v", err)
	}
	// The warehouse annuls any quote.
	if voided, err = store.Void(ctx, warehouse(), live.ID, proformas.VoidInput{Motive: "Precio vencido"}); err != nil ||
		voided.Status != proformas.StatusVoided || voided.VoidedByAccountID != 1 {
		t.Fatalf("the warehouse must annul any quote: %v/%+v", err, voided)
	}
}

// TestStoreList proves the history every authority reads: the branch sees its own, the
// warehouse sees every one, the state, the quoted branch and the client are filters, and
// the page is newest first.
func TestStoreList(t *testing.T) {
	ctx, _, store := fixture(t)
	first, err := store.Create(ctx, clerk(2), branchQuote(0))
	if err != nil {
		t.Fatalf("the first quote must be issued: %v", err)
	}
	secondInput := branchQuote(0)
	secondInput.Customer.Name = "Bruno Díaz"
	second, err := store.Create(ctx, clerk(2), secondInput)
	if err != nil {
		t.Fatalf("the second quote must be issued: %v", err)
	}
	third, err := store.Create(ctx, clerk(3), branchQuote(0))
	if err != nil {
		t.Fatalf("the third quote must be issued: %v", err)
	}
	fourth, err := store.Create(ctx, warehouse(), branchQuote(3))
	if err != nil {
		t.Fatalf("the warehouse quote must be issued: %v", err)
	}
	if _, err := store.Void(ctx, clerk(2), first.ID, proformas.VoidInput{Motive: "Error de digitación"}); err != nil {
		t.Fatalf("the first quote must be annullable: %v", err)
	}
	page, err := store.List(ctx, clerk(2), proformas.ListQuery{Page: 1, PageSize: 10})
	if err != nil {
		t.Fatalf("the branch history must be readable: %v", err)
	}
	if page.Total != 2 || len(page.Proformas) != 2 {
		t.Fatalf("the branch sees its own two quotes, got %d/%d", page.Total, len(page.Proformas))
	}
	// Newest first: the second document of the branch leads.
	if page.Proformas[0].ID != second.ID || page.Proformas[1].ID != first.ID {
		t.Fatalf("the history must be newest first: %+v", page.Proformas)
	}
	if page.Proformas[1].Status != proformas.StatusVoided || page.Proformas[1].VoidMotive != "Error de digitación" {
		t.Fatalf("the annulled row must read as annulled: %+v", page.Proformas[1])
	}
	// The warehouse sees the four documents.
	if all, err := store.List(ctx, warehouse(), proformas.ListQuery{Page: 1, PageSize: 10}); err != nil ||
		all.Total != 4 || len(all.Proformas) != 4 {
		t.Fatalf("the warehouse must see every quote: %v/%d", err, all.Total)
	}
	// The state filter.
	if voided, err := store.List(ctx, clerk(2), proformas.ListQuery{Page: 1, PageSize: 25, Status: "voided"}); err != nil ||
		voided.Total != 1 || voided.Proformas[0].ID != first.ID {
		t.Fatalf("the annulled filter must answer one row: %v/%d", err, voided.Total)
	}
	if live, err := store.List(ctx, warehouse(), proformas.ListQuery{Page: 1, PageSize: 50, Status: "issued"}); err != nil ||
		live.Total != 3 {
		t.Fatalf("the issued filter must answer three rows: %v/%d", err, live.Total)
	}
	// The quoted branch filter: documents that quote branch 3, whoever issued them.
	if quoted, err := store.List(ctx, warehouse(), proformas.ListQuery{Page: 1, PageSize: 50, QuotedBranchLocationID: 3}); err != nil ||
		quoted.Total != 2 {
		t.Fatalf("the quoted branch filter must answer two rows: %v/%d", err, quoted.Total)
	}
	if branch, err := store.List(ctx, clerk(3), proformas.ListQuery{Page: 1, PageSize: 50, QuotedBranchLocationID: 3}); err != nil ||
		branch.Total != 1 || branch.Proformas[0].ID != third.ID {
		t.Fatalf("a clerk filters its own quoted branch: %v/%d", err, branch.Total)
	}
	// A clerk never reads the history of another branch, not even by asking for it.
	if _, err := store.List(ctx, clerk(2), proformas.ListQuery{Page: 1, PageSize: 50, QuotedBranchLocationID: 3}); !errors.Is(err, proformas.ErrForbidden) {
		t.Fatalf("a clerk must not filter another branch, got %v", err)
	}
	// The client search is the number and the three client data, literally.
	if search, err := store.List(ctx, warehouse(), proformas.ListQuery{Page: 1, PageSize: 50, Search: "bruno"}); err != nil ||
		search.Total != 1 || search.Proformas[0].ID != second.ID {
		t.Fatalf("the client search must answer one row: %v/%d", err, search.Total)
	}
	if search, err := store.List(ctx, warehouse(), proformas.ListQuery{Page: 1, PageSize: 50, Search: fourth.Number}); err != nil ||
		search.Total != 1 || search.Proformas[0].ID != fourth.ID {
		t.Fatalf("the number search must answer its document: %v/%d", err, search.Total)
	}
	// An impossible page is refused before the database is touched.
	if _, err := store.List(ctx, warehouse(), proformas.ListQuery{Page: 1, PageSize: 20}); !errors.Is(err, proformas.ErrInvalid) {
		t.Fatalf("an impossible page size must be refused, got %v", err)
	}
}

// TestStoreListSearchesDocumentIgnoringPunctuation proves the history finds a client by the
// document/CI however the operator types its punctuation and spaces, while an empty document is
// never matched by the normalized rule and a punctuation-only search matches nothing.
func TestStoreListSearchesDocumentIgnoringPunctuation(t *testing.T) {
	ctx, _, store := fixture(t)
	withCustomer := func(name, phone, document string) proformas.CreateInput {
		input := branchQuote(0)
		input.Customer = proformas.Customer{Name: name, Phone: phone, Document: document}
		return input
	}
	ci, err := store.Create(ctx, clerk(2), withCustomer("Cliente CI", "55511111", "CI 7890123 CB"))
	if err != nil {
		t.Fatalf("the CI quote must be issued: %v", err)
	}
	nit, err := store.Create(ctx, clerk(2), withCustomer("Cliente NIT", "55522222", "NIT 1023456789"))
	if err != nil {
		t.Fatalf("the NIT quote must be issued: %v", err)
	}
	blank, err := store.Create(ctx, clerk(2), withCustomer("Cliente Sin Documento", "55533333", ""))
	if err != nil {
		t.Fatalf("the quote without document must be issued: %v", err)
	}
	for _, tc := range []struct {
		search string
		want   int64
	}{
		{"7890123", ci.ID},
		{"78.901.23", ci.ID},
		{"CI 7890123", ci.ID},
		{"ci-7890123-cb", ci.ID},
		{"1023456789", nit.ID},
		{"1023.456.789", nit.ID},
	} {
		found, err := store.List(ctx, clerk(2), proformas.ListQuery{Page: 1, PageSize: 25, Search: tc.search})
		if err != nil || found.Total != 1 || len(found.Proformas) != 1 || found.Proformas[0].ID != tc.want {
			t.Fatalf("document search %q must answer %d: %v/%+v", tc.search, tc.want, err, found)
		}
	}
	// A punctuation-only search matches nothing through the document rule (and must not crash
	// or match every row), and the document without digits is never matched by a digit search.
	if none, err := store.List(ctx, clerk(2), proformas.ListQuery{Page: 1, PageSize: 25, Search: "."}); err != nil || none.Total != 0 {
		t.Fatalf("a punctuation-only search must match nothing: %v/%+v", err, none)
	}
	if none, err := store.List(ctx, clerk(2), proformas.ListQuery{Page: 1, PageSize: 25, Search: "999999999"}); err != nil || none.Total != 0 {
		t.Fatalf("the empty document must not match a digit search: %v/%+v", err, none)
	}
	// The literal predicates keep answering number, client name and phone exactly as before, and
	// an empty search returns everything.
	if byNumber, err := store.List(ctx, clerk(2), proformas.ListQuery{Page: 1, PageSize: 25, Search: ci.Number}); err != nil ||
		byNumber.Total != 1 || byNumber.Proformas[0].ID != ci.ID {
		t.Fatalf("the number literal search must answer its document: %v/%+v", err, byNumber)
	}
	if byName, err := store.List(ctx, clerk(2), proformas.ListQuery{Page: 1, PageSize: 25, Search: "Cliente NIT"}); err != nil ||
		byName.Total != 1 || byName.Proformas[0].ID != nit.ID {
		t.Fatalf("the name literal search must answer its document: %v/%+v", err, byName)
	}
	if byPhone, err := store.List(ctx, clerk(2), proformas.ListQuery{Page: 1, PageSize: 25, Search: "55533333"}); err != nil ||
		byPhone.Total != 1 || byPhone.Proformas[0].ID != blank.ID {
		t.Fatalf("the phone literal search must answer its document: %v/%+v", err, byPhone)
	}
	if all, err := store.List(ctx, clerk(2), proformas.ListQuery{Page: 1, PageSize: 25}); err != nil ||
		all.Total != 3 || len(all.Proformas) != 3 {
		t.Fatalf("the empty search must return every document: %v/%+v", err, all)
	}
}

// TestStoreAuthorities proves the two authorities of S1 and nothing else: the two
// admitted identities issue quotes, and every other identity is refused.
func TestStoreAuthorities(t *testing.T) {
	ctx, p, store := fixture(t)
	created, err := store.Create(ctx, clerk(2), branchQuote(0))
	if err != nil {
		t.Fatalf("the fixture quote must be issued: %v", err)
	}
	refused := map[string]auth.Identity{
		"warehouse_must_change_password": {AccountID: 1, Location: auth.Location{ID: 1}, MustChangePassword: true},
		"clerk_must_change_password":     {AccountID: 2, Location: auth.Location{ID: 2}, MustChangePassword: true},
		"warehouse_at_a_branch":          {AccountID: 2, Location: auth.Location{ID: 1}},
		"branch_at_the_warehouse":        {AccountID: 1, Location: auth.Location{ID: 2}},
		"unassigned":                     {AccountID: 99, Location: auth.Location{ID: 9}},
	}
	for name, actor := range refused {
		if _, err := store.Create(ctx, actor, branchQuote(0)); !errors.Is(err, proformas.ErrForbidden) {
			t.Errorf("%s must not quote, got %v", name, err)
		}
		if _, err := store.Read(ctx, actor, created.ID); !errors.Is(err, proformas.ErrForbidden) {
			t.Errorf("%s must not read a quote, got %v", name, err)
		}
		if _, err := store.List(ctx, actor, proformas.ListQuery{Page: 1, PageSize: 25}); !errors.Is(err, proformas.ErrForbidden) {
			t.Errorf("%s must not read the history, got %v", name, err)
		}
		if _, err := store.Void(ctx, actor, created.ID, proformas.VoidInput{Motive: "Error"}); !errors.Is(err, proformas.ErrForbidden) {
			t.Errorf("%s must not annul a quote, got %v", name, err)
		}
	}
	// A clerk whose branch assignment does not match the session is refused by the
	// database's own authority, not only by the Go guard: the session claims branch 3 but
	// account 3 is bound to branch 3, so a session bound to another location is refused
	// before a row is written.
	if _, err := store.Create(ctx, auth.Identity{AccountID: 3, Location: auth.Location{ID: 2}}, branchQuote(2)); !errors.Is(err, proformas.ErrForbidden) {
		t.Fatalf("a session bound to another branch must be refused, got %v", err)
	}
	if n := scalar(t, ctx, p, "SELECT count(*) FROM proformas"); n != 1 {
		t.Fatalf("the refused actors must write nothing, found %d", n)
	}
}

// TestStoreQuotesAProductByItsOwnIdentity proves a quote covers everything the branch
// sells: an other product is quoted by its own identity and frozen at its own price, with
// no serial number and no warranty term, because nothing was sold.
func TestStoreQuotesAProductByItsOwnIdentity(t *testing.T) {
	ctx, p, store := fixture(t)
	var entry int64
	if err := p.QueryRow(ctx, `INSERT INTO catalog_entries(kind,name) VALUES('other','Agua acidulada')
 RETURNING id`).Scan(&entry); err != nil {
		t.Fatalf("the product fixture failed: %v", err)
	}
	if _, err := p.Exec(ctx, `INSERT INTO catalog_variants(catalog_entry_id) VALUES($1)`, entry); err != nil {
		t.Fatalf("the product variant fixture failed: %v", err)
	}
	if _, err := p.Exec(ctx, `INSERT INTO branch_prices(branch_location_id,catalog_entry_id,min_price,suggested_price,updated_by_account_id)
 VALUES(2,$1,800.00,1000.00,1)`, entry); err != nil {
		t.Fatalf("the product price fixture failed: %v", err)
	}
	created, err := store.Create(ctx, clerk(2), proformas.CreateInput{
		Customer: proformas.Customer{Name: "Ana Pérez"},
		Lines:    []proformas.LineInput{{CatalogEntryID: entry, Quantity: 3, UnitPriceCents: 80_000}},
	})
	if err != nil {
		t.Fatalf("a product must be quotable: %v", err)
	}
	line := created.Lines[0]
	if line.Kind != catalog.OtherKind || line.Name != "Agua acidulada" || line.Detail != "Agua acidulada" ||
		line.UnitPriceCents != 80_000 || line.MinPriceCents != 80_000 || line.SubtotalCents != 240_000 {
		t.Fatalf("the product line must be described by its own identity: %+v", line)
	}
	if !strings.HasPrefix(created.Number, "PF-2-") {
		t.Fatalf("the product quote keeps the origin's series: %s", created.Number)
	}
}
