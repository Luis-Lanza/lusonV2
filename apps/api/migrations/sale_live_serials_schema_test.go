package migrations_test

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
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

// migration084 is the claim's door reading the live serial where the live serial is stated: 083
// retired the expression index the door folded the serial through, so the sold unit a claim answers
// is resolved on the projection's unique key and joined back to `sale_units` for what the claim
// states -- the term, the sale and the variant.
const migration084 = "084_warranty_claim_reads_the_live_serial.sql"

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

// The shape of the claim's door, asserted on the file PostgreSQL receives: the serial is resolved
// through the projection by the folded key every door of the serial compares, the unit row is joined
// back for what the claim states, and the expression is no longer folded over the whole sold-units
// table -- the read 083 left unindexed. It is compared against the version it restates, statement by
// statement, because a restatement that loses one refusal is a silently weaker door.
func TestWarrantyClaimReadsTheLiveSerialStructure(t *testing.T) {
	b, err := migrations.Files.ReadFile(migration084)
	if err != nil {
		t.Fatal("the claim's door must read the live serial from an embedded migration", err)
	}
	sql := statements(string(b))
	for _, required := range []string{
		// The door restated whole, so every refusal of it is stated by this file.
		"CREATE OR REPLACE FUNCTION admit_warranty_case() RETURNS trigger LANGUAGE plpgsql AS $$",
		// The resolution: the projection's key, and the unit row joined back by its own key.
		"FROM sale_live_serials live",
		"JOIN sale_units unit",
		"ON unit.sale_id=live.sale_id",
		"AND unit.variant_id=live.variant_id",
		"AND unit.unit_ordinal=live.unit_ordinal",
		"WHERE live.serial_key=upper(btrim(NEW.serial_number));",
		// What the claim states is still read off the sold unit it answers.
		"SELECT unit.* INTO claimed",
		"IF claimed.warranty_months IS NULL THEN",
		"SELECT sale.created_at INTO sold_at FROM sales sale WHERE sale.id=claimed.sale_id;",
		"NEW.sale_id := claimed.sale_id;",
		"NEW.variant_id := claimed.variant_id;",
	} {
		if !strings.Contains(sql, required) {
			t.Errorf("missing %s", required)
		}
	}
	// The lookup is no longer a fold over the sold units, and the exclusion 081 decided per claim is
	// now a row of the projection: keeping either would leave the claim scanning the table whose
	// index 083 retired.
	for _, gone := range []string{
		"upper(btrim(unit.serial_number))=upper(btrim(NEW.serial_number))",
		"FROM sale_units unit\n",
		"sale_return_units",
	} {
		if strings.Contains(sql, gone) {
			t.Errorf("the claim resolves the serial through the projection and states none of %q", gone)
		}
	}
	// A restatement is proven against the version it restates: 084 states 081's door with exactly one
	// block replaced, so nothing else of the door can drift on the way.
	removed, added := statementDelta(claimDoorStatements(t, migration081), claimDoorStatements(t, migration084))
	if want := map[string]int{
		"FROM sale_units unit": 1,
		"WHERE upper(btrim(unit.serial_number))=upper(btrim(NEW.serial_number))": 1,
		"AND NOT EXISTS (":                              1,
		"SELECT 1 FROM sale_return_units returned":      1,
		"WHERE returned.sale_id=unit.sale_id":           1,
		"AND returned.variant_id=unit.variant_id":       1,
		"AND returned.unit_ordinal=unit.unit_ordinal);": 1,
	}; !reflect.DeepEqual(removed, want) {
		t.Errorf("084 replaces exactly the resolution of 081, it removed %v", removed)
	}
	if want := map[string]int{
		"FROM sale_live_serials live":                            1,
		"JOIN sale_units unit":                                   1,
		"ON unit.sale_id=live.sale_id":                           1,
		"AND unit.variant_id=live.variant_id":                    1,
		"AND unit.unit_ordinal=live.unit_ordinal":                1,
		"WHERE live.serial_key=upper(btrim(NEW.serial_number));": 1,
	}; !reflect.DeepEqual(added, want) {
		t.Errorf("084 adds exactly the projection's read, it added %v", added)
	}
	// Every refusal keeps its code, its order and its message: the restated door is the same door
	// with one read moved and never a weaker one.
	if got, want := refusalStatements(claimDoorStatements(t, migration084)),
		refusalStatements(claimDoorStatements(t, migration081)); !reflect.DeepEqual(got, want) {
		t.Errorf("every refusal of the door must keep its code, its order and its message:\ngot  %v\nwant %v",
			got, want)
	}
	for _, code := range []string{"LW001", "LW002", "LW003", "LW004", "LW005", "LW009", "LW010", "LW013"} {
		if !strings.Contains(sql, "ERRCODE='"+code+"'") {
			t.Errorf("missing SQLSTATE %s", code)
		}
	}
	// No new structure: the projection's unique key already serves the read, and 083's two triggers
	// already maintain it.
	for _, forbidden := range []string{
		"CREATE TABLE", "CREATE INDEX", "CREATE TRIGGER", "DROP ", "ALTER TABLE",
		"INSERT INTO", "DELETE FROM", "TRUNCATE", "UPDATE warranty_cases",
	} {
		if strings.Contains(sql, forbidden) {
			t.Errorf("084 moves one read and adds nothing: it must not use %q", forbidden)
		}
	}
	// The header states why the read moved and that the meaning did not: both cases of a serial that
	// is not live answer the one refusal the door already gave the first of them.
	for _, documented := range []string{
		"sale_live_serials", "sale_units_serial_live", "sequential scan", "sale_return_units",
		"LW002", "never sold", "came back",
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

// TestWarrantyClaimAnswersTheLiveSerial proves the door 084 installs on a live database, at both
// ends of the fact it now reads: a serial that is live binds its claim to the live sale, and a
// serial that is not live answers the refusal the door already gave a serial nobody sold -- whether
// nobody ever sold it or the branch bought it back. The answer is the point of this test: the read
// moved, the meaning did not.
func TestWarrantyClaimAnswersTheLiveSerial(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 240*time.Second)
	t.Cleanup(cancel)
	p := testpg.Open(t)
	applyMigrationRange(t, ctx, p, 84)
	seedLiveSerialFixture(t, ctx, p)

	t.Run("a claim binds to the live sale of its serial", func(t *testing.T) {
		fundDrawer(t, ctx, p)
		first := saleWithUnits(t, ctx, p, "CLV01")
		tx, id := openReturn(t, ctx, p, first, "cancelacion", "2000.00", 0)
		returnLine(t, ctx, tx, id, first, 1, "2000.00")
		returnUnit(t, ctx, tx, id, first, 1)
		if err := tx.Commit(ctx); err != nil {
			t.Fatalf("the cancellation must commit: %v", err)
		}
		second := saleWithUnits(t, ctx, p, "CLV01")
		claim := openClaim(t, ctx, p, "CLV01")
		var bound int64
		if err := p.QueryRow(ctx, `SELECT sale_id FROM warranty_cases WHERE id=$1`, claim).Scan(&bound); err != nil {
			t.Fatalf("the sale the claim answers could not be read: %v", err)
		}
		if bound != second {
			t.Fatalf("the claim must answer the live sale %d, it answers %d", second, bound)
		}
	})

	t.Run("a returned serial nobody rebought answers like a serial never sold", func(t *testing.T) {
		fundDrawer(t, ctx, p)
		neverSold := claimRefusal(t, ctx, p, "CLV02")
		sale := saleWithUnits(t, ctx, p, "CLV03")
		tx, id := openReturn(t, ctx, p, sale, "cancelacion", "2000.00", 0)
		returnLine(t, ctx, tx, id, sale, 1, "2000.00")
		returnUnit(t, ctx, tx, id, sale, 1)
		if err := tx.Commit(ctx); err != nil {
			t.Fatalf("the cancellation must commit: %v", err)
		}
		cases := countWarrantyCases(t, ctx, p)
		returned := claimRefusal(t, ctx, p, "CLV03")
		if returned.Code != "LW002" {
			t.Fatalf("a serial whose unit came back is not a sold unit: got %s %q",
				returned.Code, returned.Message)
		}
		if returned.Code != neverSold.Code || returned.Message != neverSold.Message {
			t.Fatalf("a returned serial must answer as a serial never sold: returned %s %q, never sold %s %q",
				returned.Code, returned.Message, neverSold.Code, neverSold.Message)
		}
		if !strings.Contains(returned.Detail, "CLV03") || !strings.Contains(neverSold.Detail, "CLV02") {
			t.Fatalf("each refusal names the serial it refuses, got %q and %q", returned.Detail, neverSold.Detail)
		}
		if got := countWarrantyCases(t, ctx, p); got != cases {
			t.Fatalf("a refused claim stores nothing: %d cases, want %d", got, cases)
		}
	})
}

// claimRefusal states one claim on a serial and answers the refusal it got, so the two cases of a
// serial that is not live are compared as the door's answer instead of as two separate assertions.
func claimRefusal(t *testing.T, ctx context.Context, p *pgxpool.Pool, serial string) *pgconn.PgError {
	t.Helper()
	_, err := p.Exec(ctx, `INSERT INTO warranty_cases(branch_location_id,origin,serial_number,
 declared_failure,created_by_account_id)
 VALUES(2,'warranty_claim',$1,'No arranca el motor',2)`, serial)
	var refused *pgconn.PgError
	if !errors.As(err, &refused) {
		t.Fatalf("the claim on %s must be refused by the database, got %v", serial, err)
	}
	return refused
}

// countWarrantyCases reads how many cases the fixture holds, so a refused claim is proven to store
// nothing instead of merely answering.
func countWarrantyCases(t *testing.T, ctx context.Context, p *pgxpool.Pool) int {
	t.Helper()
	var rows int
	if err := p.QueryRow(ctx, `SELECT count(*) FROM warranty_cases`).Scan(&rows); err != nil {
		t.Fatalf("the cases could not be counted: %v", err)
	}
	return rows
}

// claimDoorStatements answers the statements of the claim's door one migration states, without their
// comments, so a restatement is proven against the version it restates and not against a summary of
// it.
func claimDoorStatements(t *testing.T, name string) []string {
	t.Helper()
	text := mustMigration(t, name)
	start := strings.Index(text, "CREATE OR REPLACE FUNCTION admit_warranty_case")
	if start < 0 {
		t.Fatalf("%s must state the claim's door", name)
	}
	end := strings.Index(text[start:], "\n$$;")
	if end < 0 {
		t.Fatalf("%s must close the function it states", name)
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

// statementDelta answers what one version states and the other does not, as a count per statement,
// so a restatement is compared as the statements it moves instead of as a text.
func statementDelta(was, is []string) (removed, added map[string]int) {
	left := map[string]int{}
	for _, line := range was {
		left[line]++
	}
	added = map[string]int{}
	for _, line := range is {
		left[line]--
		if left[line] < 0 {
			added[line]++
			left[line] = 0
		}
	}
	removed = map[string]int{}
	for line, count := range left {
		if count > 0 {
			removed[line] = count
		}
	}
	return removed, added
}

// refusalStatements answers the refusals a door states, in the order it states them: the code, the
// message and the detail of each one travel together, so a restatement that renumbered or reworded
// one is a different list.
func refusalStatements(lines []string) []string {
	refusals := make([]string, 0, 8)
	for _, line := range lines {
		if strings.Contains(line, "ERRCODE=") || strings.Contains(line, "MESSAGE='") ||
			strings.Contains(line, "DETAIL=") {
			refusals = append(refusals, line)
		}
	}
	return refusals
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
