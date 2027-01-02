package migrations_test

import (
	"context"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/migrations"
)

// migration101 is the direction of a fund correction (T4, S4, S8): a correction either lowers the
// movement it answers (`reduce`, the opposite effect, which is what every historical correction did)
// or raises it (`increase`, the same effect as the answered movement), and the signed expression the
// view publishes follows the correction's own direction.
const migration101 = "101_correction_direction.sql"

// TestFundCorrectionDirectionMigrationShape reads the embedded migration exactly as PostgreSQL
// receives it: the direction column and its shape, the historical corrections becoming `reduce`, the
// restated expression/view/admission, the purchase reversal stating `reduce`, and the old expression
// withdrawn.
func TestFundCorrectionDirectionMigrationShape(t *testing.T) {
	b, err := migrations.Files.ReadFile(migration101)
	if err != nil {
		t.Fatalf("the correction direction migration must be embedded: %v", err)
	}
	sql := string(b)
	for _, required := range []string{
		"ALTER TABLE branch_fund_movements ADD COLUMN direction text",
		"ALTER TABLE branch_fund_movements DISABLE TRIGGER protect_branch_fund_movements",
		"UPDATE branch_fund_movements SET direction = 'reduce' WHERE kind = 'correccion'",
		"ALTER TABLE branch_fund_movements ENABLE TRIGGER protect_branch_fund_movements",
		"ADD CONSTRAINT branch_fund_movements_direction_shape CHECK (",
		"kind = 'correccion' AND direction IN ('reduce','increase')",
		"kind <> 'correccion' AND direction IS NULL",
		"CREATE FUNCTION branch_fund_effective(kind text, amount numeric, direction text,",
		"answered_kind text, answered_amount numeric)",
		"WHEN direction = 'increase' THEN amount * sign(",
		"DROP FUNCTION branch_fund_effective(text,numeric,text,numeric)",
		"CREATE OR REPLACE VIEW purchase_fund_ledger AS",
		"branch_fund_effective(movement.kind, movement.amount, movement.direction,",
		"CREATE OR REPLACE FUNCTION admit_branch_fund_movement() RETURNS trigger LANGUAGE plpgsql AS $$",
		"MESSAGE='A correction never takes the movement below zero: '",
		"' in it, ' || NEW.amount || ' requested'",
		"effect := branch_fund_effective(NEW.kind, NEW.amount, NEW.direction,",
		"CREATE OR REPLACE FUNCTION write_purchase_fund_movement() RETURNS trigger LANGUAGE plpgsql AS $$",
		"NEW.created_by_account_id,original.id,'reduce')",
		"PERFORM pg_advisory_xact_lock(340251, NEW.branch_location_id::integer);",
		"MESSAGE='The purchase fund never goes negative: '",
		"MESSAGE='A correction is not corrected'",
	} {
		if !strings.Contains(sql, required) {
			t.Errorf("101 must state %q", required)
		}
	}
	for _, forbidden := range []string{
		"CREATE TABLE", "DROP TABLE", "DROP VIEW", "UPDATE branch_closings",
		"UPDATE branch_cash_movements", "INSERT INTO branch_cash_movements",
	} {
		if strings.Contains(sql, forbidden) {
			t.Errorf("101 changes the fund correction and nothing else: it must not use %q", forbidden)
		}
	}
	for _, documented := range []string{"S4", "S8", "T4", "reduce", "increase", "050", "100"} {
		if !strings.Contains(sql, documented) {
			t.Errorf("101 must document its own decision: %s", documented)
		}
	}
}

// tryDirectedFundCorrection inserts one correction directly with its direction and returns the
// error instead of asserting, so the same call is used where the row must be admitted and where it
// must not.
func tryDirectedFundCorrection(ctx context.Context, p *pgxpool.Pool, branch, account int,
	target int64, amount, direction, description string) error {
	_, err := p.Exec(ctx, `INSERT INTO branch_fund_movements(branch_location_id,kind,amount,
 description,created_by_account_id,corrects_id,direction)
 VALUES($1::smallint,'correccion',$2::numeric,$3,$4::integer,$5,$6)`,
		branch, amount, description, account, target, direction)
	return err
}

// TestFundCorrectionDirectionUpgradeKeepsHistoricalEffects proves the upgrade from 100: every
// correction written before this version becomes `reduce`, its signed effect does not move, and the
// balance of the book is exactly the one it published before.
func TestFundCorrectionDirectionUpgradeKeepsHistoricalEffects(t *testing.T) {
	ctx, p := fundPrefixThrough(t, 100)
	load := recordFundMovement(t, ctx, p, 2, 2, "aporte", "500.00", "Carga del fondo")
	spend := recordFundMovement(t, ctx, p, 2, 2, "compra", "100.00", "Compra de baterías")
	if err := tryFundCorrection(ctx, p, 2, 2, load, "200.00", "Corrección histórica de la carga"); err != nil {
		t.Fatalf("the historical correction of the load must be admitted: %v", err)
	}
	if err := tryFundCorrection(ctx, p, 2, 2, spend, "100.00", "Corrección histórica de la compra"); err != nil {
		t.Fatalf("the historical correction of the spend must be admitted: %v", err)
	}
	before := fundBalance(t, ctx, p, 2)
	applyMigrationFrom(t, ctx, p, 101, 101)
	if after := fundBalance(t, ctx, p, 2); after != before || after != "300.00" {
		t.Fatalf("the upgrade must not rewrite the balance: %q before, %q after", before, after)
	}
	rows, err := p.Query(ctx, `SELECT ledger.effective::text,movement.direction,movement.corrects_id
 FROM purchase_fund_ledger ledger
 JOIN branch_fund_movements movement ON movement.id=ledger.id
 WHERE movement.kind='correccion' ORDER BY movement.id`)
	if err != nil {
		t.Fatal("the historical corrections could not be read")
	}
	defer rows.Close()
	want := []struct {
		effect    string
		direction string
		target    int64
	}{{"-200.00", "reduce", load}, {"100.00", "reduce", spend}}
	index := 0
	for rows.Next() {
		var effect, direction string
		var target int64
		if rows.Scan(&effect, &direction, &target) != nil {
			t.Fatal("the historical correction row could not be read")
		}
		if index >= len(want) || effect != want[index].effect ||
			direction != want[index].direction || target != want[index].target {
			t.Fatalf("historical correction %d is %s %s %d, want %+v", index, effect,
				direction, target, want)
		}
		index++
	}
	if rows.Err() != nil || index != len(want) {
		t.Fatalf("the upgrade must keep every historical correction: %d rows, %v", index, rows.Err())
	}
	var nonCorrection *string
	if err := p.QueryRow(ctx, `SELECT direction FROM branch_fund_movements
 WHERE branch_location_id=2 AND kind='aporte'`).Scan(&nonCorrection); err != nil || nonCorrection != nil {
		t.Fatalf("a movement that is not a correction states no direction, got %v %v", nonCorrection, err)
	}
	// The upgraded database admits a correction that raises the movement and publishes its same
	// direction effect, just like a fresh one.
	if err := tryDirectedFundCorrection(ctx, p, 2, 2, spend, "40.00", "increase", "Sube la compra"); err != nil {
		t.Fatalf("an increase of the historical compra must be admitted after the upgrade: %v", err)
	}
	if balance := fundBalance(t, ctx, p, 2); balance != "260.00" {
		t.Fatalf("raising the compra takes 40.00 more from the fund, got %s", balance)
	}
}

// TestFundCorrectionDirectionSignedExpressionParity proves the one signed expression of 101 against
// the table the Go readers expect: every kind keeps its direction, and a correction takes the
// opposite direction of the answered movement (`reduce`) or the same one (`increase`), including a
// legacy negative reposicion.
func TestFundCorrectionDirectionSignedExpressionParity(t *testing.T) {
	ctx, p := fundPrefixThrough(t, 101)
	for _, tc := range []struct {
		kind, amount, direction, answeredKind, answeredAmount, want string
	}{
		{"aporte", "100.00", "", "aporte", "100.00", "100.00"},
		{"compra", "100.00", "", "compra", "100.00", "-100.00"},
		{"reposicion", "100.00", "", "reposicion", "100.00", "100.00"},
		{"devolucion", "100.00", "", "devolucion", "100.00", "-100.00"},
		{"reposicion", "-400.00", "", "reposicion", "-400.00", "-400.00"},
		{"correccion", "50.00", "reduce", "aporte", "100.00", "-50.00"},
		{"correccion", "50.00", "increase", "aporte", "100.00", "50.00"},
		{"correccion", "50.00", "reduce", "compra", "100.00", "50.00"},
		{"correccion", "50.00", "increase", "compra", "100.00", "-50.00"},
		{"correccion", "50.00", "reduce", "reposicion", "-400.00", "50.00"},
		{"correccion", "50.00", "increase", "reposicion", "-400.00", "-50.00"},
	} {
		var got string
		var direction, answeredKind, answeredAmount any
		if tc.direction != "" {
			direction = tc.direction
		}
		if tc.answeredKind != "" {
			answeredKind, answeredAmount = tc.answeredKind, tc.answeredAmount
		}
		if err := p.QueryRow(ctx, `SELECT branch_fund_effective($1,$2::numeric,$3::text,$4::text,
 $5::numeric)::numeric(12,2)::text`, tc.kind, tc.amount, direction, answeredKind,
			answeredAmount).Scan(&got); err != nil {
			t.Fatalf("branch_fund_effective(%s,%s,%s,%s,%s) failed: %v", tc.kind, tc.amount,
				tc.direction, tc.answeredKind, tc.answeredAmount, err)
		}
		if got != tc.want {
			t.Fatalf("branch_fund_effective(%s,%s,%s,%s,%s)=%s, want %s", tc.kind, tc.amount,
				tc.direction, tc.answeredKind, tc.answeredAmount, got, tc.want)
		}
	}
	// The view publishes the same expression for rows written on a fresh database.
	load := recordFundMovement(t, ctx, p, 2, 2, "aporte", "500.00", "Carga")
	compra := recordFundMovement(t, ctx, p, 2, 2, "compra", "100.00", "Compra")
	if err := tryDirectedFundCorrection(ctx, p, 2, 2, load, "200.00", "reduce", "Baja la carga"); err != nil {
		t.Fatalf("a reduce correction must be admitted: %v", err)
	}
	increase := func(target int64, amount, direction, description string) int64 {
		t.Helper()
		if err := tryDirectedFundCorrection(ctx, p, 2, 2, target, amount, direction, description); err != nil {
			t.Fatalf("the %s correction must be admitted: %v", direction, err)
		}
		var id int64
		if err := p.QueryRow(ctx, `SELECT max(id) FROM branch_fund_movements WHERE kind='correccion'`).Scan(&id); err != nil {
			t.Fatal("the correction id could not be read")
		}
		return id
	}
	loadIncrease := increase(load, "150.00", "increase", "Sube la carga")
	compraIncrease := increase(compra, "40.00", "increase", "Sube la compra")
	for _, tc := range []struct {
		id         int64
		effectKind string
		direction  string
		effective  string
	}{
		{loadIncrease, "aporte", "increase", "150.00"},
		{compraIncrease, "compra", "increase", "-40.00"},
	} {
		var effectKind, direction, effective string
		if err := p.QueryRow(ctx, `SELECT ledger.effect_kind,movement.direction,ledger.effective::text
 FROM purchase_fund_ledger ledger JOIN branch_fund_movements movement ON movement.id=ledger.id
 WHERE movement.id=$1`, tc.id).Scan(&effectKind, &direction, &effective); err != nil {
			t.Fatal("the correction could not be read from the view")
		}
		if effectKind != tc.effectKind || direction != tc.direction || effective != tc.effective {
			t.Fatalf("row %d is %s %s %s, want %+v", tc.id, effectKind, direction, effective, tc)
		}
	}
	if balance := fundBalance(t, ctx, p, 2); balance != "310.00" {
		t.Fatalf("500-200+150-100-40 must be 310.00, got %s", balance)
	}
}

// TestFundCorrectionDirectionAdmissionRules proves at the database the restated admission of 101:
// a reduce never takes the answered movement's net below zero (LF002 with its message), an increase
// has no tope of its own and is bounded only by the fund never going negative (LF003), a correction
// is never corrected (LF001), and the direction shape belongs to a correction alone.
func TestFundCorrectionDirectionAdmissionRules(t *testing.T) {
	ctx, p := fundPrefixThrough(t, 101)
	// LF002: 100.00, lowered by 30.00 (net 70.00), cannot be lowered by 80.00.
	load := recordFundMovement(t, ctx, p, 2, 2, "aporte", "100.00", "Carga")
	reduced := func() int64 {
		t.Helper()
		if err := tryDirectedFundCorrection(ctx, p, 2, 2, load, "30.00", "reduce", "Baja la carga"); err != nil {
			t.Fatalf("the reduce correction must be admitted: %v", err)
		}
		var id int64
		if err := p.QueryRow(ctx, `SELECT max(id) FROM branch_fund_movements WHERE kind='correccion'`).Scan(&id); err != nil {
			t.Fatal("the correction id could not be read")
		}
		return id
	}
	correction := reduced()
	before := fundLedger(t, ctx, p)
	err := tryDirectedFundCorrection(ctx, p, 2, 2, load, "80.00", "reduce", "Baja de más")
	execRefusalMessage(t, err, "LF002", "A correction never takes the movement below zero: 70.00 in it, 80.00 requested")
	if after := fundLedger(t, ctx, p); after != before {
		t.Fatalf("a refused reduce writes nothing: %s before %s", before, after)
	}
	// LF001: a correction is never corrected, and a direction outside a correction is refused.
	execRefusalMessage(t, tryDirectedFundCorrection(ctx, p, 2, 2, correction, "1.00", "reduce", "Sobre corrección"),
		"LF001", "A correction is not corrected")
	if _, err := p.Exec(ctx, `INSERT INTO branch_fund_movements(branch_location_id,kind,amount,
 description,created_by_account_id,corrects_id)
 VALUES(2,'correccion',10.00,'Sin dirección',2,$1)`, load); err == nil {
		t.Fatal("a correction without its direction must be refused")
	}
	if _, err := p.Exec(ctx, `INSERT INTO branch_fund_movements(branch_location_id,kind,amount,
 description,created_by_account_id,direction) VALUES(2,'aporte',10.00,'Aporte con dirección',2,'reduce')`); err == nil {
		t.Fatal("a movement that is not a correction must state no direction")
	}
	// An increase has no cap of its own: raising the load by 1000.00 is admitted while it adds money.
	if err := tryDirectedFundCorrection(ctx, p, 2, 2, load, "1000.00", "increase", "Sube la carga"); err != nil {
		t.Fatalf("an increase of an aporte must be admitted without a tope: %v", err)
	}
	// LF003: a branch with 20.00 left cannot raise its compra by 50.00, because raising a compra takes
	// more money out of the fund; exactly 20.00 lands the fund on zero.
	branch, account := spareBranchFounding(t, ctx, p, "Sucursal C", "100.00")
	compra := recordFundMovement(t, ctx, p, branch, account, "compra", "80.00", "Compra")
	before = fundLedger(t, ctx, p)
	err = tryDirectedFundCorrection(ctx, p, branch, account, compra, "50.00", "increase", "Sube la compra")
	execRefusalMessage(t, err, "LF003", "The purchase fund never goes negative: 20.00 in it, 50.00 requested")
	if after := fundLedger(t, ctx, p); after != before {
		t.Fatalf("a refused increase writes nothing: %s before %s", before, after)
	}
	if err := tryDirectedFundCorrection(ctx, p, branch, account, compra, "20.00", "increase", "Sube hasta cero"); err != nil {
		t.Fatalf("an increase that lands the fund on zero must be admitted: %v", err)
	}
	if balance := fundBalance(t, ctx, p, branch); balance != "0.00" {
		t.Fatalf("the increase must land the fund on zero, got %s", balance)
	}
}

// TestPurchaseReversalCorrectionCarriesReduceDirection proves the purchase reversal restated from
// 050 writes its correction with direction `reduce`, so the money still comes back.
func TestPurchaseReversalCorrectionCarriesReduceDirection(t *testing.T) {
	ctx, p := fundPrefixThrough(t, 101)
	branch, actor := spareBranchFounding(t, ctx, p, "Sucursal C", "300.00")
	document := buyPurchase(t, ctx, p, purchaseKey("direction-return"), branch, actor, "120.00")
	counterDocument(t, ctx, p, purchaseKey("direction-return-counter"), branch, actor, document, "120.00")
	var direction, effective string
	if err := p.QueryRow(ctx, `SELECT movement.direction,ledger.effective::text
 FROM purchase_fund_ledger ledger JOIN branch_fund_movements movement ON movement.id=ledger.id
 WHERE ledger.branch_location_id=$1 AND movement.kind='correccion'`, branch).
		Scan(&direction, &effective); err != nil {
		t.Fatalf("the reversal correction could not be read: %v", err)
	}
	if direction != "reduce" || effective != "120.00" {
		t.Fatalf("the reversal correction must be reduce and return the money, got %s %s",
			direction, effective)
	}
	if balance := fundBalance(t, ctx, p, branch); balance != "300.00" {
		t.Fatalf("the reversed purchase must give the fund back, got %s", balance)
	}
}
