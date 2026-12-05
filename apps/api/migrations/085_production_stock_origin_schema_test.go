package migrations_test

import (
	"context"
	"errors"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/testpg"
	"luson/api/migrations"
)

// 085 widens the record of how an installation seeded its stock: the CHECK of 001 admitted one
// value, `fictional-local-trial-v1`, and it admits the import's own provenance beside it. It is a
// widening and nothing else -- same constraint, same name, same column, same intent.
//
// Two facts make the shape only readable from the database. The name it drops is the one PostgreSQL
// generated for 001's inline CHECK, so a test that read the name from the file would be testing the
// file's spelling instead of the catalogue's. And `initialization_metadata` refuses UPDATE and
// DELETE through `protect_initialization_metadata` (001), so every admission and every refusal below
// runs in its own rolled-back transaction: the row that proves a value admitted must not survive to
// make the next attempt fail for the wrong reason.
const (
	productionStockOriginMigration = "085_production_stock_origin.sql"
	stockOriginColumn              = "initialization_metadata.stock_origin"
	stockOriginConstraint          = "initialization_metadata_stock_origin_check"
	trialStockOrigin               = "fictional-local-trial-v1"
	importStockOrigin              = "versioned-catalog-import-v1"
)

// TestStockOriginWideningShape proves 085 against a real PostgreSQL and reads the constraint from
// `pg_constraint`, never from the migration: `001` through `084` leave the CHECK PostgreSQL named
// after the column, admitting the trial's origin alone; `085` re-adds it under that same name,
// validated, admitting exactly the import's origin beside the trial's and no third value; an
// invented, an empty, a case-variant and a trailing-space origin are each refused with 23514 on this
// constraint and write no row. It covers T4 (odd/tasks/produccion.md, S1) and the risk of item 1:
// the CHECK of an already-applied table changes, so the install data is written by a procedure.
func TestStockOriginWideningShape(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	defer cancel()
	p := testpg.Open(t)
	// The prefix a deployment already has, then the one version under test alone.
	applyMigrationRange(t, ctx, p, 84)

	// The name under test is the one 001's inline CHECK got from PostgreSQL, and what it admits
	// before this version is the trial's origin alone: without this reading the test could pass
	// on a database where 085 changed nothing.
	narrow := stockOriginCheck(t, ctx, p)
	if got := constraintValues(narrow); len(got) != 1 || got[0] != trialStockOrigin {
		t.Fatalf("001 must admit exactly %q, database says %s", trialStockOrigin, narrow)
	}

	applyMigrationFrom(t, ctx, p, 85, 85)

	widened := stockOriginCheck(t, ctx, p)
	want := []string{trialStockOrigin, importStockOrigin}
	sort.Strings(want)
	if got := constraintValues(widened); strings.Join(got, "|") != strings.Join(want, "|") {
		t.Fatalf("085 must admit exactly %v, database says %s", want, widened)
	}
	t.Logf("085: %s", widened)

	// Both provenances are admitted, each in its own transaction the test rolls back.
	for _, origin := range []string{trialStockOrigin, importStockOrigin} {
		admitOrigin(t, ctx, p, origin)
	}

	// An invented origin would make two installations of the same procedure describe themselves
	// differently, and the other three are not the value this column records.
	for _, refused := range []string{
		"acme-internal-2026",
		"",
		"FICTIONAL-LOCAL-TRIAL-V1",
		trialStockOrigin + " ",
	} {
		err := tryStockOrigin(ctx, p, refused)
		var pgErr *pgconn.PgError
		if !errors.As(err, &pgErr) || pgErr.Code != "23514" {
			t.Fatalf("the origin %q must be refused with 23514, got %v", refused, err)
		}
		if pgErr.ConstraintName != stockOriginConstraint {
			t.Fatalf("the origin %q must be refused by %s, got %s", refused, stockOriginConstraint, pgErr.ConstraintName)
		}
		leftOver(t, ctx, p)
	}
	leftOver(t, ctx, p)
}

// Test085LeavesTheInstallationUninitialized proves what the widening must not do: applying `001`
// through `084` and then `085` alone leaves `initialization_metadata` with zero rows -- the import
// writes that row later, from its own procedure -- and changes no object an applied version owns
// except the one constraint and the column's comment, so no earlier rule is rewritten. The comment
// the version installs is set and still names the intent of the column, never a customer, a branch,
// an operator or a date.
func Test085LeavesTheInstallationUninitialized(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	defer cancel()
	p := testpg.Open(t)
	applyMigrationRange(t, ctx, p, 84)
	before := schemaCatalog(t, ctx, p)

	applyMigrationFrom(t, ctx, p, 85, 85)
	after := schemaCatalog(t, ctx, p)

	var rows int
	if err := p.QueryRow(ctx, "SELECT count(*) FROM initialization_metadata").Scan(&rows); err != nil {
		t.Fatal(err)
	}
	if rows != 0 {
		t.Fatalf("085 must write no row, found %d", rows)
	}

	// The whole catalogue, not the one object the version names: anything else that moved is a
	// rewrite of a rule an applied version owns.
	var changed []string
	for key, def := range before {
		if after[key] != def {
			changed = append(changed, key)
		}
	}
	for key := range after {
		if _, ok := before[key]; !ok {
			changed = append(changed, key)
		}
	}
	sort.Strings(changed)
	expected := []string{
		"constraint initialization_metadata." + stockOriginConstraint,
		"comment " + stockOriginColumn,
	}
	sort.Strings(expected)
	if strings.Join(changed, "|") != strings.Join(expected, "|") {
		t.Fatalf("085 must change only %v, changed %v", expected, changed)
	}

	var comment *string
	if err := p.QueryRow(ctx, `SELECT col_description('initialization_metadata'::regclass,
 (SELECT attnum FROM pg_attribute WHERE attrelid='initialization_metadata'::regclass
   AND attname='stock_origin'))`).Scan(&comment); err != nil {
		t.Fatal("the comment of the column must be readable")
	}
	if comment == nil {
		t.Fatal("085 must state the intent of the column")
	}
	for _, required := range []string{
		"how the stock of this installation was seeded",
		trialStockOrigin,
		importStockOrigin,
	} {
		if !strings.Contains(strings.ToLower(*comment), required) {
			t.Fatalf("the comment must state the intent of the column: missing %q in %q", required, *comment)
		}
	}
}

// Test085RewritesNoEarlierVersion reads the embedded version as PostgreSQL receives it and asserts
// that every statement it runs is one of its own: the two ALTER statements on the one table and the
// comment on the one column. A stored function, a trigger, a table or a row of an applied version is
// never addressed, and no applied file is re-edited: the versions 001-084 are sealed by checksum, so
// this version can only drop and re-add the CHECK they already installed.
func Test085RewritesNoEarlierVersion(t *testing.T) {
	b, err := migrations.Files.ReadFile(productionStockOriginMigration)
	if err != nil {
		t.Fatal("the production stock origin migration must be embedded", err)
	}
	// Whole-line comments are dropped first: the header names 001 and `cmd/importer` on purpose,
	// and a comment is not a statement.
	normalized := strings.Join(strings.Fields(statements(string(b))), " ")
	for _, required := range []string{
		"ALTER TABLE initialization_metadata DROP CONSTRAINT " + stockOriginConstraint,
		"ALTER TABLE initialization_metadata ADD CONSTRAINT " + stockOriginConstraint + " CHECK (",
		"COMMENT ON COLUMN " + stockOriginColumn + " IS",
	} {
		if !strings.Contains(normalized, required) {
			t.Errorf("085 must state its one intent: missing %s", required)
		}
	}
	// Every ALTER and every comment is this column's; nothing else in the schema is addressed.
	if got := strings.Count(normalized, "ALTER TABLE "); got != 2 {
		t.Errorf("085 must alter one table twice, found %d ALTER TABLE statements", got)
	}
	for _, part := range strings.Split(normalized, "ALTER TABLE ")[1:] {
		if !strings.HasPrefix(part, "initialization_metadata ") {
			t.Errorf("085 must touch only initialization_metadata, found %q", part)
		}
	}
	for _, forbidden := range []string{
		"DROP TABLE", "DROP FUNCTION", "DROP TRIGGER", "DROP INDEX", "DROP COLUMN",
		"DROP VIEW", "CREATE ", "INSERT ", "UPDATE ", "DELETE ", "TRUNCATE",
	} {
		if strings.Contains(normalized, forbidden) {
			t.Errorf("085 must not rewrite an applied version: found %s", forbidden)
		}
	}
}

// stockOriginCheck reads the definition PostgreSQL keeps for this column's CHECK, and refuses to
// answer for a constraint that is not a validated CHECK of that table.
func stockOriginCheck(t *testing.T, ctx context.Context, p *pgxpool.Pool) string {
	t.Helper()
	var def string
	if err := p.QueryRow(ctx, `SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c
 WHERE c.conrelid='initialization_metadata'::regclass AND c.conname=$1
   AND c.contype='c' AND c.convalidated`, stockOriginConstraint).Scan(&def); err != nil {
		t.Fatalf("initialization_metadata must carry a validated CHECK named %s: %v",
			stockOriginConstraint, err)
	}
	return def
}

// constraintValues returns the string literals a CHECK definition compares against, sorted: the
// values the constraint admits, and nothing about how PostgreSQL chose to render them.
func constraintValues(def string) []string {
	values := make([]string, 0, 2)
	for i := 0; i < len(def); i++ {
		if def[i] != '\'' {
			continue
		}
		end := strings.IndexByte(def[i+1:], '\'')
		if end < 0 {
			break
		}
		values = append(values, def[i+1:i+1+end])
		i += end + 1
	}
	sort.Strings(values)
	return values
}

// tryStockOrigin writes the initialization row the procedure writes, with the asked origin, in a
// transaction the caller's rollback discards: the table is immutable once written.
func tryStockOrigin(ctx context.Context, p *pgxpool.Pool, origin string) error {
	tx, err := p.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	_, err = tx.Exec(ctx, `INSERT INTO initialization_metadata(id,source_sha256,fixture_sha256,
 stock_origin) VALUES(1,'origin-source','origin-fixture',$1)`, origin)
	return err
}

// admitOrigin proves the widened CHECK admits one origin and leaves nothing behind.
func admitOrigin(t *testing.T, ctx context.Context, p *pgxpool.Pool, origin string) {
	t.Helper()
	if err := tryStockOrigin(ctx, p, origin); err != nil {
		t.Fatalf("085 must admit %q: %v", origin, err)
	}
	leftOver(t, ctx, p)
}

// leftOver asserts the installation is still uninitialized: an admitted or a refused attempt that
// survived its rollback would mean the reading above was about a different row.
func leftOver(t *testing.T, ctx context.Context, p *pgxpool.Pool) {
	t.Helper()
	var rows int
	if err := p.QueryRow(ctx, "SELECT count(*) FROM initialization_metadata").Scan(&rows); err != nil {
		t.Fatal(err)
	}
	if rows != 0 {
		t.Fatalf("an attempt on initialization_metadata must leave no row, found %d", rows)
	}
}

// schemaCatalog reads every constraint, index, column and column comment of the public schema, one
// line per object, so a version's effect can be diffed instead of inferred from its file.
func schemaCatalog(t *testing.T, ctx context.Context, p *pgxpool.Pool) map[string]string {
	t.Helper()
	rows, err := p.Query(ctx, `SELECT 'constraint '||c.conrelid::regclass::text||'.'||c.conname,
       pg_get_constraintdef(c.oid)||CASE WHEN c.convalidated THEN ' valid' ELSE ' not-valid' END
  FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname='public'
 UNION ALL
SELECT 'index '||i.indexname, i.indexdef
  FROM pg_indexes i WHERE i.schemaname='public'
 UNION ALL
SELECT 'column '||t2.relname||'.'||a.attname,
       format_type(a.atttypid,a.atttypmod)||CASE WHEN a.attnotnull THEN ' NOT NULL' ELSE ' null' END||
       ' default '||coalesce(pg_get_expr(d.adbin,d.adrelid),'-')
  FROM pg_attribute a JOIN pg_class t2 ON t2.oid=a.attrelid
  JOIN pg_namespace n2 ON n2.oid=t2.relnamespace LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
 WHERE n2.nspname='public' AND t2.relkind IN ('r','v','p') AND a.attnum>0 AND NOT a.attisdropped
 UNION ALL
SELECT 'comment '||r.relname||'.'||a.attname, d.description
  FROM pg_description d JOIN pg_class r ON r.oid=d.objoid
  JOIN pg_namespace n3 ON n3.oid=r.relnamespace
  JOIN pg_attribute a ON a.attrelid=r.oid AND a.attnum=d.objsubid
 WHERE d.objsubid>0 AND n3.nspname='public' AND a.attnum>0 AND NOT a.attisdropped`)
	if err != nil {
		t.Fatal("the catalogue of the schema must be readable")
	}
	defer rows.Close()
	catalog := make(map[string]string, 4096)
	for rows.Next() {
		var key, def string
		if err := rows.Scan(&key, &def); err != nil {
			t.Fatal(err)
		}
		catalog[key] = def
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return catalog
}
