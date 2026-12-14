package migrations_test

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/testpg"
	"luson/api/migrations"
)

// migration091 is the global low stock threshold pair (S1, S3, S10): one row of two
// counters -- one for batteries, one for every other product -- seeded with three and
// three, written by the warehouse administrator and nobody else, never deleted, and
// published on the `inventory` scope the screens already refresh on.
const migration091 = "091_low_stock_thresholds.sql"

// TestLowStockThresholdsMigrationShape reads the embedded version exactly as PostgreSQL
// receives it and asserts the contract it installs. It also asserts what the version must
// not do -- open a second realtime scope, rewrite a stock row, restate a rule another
// migration owns -- because the pair is one global row and every location reads it.
func TestLowStockThresholdsMigrationShape(t *testing.T) {
	b, err := migrations.Files.ReadFile(migration091)
	if err != nil {
		t.Fatal("the low stock thresholds migration must be embedded", err)
	}
	sql := string(b)
	for _, required := range []string{
		// The pair: one row, two non-negative integers, the author and the instant.
		"CREATE TABLE low_stock_thresholds",
		"id smallint PRIMARY KEY CHECK (id = 1)",
		"battery_threshold integer NOT NULL CHECK (battery_threshold >= 0)",
		"other_threshold integer NOT NULL CHECK (other_threshold >= 0)",
		"updated_by_account_id integer REFERENCES auth_accounts(id)",
		"updated_at timestamptz NOT NULL DEFAULT now()",

		// The declared installation values (S3).
		"INSERT INTO low_stock_thresholds(id, battery_threshold, other_threshold) VALUES (1, 3, 3)",

		// The authority: the account row of the warehouse administrator, the same one the
		// administration surface gates a session with, and the instant the database states.
		"CREATE FUNCTION admit_low_stock_thresholds() RETURNS trigger LANGUAGE plpgsql AS $$",
		"CREATE TRIGGER admit_low_stock_thresholds BEFORE UPDATE ON low_stock_thresholds",
		"ERRCODE='LT001'",
		"NEW.updated_at := now()",

		// The pair is replaced, never deleted.
		"CREATE FUNCTION reject_low_stock_threshold_deletion() RETURNS trigger LANGUAGE plpgsql AS $$",
		"CREATE TRIGGER protect_low_stock_thresholds BEFORE DELETE ON low_stock_thresholds",
		"CREATE TRIGGER protect_low_stock_thresholds_truncate BEFORE TRUNCATE ON low_stock_thresholds",

		// A change of the pair is published on the scope 004 already installs and no other.
		"CREATE FUNCTION invalidate_low_stock_thresholds() RETURNS trigger LANGUAGE plpgsql AS $$",
		"CREATE TRIGGER invalidate_low_stock_thresholds_write AFTER UPDATE ON low_stock_thresholds",
		"UPDATE realtime_revisions SET revision = revision + 1 WHERE scope = 'inventory'",
		"PERFORM pg_notify('luson_realtime', 'inventory:0')",
	} {
		if !strings.Contains(sql, required) {
			t.Fatalf("the low stock thresholds migration must state %q", required)
		}
	}
	for _, forbidden := range []string{
		// One global row and one scope: a second counter row or a second audience would
		// widen what a session learns and what a screen must re-read.
		"INSERT INTO realtime_revisions",
		"scope = 'thresholds'",
		// The pair is a setting: this version rewrites no stock and no balance, and it
		// restates no rule another migration owns.
		"UPDATE inventory_balances",
		"ALTER TABLE inventory_balances",
		"DROP TABLE",
	} {
		if strings.Contains(sql, forbidden) {
			t.Fatalf("the low stock thresholds migration must not state %q", forbidden)
		}
	}
}

// lowStockThresholdsDB is the schema of this delivery on a live database, so every guard
// is proved where it runs and not only where it is written.
func lowStockThresholdsDB(t *testing.T) (context.Context, *pgxpool.Pool) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	t.Cleanup(cancel)
	p := testpg.Open(t)
	applyMigrationRange(t, ctx, p, 91)
	return ctx, p
}

// lowStockPrefix writes the two places and the two accounts the authority of the pair is
// judged against: the warehouse administrator and a branch operator. They are inserted
// directly because this delivery's database has no provisioning step -- the migrations are
// the whole schema -- and no initialization_metadata row is written, because no rule here
// reads it.
func lowStockPrefix(t *testing.T, ctx context.Context, p *pgxpool.Pool) {
	t.Helper()
	if _, err := p.Exec(ctx, `INSERT INTO locations(id,name)
 VALUES(1,'Almacén'),(2,'Sucursal A')`); err != nil {
		t.Fatalf("the prefix locations could not be provisioned: %v", err)
	}
	if _, err := p.Exec(ctx, `INSERT INTO auth_accounts(location_id,username,password_hash,must_change_password)
 VALUES(1,'dev_almacen','x',false),(2,'dev_sucursal_a','x',false)`); err != nil {
		t.Fatalf("the authority fixture could not be written: %v", err)
	}
}

// lowStockRefusal runs one statement in a transaction of its own and returns the SQLSTATE
// and the message of the refusal it must produce, or an empty SQLSTATE when the database
// accepted it.
func lowStockRefusal(t *testing.T, ctx context.Context, p *pgxpool.Pool, statement string) (string, string) {
	t.Helper()
	tx, err := p.Begin(ctx)
	if err != nil {
		t.Fatal("the refusal could not be probed")
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err = tx.Exec(ctx, statement); err != nil {
		var pg *pgconn.PgError
		if !errors.As(err, &pg) {
			t.Fatalf("the refusal of %q is not a database refusal: %v", statement, err)
		}
		return pg.Code, pg.Message
	}
	return "", ""
}

// storedPair reads the one row of the table with the author and the instant the database
// recorded for it.
func storedPair(t *testing.T, ctx context.Context, p *pgxpool.Pool) (battery, other int64, author *int64, updated time.Time) {
	t.Helper()
	if err := p.QueryRow(ctx, `SELECT battery_threshold, other_threshold, updated_by_account_id, updated_at
 FROM low_stock_thresholds`).Scan(&battery, &other, &author, &updated); err != nil {
		t.Fatalf("the thresholds row must be readable: %v", err)
	}
	return battery, other, author, updated
}

// TestLowStockThresholdsSchema proves S1 and S3 on a live database: the pair is one row of
// two integers, the installation seeds three and three, and the constraint rejects a
// negative value, a missing value and a second row before any screen can read them.
func TestLowStockThresholdsSchema(t *testing.T) {
	ctx, p := lowStockThresholdsDB(t)

	// The columns exist, with the types the contract publishes and the nullability the
	// audit pair has: a value and an instant are always there, the author of the seed is not.
	for _, column := range []struct{ name, dataType, nullable string }{
		{"id", "smallint", "NO"},
		{"battery_threshold", "integer", "NO"},
		{"other_threshold", "integer", "NO"},
		{"updated_by_account_id", "integer", "YES"},
		{"updated_at", "timestamp with time zone", "NO"},
	} {
		var dataType, nullable string
		err := p.QueryRow(ctx, `SELECT data_type,is_nullable FROM information_schema.columns
 WHERE table_schema='public' AND table_name='low_stock_thresholds' AND column_name=$1`, column.name).
			Scan(&dataType, &nullable)
		if err != nil || dataType != column.dataType || nullable != column.nullable {
			t.Fatalf("the column %s must exist as %s (not null %s), got %q/%q (%v)",
				column.name, column.dataType, column.nullable, dataType, nullable, err)
		}
	}

	// The seed is the declared pair (S3), and its author is the installation: no account
	// exists yet when this migration runs, so the one row without an author is this one.
	var rows int
	if err := p.QueryRow(ctx, `SELECT count(*) FROM low_stock_thresholds`).Scan(&rows); err != nil || rows != 1 {
		t.Fatalf("the thresholds must be exactly one row, got %d (%v)", rows, err)
	}
	battery, other, author, seededAt := storedPair(t, ctx, p)
	if battery != 3 || other != 3 {
		t.Fatalf("the installation must seed three and three, got %d and %d", battery, other)
	}
	if author != nil {
		t.Fatalf("the seed is the installation's act and names no account, got %d", *author)
	}
	if seededAt.IsZero() {
		t.Fatal("the seed must state the instant it was written")
	}

	// A value below zero is refused for each of the two counters, and so is a missing one:
	// the pair is two integers greater than or equal to zero (S3).
	lowStockPrefix(t, ctx, p)
	for name, statement := range map[string]string{
		"negative battery": `UPDATE low_stock_thresholds SET battery_threshold=-1,updated_by_account_id=1`,
		"negative other":   `UPDATE low_stock_thresholds SET other_threshold=-1,updated_by_account_id=1`,
		"missing battery":  `UPDATE low_stock_thresholds SET battery_threshold=NULL,updated_by_account_id=1`,
		"missing other":    `UPDATE low_stock_thresholds SET other_threshold=NULL,updated_by_account_id=1`,
	} {
		if code, message := lowStockRefusal(t, ctx, p, statement); code != "23502" && code != "23514" {
			t.Fatalf("%s must be refused by the constraint, got %q %q", name, code, message)
		}
	}

	// A second row is refused twice: the identity is the constant one, and a second pair
	// with that identity is a duplicate key (S1: one pair for the whole installation).
	for name, statement := range map[string]string{
		"second identity": `INSERT INTO low_stock_thresholds(id,battery_threshold,other_threshold) VALUES(2,3,3)`,
		"duplicate row":   `INSERT INTO low_stock_thresholds(id,battery_threshold,other_threshold) VALUES(1,3,3)`,
	} {
		if code, message := lowStockRefusal(t, ctx, p, statement); code != "23505" && code != "23514" {
			t.Fatalf("%s must be refused, got %q %q", name, code, message)
		}
	}
	if left, right, _, _ := storedPair(t, ctx, p); left != 3 || right != 3 {
		t.Fatalf("a refused write must leave the pair untouched, got %d and %d", left, right)
	}
}

// TestLowStockThresholdsAuthority proves S2 on a live database: the pair is written by the
// warehouse administrator, a branch operator and a row without an author are refused with
// the code the migration declares, a refused write changes nothing, and the instant is the
// database's own and never the caller's.
func TestLowStockThresholdsAuthority(t *testing.T) {
	ctx, p := lowStockThresholdsDB(t)
	lowStockPrefix(t, ctx, p)

	// The branch operator is not the administrator of the warehouse, and a write that names
	// no author is refused too: the pair never changes silently.
	for name, statement := range map[string]string{
		"branch operator": `UPDATE low_stock_thresholds SET battery_threshold=9,other_threshold=9,updated_by_account_id=2`,
		"no author":       `UPDATE low_stock_thresholds SET battery_threshold=9,other_threshold=9,updated_by_account_id=NULL`,
	} {
		if code, message := lowStockRefusal(t, ctx, p, statement); code != "LT001" {
			t.Fatalf("%s must be refused with LT001, got %q %q", name, code, message)
		}
	}
	battery, other, author, seededAt := storedPair(t, ctx, p)
	if battery != 3 || other != 3 || author != nil {
		t.Fatalf("a refused write must leave the pair untouched, got %d/%d author %v", battery, other, author)
	}

	// The administrator writes the pair, and the database stamps the instant: a client that
	// states its own instant is overwritten, never trusted.
	if _, err := p.Exec(ctx, `UPDATE low_stock_thresholds
 SET battery_threshold=5,other_threshold=4,updated_by_account_id=1,updated_at='2000-01-01T00:00:00Z'`); err != nil {
		t.Fatalf("the warehouse administrator must be able to write the pair: %v", err)
	}
	battery, other, author, updated := storedPair(t, ctx, p)
	if battery != 5 || other != 4 || author == nil || *author != 1 {
		t.Fatalf("the write must be stored with its author, got %d/%d author %v", battery, other, author)
	}
	if !updated.After(seededAt) || updated.Year() == 2000 {
		t.Fatalf("the instant must be the database's own, got %s from %s", updated, seededAt)
	}

	// The row keeps its identity: the pair is replaced, never re-identified.
	if code, message := lowStockRefusal(t, ctx, p, `UPDATE low_stock_thresholds
 SET id=2,battery_threshold=5,other_threshold=4,updated_by_account_id=1`); code != "LT003" {
		t.Fatalf("the identity must be refused with LT003, got %q %q", code, message)
	}

	// The pair is never deleted: a deployment without thresholds cannot say what low stock is.
	for name, statement := range map[string]string{
		"delete":   `DELETE FROM low_stock_thresholds`,
		"truncate": `TRUNCATE low_stock_thresholds`,
	} {
		if code, message := lowStockRefusal(t, ctx, p, statement); code != "LT002" {
			t.Fatalf("%s must be refused with LT002, got %q %q", name, code, message)
		}
	}
	if battery, other, _, _ := storedPair(t, ctx, p); battery != 5 || other != 4 {
		t.Fatalf("a refused deletion must leave the pair untouched, got %d/%d", battery, other)
	}
}

// TestLowStockThresholdsPublishInventory proves S10 on a live database: a change of the pair
// bumps the scope the stock screen and the panel already listen to, and it bumps nothing
// else; a restatement of the same two numbers is silent, exactly like a no-op balance update.
func TestLowStockThresholdsPublishInventory(t *testing.T) {
	ctx, p := lowStockThresholdsDB(t)
	lowStockPrefix(t, ctx, p)
	revision := func(scope string) int64 {
		t.Helper()
		var n int64
		if err := p.QueryRow(ctx, `SELECT revision FROM realtime_revisions WHERE scope=$1`, scope).Scan(&n); err != nil {
			t.Fatalf("the %s counter must exist: %v", scope, err)
		}
		return n
	}
	inventory, transfers := revision("inventory"), revision("transfers:2")
	if _, err := p.Exec(ctx, `UPDATE low_stock_thresholds
 SET battery_threshold=7,other_threshold=6,updated_by_account_id=1`); err != nil {
		t.Fatalf("the pair must be writable: %v", err)
	}
	if got := revision("inventory"); got != inventory+1 {
		t.Fatalf("a change of the pair must bump the inventory counter once, got %d from %d", got, inventory)
	}
	if got := revision("transfers:2"); got != transfers {
		t.Fatalf("a change of the pair must not touch a branch counter, got %d from %d", got, transfers)
	}
	// A refused write publishes nothing.
	if code, _ := lowStockRefusal(t, ctx, p, `UPDATE low_stock_thresholds
 SET battery_threshold=1,other_threshold=1,updated_by_account_id=2`); code != "LT001" {
		t.Fatalf("the branch operator must be refused with LT001, got %q", code)
	}
	// The same two numbers again: an audited restatement, and not a change to publish.
	if _, err := p.Exec(ctx, `UPDATE low_stock_thresholds
 SET battery_threshold=7,other_threshold=6,updated_by_account_id=1`); err != nil {
		t.Fatalf("the pair must be restatable: %v", err)
	}
	if got := revision("inventory"); got != inventory+1 {
		t.Fatalf("a restatement must be silent, got %d from %d", got, inventory+1)
	}
}
