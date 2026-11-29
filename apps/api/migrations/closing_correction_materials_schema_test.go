package migrations_test

import (
	"context"
	"strconv"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/migrations"
)

// The material sheet is the fifth book a closed settlement admits a correction of (S1-S5): 036/040
// apply the deltas of the stock, the commission, the fund and the counted cash, and this version adds
// the used batteries and the scrap -- the one account a miscounted line could not be corrected on --
// without rewriting the signed acta and without a second source of truth for the delivery (S7).
const materialCorrectionMigration = "078_closing_correction_materials.sql"

// TestClosingCorrectionMaterialsSchemaStructure reads the embedded version exactly as PostgreSQL
// receives it and asserts the contract it installs: the material shape of the journal, the payload
// guard restated whole with its fifth key, the acceptance that applies the delta after the acceptance
// of 036, the one view every balance folds, and the two readers of the delivery restated over it.
func TestClosingCorrectionMaterialsSchemaStructure(t *testing.T) {
	b, err := migrations.Files.ReadFile(materialCorrectionMigration)
	if err != nil {
		t.Fatalf("the material correction migration must be embedded: %v", err)
	}
	sql := string(b)
	code := withoutSQLComments(sql)
	for _, required := range []string{
		// The journal admits the fifth kind and the material shape of its delta: the kind and the
		// one key that kind names, in the unit the sheet already states.
		"ADD CONSTRAINT closing_correction_effects_kind_check",
		"CHECK (kind IN ('stock','commission','fund','counted_cash','materials'))",
		"ADD COLUMN material_kind text",
		"ADD COLUMN material_model text",
		"ADD COLUMN material_id smallint REFERENCES materials(id)",
		"ADD COLUMN material_quantity_delta numeric(12,3)",
		// The unit split is restated so every shape 036 and 040 wrote still passes unchanged: a
		// stock effect is its variant and its whole quantity, money is its amount, and the material
		// effect is its key and its own quantity, exactly one of them per row.
		"closing_correction_effects_unit_split_stock",
		"closing_correction_effects_unit_split_money",
		"closing_correction_effects_unit_split_materials",
		"material_kind = 'used' AND material_model IS NOT NULL AND material_id IS NULL",
		"material_kind = 'scrap' AND material_model IS NULL AND material_id IS NOT NULL",
		// A battery is not divisible, exactly as the sheet of 045 states it.
		"closing_correction_effects_material_whole_units",
		// One delta per correction and key: the material key joins the once index.
		"DROP INDEX closing_correction_effects_once;",
		"CREATE UNIQUE INDEX closing_correction_effects_once",
		"coalesce(material_kind, ''), coalesce(material_model, ''), coalesce(material_id, 0)",
		// The payload guard of 040 is restated whole with its fifth key.
		"CREATE OR REPLACE FUNCTION guard_closing_correction_payload() RETURNS trigger LANGUAGE plpgsql AS $$",
		"IF field NOT IN ('counted_quantities','material_quantities','counted_cash',",
		"NEW.payload ? 'material_quantities'",
		// The rules of 036 and 040 it keeps exactly: the closed settlement's own count sheet, the
		// unknown field, the canonical amounts and the fund bound.
		"MESSAGE='A correction has no field ' || field",
		"MESSAGE='Variant ' || variant || ' is not on the count sheet of this settlement'",
		"PERFORM closing_correction_amount(NEW.payload->'counted_cash', 'counted cash');",
		"MESSAGE='The corrected fund exceeds the cash counted plus the contribution by '",
		// A key the sheet does not carry has no counted quantity to take a difference against.
		"is not on the material sheet of this settlement",
		// The acceptance: the delta against the sheet as the accepted corrections amended it, and
		// the provenance marker of 036's journal.
		"CREATE FUNCTION apply_closing_correction_materials() RETURNS trigger LANGUAGE plpgsql AS $$",
		"CREATE TRIGGER apply_closing_correction_materials AFTER UPDATE ON closing_corrections",
		"IF OLD.status <> 'proposed' OR NEW.status <> 'accepted' THEN",
		"PERFORM set_config('luson.closing_correction', NEW.id::text, true);",
		"WHERE effect.closing_id = NEW.closing_id AND effect.kind = 'materials'",
		"VALUES (NEW.id, NEW.closing_id, 'materials', unit,",
		// The one view of the delivery: the counted quantity of a line with every accepted delta of
		// that key folded into it.
		"CREATE VIEW closing_material_delivery AS",
		"sum(effect.material_quantity_delta) AS delta",
		"ELSE (coalesce(line.counted_quantity,0) + coalesce(correction.delta,0))::numeric(12,3)",
		// The two readers of the delivery that live in the database are restated over the view.
		"CREATE OR REPLACE FUNCTION seed_closing_material_lines() RETURNS trigger",
		"CREATE OR REPLACE FUNCTION used_battery_stock()",
	} {
		if !strings.Contains(code, required) {
			t.Errorf("078 must install %q", required)
		}
	}
	// Every check of the journal is restated by the version that widens it, so the file never reads a
	// name PostgreSQL derived for the two the 036 declared without one -- and it refuses to go on if
	// the number of checks it dropped is not the number the table had.
	if !strings.Contains(code, "DROP CONSTRAINT %I") ||
		!strings.Contains(code, "RAISE EXCEPTION 'closing_correction_effects states") {
		t.Error("the shape checks of the journal must be restated by discovery, never by a guessed name")
	}
	for _, forbidden := range []string{
		// The signed acta is history: no statement rewrites it, its sheet or its ledger.
		"UPDATE branch_closings", "UPDATE closing_material_lines", "UPDATE closing_corrections",
		"DELETE FROM", "TRUNCATE", "INSERT INTO branch_cash", "ALTER TABLE closing_material_lines",
		"DROP TABLE", "DROP FUNCTION", "DROP VIEW",
		// No applied migration is edited in place: the one function 036 owns keeps its single owner.
		"CREATE OR REPLACE FUNCTION apply_closing_correction()",
		"CREATE OR REPLACE FUNCTION apply_closing_correction_counted_cash()",
	} {
		if strings.Contains(code, forbidden) {
			t.Errorf("078 must not contain %q", forbidden)
		}
	}
	// The acceptance of 036 decides the transition and takes the lock and the marker this version
	// relies on; PostgreSQL fires the AFTER ROW triggers of one table in name order, so the material
	// application has to sort after it and never before.
	trigger := ""
	if _, rest, found := strings.Cut(code, "CREATE TRIGGER "); found {
		trigger, _, _ = strings.Cut(rest, " ")
	}
	if trigger != "apply_closing_correction_materials" || !("apply_closing_correction" < trigger) {
		t.Errorf("the material application (%s) must fire after apply_closing_correction", trigger)
	}
	// The view exists before the seed and the stock read that select from it.
	view, seed, stock := strings.Index(code, "CREATE VIEW closing_material_delivery"),
		strings.Index(code, "CREATE OR REPLACE FUNCTION seed_closing_material_lines"),
		strings.Index(code, "CREATE OR REPLACE FUNCTION used_battery_stock")
	if view < 0 || !(view < seed && view < stock) {
		t.Error("the delivery view must exist before the readers that select from it")
	}
	// Both readers fold the delivery of the view and neither states the sum of the deltas again: the
	// arithmetic of a corrected delivery is written once, in the view -- one definition, the two
	// terms of the seed and the two rows the stock read of a delivery writes (S4).
	if got := strings.Count(code, "closing_material_delivery"); got != 5 {
		t.Errorf("the view is defined once and read by the readers of the sheet, got %d mentions", got)
	}
	// The sum of the accepted deltas of one key is stated in exactly two places and for two different
	// facts: the view publishes the delivery, and the application reads the same sum as the base of a
	// second correction. No reader of a balance adds it a third time.
	if got := strings.Count(code, "sum(effect.material_quantity_delta)"); got != 2 {
		t.Errorf("the sum of the deltas is stated by the view and by its application, got %d", got)
	}
	// The refusals this version states are the codes the flow already maps: the payload of a
	// correction (LC021) and the immutability of the closed sheet (LC025). It invents none.
	for _, code := range []string{"LC021", "LC025", "LC012", "LC013", "LC022", "LC023"} {
		if !strings.Contains(sql, code) {
			t.Errorf("078 must document %s", code)
		}
	}
	for _, raised := range []string{"ERRCODE='LC021'"} {
		if !strings.Contains(code, raised) {
			t.Errorf("078 must raise %s", raised)
		}
	}
	for _, silent := range []string{"ERRCODE='LC012'", "ERRCODE='LC022'", "ERRCODE='LC007'"} {
		if strings.Contains(code, silent) {
			t.Errorf("the refusal %s belongs to the helpers this version reuses", silent)
		}
	}
	// The file documents its own decision where the next reader looks for it.
	for _, documented := range []string{
		"S1", "S2", "S3", "S4", "S5", "S7", "036", "040", "045", "071", "LC021",
		"delivered quantity", "material sheet", "correction",
	} {
		if !strings.Contains(sql, documented) {
			t.Errorf("078 must document its own decision: %s", documented)
		}
	}
}

// materialCorrectionFixture is the settlement block applied through this version: the catalogue, one
// account per location, the branch stock, its commission rate and its purchase fund, which is what a
// settlement of this branch and a purchase charged to it need.
func materialCorrectionFixture(t *testing.T) (context.Context, *pgxpool.Pool) {
	t.Helper()
	return usedPoolFixture(t, 78)
}

// materialEffects is the material journal of one settlement as one value -- kind, unit, key and the
// delta -- so a test states exactly which lines an acceptance moved and proves that a refusal moved
// none.
func materialEffects(t *testing.T, ctx context.Context, p *pgxpool.Pool, closing int64) string {
	t.Helper()
	var journal string
	if err := p.QueryRow(ctx, `SELECT coalesce(string_agg(material_kind||':'
         ||coalesce(material_model,material_id::text)||':'||material_quantity_delta::text,
         ',' ORDER BY id),'')
 FROM closing_correction_effects WHERE closing_id=$1 AND kind='materials'`, closing).Scan(&journal); err != nil {
		t.Fatalf("the material journal could not be read: %v", err)
	}
	return journal
}

// materialDelivery reads the delivered quantity of every line of one settlement as the view folds it:
// the counted quantity plus every accepted material delta of that key.
func materialDelivery(t *testing.T, ctx context.Context, p *pgxpool.Pool, closing int64) []string {
	t.Helper()
	rows, err := p.Query(ctx, `SELECT kind||':'||coalesce(model,material_id::text)||':'
  ||coalesce(counted_quantity::text,'-')||':'||coalesce(delivered_quantity::text,'-')
 FROM closing_material_delivery WHERE closing_id=$1
 ORDER BY (kind <> 'used'),model,material_id`, closing)
	if err != nil {
		t.Fatalf("the delivered sheet could not be read: %v", err)
	}
	defer rows.Close()
	sheet := make([]string, 0, 4)
	for rows.Next() {
		var line string
		if err := rows.Scan(&line); err != nil {
			t.Fatalf("a delivered line could not be read: %v", err)
		}
		sheet = append(sheet, line)
	}
	if rows.Err() != nil {
		t.Fatalf("the delivered sheet could not be read: %v", rows.Err())
	}
	return sheet
}

// settledMaterialPeriod closes one settlement of branch 2 over the used batteries and the scrap a
// test bought, with the material lines counted as stated: it is the acta a correction corrects.
func settledMaterialPeriod(t *testing.T, ctx context.Context, p *pgxpool.Pool,
	used int, scrap string) int64 {
	t.Helper()
	closing := openSettlement(t, ctx, p, 2)
	closeBacklogSettlement(t, ctx, p, closing, map[string]string{"NS60ZL": strconv.Itoa(used), "1": scrap})
	return closing
}

// TestClosingCorrectionMaterialsMovesTheDeliveredSheet proves S1-S4 on a live database: an accepted
// correction of the material sheet of a closed settlement journals its delta, the acta keeps the
// counted quantity it signed, the delivery the view folds moves by the delta, the warehouse's used
// stock follows the same number, and the next period's expectation reads the corrected delivery
// instead of the signed count.
func TestClosingCorrectionMaterialsMovesTheDeliveredSheet(t *testing.T) {
	ctx, p := materialCorrectionFixture(t)
	earlierSettlement(t, ctx, p)
	buyUsed(t, ctx, p, "material-correction-used-01", "NS60ZL", 8, "10.00", "80.00")
	buyScrap(t, ctx, p, "material-correction-scrap-01", 1, "12.500", "2.00", "25.00")
	closing := settledMaterialPeriod(t, ctx, p, 5, "10.000")
	digest := closedSettlement(t, ctx, p, closing)

	// The sheet the branch signed: the used line counted five of the eight the branch bought, and
	// the copper counted ten of the twelve and a half kilograms.
	if sheet := materialSheet(t, ctx, p, closing); strings.Join(sheet, ",") !=
		"used:NS60ZL:8.000:5.000,scrap:1:12.500:10.000" {
		t.Fatalf("the fixture must start from the signed sheet, got %v", sheet)
	}
	if got := materialDelivery(t, ctx, p, closing); strings.Join(got, ",") !=
		"used:NS60ZL:5.000:5.000,scrap:1:10.000:10.000" {
		t.Fatalf("an uncorrected line delivers exactly what it counted, got %v", got)
	}
	// What the closed settlement delivered is the branch's outflow and the warehouse's inflow.
	if got := usedStock(t, ctx, p); strings.Join(got, ",") !=
		"1:NS60ZL:0:0:0:5:0:5,2:NS60ZL:8:0:0:5:0:3" {
		t.Fatalf("the fixture must start from the delivered stock, got %v", got)
	}

	// The warehouse corrects both lines, stating what the count should have been and not the
	// difference between them (S2).
	correction := proposeCorrection(t, ctx, p, closing, "la chatarra se pesó mal en el corte",
		`{"material_quantities":[{"kind":"used","model":"NS60ZL","counted_quantity":"8"},
  {"kind":"scrap","material_id":1,"counted_quantity":"12.500"}]}`)
	if journal := materialEffects(t, ctx, p, closing); journal != "" {
		t.Fatalf("a proposed correction applies nothing, got %s", journal)
	}
	if err := acceptCorrection(ctx, p, correction); err != nil {
		t.Fatalf("the branch must be able to accept a material correction: %v", err)
	}
	// One effect per corrected line, in the canonical form of its unit and never zero.
	if journal := materialEffects(t, ctx, p, closing); journal != "used:NS60ZL:3.000,scrap:1:2.500" {
		t.Fatalf("the material delta must be the difference against the signed count, got %s", journal)
	}
	// The acta is history: its row, its count sheet and its ledger are byte-identical, and the
	// counted quantity of the sheet is exactly the one it signed (S1, LC025).
	if after := closedSettlement(t, ctx, p, closing); after != digest {
		t.Fatalf("a material correction must not rewrite the settlement: %s before %s", after, digest)
	}
	if sheet := materialSheet(t, ctx, p, closing); strings.Join(sheet, ",") !=
		"used:NS60ZL:8.000:5.000,scrap:1:12.500:10.000" {
		t.Fatalf("the counted quantity of the acta never moves, got %v", sheet)
	}
	// The delivered quantity is the counted one plus every accepted delta of that key.
	if got := materialDelivery(t, ctx, p, closing); strings.Join(got, ",") !=
		"used:NS60ZL:5.000:8.000,scrap:1:10.000:12.500" {
		t.Fatalf("the delivery folds the delta of the accepted correction, got %v", got)
	}
	// The warehouse's used stock is the same number: the branch delivers three more and holds
	// three fewer, and the kilograms are not a term of it.
	if got := usedStock(t, ctx, p); strings.Join(got, ",") !=
		"1:NS60ZL:0:0:0:8:0:8,2:NS60ZL:8:0:0:8:0:0" {
		t.Fatalf("the used stock follows the delivered quantity, got %v", got)
	}
	// The next period's expectation is the corrected delivery and not the signed count: the branch
	// bought eight and delivered eight, and twelve and a half kilograms delivered whole.
	next := openSettlement(t, ctx, p, 2)
	if sheet := materialSheet(t, ctx, p, next); len(sheet) != 0 {
		t.Fatalf("the next expectation folds the corrected delivery, got %v", sheet)
	}
	if got := usedStock(t, ctx, p); strings.Join(got, ",") !=
		"1:NS60ZL:0:0:0:8:0:8,2:NS60ZL:8:0:0:8:0:0" {
		t.Fatalf("a corrected delivery moves the stock and nothing else, got %v", got)
	}
	t.Logf("078: an accepted material correction moves the delivery by its delta and never the acta")
}

// TestClosingCorrectionMaterialsLowersTheDeliveredSheet proves the downward half of S4 on a live
// database: a correction that states a count below the signed one journals a negative delta, and the
// two readers the upward case never exercised that way fold the smaller delivery -- the warehouse
// returns the units the branch never handed over, and the next period's expectation counts them
// again, because the branch kept them.
func TestClosingCorrectionMaterialsLowersTheDeliveredSheet(t *testing.T) {
	ctx, p := materialCorrectionFixture(t)
	earlierSettlement(t, ctx, p)
	// Eight batteries bought and five delivered at the cut: the branch keeps three and the warehouse
	// holds five, which is what both readers state before any correction.
	buyUsed(t, ctx, p, "material-correction-down-01", "NS60ZL", 8, "10.00", "80.00")
	closing := settledMaterialPeriod(t, ctx, p, 5, "0.000")
	if got := usedStock(t, ctx, p); strings.Join(got, ",") !=
		"1:NS60ZL:0:0:0:5:0:5,2:NS60ZL:8:0:0:5:0:3" {
		t.Fatalf("the fixture must start from the signed delivery, got %v", got)
	}

	// The warehouse restates the line as two units: the branch delivers two of the eight it bought and
	// keeps the other six.
	correction := proposeCorrection(t, ctx, p, closing, "la sucursal entregó menos de lo contado",
		`{"material_quantities":[{"kind":"used","model":"NS60ZL","counted_quantity":"2"}]}`)
	if err := acceptCorrection(ctx, p, correction); err != nil {
		t.Fatalf("the branch must be able to accept a correction downwards: %v", err)
	}
	// (a) The journal holds the difference with its sign: never the absolute count and never a zero
	// (S3), because the stated quantity is two and the sheet delivers five.
	if journal := materialEffects(t, ctx, p, closing); journal != "used:NS60ZL:-3.000" {
		t.Fatalf("a correction below the signed count journals a negative delta, got %s", journal)
	}
	// The acta is history: the line keeps the count it signed and only the delivery moves (S1).
	if sheet := materialSheet(t, ctx, p, closing); strings.Join(sheet, ",") !=
		"used:NS60ZL:8.000:5.000" {
		t.Fatalf("the counted quantity of the acta never moves, got %v", sheet)
	}
	// (b) The warehouse's used stock returns the three units it never received: the delivery term is
	// two at both locations and the branch holds six again.
	if got := usedStock(t, ctx, p); strings.Join(got, ",") !=
		"1:NS60ZL:0:0:0:2:0:2,2:NS60ZL:8:0:0:2:0:6" {
		t.Fatalf("the used stock must fold the smaller delivery, got %v", got)
	}
	// (c) The next period's expectation is what the branch still holds: eight bought minus two
	// delivered, never eight minus the five it counted nor eight minus the eight it never handed over.
	next := openSettlement(t, ctx, p, 2)
	want := []string{"used:NS60ZL:6.000:-"}
	if sheet := materialSheet(t, ctx, p, next); strings.Join(sheet, ",") != strings.Join(want, ",") {
		t.Fatalf("the next expectation reads the corrected delivery, got %v want %v", sheet, want)
	}
	// The view is the one number both readers fold, and it is the smaller one.
	if got := materialDelivery(t, ctx, p, closing); strings.Join(got, ",") !=
		"used:NS60ZL:5.000:2.000" {
		t.Fatalf("the delivered sheet is the corrected one, got %v", got)
	}
	t.Logf("078: a correction downwards returns the undelivered units to the branch")
}

// TestClosingCorrectionMaterialsAddsUp proves S5: a second correction, accepted after the first one,
// states the quantity against the delivery the sheet has now -- the count plus every accepted delta --
// so its delta is added to the first one's and the two never apply the same difference twice.
func TestClosingCorrectionMaterialsAddsUp(t *testing.T) {
	ctx, p := materialCorrectionFixture(t)
	earlierSettlement(t, ctx, p)
	buyUsed(t, ctx, p, "material-correction-sum-01", "NS60ZL", 8, "10.00", "80.00")
	closing := settledMaterialPeriod(t, ctx, p, 5, "0.000")

	first := proposeCorrection(t, ctx, p, closing, "conté tres menos",
		`{"material_quantities":[{"kind":"used","model":"NS60ZL","counted_quantity":"8"}]}`)
	if err := acceptCorrection(ctx, p, first); err != nil {
		t.Fatalf("the branch must accept the first correction: %v", err)
	}
	second := proposeCorrection(t, ctx, p, closing, "eran diez y no ocho",
		`{"material_quantities":[{"kind":"used","model":"NS60ZL","counted_quantity":"10"}]}`)
	if err := acceptCorrection(ctx, p, second); err != nil {
		t.Fatalf("the branch must accept the second correction: %v", err)
	}
	if journal := materialEffects(t, ctx, p, closing); journal != "used:NS60ZL:3.000,used:NS60ZL:2.000" {
		t.Fatalf("the second delta is a difference against the corrected sheet, got %s", journal)
	}
	if got := materialDelivery(t, ctx, p, closing); strings.Join(got, ",") != "used:NS60ZL:5.000:10.000" {
		t.Fatalf("successive corrections add up on the delivered quantity, got %v", got)
	}
	// Re-stating the quantity the sheet already delivers applies no delta at all.
	third := proposeCorrection(t, ctx, p, closing, "eso era todo",
		`{"material_quantities":[{"kind":"used","model":"NS60ZL","counted_quantity":"10"}]}`)
	if err := acceptCorrection(ctx, p, third); err != nil {
		t.Fatalf("a correction that changes nothing must be accepted: %v", err)
	}
	if journal := materialEffects(t, ctx, p, closing); journal != "used:NS60ZL:3.000,used:NS60ZL:2.000" {
		t.Fatalf("a correction with no delta must write no row, got %s", journal)
	}
	t.Logf("078: successive material corrections converge on the stated quantity")
}

// TestClosingCorrectionMaterialsRefusesAnImpossiblePayload trims the fifth key to its own shape: a
// key the sheet does not carry, a key stated twice, a unit that is not whole, a weight without its
// three decimals, a field the line does not have and a list that is not an array. Every refusal
// raises the payload code of the correction and writes nothing at all.
func TestClosingCorrectionMaterialsRefusesAnImpossiblePayload(t *testing.T) {
	ctx, p := materialCorrectionFixture(t)
	earlierSettlement(t, ctx, p)
	buyUsed(t, ctx, p, "material-correction-refuse-01", "NS60ZL", 8, "10.00", "80.00")
	buyScrap(t, ctx, p, "material-correction-refuse-02", 1, "12.500", "2.00", "25.00")
	closing := settledMaterialPeriod(t, ctx, p, 5, "10.000")
	digest := closedSettlement(t, ctx, p, closing)

	for _, refused := range []struct{ payload, message string }{
		// There is no counted quantity to take a difference against: the key is not on the sheet of
		// this settlement, exactly as a corrected variant is not on the count sheet.
		{`{"material_quantities":[{"kind":"used","model":"NS40ZL","counted_quantity":"2"}]}`,
			"is not on the material sheet of this settlement"},
		{`{"material_quantities":[{"kind":"scrap","material_id":2,"counted_quantity":"2.000"}]}`,
			"is not on the material sheet of this settlement"},
		// S5: a correction moves each key once.
		{`{"material_quantities":[{"kind":"used","model":"NS60ZL","counted_quantity":"8"},
  {"kind":"used","model":"NS60ZL","counted_quantity":"9"}]}`, "is corrected once"},
		{`{"material_quantities":[{"kind":"scrap","material_id":1,"counted_quantity":"12.500"},
  {"kind":"scrap","material_id":1,"counted_quantity":"13.000"}]}`, "is corrected once"},
		// The quantity is the canonical text of the line's own unit.
		{`{"material_quantities":[{"kind":"used","model":"NS60ZL","counted_quantity":"7.500"}]}`,
			"A corrected used quantity is a whole quantity"},
		{`{"material_quantities":[{"kind":"used","model":"NS60ZL","counted_quantity":"007"}]}`,
			"A corrected used quantity is a whole quantity"},
		{`{"material_quantities":[{"kind":"scrap","material_id":1,"counted_quantity":"12.50"}]}`,
			"A corrected weighed quantity is a number with three decimals"},
		{`{"material_quantities":[{"kind":"scrap","material_id":1,"counted_quantity":"12.5000"}]}`,
			"A corrected weighed quantity is a number with three decimals"},
		// The line states the key its kind names and nothing else.
		{`{"material_quantities":[{"kind":"used","model":"NS60ZL","material_id":1,
  "counted_quantity":"8"}]}`, "one key and counted_quantity and nothing else"},
		{`{"material_quantities":[{"kind":"used","model":"NS60ZL","counted_quantity":"8",
  "expected_quantity":"8"}]}`, "one key and counted_quantity and nothing else"},
		{`{"material_quantities":[{"kind":"battery","model":"NS60ZL","counted_quantity":"8"}]}`,
			"A corrected material line is a used line or a scrap line"},
		{`{"material_quantities":[{"kind":"used","model":"ns60zl","counted_quantity":"8"}]}`,
			"A corrected used line names its model"},
		{`{"material_quantities":{}}`, "non-empty array of counted lines"},
		{`{"material_quantities":[[]]}`, "kind, one key and counted_quantity"},
		// An empty list is not a corrected sheet: a correction that states the key states lines.
		{`{"material_quantities":[]}`, "non-empty array of counted lines"},
	} {
		_, err := p.Exec(ctx, `INSERT INTO closing_corrections(closing_id,reason,payload,
 proposed_by_account_id) VALUES($1,'error de cierre',$2::jsonb,1)`, closing, refused.payload)
		if err == nil {
			t.Fatalf("the payload %s must be refused", refused.payload)
		}
		execRefusalMessage(t, err, "LC021", refused.message)
	}
	var corrections int
	if err := p.QueryRow(ctx, `SELECT count(*) FROM closing_corrections`).Scan(&corrections); err != nil ||
		corrections != 0 {
		t.Fatalf("a refused payload must write nothing, got %d %v", corrections, err)
	}
	if after := closedSettlement(t, ctx, p, closing); after != digest {
		t.Fatalf("a refused payload must leave the settlement untouched, got %s before %s", after, digest)
	}
	t.Logf("078: the fifth key is admitted only as the sheet's own list, and a refusal writes nothing")
}

// TestClosingCorrectionMaterialsKeepsTheFourKinds proves that the four kinds 036 and 040 apply still
// write exactly what they wrote: the arrival of the material shape moves no unit of theirs, and a
// journal of the old kinds carries no material column at all.
func TestClosingCorrectionMaterialsKeepsTheFourKinds(t *testing.T) {
	ctx, p := materialCorrectionFixture(t)
	closing := settledBranch(t, ctx, p)
	digest := closedSettlement(t, ctx, p, closing)

	correction := proposeCorrection(t, ctx, p, closing, "todo el cierre estaba mal",
		`{"counted_quantities":[{"variant_id":1,"counted_quantity":6}],
  "counted_cash":"120.00","commission_amount":"12.50","closing_cash":"30.00"}`)
	if err := acceptCorrection(ctx, p, correction); err != nil {
		t.Fatalf("the branch must accept the four kinds of 036 and 040: %v", err)
	}
	// The three kinds of 036 apply in their own order and the drawer of 040 after them, exactly as
	// before this version.
	if journal := correctionEffects(t, ctx, p, closing); journal !=
		"stock:1:-2,commission:-:12.50,fund:-:-10.00,counted_cash:-:20.00" {
		t.Fatalf("the four kinds must journal exactly what they journalled: got %s", journal)
	}
	if journal := materialEffects(t, ctx, p, closing); journal != "" {
		t.Fatalf("a correction of the four kinds writes no material row, got %s", journal)
	}
	var materialised int
	if err := p.QueryRow(ctx, `SELECT count(*) FROM closing_correction_effects
 WHERE kind <> 'materials' AND (material_kind IS NOT NULL OR material_model IS NOT NULL
   OR material_id IS NOT NULL OR material_quantity_delta IS NOT NULL)`).Scan(&materialised); err != nil ||
		materialised != 0 {
		t.Fatalf("an effect of the old kinds carries no material key: %d %v", materialised, err)
	}
	// A material effect carries the one key its unit names, and never the stock integer or money.
	var shaped int
	if err := p.QueryRow(ctx, `SELECT count(*) FROM closing_correction_effects
 WHERE kind <> 'materials' AND (variant_id IS NOT NULL AND quantity_delta IS NULL)`).Scan(&shaped); err != nil ||
		shaped != 0 {
		t.Fatalf("a stock effect still carries its whole quantity: %d %v", shaped, err)
	}
	if after := closedSettlement(t, ctx, p, closing); after != digest {
		t.Fatalf("a correction must never rewrite the settlement, got %s before %s", after, digest)
	}
	if got := usedStock(t, ctx, p); strings.Join(got, ",") != "" {
		t.Fatalf("a stock correction of a period with no material moves no used stock, got %v", got)
	}
	t.Logf("078: the stock, the commission, the fund and the drawer keep their own shapes")
}

// TestClosingCorrectionMaterialsKeepsAnUncountedLineUncounted proves what a material correction does
// not touch: a line nobody counted still delivers nothing, and a correction of a key the sheet
// carries but never counted states the quantity the delivery should have had.
func TestClosingCorrectionMaterialsKeepsAnUncountedLineUncounted(t *testing.T) {
	ctx, p := materialCorrectionFixture(t)
	earlierSettlement(t, ctx, p)
	buyUsed(t, ctx, p, "material-correction-uncounted-01", "NS60ZL", 8, "10.00", "80.00")
	closing := openSettlement(t, ctx, p, 2)
	closeBacklogSettlement(t, ctx, p, closing, nil)

	// A line nobody counted delivers nothing, and the view states it as such instead of inventing a
	// zero delivery for it.
	if got := materialDelivery(t, ctx, p, closing); strings.Join(got, ",") != "used:NS60ZL:-:-" {
		t.Fatalf("an uncounted line delivers nothing, got %v", got)
	}
	correction := proposeCorrection(t, ctx, p, closing, "nadie contó la línea",
		`{"material_quantities":[{"kind":"used","model":"NS60ZL","counted_quantity":"6"}]}`)
	if err := acceptCorrection(ctx, p, correction); err != nil {
		t.Fatalf("the branch must accept the correction of an uncounted line: %v", err)
	}
	// The delta is the whole stated quantity, because the sheet delivered nothing before it.
	if journal := materialEffects(t, ctx, p, closing); journal != "used:NS60ZL:6.000" {
		t.Fatalf("a correction against an uncounted line applies what it states, got %s", journal)
	}
	if got := materialDelivery(t, ctx, p, closing); strings.Join(got, ",") != "used:NS60ZL:-:6.000" {
		t.Fatalf("the corrected delivery is the stated quantity, got %v", got)
	}
	if sheet := materialSheet(t, ctx, p, closing); strings.Join(sheet, ",") != "used:NS60ZL:8.000:-" {
		t.Fatalf("the counted quantity of an uncounted line stays unknown, got %v", sheet)
	}
	if got := usedStock(t, ctx, p); strings.Join(got, ",") !=
		"1:NS60ZL:0:0:0:6:0:6,2:NS60ZL:8:0:0:6:0:2" {
		t.Fatalf("the warehouse receives what the correction states, got %v", got)
	}
	t.Logf("078: a correction of an uncounted line states the delivery it should have had")
}
