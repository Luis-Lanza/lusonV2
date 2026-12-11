package migrations_test

import (
	"context"
	"errors"
	"regexp"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/migrations"
)

// 090 removes the fate that judged the health of a used battery: what became of the loan is a fact of
// possession -- the unit came back, the client kept it, it was lost -- and whether the battery still
// serves is the counter's judgement, taken later and elsewhere (S3, S5). A used battery that comes
// back broken comes back, and the pool counts it until the business discards it (S2).
//
// The version rewrites the historic rows and narrows the CHECK and nothing else (S4): the instant of
// the decision is not touched, the table and the column set are the same, and the pair
// `(fate = 'open') = (fate_decided_at IS NULL)` of 065 keeps refusing a decided row without its date.
// The name the CHECK is dropped under is the one PostgreSQL generated for 065's inline constraint, so
// the live test reads it from the catalogue instead of trusting the file's spelling.
const (
	loanFateMigration  = "090_warranty_loan_fate_states_possession.sql"
	loanFateConstraint = "warranty_case_loans_fate_check"
	// loanFateFates is the frozen list of the fate after this version: the three the counter states
	// beside the `open` a loan is born with, and no value that judges the quality of the unit (S3).
	loanFateFates = "open|kept_by_customer|lost|returned"
)

// TestWarrantyLoanFateShape reads the embedded version exactly as PostgreSQL receives it: one mapping
// of the historic rows, one CHECK narrowed to the new list, one transaction and no other object of the
// vertical written (S3, S4).
func TestWarrantyLoanFateShape(t *testing.T) {
	b, err := migrations.Files.ReadFile(loanFateMigration)
	if err != nil {
		t.Fatalf("the loan fate migration must be embedded: %v", err)
	}
	// Comments may name the value this version removes; only executable statements prove what it does.
	sql := statements(string(b))
	for _, required := range []string{
		// The mapping, in one statement and with the instant of the decision untouched (S4).
		"UPDATE warranty_case_loans SET fate='returned' WHERE fate='failed'",
		// The CHECK is the one PostgreSQL named after the column of 065's inline constraint, dropped
		// and re-added under that same stable name so the catalogue keeps one spelling (S4).
		"DROP CONSTRAINT " + loanFateConstraint,
		"ADD CONSTRAINT " + loanFateConstraint,
		"CHECK (fate IN ('open','returned','kept_by_customer','lost'))",
		// The guard of 065 makes a decided fate final, so a rewrite of a decided row states itself as
		// the one exception of the migration and leaves the guard enabled (S4).
		"DISABLE TRIGGER guard_warranty_case_loan",
		"ENABLE TRIGGER guard_warranty_case_loan",
	} {
		if !strings.Contains(sql, required) {
			t.Errorf("the loan fate migration is incomplete: missing %s", required)
		}
	}
	// One column of one table, and no other object of the installation: no table, no trigger, no
	// function, no row written besides the mapped ones and no second column stated (S4).
	for _, forbidden := range []string{
		"CREATE TABLE", "ADD COLUMN", "DROP COLUMN", "ALTER COLUMN", "CREATE TRIGGER",
		"DROP TRIGGER", "CREATE FUNCTION", "CREATE OR REPLACE", "INSERT INTO", "DELETE FROM",
		"TRUNCATE", "inventory_balances", "warranty_cases ", "sale_units",
	} {
		if strings.Contains(sql, forbidden) {
			t.Errorf("the loan fate migration must not contain %s", forbidden)
		}
	}
	// The instant of the decision is exactly what the mapping keeps, so the version never names it: a
	// statement that wrote `fate_decided_at` would rewrite the fact the date belongs to (S4).
	if strings.Contains(sql, "fate_decided_at") {
		t.Error("the mapping keeps the instant of the decision and never states it")
	}
	// Every statement that touches a table names the loans of the case and no other table.
	tables := map[string]bool{}
	for _, match := range regexp.MustCompile(`(?:ALTER TABLE|UPDATE)\s+([a-z_]+)`).
		FindAllStringSubmatch(sql, -1) {
		tables[match[1]] = true
	}
	if len(tables) != 1 || !tables["warranty_case_loans"] {
		t.Fatalf("the version rewrites one table and no other, got %v", tables)
	}
	// The narrowed list admits exactly the new four values: a CHECK that still named `failed` would
	// leave the quality of the unit stated by the vertical (S3).
	if regexp.MustCompile(`fate IN \([^)]*'failed'`).MatchString(sql) {
		t.Error("the CHECK must admit no fate that judges the quality of the unit")
	}
	// The file documents the mapping it applies and why, so the next reader does not reconstruct it.
	for _, documented := range []string{"S2", "S3", "S4", "S5", "returned", "possession", "quality",
		"fate_decided_at"} {
		if !strings.Contains(string(b), documented) {
			t.Errorf("090 must document its own decision: %s", documented)
		}
	}
}

// TestWarrantyLoanFateRewriteOnALiveDatabase proves the migration on a real PostgreSQL: a row the
// older version marked `failed` reads `returned` afterwards with the instant it was decided, an open
// loan is left alone, the CHECK admits exactly the four values and refuses `failed` with 23514 on its
// own name, and nothing else of the installation moved (S3, S4, S5).
func TestWarrantyLoanFateRewriteOnALiveDatabase(t *testing.T) {
	ctx, p := usedPoolFixture(t, 89)
	buyUsed(t, ctx, p, "warranty-loan-fate-01", "NS60ZL", 2, "10.00", "20.00")
	// The case of the fixture is a battery the branch found failed on its own shelf, with the motive
	// the write-off of 067 states, and two used batteries lent on it.
	var claim int64
	if err := p.QueryRow(ctx, `INSERT INTO warranty_cases(branch_location_id,origin,variant_id,
 quantity,reason,declared_failure,created_by_account_id)
 VALUES(2,'stock_defect',1,1,'Se dio de baja en góndola','No retiene carga',2) RETURNING id`).
		Scan(&claim); err != nil {
		t.Fatalf("the case of the fixture must be admitted: %v", err)
	}
	converted := warrantyLend(t, ctx, p, claim, "NS60ZL", 1, "", 2, 2)
	leftAlone := warrantyLend(t, ctx, p, claim, "NS60ZL", 1, "", 2, 2)
	// An installation of the previous version marked the used battery a client brought back broken:
	// `failed` is the value this version removes, and the guard of 065 stamped the instant it left
	// open. The row is the past this version has to rewrite.
	if _, err := p.Exec(ctx, `UPDATE warranty_case_loans SET fate='failed'
 WHERE case_id=$1 AND loan_ordinal=$2`, claim, converted); err != nil {
		t.Fatalf("089 must still admit the fate this version removes: %v", err)
	}
	var decidedAt time.Time
	if err := p.QueryRow(ctx, `SELECT fate_decided_at FROM warranty_case_loans
 WHERE case_id=$1 AND loan_ordinal=$2`, claim, converted).Scan(&decidedAt); err != nil {
		t.Fatalf("the decided loan must state its instant: %v", err)
	}

	// The shape of the installation before this version: five values, and `failed` among them. The
	// name under test is the one PostgreSQL generated for 065's inline CHECK, read from the catalogue
	// and never assumed from the file.
	name, def := loanFateCheck(t, ctx, p)
	t.Logf("089: the fate of a loan is refused by %s: %s", name, def)
	if got := constraintValues(def); strings.Join(got, "|") != "failed|kept_by_customer|lost|open|returned" {
		t.Fatalf("065 must admit the five fates, database says %s", def)
	}
	paired := loanFateInstantCheck(t, ctx, p)
	before := schemaCatalog(t, ctx, p)

	applyMigrationFrom(t, ctx, p, 90, 90)

	// The historic row is a return and it keeps the instant it was decided (S4): the conversion
	// neither invents a date nor moves the one the counter's own decision left behind.
	var (
		fate  string
		kept  *time.Time
		still string
		dated *time.Time
	)
	if err := p.QueryRow(ctx, `SELECT fate,fate_decided_at FROM warranty_case_loans
 WHERE case_id=$1 AND loan_ordinal=$2`, claim, converted).Scan(&fate, &kept); err != nil {
		t.Fatalf("the converted loan must be readable: %v", err)
	}
	if fate != "returned" || kept == nil || !kept.Equal(decidedAt) {
		t.Fatalf("a failed row reads returned with its own instant, got %s:%v want returned:%v",
			fate, kept, decidedAt)
	}
	// The loan that was still open is not a return and keeps its own fact: only the removed value was
	// rewritten.
	if err := p.QueryRow(ctx, `SELECT fate,fate_decided_at FROM warranty_case_loans
 WHERE case_id=$1 AND loan_ordinal=$2`, claim, leftAlone).Scan(&still, &dated); err != nil {
		t.Fatalf("the open loan must be readable: %v", err)
	}
	if still != "open" || dated != nil {
		t.Fatalf("the mapping rewrites the removed value alone, got %s:%v", still, dated)
	}
	// The CHECK admits exactly the four values of S3, under the stable name the version states.
	name, def = loanFateCheck(t, ctx, p)
	if name != loanFateConstraint {
		t.Fatalf("the fate of a loan must be refused by %s, database says %s", loanFateConstraint, name)
	}
	if got := constraintValues(def); strings.Join(got, "|") != strings.Join(sortedFates(), "|") {
		t.Fatalf("090 must admit exactly %s, database says %s", loanFateFates, def)
	}
	t.Logf("090: %s", def)
	// The pair the version does not touch is still one validated CHECK of the row, so a decided fate
	// without its instant stays impossible (S4).
	if away := loanFateInstantCheck(t, ctx, p); away != paired {
		t.Fatalf("the pairing of the fate with its instant must not move: %s became %s", paired, away)
	}
	// A `failed` fate written after the version is refused by that constraint and writes nothing.
	_, err := p.Exec(ctx, `UPDATE warranty_case_loans SET fate='failed'
 WHERE case_id=$1 AND loan_ordinal=$2`, claim, leftAlone)
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) || pgErr.Code != "23514" || pgErr.ConstraintName != loanFateConstraint {
		t.Fatalf("a failed fate must be refused with 23514 by %s, got %v", loanFateConstraint, err)
	}
	if err := p.QueryRow(ctx, `SELECT fate,fate_decided_at FROM warranty_case_loans
 WHERE case_id=$1 AND loan_ordinal=$2`, claim, leftAlone).Scan(&still, &dated); err != nil {
		t.Fatalf("the refused loan must be readable: %v", err)
	}
	if still != "open" || dated != nil {
		t.Fatalf("a refused fate writes nothing, got %s:%v", still, dated)
	}
	// The guard of 065 is enabled again and still states that a decided fate is final, exactly as the
	// rewriter's own exception left it (S4).
	var enabled string
	if err := p.QueryRow(ctx, `SELECT tgenabled::text FROM pg_trigger
 WHERE tgrelid='warranty_case_loans'::regclass AND tgname='guard_warranty_case_loan'`).
		Scan(&enabled); err != nil {
		t.Fatalf("the guard of the loan must still exist: %v", err)
	}
	if enabled != "O" {
		t.Fatalf("the guard of the loan must be enabled, got %s", enabled)
	}
	_, err = p.Exec(ctx, `UPDATE warranty_case_loans SET fate='lost'
 WHERE case_id=$1 AND loan_ordinal=$2`, claim, converted)
	if !errors.As(err, &pgErr) || pgErr.Code != "LW012" {
		t.Fatalf("a decided fate is still final, got %v", err)
	}

	// Nothing else of the installation moved: the whole catalogue before the version plus the one
	// constraint it narrows, and no row, no column and no index rewritten (S4).
	after := schemaCatalog(t, ctx, p)
	changed := make([]string, 0, 1)
	for key, value := range after {
		if before[key] != value {
			changed = append(changed, key)
		}
	}
	for key := range before {
		if _, still := after[key]; !still {
			changed = append(changed, "removed "+key)
		}
	}
	sort.Strings(changed)
	want := "constraint warranty_case_loans." + loanFateConstraint
	if len(changed) != 1 || changed[0] != want {
		t.Fatalf("090 narrows one CHECK and moves nothing else, got %v", changed)
	}
}

// sortedFates is the frozen list of the fate in the order the catalogue comparison needs, because a
// CHECK definition is compared by its values and never by the order PostgreSQL rendered them in.
func sortedFates() []string {
	fates := strings.Split(loanFateFates, "|")
	sort.Strings(fates)
	return fates
}

// loanFateCheck reads the CHECK of `warranty_case_loans.fate` from the catalogue: the constraint whose
// definition states the fate and not the instant it was decided. It answers the name and the
// definition PostgreSQL renders, which is what a version that drops the constraint has to know.
func loanFateCheck(t *testing.T, ctx context.Context, p *pgxpool.Pool) (string, string) {
	t.Helper()
	rows, err := p.Query(ctx, `SELECT c.conname, pg_get_constraintdef(c.oid)
  FROM pg_constraint c
 WHERE c.conrelid='warranty_case_loans'::regclass AND c.contype='c' AND c.convalidated
   AND pg_get_constraintdef(c.oid) LIKE '%fate%'
   AND pg_get_constraintdef(c.oid) NOT LIKE '%fate_decided_at%'
 ORDER BY c.conname`)
	if err != nil {
		t.Fatal("the CHECK of the loan fate must be readable")
	}
	defer rows.Close()
	names := map[string]string{}
	for rows.Next() {
		var name, def string
		if err := rows.Scan(&name, &def); err != nil {
			t.Fatal(err)
		}
		names[name] = def
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if len(names) != 1 {
		t.Fatalf("the fate of a loan is one CHECK of its table, got %d", len(names))
	}
	for name, def := range names {
		return name, def
	}
	return "", ""
}

// loanFateInstantCheck reads the CHECK that pairs the fate with the instant it was decided, which is
// the rule of 065 this version must leave exactly as it found it (S4).
func loanFateInstantCheck(t *testing.T, ctx context.Context, p *pgxpool.Pool) string {
	t.Helper()
	var def string
	if err := p.QueryRow(ctx, `SELECT pg_get_constraintdef(c.oid)
  FROM pg_constraint c
 WHERE c.conrelid='warranty_case_loans'::regclass AND c.contype='c' AND c.convalidated
   AND pg_get_constraintdef(c.oid) LIKE '%fate_decided_at%'`).Scan(&def); err != nil {
		t.Fatalf("the pairing of the fate with its instant must be readable: %v", err)
	}
	return def
}
