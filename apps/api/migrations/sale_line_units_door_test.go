package migrations_test

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"luson/api/internal/testpg"
	"luson/api/migrations"
)

// migration092 gives a sale's lines their own deferred door onto the unit rule of 031/056.
// The header door only fires when a sale is created, so a battery line inserted into an
// already-committed sale was stored with no serial at all and moved stock with nothing to
// refuse it. The number is the next free one after 091: a guard of a checksummed version is
// never an edit of that version.
const migration092 = "092_sale_line_units_door.sql"

// The two refusals of the rule, verbatim. The door shares one body with the header door, so
// a person reading either side reads the same words.
const (
	batteryUnitRefusal = "Every battery line requires one unit per sold piece"
	productUnitRefusal = "A product line carries no sold units"
	unitsLimitRefusal  = "Sale exceeds one thousand units"
)

// beginWarrantedSale stores a sale header whose client is complete, because a sale that
// issues a warranty is refused until it names one (LV015, the rule of 057): every document
// built below carries a battery line, so every document below needs its client.
func beginWarrantedSale(t *testing.T, ctx context.Context, p *pgxpool.Pool, total string) (pgx.Tx, int64) {
	t.Helper()
	return beginSaleFor(t, ctx, p, total, "Cliente", "77712345", "123456")
}

// saleDoorFixture provisions what every case below needs: the applied prefix through this
// version, the three known locations with their accounts, one battery (entry 1, variant 1)
// priced in branch 2 with stock, and one product (kind 'other') priced in branch 2 with
// stock, because the rule is stated on both sides of the catalogue kind.
func saleDoorFixture(t *testing.T) (context.Context, *pgxpool.Pool, int) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	t.Cleanup(cancel)
	p := testpg.Open(t)
	applyMigrationRange(t, ctx, p, 92)
	seedPrefixCatalog(t, ctx, p)
	if _, err := p.Exec(ctx, `INSERT INTO auth_accounts(location_id,username,password_hash)
 VALUES(1,'almacen','x'),(2,'sucursal_a','x')`); err != nil {
		t.Fatal("the accounts could not be provisioned")
	}
	// Variant 1 is the battery the committed document sells; variant 2 is the other
	// polarity of the same battery, the one every attempt to extend that document names, so
	// the door is judged instead of the primary key of the line.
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

// saleScalar reads one value of a document back as the database stores it, so an assertion
// is stated on the surface a later reader sees and never on a Go-side copy.
func saleScalar(t *testing.T, ctx context.Context, p *pgxpool.Pool, query string, args ...any) string {
	t.Helper()
	var value string
	if err := p.QueryRow(ctx, query, args...).Scan(&value); err != nil {
		t.Fatalf("the document could not be read back: %v", err)
	}
	return value
}

// saleRefusalMessage is the message a refusal carries, or the empty string when the error is
// not a PostgreSQL error at all.
func saleRefusalMessage(err error) string {
	var pg *pgconn.PgError
	if errors.As(err, &pg) {
		return pg.Message
	}
	return ""
}

// The rule of the units is one rule with two doors, and this is the door the document itself
// never had: a line written into a sale that is already committed. Every case runs against a
// live database, because the rule is the database's and the counter could stop calling it.
func TestSaleLineInsertCannotSkipTheUnitRule(t *testing.T) {
	ctx, p, productVariant := saleDoorFixture(t)

	// The document every case below tries to extend: one committed battery sale, one line,
	// one serial, its stock already deducted. Its total is the money of its line.
	tx, sale := beginWarrantedSale(t, ctx, p, "2000.00")
	if _, err := tx.Exec(ctx, `INSERT INTO sale_lines(sale_id,variant_id,quantity,unit_price)
 VALUES($1,1,1,2000.00)`, sale); err != nil {
		t.Fatal("the battery line itself must be admitted")
	}
	if _, err := tx.Exec(ctx, `INSERT INTO sale_units(sale_id,variant_id,unit_ordinal,serial_number,warranty_months)
 VALUES($1,1,1,'DOOR001',12)`, sale); err != nil {
		t.Fatal("the battery unit must be admitted")
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatalf("a complete battery sale must commit: %v", err)
	}
	if got := saleScalar(t, ctx, p, `SELECT existing::text FROM inventory_balances
 WHERE location_id=2 AND variant_id=1`); got != "199" {
		t.Fatalf("the committed sale must have deducted its piece, got %s", got)
	}

	// 1. The hole this version closes. A battery line added to a committed sale carried no
	// serial and no unit, and nothing refused it: the header door had already run in the
	// transaction that created the document, and it never runs again. The line itself is
	// admitted -- the document is judged as a whole at the commit of the transaction that
	// changed it -- and the refusal names the rule, not the unique index of a serial.
	extending, err := p.Begin(ctx)
	if err != nil {
		t.Fatal("the extending transaction could not start")
	}
	defer func() { _ = extending.Rollback(context.Background()) }()
	if _, err := extending.Exec(ctx, `INSERT INTO sale_lines(sale_id,variant_id,quantity,unit_price)
 VALUES($1,2,2,2000.00)`, sale); err != nil {
		t.Fatalf("the line is judged with the document, at commit: %v", err)
	}
	commitErr := extending.Commit(ctx)
	if code := execRefusalCode(commitErr); code != "LV012" {
		t.Fatalf("a battery line added without its serials must be refused with LV012, got %q from %v",
			code, commitErr)
	}
	if message := saleRefusalMessage(commitErr); message != batteryUnitRefusal {
		t.Fatalf("the refusal must say %q, got %q", batteryUnitRefusal, message)
	}
	// Nothing of the refused document survives: not the line, not its stock, not its money.
	if got := saleScalar(t, ctx, p, `SELECT count(*)::text FROM sale_lines WHERE sale_id=$1`, sale); got != "1" {
		t.Fatalf("the refused line must not be stored, the sale has %s lines", got)
	}
	if got := saleScalar(t, ctx, p, `SELECT total::text FROM sales WHERE id=$1`, sale); got != "2000.00" {
		t.Fatalf("the refused line must not change the total, got %s", got)
	}
	if got := saleScalar(t, ctx, p, `SELECT count(*)::text FROM sale_units WHERE sale_id=$1`, sale); got != "1" {
		t.Fatalf("the refused line must not add a unit, the sale has %s", got)
	}
	for variant, want := range map[int]string{1: "199", 2: "200"} {
		if got := saleScalar(t, ctx, p, `SELECT existing::text FROM inventory_balances
 WHERE location_id=2 AND variant_id=$1`, variant); got != want {
			t.Fatalf("the refused line must not move the stock of variant %d, got %s", variant, got)
		}
	}
	t.Logf("092: a battery line added to a committed sale is refused with LV012 and leaves nothing")

	// 2a. A product line is counted, never identified: a serial on it is refused the moment
	// the unit is admitted (LV014, the door of 056).
	product, err := p.Begin(ctx)
	if err != nil {
		t.Fatal("the product transaction could not start")
	}
	defer func() { _ = product.Rollback(context.Background()) }()
	if _, err := product.Exec(ctx, `INSERT INTO sale_lines(sale_id,variant_id,quantity,unit_price)
 VALUES($1,$2,3,500.00)`, sale, productVariant); err != nil {
		t.Fatal("the product line itself must be admitted")
	}
	_, err = product.Exec(ctx, `INSERT INTO sale_units(sale_id,variant_id,unit_ordinal,serial_number)
 VALUES($1,$2,1,'BOTTLEDOOR1')`, sale, productVariant)
	if code := execRefusalCode(err); code != "LV014" {
		t.Fatalf("a serial on a product line must be refused with LV014, got %q from %v", code, err)
	}
	if message := saleRefusalMessage(err); message != productUnitRefusal {
		t.Fatalf("the refusal must say %q, got %q", productUnitRefusal, message)
	}
	_ = product.Rollback(ctx)

	// 2b. The same state reached with that admission out of the way: the line door keeps the
	// product side of the rule too, so a document whose unit appeared behind the immediate
	// door is still refused at commit instead of trusted. The guard is disabled for the
	// shortest possible window, exactly as the other fixtures of this repository do.
	restoreAdmission := func() {
		cleanup, done := context.WithTimeout(context.Background(), 10*time.Second)
		defer done()
		_, _ = p.Exec(cleanup, "ALTER TABLE sale_units ENABLE TRIGGER admit_sale_unit")
	}
	t.Cleanup(restoreAdmission)
	if _, err := p.Exec(ctx, "ALTER TABLE sale_units DISABLE TRIGGER admit_sale_unit"); err != nil {
		t.Fatal("the fixture could not step around the unit admission")
	}
	sneaked, err := p.Begin(ctx)
	if err != nil {
		t.Fatal("the sneaked-unit transaction could not start")
	}
	defer func() { _ = sneaked.Rollback(context.Background()) }()
	if _, err := sneaked.Exec(ctx, `INSERT INTO sale_lines(sale_id,variant_id,quantity,unit_price)
 VALUES($1,$2,3,500.00)`, sale, productVariant); err != nil {
		t.Fatal("the product line itself must be admitted")
	}
	if _, err := sneaked.Exec(ctx, `INSERT INTO sale_units(sale_id,variant_id,unit_ordinal,serial_number)
 VALUES($1,$2,1,'SNEAKED1')`, sale, productVariant); err != nil {
		t.Fatal("the fixture writes the unit with the admission disabled")
	}
	restoreAdmission()
	commitErr = sneaked.Commit(ctx)
	if code := execRefusalCode(commitErr); code != "LV014" {
		t.Fatalf("a product line carrying a unit must be refused with LV014 at commit, got %q from %v",
			code, commitErr)
	}
	if message := saleRefusalMessage(commitErr); message != productUnitRefusal {
		t.Fatalf("the refusal must say %q, got %q", productUnitRefusal, message)
	}
	if got := saleScalar(t, ctx, p, `SELECT count(*)::text FROM sale_lines WHERE sale_id=$1`, sale); got != "1" {
		t.Fatalf("the refused product line must not be stored, the sale has %s lines", got)
	}
	t.Logf("092: the product side of the rule answers from the line door too")

	// 3. The new door is not a new rule: the normal way of selling keeps working. A mixed
	// sale commits with one serial per battery piece and three bottles with none, and both
	// lines deduct their own stock.
	mixed, mixedID := beginWarrantedSale(t, ctx, p, "3500.00")
	if _, err := mixed.Exec(ctx, `INSERT INTO sale_lines(sale_id,variant_id,quantity,unit_price)
 VALUES($1,1,1,2000.00),($1,$2,3,500.00)`, mixedID, productVariant); err != nil {
		t.Fatalf("a mixed sale must be admitted: %v", err)
	}
	if _, err := mixed.Exec(ctx, `INSERT INTO sale_units(sale_id,variant_id,unit_ordinal,serial_number,warranty_months)
 VALUES($1,1,1,'DOOR002',12)`, mixedID); err != nil {
		t.Fatalf("the battery unit must be admitted: %v", err)
	}
	if err := mixed.Commit(ctx); err != nil {
		t.Fatalf("a complete mixed sale must commit: %v", err)
	}
	if got := saleScalar(t, ctx, p, `SELECT existing::text FROM inventory_balances
 WHERE location_id=2 AND variant_id=1`); got != "198" {
		t.Fatalf("the battery line must deduct its piece, got %s", got)
	}
	if got := saleScalar(t, ctx, p, `SELECT existing::text FROM inventory_balances
 WHERE location_id=2 AND variant_id=$1`, productVariant); got != "197" {
		t.Fatalf("the product line must deduct its three bottles, got %s", got)
	}

	// The deferred header door of 031 still refuses a battery line short of its units, word
	// for word: two pieces, one serial, nothing stored.
	short, shortID := beginWarrantedSale(t, ctx, p, "4000.00")
	if _, err := short.Exec(ctx, `INSERT INTO sale_lines(sale_id,variant_id,quantity,unit_price)
 VALUES($1,1,2,2000.00)`, shortID); err != nil {
		t.Fatal("the battery line itself must be admitted")
	}
	if _, err := short.Exec(ctx, `INSERT INTO sale_units(sale_id,variant_id,unit_ordinal,serial_number)
 VALUES($1,1,1,'DOOR003')`, shortID); err != nil {
		t.Fatal("the first unit must be admitted")
	}
	commitErr = short.Commit(ctx)
	if code := execRefusalCode(commitErr); code != "LV012" {
		t.Fatalf("a battery line short of its units must be refused with LV012, got %q from %v",
			code, commitErr)
	}
	if message := saleRefusalMessage(commitErr); message != batteryUnitRefusal {
		t.Fatalf("the header door must keep saying %q, got %q", batteryUnitRefusal, message)
	}

	// 4. A line never leaves a sale: the immutability guard of 025 answers a delete, and the
	// new door must not replace that answer with a unit refusal of its own. The cancellation
	// path of the product writes a return document and deletes no line at all.
	deleting, err := p.Begin(ctx)
	if err != nil {
		t.Fatal("the deleting transaction could not start")
	}
	defer func() { _ = deleting.Rollback(context.Background()) }()
	_, err = deleting.Exec(ctx, `DELETE FROM sale_lines WHERE sale_id=$1 AND variant_id=1`, mixedID)
	if err == nil {
		t.Fatal("a sold line must never be deleted")
	}
	switch code := execRefusalCode(err); code {
	case "LV012", "LV013", "LV014":
		t.Fatalf("the delete is refused by the immutability guard, not by the unit door: %s %v", code, err)
	}
	if !strings.Contains(err.Error(), "immutable") {
		t.Fatalf("the delete must still be refused by the immutability guard, got %v", err)
	}
	_ = deleting.Rollback(ctx)
	if got := saleScalar(t, ctx, p, `SELECT count(*)::text FROM sale_lines WHERE sale_id=$1`, mixedID); got != "2" {
		t.Fatalf("the refused delete must leave both lines, the sale has %s", got)
	}
	t.Logf("092: a line delete is still the immutability guard's refusal")
}

// TestSaleLineUnitsDoorShape reads the version as PostgreSQL receives it and asserts the
// shape the two doors share: one body that names the sale it judges, the header door
// delegating from NEW.id, the line door resolving the document from the side that changed,
// and one deferred constraint trigger over the three events of a line.
func TestSaleLineUnitsDoorShape(t *testing.T) {
	b, err := migrations.Files.ReadFile(migration092)
	if err != nil {
		t.Fatal("the sale line unit door migration must be embedded", err)
	}
	sql := statements(string(b))
	for _, required := range []string{
		// The rule is stated once, in one function that names the document it judges.
		"CREATE OR REPLACE FUNCTION check_sale_units(p_sale_id bigint) RETURNS void",
		"WHERE line.sale_id=p_sale_id",
		"FROM sale_lines WHERE sale_id=p_sale_id",
		// The header door of 031 keeps its name and now delegates.
		"CREATE OR REPLACE FUNCTION require_sale_units() RETURNS trigger LANGUAGE plpgsql AS $$",
		"PERFORM check_sale_units(NEW.id);",
		// The line door resolves the sale from the side of the event that changed it.
		"CREATE OR REPLACE FUNCTION require_sale_line_units() RETURNS trigger LANGUAGE plpgsql AS $$",
		"IF TG_OP = 'DELETE' THEN",
		"document_id := OLD.sale_id;",
		"document_id := NEW.sale_id;",
		"PERFORM check_sale_units(document_id);",
		// Deferred to the commit of the transaction that touched the line, for all three
		// events: an insert is the hole of today, an update and a delete are the ones a
		// later schema could open.
		"CREATE CONSTRAINT TRIGGER require_sale_line_units",
		"AFTER INSERT OR UPDATE OR DELETE ON sale_lines",
		"DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_sale_line_units();",
	} {
		if !strings.Contains(sql, required) {
			t.Errorf("missing %s", required)
		}
	}
	// The rule is restated once and never twice: a second copy of a refusal is a second rule
	// that can drift.
	for _, message := range []string{batteryUnitRefusal, productUnitRefusal, unitsLimitRefusal} {
		if got := strings.Count(sql, message); got != 1 {
			t.Errorf("the rule must be stated once, %q appears %d times", message, got)
		}
	}
	// A door judges a document; it never writes one, and it never restates a historical
	// version. The transaction of 031 stays the owner of its own trigger.
	for _, forbidden := range []string{
		"CREATE TABLE", "ALTER TABLE", "DROP TRIGGER", "DROP FUNCTION",
		"INSERT INTO", "DELETE FROM", "TRUNCATE",
	} {
		if strings.Contains(sql, forbidden) {
			t.Errorf("a guard must never %s", forbidden)
		}
	}
	// The migration says why the door exists and which neighbour it leaves alone, in prose,
	// for whoever writes the next door of this document.
	comment := string(b)
	for _, documented := range []string{
		"already-committed",
		"require_sale_total",
		"one unit per sold piece",
	} {
		if !strings.Contains(comment, documented) {
			t.Errorf("the migration must document %q", documented)
		}
	}
}
