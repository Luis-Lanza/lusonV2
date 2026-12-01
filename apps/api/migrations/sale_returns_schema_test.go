package migrations_test

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/testpg"
	"luson/api/migrations"
)

// migration080 is the sale that comes back: the first document in the schema that undoes a sale
// without editing it, and the migration that stops the serial index from being the last authority
// on a battery being sellable.
const migration080 = "080_sale_returns.sql"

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

// TestSaleReturnGuards proves the document on a live database: what it moves and what it refuses.
// The refusals are the database's, each with its own SQLSTATE, because the store maps that code and
// nothing else.
func TestSaleReturnGuards(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 240*time.Second)
	t.Cleanup(cancel)
	p := testpg.Open(t)
	applyMigrationRange(t, ctx, p, 80)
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
		saleWithUnits(t, ctx, p, "RET010")
		tx, other := openWarrantySale(t, ctx, p, 1)
		_, err := tx.Exec(ctx, `INSERT INTO sale_units(sale_id,variant_id,unit_ordinal,serial_number,warranty_months)
 VALUES($1,1,1,'RET010',12)`, other)
		execRefusal(t, err, "LV009")
		_ = tx.Rollback(ctx)
	})

	t.Run("a unit comes back once", func(t *testing.T) {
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
		sale := saleWithUnits(t, ctx, p, "RET030")
		tx, id := openReturn(t, ctx, p, sale, "devolucion", "4000.00", 0)
		_, err := tx.Exec(ctx, `INSERT INTO sale_return_lines(return_id,sale_id,variant_id,quantity,unit_price)
 VALUES($1,$2,1,2,2000.00)`, id, sale)
		execRefusal(t, err, "LV025")
		_ = tx.Rollback(ctx)
	})

	t.Run("a sale is returned for what it was sold for", func(t *testing.T) {
		sale := saleWithUnits(t, ctx, p, "RET040")
		tx, id := openReturn(t, ctx, p, sale, "devolucion", "2500.00", 0)
		_, err := tx.Exec(ctx, `INSERT INTO sale_return_lines(return_id,sale_id,variant_id,quantity,unit_price)
 VALUES($1,$2,1,1,2500.00)`, id, sale)
		execRefusal(t, err, "LV028")
		_ = tx.Rollback(ctx)
	})

	t.Run("a return states the money of its lines", func(t *testing.T) {
		sale := saleWithUnits(t, ctx, p, "RET050")
		tx, id := openReturn(t, ctx, p, sale, "devolucion", "1500.00", 0)
		returnLine(t, ctx, tx, id, sale, 1, "2000.00")
		returnUnit(t, ctx, tx, id, sale, 1)
		commitRefusal(t, ctx, tx, "LV030")
	})

	t.Run("a battery comes back with its unit", func(t *testing.T) {
		sale := saleWithUnits(t, ctx, p, "RET060")
		tx, id := openReturn(t, ctx, p, sale, "devolucion", "2000.00", 0)
		returnLine(t, ctx, tx, id, sale, 1, "2000.00")
		commitRefusal(t, ctx, tx, "LV031")
	})

	t.Run("a cancellation returns the sale whole", func(t *testing.T) {
		sale := saleWithUnits(t, ctx, p, "RET070", "RET071")
		tx, id := openReturn(t, ctx, p, sale, "cancelacion", "2000.00", 0)
		returnLine(t, ctx, tx, id, sale, 1, "2000.00")
		returnUnit(t, ctx, tx, id, sale, 1)
		commitRefusal(t, ctx, tx, "LV023")
	})

	t.Run("a cancellation is the only return of its sale", func(t *testing.T) {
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
		sale := saleWithUnits(t, ctx, p, "RET090")
		openReturnRefused(t, ctx, p, sale, "devolucion", "2000.00", 31*24*time.Hour, "LV024")
	})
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
