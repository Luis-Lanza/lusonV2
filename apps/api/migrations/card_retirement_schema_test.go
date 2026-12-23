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

// migration098 is the retirement of Tarjeta: the sale header keeps only cash, transfer and
// cheque, the settlement loses its card total, the offer and the transition guard are
// restated over the remaining methods and the wholesale collection vocabulary narrows to
// cash and transfer. Historical files 001-097 keep their own checksums, so this constant
// names the one file that owns the retirement.
const migration098 = "098_sale_card_retirement.sql"

// TestSaleCardRetirementMigrationStructure reads the embedded migration exactly as
// PostgreSQL receives it: the card column, its bound and its label leave, the remaining
// three methods are bounded and summed again, the settlement drops card_total and its two
// functions are restated without it, and the wholesale collection CHECK narrows to cash and
// transfer.
func TestSaleCardRetirementMigrationStructure(t *testing.T) {
	b, err := migrations.Files.ReadFile(migration098)
	if err != nil {
		t.Fatal("the card retirement migration must be embedded", err)
	}
	sql := string(b)
	code := withoutSQLComments(sql)
	for _, required := range []string{
		// The generated label leaves before the column it reads, and the card amount leaves
		// with its bound and its settlement rules.
		"ALTER TABLE sales DROP COLUMN payment_method",
		"ALTER TABLE sales DROP CONSTRAINT sales_payments_nonzero",
		"ALTER TABLE sales DROP CONSTRAINT sales_payments_total",
		"ALTER TABLE sales DROP CONSTRAINT sales_card_amount_bounded",
		"ALTER TABLE sales DROP COLUMN card_amount",

		// The remaining three methods are bounded, at least one paid, and the three close
		// against the total exactly.
		"ALTER TABLE sales ADD CONSTRAINT sales_cash_amount_bounded",
		"ALTER TABLE sales ADD CONSTRAINT sales_transfer_amount_bounded",
		"ALTER TABLE sales ADD CONSTRAINT sales_cheque_amount_bounded",
		"CHECK (cash_amount > 0 OR transfer_amount > 0 OR cheque_amount > 0)",
		"CHECK (cash_amount + transfer_amount + cheque_amount = total)",

		// The label is derived by the database over the three remaining amounts.
		"ALTER TABLE sales ADD COLUMN payment_method text GENERATED ALWAYS AS (",
		"WHEN (cash_amount > 0)::int + (transfer_amount > 0)::int + (cheque_amount > 0)::int > 1 THEN 'mixed'",
		"WHEN cash_amount > 0 THEN 'cash'",
		"WHEN transfer_amount > 0 THEN 'transfer'",
		"ELSE 'cheque'",
		"STORED;",

		// The settlement loses its card total and its functions no longer read it.
		"ALTER TABLE branch_closings DROP COLUMN card_total",
		"CREATE OR REPLACE FUNCTION record_branch_closing_offer() RETURNS trigger LANGUAGE plpgsql AS $$",
		"coalesce(sum(sale.transfer_amount),0) AS transfer",
		"coalesce(sum(sale.cheque_amount),0) AS cheque",
		"NEW.transfer_total := payments.transfer;",
		"NEW.cheque_total := payments.cheque;",
		"CREATE OR REPLACE FUNCTION admit_branch_closing_transition() RETURNS trigger LANGUAGE plpgsql AS $$",
		"OR NEW.transfer_total <> OLD.transfer_total",
		"OR NEW.cheque_total <> OLD.cheque_total",

		// The wholesale collection vocabulary narrows to cash and transfer.
		"ALTER TABLE wholesale_collections DROP CONSTRAINT wholesale_collections_method_check",
		"ADD CONSTRAINT wholesale_collections_method_check\nCHECK (method IN ('cash','transfer'))",
	} {
		if !strings.Contains(code, required) {
			t.Errorf("098 must install %q", required)
		}
	}
	// No schema statement mentions card any more.
	for _, forbidden := range []string{
		"ADD CONSTRAINT sales_card", "WHEN card_amount", "WHEN card_total", "OLD.card_total",
		"NEW.card_total", "sale.card_amount", "payments.card", "'card'", "\"card\"",
	} {
		if strings.Contains(code, forbidden) {
			t.Errorf("098 must leave no card in its statements: found %q", forbidden)
		}
	}
	if strings.Index(code, "ALTER TABLE sales DROP COLUMN card_amount") >
		strings.Index(code, "GENERATED ALWAYS AS") {
		t.Error("the card amount must leave before the label is rebuilt")
	}
	if strings.Index(code, "ALTER TABLE branch_closings DROP COLUMN card_total") >
		strings.Index(code, "CREATE OR REPLACE FUNCTION record_branch_closing_offer()") {
		t.Error("the card total must leave before the offer function is rebuilt")
	}
	for _, documented := range []string{"001-097", "card", "wholesale"} {
		if !strings.Contains(strings.ToLower(sql), documented) {
			t.Errorf("098 must document %q", documented)
		}
	}
}

// cardRetirementFixture is the prefix catalogue with one battery priced in branch 2, its
// stock, a commission rate, branch 2's stock for the settlement sheet, the warehouse's
// stock and wholesale price for the collection CHECK, applied through 097.
func cardRetirementFixture(t *testing.T) (context.Context, *pgxpool.Pool) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	t.Cleanup(cancel)
	p := testpg.Open(t)
	applyMigrationRange(t, ctx, p, 97)
	seedPrefixCatalog(t, ctx, p)
	if _, err := p.Exec(ctx, `INSERT INTO auth_accounts(location_id,username,password_hash)
 VALUES(1,'almacen','x'),(2,'sucursal_a','x'),(3,'sucursal_b','x')`); err != nil {
		t.Fatal("the accounts could not be provisioned")
	}
	if _, err := p.Exec(ctx, `INSERT INTO inventory_balances(location_id,variant_id,existing,reserved)
 VALUES(1,1,10,0),(2,1,100,0),(2,2,4,0),(3,1,100,0)`); err != nil {
		t.Fatal("the branch stock could not be provisioned")
	}
	if _, err := p.Exec(ctx, `INSERT INTO branch_prices(branch_location_id,catalog_entry_id,min_price,suggested_price,updated_by_account_id)
 VALUES(2,1,0.01,2500.00,1),(3,1,0.01,2500.00,1)`); err != nil {
		t.Fatal("the branch price could not be configured")
	}
	if _, err := p.Exec(ctx, `INSERT INTO branch_settings(branch_location_id,commission_rate_percent,updated_by_account_id)
 VALUES(2,12.50,1)`); err != nil {
		t.Fatal("the branch commission could not be configured")
	}
	if _, err := p.Exec(ctx, `INSERT INTO wholesale_prices(catalog_entry_id,price,updated_by_account_id)
 VALUES(1,96000.00,1)`); err != nil {
		t.Fatal("the wholesale price could not be configured")
	}
	return ctx, p
}


// issueSaleWithoutCard is one complete sale of variant 1 after 098 removes the card column,
// with the three remaining amounts the caller states.
func issueSaleWithoutCard(ctx context.Context, p *pgxpool.Pool, serial, price, cash,
	transfer, cheque string) error {
	tx, err := p.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	var id int64
	if err := tx.QueryRow(ctx, `INSERT INTO sales(branch_location_id,cash_amount,
 transfer_amount,cheque_amount,customer_name,customer_phone,customer_document,total,created_by_account_id)
 VALUES(3,$1::numeric,$2::numeric,$3::numeric,'Cliente','700-00000','V-123',$4::numeric,3) RETURNING id`,
		cash, transfer, cheque, price).Scan(&id); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO sale_lines(sale_id,variant_id,quantity,unit_price)
 VALUES($1,1,1,$2::numeric)`, id, price); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO sale_units(sale_id,variant_id,unit_ordinal,serial_number)
 VALUES($1,1,1,$2)`, id, serial); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// TestSaleCardRetirementMigrationOnALiveDatabase proves S2 and the wholesale side of S5 on
// a live database: every sale and settlement recorded before 098 keeps its money under the
// remaining methods, the card column, constraint and label are gone, the remaining methods
// are bounded and derive their labels, the offer reports the period without card and
// refuses its rewrite, and a wholesale collection accepts cash and transfer and refuses
// card.
func TestSaleCardRetirementMigrationOnALiveDatabase(t *testing.T) {
	ctx, p := cardRetirementFixture(t)

	// The schema before the change: one sale mixed cash and transfer and one mixed transfer
	// and cheque, with no card money to preserve, plus a settlement that still carries a
	// card_total and a cheque_total.
	if err := issueSaleWithCheque(ctx, p, "PRE-CARD-1", "2500.00",
		"1000.00", "0.00", "1500.00", "0.00"); err != nil {
		t.Fatalf("the pre-retirement cash-and-transfer sale must be admitted: %v", err)
	}
	if err := issueSaleWithCheque(ctx, p, "PRE-CARD-2", "1500.00",
		"0.00", "0.00", "500.00", "1000.00"); err != nil {
		t.Fatalf("the pre-retirement transfer-and-cheque sale must be admitted: %v", err)
	}
	var closing int64
	if err := p.QueryRow(ctx, `INSERT INTO branch_closings(branch_location_id,period_start,
 card_total,cheque_total,opened_by_account_id) VALUES(2,now(),7.00,11.00,1) RETURNING id`).Scan(&closing); err != nil {
		t.Fatalf("the pre-retirement settlement must open: %v", err)
	}
	business := wholesaleBusiness(t, ctx, p, "Distribuidora Andina")
	wholesaleSale, _ := wholesaleIssue(t, ctx, p, business, 9_600_000, 0, [2]int64{1, 1})

	migration, err := migrations.Files.ReadFile(migration098)
	if err != nil {
		t.Fatal("the card retirement migration must be embedded", err)
	}
	if _, err := p.Exec(ctx, string(migration)); err != nil {
		t.Fatalf("the card retirement migration failed on a live database: %v", err)
	}

	// No card column remains on the sale header or the settlement.
	for _, column := range []struct{ table, name string }{
		{"sales", "card_amount"},
		{"branch_closings", "card_total"},
	} {
		var exists bool
		if err := p.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM information_schema.columns
 WHERE table_schema='public' AND table_name=$1 AND column_name=$2)`, column.table, column.name).
			Scan(&exists); err != nil || exists {
			t.Fatalf("%s.%s must be gone: %v %v", column.table, column.name, exists, err)
		}
	}
	if _, err := p.Exec(ctx, `SELECT card_amount FROM sales LIMIT 1`); err == nil {
		t.Fatal("a query naming sales.card_amount must fail")
	}
	if _, err := p.Exec(ctx, `SELECT card_total FROM branch_closings LIMIT 1`); err == nil {
		t.Fatal("a query naming branch_closings.card_total must fail")
	}
	// The settlement kept its cheque total while losing its card total.
	var chequeTotal string
	if err := p.QueryRow(ctx, `SELECT cheque_total::text FROM branch_closings WHERE id=$1`, closing).
		Scan(&chequeTotal); err != nil || chequeTotal != "11.00" {
		t.Fatalf("the existing settlement must keep its cheque_total: %q %v", chequeTotal, err)
	}

	// The constraints speak only the remaining methods.
	rows, err := p.Query(ctx, `SELECT conname FROM pg_constraint
 WHERE conrelid IN ('sales'::regclass,'branch_closings'::regclass)`)
	if err != nil {
		t.Fatal("the constraints could not be read")
	}
	constraints := map[string]bool{}
	for rows.Next() {
		var name string
		if rows.Scan(&name) != nil {
			t.Fatal("a constraint name could not be read")
		}
		constraints[name] = true
	}
	rows.Close()
	for _, required := range []string{"sales_cash_amount_bounded", "sales_transfer_amount_bounded",
		"sales_cheque_amount_bounded", "sales_payments_nonzero", "sales_payments_total"} {
		if !constraints[required] {
			t.Fatalf("the remaining-method constraint %s must exist: %v", required, constraints)
		}
	}
	for name := range constraints {
		if strings.Contains(name, "card") {
			t.Fatalf("a card constraint remains: %s", name)
		}
	}
	// No column, constraint definition or function body of the public schema still names the
	// retired method after 098.
	var retiredObjects int
	if err := p.QueryRow(ctx, `SELECT
 (SELECT count(*) FROM information_schema.columns
   WHERE table_schema='public' AND column_name ~* 'card')
 + (SELECT count(*) FROM pg_constraint
   WHERE connamespace='public'::regnamespace AND pg_get_constraintdef(oid) ~* 'card')
 + (SELECT count(*) FROM pg_proc
   WHERE pronamespace='public'::regnamespace
     AND prosrc ~* '(card_amount|card_total|''card'')')`).Scan(&retiredObjects); err != nil {
		t.Fatalf("the schema could not be scanned for the retired method: %v", err)
	}
	if retiredObjects != 0 {
		t.Fatalf("the schema must leave no card column, constraint or function body: %d found", retiredObjects)
	}

	// The generated label reads only the three remaining amounts.
	var expression string
	if err := p.QueryRow(ctx, `SELECT pg_get_expr(d.adbin,d.adrelid) FROM pg_attribute a
 JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
 WHERE a.attrelid='sales'::regclass AND a.attname='payment_method'`).Scan(&expression); err != nil {
		t.Fatalf("the generated payment label could not be read: %v", err)
	}
	for _, required := range []string{"cash_amount", "transfer_amount", "cheque_amount", "'mixed'", "'cash'", "'transfer'", "'cheque'"} {
		if !strings.Contains(expression, required) {
			t.Fatalf("the generated label must read %q: %s", required, expression)
		}
	}
	if strings.Contains(expression, "card") || strings.Contains(expression, "qr") {
		t.Fatalf("the generated label must not name a retired method: %s", expression)
	}

	// Every historic sale kept its money and its derived label.
	for serial, want := range map[string]struct{ cash, transfer, cheque, label string }{
		"PRE-CARD-1": {"1000.00", "1500.00", "0.00", "mixed"},
		"PRE-CARD-2": {"0.00", "500.00", "1000.00", "mixed"},
	} {
		var cash, transfer, cheque, label string
		if err := p.QueryRow(ctx, `SELECT sale.cash_amount::text,sale.transfer_amount::text,
 sale.cheque_amount::text,sale.payment_method FROM sales sale
 JOIN sale_units unit ON unit.sale_id=sale.id WHERE unit.serial_number=$1`, serial).
			Scan(&cash, &transfer, &cheque, &label); err != nil {
			t.Fatalf("the migrated sale %s could not be read: %v", serial, err)
		}
		if cash != want.cash || transfer != want.transfer || cheque != want.cheque || label != want.label {
			t.Fatalf("the migrated sale %s must keep %s/%s/%s as %s, got %s/%s/%s/%s",
				serial, want.cash, want.transfer, want.cheque, want.label, cash, transfer, cheque, label)
		}
	}

	// A card input cannot even name a column: the sale header has no card amount.
	var pgErr *pgconn.PgError
	_, err = p.Exec(ctx, `INSERT INTO sales(branch_location_id,cash_amount,card_amount,
 transfer_amount,cheque_amount,customer_name,customer_phone,customer_document,total,created_by_account_id)
 VALUES(3,2000.00,0.00,0.00,0.00,'Cliente','700-00000','V-123',2000.00,3)`)
	if !errors.As(err, &pgErr) || pgErr.Code != "42703" {
		t.Fatalf("an insert naming card_amount must fail with undefined_column, got %v", err)
	}
	// The label stays a generated column and cannot be used to force a retired method.
	_, err = p.Exec(ctx, `INSERT INTO sales(branch_location_id,cash_amount,transfer_amount,
 cheque_amount,payment_method,customer_name,total,created_by_account_id)
 VALUES(3,2000.00,0.00,0.00,'card','Cliente',2000.00,3)`)
	if !errors.As(err, &pgErr) || pgErr.Code != "428C9" {
		t.Fatalf("the generated label must refuse an input, got %v", err)
	}

	// The remaining methods derive their labels and are bounded over cash, transfer and
	// cheque only.
	for i, tc := range []struct {
		cash, transfer, cheque, label string
	}{
		{"0.00", "0.00", "2000.00", "cheque"},
		{"2000.00", "0.00", "0.00", "cash"},
		{"0.00", "2000.00", "0.00", "transfer"},
		{"1200.00", "800.00", "0.00", "mixed"},
		{"0.00", "800.00", "1200.00", "mixed"},
		{"500.00", "500.00", "1000.00", "mixed"},
	} {
		serial := "CARD-RETIRE-" + string(rune('A'+i))
		if err := issueSaleWithoutCard(ctx, p, serial, "2000.00",
			tc.cash, tc.transfer, tc.cheque); err != nil {
			t.Fatalf("%s must be admitted: %v", tc.label, err)
		}
		var label string
		if err := p.QueryRow(ctx, `SELECT sale.payment_method FROM sales sale
 JOIN sale_units unit ON unit.sale_id=sale.id WHERE unit.serial_number=$1`, serial).
			Scan(&label); err != nil || label != tc.label {
			t.Fatalf("the settlement %s/%s/%s must derive %s, got %s (%v)",
				tc.cash, tc.transfer, tc.cheque, tc.label, label, err)
		}
	}
	issued := countRows(t, ctx, p, "SELECT count(*) FROM sales")
	for _, tc := range []struct {
		name, cash, transfer, cheque string
		constraints                  []string
	}{
		{"below_total", "1000.00", "0.00", "500.00", []string{"sales_payments_total"}},
		{"above_total", "1000.00", "0.00", "1500.00", []string{"sales_payments_total"}},
		{"nothing_paid", "0.00", "0.00", "0.00",
			[]string{"sales_payments_nonzero", "sales_payments_total"}},
		{"negative_transfer", "2001.00", "-1.00", "0.00",
			[]string{"sales_transfer_amount_bounded"}},
		{"cheque_not_a_number", "2000.00", "0.00", "NaN",
			[]string{"sales_cheque_amount_bounded", "sales_payments_total"}},
	} {
		_, err := p.Exec(ctx, `INSERT INTO sales(branch_location_id,cash_amount,
 transfer_amount,cheque_amount,customer_name,customer_phone,customer_document,total,created_by_account_id)
 VALUES(3,$1::numeric,$2::numeric,$3::numeric,'Cliente','700-00000','V-123',2000.00,3)`,
			tc.cash, tc.transfer, tc.cheque)
		var pg *pgconn.PgError
		if !errors.As(err, &pg) {
			t.Fatalf("%s must be refused by the database: %v", tc.name, err)
		}
		admitted := false
		for _, constraint := range tc.constraints {
			admitted = admitted || pg.ConstraintName == constraint
		}
		if !admitted {
			t.Fatalf("%s must be refused by %v, got %q: %v", tc.name, tc.constraints,
				pg.ConstraintName, err)
		}
	}
	if after := countRows(t, ctx, p, "SELECT count(*) FROM sales"); after != issued {
		t.Fatalf("a refused settlement must not persist a sale: %d before, %d after", issued, after)
	}

	// The offer records the period of the two historic sales without a card total, and the
	// draft and frozen guards still read the remaining totals.
	if _, err := p.Exec(ctx, `UPDATE branch_closings SET status='proposed' WHERE id=$1`, closing); err == nil {
		t.Fatal("a proposal without a count sheet and round must be refused")
	}
	if _, err := p.Exec(ctx, `UPDATE closing_count_lines SET counted_quantity=expected_quantity
 WHERE closing_id=$1`, closing); err != nil {
		t.Fatalf("the count sheet could not be counted: %v", err)
	}
	if _, err := p.Exec(ctx, `INSERT INTO closing_proposals(closing_id,round,proposed_payload,proposed_by_account_id)
 VALUES($1,1,'{"fund":"0.00"}'::jsonb,1)`, closing); err != nil {
		t.Fatalf("the proposal round could not be recorded: %v", err)
	}
	// The draft guard refuses rewriting a total that is no longer a draft, including transfer
	// and cheque which replaced the retired card total.
	_, err = p.Exec(ctx, `UPDATE branch_closings SET transfer_total=1.00 WHERE id=$1`, closing)
	if !errors.As(err, &pgErr) || pgErr.Code != "LC005" {
		t.Fatalf("the draft guard must refuse rewriting transfer_total: %v", err)
	}
	_, err = p.Exec(ctx, `UPDATE branch_closings SET cheque_total=1.00 WHERE id=$1`, closing)
	if !errors.As(err, &pgErr) || pgErr.Code != "LC005" {
		t.Fatalf("the draft guard must refuse rewriting cheque_total: %v", err)
	}
	if _, err := p.Exec(ctx, `UPDATE branch_closings SET status='proposed',counted_cash=1000.00,
 contributed_cash=0.00,closing_cash=0.00 WHERE id=$1`, closing); err != nil {
		t.Fatalf("the settlement could not be proposed: %v", err)
	}
	var salesTotal, cashSales, transferTotal, offerCheque, commission string
	if err := p.QueryRow(ctx, `SELECT sales_total::text,cash_sales::text,transfer_total::text,
 cheque_total::text,commission_amount::text FROM branch_closings WHERE id=$1`, closing).
		Scan(&salesTotal, &cashSales, &transferTotal, &offerCheque, &commission); err != nil {
		t.Fatalf("the offer could not be read: %v", err)
	}
	if salesTotal != "4000.00" || cashSales != "1000.00" || transferTotal != "2000.00" ||
		offerCheque != "1000.00" || commission != "500.00" {
		t.Fatalf("the offer must report the period without card: %s/%s/%s/%s/%s",
			salesTotal, cashSales, transferTotal, offerCheque, commission)
	}
	_, err = p.Exec(ctx, `UPDATE branch_closings SET cheque_total=1.00 WHERE id=$1`, closing)
	if !errors.As(err, &pgErr) || pgErr.Code != "LC005" {
		t.Fatalf("the transition guard must refuse rewriting cheque_total once proposed: %v", err)
	}
	decideRound(t, ctx, p, closing, "accepted", "")
	if _, err := p.Exec(ctx, `UPDATE branch_closings SET status='closed' WHERE id=$1`, closing); err != nil {
		t.Fatalf("the accepted round must close the settlement: %v", err)
	}
	_, err = p.Exec(ctx, `UPDATE branch_closings SET transfer_total=1.00 WHERE id=$1`, closing)
	if !errors.As(err, &pgErr) || pgErr.Code != "LC005" {
		t.Fatalf("the immutability guard must refuse rewriting transfer_total after close: %v", err)
	}

	// The wholesale collection vocabulary accepts cash and transfer and refuses card and
	// mixed, writing no row on refusal.
	var definition string
	if err := p.QueryRow(ctx, `SELECT pg_get_constraintdef(oid) FROM pg_constraint
 WHERE conrelid='wholesale_collections'::regclass
   AND conname='wholesale_collections_method_check'`).Scan(&definition); err != nil {
		t.Fatalf("the wholesale collection method CHECK could not be read: %v", err)
	}
	if strings.Contains(definition, "card") || !strings.Contains(definition, "'cash'") ||
		!strings.Contains(definition, "'transfer'") {
		t.Fatalf("the wholesale collection CHECK must admit only cash and transfer: %s", definition)
	}
	collections := countRows(t, ctx, p, "SELECT count(*) FROM wholesale_collections")
	for _, method := range []string{"card", "mixed"} {
		_, err := p.Exec(ctx, `INSERT INTO wholesale_collections(sale_id,amount,method,
 registered_by_account_id) VALUES($1,100.00,$2,1)`, wholesaleSale, method)
		if !errors.As(err, &pgErr) || pgErr.ConstraintName != "wholesale_collections_method_check" {
			t.Fatalf("a %s wholesale collection must be refused by its CHECK, got %v", method, err)
		}
	}
	if got := countRows(t, ctx, p, "SELECT count(*) FROM wholesale_collections"); got != collections {
		t.Fatalf("a refused wholesale collection writes no row: %d became %d", collections, got)
	}
	for _, method := range []string{"cash", "transfer"} {
		if _, err := p.Exec(ctx, `INSERT INTO wholesale_collections(sale_id,amount,method,
 registered_by_account_id) VALUES($1,100.00,$2,1)`, wholesaleSale, method); err != nil {
			t.Fatalf("a %s wholesale collection must be admitted: %v", method, err)
		}
	}
	if got := countRows(t, ctx, p, "SELECT count(*) FROM wholesale_collections"); got != collections+2 {
		t.Fatalf("the two admitted collections must persist: got %d", got)
	}
	t.Logf("098: card left the sale and wholesale schema and the remaining methods kept their rules")
}
