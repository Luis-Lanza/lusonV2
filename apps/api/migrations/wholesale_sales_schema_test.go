package migrations_test

import (
	"context"
	"errors"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/testpg"
	"luson/api/migrations"
)

// The wholesale sale is a document of its own (S1): it names a registered business (S6), it
// carries its own number in the warehouse's own series (S9), it decrements the warehouse's
// stock in its own transaction (S8), it keeps a frozen copy of the warehouse's price (S3) and
// it is cancelled once with a motive that gives the stock back (S14). Nothing below ever
// writes sales, sale_lines, sale_units, a branch's cash, a closing or the ledger (S12).

// TestWholesaleSaleStructure reads the version as PostgreSQL receives it and asserts the
// shape of the document: the fixed warehouse location, the own series, the deferred total,
// the frozen price of each line and the single cancellation (S3, S8, S9, S13, S16).
func TestWholesaleSaleStructure(t *testing.T) {
	b, err := migrations.Files.ReadFile(wholesaleSaleMigration)
	if err != nil {
		t.Fatal("the wholesale sale migration must be embedded", err)
	}
	sql := statements(string(b))
	for _, required := range []string{
		"CREATE TABLE wholesale_sales",
		// S1 written as a rule instead of a promise: the document is the warehouse's.
		"location_id smallint NOT NULL DEFAULT 1 REFERENCES locations(id) CHECK (location_id = 1)",
		// S9: the series is the warehouse's own, allocated from the sale's own history.
		"location_sequence bigint NOT NULL DEFAULT 0 CHECK (location_sequence BETWEEN 1 AND 999999)",
		"number text NOT NULL DEFAULT '' CHECK (number ~ '^VM-[1-9][0-9]{0,4}-[0-9]{6}$')",
		// S6: the header names a registered business and never a hand-typed recipient.
		"business_id bigint NOT NULL REFERENCES businesses(id)",
		// S16: money stays numeric(12,2) with its own bound check.
		"total numeric(12,2) NOT NULL DEFAULT 0 CHECK (total > 0 AND total <> 'NaN'::numeric)",
		"collected_at_issue numeric(12,2) NOT NULL DEFAULT 0",
		"CHECK (collected_at_issue >= 0 AND collected_at_issue <> 'NaN'::numeric)",
		"CONSTRAINT wholesale_sales_collected_at_issue CHECK (collected_at_issue <= total)",
		"issued_by_account_id integer NOT NULL REFERENCES auth_accounts(id)",
		"issued_at timestamptz NOT NULL DEFAULT now()",
		// S14: born issued, at most once cancelled, never a half-written state.
		"status text NOT NULL DEFAULT 'issued' CHECK (status IN ('issued','cancelled'))",
		"cancelled_at timestamptz",
		"cancellation_motive text NOT NULL DEFAULT ''",
		"CONSTRAINT wholesale_sales_cancellation_shape CHECK (",
		"UNIQUE (location_id, location_sequence)",
		"UNIQUE (number)",
		// The series is allocated under the warehouse's own row lock, exactly like
		// admit_proforma() allocates a quote's, and the account is the row's own authority.
		"CREATE FUNCTION admit_wholesale_sale() RETURNS trigger LANGUAGE plpgsql AS $$",
		"SELECT deleted_at IS NULL INTO active FROM locations WHERE id=NEW.location_id FOR UPDATE;",
		"OR owner_location IS DISTINCT FROM NEW.location_id THEN",
		"SELECT retired_at INTO business_retired FROM businesses WHERE id=NEW.business_id FOR SHARE;",
		"SELECT coalesce(max(sale.location_sequence),0)+1 INTO next_sequence",
		"NEW.number := 'VM-' || NEW.location_id::text || '-' || lpad(next_sequence::text,6,'0');",
		"NEW.issued_at := now();",
		// S13: a line is a quantity of one variant. No unit table, no serial, no warranty.
		"CREATE TABLE wholesale_sale_lines",
		"quantity bigint NOT NULL CHECK (quantity BETWEEN 1 AND 1000000)",
		"unit_price numeric(12,2) NOT NULL CHECK (unit_price > 0 AND unit_price <> 'NaN'::numeric)",
		"subtotal numeric(12,2) NOT NULL CHECK (subtotal > 0 AND subtotal <> 'NaN'::numeric)",
		"PRIMARY KEY (sale_id, variant_id)",
		// S3: the price is copied from the wholesale price and frozen; a stated price is refused.
		"CREATE FUNCTION apply_wholesale_sale_line() RETURNS trigger LANGUAGE plpgsql AS $$",
		"NEW.unit_price := stored_price;",
		"NEW.subtotal := line_money;",
		// S8: the stock falls under the balance row lock, never below zero, never below
		// reserved, and reserved is never written.
		"WHERE location_id=header.location_id AND variant_id=NEW.variant_id FOR UPDATE;",
		"UPDATE inventory_balances SET existing=total::bigint",
		// S9/S16: the total is the money of the lines, judged at commit, from both sides.
		"CREATE FUNCTION require_wholesale_sale_total() RETURNS trigger LANGUAGE plpgsql AS $$",
		"CREATE CONSTRAINT TRIGGER require_wholesale_sale_total AFTER INSERT ON wholesale_sales",
		"DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_wholesale_sale_total();",
		"AFTER INSERT OR UPDATE OR DELETE ON wholesale_sale_lines",
		// S10/S16: one place derives the money, so the API and the guards read the same row.
		"CREATE VIEW wholesale_sale_balances AS",
		"::numeric(12,2) AS collected",
		"::numeric(12,2) AS balance",
		"CREATE VIEW business_balances AS",
		"WHERE sale_balance.status <> 'cancelled'",
		// S14: the cancellation states its motive and its moment once, returns the stock of
		// the warehouse and is refused once a collection exists (S14, L7).
		"CREATE FUNCTION cancel_wholesale_sale() RETURNS trigger LANGUAGE plpgsql AS $$",
		"NEW.cancellation_motive := btrim(NEW.cancellation_motive);",
		"NEW.cancelled_at := now();",
		"SELECT count(*) INTO issued_collections FROM wholesale_collections WHERE sale_id=OLD.id;",
		"UPDATE inventory_balances SET existing=existing+line.quantity",
		"CREATE TRIGGER cancel_wholesale_sale BEFORE UPDATE ON wholesale_sales",
		// Immutability, in the style the repository already uses, including TRUNCATE.
		"CREATE TRIGGER protect_wholesale_sales BEFORE DELETE ON wholesale_sales",
		"CREATE TRIGGER protect_wholesale_sales_truncate BEFORE TRUNCATE ON wholesale_sales",
		"CREATE TRIGGER protect_wholesale_sale_lines BEFORE UPDATE OR DELETE ON wholesale_sale_lines",
		"CREATE TRIGGER protect_wholesale_sale_lines_truncate BEFORE TRUNCATE ON wholesale_sale_lines",
	} {
		if !strings.Contains(sql, required) {
			t.Errorf("the wholesale sale migration is incomplete: missing %s", required)
		}
	}
	// Exactly the four tables of the document: the registry, the header, the lines and the
	// collections. No unit table, no serial column, no warranty column, no second balance.
	if count := strings.Count(sql, "CREATE TABLE "); count != 4 {
		t.Fatalf("the document owns four tables and no per-piece table, got %d", count)
	}
	// S1, S12 and S13 in the negative: this document shares no screen, no guard and no money
	// with the point of sale, it writes no branch table and it states no warranty.
	for _, forbidden := range []string{
		"INSERT INTO sales", "INSERT INTO sale_lines", "INSERT INTO sale_units",
		"ALTER TABLE sales", "ALTER TABLE sale_lines", "REFERENCES sales",
		"INSERT INTO inventory_balances",
		"branch_cash_movements", "branch_fund_movements", "branch_closings", "closing_",
		"ledger", "warranty", "serial_number", "CREATE TABLE wholesale_sale_units",
		"double precision", "float",
	} {
		if strings.Contains(sql, forbidden) {
			t.Errorf("the wholesale sale must never touch %s", forbidden)
		}
	}
	// The vertical states exactly its own codes: one code per cause, no number reused.
	used := map[string]bool{}
	for _, match := range lmCode.FindAllStringSubmatch(sql, -1) {
		used[match[1]] = true
	}
	declared := []string{
		"LM011", "LM012", "LM013", "LM014", "LM015",
		"LM020", "LM021", "LM022", "LM023", "LM024", "LM025",
		"LM026", "LM027", "LM028", "LM029", "LM030", "LM031", "LM032", "LM033", "LM034", "LM035",
		"LM040", "LM041", "LM042", "LM043", "LM044", "LM045", "LM046",
		"LM050", "LM051", "LM052", "LM053",
	}
	got := make([]string, 0, len(used))
	for code := range used {
		got = append(got, code)
	}
	sort.Strings(got)
	if strings.Join(got, ",") != strings.Join(declared, ",") {
		t.Fatalf("the document states exactly its own LM codes, got %v", got)
	}
}

// TestWholesaleSaleOnALiveDatabase proves the sale as a document on a real database: its own
// series, the frozen wholesale price, the derived subtotal, the deferred total, the warehouse
// stock it decrements and the refusals that write nothing at all (S3, S4, S5, S6, S8, S9, S13).
func TestWholesaleSaleOnALiveDatabase(t *testing.T) {
	ctx, p := wholesaleFixture(t)
	business := wholesaleBusiness(t, ctx, p, "Distribuidora Andina")

	// The first document of the warehouse: one number, allocated by the database, and two
	// lines that copy the battery's wholesale amount (S3, S9).
	sale, number := wholesaleIssue(t, ctx, p, business, 28_800_000, 10_000_000,
		[2]int64{1, 2}, [2]int64{2, 1})
	if number != "VM-1-000001" {
		t.Fatalf("the first wholesale sale of the warehouse is VM-1-000001, got %s", number)
	}
	var (
		sequence    int64
		location    int16
		storedTotal string
		collected   string
		issued      time.Time
		status      string
	)
	if err := p.QueryRow(ctx, `SELECT location_sequence,location_id,total::text,
 collected_at_issue::text,issued_at,status FROM wholesale_sales WHERE id=$1`, sale).
		Scan(&sequence, &location, &storedTotal, &collected, &issued, &status); err != nil {
		t.Fatalf("the issued sale could not be read: %v", err)
	}
	if sequence != 1 || location != 1 {
		t.Fatalf("the document is the warehouse's first, got %d at location %d", sequence, location)
	}
	if storedTotal != "288000.00" || collected != "100000.00" {
		t.Fatalf("the document states its total and what was collected, got %s/%s",
			storedTotal, collected)
	}
	if status != "issued" || issued.IsZero() {
		t.Fatalf("a sale is born issued at its own moment, got %s:%v", status, issued)
	}
	// The lines copied the amount the catalogue holds and derived their own subtotal.
	var linesTotal string
	if err := p.QueryRow(ctx, `SELECT string_agg(variant_id::text||':'||quantity::text||':'||
 unit_price::text||':'||subtotal::text,',' ORDER BY variant_id) FROM wholesale_sale_lines
 WHERE sale_id=$1`, sale).Scan(&linesTotal); err != nil {
		t.Fatalf("the lines of the sale could not be read: %v", err)
	}
	if linesTotal != "1:2:96000.00:192000.00,2:1:96000.00:96000.00" {
		t.Fatalf("a line copies the wholesale price and derives its subtotal, got %s", linesTotal)
	}

	// S8: the warehouse's stock fell by exactly what was sold, and the reservation it did not
	// touch is still there.
	if existing, reserved := wholesaleStockOf(t, ctx, p, 1, 1); existing != 8 || reserved != 2 {
		t.Fatalf("variant 1 must fall to 8 and keep its reservation, got %d/%d", existing, reserved)
	}
	if existing, reserved := wholesaleStockOf(t, ctx, p, 1, 2); existing != 3 || reserved != 0 {
		t.Fatalf("variant 2 must fall to 3 and keep no reservation, got %d/%d", existing, reserved)
	}

	// S9: the second document takes the next number of the same series, never the first one.
	if _, second := wholesaleIssue(t, ctx, p, business, 9_600_000, 0, [2]int64{1, 1}); second != "VM-1-000002" {
		t.Fatalf("the series of the warehouse continues, got %s", second)
	}

	// S3: there is no way to write a sale's price by hand. A stated unit price, or a stated
	// subtotal, is refused and moves no stock (the whole transaction rolls back).
	before := wholesaleStock(t, ctx, p)
	sales := countRows(t, ctx, p, `SELECT count(*) FROM wholesale_sales`)
	err := wholesaleWrite(ctx, p, func(tx pgx.Tx) error {
		id, _, err := wholesaleHeader(ctx, tx, business, 9_600_000, 0, 1)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `INSERT INTO wholesale_sale_lines(sale_id,variant_id,quantity,unit_price)
 VALUES($1,1,1,1.00)`, id)
		return err
	})
	wholesaleRefusal(t, err, "LM042")
	err = wholesaleWrite(ctx, p, func(tx pgx.Tx) error {
		id, _, err := wholesaleHeader(ctx, tx, business, 9_600_000, 0, 1)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `INSERT INTO wholesale_sale_lines(sale_id,variant_id,quantity,subtotal)
 VALUES($1,1,1,1.00)`, id)
		return err
	})
	wholesaleRefusal(t, err, "LM042")
	if got := wholesaleStock(t, ctx, p); got != before {
		t.Fatalf("a line that states its own price moves no stock: %s became %s", before, got)
	}
	if got := countRows(t, ctx, p, `SELECT count(*) FROM wholesale_sales`); got != sales {
		t.Fatalf("a line that states its own price writes no document: %d became %d", sales, got)
	}

	// S3: a later catalogue change never rewrites an issued sale.
	if _, err := p.Exec(ctx, `UPDATE wholesale_prices SET price=150000.00,updated_at=now()
 WHERE catalog_entry_id=1`); err != nil {
		t.Fatalf("the warehouse must be able to change its price: %v", err)
	}
	var frozen string
	if err := p.QueryRow(ctx, `SELECT unit_price::text FROM wholesale_sale_lines
 WHERE sale_id=$1 AND variant_id=1`, sale).Scan(&frozen); err != nil {
		t.Fatalf("the frozen price could not be read: %v", err)
	}
	if frozen != "96000.00" {
		t.Fatalf("an issued sale keeps the price it was issued with, got %s", frozen)
	}
	// ...and the next document is issued with the amount that is live when it is written.
	fresh, _ := wholesaleIssue(t, ctx, p, business, 15_000_000, 0, [2]int64{1, 1})
	var freshPrice string
	if err := p.QueryRow(ctx, `SELECT unit_price::text FROM wholesale_sale_lines WHERE sale_id=$1`,
		fresh).Scan(&freshPrice); err != nil {
		t.Fatalf("the price of the new sale could not be read: %v", err)
	}
	if freshPrice != "150000.00" {
		t.Fatalf("a new sale copies the live wholesale price, got %s", freshPrice)
	}

	// S8: the document is judged at commit, so a total that is not the money of its lines
	// writes no header, no line and no stock movement.
	before = wholesaleStock(t, ctx, p)
	sales = countRows(t, ctx, p, `SELECT count(*) FROM wholesale_sales`)
	err = wholesaleWrite(ctx, p, func(tx pgx.Tx) error {
		id, _, err := wholesaleHeader(ctx, tx, business, 28_800_001, 0, 1)
		if err != nil {
			return err
		}
		return wholesaleLine(ctx, tx, id, 1, 1)
	})
	wholesaleRefusal(t, err, "LM027")
	// A document with no line is not a sale either.
	err = wholesaleWrite(ctx, p, func(tx pgx.Tx) error {
		_, _, err := wholesaleHeader(ctx, tx, business, 9_600_000, 0, 1)
		return err
	})
	wholesaleRefusal(t, err, "LM026")
	if got := countRows(t, ctx, p, `SELECT count(*) FROM wholesale_sales`); got != sales {
		t.Fatalf("a refused document writes no header: %d became %d", sales, got)
	}
	if got := wholesaleStock(t, ctx, p); got != before {
		t.Fatalf("a refused document moves no stock: %s became %s", before, got)
	}

	// S6: the header names a registered business, never a hand-typed recipient, and a retired
	// business is refused naming its id.
	_, err = p.Exec(ctx, `INSERT INTO wholesale_sales(business_id,total,collected_at_issue,
 issued_by_account_id) VALUES(999999,96000.00,0,1)`)
	if refusal := wholesaleRefusal(t, err, "LM023"); refusal.Detail != "999999" {
		t.Fatalf("the refusal names the missing business, got %q", refusal.Detail)
	}
	retired := wholesaleBusiness(t, ctx, p, "Casa Vieja")
	if _, err := p.Exec(ctx, `UPDATE businesses SET retired_at=now(),retired_by_account_id=1
 WHERE id=$1`, retired); err != nil {
		t.Fatalf("the retired business fixture failed: %v", err)
	}
	_, err = p.Exec(ctx, `INSERT INTO wholesale_sales(business_id,total,collected_at_issue,
 issued_by_account_id) VALUES($1,96000.00,0,1)`, retired)
	if refusal := wholesaleRefusal(t, err, "LM024"); refusal.Detail != itoa(retired) {
		t.Fatalf("the refusal names the retired business, got %q", refusal.Detail)
	}
	// A sale on a branch account is refused, and the document is the warehouse's (S1).
	_, err = p.Exec(ctx, `INSERT INTO wholesale_sales(business_id,total,collected_at_issue,
 issued_by_account_id) VALUES($1,96000.00,0,2)`, business)
	wholesaleRefusal(t, err, "LM022")
	// The warehouse location is written as a rule, not implied: another location is refused.
	_, err = p.Exec(ctx, `INSERT INTO wholesale_sales(location_id,business_id,total,
 collected_at_issue,issued_by_account_id) VALUES(2,$1,96000.00,0,2)`, business)
	requireRowViolation(t, err)
	// What was collected at issue never exceeds the document.
	_, err = p.Exec(ctx, `INSERT INTO wholesale_sales(business_id,total,collected_at_issue,
 issued_by_account_id) VALUES($1,96000.00,96000.01,1)`, business)
	requireRowViolation(t, err)

	// S5: only a battery is sold wholesale, and a battery without a wholesale price is not
	// sellable at all (S4).
	product := wholesaleProductVariant(t, ctx, p)
	before = wholesaleStock(t, ctx, p)
	err = wholesaleWrite(ctx, p, func(tx pgx.Tx) error {
		id, _, err := wholesaleHeader(ctx, tx, business, 500, 0, 1)
		if err != nil {
			return err
		}
		return wholesaleLine(ctx, tx, id, product, 1)
	})
	wholesaleRefusal(t, err, "LM043")
	err = wholesaleWrite(ctx, p, func(tx pgx.Tx) error {
		id, _, err := wholesaleHeader(ctx, tx, business, 9_600_000, 0, 1)
		if err != nil {
			return err
		}
		return wholesaleLine(ctx, tx, id, 3, 1)
	})
	wholesaleRefusal(t, err, "LM044")
	if got := wholesaleStock(t, ctx, p); got != before {
		t.Fatalf("a line that names no sellable battery moves no stock: %s became %s", before, got)
	}
	// A quantity is a positive number of batteries, and a document cannot state the money of
	// a line beyond the contract.
	err = wholesaleWrite(ctx, p, func(tx pgx.Tx) error {
		id, _, err := wholesaleHeader(ctx, tx, business, 9_600_000, 0, 1)
		if err != nil {
			return err
		}
		return wholesaleLine(ctx, tx, id, 1, 0)
	})
	requireRowViolation(t, err)
	err = wholesaleWrite(ctx, p, func(tx pgx.Tx) error {
		id, _, err := wholesaleHeader(ctx, tx, business, 9_600_000, 0, 1)
		if err != nil {
			return err
		}
		return wholesaleLine(ctx, tx, id, 1, 1_000_000)
	})
	wholesaleRefusal(t, err, "LM028")

	// S8: selling more than the warehouse holds writes no header, no line and no stock change,
	// and it is refused with the cause the product already publishes as insufficient_stock.
	before = wholesaleStock(t, ctx, p)
	sales = countRows(t, ctx, p, `SELECT count(*) FROM wholesale_sales`)
	lines := countRows(t, ctx, p, `SELECT count(*) FROM wholesale_sale_lines`)
	err = wholesaleWrite(ctx, p, func(tx pgx.Tx) error {
		id, _, err := wholesaleHeader(ctx, tx, business, 86_400_000, 0, 1)
		if err != nil {
			return err
		}
		return wholesaleLine(ctx, tx, id, 2, 9)
	})
	wholesaleRefusal(t, err, "LM045")
	if got := countRows(t, ctx, p, `SELECT count(*) FROM wholesale_sales`); got != sales {
		t.Fatalf("a refused sale writes no header: %d became %d", sales, got)
	}
	if got := countRows(t, ctx, p, `SELECT count(*) FROM wholesale_sale_lines`); got != lines {
		t.Fatalf("a refused sale writes no line: %d became %d", lines, got)
	}
	if got := wholesaleStock(t, ctx, p); got != before {
		t.Fatalf("a refused sale moves no stock: %s became %s", before, got)
	}

	// S3, S9 and S13: the document is immutable. Its header only accepts the cancellation
	// below, its lines are frozen forever and nothing is ever deleted.
	_, err = p.Exec(ctx, `UPDATE wholesale_sales SET total=1.00 WHERE id=$1`, sale)
	wholesaleRefusal(t, err, "LM029")
	_, err = p.Exec(ctx, `UPDATE wholesale_sales SET number='VM-1-000099' WHERE id=$1`, sale)
	wholesaleRefusal(t, err, "LM029")
	_, err = p.Exec(ctx, `UPDATE wholesale_sale_lines SET quantity=1 WHERE sale_id=$1`, sale)
	wholesaleRefusal(t, err, "LM046")
	_, err = p.Exec(ctx, `UPDATE wholesale_sale_lines SET unit_price=1.00 WHERE sale_id=$1`, sale)
	wholesaleRefusal(t, err, "LM046")
	_, err = p.Exec(ctx, `DELETE FROM wholesale_sale_lines WHERE sale_id=$1`, sale)
	wholesaleRefusal(t, err, "LM046")
	_, err = p.Exec(ctx, `DELETE FROM wholesale_sales WHERE id=$1`, sale)
	wholesaleRefusal(t, err, "LM035")
	// The whole table is refused as well: this guard or one of the children of the document
	// answers, and either way no issued sale disappears.
	if _, err := p.Exec(ctx, `TRUNCATE wholesale_sales CASCADE`); err == nil {
		t.Fatal("an issued wholesale sale is never truncated, not even whole")
	}
	_, err = p.Exec(ctx, `TRUNCATE wholesale_sale_lines`)
	wholesaleRefusal(t, err, "LM046")
	// The document is still there, whole, with the lines it was issued with.
	if got := countRows(t, ctx, p, `SELECT count(*) FROM wholesale_sale_lines WHERE sale_id=`+
		itoa(sale)); got != 2 {
		t.Fatalf("an issued sale keeps its lines, got %d", got)
	}
}

// TestWholesaleSaleCannotOversellOnALiveDatabase proves S8 under contention: while one sale
// holds the warehouse's stock, a second sale of the same variant cannot take the row, and
// once it is written it is refused by the balance guard -- never oversold. The lock is
// demonstrated the way the neighbouring tests demonstrate theirs: a bounded lock wait that
// expires with PostgreSQL's own 55P03.
func TestWholesaleSaleCannotOversellOnALiveDatabase(t *testing.T) {
	ctx, p := wholesaleFixture(t)
	business := wholesaleBusiness(t, ctx, p, "Distribuidora Andina")

	first, err := p.Begin(ctx)
	if err != nil {
		t.Fatal("the first sale transaction could not be opened")
	}
	defer func() { _ = first.Rollback(context.WithoutCancel(ctx)) }()
	id, number, err := wholesaleHeader(ctx, first, business, 19_200_000, 0, 1)
	if err != nil {
		t.Fatalf("the first sale header could not be written: %v", err)
	}
	if number != "VM-1-000001" {
		t.Fatalf("the first sale of the warehouse is VM-1-000001, got %s", number)
	}
	// The line reads the balance row under its lock and leaves the warehouse with 8 of the 10
	// batteries it held, for the rest of this transaction.
	if err := wholesaleLine(ctx, first, id, 1, 2); err != nil {
		t.Fatalf("the first sale line must be applied: %v", err)
	}
	// A concurrent sale cannot proceed: its own header waits on the warehouse's series lock,
	// so two documents of this vertical are never placed at the same time.
	second, err := p.Begin(ctx)
	if err != nil {
		t.Fatal("the second sale transaction could not be opened")
	}
	defer func() { _ = second.Rollback(context.WithoutCancel(ctx)) }()
	if _, err := second.Exec(ctx, `SET LOCAL lock_timeout='250ms'`); err != nil {
		t.Fatal("the lock budget could not be set")
	}
	_, _, err = wholesaleHeader(ctx, second, business, 9_600_000, 0, 1)
	wholesaleRefusal(t, err, "55P03")
	if err := second.Rollback(context.WithoutCancel(ctx)); err != nil {
		t.Fatalf("the refused transaction must roll back: %v", err)
	}
	if err := first.Commit(ctx); err != nil {
		t.Fatalf("the first sale must commit once the second gave up: %v", err)
	}

	// The warehouse now holds 8. A sale of 9 is refused by the balance guard, and it writes
	// nothing at all.
	before := wholesaleStock(t, ctx, p)
	sales := countRows(t, ctx, p, `SELECT count(*) FROM wholesale_sales`)
	err = wholesaleWrite(ctx, p, func(tx pgx.Tx) error {
		sale, _, err := wholesaleHeader(ctx, tx, business, 86_400_000, 0, 1)
		if err != nil {
			return err
		}
		return wholesaleLine(ctx, tx, sale, 1, 9)
	})
	wholesaleRefusal(t, err, "LM045")
	if got := countRows(t, ctx, p, `SELECT count(*) FROM wholesale_sales`); got != sales {
		t.Fatalf("the refused sale leaves one document, got %d", got)
	}
	if got := wholesaleStock(t, ctx, p); got != before {
		t.Fatalf("the refused sale moves no stock: %s became %s", before, got)
	}
	if existing, reserved := wholesaleStockOf(t, ctx, p, 1, 1); existing != 8 || reserved != 2 {
		t.Fatalf("the warehouse keeps what it has, got %d/%d", existing, reserved)
	}
}

// TestWholesaleCancellationOnALiveDatabase proves S14: the cancellation states its motive and
// its moment once, the stock of the warehouse comes back without touching reserved, the
// document keeps its rows and its number, and a second cancellation is refused.
func TestWholesaleCancellationOnALiveDatabase(t *testing.T) {
	ctx, p := wholesaleFixture(t)
	business := wholesaleBusiness(t, ctx, p, "Distribuidora Andina")
	stock := wholesaleStock(t, ctx, p)
	sale, number := wholesaleIssue(t, ctx, p, business, 9_600_000, 0, [2]int64{1, 1})
	if existing, _ := wholesaleStockOf(t, ctx, p, 1, 1); existing != 9 {
		t.Fatalf("the sale decremented the warehouse, got %d", existing)
	}

	// The motive is stored trimmed and the moment is the database's own clock.
	before := time.Now().Add(-time.Second)
	if _, err := p.Exec(ctx, `UPDATE wholesale_sales SET status='cancelled',
 cancellation_motive='  Cliente desiste de la compra  ' WHERE id=$1`, sale); err != nil {
		t.Fatalf("the cancellation must be admitted: %v", err)
	}
	var status, motive, keptNumber string
	var cancelledAt time.Time
	if err := p.QueryRow(ctx, `SELECT status,cancellation_motive,number,cancelled_at
 FROM wholesale_sales WHERE id=$1`, sale).Scan(&status, &motive, &keptNumber, &cancelledAt); err != nil {
		t.Fatalf("the cancelled sale could not be read: %v", err)
	}
	if status != "cancelled" || motive != "Cliente desiste de la compra" {
		t.Fatalf("a cancelled sale states its motive, got %s:%q", status, motive)
	}
	if keptNumber != number {
		t.Fatalf("a cancelled sale keeps its number, got %s want %s", keptNumber, number)
	}
	if cancelledAt.Before(before) {
		t.Fatalf("the moment of a cancellation is the database's, got %v", cancelledAt)
	}
	// The stock of the warehouse came back whole, reservation included, and the document kept
	// its line.
	if got := wholesaleStock(t, ctx, p); got != stock {
		t.Fatalf("a cancellation returns the stock of the warehouse: %s became %s", stock, got)
	}
	if got := countRows(t, ctx, p, `SELECT count(*) FROM wholesale_sale_lines WHERE sale_id=`+
		itoa(sale)); got != 1 {
		t.Fatalf("a cancelled sale keeps its lines, got %d", got)
	}
	// A cancelled sale is cancelled once, and it accepts no other transition.
	_, err := p.Exec(ctx, `UPDATE wholesale_sales SET status='cancelled',
 cancellation_motive='Otra vez' WHERE id=$1`, sale)
	wholesaleRefusal(t, err, "LM030")
	_, err = p.Exec(ctx, `UPDATE wholesale_sales SET cancellation_motive='Otra cosa' WHERE id=$1`, sale)
	wholesaleRefusal(t, err, "LM030")
	_, err = p.Exec(ctx, `UPDATE wholesale_sales SET status='cancelled',cancellation_motive='' WHERE id=$1`,
		sale)
	wholesaleRefusal(t, err, "LM030")

	// A live sale is cancelled with a motive and by the transition only.
	other, _ := wholesaleIssue(t, ctx, p, business, 9_600_000, 0, [2]int64{1, 1})
	stock = wholesaleStock(t, ctx, p)
	_, err = p.Exec(ctx, `UPDATE wholesale_sales SET status='cancelled',cancellation_motive='   '
 WHERE id=$1`, other)
	wholesaleRefusal(t, err, "LM032")
	_, err = p.Exec(ctx, `UPDATE wholesale_sales SET cancellation_motive='Error de carga' WHERE id=$1`,
		other)
	wholesaleRefusal(t, err, "LM031")
	if got := wholesaleStock(t, ctx, p); got != stock {
		t.Fatalf("a refused cancellation moves no stock: %s became %s", stock, got)
	}
	// A cancelled document receives no line: what was sold is what the paper says.
	if _, err := p.Exec(ctx, `UPDATE wholesale_sales SET status='cancelled',
 cancellation_motive='Error de carga' WHERE id=$1`, other); err != nil {
		t.Fatalf("the second cancellation must be admitted: %v", err)
	}
	_, err = p.Exec(ctx, `INSERT INTO wholesale_sale_lines(sale_id,variant_id,quantity)
 VALUES($1,1,1)`, other)
	wholesaleRefusal(t, err, "LM041")

	// S14 in the books: a cancelled sale is not debt, so the business owes nothing even though
	// the document keeps its total.
	if got := wholesaleBusinessBalance(t, ctx, p, business); got != "0.00" {
		t.Fatalf("a cancelled sale leaves no debt, got %s", got)
	}
}

// wholesaleIssue writes one document the way the store does: the header first, then its lines,
// and the commit that judges the whole document. The total is stated by the test because the
// API derives it from the money of the lines, and the database verifies exactly that (S16).
func wholesaleIssue(t *testing.T, ctx context.Context, p *pgxpool.Pool, business, totalCents,
	collectedCents int64, lines ...[2]int64) (int64, string) {
	t.Helper()
	var id int64
	var number string
	err := wholesaleWrite(ctx, p, func(tx pgx.Tx) error {
		var err error
		id, number, err = wholesaleHeader(ctx, tx, business, totalCents, collectedCents, 1)
		if err != nil {
			return err
		}
		for _, line := range lines {
			if err := wholesaleLine(ctx, tx, id, int32(line[0]), line[1]); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatalf("the wholesale sale must be issued: %v", err)
	}
	return id, number
}

// wholesaleWrite runs one writing transaction the way the store issues a document, so a
// refusal rolls back everything the document wrote.
func wholesaleWrite(ctx context.Context, p *pgxpool.Pool, write func(pgx.Tx) error) error {
	tx, err := p.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(context.WithoutCancel(ctx)) }()
	if err := write(tx); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// wholesaleHeader writes one header and answers the identity and the number the database
// allocated. The number, the sequence and the moment are omitted on purpose: they are never a
// caller's value (S9).
func wholesaleHeader(ctx context.Context, tx pgx.Tx, business, totalCents, collectedCents,
	account int64) (int64, string, error) {
	var id int64
	var number string
	err := tx.QueryRow(ctx, `INSERT INTO wholesale_sales(business_id,total,collected_at_issue,
 issued_by_account_id) VALUES($1,$2::numeric,$3::numeric,$4) RETURNING id,number`,
		business, wholesaleMoney(totalCents), wholesaleMoney(collectedCents), account).Scan(&id, &number)
	return id, number, err
}

// wholesaleLine writes one line, leaving the price, the subtotal and the stock to the trigger.
func wholesaleLine(ctx context.Context, tx pgx.Tx, sale int64, variant int32, quantity int64) error {
	_, err := tx.Exec(ctx, `INSERT INTO wholesale_sale_lines(sale_id,variant_id,quantity)
 VALUES($1,$2,$3)`, sale, variant, quantity)
	return err
}

// wholesaleMoney renders integer cents as the canonical amount a numeric(12,2) column holds.
// The tests state their amounts in cents because integer cents are the arithmetic of the
// domain (S16).
func wholesaleMoney(cents int64) string {
	return strconv.FormatInt(cents/100, 10) + "." +
		string([]byte{byte('0' + cents/10%10), byte('0' + cents%10)})
}

// wholesaleRefusal proves one refusal of the document and nothing else: the SQLSTATE is the
// only evidence that the intended guard answered, so a sibling cause can never pass for it.
func wholesaleRefusal(t *testing.T, err error, code string) *pgconn.PgError {
	t.Helper()
	var pg *pgconn.PgError
	if !errors.As(err, &pg) {
		t.Fatalf("expected the refusal %s, got %v", code, err)
	}
	if pg.Code != code {
		t.Fatalf("expected the refusal %s, got %s: %v", code, pg.Code, err)
	}
	return pg
}

// wholesaleFixture is the established fixture of this vertical: an isolated PostgreSQL
// database with every embedded version applied, the prefix catalogue, one product of the
// other kind, one account per location, the warehouse stock the sale decrements, the branch
// price of the same battery and the wholesale price the sale copies.
func wholesaleFixture(t *testing.T) (context.Context, *pgxpool.Pool) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	t.Cleanup(cancel)
	p := testpg.Open(t)
	applyMigrationRange(t, ctx, p, 89)
	seedPrefixCatalog(t, ctx, p)
	if _, err := p.Exec(ctx, `INSERT INTO auth_accounts(location_id,username,password_hash)
 VALUES(1,'almacen','x'),(2,'sucursal_a','x'),(3,'sucursal_b','x')`); err != nil {
		t.Fatal("the accounts could not be provisioned")
	}
	// One product of the other kind, with the polarity-less variant 055 gives it: what is sold
	// wholesale is a battery and nothing else (S5).
	if _, err := p.Exec(ctx, `INSERT INTO catalog_entries(kind,name) VALUES('other','Agua acidulada')`); err != nil {
		t.Fatalf("the product fixture failed: %v", err)
	}
	if _, err := p.Exec(ctx, `INSERT INTO catalog_variants(catalog_entry_id)
 SELECT id FROM catalog_entries WHERE kind='other'`); err != nil {
		t.Fatalf("the product variant fixture failed: %v", err)
	}
	// The warehouse holds the stock its own sales decrement, and variant 1 carries a
	// reservation the sale must never write (S8).
	if _, err := p.Exec(ctx, `INSERT INTO inventory_balances(location_id,variant_id,existing,reserved)
 VALUES(1,1,10,2),(1,2,4,0)`); err != nil {
		t.Fatalf("the warehouse stock could not be provisioned: %v", err)
	}
	// The branch price of the same battery, so the tests can prove the matrix never carries the
	// wholesale amount (S2).
	if _, err := p.Exec(ctx, `INSERT INTO branch_prices(branch_location_id,catalog_entry_id,min_price,
 suggested_price,updated_by_account_id) VALUES(2,1,2000.00,2500.00,1)`); err != nil {
		t.Fatal("the branch price fixture failed")
	}
	// The wholesale price of the first battery: the second one has none and is therefore not
	// sellable wholesale (S4).
	if _, err := p.Exec(ctx, `INSERT INTO wholesale_prices(catalog_entry_id,price,
 updated_by_account_id) VALUES(1,96000.00,1)`); err != nil {
		t.Fatal("the wholesale price fixture failed")
	}
	return ctx, p
}

// wholesaleBusiness creates one record of the registry and answers its identity.
func wholesaleBusiness(t *testing.T, ctx context.Context, p *pgxpool.Pool, name string) int64 {
	t.Helper()
	var id int64
	if err := p.QueryRow(ctx, `INSERT INTO businesses(name,phone,document,address,
 created_by_account_id) VALUES($1,'700-12345','CI-654321','Av. América 123',1) RETURNING id`,
		name).Scan(&id); err != nil {
		t.Fatalf("the business %q could not be created: %v", name, err)
	}
	return id
}

// wholesaleProductEntry answers the catalogue entry of the other kind, the one that is never
// sold wholesale.
func wholesaleProductEntry(t *testing.T, ctx context.Context, p *pgxpool.Pool) int32 {
	t.Helper()
	var entry int32
	if err := p.QueryRow(ctx, `SELECT id FROM catalog_entries WHERE kind='other'`).Scan(&entry); err != nil {
		t.Fatalf("the product entry could not be read: %v", err)
	}
	return entry
}

// wholesaleProductVariant answers the variant of the other kind, the one a wholesale line may
// never name.
func wholesaleProductVariant(t *testing.T, ctx context.Context, p *pgxpool.Pool) int32 {
	t.Helper()
	var variant int32
	if err := p.QueryRow(ctx, `SELECT variant.id FROM catalog_variants variant
 JOIN catalog_entries entry ON entry.id=variant.catalog_entry_id WHERE entry.kind='other'`).
		Scan(&variant); err != nil {
		t.Fatalf("the product variant could not be read: %v", err)
	}
	return variant
}

// wholesaleBusinessBalance reads the one place the business's debt is derived from, exactly as
// the API reads it (S7, S10).
func wholesaleBusinessBalance(t *testing.T, ctx context.Context, p *pgxpool.Pool, business int64) string {
	t.Helper()
	var balance string
	if err := p.QueryRow(ctx, `SELECT balance::text FROM business_balances WHERE business_id=$1`,
		business).Scan(&balance); err != nil {
		t.Fatalf("the balance of business %d could not be read: %v", business, err)
	}
	return balance
}

// wholesaleStockOf reads one cell of the balance matrix the sale decrements (S8).
func wholesaleStockOf(t *testing.T, ctx context.Context, p *pgxpool.Pool, location int16,
	variant int32) (int64, int64) {
	t.Helper()
	var existing, reserved int64
	if err := p.QueryRow(ctx, `SELECT existing,reserved FROM inventory_balances
 WHERE location_id=$1 AND variant_id=$2`, location, variant).Scan(&existing, &reserved); err != nil {
		t.Fatalf("the balance of %d/%d could not be read: %v", location, variant, err)
	}
	return existing, reserved
}

// wholesaleStock reads the whole matrix as text, so a refused document can prove it moved
// nothing at all.
func wholesaleStock(t *testing.T, ctx context.Context, p *pgxpool.Pool) string {
	t.Helper()
	rows, err := p.Query(ctx, `SELECT location_id,variant_id,existing,reserved
 FROM inventory_balances ORDER BY location_id,variant_id`)
	if err != nil {
		t.Fatalf("the stock matrix could not be read: %v", err)
	}
	defer rows.Close()
	matrix := []string{}
	for rows.Next() {
		var location int16
		var variant int32
		var existing, reserved int64
		if err := rows.Scan(&location, &variant, &existing, &reserved); err != nil {
			t.Fatalf("the stock matrix could not be read: %v", err)
		}
		matrix = append(matrix, itoa(int64(location))+":"+itoa(int64(variant))+":"+
			itoa(existing)+":"+itoa(reserved))
	}
	if rows.Err() != nil {
		t.Fatalf("the stock matrix could not be read: %v", rows.Err())
	}
	return strings.Join(matrix, ",")
}
