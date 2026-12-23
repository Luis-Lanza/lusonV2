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

// migration097 is the cheque payment of a sale: the fourth amount and the settlement's
// fourth total change vocabulary from QR to cheque, keeping every value that was already
// stored. Historical versions keep their own checksums, so this constant names the one file
// that owns the change.
const migration097 = "097_sale_cheque_payment.sql"

// TestSaleChequeMigrationStructure reads the embedded migration exactly as PostgreSQL
// receives it: the new amount and its backfill, the rebuilt label and constraints with
// cheque vocabulary, the renamed closing total, and both functions restated whole.
func TestSaleChequeMigrationStructure(t *testing.T) {
	b, err := migrations.Files.ReadFile(migration097)
	if err != nil {
		t.Fatal("the cheque payment migration must be embedded", err)
	}
	sql := string(b)
	code := withoutSQLComments(sql)
	for _, required := range []string{
		// The fourth amount, added with the honest zero and every existing value carried over.
		"ALTER TABLE sales ADD COLUMN cheque_amount numeric(12,2) NOT NULL DEFAULT 0",
		"UPDATE sales SET cheque_amount = qr_amount",
		"ALTER TABLE sales DROP COLUMN qr_amount",
		"ALTER TABLE sales DISABLE TRIGGER protect_sales",
		"ALTER TABLE sales ENABLE TRIGGER protect_sales",

		// The label is derived by the database over the four amounts, cheque included.
		"(cash_amount > 0)::int + (card_amount > 0)::int + (transfer_amount > 0)::int + (cheque_amount > 0)::int > 1 THEN 'mixed'",
		"WHEN cash_amount > 0 THEN 'cash'",
		"WHEN card_amount > 0 THEN 'card'",
		"WHEN transfer_amount > 0 THEN 'transfer'",
		"ELSE 'cheque'",
		"STORED;",

		// The bounds and the two settlement rules are restated over the four amounts.
		"ALTER TABLE sales ADD CONSTRAINT sales_cheque_amount_bounded",
		"cheque_amount >= 0 AND cheque_amount <> 'NaN'::numeric",
		"cash_amount > 0 OR card_amount > 0 OR transfer_amount > 0 OR cheque_amount > 0",
		"cash_amount + card_amount + transfer_amount + cheque_amount = total",

		// The closing's fourth total changes name with its values.
		"ALTER TABLE branch_closings RENAME COLUMN qr_total TO cheque_total",
		"ALTER TABLE branch_closings RENAME CONSTRAINT branch_closings_qr_total_check TO branch_closings_cheque_total_check",

		// The offer of the settlement sums the cheque column and reports it on its own.
		"CREATE OR REPLACE FUNCTION record_branch_closing_offer() RETURNS trigger LANGUAGE plpgsql AS $$",
		"coalesce(sum(sale.cheque_amount),0) AS cheque",
		"NEW.cheque_total := payments.cheque;",
		"NEW.commission_amount := round(commission_sold * NEW.commission_rate_percent / 100, 2);",

		// The transition and immutability guard reads the renamed total.
		"CREATE OR REPLACE FUNCTION admit_branch_closing_transition() RETURNS trigger LANGUAGE plpgsql AS $$",
		"OR NEW.cheque_total <> OLD.cheque_total",
	} {
		if !strings.Contains(code, required) {
			t.Errorf("097 must install %q", required)
		}
	}
	// The label no longer emits the retired vocabulary and the guards no longer read it.
	for _, forbidden := range []string{"THEN 'qr'", "ELSE 'qr'", "sale.qr_amount", "payments.qr", "OLD.qr_total", "NEW.qr_total"} {
		if strings.Contains(code, forbidden) {
			t.Errorf("097 must not leave the retired vocabulary behind: found %q", forbidden)
		}
	}
	// The new column is added before the label that reads it and before the sum that
	// compares it, and the old column leaves before the label is rebuilt.
	if strings.Index(code, "ALTER TABLE sales ADD COLUMN cheque_amount") >
		strings.Index(code, "GENERATED ALWAYS AS") {
		t.Error("the cheque amount must be added before the label that reads it")
	}
	if strings.Index(code, "ALTER TABLE sales DROP COLUMN qr_amount") >
		strings.Index(code, "GENERATED ALWAYS AS") {
		t.Error("the retired QR amount must be dropped before the label is rebuilt")
	}
	for _, documented := range []string{"backfill", "025", "044", "064"} {
		if !strings.Contains(sql, documented) {
			t.Errorf("097 must document %q", documented)
		}
	}
}

// chequeSaleFixture is the prefix catalogue with one battery priced in branch 2, its
// stock, a commission rate and the settlement block, applied through 096: everything the
// live migration tests below read, and nothing else.
func chequeSaleFixture(t *testing.T) (context.Context, *pgxpool.Pool) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	t.Cleanup(cancel)
	p := testpg.Open(t)
	applyMigrationRange(t, ctx, p, 96)
	seedPrefixCatalog(t, ctx, p)
	if _, err := p.Exec(ctx, `INSERT INTO auth_accounts(location_id,username,password_hash)
 VALUES(1,'almacen','x'),(2,'sucursal_a','x'),(3,'sucursal_b','x')`); err != nil {
		t.Fatal("the accounts could not be provisioned")
	}
	if _, err := p.Exec(ctx, `INSERT INTO inventory_balances(location_id,variant_id,existing,reserved)
 VALUES(2,1,100,0),(2,2,4,0)`); err != nil {
		t.Fatal("the branch stock could not be provisioned")
	}
	if _, err := p.Exec(ctx, `INSERT INTO branch_prices(branch_location_id,catalog_entry_id,min_price,suggested_price,updated_by_account_id)
 VALUES(2,1,0.01,2500.00,1)`); err != nil {
		t.Fatal("the branch price could not be configured")
	}
	if _, err := p.Exec(ctx, `INSERT INTO branch_settings(branch_location_id,commission_rate_percent,updated_by_account_id)
 VALUES(2,12.50,1)`); err != nil {
		t.Fatal("the branch commission could not be configured")
	}
	return ctx, p
}

// issueSaleWithQR is one sale of one unit of variant 1 as the schema before 097 writes it,
// with the four amounts the caller states.
func issueSaleWithQR(ctx context.Context, p *pgxpool.Pool, serial, price, cash, card,
	transfer, qr string) error {
	tx, err := p.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	var id int64
	if err := tx.QueryRow(ctx, `INSERT INTO sales(branch_location_id,cash_amount,card_amount,
 transfer_amount,qr_amount,customer_name,customer_phone,customer_document,total,created_by_account_id)
 VALUES(2,$1::numeric,$2::numeric,$3::numeric,$4::numeric,'Cliente','700-00000','V-123',$5::numeric,2) RETURNING id`,
		cash, card, transfer, qr, price).Scan(&id); err != nil {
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

// issueSaleWithCheque is one complete sale of variant 1 after 097 writes it, with the four
// amount columns the caller states.
func issueSaleWithCheque(ctx context.Context, p *pgxpool.Pool, serial, price, cash, card,
	transfer, cheque string) error {
	tx, err := p.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	var id int64
	if err := tx.QueryRow(ctx, `INSERT INTO sales(branch_location_id,cash_amount,card_amount,
 transfer_amount,cheque_amount,customer_name,customer_phone,customer_document,total,created_by_account_id)
 VALUES(2,$1::numeric,$2::numeric,$3::numeric,$4::numeric,'Cliente','700-00000','V-123',$5::numeric,2) RETURNING id`,
		cash, card, transfer, cheque, price).Scan(&id); err != nil {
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

// TestSaleChequeMigrationCarriesEveryValue proves S2 on a live database: a sale and a
// settlement recorded before 097 keep every amount under the new column, the old column and
// its checks are gone, the new sale vocabulary admits cheque and refuses every other method
// value, and the proposal of the settlement reports the cheque money of its period on its
// own.
func TestSaleChequeMigrationCarriesEveryValue(t *testing.T) {
	ctx, p := chequeSaleFixture(t)

	// The schema before the change has a QR sale, a cash-and-QR sale and a settlement that
	// already carries a qr_total.
	if err := issueSaleWithQR(ctx, p, "PRE-QR-1", "2500.00",
		"0.00", "0.00", "0.00", "2500.00"); err != nil {
		t.Fatalf("the pre-cheque QR sale must be admitted: %v", err)
	}
	if err := issueSaleWithQR(ctx, p, "PRE-QR-2", "1500.00",
		"1000.00", "0.00", "0.00", "500.00"); err != nil {
		t.Fatalf("the pre-cheque cash-and-QR sale must be admitted: %v", err)
	}
	var closing int64
	if err := p.QueryRow(ctx, `INSERT INTO branch_closings(branch_location_id,period_start,
 qr_total,opened_by_account_id) VALUES(2,now(),30.00,1) RETURNING id`).Scan(&closing); err != nil {
		t.Fatalf("the pre-cheque settlement must open: %v", err)
	}

	migration, err := migrations.Files.ReadFile(migration097)
	if err != nil {
		t.Fatal("the cheque payment migration must be embedded", err)
	}
	if _, err := p.Exec(ctx, string(migration)); err != nil {
		t.Fatalf("the cheque payment migration failed on a live database: %v", err)
	}

	// Every historic sale kept its money and its derived label now speaks cheque.
	var retiredColumn bool
	if err := p.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM information_schema.columns
 WHERE table_schema='public' AND table_name='sales' AND column_name='qr_amount')`).
		Scan(&retiredColumn); err != nil || retiredColumn {
		t.Fatalf("the retired qr_amount column must be gone: %v %v", retiredColumn, err)
	}
	for serial, want := range map[string]struct{ amount, label string }{
		"PRE-QR-1": {"2500.00", "cheque"},
		"PRE-QR-2": {"500.00", "mixed"},
	} {
		var amount, label string
		if err := p.QueryRow(ctx, `SELECT sale.cheque_amount::text,sale.payment_method
 FROM sales sale JOIN sale_units unit ON unit.sale_id=sale.id WHERE unit.serial_number=$1`, serial).
			Scan(&amount, &label); err != nil {
			t.Fatalf("the migrated sale %s could not be read: %v", serial, err)
		}
		if amount != want.amount || label != want.label {
			t.Fatalf("the migrated sale %s must keep %s and be %s, got %s/%s",
				serial, want.amount, want.label, amount, label)
		}
	}
	var chequeTotal string
	if err := p.QueryRow(ctx, `SELECT cheque_total::text FROM branch_closings WHERE id=$1`, closing).
		Scan(&chequeTotal); err != nil || chequeTotal != "30.00" {
		t.Fatalf("the existing settlement must carry qr_total into cheque_total: %q %v", chequeTotal, err)
	}
	if _, err := p.Exec(ctx, `SELECT qr_total FROM branch_closings LIMIT 1`); err == nil {
		t.Fatal("the retired qr_total column must be gone")
	}

	// The schema constraints speak cheque and no longer carry the retired name.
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
	if !constraints["sales_cheque_amount_bounded"] || !constraints["sales_payments_nonzero"] ||
		!constraints["sales_payments_total"] || !constraints["branch_closings_cheque_total_check"] {
		t.Fatalf("the cheque constraints are missing: %v", constraints)
	}
	for _, retired := range []string{"sales_qr_amount_bounded", "branch_closings_qr_total_check"} {
		if constraints[retired] {
			t.Fatalf("the retired constraint %s must be gone", retired)
		}
	}
	var chequeColumn bool
	if err := p.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM information_schema.columns
 WHERE table_schema='public' AND table_name='sales' AND column_name='cheque_amount')`).
		Scan(&chequeColumn); err != nil || !chequeColumn {
		t.Fatalf("sales.cheque_amount must exist: %v %v", chequeColumn, err)
	}

	// The settlement was opened before the change, so count its sheet before proposing it.
	if _, err := p.Exec(ctx, `UPDATE closing_count_lines SET counted_quantity=expected_quantity
 WHERE closing_id=$1`, closing); err != nil {
		t.Fatalf("the count sheet could not be counted: %v", err)
	}
	if _, err := p.Exec(ctx, `INSERT INTO closing_proposals(closing_id,round,proposed_payload,proposed_by_account_id)
 VALUES($1,1,'{"fund":"0.00"}'::jsonb,1)`, closing); err != nil {
		t.Fatalf("the proposal round could not be recorded: %v", err)
	}
	if _, err := p.Exec(ctx, `UPDATE branch_closings SET status='proposed',counted_cash=500.00,
 contributed_cash=0.00,closing_cash=0.00 WHERE id=$1`, closing); err != nil {
		t.Fatalf("the settlement could not be proposed: %v", err)
	}
	// The two migrated sales total 4000.00: 1000.00 in cash and 3000.00 by cheque; the
	// commission is 12.50% of 4000.00 = 500.00.
	var salesTotal, cashSales, cardTotal, transferTotal, offerCheque, commission string
	if err := p.QueryRow(ctx, `SELECT sales_total::text,cash_sales::text,card_total::text,
 transfer_total::text,cheque_total::text,commission_amount::text
 FROM branch_closings WHERE id=$1`, closing).Scan(&salesTotal, &cashSales, &cardTotal,
		&transferTotal, &offerCheque, &commission); err != nil {
		t.Fatalf("the offer could not be read: %v", err)
	}
	if salesTotal != "4000.00" || cashSales != "1000.00" || cardTotal != "0.00" ||
		transferTotal != "0.00" || offerCheque != "3000.00" || commission != "500.00" {
		t.Fatalf("the offer must report the migrated cheque money: %s/%s/%s/%s/%s/%s",
			salesTotal, cashSales, cardTotal, transferTotal, offerCheque, commission)
	}
	// The transition guard refuses rewriting the reported cheque total once proposed.
	_, err = p.Exec(ctx, `UPDATE branch_closings SET status='proposed',cheque_total=1.00 WHERE id=$1`, closing)
	if err == nil {
		t.Fatal("the immutability guard must refuse rewriting cheque_total")
	}
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) || pgErr.Code != "LC005" {
		t.Fatalf("the cheque total guard must refuse with LC005, got %v", err)
	}

	// Closing the period and selling into the next one exercises the new label and every
	// amount constraint.
	if _, err := p.Exec(ctx, `UPDATE closing_proposals SET decision='accepted',decided_by_account_id=2
 WHERE closing_id=$1 AND decision IS NULL`, closing); err != nil {
		t.Fatalf("the round could not be accepted: %v", err)
	}
	if _, err := p.Exec(ctx, `UPDATE branch_closings SET status='closed' WHERE id=$1`, closing); err != nil {
		t.Fatalf("the accepted round must close the settlement: %v", err)
	}
	for i, tc := range []struct {
		cash, card, transfer, cheque, label string
	}{
		{"0.00", "0.00", "0.00", "2000.00", "cheque"},
		{"1200.00", "0.00", "0.00", "800.00", "mixed"},
		{"0.00", "0.00", "300.00", "1700.00", "mixed"},
		{"0.00", "1000.00", "0.00", "1000.00", "mixed"},
		{"500.00", "300.00", "200.00", "1000.00", "mixed"},
		{"2000.00", "0.00", "0.00", "0.00", "cash"},
		{"0.00", "2000.00", "0.00", "0.00", "card"},
		{"0.00", "0.00", "2000.00", "0.00", "transfer"},
		{"0.00", "700.00", "1300.00", "0.00", "mixed"},
	} {
		serial := "CHEQUE-" + string(rune('A'+i))
		if err := issueSaleWithCheque(ctx, p, serial, "2000.00",
			tc.cash, tc.card, tc.transfer, tc.cheque); err != nil {
			t.Fatalf("%s must be admitted: %v", tc.label, err)
		}
		var label string
		if err := p.QueryRow(ctx, `SELECT sale.payment_method FROM sales sale
 JOIN sale_units unit ON unit.sale_id=sale.id WHERE unit.serial_number=$1`, serial).
			Scan(&label); err != nil {
			t.Fatalf("the label of %s could not be read: %v", serial, err)
		}
		if label != tc.label {
			t.Fatalf("the settlement %s/%s/%s/%s must derive %s, got %s",
				tc.cash, tc.card, tc.transfer, tc.cheque, tc.label, label)
		}
	}
	issued := countRows(t, ctx, p, "SELECT count(*) FROM sales")
	for _, tc := range []struct {
		name, cash, card, transfer, cheque string
		constraints                        []string
	}{
		{"cheque_below_total", "1000.00", "0.00", "0.00", "500.00",
			[]string{"sales_payments_total"}},
		{"cheque_above_total", "1000.00", "0.00", "0.00", "1500.00",
			[]string{"sales_payments_total"}},
		{"nothing_paid", "0.00", "0.00", "0.00", "0.00",
			[]string{"sales_payments_nonzero", "sales_payments_total"}},
		{"negative_cheque", "2001.00", "0.00", "0.00", "-1.00",
			[]string{"sales_cheque_amount_bounded"}},
		{"cheque_not_a_number", "2000.00", "0.00", "0.00", "NaN",
			[]string{"sales_cheque_amount_bounded", "sales_payments_total"}},
	} {
		_, err := p.Exec(ctx, `INSERT INTO sales(branch_location_id,cash_amount,card_amount,
 transfer_amount,cheque_amount,customer_name,customer_phone,customer_document,total,created_by_account_id)
 VALUES(2,$1::numeric,$2::numeric,$3::numeric,$4::numeric,'Cliente','700-00000','V-123',2000.00,2)`,
			tc.cash, tc.card, tc.transfer, tc.cheque)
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
	// The old label cannot be produced any more: no persisted sale carries it.
	if bad := countRows(t, ctx, p, "SELECT count(*) FROM sales WHERE payment_method='qr'"); bad != 0 {
		t.Fatalf("no sale may be labelled qr, got %d", bad)
	}
	t.Logf("097: cheque replaced QR everywhere and the offer reports the cheque money on its own")
}
