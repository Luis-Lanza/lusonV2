package migrations_test

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/testpg"
	"luson/api/migrations"
)

// migration080 is the sale that comes back: the first document in the schema that undoes a sale
// without editing it, and the migration that stops the serial index from being the last authority
// on a battery being sellable.
const migration080 = "080_sale_returns.sql"

// migration081 states the corrections of 080: the statement-level serial authority a BEFORE ROW
// trigger cannot be, the index those reads need, the claim bound to the unit and to the live sale
// instead of to the sale that came back, and the provenance of the movement that pays a return.
const migration081 = "081_sale_return_guards.sql"

// migration082 states that the money of a return is final in the till: the admission of the ledger is
// restated whole from 081 with one refusal added, the correction that answers the movement a return
// wrote, because a return is a document and the answer to a document is another document (S16, S15).
const migration082 = "082_sale_return_money_is_final.sql"

// The document's shape, asserted on the file PostgreSQL receives: the three tables, the key that
// makes an uncertain retry replay, the guards of the three tables, the doors that move stock and
// money, the domain refusals of the returned unit, and the one function of 031/056 this migration
// restates so a serial that came back is sellable again.
func TestSaleReturnSchemaStructure(t *testing.T) {
	b, err := migrations.Files.ReadFile(migration080)
	if err != nil {
		t.Fatal("the sale return migration must be embedded", err)
	}
	sql := statements(string(b))
	for _, required := range []string{
		// The document: a key, a reason, and the one sale it answers.
		"CREATE TABLE sale_returns",
		"operation_key text NOT NULL UNIQUE CHECK (operation_key ~ '^[A-Za-z0-9_-]{16,128}$')",
		"sale_id bigint NOT NULL REFERENCES sales(id)",
		"kind text NOT NULL CHECK (kind IN ('cancelacion','devolucion'))",
		"amount numeric(12,2) NOT NULL CHECK (amount > 0 AND amount <> 'NaN'::numeric)",
		"reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 500)",
		// The lines answer the sale's own lines, and the units answer them.
		"CREATE TABLE sale_return_lines",
		"PRIMARY KEY (return_id, sale_id, variant_id)",
		"FOREIGN KEY (sale_id, variant_id) REFERENCES sale_lines(sale_id, variant_id)",
		"CREATE TABLE sale_return_units",
		"FOREIGN KEY (sale_id, variant_id, unit_ordinal)",
		// A unit comes back once, and that is the fact the serial trigger reads.
		"CREATE UNIQUE INDEX sale_return_units_once",
		// Nothing of a return is edited, truncate included.
		"CREATE TRIGGER protect_sale_returns BEFORE UPDATE OR DELETE ON sale_returns",
		"CREATE TRIGGER protect_sale_returns_truncate BEFORE TRUNCATE ON sale_returns",
		"CREATE TRIGGER protect_sale_return_lines BEFORE UPDATE OR DELETE ON sale_return_lines",
		"CREATE TRIGGER protect_sale_return_units BEFORE UPDATE OR DELETE ON sale_return_units",
		// The rules answer before the balance moves.
		"CREATE TRIGGER admit_sale_return BEFORE INSERT ON sale_returns",
		"CREATE TRIGGER admit_sale_return_line BEFORE INSERT ON sale_return_lines",
		"CREATE TRIGGER apply_sale_return_line BEFORE INSERT ON sale_return_lines",
		"CREATE TRIGGER admit_sale_return_unit BEFORE INSERT ON sale_return_units",
		// The balance idiom of every stock door: lock the row, refuse a missing one, sum in numeric.
		"MESSAGE='A sale return requires an existing balance row'",
		"UPDATE inventory_balances SET existing=total::bigint",
		// The money leaves the till of the open period, as a fifth kind of its book.
		"CREATE TRIGGER write_sale_return_cash AFTER INSERT ON sale_returns",
		"CHECK (kind IN ('gasto','recaudacion','aporte','correccion','devolucion'))",
		// What the document says at commit, when every line and unit is written.
		"CREATE CONSTRAINT TRIGGER require_sale_return_total AFTER INSERT ON sale_returns",
		"DEFERRABLE INITIALLY DEFERRED",
		// The serial: the trigger stays, the index leaves.
		"CREATE OR REPLACE FUNCTION admit_sale_unit() RETURNS trigger LANGUAGE plpgsql AS $$",
		"DROP INDEX sale_units_serial_number",
		"PERFORM pg_advisory_xact_lock(hashtext('sale_units:' || upper(btrim(NEW.serial_number))));",
	} {
		if !strings.Contains(sql, required) {
			t.Errorf("missing %s", required)
		}
	}
	// The trigger restated whole must keep every refusal of 031/056, and carry the new ones: a
	// restatement that loses one is a silently weaker door.
	for _, code := range []string{"LV009", "LV010", "LV011", "LV014", "LV020", "LV021", "LV022",
		"LV023", "LV024", "LV025", "LV026", "LV027", "LV028", "LV029", "LV030", "LV031", "LV032"} {
		if !strings.Contains(sql, "ERRCODE='"+code+"'") {
			t.Errorf("missing SQLSTATE %s", code)
		}
	}
	// The serial trigger must count only the live rows: the exclusion is the whole of S6.
	if !strings.Contains(sql, "FROM sale_return_units returned") {
		t.Error("the serial trigger must exclude the units a return names")
	}
	// Nothing of the sale is edited by this file: the immutable document stays immutable.
	for _, forbidden := range []string{
		"UPDATE sales", "DELETE FROM sales", "UPDATE sale_lines", "DELETE FROM sale_lines",
		"UPDATE sale_units", "DELETE FROM sale_units", "ALTER TABLE sales ",
	} {
		if strings.Contains(sql, forbidden) {
			t.Errorf("a sale return must never write %s", forbidden)
		}
	}
}

// The shape of the corrections, asserted on the file PostgreSQL receives: the statement-level
// authority over a serial, the index the row door reads through, the claim that follows the unit, the
// claim lookup that answers the live sale, and the movement of the till that no bare insert writes.
func TestSaleReturnSchemaStructureOfTheGuards(t *testing.T) {
	b, err := migrations.Files.ReadFile(migration081)
	if err != nil {
		t.Fatal("the sale return guard corrections must be embedded", err)
	}
	sql := statements(string(b))
	for _, required := range []string{
		// A1 and A2 are history, and this file still ships what it shipped: a checksummed migration is
		// never edited, so the statement-level authority over a serial and the index its two doors
		// read are stated here even though 083 retires both. The pair of facts is asserted together
		// -- 081 states the second opinion, 083 removes it -- because the authority of the serial is
		// the projection's unique key now, and a test that kept asserting the door alone would be
		// asserting a rule the schema no longer has.
		"REFERENCING NEW TABLE AS inserted",
		"AFTER INSERT ON sale_units",
		"FOR EACH STATEMENT EXECUTE FUNCTION refuse_repeated_live_serial()",
		"HAVING count(*) > 1",
		"CREATE INDEX sale_units_serial_live ON sale_units (upper(btrim(serial_number)))",
		// B3: the document's door is restated without the sale-wide claim, and the claim follows
		// the unit that is being returned, naming the serial it refuses.
		"CREATE OR REPLACE FUNCTION admit_sale_return() RETURNS trigger LANGUAGE plpgsql AS $$",
		"CREATE OR REPLACE FUNCTION admit_sale_return_unit() RETURNS trigger LANGUAGE plpgsql AS $$",
		"MESSAGE='A unit under an open warranty claim is not returned'",
		"DETAIL=returned_serial",
		// B2: the claim resolves the unit no return names, so a resold serial binds to its live sale.
		"CREATE OR REPLACE FUNCTION admit_warranty_case() RETURNS trigger LANGUAGE plpgsql AS $$",
		"WHERE upper(btrim(unit.serial_number))=upper(btrim(NEW.serial_number))",
		"AND NOT EXISTS (\n                  SELECT 1 FROM sale_return_units returned",
		// A4: the movement that pays a return is written by the document that states it.
		"CREATE OR REPLACE FUNCTION admit_branch_cash_movement() RETURNS trigger LANGUAGE plpgsql AS $$",
		"current_setting('luson.sale_return', true)",
		"MESSAGE='A sale return is written by the document that states it'",
	} {
		if !strings.Contains(sql, required) {
			t.Errorf("missing %s", required)
		}
	}
	// What 081 states as a second opinion, 083 retires with the fact it was compensating for: with a
	// physical authority over liveness -- a unique key the engine maintains, which covers a multi-row
	// insert and every isolation level -- a scheduled re-read can only disagree with it (S6, S15).
	retired := statements(mustMigration(t, migration083))
	for _, gone := range []string{
		"DROP TRIGGER refuse_repeated_live_serial ON sale_units;",
		"DROP FUNCTION refuse_repeated_live_serial();",
		"DROP INDEX sale_units_serial_live;",
	} {
		if !strings.Contains(retired, gone) {
			t.Errorf("083 must retire what the projection makes redundant: missing %s", gone)
		}
	}
	// Every refusal of the restated functions keeps its SQLSTATE, and the two corrections add theirs.
	for _, code := range []string{"LV009", "LV020", "LV021", "LV022", "LV023", "LV024", "LV026",
		"LV027", "LV032", "LV033", "LW001", "LW002", "LW003", "LW004", "LW005", "LW009", "LW010",
		"LW013"} {
		if !strings.Contains(sql, "ERRCODE='"+code+"'") {
			t.Errorf("missing SQLSTATE %s", code)
		}
	}
	// The claim is no longer the sale's: a sale of one claimed battery and one clean battery returns
	// the clean one, so the header's door cannot carry the check that refused the whole sale.
	if strings.Contains(sql, "JOIN warranty_cases claim") {
		t.Error("the claim of a unit must not refuse the whole sale")
	}
	// Nothing of the sale is edited by the corrections either: the immutable document stays immutable.
	for _, forbidden := range []string{
		"UPDATE sales", "DELETE FROM sales", "UPDATE sale_lines", "DELETE FROM sale_lines",
		"UPDATE sale_units", "DELETE FROM sale_units", "ALTER TABLE sales ",
	} {
		if strings.Contains(sql, forbidden) {
			t.Errorf("a sale return must never write %s", forbidden)
		}
	}
}

// TestSaleReturnGuards proves the document on a live database: what it moves and what it refuses.
// The refusals are the database's, each with its own SQLSTATE, because the store maps that code and
// nothing else. It applies the whole prefix through 084, so the sale a claim answers -- the door the
// return document shares with the warranty vertical -- is proven in its newest version.
func TestSaleReturnGuards(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 240*time.Second)
	t.Cleanup(cancel)
	p := testpg.Open(t)
	applyMigrationRange(t, ctx, p, 84)
	seedPrefixCatalog(t, ctx, p)
	if _, err := p.Exec(ctx, `INSERT INTO auth_accounts(location_id,username,password_hash)
 VALUES(1,'almacen','x'),(2,'sucursal_a','x')`); err != nil {
		t.Fatal("the accounts could not be provisioned")
	}
	if _, err := p.Exec(ctx, `INSERT INTO branch_prices(branch_location_id,catalog_entry_id,min_price,suggested_price,updated_by_account_id)
 VALUES(2,1,2000.00,2500.00,1)`); err != nil {
		t.Fatal("the price fixture failed")
	}
	seedBranchStock(t, ctx, p, 200, 1)

	t.Run("a partial return puts the unit back and pays the drawer", func(t *testing.T) {
		fundDrawer(t, ctx, p)
		sale := saleWithUnits(t, ctx, p, "RET001", "RET002", "RET003")
		stockBefore, drawerBefore := stockExisting(t, ctx, p, 1), drawerExpected(t, ctx, p, 2)
		tx, id := openReturn(t, ctx, p, sale, "devolucion", "2000.00", 0)
		returnLine(t, ctx, tx, id, sale, 1, "2000.00")
		returnUnit(t, ctx, tx, id, sale, 1)
		if err := tx.Commit(ctx); err != nil {
			t.Fatalf("a partial return must commit: %v", err)
		}
		if got := stockExisting(t, ctx, p, 1); got != stockBefore+1 {
			t.Fatalf("the returned unit must be sellable again: stock %d, want %d", got, stockBefore+1)
		}
		if got := drawerExpected(t, ctx, p, 2); got != drawerBefore-200000 {
			t.Fatalf("the drawer must pay the return: %d cents, want %d", got, drawerBefore-200000)
		}
		var amount string
		if err := p.QueryRow(ctx, `SELECT amount::text FROM branch_cash_movements
 WHERE branch_location_id=2 AND kind='devolucion' ORDER BY id DESC LIMIT 1`).Scan(&amount); err != nil {
			t.Fatalf("the return must leave a movement of the till: %v", err)
		}
		if amount != "2000.00" {
			t.Fatalf("the movement states the money returned: %s", amount)
		}
		// The serial that came back is sellable again: the same battery, a second buyer.
		tx2, resold := openWarrantySale(t, ctx, p, 1)
		if _, err := tx2.Exec(ctx, `INSERT INTO sale_units(sale_id,variant_id,unit_ordinal,serial_number,warranty_months)
 VALUES($1,1,1,'RET001',12)`, resold); err != nil {
			t.Fatalf("a returned serial must be sellable again: %v", err)
		}
		if err := tx2.Commit(ctx); err != nil {
			t.Fatalf("the resale of a returned unit must commit: %v", err)
		}
	})

	t.Run("a live serial is still refused with LV009", func(t *testing.T) {
		fundDrawer(t, ctx, p)
		saleWithUnits(t, ctx, p, "RET010")
		tx, other := openWarrantySale(t, ctx, p, 1)
		_, err := tx.Exec(ctx, `INSERT INTO sale_units(sale_id,variant_id,unit_ordinal,serial_number,warranty_months)
 VALUES($1,1,1,'RET010',12)`, other)
		execRefusal(t, err, "LV009")
		_ = tx.Rollback(ctx)
	})

	t.Run("a unit comes back once", func(t *testing.T) {
		fundDrawer(t, ctx, p)
		sale := saleWithUnits(t, ctx, p, "RET020", "RET021")
		tx, id := openReturn(t, ctx, p, sale, "devolucion", "2000.00", 0)
		returnLine(t, ctx, tx, id, sale, 1, "2000.00")
		returnUnit(t, ctx, tx, id, sale, 1)
		if err := tx.Commit(ctx); err != nil {
			t.Fatalf("the first return must commit: %v", err)
		}
		tx2, id2 := openReturn(t, ctx, p, sale, "devolucion", "2000.00", 0)
		returnLine(t, ctx, tx2, id2, sale, 1, "2000.00")
		_, err := tx2.Exec(ctx, `INSERT INTO sale_return_units(return_id,sale_id,variant_id,unit_ordinal)
 VALUES($1,$2,1,1)`, id2, sale)
		execRefusal(t, err, "LV032")
		_ = tx2.Rollback(ctx)
	})

	t.Run("a return never exceeds what the sale still holds", func(t *testing.T) {
		fundDrawer(t, ctx, p)
		sale := saleWithUnits(t, ctx, p, "RET030")
		tx, id := openReturn(t, ctx, p, sale, "devolucion", "4000.00", 0)
		_, err := tx.Exec(ctx, `INSERT INTO sale_return_lines(return_id,sale_id,variant_id,quantity,unit_price)
 VALUES($1,$2,1,2,2000.00)`, id, sale)
		execRefusal(t, err, "LV025")
		_ = tx.Rollback(ctx)
	})

	t.Run("a sale is returned for what it was sold for", func(t *testing.T) {
		fundDrawer(t, ctx, p)
		sale := saleWithUnits(t, ctx, p, "RET040")
		tx, id := openReturn(t, ctx, p, sale, "devolucion", "2500.00", 0)
		_, err := tx.Exec(ctx, `INSERT INTO sale_return_lines(return_id,sale_id,variant_id,quantity,unit_price)
 VALUES($1,$2,1,1,2500.00)`, id, sale)
		execRefusal(t, err, "LV028")
		_ = tx.Rollback(ctx)
	})

	t.Run("a return states the money of its lines", func(t *testing.T) {
		fundDrawer(t, ctx, p)
		sale := saleWithUnits(t, ctx, p, "RET050")
		tx, id := openReturn(t, ctx, p, sale, "devolucion", "1500.00", 0)
		returnLine(t, ctx, tx, id, sale, 1, "2000.00")
		returnUnit(t, ctx, tx, id, sale, 1)
		commitRefusal(t, ctx, tx, "LV030")
	})

	t.Run("a battery comes back with its unit", func(t *testing.T) {
		fundDrawer(t, ctx, p)
		sale := saleWithUnits(t, ctx, p, "RET060")
		tx, id := openReturn(t, ctx, p, sale, "devolucion", "2000.00", 0)
		returnLine(t, ctx, tx, id, sale, 1, "2000.00")
		commitRefusal(t, ctx, tx, "LV031")
	})

	t.Run("a cancellation returns the sale whole", func(t *testing.T) {
		fundDrawer(t, ctx, p)
		sale := saleWithUnits(t, ctx, p, "RET070", "RET071")
		tx, id := openReturn(t, ctx, p, sale, "cancelacion", "2000.00", 0)
		returnLine(t, ctx, tx, id, sale, 1, "2000.00")
		returnUnit(t, ctx, tx, id, sale, 1)
		commitRefusal(t, ctx, tx, "LV023")
	})

	t.Run("a cancellation is the only return of its sale", func(t *testing.T) {
		fundDrawer(t, ctx, p)
		sale := saleWithUnits(t, ctx, p, "RET080", "RET081")
		tx, id := openReturn(t, ctx, p, sale, "devolucion", "2000.00", 0)
		returnLine(t, ctx, tx, id, sale, 1, "2000.00")
		returnUnit(t, ctx, tx, id, sale, 1)
		if err := tx.Commit(ctx); err != nil {
			t.Fatalf("the partial return must commit: %v", err)
		}
		openReturnRefused(t, ctx, p, sale, "cancelacion", "2000.00", 0, "LV023")
	})

	t.Run("a sale is returned inside its month", func(t *testing.T) {
		fundDrawer(t, ctx, p)
		sale := saleWithUnits(t, ctx, p, "RET090")
		openReturnRefused(t, ctx, p, sale, "devolucion", "2000.00", 31*24*time.Hour, "LV024")
	})

	// S7 is a rule of the unit and not of the sale: a battery in custody for repair is not bought
	// back, and the clean battery sold beside it still is. The refusal names the serial it refuses.
	t.Run("a claimed unit is refused and its clean sibling is not", func(t *testing.T) {
		fundDrawer(t, ctx, p)
		sale := saleWithUnits(t, ctx, p, "CLM01", "CLM02")
		openClaim(t, ctx, p, "CLM02")
		tx, id := openReturn(t, ctx, p, sale, "devolucion", "2000.00", 0)
		returnLine(t, ctx, tx, id, sale, 1, "2000.00")
		returnUnit(t, ctx, tx, id, sale, 1)
		if err := tx.Commit(ctx); err != nil {
			t.Fatalf("the clean unit of a claimed sale must come back: %v", err)
		}
		tx2, id2 := openReturn(t, ctx, p, sale, "devolucion", "2000.00", 0)
		returnLine(t, ctx, tx2, id2, sale, 1, "2000.00")
		_, err := tx2.Exec(ctx, `INSERT INTO sale_return_units(return_id,sale_id,variant_id,unit_ordinal)
 VALUES($1,$2,1,2)`, id2, sale)
		execRefusalMessage(t, err, "LV026", "warranty claim")
		execRefusalDetail(t, err, "LV026", "CLM02")
		_ = tx2.Rollback(ctx)
	})

	// S11: a sale of the vertical before the serials has no unit to put back on a shelf, so the
	// document that answers it is refused instead of inventing a battery that was never recorded.
	t.Run("a sale issued before the sold units is not returned", func(t *testing.T) {
		fundDrawer(t, ctx, p)
		tx, err := p.Begin(ctx)
		if err != nil {
			t.Fatal("the old sale transaction could not start")
		}
		var sale int64
		if err := tx.QueryRow(ctx, `INSERT INTO sales(branch_location_id,cash_amount,customer_name,
 customer_phone,customer_document,total,created_by_account_id)
 VALUES(2,2000.00,'Cliente','3704123456','30111222',2000.00,2) RETURNING id`).Scan(&sale); err != nil {
			t.Fatalf("the old sale header could not be stored: %v", err)
		}
		if _, err := tx.Exec(ctx, `INSERT INTO sale_lines(sale_id,variant_id,quantity,unit_price)
 VALUES($1,1,1,2000.00)`, sale); err != nil {
			t.Fatalf("the old sale line could not be stored: %v", err)
		}
		// The deferred guard of 031 refuses this sale at commit, so it never leaves this
		// transaction: the document is refused while the sale it answers is still uncommitted.
		_, err = tx.Exec(ctx, insertReturnSQL, operationKey(), sale, "devolucion", "2000.00", 0)
		execRefusal(t, err, "LV027")
		_ = tx.Rollback(ctx)
	})

	// A1: two rows of one statement are one serial. A BEFORE ROW trigger cannot see them, and the
	// serial's own lock is re-entrant inside one transaction, so the statement's end is the earliest
	// instant the whole of a batch is a fact.
	t.Run("two rows of one statement are one serial", func(t *testing.T) {
		fundDrawer(t, ctx, p)
		tx, sale := openWarrantySale(t, ctx, p, 2)
		_, err := tx.Exec(ctx, `INSERT INTO sale_units(sale_id,variant_id,unit_ordinal,serial_number,warranty_months)
 VALUES($1,1,1,'DUP01',12),($1,1,2,'DUP01',12)`, sale)
		execRefusalMessage(t, err, "LV009", "already sold")
		execRefusalDetail(t, err, "LV009", "DUP01")
		_ = tx.Rollback(ctx)
	})

	// The same statement that refuses a repeated serial admits a batch of distinct ones, and a serial
	// that came back is live once: the second authority of the serial refuses the duplicate and
	// nothing else.
	t.Run("two distinct serials of one statement are two sales", func(t *testing.T) {
		fundDrawer(t, ctx, p)
		tx, sale := openWarrantySale(t, ctx, p, 2)
		if _, err := tx.Exec(ctx, `INSERT INTO sale_units(sale_id,variant_id,unit_ordinal,serial_number,warranty_months)
 VALUES($1,1,1,'TWO01',12),($1,1,2,'TWO02',12)`, sale); err != nil {
			t.Fatalf("a statement of two distinct serials must be admitted: %v", err)
		}
		if err := tx.Commit(ctx); err != nil {
			t.Fatalf("the sale of two distinct serials must commit: %v", err)
		}
	})

	// B2: the claim answers the battery the client holds, and the battery the client holds is the live
	// sold unit -- not the sale the serial came back from.
	t.Run("a claim binds to the live sale of its serial", func(t *testing.T) {
		fundDrawer(t, ctx, p)
		first := saleWithUnits(t, ctx, p, "RSL01")
		tx, id := openReturn(t, ctx, p, first, "cancelacion", "2000.00", 0)
		returnLine(t, ctx, tx, id, first, 1, "2000.00")
		returnUnit(t, ctx, tx, id, first, 1)
		if err := tx.Commit(ctx); err != nil {
			t.Fatalf("the cancellation must commit: %v", err)
		}
		second := saleWithUnits(t, ctx, p, "RSL01")
		claim := openClaim(t, ctx, p, "RSL01")
		var bound int64
		if err := p.QueryRow(ctx, `SELECT sale_id FROM warranty_cases WHERE id=$1`, claim).Scan(&bound); err != nil {
			t.Fatalf("the sale the claim answers could not be read: %v", err)
		}
		if bound != second {
			t.Fatalf("the claim must answer the live sale %d, it answers %d", second, bound)
		}
	})

	// A serial that came back and nobody rebought is not a sold unit at all, and the claim keeps the
	// answer it gives when a serial was never sold.
	t.Run("a returned serial nobody rebought answers like one never sold", func(t *testing.T) {
		fundDrawer(t, ctx, p)
		sale := saleWithUnits(t, ctx, p, "RSL02")
		tx, id := openReturn(t, ctx, p, sale, "cancelacion", "2000.00", 0)
		returnLine(t, ctx, tx, id, sale, 1, "2000.00")
		returnUnit(t, ctx, tx, id, sale, 1)
		if err := tx.Commit(ctx); err != nil {
			t.Fatalf("the cancellation must commit: %v", err)
		}
		_, err := p.Exec(ctx, `INSERT INTO warranty_cases(branch_location_id,origin,serial_number,
 declared_failure,created_by_account_id)
 VALUES(2,'warranty_claim','RSL02','No arranca el motor',2)`)
		execRefusal(t, err, "LW002")
	})

	// S15: a sale comes back in parts until nothing is left, each unit credited exactly once, and the
	// unit that already came back is not returned a second time.
	t.Run("a sale is returned in parts until nothing is left", func(t *testing.T) {
		fundDrawer(t, ctx, p)
		sale := saleWithUnits(t, ctx, p, "PRT01", "PRT02", "PRT03")
		stockBefore, drawerBefore := stockExisting(t, ctx, p, 1), drawerExpected(t, ctx, p, 2)
		for _, ordinal := range []int{1, 2} {
			tx, id := openReturn(t, ctx, p, sale, "devolucion", "2000.00", 0)
			returnLine(t, ctx, tx, id, sale, 1, "2000.00")
			returnUnit(t, ctx, tx, id, sale, ordinal)
			if err := tx.Commit(ctx); err != nil {
				t.Fatalf("the partial return of unit %d must commit: %v", ordinal, err)
			}
		}
		if got := stockExisting(t, ctx, p, 1); got != stockBefore+2 {
			t.Fatalf("each returned unit must be credited once: stock %d, want %d", got, stockBefore+2)
		}
		if got := drawerExpected(t, ctx, p, 2); got != drawerBefore-400000 {
			t.Fatalf("each return must pay once: %d cents, want %d", got, drawerBefore-400000)
		}
		tx, id := openReturn(t, ctx, p, sale, "devolucion", "2000.00", 0)
		returnLine(t, ctx, tx, id, sale, 1, "2000.00")
		_, err := tx.Exec(ctx, `INSERT INTO sale_return_units(return_id,sale_id,variant_id,unit_ordinal)
 VALUES($1,$2,1,1)`, id, sale)
		execRefusal(t, err, "LV032")
		_ = tx.Rollback(ctx)
	})

	// S16: a return is a document, not a movement someone edits back. The money of a returned unit came
	// back because a document stated it, and it goes back only through another document, so the till
	// refuses a correction that answers the movement of a return.
	t.Run("a return of the till is not corrected here", func(t *testing.T) {
		fundDrawer(t, ctx, p)
		sale := saleWithUnits(t, ctx, p, "CRT01")
		tx, id := openReturn(t, ctx, p, sale, "devolucion", "2000.00", 0)
		returnLine(t, ctx, tx, id, sale, 1, "2000.00")
		returnUnit(t, ctx, tx, id, sale, 1)
		if err := tx.Commit(ctx); err != nil {
			t.Fatalf("the return must commit: %v", err)
		}
		var movement int64
		if err := p.QueryRow(ctx, `SELECT id FROM branch_cash_movements
 WHERE branch_location_id=2 AND kind='devolucion' ORDER BY id DESC LIMIT 1`).Scan(&movement); err != nil {
			t.Fatalf("the return left no movement: %v", err)
		}
		_, err := p.Exec(ctx, `INSERT INTO branch_cash_movements(branch_location_id,kind,amount,
 description,created_by_account_id,corrects_id) VALUES(2,'correccion',2000.00,'Reverso',2,$1)`, movement)
		execRefusal(t, err, "LC030")
	})

	// A4: the money of a return leaves the till because a document states it, never because someone
	// typed the kind of the movement by hand.
	t.Run("a bare movement of a return is refused", func(t *testing.T) {
		fundDrawer(t, ctx, p)
		_, err := p.Exec(ctx, `INSERT INTO branch_cash_movements(
        branch_location_id,kind,amount,description,created_by_account_id)
 VALUES(2,'devolucion',1000.00,'Devolución sin documento',2)`)
		execRefusalMessage(t, err, "LV033", "document that states it")
	})
}

// The money of a return, asserted on the file PostgreSQL receives (S16, S15): 082 restates the
// admission of the till whole -- every statement of 081's version is a statement of this one -- and
// adds exactly one refusal, the correction that answers the movement a return wrote. The code is the
// one 046 owns for a target the book may not answer, and never the bound of the amount.
func TestSaleReturnMoneyIsFinalStructure(t *testing.T) {
	b, err := migrations.Files.ReadFile(migration082)
	if err != nil {
		t.Fatal("the money of a return migration must be embedded", err)
	}
	sql := statements(string(b))
	for _, required := range []string{
		"CREATE OR REPLACE FUNCTION admit_branch_cash_movement() RETURNS trigger LANGUAGE plpgsql AS $$",
		"SELECT movement.branch_location_id,",
		"FROM branch_cash_movements movement WHERE movement.id=NEW.corrects_id FOR UPDATE;",
		"IF corrected_kind = 'devolucion' THEN",
		"MESSAGE='A return of the till is not corrected here'",
		"PERFORM assert_branch_drawer_holds(NEW.branch_location_id, NEW.kind, corrected_kind, NEW.amount);",
	} {
		if !strings.Contains(sql, required) {
			t.Errorf("missing %s", required)
		}
	}
	// The restatement keeps the whole admission of 081, statement by statement, so the refusal of a
	// return is never bought with a rule of the ledger that was dropped on the way.
	kept := map[string]int{}
	for _, line := range guardStatements(t, migration082) {
		kept[line]++
	}
	for _, line := range guardStatements(t, migration081) {
		kept[line]--
		if kept[line] < 0 {
			t.Errorf("082 must keep the statement of 081 verbatim: %s", line)
		}
	}
	// What it adds is the refusal of a corrected return and nothing else: no other code, no message of
	// another fact, and no widening of the correction it refuses.
	added := 0
	for line, left := range kept {
		if left <= 0 {
			continue
		}
		added += left
		if strings.Contains(line, "ERRCODE=") && !strings.Contains(line, "'LC030'") {
			t.Errorf("082 refuses a corrected return with LC030 and nothing else, it adds %q", line)
		}
	}
	if added == 0 {
		t.Error("082 must add the refusal of a corrected return")
	}
	if strings.Count(sql, "ERRCODE='LC030'") !=
		strings.Count(statements(string(mustMigration(t, migration081))), "ERRCODE='LC030'")+1 {
		t.Error("082 adds exactly one LC030 refusal")
	}
	// The ledger is refused a correction, never reshaped: this version states no table, no trigger, no
	// index and no other function, and it writes no row of the book itself.
	for _, forbidden := range []string{
		"CREATE TABLE", "CREATE TRIGGER", "CREATE INDEX", "CREATE FUNCTION", "DROP ",
		"ALTER TABLE", "INSERT INTO branch_cash_movements", "UPDATE branch_cash_movements",
		"DELETE FROM", "TRUNCATE ",
	} {
		if strings.Contains(sql, forbidden) {
			t.Errorf("082 refuses one correction and reshapes nothing: it must not use %q", forbidden)
		}
	}
}

// guardStatements answers the statements of the admission of the till one migration states, without
// their comments, so a restatement is proven against the version it restates instead of against a
// summary of it.
func guardStatements(t *testing.T, name string) []string {
	t.Helper()
	text := mustMigration(t, name)
	start := strings.Index(text, "CREATE OR REPLACE FUNCTION admit_branch_cash_movement")
	if start < 0 {
		t.Fatalf("%s must restate the admission of the till", name)
	}
	end := strings.Index(text[start:], "\n$$;")
	if end < 0 {
		t.Fatalf("%s must close the function it restates", name)
	}
	lines := []string{}
	for _, line := range strings.Split(text[start:start+end], "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "--") {
			continue
		}
		lines = append(lines, trimmed)
	}
	return lines
}

// mustMigration reads one embedded version or fails the test that needs it.
func mustMigration(t *testing.T, name string) string {
	t.Helper()
	b, err := migrations.Files.ReadFile(name)
	if err != nil {
		t.Fatalf("embedded migration %s is unreadable", name)
	}
	return string(b)
}

// openReturn starts one return document and leaves the transaction to the caller, so a refusal of a
// line or of the commit is observed where it happens. The offset moves the document's own clock,
// which is what the month is counted against.
func openReturn(t *testing.T, ctx context.Context, p *pgxpool.Pool, sale int64, kind, amount string,
	offset time.Duration) (pgx.Tx, int64) {
	t.Helper()
	tx, err := p.Begin(ctx)
	if err != nil {
		t.Fatal("the return transaction could not start")
	}
	// A subtest that fails between the header and the commit must not keep the connection: the
	// fixture's pool waits for it forever and the whole file ends in a timeout instead of a
	// failure. Rolling back a committed transaction is a no-op.
	t.Cleanup(func() { _ = tx.Rollback(ctx) })
	var id int64
	if err := tx.QueryRow(ctx, insertReturnSQL, operationKey(), sale, kind, amount,
		int(offset.Seconds())).Scan(&id); err != nil {
		t.Fatalf("the return header must be admitted: %v", err)
	}
	return tx, id
}

// openReturnRefused asserts the document's own header is refused with its own SQLSTATE.
func openReturnRefused(t *testing.T, ctx context.Context, p *pgxpool.Pool, sale int64, kind, amount string,
	offset time.Duration, code string) {
	t.Helper()
	tx, err := p.Begin(ctx)
	if err != nil {
		t.Fatal("the return transaction could not start")
	}
	_, err = tx.Exec(ctx, insertReturnSQL, operationKey(), sale, kind, amount, int(offset.Seconds()))
	execRefusal(t, err, code)
	_ = tx.Rollback(ctx)
}

// fundDrawer gives the drawer its own fund before a subtest spends cash, so the subtest passes on its
// own instead of depending on the money an earlier one banked: every subtest is a fresh till.
func fundDrawer(t *testing.T, ctx context.Context, p *pgxpool.Pool) {
	t.Helper()
	if _, err := p.Exec(ctx, `INSERT INTO branch_cash_movements(
        branch_location_id,kind,amount,description,created_by_account_id)
 VALUES(2,'aporte',100000.00,'Fondo de la caja de la prueba',2)`); err != nil {
		t.Fatalf("the drawer fund of the subtest must be admitted: %v", err)
	}
}

// openClaim opens a warranty claim on one sold serial, in the shape 065 admits: the branch states the
// serial and the failure, and the database resolves the sale and the variant from it.
func openClaim(t *testing.T, ctx context.Context, p *pgxpool.Pool, serial string) int64 {
	t.Helper()
	var id int64
	if err := p.QueryRow(ctx, `INSERT INTO warranty_cases(branch_location_id,origin,serial_number,
 declared_failure,created_by_account_id)
 VALUES(2,'warranty_claim',$1,'No arranca el motor',2) RETURNING id`, serial).Scan(&id); err != nil {
		t.Fatalf("the claim on %s must be opened: %v", serial, err)
	}
	return id
}

// execRefusalDetail asserts a refusal carries its own SQLSTATE and names the fact in its DETAIL, which
// is where the domain states the serial of the unit it refuses.
func execRefusalDetail(t *testing.T, err error, code, contains string) {
	t.Helper()
	var pg *pgconn.PgError
	if !errors.As(err, &pg) || pg.Code != code {
		t.Fatalf("expected SQLSTATE %s, got %v", code, err)
	}
	if !strings.Contains(pg.Detail, contains) {
		t.Fatalf("the refusal must name %q in its detail, got %q", contains, pg.Detail)
	}
}

// The header of a return, as the counter states it: the branch of the session, the account that
// signs it, and the document's own clock.
const insertReturnSQL = `INSERT INTO sale_returns(
    operation_key,sale_id,branch_location_id,kind,amount,reason,created_by_account_id,created_at)
 VALUES($1,$2,2,$3,$4::numeric,'Cliente devuelve la batería',2,
        now() + ($5::int || ' seconds')::interval)
 RETURNING id`

// saleWithUnits commits one sale of the asked serials, with one unit per battery and a term on it,
// and answers its id. A sale that issues a warranty states the complete customer (057, LV015), so
// this fixture does.
func saleWithUnits(t *testing.T, ctx context.Context, p *pgxpool.Pool, serials ...string) int64 {
	t.Helper()
	tx, id := openWarrantySale(t, ctx, p, int64(len(serials)))
	for i, serial := range serials {
		if _, err := tx.Exec(ctx, `INSERT INTO sale_units(sale_id,variant_id,unit_ordinal,serial_number,warranty_months)
 VALUES($1,1,$2,$3,12)`, id, i+1, serial); err != nil {
			t.Fatalf("the unit %s could not be stored: %v", serial, err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatalf("the sale fixture must commit: %v", err)
	}
	return id
}

// openWarrantySale is one sale header with the complete customer its warranty requires, one line of
// the asked quantity, and the transaction left to the caller.
func openWarrantySale(t *testing.T, ctx context.Context, p *pgxpool.Pool, quantity int64) (pgx.Tx, int64) {
	t.Helper()
	tx, err := p.Begin(ctx)
	if err != nil {
		t.Fatal("the sale transaction could not start")
	}
	var id int64
	amount := 2000 * quantity
	if err := tx.QueryRow(ctx, `INSERT INTO sales(branch_location_id,cash_amount,customer_name,customer_phone,customer_document,total,created_by_account_id)
 VALUES(2,$1::numeric,'Cliente','3704123456','30111222',$1::numeric,2) RETURNING id`, amount).Scan(&id); err != nil {
		t.Fatalf("the sale header could not be stored: %v", err)
	}
	if _, err := tx.Exec(ctx, `INSERT INTO sale_lines(sale_id,variant_id,quantity,unit_price)
 VALUES($1,1,$2,2000.00)`, id, quantity); err != nil {
		t.Fatalf("the sale line could not be stored: %v", err)
	}
	return tx, id
}

// returnLine writes one line of the document.
func returnLine(t *testing.T, ctx context.Context, tx pgx.Tx, id, sale int64, quantity int64, price string) {
	t.Helper()
	if _, err := tx.Exec(ctx, `INSERT INTO sale_return_lines(return_id,sale_id,variant_id,quantity,unit_price)
 VALUES($1,$2,1,$3,$4::numeric)`, id, sale, quantity, price); err != nil {
		t.Fatalf("the line of the return could not be stored: %v", err)
	}
}

// returnUnit writes one returned battery.
func returnUnit(t *testing.T, ctx context.Context, tx pgx.Tx, id, sale int64, ordinal int) {
	t.Helper()
	if _, err := tx.Exec(ctx, `INSERT INTO sale_return_units(return_id,sale_id,variant_id,unit_ordinal)
 VALUES($1,$2,1,$3)`, id, sale, ordinal); err != nil {
		t.Fatalf("the unit of the return could not be stored: %v", err)
	}
}

// stockExisting reads the sellable stock of the branch for the fixture's variant.
func stockExisting(t *testing.T, ctx context.Context, p *pgxpool.Pool, variant int) int64 {
	t.Helper()
	var existing int64
	if err := p.QueryRow(ctx, `SELECT existing FROM inventory_balances
 WHERE location_id=2 AND variant_id=$1`, variant).Scan(&existing); err != nil {
		t.Fatalf("the balance could not be read: %v", err)
	}
	return existing
}

// drawerExpected reads the expectation of the till in cents, so the money is compared as a number
// and never as a formatted string.
func drawerExpected(t *testing.T, ctx context.Context, p *pgxpool.Pool, branch int) int64 {
	t.Helper()
	var cents int64
	if err := p.QueryRow(ctx, `SELECT (branch_drawer_expected($1) * 100)::bigint`, branch).Scan(&cents); err != nil {
		t.Fatalf("the expectation of the drawer could not be read: %v", err)
	}
	return cents
}

// returnKeys makes every document of the file unique without sharing state between tests.
var returnKeys int

func operationKey() string {
	returnKeys++
	return fmt.Sprintf("sale-return-%014d", returnKeys)
}
