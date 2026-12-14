package migrations_test

import (
	"context"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"luson/api/internal/testpg"
	"luson/api/migrations"
)

// migration093 gives the total rule of 025 a door of its own on the lines of a sale. The
// header door only fires when a sale is created, so a line inserted into an already-committed
// sale was stored with the document's total no longer the sum of its lines, and nothing
// refused it. The number is the next free one after 092: a guard of a checksummed version is
// never an edit of that version.
const migration093 = "093_sale_total_line_door.sql"

// The two refusals of the rule, verbatim. The door shares one body with the header door, so a
// person reading either side reads the same words.
const (
	emptySaleRefusal = "Sale requires at least one line"
	saleTotalRefusal = "Sale total must equal the sum of its lines"
)

// totalDoorFixture provisions what every case below needs: the applied prefix through this
// version, the three known locations with their accounts, one battery (entry 1, variant 1)
// priced in branch 2 with stock, and one product (kind 'other') priced in branch 2 with stock,
// because a document may name both kinds and only the product line needs no serial.
func totalDoorFixture(t *testing.T) (context.Context, *pgxpool.Pool, int) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	t.Cleanup(cancel)
	p := testpg.Open(t)
	applyMigrationRange(t, ctx, p, 93)
	seedPrefixCatalog(t, ctx, p)
	if _, err := p.Exec(ctx, `INSERT INTO auth_accounts(location_id,username,password_hash)
 VALUES(1,'almacen','x'),(2,'sucursal_a','x')`); err != nil {
		t.Fatal("the accounts could not be provisioned")
	}
	seedBranchStock(t, ctx, p, 200, 1, 2)
	var product int64
	if err := p.QueryRow(ctx, `INSERT INTO catalog_entries(kind,name) VALUES('other','Agua acidulada')
 RETURNING id`).Scan(&product); err != nil {
		t.Fatal("the product fixture failed")
	}
	var productVariant int
	if err := p.QueryRow(ctx, `INSERT INTO catalog_variants(catalog_entry_id) VALUES($1) RETURNING id`,
		product).Scan(&productVariant); err != nil {
		t.Fatal("the product variant fixture failed")
	}
	if _, err := p.Exec(ctx, `INSERT INTO branch_prices(branch_location_id,catalog_entry_id,min_price,suggested_price,updated_by_account_id)
 VALUES(2,1,2000.00,2500.00,1),(2,$1,500.00,600.00,1)`, product); err != nil {
		t.Fatal("the price fixture failed")
	}
	seedBranchStock(t, ctx, p, 200, productVariant)
	return ctx, p, productVariant
}

// saleDocument is the fact a sold document is: its total, its lines with their own money and
// its units. A return corrects a sale by writing a document of its own and never by editing
// this string, so the cancellation case compares it before and after instead of trusting one
// column and forgetting the rest.
func saleDocument(t *testing.T, ctx context.Context, p *pgxpool.Pool, sale int64) string {
	t.Helper()
	return saleScalar(t, ctx, p, `SELECT concat_ws('|',
  (SELECT total::text FROM sales WHERE id=$1),
  (SELECT string_agg(variant_id::text||'x'||quantity::text||'@'||unit_price::text||'='||subtotal::text,','
          ORDER BY variant_id) FROM sale_lines WHERE sale_id=$1),
  (SELECT string_agg(variant_id::text||'#'||unit_ordinal::text||':'||serial_number,','
          ORDER BY variant_id,unit_ordinal) FROM sale_units WHERE sale_id=$1))`, sale)
}

// committedBatterySale is the document every case below tries to extend: one committed battery
// sale, one line, one serial, its stock already deducted. Its total is the money of its line.
func committedBatterySale(t *testing.T, ctx context.Context, p *pgxpool.Pool, serial string) int64 {
	t.Helper()
	tx, sale := beginWarrantedSale(t, ctx, p, "2000.00")
	if _, err := tx.Exec(ctx, `INSERT INTO sale_lines(sale_id,variant_id,quantity,unit_price)
 VALUES($1,1,1,2000.00)`, sale); err != nil {
		t.Fatal("the battery line itself must be admitted")
	}
	if _, err := tx.Exec(ctx, `INSERT INTO sale_units(sale_id,variant_id,unit_ordinal,serial_number,warranty_months)
 VALUES($1,1,1,$2,12)`, sale, serial); err != nil {
		t.Fatal("the battery unit must be admitted")
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatalf("a complete battery sale must commit: %v", err)
	}
	return sale
}

// The total of a sale is one rule with two doors, and this is the door the document itself
// never had: a line written into a sale that is already committed. Every case runs against a
// live database, because the rule is the database's and the counter could stop calling it.
func TestSaleLineInsertCannotSkipTheTotalRule(t *testing.T) {
	ctx, p, productVariant := totalDoorFixture(t)

	sale := committedBatterySale(t, ctx, p, "TOTALDOOR1")
	if got := saleScalar(t, ctx, p, `SELECT existing::text FROM inventory_balances
 WHERE location_id=2 AND variant_id=1`); got != "199" {
		t.Fatalf("the committed sale must have deducted its piece, got %s", got)
	}
	document := saleDocument(t, ctx, p, sale)

	// 1. The hole this version closes. A battery line of two, added with its two serials to a
	// committed sale, satisfies the unit rule of 092 at both of its doors and was therefore
	// stored while the header went on stating 2000.00 for three pieces. The document is judged
	// as a whole at the commit of the transaction that changed it, and the refusal names the
	// total rule, not the unit rule and not a unique index.
	extending, err := p.Begin(ctx)
	if err != nil {
		t.Fatal("the extending transaction could not start")
	}
	defer func() { _ = extending.Rollback(context.Background()) }()
	if _, err := extending.Exec(ctx, `INSERT INTO sale_lines(sale_id,variant_id,quantity,unit_price)
 VALUES($1,2,2,2000.00)`, sale); err != nil {
		t.Fatalf("the line is judged with the document, at commit: %v", err)
	}
	if _, err := extending.Exec(ctx, `INSERT INTO sale_units(sale_id,variant_id,unit_ordinal,serial_number,warranty_months)
 VALUES($1,2,1,'TOTALDOOR2',12),($1,2,2,'TOTALDOOR3',12)`, sale); err != nil {
		t.Fatalf("the serials of the added line are the counter's own: %v", err)
	}
	commitErr := extending.Commit(ctx)
	if code := execRefusalCode(commitErr); code != "LV007" {
		t.Fatalf("a line that breaks the total must be refused with LV007, got %q from %v",
			code, commitErr)
	}
	if message := saleRefusalMessage(commitErr); message != saleTotalRefusal {
		t.Fatalf("the refusal must say %q, got %q", saleTotalRefusal, message)
	}
	// Nothing of the refused document survives: not the line, not its units, not its stock,
	// and the header still states the money of the document that was issued.
	if got := saleDocument(t, ctx, p, sale); got != document {
		t.Fatalf("the refused line must leave the sale as it was, got %s want %s", got, document)
	}
	for variant, want := range map[int]string{1: "199", 2: "200"} {
		if got := saleScalar(t, ctx, p, `SELECT existing::text FROM inventory_balances
 WHERE location_id=2 AND variant_id=$1`, variant); got != want {
			t.Fatalf("the refused line must not move the stock of variant %d, got %s", variant, got)
		}
	}
	t.Logf("093: a line added to a committed sale is refused with LV007 and leaves nothing")

	// 1b. The total door is not the first door of a document: a battery line added without its
	// serials breaks the unit rule of 092 and this one at once, and the seller is answered with
	// the more specific rule, exactly as before this version.
	unserialed, err := p.Begin(ctx)
	if err != nil {
		t.Fatal("the unserialed transaction could not start")
	}
	defer func() { _ = unserialed.Rollback(context.Background()) }()
	if _, err := unserialed.Exec(ctx, `INSERT INTO sale_lines(sale_id,variant_id,quantity,unit_price)
 VALUES($1,2,2,2000.00)`, sale); err != nil {
		t.Fatal("the line is judged with the document, at commit")
	}
	commitErr = unserialed.Commit(ctx)
	if code := execRefusalCode(commitErr); code != "LV012" {
		t.Fatalf("the unit rule must still answer first, expected LV012 got %q from %v", code, commitErr)
	}
	if message := saleRefusalMessage(commitErr); message != batteryUnitRefusal {
		t.Fatalf("the refusal must say %q, got %q", batteryUnitRefusal, message)
	}

	// 2. The new door is not a new rule: the normal way of selling keeps working. A mixed
	// document commits with one serial per battery piece and three bottles with none, its
	// total the exact money of its lines.
	mixed, mixedID := beginWarrantedSale(t, ctx, p, "3500.00")
	if _, err := mixed.Exec(ctx, `INSERT INTO sale_lines(sale_id,variant_id,quantity,unit_price)
 VALUES($1,1,1,2000.00),($1,$2,3,500.00)`, mixedID, productVariant); err != nil {
		t.Fatalf("a mixed sale must be admitted: %v", err)
	}
	if _, err := mixed.Exec(ctx, `INSERT INTO sale_units(sale_id,variant_id,unit_ordinal,serial_number,warranty_months)
 VALUES($1,1,1,'TOTALDOOR4',12)`, mixedID); err != nil {
		t.Fatalf("the battery unit must be admitted: %v", err)
	}
	if err := mixed.Commit(ctx); err != nil {
		t.Fatalf("a complete mixed sale must commit: %v", err)
	}
	if got := saleDocument(t, ctx, p, mixedID); !strings.HasPrefix(got, "3500.00|1x1@2000.00=2000.00") {
		t.Fatalf("the committed document must keep its own money, got %s", got)
	}

	// 3. A product line is counted and needs no serial, so it is the shortest line that can
	// reach a committed sale: it is refused by the same rule and the same words, and the
	// bottles it would have sold stay on the shelf.
	product, err := p.Begin(ctx)
	if err != nil {
		t.Fatal("the product transaction could not start")
	}
	defer func() { _ = product.Rollback(context.Background()) }()
	shelf := saleScalar(t, ctx, p, `SELECT existing::text FROM inventory_balances
 WHERE location_id=2 AND variant_id=$1`, productVariant)
	if _, err := product.Exec(ctx, `INSERT INTO sale_lines(sale_id,variant_id,quantity,unit_price)
 VALUES($1,$2,3,500.00)`, sale, productVariant); err != nil {
		t.Fatalf("the product line itself must be admitted: %v", err)
	}
	commitErr = product.Commit(ctx)
	if code := execRefusalCode(commitErr); code != "LV007" {
		t.Fatalf("a product line that breaks the total must be refused with LV007, got %q from %v",
			code, commitErr)
	}
	if message := saleRefusalMessage(commitErr); message != saleTotalRefusal {
		t.Fatalf("the refusal must say %q, got %q", saleTotalRefusal, message)
	}
	if got := saleDocument(t, ctx, p, sale); got != document {
		t.Fatalf("the refused product line must leave the sale as it was, got %s want %s", got, document)
	}
	if got := saleScalar(t, ctx, p, `SELECT existing::text FROM inventory_balances
 WHERE location_id=2 AND variant_id=$1`, productVariant); got != shelf {
		t.Fatalf("the refused product line must not move the stock, got %s want %s", got, shelf)
	}
	t.Logf("093: a product line added to a committed sale is refused by the same rule")

	// 4. The header door of 025 is untouched: a document whose total is not the money of its
	// lines is still refused when it is written, word for word, and a document with no line at
	// all is still refused by the other refusal of the same body.
	mismatched, mismatchedID := beginWarrantedSale(t, ctx, p, "5000.00")
	if _, err := mismatched.Exec(ctx, `INSERT INTO sale_lines(sale_id,variant_id,quantity,unit_price)
 VALUES($1,1,1,2000.00)`, mismatchedID); err != nil {
		t.Fatal("the line itself must be admitted")
	}
	if _, err := mismatched.Exec(ctx, `INSERT INTO sale_units(sale_id,variant_id,unit_ordinal,serial_number,warranty_months)
 VALUES($1,1,1,'TOTALDOOR5',12)`, mismatchedID); err != nil {
		t.Fatal("the unit itself must be admitted")
	}
	commitErr = mismatched.Commit(ctx)
	if code := execRefusalCode(commitErr); code != "LV007" {
		t.Fatalf("the header door must still refuse a mismatched total with LV007, got %q from %v",
			code, commitErr)
	}
	if message := saleRefusalMessage(commitErr); message != saleTotalRefusal {
		t.Fatalf("the header door must keep saying %q, got %q", saleTotalRefusal, message)
	}
	empty, _ := beginWarrantedSale(t, ctx, p, "2000.00")
	commitErr = empty.Commit(ctx)
	if code := execRefusalCode(commitErr); code != "LV006" {
		t.Fatalf("a sale with no line must still be refused with LV006, got %q from %v", code, commitErr)
	}
	if message := saleRefusalMessage(commitErr); message != emptySaleRefusal {
		t.Fatalf("the refusal must say %q, got %q", emptySaleRefusal, message)
	}

	// 5. The case that decides whether this slice is sound: a cancellation still works exactly
	// as before. A return is a document of its own, so it names the sale without touching its
	// lines or its total, and the new door has nothing to refuse in it.
	cancelled := saleWithUnits(t, ctx, p, "TOTALDOOR6", "TOTALDOOR7")
	cancelling := saleDocument(t, ctx, p, cancelled)
	held := saleScalar(t, ctx, p, `SELECT existing::text FROM inventory_balances
 WHERE location_id=2 AND variant_id=1`)
	fundDrawer(t, ctx, p)
	returning, returnID := openReturn(t, ctx, p, cancelled, "cancelacion", "4000.00", 0)
	returnLine(t, ctx, returning, returnID, cancelled, 2, "2000.00")
	returnUnit(t, ctx, returning, returnID, cancelled, 1)
	returnUnit(t, ctx, returning, returnID, cancelled, 2)
	if err := returning.Commit(ctx); err != nil {
		t.Fatalf("a cancellation must still commit: %v", err)
	}
	if got := saleDocument(t, ctx, p, cancelled); got != cancelling {
		t.Fatalf("a cancellation must not edit the sale, got %s want %s", got, cancelling)
	}
	if got := saleScalar(t, ctx, p, `SELECT amount::text FROM sale_returns WHERE id=$1`, returnID); got != "4000.00" {
		t.Fatalf("the cancellation must state the money of the sale, got %s", got)
	}
	heldAfter, err := strconv.ParseInt(saleScalar(t, ctx, p, `SELECT existing::text FROM inventory_balances
 WHERE location_id=2 AND variant_id=1`), 10, 64)
	if err != nil {
		t.Fatalf("the returned stock must be readable: %v", err)
	}
	heldBefore, err := strconv.ParseInt(held, 10, 64)
	if err != nil {
		t.Fatalf("the stock must be readable: %v", err)
	}
	if heldAfter != heldBefore+2 {
		t.Fatalf("a cancellation must put its two pieces back on the shelf, got %d from %d",
			heldAfter, heldBefore)
	}
	t.Logf("093: a cancellation still commits and leaves the sale it answers untouched")
}

// TestSaleTotalDoorShape reads the version as PostgreSQL receives it and asserts the shape the
// two doors share: one body that names the sale it judges, the header door delegating from
// NEW.id, the line door resolving the document from the side that changed, and one deferred
// constraint trigger over the three events of a line.
func TestSaleTotalDoorShape(t *testing.T) {
	b, err := migrations.Files.ReadFile(migration093)
	if err != nil {
		t.Fatal("the sale line total door migration must be embedded", err)
	}
	sql := statements(string(b))
	for _, required := range []string{
		// The rule is stated once, in one function that names the document it judges.
		"CREATE OR REPLACE FUNCTION check_sale_total(p_sale_id bigint) RETURNS void",
		"WHERE sale_id=p_sale_id",
		// The header door of 025 keeps its name and now delegates.
		"CREATE OR REPLACE FUNCTION require_sale_total() RETURNS trigger LANGUAGE plpgsql AS $$",
		"PERFORM check_sale_total(NEW.id);",
		// The line door resolves the sale from the side of the event that changed it.
		"CREATE OR REPLACE FUNCTION require_sale_lines_total() RETURNS trigger LANGUAGE plpgsql AS $$",
		"IF TG_OP = 'DELETE' THEN",
		"document_id := OLD.sale_id;",
		"document_id := NEW.sale_id;",
		"PERFORM check_sale_total(document_id);",
		// Deferred to the commit of the transaction that touched the line, for all three
		// events: an insert is the hole of today, an update and a delete are the ones a later
		// schema could open.
		"CREATE CONSTRAINT TRIGGER require_sale_lines_total",
		"AFTER INSERT OR UPDATE OR DELETE ON sale_lines",
		"DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_sale_lines_total();",
	} {
		if !strings.Contains(sql, required) {
			t.Errorf("missing %s", required)
		}
	}
	// The rule is restated once and never twice: a second copy of a refusal is a second rule
	// that can drift.
	for _, message := range []string{emptySaleRefusal, saleTotalRefusal} {
		if got := strings.Count(sql, message); got != 1 {
			t.Errorf("the rule must be stated once, %q appears %d times", message, got)
		}
	}
	// A door judges a document; it never writes one, and it never restates a historical
	// version. The triggers of 025 and 092 stay the owners of their own names.
	for _, forbidden := range []string{
		"CREATE TABLE", "ALTER TABLE", "DROP TRIGGER", "DROP FUNCTION",
		"INSERT INTO", "DELETE FROM", "TRUNCATE",
	} {
		if strings.Contains(sql, forbidden) {
			t.Errorf("a guard must never %s", forbidden)
		}
	}
	// The migration says why the door exists, which neighbour it leaves alone, and what a
	// cancellation is, in prose, for whoever writes the next door of this document.
	comment := string(b)
	for _, documented := range []string{
		"already-committed",
		"require_sale_line_units",
		"cancelacion",
		"immutable",
	} {
		if !strings.Contains(comment, documented) {
			t.Errorf("the migration must document %q", documented)
		}
	}
	// The door is judged after the unit door of 092 and never before it: a document that breaks
	// the more specific rule of the sold units is answered with that rule, which is the answer
	// this schema already gave before the total had a door of its own.
	if strings.Compare("require_sale_line_units", "require_sale_lines_total") >= 0 {
		t.Fatal("the total door must be named so it fires after the unit door of 092")
	}
}
