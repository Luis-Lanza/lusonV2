package migrations_test

import (
	"regexp"
	"strings"
	"testing"

	"luson/api/migrations"
)

// The wholesale price (precio mayorista) is the warehouse's own price for one sellable
// battery (S2). It lives beside branch_prices and never inside it: one row per catalogue
// entry of kind 'battery', with who and when, with no floor and no comparison with any
// branch's list, and replaced in place instead of deleted, exactly like the branch price
// list of 024.
const wholesalePriceMigration = "088_wholesale_prices.sql"

// The document's own version: the business registry, the wholesale sale with its lines, the
// collections and the one balance the API and the guards both read (S6, S7, S8, S9, S10,
// S13, S14, S16).
const wholesaleSaleMigration = "089_wholesale_sales.sql"

// wholesaleVertical is the family of versions that may raise an `LM` SQLSTATE, and the one
// place that says so: no other file of the repository may use the prefix.
var wholesaleVertical = []string{wholesalePriceMigration, wholesaleSaleMigration}

// lmCode reads the refusals of this vertical out of a version's text, so the declared set
// and the raised set are compared instead of trusted.
var lmCode = regexp.MustCompile(`ERRCODE='(LM[0-9]{3})'`)

// lmDeclared reads a code out of the header that declares it, so a raised code nobody named
// is caught instead of tolerated.
var lmDeclared = regexp.MustCompile(`LM[0-9]{3}`)

// TestWholesalePriceStructure reads the embedded version exactly as PostgreSQL receives it
// and asserts the shape it installs: one price per battery with who and when, the battery
// rule at the door, and the replace-not-delete guard of 024 (S2).
func TestWholesalePriceStructure(t *testing.T) {
	b, err := migrations.Files.ReadFile(wholesalePriceMigration)
	if err != nil {
		t.Fatal("the wholesale price migration must be embedded", err)
	}
	// Comments may name the untouched contract; only executable statements prove what this
	// migration does.
	sql := statements(string(b))
	for _, required := range []string{
		"CREATE TABLE wholesale_prices",
		// The price is the battery's, so the battery (the catalogue entry) is the key: no
		// polarity and no branch can hold a second amount.
		"catalog_entry_id integer PRIMARY KEY REFERENCES catalog_entries(id)",
		"price numeric(12,2) NOT NULL CHECK (price > 0 AND price <> 'NaN'::numeric)",
		"updated_by_account_id integer NOT NULL REFERENCES auth_accounts(id)",
		"updated_at timestamptz NOT NULL DEFAULT now()",
		// The battery rule is written where the row is written, on insert and on replace.
		"CREATE FUNCTION admit_wholesale_price() RETURNS trigger LANGUAGE plpgsql AS $$",
		"SELECT e.kind,e.deleted_at INTO entry_kind,entry_retired",
		"IF NOT FOUND OR entry_kind <> 'battery' THEN",
		"CREATE TRIGGER admit_wholesale_price BEFORE INSERT OR UPDATE ON wholesale_prices",
		// Replaced, never deleted, including TRUNCATE.
		"CREATE FUNCTION reject_wholesale_price_deletion() RETURNS trigger LANGUAGE plpgsql AS $$",
		"CREATE TRIGGER protect_wholesale_prices BEFORE DELETE ON wholesale_prices",
		"CREATE TRIGGER protect_wholesale_prices_truncate BEFORE TRUNCATE ON wholesale_prices",
		// One code per cause, stated where it is raised.
		"ERRCODE='LM001'",
		"ERRCODE='LM002'",
		"ERRCODE='LM003'",
		"ERRCODE='LM004'",
	} {
		if !strings.Contains(sql, required) {
			t.Errorf("the wholesale price migration is incomplete: missing %s", required)
		}
	}
	// S2 in the negative: there is no branch in this file at all. No branch-scoped column,
	// no view that joins the price for a branch, no floor and no comparison with any branch
	// price list -- the warehouse decides alone.
	for _, forbidden := range []string{
		"branch_location_id", "REFERENCES locations", "branch_prices",
		"min_price", "suggested_price", "CREATE VIEW", "CREATE MATERIALIZED VIEW",
		"ALTER TABLE", "DROP ",
	} {
		if strings.Contains(sql, forbidden) {
			t.Errorf("the wholesale price must never be branch-scoped or floored: found %s", forbidden)
		}
	}
	// The file states its own prefix, so the next reader does not invent a second one.
	for _, documented := range []string{
		"LM001", "LM002", "LM003", "LM", "SQLSTATE", "S2", "S5", "S16",
		"numeric(12,2)", "replaced", "never deleted",
	} {
		if !strings.Contains(string(b), documented) {
			t.Errorf("the migration must document its own decision: %s", documented)
		}
	}
}

// TestWholesalePriceCodesBelongToTheVertical proves the prefix is this vertical's and
// nobody else's: a code is never reused for a different cause, and no other version may
// raise an `LM` SQLSTATE.
func TestWholesalePriceCodesBelongToTheVertical(t *testing.T) {
	all, err := migrations.Files.ReadDir(".")
	if err != nil {
		t.Fatal("embedded migrations are unreadable")
	}
	own := map[string]bool{}
	for _, name := range wholesaleVertical {
		own[name] = true
	}
	seen := map[string]bool{}
	for _, entry := range all {
		if !strings.HasSuffix(entry.Name(), ".sql") {
			continue
		}
		version, err := migrations.Files.ReadFile(entry.Name())
		if err != nil {
			t.Fatalf("embedded migration %s is unreadable", entry.Name())
		}
		if strings.Contains(string(version), "ERRCODE='LM") && !own[entry.Name()] {
			t.Fatalf("the LM prefix belongs to the wholesale vertical: %s already uses it", entry.Name())
		}
		if own[entry.Name()] {
			for _, match := range lmCode.FindAllStringSubmatch(string(version), -1) {
				seen[match[1]] = true
			}
		}
	}
	// The vertical states its codes once, in the header of its first file, and every code
	// its files raise is declared there: an undeclared refusal is a cause nobody named.
	header, err := migrations.Files.ReadFile(wholesalePriceMigration)
	if err != nil {
		t.Fatal("the wholesale price migration must be embedded", err)
	}
	declared := map[string]bool{}
	for _, code := range lmDeclared.FindAllString(string(header), -1) {
		declared[code] = true
	}
	for code := range seen {
		if !declared[code] {
			t.Errorf("the code %s is raised but never declared in the vertical's header", code)
		}
	}
	if len(declared) < 3 {
		t.Fatalf("the first file declares the codes it raises, got %v", declared)
	}
}

// TestWholesalePriceOnALiveDatabase proves S2 and S5 on a real database: a battery carries
// the warehouse's amount with who and when, a product of the other kind and a retired
// battery carry none, the amount is replaced instead of deleted, and no branch-scoped read
// can see it.
func TestWholesalePriceOnALiveDatabase(t *testing.T) {
	ctx, p := wholesaleFixture(t)

	// The amount is stored as the canonical decimal text the product reads, exactly like a
	// branch price (S16).
	var price, updatedBy string
	if err := p.QueryRow(ctx, `SELECT p.price::text,account.username FROM wholesale_prices p
 JOIN auth_accounts account ON account.id=p.updated_by_account_id WHERE p.catalog_entry_id=1`).
		Scan(&price, &updatedBy); err != nil {
		t.Fatalf("the admitted wholesale price could not be read: %v", err)
	}
	if price != "96000.00" || updatedBy != "almacen" {
		t.Fatalf("a wholesale price carries its amount and who set it, got %s by %s", price, updatedBy)
	}

	// What is sold wholesale is a battery (S5): a product of the other kind carries no
	// wholesale price, and neither does a retired battery.
	product := wholesaleProductEntry(t, ctx, p)
	_, err := p.Exec(ctx, `INSERT INTO wholesale_prices(catalog_entry_id,price,updated_by_account_id)
 VALUES($1,500.00,1)`, product)
	wholesaleRefusal(t, err, "LM001")
	if _, err := p.Exec(ctx, `UPDATE catalog_entries SET deleted_at=now() WHERE id=2`); err != nil {
		t.Fatalf("the battery of entry 2 could not be retired: %v", err)
	}
	_, err = p.Exec(ctx, `INSERT INTO wholesale_prices(catalog_entry_id,price,updated_by_account_id)
 VALUES(2,500.00,1)`)
	wholesaleRefusal(t, err, "LM002")
	if n := countRows(t, ctx, p, `SELECT count(*) FROM wholesale_prices`); n != 1 {
		t.Fatalf("a refused price writes no row, got %d", n)
	}

	// The price is replaced in place and never deleted (the guard of 024): what the
	// warehouse was selling at stays in the record, and the issued sale below keeps the
	// amount it was sold with (S3).
	if _, err := p.Exec(ctx, `UPDATE wholesale_prices SET price=150000.00,updated_at=now()
 WHERE catalog_entry_id=1`); err != nil {
		t.Fatalf("a wholesale price must be replaceable in place: %v", err)
	}
	if n := countRows(t, ctx, p, `SELECT count(*) FROM wholesale_prices WHERE catalog_entry_id=1`); n != 1 {
		t.Fatalf("replacing a wholesale price keeps one row, got %d", n)
	}
	_, err = p.Exec(ctx, `DELETE FROM wholesale_prices WHERE catalog_entry_id=1`)
	wholesaleRefusal(t, err, "LM003")
	_, err = p.Exec(ctx, `TRUNCATE wholesale_prices`)
	wholesaleRefusal(t, err, "LM003")
	_, err = p.Exec(ctx, `UPDATE wholesale_prices SET price=0 WHERE catalog_entry_id=1`)
	requireRowViolation(t, err)

	// S2 in the negative: the amount exists on no branch-scoped column and in no view, so a
	// branch-scoped read cannot reach it even by accident.
	if n := countRows(t, ctx, p, `SELECT count(*) FROM information_schema.columns
 WHERE table_name='wholesale_prices' AND column_name LIKE '%location%'`); n != 0 {
		t.Fatalf("the wholesale price carries no location column, got %d", n)
	}
	if n := countRows(t, ctx, p, `SELECT count(*) FROM pg_views
 WHERE definition LIKE '%wholesale_prices%'`); n != 0 {
		t.Fatalf("no view publishes the wholesale price, got %d", n)
	}
	// And the branch price matrix of the same battery never carries the wholesale amount:
	// the two lists are different amounts administered by different people.
	var branchMin, branchSuggested string
	if err := p.QueryRow(ctx, `SELECT min_price::text,suggested_price::text FROM branch_prices
 WHERE branch_location_id=2 AND catalog_entry_id=1`).Scan(&branchMin, &branchSuggested); err != nil {
		t.Fatalf("the branch price of the same battery could not be read: %v", err)
	}
	if branchMin == "150000.00" || branchSuggested == "150000.00" {
		t.Fatalf("the branch list must never carry the wholesale amount, got %s/%s",
			branchMin, branchSuggested)
	}
	// One price per battery covers both polarities (026 moved the branch list to the same
	// unit), so the two variant rows of one entry resolve the same wholesale amount.
	if n := countRows(t, ctx, p, `SELECT count(*) FROM catalog_variants WHERE catalog_entry_id=1`); n != 2 {
		t.Fatalf("the fixture battery must hold its two polarities, got %d", n)
	}
	if n := countRows(t, ctx, p, `SELECT count(*) FROM wholesale_prices WHERE catalog_entry_id=1`); n != 1 {
		t.Fatalf("one battery holds exactly one wholesale price, got %d", n)
	}
}

// TestWholesalePriceAuthorityOnALiveDatabase proves S17 on the price itself: the wholesale
// price is administered by the warehouse administrator -- account 1 at location 1, the
// predicate warehouseAdmin() applies to a session -- and by nobody else, so an account of
// another location can neither set the amount nor take over an admitted one.
func TestWholesalePriceAuthorityOnALiveDatabase(t *testing.T) {
	ctx, p := wholesaleFixture(t)

	// The fixture's amount was set by the warehouse administrator, and that write is admitted.
	if n := countRows(t, ctx, p, `SELECT count(*) FROM wholesale_prices
 WHERE updated_by_account_id=1`); n != 1 {
		t.Fatalf("the warehouse administrator sets the wholesale price, got %d", n)
	}
	// Another location's account cannot set it: the amount is nobody else's, and the refused
	// insert writes no row.
	written := countRows(t, ctx, p, `SELECT count(*) FROM wholesale_prices`)
	_, err := p.Exec(ctx, `INSERT INTO wholesale_prices(catalog_entry_id,price,updated_by_account_id)
 VALUES(2,500.00,2)`)
	wholesaleRefusal(t, err, "LM004")
	if got := countRows(t, ctx, p, `SELECT count(*) FROM wholesale_prices`); got != written {
		t.Fatalf("a refused price writes no row: %d became %d", written, got)
	}
	// It cannot take over an admitted amount either, and the amount the warehouse set stays.
	_, err = p.Exec(ctx, `UPDATE wholesale_prices SET price=1.00,updated_by_account_id=3
 WHERE catalog_entry_id=1`)
	wholesaleRefusal(t, err, "LM004")
	var price string
	if err := p.QueryRow(ctx, `SELECT price::text FROM wholesale_prices
 WHERE catalog_entry_id=1`).Scan(&price); err != nil {
		t.Fatalf("the admitted price could not be read: %v", err)
	}
	if price != "96000.00" {
		t.Fatalf("a refused price keeps the amount the warehouse set, got %s", price)
	}
	// An unknown account is refused by the same guard, before a foreign key could name it.
	_, err = p.Exec(ctx, `INSERT INTO wholesale_prices(catalog_entry_id,price,updated_by_account_id)
 VALUES(2,500.00,999999)`)
	wholesaleRefusal(t, err, "LM004")
	// The warehouse administrator replaces the amount in place.
	if _, err := p.Exec(ctx, `UPDATE wholesale_prices SET price=150000.00,updated_at=now(),
 updated_by_account_id=1 WHERE catalog_entry_id=1`); err != nil {
		t.Fatalf("the warehouse administrator must be able to replace the price: %v", err)
	}
	if got := countRows(t, ctx, p, `SELECT count(*) FROM wholesale_prices WHERE catalog_entry_id=1`); got != 1 {
		t.Fatalf("replacing the amount keeps one row, got %d", got)
	}
}
