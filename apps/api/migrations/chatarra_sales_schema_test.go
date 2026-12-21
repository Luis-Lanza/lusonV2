package migrations_test

import (
	"context"
	"strconv"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/migrations"
)

const chatarraSaleMigration = "096_chatarra_sales.sql"

// TestChatarraSaleSchemaStructure reads 096 as PostgreSQL receives it and asserts the
// warehouse scrap sale, its two line kinds, its single negative counter-document and the
// real used-battery balance extended with the sales term (S1-S11, S14).
func TestChatarraSaleSchemaStructure(t *testing.T) {
	b, err := migrations.Files.ReadFile(chatarraSaleMigration)
	if err != nil {
		t.Fatalf("the chatarra sale migration must be embedded: %v", err)
	}
	code := withoutSQLComments(string(b))
	for _, required := range []string{
		"CREATE TABLE scrap_sales",
		"location_id smallint NOT NULL DEFAULT 1 REFERENCES locations(id) CHECK (location_id = 1)",
		"operation_key text NOT NULL UNIQUE CHECK (operation_key ~ '^[A-Za-z0-9_-]{16,128}$')",
		"number text NOT NULL DEFAULT '' CHECK (number ~ '^CH-[0-9]{6}(-C)?$')",
		"buyer_id bigint NOT NULL REFERENCES scrap_buyers(id)",
		"reverses_sale_id bigint REFERENCES scrap_sales(id)",
		"motive text NOT NULL DEFAULT ''",
		"CREATE UNIQUE INDEX scrap_sales_single_reversal",
		"UNIQUE (number)",
		"CREATE TABLE scrap_sale_scrap_lines",
		"material_id smallint NOT NULL REFERENCES materials(id)",
		"kg numeric(12,3)",
		"price_per_kg numeric(12,2)",
		"amount numeric(12,2)",
		"CREATE TABLE scrap_sale_used_lines",
		"model text NOT NULL",
		"units bigint NOT NULL",
		"price_per_unit numeric(12,2)",
		"PRIMARY KEY (sale_id, material_id)",
		"PRIMARY KEY (sale_id, model)",
		"CREATE FUNCTION admit_scrap_sale() RETURNS trigger LANGUAGE plpgsql AS $$",
		"SELECT linked.deleted_at IS NULL INTO active FROM locations linked WHERE linked.id=NEW.location_id FOR UPDATE;",
		"SELECT coalesce(max(sale.location_sequence),0)+1 INTO next_sequence",
		"NEW.number := 'CH-' || lpad(next_sequence::text,6,'0');",
		"NEW.number := target.number || '-C';",
		"CREATE FUNCTION apply_scrap_sale_scrap_line() RETURNS trigger LANGUAGE plpgsql AS $$",
		"round(NEW.kg * NEW.price_per_kg, 2)",
		"CREATE FUNCTION apply_scrap_sale_used_line() RETURNS trigger LANGUAGE plpgsql AS $$",
		"NEW.units::numeric * NEW.price_per_unit",
		"CREATE FUNCTION require_scrap_sale_document() RETURNS trigger LANGUAGE plpgsql AS $$",
		"CREATE CONSTRAINT TRIGGER require_scrap_sale_document AFTER INSERT ON scrap_sales",
		"DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_scrap_sale_document();",
		"CREATE FUNCTION guard_scrap_sale_line() RETURNS trigger LANGUAGE plpgsql AS $$",
		"CREATE TRIGGER protect_scrap_sales BEFORE UPDATE OR DELETE ON scrap_sales",
		"CREATE TRIGGER protect_scrap_sale_scrap_lines BEFORE UPDATE OR DELETE ON scrap_sale_scrap_lines",
		"CREATE TRIGGER protect_scrap_sale_used_lines BEFORE UPDATE OR DELETE ON scrap_sale_used_lines",
		// Insufficient stock is named with the material or the model (S3, S11).
		"ERRCODE='LX077'",
		"ERRCODE='LX078'",
		"ERRCODE='LX080'",
		// The real used balance subtracts the warehouse's sales from available, keeping
		// the five published terms intact and adding the internal sold term.
		"DROP FUNCTION used_battery_stock();",
		"CREATE FUNCTION used_battery_stock()",
		"FROM scrap_sale_used_lines line",
		"JOIN scrap_sales sale ON sale.id = line.sale_id",
		"sold bigint",
		"sum(flow.sold)",
	} {
		if !strings.Contains(code, required) {
			t.Errorf("096 must install %q", required)
		}
	}
	for _, forbidden := range []string{
		"INSERT INTO sales", "INSERT INTO sale_lines", "CREATE TABLE sales",
		"branch_cash_movements", "branch_fund_movements", "INSERT INTO branch_closings",
		"UPDATE branch_closings", "ledger", "CREATE TABLE used_battery_stock", "ALTER TABLE used_battery_stock",
		"double precision", "float",
	} {
		if strings.Contains(code, forbidden) {
			t.Errorf("the chatarra sale must not touch %q", forbidden)
		}
	}
}

func chatarraSaleFixture(t *testing.T) (context.Context, *pgxpool.Pool, int64) {
	t.Helper()
	ctx, p := usedPoolFixture(t, 96)
	var buyer int64
	if err := p.QueryRow(ctx, `INSERT INTO scrap_buyers(name,contact,created_by_account_id,
 updated_by_account_id) VALUES('Recicladora del Sur','Marta Quispe · 2 555 0181',1,1)
 RETURNING id`).Scan(&buyer); err != nil {
		t.Fatalf("the buyer of the fixture must be admitted: %v", err)
	}
	return ctx, p, buyer
}

// chatarraClosing opens one settlement of branch 2 with the material lines stated and
// walks it to the asked status through the state machine the schema admits. Open,
// proposed and rejected are live and deliver nothing; only closed is a delivery.
func chatarraClosing(t *testing.T, ctx context.Context, p *pgxpool.Pool, status string,
	used map[string]string, scrap map[int]string) int64 {
	t.Helper()
	var closing int64
	if err := p.QueryRow(ctx, `INSERT INTO branch_closings(branch_location_id,period_start,
 opened_by_account_id) VALUES(2,now(),1) RETURNING id`).Scan(&closing); err != nil {
		t.Fatalf("the settlement cannot open: %v", err)
	}
	for model, units := range used {
		if _, err := p.Exec(ctx, `INSERT INTO closing_material_lines(closing_id,kind,model,
 expected_quantity,counted_quantity) VALUES($1,'used',$2,0,$3::numeric)`,
			closing, model, units); err != nil {
			t.Fatalf("the used line %s cannot be counted: %v", model, err)
		}
	}
	for material, kg := range scrap {
		if _, err := p.Exec(ctx, `INSERT INTO closing_material_lines(closing_id,kind,
 material_id,expected_quantity,counted_quantity) VALUES($1,'scrap',$2,0,$3::numeric)`,
			closing, material, kg); err != nil {
			t.Fatalf("the scrap line %d cannot be counted: %v", material, err)
		}
	}
	if status == "open" {
		return closing
	}
	propose := func(round int) {
		if _, err := p.Exec(ctx, `INSERT INTO closing_proposals(closing_id,round,
 proposed_payload,proposed_by_account_id) VALUES($1,$2,'{"fund":"0.00"}'::jsonb,1)`,
			closing, round); err != nil {
			t.Fatalf("the proposal round cannot be recorded: %v", err)
		}
		if _, err := p.Exec(ctx, `UPDATE branch_closings SET status='proposed',
 counted_cash=0.00,contributed_cash=0.00,closing_cash=0.00 WHERE id=$1`, closing); err != nil {
			t.Fatalf("the settlement cannot be proposed: %v", err)
		}
	}
	propose(1)
	if status == "proposed" {
		return closing
	}
	if status == "rejected" {
		if _, err := p.Exec(ctx, `UPDATE closing_proposals SET decision='rejected',
 decision_reason='la rendición se corrige',decided_by_account_id=2 WHERE closing_id=$1`, closing); err != nil {
			t.Fatalf("the round cannot be rejected: %v", err)
		}
		if _, err := p.Exec(ctx, `UPDATE branch_closings SET status='rejected' WHERE id=$1`, closing); err != nil {
			t.Fatalf("the settlement cannot return to the warehouse: %v", err)
		}
		return closing
	}
	if _, err := p.Exec(ctx, `UPDATE closing_proposals SET decision='accepted',
 decided_by_account_id=2 WHERE closing_id=$1`, closing); err != nil {
		t.Fatalf("the round cannot be accepted: %v", err)
	}
	if _, err := p.Exec(ctx, `UPDATE branch_closings SET status='closed' WHERE id=$1`, closing); err != nil {
		t.Fatalf("the accepted settlement cannot close: %v", err)
	}
	return closing
}

// chatarraSale writes one original sale in a transaction as the schema requires: the
// deferred document guard judges header and lines at commit.
func chatarraSale(t *testing.T, ctx context.Context, p *pgxpool.Pool, key string, buyer int64,
	total string, scrap [][3]string, used [][3]string) (int64, string) {
	t.Helper()
	tx, err := p.Begin(ctx)
	if err != nil {
		t.Fatalf("the sale transaction cannot start: %v", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var id int64
	var number string
	if err := tx.QueryRow(ctx, `INSERT INTO scrap_sales(operation_key,buyer_id,total,
 issued_by_account_id) VALUES($1,$2,$3::numeric,1) RETURNING id,number`,
		key, buyer, total).Scan(&id, &number); err != nil {
		t.Fatalf("the sale header %s cannot be inserted: %v", key, err)
	}
	for _, line := range scrap {
		material, _ := strconv.ParseInt(line[0], 10, 16)
		if _, err := tx.Exec(ctx, `INSERT INTO scrap_sale_scrap_lines(sale_id,material_id,
 kg,price_per_kg) VALUES($1,$2,$3::numeric,$4::numeric)`,
			id, material, line[1], line[2]); err != nil {
			t.Fatalf("the scrap line cannot be inserted: %v", err)
		}
	}
	for _, line := range used {
		units, _ := strconv.ParseInt(line[1], 10, 64)
		if _, err := tx.Exec(ctx, `INSERT INTO scrap_sale_used_lines(sale_id,model,units,
 price_per_unit) VALUES($1,$2,$3,$4::numeric)`,
			id, line[0], units, line[2]); err != nil {
			t.Fatalf("the used line cannot be inserted: %v", err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatalf("the sale %s cannot commit: %v", key, err)
	}
	return id, number
}

func chatarraCounter(t *testing.T, ctx context.Context, p *pgxpool.Pool, key string,
	target int64, buyer int64, total, motive string, scrap [][3]string, used [][3]string) (int64, string) {
	t.Helper()
	tx, err := p.Begin(ctx)
	if err != nil {
		t.Fatalf("the counter transaction cannot start: %v", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var id int64
	var number string
	if err := tx.QueryRow(ctx, `INSERT INTO scrap_sales(operation_key,buyer_id,total,
 reverses_sale_id,motive,issued_by_account_id)
 VALUES($1,$2,$3::numeric,$4,$5,1) RETURNING id,number`,
		key, buyer, total, target, motive).Scan(&id, &number); err != nil {
		t.Fatalf("the counter-document %s cannot be inserted: %v", key, err)
	}
	for _, line := range scrap {
		material, _ := strconv.ParseInt(line[0], 10, 16)
		if _, err := tx.Exec(ctx, `INSERT INTO scrap_sale_scrap_lines(sale_id,material_id,
 kg,price_per_kg) VALUES($1,$2,$3::numeric,$4::numeric)`,
			id, material, line[1], line[2]); err != nil {
			t.Fatalf("the counter scrap line cannot be inserted: %v", err)
		}
	}
	for _, line := range used {
		units, _ := strconv.ParseInt(line[1], 10, 64)
		if _, err := tx.Exec(ctx, `INSERT INTO scrap_sale_used_lines(sale_id,model,units,
 price_per_unit) VALUES($1,$2,$3,$4::numeric)`,
			id, line[0], units, line[2]); err != nil {
			t.Fatalf("the counter used line cannot be inserted: %v", err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatalf("the counter-document %s cannot commit: %v", key, err)
	}
	return id, number
}

// chatarraWarehouseStock reads the warehouse's used row with the legacy published terms,
// so the test states the warehouse balance apart from the branch's delivery outflow.
func chatarraWarehouseStock(t *testing.T, ctx context.Context, p *pgxpool.Pool) []string {
	t.Helper()
	rows, err := p.Query(ctx, `SELECT location_id::text||':'||model||':'||purchased::text||':'
  ||factory_returns::text||':'||loans_returned::text||':'||delivered::text||':'
  ||loans_given::text||':'||available::text
 FROM used_battery_stock() WHERE location_id=1 ORDER BY location_id,model COLLATE "C"`)
	if err != nil {
		t.Fatalf("the warehouse used stock could not be read: %v", err)
	}
	defer rows.Close()
	stock := make([]string, 0, 4)
	for rows.Next() {
		var row string
		if err := rows.Scan(&row); err != nil {
			t.Fatalf("a warehouse used stock row could not be read: %v", err)
		}
		stock = append(stock, row)
	}
	if rows.Err() != nil {
		t.Fatalf("the warehouse used stock could not be read: %v", rows.Err())
	}
	return stock
}

func chatarraDelivery(t *testing.T, ctx context.Context, p *pgxpool.Pool) string {
	t.Helper()
	var delivered string
	if err := p.QueryRow(ctx, `SELECT coalesce(string_agg(sheet.kind||':'||coalesce(sheet.model,
 sheet.material_id::text)||':'||sheet.delivered_quantity::numeric(12,3)::text,',' ORDER BY sheet.kind,
 coalesce(sheet.model,sheet.material_id::text)),'') FROM closing_material_delivery sheet
 JOIN branch_closings closing ON closing.id=sheet.closing_id
 WHERE closing.status='closed'`).Scan(&delivered); err != nil {
		t.Fatalf("the material delivery cannot be read: %v", err)
	}
	return delivered
}

// TestChatarraSaleBalanceCorrectionAndStockOnALiveDatabase proves S1-S11 and S14 on a
// live database: only a closed settlement delivers, the sale series is CH-<six digits>,
// mixed lines add and round half up, overselling is refused with LX077 without writing,
// stock and the real used balance follow the sale and its negative counter-document, a
// sale is corrected once, and both documents are immutable.
func TestChatarraSaleBalanceCorrectionAndStockOnALiveDatabase(t *testing.T) {
	ctx, p, buyer := chatarraSaleFixture(t)

	// A live settlement (open, proposed or rejected) delivers nothing to the warehouse:
	// the same branch walks the state machine and the balance only moves at closure.
	if closing := chatarraClosing(t, ctx, p, "open", map[string]string{"NS60ZL": "6"},
		map[int]string{1: "15.000", 3: "5.000"}); closing < 1 ||
		chatarraDelivery(t, ctx, p) != "" {
		t.Fatalf("an open settlement delivers nothing, got %q", chatarraDelivery(t, ctx, p))
	}
	if got := chatarraWarehouseStock(t, ctx, p); len(got) != 0 {
		t.Fatalf("an open settlement moves no used stock, got %v", got)
	}
	var closing int64
	if err := p.QueryRow(ctx, `SELECT id FROM branch_closings WHERE status='open'`).Scan(&closing); err != nil {
		t.Fatal(err)
	}
	if _, err := p.Exec(ctx, `INSERT INTO closing_proposals(closing_id,round,proposed_payload,
 proposed_by_account_id) VALUES($1,1,'{"fund":"0.00"}'::jsonb,1)`, closing); err != nil {
		t.Fatal(err)
	}
	if _, err := p.Exec(ctx, `UPDATE branch_closings SET status='proposed',counted_cash=0.00,
 contributed_cash=0.00,closing_cash=0.00 WHERE id=$1`, closing); err != nil {
		t.Fatal(err)
	}
	if chatarraDelivery(t, ctx, p) != "" {
		t.Fatalf("a proposed settlement delivers nothing, got %q", chatarraDelivery(t, ctx, p))
	}
	if _, err := p.Exec(ctx, `UPDATE closing_proposals SET decision='rejected',
 decision_reason='se corrige',decided_by_account_id=2 WHERE closing_id=$1`, closing); err != nil {
		t.Fatal(err)
	}
	if _, err := p.Exec(ctx, `UPDATE branch_closings SET status='rejected' WHERE id=$1`, closing); err != nil {
		t.Fatal(err)
	}
	if chatarraDelivery(t, ctx, p) != "" {
		t.Fatalf("a rejected settlement delivers nothing, got %q", chatarraDelivery(t, ctx, p))
	}
	if _, err := p.Exec(ctx, `INSERT INTO closing_proposals(closing_id,round,proposed_payload,
 proposed_by_account_id) VALUES($1,2,'{"fund":"0.00"}'::jsonb,1)`, closing); err != nil {
		t.Fatal(err)
	}
	if _, err := p.Exec(ctx, `UPDATE branch_closings SET status='proposed' WHERE id=$1`, closing); err != nil {
		t.Fatal(err)
	}
	if _, err := p.Exec(ctx, `UPDATE closing_proposals SET decision='accepted',
 decided_by_account_id=2 WHERE closing_id=$1 AND round=2`, closing); err != nil {
		t.Fatal(err)
	}
	if _, err := p.Exec(ctx, `UPDATE branch_closings SET status='closed' WHERE id=$1`, closing); err != nil {
		t.Fatal(err)
	}
	if got := chatarraDelivery(t, ctx, p); got != "scrap:1:15.000,scrap:3:5.000,used:NS60ZL:6.000" {
		t.Fatalf("the closed settlement is the warehouse's delivery, got %q", got)
	}
	if got := chatarraWarehouseStock(t, ctx, p); strings.Join(got, ",") != "1:NS60ZL:0:0:0:6:0:6" {
		t.Fatalf("the closed delivery enters the warehouse used row, got %v", got)
	}

	// S6: CH-000001 with Cobre 12.500 kg × $1.200 and Plomo 3.000 kg × $900 = $17.700.
	first, firstNumber := chatarraSale(t, ctx, p, "schema-chatarra-sale-0001", buyer,
		"17700.00", [][3]string{{"1", "12.500", "1200.00"}, {"3", "3.000", "900.00"}}, nil)
	if firstNumber != "CH-000001" {
		t.Fatalf("the first sale of the warehouse is CH-000001, got %s", firstNumber)
	}
	var lines string
	if err := p.QueryRow(ctx, `SELECT string_agg(material_id||':'||kg::text||':'||
 price_per_kg::text||':'||amount::text,',' ORDER BY material_id)
 FROM scrap_sale_scrap_lines WHERE sale_id=$1`, first).Scan(&lines); err != nil ||
		lines != "1:12.500:1200.00:15000.00,3:3.000:900.00:2700.00" {
		t.Fatalf("S6's lines and amounts, got %q (%v)", lines, err)
	}
	var total string
	if err := p.QueryRow(ctx, `SELECT total::text FROM scrap_sales WHERE id=$1`, first).Scan(&total); err != nil ||
		total != "17700.00" {
		t.Fatalf("S6's total is $17.700, got %q %v", total, err)
	}

	// A counter-document takes the original number suffixed -C and does not consume the
	// series; the next original sale is CH-000002.
	corr1, corrNumber := chatarraCounter(t, ctx, p, "schema-chatarra-corr-0001", first, buyer,
		"-17700.00", "  se cargó de más  ",
		[][3]string{{"1", "-12.500", "1200.00"}, {"3", "-3.000", "900.00"}}, nil)
	if corrNumber != "CH-000001-C" {
		t.Fatalf("the counter-document of CH-000001 is CH-000001-C, got %s", corrNumber)
	}
	var motive string
	if err := p.QueryRow(ctx, `SELECT motive FROM scrap_sales WHERE id=$1`, corr1).Scan(&motive); err != nil ||
		motive != "se cargó de más" {
		t.Fatalf("the counter-document stores its motive trimmed, got %q %v", motive, err)
	}
	var negated string
	if err := p.QueryRow(ctx, `SELECT string_agg(material_id||':'||kg::text||':'||amount::text,
 ',' ORDER BY material_id) FROM scrap_sale_scrap_lines WHERE sale_id=$1`, corr1).Scan(&negated); err != nil ||
		negated != "1:-12.500:-15000.00,3:-3.000:-2700.00" {
		t.Fatalf("the counter-document negates the lines and amounts, got %q %v", negated, err)
	}

	// Mixed document CH-000002: Cobre 2.500 kg × $1.01 rounds half up to $2.53 and
	// NS60ZL 4 u. × $8.000 is $32.000; the total is the sum of both kinds.
	second, secondNumber := chatarraSale(t, ctx, p, "schema-chatarra-sale-0002", buyer,
		"32002.53", [][3]string{{"1", "2.500", "1.01"}},
		[][3]string{{"NS60ZL", "4", "8000.00"}})
	if secondNumber != "CH-000002" {
		t.Fatalf("the next original sale continues the series, got %s", secondNumber)
	}
	var scrapAmount, usedAmount string
	if err := p.QueryRow(ctx, `SELECT amount::text FROM scrap_sale_scrap_lines
 WHERE sale_id=$1 AND material_id=1`, second).Scan(&scrapAmount); err != nil || scrapAmount != "2.53" {
		t.Fatalf("2.500 kg × 1.01 rounds half up to 2.53, got %q %v", scrapAmount, err)
	}
	if err := p.QueryRow(ctx, `SELECT amount::text FROM scrap_sale_used_lines
 WHERE sale_id=$1 AND model='NS60ZL'`, second).Scan(&usedAmount); err != nil || usedAmount != "32000.00" {
		t.Fatalf("4 NS60ZL × 8000 is 32000.00, got %q %v", usedAmount, err)
	}

	// S11: the used balance subtracts the sale while the five published terms stay
	// intact; the scrap available is delivery minus net sales.
	if got := chatarraWarehouseStock(t, ctx, p); strings.Join(got, ",") != "1:NS60ZL:0:0:0:6:0:2" {
		t.Fatalf("the used sale subtracts from available, got %v", got)
	}
	var sold, available string
	if err := p.QueryRow(ctx, `SELECT sold::text,available::text FROM used_battery_stock()
 WHERE location_id=1 AND model='NS60ZL'`).Scan(&sold, &available); err != nil ||
		sold != "4" || available != "2" {
		t.Fatalf("used_battery_stock states sold=4 available=2, got %s/%s (%v)", sold, available, err)
	}

	// Overselling scrap and used is LX077 naming the key and writes nothing.
	var salesBefore = countRows(t, ctx, p, `SELECT count(*) FROM scrap_sales`)
	var lineBefore = countRows(t, ctx, p, `SELECT count(*) FROM scrap_sale_scrap_lines`)
	errMsg := "The scrap sale exceeds the warehouse balance"
	_, _, err := chatarraSaleTx(ctx, p, "schema-chatarra-over-0001", buyer, "4500.90",
		[][3]string{{"3", "5.001", "900.00"}}, nil)
	execRefusalMessage(t, err, "LX077", errMsg)
	_, _, err = chatarraSaleTx(ctx, p, "schema-chatarra-over-0002", buyer, "24000.00",
		nil, [][3]string{{"NS60ZL", "3", "8000.00"}})
	execRefusalMessage(t, err, "LX077", "The used sale exceeds the warehouse balance")
	if got := countRows(t, ctx, p, `SELECT count(*) FROM scrap_sales`); got != salesBefore {
		t.Fatalf("a refused sale writes no document: %d became %d", salesBefore, got)
	}
	if got := countRows(t, ctx, p, `SELECT count(*) FROM scrap_sale_scrap_lines`); got != lineBefore {
		t.Fatalf("a refused sale writes no line: %d became %d", lineBefore, got)
	}

	// A loan beyond the post-sale warehouse balance is refused by the same LW033 guard.
	claim := usedStockDefect(t, ctx, p, 2, 1, 1, 2)
	_, err = p.Exec(ctx, lendSQL, claim, "NS60ZL", 3, "", 1, 2)
	execRefusalMessage(t, err, "LW033",
		"A loan of a used battery requires stock of its model in its origin")

	// The counter-document of the mixed sale restores both kinds and the used balance.
	corr2, corr2Number := chatarraCounter(t, ctx, p, "schema-chatarra-corr-0002", second, buyer,
		"-32002.53", "se cargaron 4 usadas y cobre de más",
		[][3]string{{"1", "-2.500", "1.01"}}, [][3]string{{"NS60ZL", "-4", "8000.00"}})
	if corr2Number != "CH-000002-C" {
		t.Fatalf("the counter-document of CH-000002 is CH-000002-C, got %s", corr2Number)
	}
	if got := chatarraWarehouseStock(t, ctx, p); strings.Join(got, ",") != "1:NS60ZL:0:0:0:6:0:6" {
		t.Fatalf("the counter-document restores the used stock, got %v", got)
	}
	var soldAfter string
	if err := p.QueryRow(ctx, `SELECT sold::text FROM used_battery_stock()
 WHERE location_id=1 AND model='NS60ZL'`).Scan(&soldAfter); err != nil || soldAfter != "0" {
		t.Fatalf("the corrected used sale nets to zero, got %s (%v)", soldAfter, err)
	}

	// A sale is corrected once: a second counter-document is refused for both sales, and
	// a counter-document is never reversed.
	_, _, err = chatarraCounterTx(ctx, p, "schema-chatarra-corr-0003", second, buyer,
		"-32002.53", "otra vez",
		[][3]string{{"1", "-2.500", "1.01"}}, [][3]string{{"NS60ZL", "-4", "8000.00"}})
	execRefusalMessage(t, err, "LX080", "A scrap sale is corrected at most once")
	_, _, err = chatarraCounterTx(ctx, p, "schema-chatarra-corr-0004", corr2, buyer,
		"32002.53", "revertir contradoc", nil, nil)
	execRefusalMessage(t, err, "LX080", "A counter-document is never corrected")

	// Closed documents and their lines are immutable.
	for _, statement := range []string{
		`UPDATE scrap_sales SET total=1 WHERE id=` + itoa(first),
		`DELETE FROM scrap_sales WHERE id=` + itoa(first),
		`UPDATE scrap_sale_scrap_lines SET kg=1 WHERE sale_id=` + itoa(first),
		`DELETE FROM scrap_sale_scrap_lines WHERE sale_id=` + itoa(first),
		`UPDATE scrap_sale_used_lines SET units=1 WHERE sale_id=` + itoa(second),
		`DELETE FROM scrap_sale_used_lines WHERE sale_id=` + itoa(second),
	} {
		if _, err := p.Exec(ctx, statement); err == nil {
			t.Fatalf("a closed scrap sale is immutable: %s", statement)
		}
	}

	// Only the warehouse administrator account at location 1 issues or corrects.
	_, _, err = chatarraSaleTxAccount(ctx, p, "schema-chatarra-gate-0001", buyer, "15000.00",
		[][3]string{{"1", "12.500", "1200.00"}}, nil, 2)
	execRefusalMessage(t, err, "LX070",
		"A scrap sale is issued only by the warehouse administrator")
	_, _, err = chatarraCounterTxAccount(ctx, p, "schema-chatarra-gate-0002", first, buyer,
		"-17700.00", "otra", nil, nil, 2)
	execRefusalMessage(t, err, "LX070",
		"A scrap sale is issued only by the warehouse administrator")
}

// chatarraSaleTxAccount is one original sale inside its own transaction with the issuing
// account stated, so a refusal rolls back the whole document and reports SQLSTATE.
func chatarraSaleTxAccount(ctx context.Context, p *pgxpool.Pool, key string, buyer int64,
	total string, scrap [][3]string, used [][3]string, account int) (int64, string, error) {
	tx, err := p.Begin(ctx)
	if err != nil {
		return 0, "", err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var id int64
	var number string
	if err := tx.QueryRow(ctx, `INSERT INTO scrap_sales(operation_key,buyer_id,total,
 issued_by_account_id) VALUES($1,$2,$3::numeric,$4) RETURNING id,number`,
		key, buyer, total, account).Scan(&id, &number); err != nil {
		return 0, "", err
	}
	if err := chatarraWriteLines(ctx, tx, id, scrap, used); err != nil {
		return 0, "", err
	}
	if err := tx.Commit(ctx); err != nil {
		return 0, "", err
	}
	return id, number, nil
}

func chatarraSaleTx(ctx context.Context, p *pgxpool.Pool, key string, buyer int64,
	total string, scrap [][3]string, used [][3]string) (int64, string, error) {
	return chatarraSaleTxAccount(ctx, p, key, buyer, total, scrap, used, 1)
}

func chatarraCounterTxAccount(ctx context.Context, p *pgxpool.Pool, key string, target int64,
	buyer int64, total, motive string, scrap [][3]string, used [][3]string, account int) (int64, string, error) {
	tx, err := p.Begin(ctx)
	if err != nil {
		return 0, "", err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var id int64
	var number string
	if err := tx.QueryRow(ctx, `INSERT INTO scrap_sales(operation_key,buyer_id,total,
 reverses_sale_id,motive,issued_by_account_id)
 VALUES($1,$2,$3::numeric,$4,$5,$6) RETURNING id,number`,
		key, buyer, total, target, motive, account).Scan(&id, &number); err != nil {
		return 0, "", err
	}
	if err := chatarraWriteLines(ctx, tx, id, scrap, used); err != nil {
		return 0, "", err
	}
	if err := tx.Commit(ctx); err != nil {
		return 0, "", err
	}
	return id, number, nil
}

func chatarraCounterTx(ctx context.Context, p *pgxpool.Pool, key string, target int64,
	buyer int64, total, motive string, scrap [][3]string, used [][3]string) (int64, string, error) {
	return chatarraCounterTxAccount(ctx, p, key, target, buyer, total, motive, scrap, used, 1)
}

func chatarraWriteLines(ctx context.Context, tx pgx.Tx, id int64,
	scrap [][3]string, used [][3]string) error {
	for _, line := range scrap {
		material, _ := strconv.ParseInt(line[0], 10, 16)
		if _, err := tx.Exec(ctx, `INSERT INTO scrap_sale_scrap_lines(sale_id,material_id,
 kg,price_per_kg) VALUES($1,$2,$3::numeric,$4::numeric)`,
			id, material, line[1], line[2]); err != nil {
			return err
		}
	}
	for _, line := range used {
		units, _ := strconv.ParseInt(line[1], 10, 64)
		if _, err := tx.Exec(ctx, `INSERT INTO scrap_sale_used_lines(sale_id,model,units,
 price_per_unit) VALUES($1,$2,$3,$4::numeric)`,
			id, line[0], units, line[2]); err != nil {
			return err
		}
	}
	return nil
}
