package migrations_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/testpg"
	"luson/api/migrations"
)

// migration083 states that the uniqueness of a serial is a guarantee of the database and not of
// the application: the liveness of a sold unit moves into a projection of its own, where a unique
// key states it, and the two doors of 080/081 that decided it by reading a snapshot are retired.
const migration083 = "083_sale_live_serials.sql"

// liveSerialKey is the projection's own key, and its name is part of the contract: the trigger
// that writes the projection reads it to tell the domain's refusal from a collision with itself,
// and the store reads it to publish the same refusal when the engine states the collision first.
const liveSerialKey = "sale_live_serials_serial_key"

// The shape of the projection, asserted on the file PostgreSQL receives: the table keyed by the
// sold unit, the unique serial it carries, the backfill that starts it in the state every existing
// unit already had, the two triggers that are the only writers, the provenance that keeps a client
// from poisoning it by hand, the domain's refusal around the key's own 23505, the row door restated
// to read the projection, and the two compensations of 081 this file retires.
func TestSaleLiveSerialProjectionStructure(t *testing.T) {
	b, err := migrations.Files.ReadFile(migration083)
	if err != nil {
		t.Fatal("the live serial migration must be embedded", err)
	}
	sql := statements(string(b))
	for _, required := range []string{
		// The projection: keyed by the unit, so two rows can never name one sale unit.
		"CREATE TABLE sale_live_serials (",
		"serial_key text NOT NULL CHECK (char_length(serial_key) BETWEEN 1 AND 64)",
		"PRIMARY KEY (sale_id, variant_id, unit_ordinal)",
		"FOREIGN KEY (sale_id, variant_id, unit_ordinal)",
		"REFERENCES sale_units(sale_id, variant_id, unit_ordinal)",
		// The rule itself, as a structure instead of a read.
		"CREATE UNIQUE INDEX " + liveSerialKey + " ON sale_live_serials (serial_key)",
		// The backfill: the units no return names, folded and trimmed the way the doors compare.
		"INSERT INTO sale_live_serials(sale_id, variant_id, unit_ordinal, serial_key)",
		"SELECT unit.sale_id, unit.variant_id, unit.unit_ordinal, upper(btrim(unit.serial_number))",
		"FROM sale_return_units returned",
		// Maintenance by trigger and only by trigger: the two doors of the fact.
		"CREATE TRIGGER register_live_serial AFTER INSERT ON sale_units",
		"CREATE TRIGGER release_live_serial AFTER INSERT ON sale_return_units",
		"DELETE FROM sale_live_serials",
		// A client writes none of it: the marker the trigger sets and the depth only a trigger
		// reaches, which is the pair 045, 054 and 081 already use for system-written rows.
		"CREATE TRIGGER guard_sale_live_serial BEFORE INSERT OR UPDATE OR DELETE ON sale_live_serials",
		"CREATE TRIGGER guard_sale_live_serial_truncate BEFORE TRUNCATE ON sale_live_serials",
		"current_setting('luson.sale_live_serial', true)",
		"pg_trigger_depth() < 2",
		// The refusal keeps its shape: the key's 23505 is the domain's LV009, with the serial.
		"EXCEPTION WHEN unique_violation THEN",
		"GET STACKED DIAGNOSTICS refused_constraint = CONSTRAINT_NAME;",
		"IF refused_constraint = '" + liveSerialKey + "' THEN",
		"MESSAGE='Serial number was already sold'",
		"DETAIL=NEW.serial_number",
		// The row door restated whole from 080, with its duplicate read moved onto the projection.
		"CREATE OR REPLACE FUNCTION admit_sale_unit() RETURNS trigger LANGUAGE plpgsql AS $$",
		"FROM sale_live_serials live",
		"PERFORM pg_advisory_xact_lock(hashtext('sale_units:' || upper(btrim(NEW.serial_number))));",
		// What the index makes redundant leaves with the fact it was compensating for.
		"DROP TRIGGER refuse_repeated_live_serial ON sale_units;",
		"DROP FUNCTION refuse_repeated_live_serial();",
		"DROP INDEX sale_units_serial_live;",
	} {
		if !strings.Contains(sql, required) {
			t.Errorf("missing %s", required)
		}
	}
	// Every refusal of the door this file restates survives the restatement, and the guard that
	// keeps the projection system-written states its own.
	for _, code := range []string{"LV009", "LV010", "LV011", "LV014", "LV034"} {
		if !strings.Contains(sql, "ERRCODE='"+code+"'") {
			t.Errorf("missing SQLSTATE %s", code)
		}
	}
	// The two doors 080/081 left standing stay standing: the unit comes back once (080) and the
	// serial's own lock is still taken before the read (031), so the door can still refuse first.
	for _, kept := range []string{"sale_return_units_once", "advisory_xact_lock"} {
		if strings.Contains(sql, "DROP INDEX "+kept) || strings.Contains(sql, "DROP FUNCTION "+kept) {
			t.Errorf("083 must not retire %s", kept)
		}
	}
	// Nothing of the sale or of its units is written here: the projection is a derived fact and the
	// documents it derives from are immutable.
	for _, forbidden := range []string{
		"UPDATE sale_units", "DELETE FROM sale_units", "ALTER TABLE sale_units",
		"ALTER TABLE sale_return_units", "UPDATE sale_return_units", "DELETE FROM sale_return_units",
		"UPDATE sales", "DELETE FROM sales", "DROP TABLE", "TRUNCATE sale_live_serials",
	} {
		if strings.Contains(sql, forbidden) {
			t.Errorf("the live serial migration must never write %s", forbidden)
		}
	}
	// The header states the invariant where a reader looks for it, and says what it costs: a
	// projection can drift, and the reason it is still the authority is that no snapshot read can
	// state the fact the key states.
	for _, documented := range []string{
		"sale_live_serials", "at most one live sale per serial", "REPEATABLE READ", "serial_key",
		"drift", "AFTER INSERT ON sale_units",
	} {
		if !strings.Contains(string(b), documented) {
			t.Errorf("the migration must document its own decision: %s", documented)
		}
	}
}

// TestSaleLiveSerialStateWithoutTheProjection quotes the state 083 exists to make unrepresentable.
// A serial belongs to at most one live sale, and at 082 that fact is decided twice -- by the row
// door under the serial's own lock (080) and by the statement-level door over a transition table
// (081) -- and both of them read. A read answers with the snapshot its statement started with, so
// the guarantee holds only at the isolation level this system writes in; a writer at REPEATABLE
// READ keeps the snapshot it started with, both doors read the world before the other sale, and
// both admit a row. The fixture cannot make one synthetic session hold two snapshots, so it states
// the same thing where it is observable: it sets the two doors aside, which is what a stricter
// isolation level makes of them, and the schema stores the two live rows of one battery without
// having a structure to refuse them.
func TestSaleLiveSerialStateWithoutTheProjection(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	t.Cleanup(cancel)
	p := testpg.Open(t)
	applyMigrationRange(t, ctx, p, 82)
	seedLiveSerialFixture(t, ctx, p)

	saleWithUnits(t, ctx, p, "LIVE01")
	if _, err := p.Exec(ctx, `INSERT INTO auth_accounts(location_id,username,password_hash)
 VALUES(2,'sucursal_b','x')`); err != nil {
		t.Fatal("the second account of the fixture could not be provisioned")
	}
	// The two doors of the serial, set aside: what a writer at REPEATABLE READ leaves them reading.
	for _, door := range []string{"admit_sale_unit", "refuse_repeated_live_serial"} {
		if _, err := p.Exec(ctx, "ALTER TABLE sale_units DISABLE TRIGGER "+door); err != nil {
			t.Fatalf("the %s door could not be set aside: %v", door, err)
		}
	}
	tx, other := openWarrantySale(t, ctx, p, 1)
	if _, err := tx.Exec(ctx, `INSERT INTO sale_units(sale_id,variant_id,unit_ordinal,serial_number,warranty_months)
 VALUES($1,1,1,'LIVE01',12)`, other); err != nil {
		t.Fatalf("without the projection the second live row of a serial is stored: %v", err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatalf("the sale of the same battery must commit while no structure refuses it: %v", err)
	}
	if got := soldRowsOf(t, ctx, p, "LIVE01"); got != 2 {
		t.Fatalf("the failing state is two live rows of one serial, got %d", got)
	}
	t.Logf("at 082 the schema holds %d rows of one serial, no return names either, and no unique index "+
		"over the folded serial exists", soldRowsOf(t, ctx, p, "LIVE01"))
	var projection *string
	if err := p.QueryRow(ctx, `SELECT to_regclass('sale_live_serials')::text`).Scan(&projection); err != nil {
		t.Fatalf("the schema could not be read: %v", err)
	}
	if projection != nil {
		t.Fatalf("082 must hold no projection of the live serials, found %q", *projection)
	}
	// The only index the schema holds over the folded serial at 082 is the non-unique one 081 added
	// for its reads, so the two rows this database stores are exactly the state no structure
	// refuses: a fact decided by reads, held only as long as every writer shares one snapshot.
	var unique bool
	if err := p.QueryRow(ctx, `SELECT index_row.indisunique FROM pg_index index_row
 JOIN pg_class index_class ON index_class.oid=index_row.indexrelid
 WHERE index_class.relname='sale_units_serial_live'`).Scan(&unique); err != nil {
		t.Fatalf("the expression index of 081 could not be read: %v", err)
	}
	if unique {
		t.Fatal("082 must hold no unique index over the serial")
	}
}

// TestSaleLiveSerialsFollowTheDoors proves the projection on a live database: a sold unit
// registers its serial, a returned unit releases it, the sequence of both stays exactly the set of
// live units, a hand-written row is refused, and the key refuses the duplicate a blind row door
// cannot -- which is the whole of the decision, stated where it is provable.
func TestSaleLiveSerialsFollowTheDoors(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 240*time.Second)
	t.Cleanup(cancel)
	p := testpg.Open(t)
	applyMigrationRange(t, ctx, p, 83)
	seedLiveSerialFixture(t, ctx, p)

	t.Run("the key is the structure that states the rule", func(t *testing.T) {
		var definition string
		if err := p.QueryRow(ctx, `SELECT indexdef FROM pg_indexes
 WHERE schemaname='public' AND indexname=$1`, liveSerialKey).Scan(&definition); err != nil {
			t.Fatalf("the projection must carry its unique key: %v", err)
		}
		if !strings.Contains(definition, "UNIQUE INDEX") || !strings.Contains(definition, "(serial_key)") {
			t.Fatalf("the key states one row per serial, got %q", definition)
		}
		// The compensations of 081 are gone, and the guard of the return document stays.
		var triggers, indexes int
		if err := p.QueryRow(ctx, `SELECT
  (SELECT count(*) FROM pg_trigger WHERE tgname='refuse_repeated_live_serial'),
  (SELECT count(*) FROM pg_class WHERE relname='sale_units_serial_live' AND relkind='i')
`).Scan(&triggers, &indexes); err != nil {
			t.Fatalf("the retired objects could not be read: %v", err)
		}
		if triggers != 0 || indexes != 0 {
			t.Fatalf("081's second authority must be retired: %d triggers, %d indexes", triggers, indexes)
		}
	})

	t.Run("a sold unit registers its serial", func(t *testing.T) {
		sale := saleWithUnits(t, ctx, p, "REG001")
		if got := liveSerialSale(t, ctx, p, "REG001"); got != sale {
			t.Fatalf("the serial of a sold unit is live on its sale %d, the projection says %d", sale, got)
		}
		if got := countLiveSerials(t, ctx, p, "REG001"); got != 1 {
			t.Fatalf("one live sale is one row of the projection, got %d", got)
		}
	})

	t.Run("a returned unit releases its serial and the resale takes it", func(t *testing.T) {
		fundDrawer(t, ctx, p)
		sale := saleWithUnits(t, ctx, p, "REL001")
		tx, id := openReturn(t, ctx, p, sale, "cancelacion", "2000.00", 0)
		returnLine(t, ctx, tx, id, sale, 1, "2000.00")
		returnUnit(t, ctx, tx, id, sale, 1)
		if err := tx.Commit(ctx); err != nil {
			t.Fatalf("the cancellation must commit: %v", err)
		}
		if got := countLiveSerials(t, ctx, p, "REL001"); got != 0 {
			t.Fatalf("the serial of a returned unit is released, %d projection rows left", got)
		}
		resold := saleWithUnits(t, ctx, p, "REL001")
		if got := liveSerialSale(t, ctx, p, "REL001"); got != resold {
			t.Fatalf("the resale is the live sale of the serial %d, the projection says %d", resold, got)
		}
	})

	t.Run("the projection follows a mixed sequence of sales and returns", func(t *testing.T) {
		fundDrawer(t, ctx, p)
		first := saleWithUnits(t, ctx, p, "MIX01", "MIX02")
		tx, id := openReturn(t, ctx, p, first, "devolucion", "2000.00", 0)
		returnLine(t, ctx, tx, id, first, 1, "2000.00")
		returnUnit(t, ctx, tx, id, first, 1)
		if err := tx.Commit(ctx); err != nil {
			t.Fatalf("the partial return must commit: %v", err)
		}
		if got := countLiveSerials(t, ctx, p, "MIX01"); got != 0 {
			t.Fatalf("the returned unit is not live, %d projection rows left", got)
		}
		if got := countLiveSerials(t, ctx, p, "MIX02"); got != 1 {
			t.Fatalf("the unit that stayed is live once, got %d", got)
		}
		resale := saleWithUnits(t, ctx, p, "MIX01")
		saleWithUnits(t, ctx, p, "MIX03")
		if got := countLiveSerials(t, ctx, p, "MIX01"); got != 1 {
			t.Fatalf("the resold serial is live once, got %d", got)
		}
		if got := liveSerialSale(t, ctx, p, "MIX01"); got != resale {
			t.Fatalf("the resale is the live sale of the resold serial %d, got %d", resale, got)
		}
		assertProjectionIsTheLiveState(t, ctx, p)
	})

	t.Run("a hand-written row of the projection is refused", func(t *testing.T) {
		fundDrawer(t, ctx, p)
		sale := saleWithUnits(t, ctx, p, "GUARD1", "GUARD2")
		tx, id := openReturn(t, ctx, p, sale, "devolucion", "2000.00", 0)
		returnLine(t, ctx, tx, id, sale, 1, "2000.00")
		returnUnit(t, ctx, tx, id, sale, 1)
		if err := tx.Commit(ctx); err != nil {
			t.Fatalf("the partial return must commit: %v", err)
		}
		before := liveSerialState(t, ctx, p)
		for _, attempt := range []struct {
			name string
			sql  string
			args []any
		}{
			// The returned unit's serial, so the row is a fact about a real unit and the foreign
			// key is satisfied: only the provenance of the row is missing.
			{name: "insert of a released serial", sql: `INSERT INTO sale_live_serials(
 sale_id,variant_id,unit_ordinal,serial_key) VALUES($1,1,1,'GUARD1')`, args: []any{sale}},
			{name: "insert beside a live unit", sql: `INSERT INTO sale_live_serials(
 sale_id,variant_id,unit_ordinal,serial_key) VALUES($1,1,2,'OTHER1')`, args: []any{sale}},
			{name: "update", sql: `UPDATE sale_live_serials SET serial_key='POISON'`},
			{name: "delete", sql: `DELETE FROM sale_live_serials`},
		} {
			_, err := p.Exec(ctx, attempt.sql, attempt.args...)
			execRefusalMessage(t, err, "LV034", "written by the sold and returned units")
			if got := liveSerialState(t, ctx, p); got != before {
				t.Fatalf("a refused %s changed the projection: %q, want %q", attempt.name, got, before)
			}
		}
		_, err := p.Exec(ctx, `TRUNCATE sale_live_serials`)
		execRefusalMessage(t, err, "LV034", "written by the sold and returned units")
		if got := liveSerialState(t, ctx, p); got != before {
			t.Fatalf("a refused truncate changed the projection: %q, want %q", got, before)
		}
	})

	// The last subtest, because it leaves the row door set aside inside its own window: the door
	// that decides by reading is what a writer at REPEATABLE READ blinds, and the duplicate is
	// refused anyway -- by the key, with the domain's refusal and the serial in its detail.
	t.Run("the index refuses the duplicate a blind row door cannot", func(t *testing.T) {
		saleWithUnits(t, ctx, p, "BLIND1")
		if _, err := p.Exec(ctx, "ALTER TABLE sale_units DISABLE TRIGGER admit_sale_unit"); err != nil {
			t.Fatalf("the row door could not be set aside: %v", err)
		}
		t.Cleanup(func() {
			cleanup, done := context.WithTimeout(context.Background(), 10*time.Second)
			defer done()
			if _, err := p.Exec(cleanup, "ALTER TABLE sale_units ENABLE TRIGGER admit_sale_unit"); err != nil {
				t.Errorf("the row door must be restored: %v", err)
			}
		})
		tx, other := openWarrantySale(t, ctx, p, 1)
		_, err := tx.Exec(ctx, `INSERT INTO sale_units(sale_id,variant_id,unit_ordinal,serial_number,warranty_months)
 VALUES($1,1,1,'BLIND1',12)`, other)
		execRefusalMessage(t, err, "LV009", "already sold")
		execRefusalDetail(t, err, "LV009", "BLIND1")
		_ = tx.Rollback(ctx)
		if got := soldRowsOf(t, ctx, p, "BLIND1"); got != 1 {
			t.Fatalf("the refused row must not be stored, %d rows of one serial", got)
		}
		if got := countLiveSerials(t, ctx, p, "BLIND1"); got != 1 {
			t.Fatalf("the refused row must not be live, %d projection rows", got)
		}
	})
}

// TestSaleLiveSerialsBackfill proves the projection over the state the doors already left: a
// database that sold units before this file existed is migrated, and the projection starts as
// exactly the units no return names. Before the vertical of the series every unit was live, so no
// pre-existing behaviour changes; a returned unit is the one that is not live and it must not enter.
func TestSaleLiveSerialsBackfill(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	t.Cleanup(cancel)
	p := testpg.Open(t)
	applyMigrationRange(t, ctx, p, 82)
	seedLiveSerialFixture(t, ctx, p)

	fundDrawer(t, ctx, p)
	kept := saleWithUnits(t, ctx, p, "BCK001")
	returned := saleWithUnits(t, ctx, p, "BCK002")
	tx, id := openReturn(t, ctx, p, returned, "cancelacion", "2000.00", 0)
	returnLine(t, ctx, tx, id, returned, 1, "2000.00")
	returnUnit(t, ctx, tx, id, returned, 1)
	if err := tx.Commit(ctx); err != nil {
		t.Fatalf("the cancellation must commit before the projection exists: %v", err)
	}
	// The projection is created by 083 over the state the doors left, which is the only way to
	// observe the backfill: applyMigrationRange applies a prefix, so the file itself is applied here.
	applyOneMigration(t, ctx, p, migration083)

	if got := countLiveSerials(t, ctx, p, "BCK001"); got != 1 {
		t.Fatalf("a unit no return names is live after the backfill, got %d", got)
	}
	if got := liveSerialSale(t, ctx, p, "BCK001"); got != kept {
		t.Fatalf("the live row of the backfill names its own sale %d, got %d", kept, got)
	}
	if got := countLiveSerials(t, ctx, p, "BCK002"); got != 0 {
		t.Fatalf("a returned unit is not live, %d rows of the backfill", got)
	}
	assertProjectionIsTheLiveState(t, ctx, p)

	// And the projection the backfill started keeps the fact from that instant on: the returned
	// serial is sellable again and the live one is refused, with the domain's own refusal.
	if _, err := p.Exec(ctx, `INSERT INTO auth_accounts(location_id,username,password_hash)
 VALUES(2,'sucursal_b','x')`); err != nil {
		t.Fatal("the second account of the fixture could not be provisioned")
	}
	resold := saleWithUnits(t, ctx, p, "BCK002")
	if got := liveSerialSale(t, ctx, p, "BCK002"); got != resold {
		t.Fatalf("the backfilled schema sells the returned serial again: live sale %d, want %d", got, resold)
	}
	tx2, other := openWarrantySale(t, ctx, p, 1)
	_, err := tx2.Exec(ctx, `INSERT INTO sale_units(sale_id,variant_id,unit_ordinal,serial_number,warranty_months)
 VALUES($1,1,1,'BCK001',12)`, other)
	execRefusalMessage(t, err, "LV009", "already sold")
	execRefusalDetail(t, err, "LV009", "BCK001")
	_ = tx2.Rollback(ctx)
	assertProjectionIsTheLiveState(t, ctx, p)
}

// seedLiveSerialFixture installs the counter these tests sell at: the prefix catalogue, the
// warehouse and branch accounts, one price pair for the fixture battery and its shelf stock. It is
// the fixture of the return document's own test, stated once here because every test of this file
// starts a database of its own.
func seedLiveSerialFixture(t *testing.T, ctx context.Context, p *pgxpool.Pool) {
	t.Helper()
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
}

// applyOneMigration applies a single embedded version, so a test can hand a database the one file
// whose backfill it wants to observe instead of the whole prefix it was built from.
func applyOneMigration(t *testing.T, ctx context.Context, p *pgxpool.Pool, name string) {
	t.Helper()
	sql, err := migrations.Files.ReadFile(name)
	if err != nil {
		t.Fatalf("embedded migration %s is unreadable", name)
	}
	if _, err := p.Exec(ctx, string(sql)); err != nil {
		t.Fatalf("migration %s failed: %v", name, err)
	}
}

// countLiveSerials reads how many rows of the projection name one serial, folded and trimmed the
// way every door of the serial compares it.
func countLiveSerials(t *testing.T, ctx context.Context, p *pgxpool.Pool, serial string) int {
	t.Helper()
	var rows int
	if err := p.QueryRow(ctx, `SELECT count(*) FROM sale_live_serials
 WHERE serial_key=upper(btrim($1))`, serial).Scan(&rows); err != nil {
		t.Fatalf("the projection of %s could not be read: %v", serial, err)
	}
	return rows
}

// liveSerialSale answers the sale the projection names for one serial, so a resold battery is
// proven to be live on its new sale and not on the one it came back from.
func liveSerialSale(t *testing.T, ctx context.Context, p *pgxpool.Pool, serial string) int64 {
	t.Helper()
	var sale int64
	if err := p.QueryRow(ctx, `SELECT sale_id FROM sale_live_serials
 WHERE serial_key=upper(btrim($1))`, serial).Scan(&sale); err != nil {
		t.Fatalf("the live sale of %s could not be read: %v", serial, err)
	}
	return sale
}

// soldRowsOf counts the rows of `sale_units` that state one serial, live or not: the compact way to
// say whether the schema stored the second row at all.
func soldRowsOf(t *testing.T, ctx context.Context, p *pgxpool.Pool, serial string) int {
	t.Helper()
	var rows int
	if err := p.QueryRow(ctx, `SELECT count(*) FROM sale_units
 WHERE upper(btrim(serial_number))=upper(btrim($1))`, serial).Scan(&rows); err != nil {
		t.Fatalf("the units of %s could not be read: %v", serial, err)
	}
	return rows
}

// liveSerialState is every row of the projection as one value, so "a refused write changed
// nothing" is a comparison instead of a promise about a row.
func liveSerialState(t *testing.T, ctx context.Context, p *pgxpool.Pool) string {
	t.Helper()
	var state string
	if err := p.QueryRow(ctx, `SELECT coalesce(string_agg(
    sale_id::text || '/' || variant_id::text || '/' || unit_ordinal::text || '=' || serial_key,
    ',' ORDER BY sale_id, variant_id, unit_ordinal), '') FROM sale_live_serials`).Scan(&state); err != nil {
		t.Fatalf("the projection could not be read as one value: %v", err)
	}
	return state
}

// assertProjectionIsTheLiveState is the drift guard: the projection is read against the units it
// projects, and the five counts it answers are the whole of the invariant. Nothing in the schema
// can stop a future door from forgetting to release a serial, so the fact is stated here and
// proven after a sequence that walks both doors: the rows of the projection are exactly the units
// no return names, each one folded the way the doors compare it.
func assertProjectionIsTheLiveState(t *testing.T, ctx context.Context, p *pgxpool.Pool) {
	t.Helper()
	var projected, live, orphaned, returned, unfolded int
	if err := p.QueryRow(ctx, `SELECT
  (SELECT count(*) FROM sale_live_serials),
  (SELECT count(*) FROM sale_units unit
    WHERE NOT EXISTS (
          SELECT 1 FROM sale_return_units returned
           WHERE returned.sale_id=unit.sale_id
             AND returned.variant_id=unit.variant_id
             AND returned.unit_ordinal=unit.unit_ordinal)),
  (SELECT count(*) FROM sale_live_serials live
    WHERE NOT EXISTS (
          SELECT 1 FROM sale_units unit
           WHERE unit.sale_id=live.sale_id
             AND unit.variant_id=live.variant_id
             AND unit.unit_ordinal=live.unit_ordinal)),
  (SELECT count(*) FROM sale_live_serials live
    JOIN sale_return_units returned
      ON returned.sale_id=live.sale_id
     AND returned.variant_id=live.variant_id
     AND returned.unit_ordinal=live.unit_ordinal),
  (SELECT count(*) FROM sale_live_serials live
    JOIN sale_units unit
      ON unit.sale_id=live.sale_id
     AND unit.variant_id=live.variant_id
     AND unit.unit_ordinal=live.unit_ordinal
    WHERE live.serial_key <> upper(btrim(unit.serial_number)))
`).Scan(&projected, &live, &orphaned, &returned, &unfolded); err != nil {
		t.Fatalf("the projection could not be read against its units: %v", err)
	}
	if projected != live {
		t.Fatalf("the projection holds %d rows for %d live units", projected, live)
	}
	t.Logf("the projection holds %d rows for %d live units: none orphaned, none of a returned "+
		"unit, none stating a serial its unit does not state", projected, live)
	if orphaned != 0 {
		t.Fatalf("%d rows of the projection name no sold unit", orphaned)
	}
	if returned != 0 {
		t.Fatalf("%d rows of the projection name a returned unit", returned)
	}
	if unfolded != 0 {
		t.Fatalf("%d rows of the projection state a serial the unit does not state", unfolded)
	}
}
