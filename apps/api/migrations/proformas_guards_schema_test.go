package migrations_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/testpg"
	"luson/api/migrations"
)

// proformaGuardsMigration is the version under test: the forward-only completion of the
// two quote guards, because 086 is applied and checksummed and is never rewritten.
const proformaGuardsMigration = "087_proforma_guards.sql"

// proformaGuardsPrefix provisions what the two guards need through this version: the three
// provisioned locations with their accounts and the price list the quotes are judged
// against (entry 1 priced in branches 2 and 3 at different prices, entry 2 only in branch
// 2), exactly the fixture of the document itself. No retired branch is needed here: neither
// guard reads the quoted branch's activity.
func proformaGuardsPrefix(t *testing.T) (context.Context, *pgxpool.Pool) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	t.Cleanup(cancel)
	p := testpg.Open(t)
	applyMigrationRange(t, ctx, p, 87)
	seedPrefixCatalog(t, ctx, p)
	if _, err := p.Exec(ctx, `INSERT INTO auth_accounts(location_id,username,password_hash)
 VALUES(1,'almacen','x'),(2,'sucursal_a','x'),(3,'sucursal_b','x')`); err != nil {
		t.Fatal("the proforma accounts could not be provisioned")
	}
	if _, err := p.Exec(ctx, `INSERT INTO branch_prices(branch_location_id,catalog_entry_id,min_price,suggested_price,updated_by_account_id) VALUES
 (2,1,2000.00,2500.00,1),(2,2,5000.00,6000.00,1),(3,1,1100.00,1300.00,1)`); err != nil {
		t.Fatal("the proforma price fixture failed")
	}
	return ctx, p
}

// proformaGuardsTotals reads one document's frozen total and the money of its lines from the
// database itself, so a guard is judged by what is stored and never by what a caller says.
func proformaGuardsTotals(t *testing.T, ctx context.Context, p *pgxpool.Pool, id int64) (total, lines string) {
	t.Helper()
	if err := p.QueryRow(ctx, `SELECT p.total::text,
  (SELECT coalesce(sum(l.subtotal),0)::text FROM proforma_lines l WHERE l.proforma_id=p.id)
  FROM proformas p WHERE p.id=$1`, id).Scan(&total, &lines); err != nil {
		t.Fatalf("the document totals could not be read: %v", err)
	}
	return total, lines
}

// TestProformaGuardsRefuseALineAddedToAnIssuedQuote proves the first hole of 086 is closed:
// a line inserted into an already-issued quote is admitted by the line trigger -- the entry
// is priced in the quoted branch -- and the commit is what refuses it, because the frozen
// total of the document is no longer the money of its lines. The document survives exactly
// as it was, so it stays readable and annullable, which is the damage the hole used to
// cause; and no same-money swap can change its lines either, because a line is never
// deleted.
func TestProformaGuardsRefuseALineAddedToAnIssuedQuote(t *testing.T) {
	ctx, p := proformaGuardsPrefix(t)
	id, number := oneLineProforma(t, ctx, p, 2, 2, 2, 200_000, 1)
	// The second line is a legitimate line of its own: entry 2 costs more than the floor of
	// the quoted branch, so only the money of the document can refuse it.
	err := proformaWrite(ctx, p, func(tx pgx.Tx) error {
		return proformaline(ctx, tx, id, 2, 2, 1, 500_000)
	})
	proformaRefusal(t, err, "LV122")
	// Nothing of the refused transaction survived: the document still holds one line and its
	// total is still the money of that line.
	if n := countRows(t, ctx, p, "SELECT count(*) FROM proforma_lines WHERE proforma_id="+itoa(id)); n != 1 {
		t.Fatalf("a refused line must leave no line behind, found %d", n)
	}
	total, lines := proformaGuardsTotals(t, ctx, p, id)
	if total != proformaMoney(200_000) || lines != total {
		t.Fatalf("the document must still add up: total=%s lines=%s", total, lines)
	}
	// The document of the advisory stays what it was: readable and annullable. A quote left
	// with a total that does not match its lines could do neither.
	var stored string
	if err := p.QueryRow(ctx, "SELECT number FROM proformas WHERE id=$1", id).Scan(&stored); err != nil || stored != number {
		t.Fatalf("the document must stay readable: %v/%s", err, stored)
	}
	if _, err := p.Exec(ctx, `UPDATE proformas SET status='voided',void_motive='Precio vencido',
 voided_at=now(),voided_by_account_id=2 WHERE id=$1`, id); err != nil {
		t.Fatalf("the document must stay annullable: %v", err)
	}
	// A swap is not a way around the rule either: the line that has to go is refused by the
	// guard of the line itself, and the document keeps its prices.
	second, _ := oneLineProforma(t, ctx, p, 2, 2, 2, 500_000, 1)
	err = proformaWrite(ctx, p, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "DELETE FROM proforma_lines WHERE proforma_id=$1", second); err != nil {
			return err
		}
		return proformaline(ctx, tx, second, 1, 1, 1, 500_000)
	})
	proformaRefusal(t, err, "LV142")
	if total, lines := proformaGuardsTotals(t, ctx, p, second); total != lines {
		t.Fatalf("the refused swap must leave the document adding up: total=%s lines=%s", total, lines)
	}
}

// TestProformaGuardsRefuseALineUpdatedOrDeletedOnAnIssuedQuote proves the line of a quote is
// frozen once issued: an update and a delete are both refused, and the document is untouched.
func TestProformaGuardsRefuseALineUpdatedOrDeletedOnAnIssuedQuote(t *testing.T) {
	ctx, p := proformaGuardsPrefix(t)
	id, _ := oneLineProforma(t, ctx, p, 2, 2, 2, 200_000, 1)
	_, err := p.Exec(ctx, "UPDATE proforma_lines SET quantity=2 WHERE proforma_id=$1", id)
	proformaRefusal(t, err, "LV143")
	_, err = p.Exec(ctx, "UPDATE proforma_lines SET subtotal=1.00 WHERE proforma_id=$1", id)
	proformaRefusal(t, err, "LV143")
	_, err = p.Exec(ctx, "DELETE FROM proforma_lines WHERE proforma_id=$1", id)
	proformaRefusal(t, err, "LV142")
	// The line is exactly what it was issued as, and the document still adds up.
	var quantity, unit, minimum, subtotal string
	if err := p.QueryRow(ctx, `SELECT quantity::text,unit_price::text,min_price::text,subtotal::text
  FROM proforma_lines WHERE proforma_id=$1`, id).Scan(&quantity, &unit, &minimum, &subtotal); err != nil {
		t.Fatalf("the refused line must survive: %v", err)
	}
	if quantity != "1" || unit != proformaMoney(200_000) || minimum != proformaMoney(200_000) ||
		subtotal != proformaMoney(200_000) {
		t.Fatalf("the refusals must leave the line untouched: %s/%s/%s/%s", quantity, unit, minimum, subtotal)
	}
	if total, lines := proformaGuardsTotals(t, ctx, p, id); total != lines {
		t.Fatalf("the document must still add up: total=%s lines=%s", total, lines)
	}
}

// TestProformaGuardsAdmitTheWellFormedDocument proves the guards hold from every direction
// without refusing the path that writes a document: a header and its lines in one
// transaction, with a total that is the money of those lines, commit and stay.
func TestProformaGuardsAdmitTheWellFormedDocument(t *testing.T) {
	ctx, p := proformaGuardsPrefix(t)
	var id int64
	var number string
	if err := proformaWrite(ctx, p, func(tx pgx.Tx) error {
		var err error
		id, number, err = proformaHeader(ctx, tx, 2, 2, 2, 15, 700_000)
		if err != nil {
			return err
		}
		if err := proformaline(ctx, tx, id, 1, 1, 1, 200_000); err != nil {
			return err
		}
		return proformaline(ctx, tx, id, 2, 2, 1, 500_000)
	}); err != nil {
		t.Fatalf("the well-formed document must commit: %v", err)
	}
	if number != "PF-2-000001" {
		t.Fatalf("the document keeps the series of its origin, got %s", number)
	}
	if total, lines := proformaGuardsTotals(t, ctx, p, id); total != proformaMoney(700_000) || lines != total {
		t.Fatalf("the admitted document must add up: total=%s lines=%s", total, lines)
	}
	if n := countRows(t, ctx, p, "SELECT count(*) FROM proforma_lines WHERE proforma_id="+itoa(id)); n != 2 {
		t.Fatalf("the admitted document must keep both lines, found %d", n)
	}
	// The deferred guard of the lines is a rule of the document, never of a moment: a second
	// document in another branch is admitted by the same rules.
	_, other := oneLineProforma(t, ctx, p, 3, 3, 3, 110_000, 2)
	if other != "PF-3-000001" {
		t.Fatalf("the other origin must issue its own series, got %s", other)
	}
}

// TestProformaGuardsPriceRaiseWaitsForTheQuote proves the second hole of 086 is closed: the
// floor is read FOR SHARE, so a concurrent price raise waits for the quote that read it
// instead of committing underneath, and the raise that finally lands is the floor the next
// line is judged against -- never a line stored under a floor its own transaction did not see.
func TestProformaGuardsPriceRaiseWaitsForTheQuote(t *testing.T) {
	ctx, p := proformaGuardsPrefix(t)
	quote, err := p.Begin(ctx)
	if err != nil {
		t.Fatal("the quote transaction could not be opened")
	}
	defer func() { _ = quote.Rollback(context.WithoutCancel(ctx)) }()
	id, _, err := proformaHeader(ctx, quote, 2, 2, 2, 15, 200_000)
	if err != nil {
		t.Fatal("the quote header could not be written")
	}
	// The line insert reads the quoted branch's floor and holds it for the rest of the
	// transaction.
	if err := proformaline(ctx, quote, id, 1, 1, 1, 200_000); err != nil {
		t.Fatalf("the line must read the quoted branch's floor: %v", err)
	}
	// A concurrent raise cannot proceed: the bounded lock wait expires instead of storing a
	// new floor under a quote that read the old one. 55P03 is PostgreSQL's own "could not
	// obtain lock", which is the evidence that the row is held FOR SHARE.
	raise, err := p.Begin(ctx)
	if err != nil {
		t.Fatal("the price transaction could not be opened")
	}
	defer func() { _ = raise.Rollback(context.WithoutCancel(ctx)) }()
	if _, err := raise.Exec(ctx, "SET LOCAL lock_timeout='250ms'"); err != nil {
		t.Fatal("the lock budget could not be set")
	}
	_, err = raise.Exec(ctx, `UPDATE branch_prices SET min_price=2600.00,suggested_price=3000.00
 WHERE branch_location_id=2 AND catalog_entry_id=1`)
	proformaRefusal(t, err, "55P03")
	// The quote commits with the floor it read, and then the raise goes through.
	if err := raise.Rollback(context.WithoutCancel(ctx)); err != nil {
		t.Fatalf("the refused price transaction must roll back: %v", err)
	}
	if err := quote.Commit(ctx); err != nil {
		t.Fatalf("the quote must commit once the raise gave up: %v", err)
	}
	if _, err := p.Exec(ctx, `UPDATE branch_prices SET min_price=2600.00,suggested_price=3000.00
 WHERE branch_location_id=2 AND catalog_entry_id=1`); err != nil {
		t.Fatalf("the raise must commit once the quote is done: %v", err)
	}
	// The frozen line keeps the floor it was judged against...
	var frozen string
	if err := p.QueryRow(ctx, "SELECT min_price::text FROM proforma_lines WHERE proforma_id=$1", id).Scan(&frozen); err != nil {
		t.Fatal("the frozen floor could not be read")
	}
	if frozen != proformaMoney(200_000) {
		t.Fatalf("the line keeps the floor it read, got %s", frozen)
	}
	// ...and the new floor judges every line written after it: the price of the quote just
	// committed is no longer admissible.
	err = proformaWrite(ctx, p, func(tx pgx.Tx) error {
		fresh, _, err := proformaHeader(ctx, tx, 2, 2, 2, 15, 200_000)
		if err != nil {
			return err
		}
		return proformaline(ctx, tx, fresh, 1, 1, 1, 200_000)
	})
	refused := proformaRefusal(t, err, "LV114")
	if refused.Detail != "1" {
		t.Fatalf("the refusal must name the quoted entry, got %q", refused.Detail)
	}
	// The price the raise established is the one that is now admissible.
	if _, number := oneLineProforma(t, ctx, p, 2, 2, 2, 260_000, 1); number != "PF-2-000002" {
		t.Fatalf("the new floor must admit the new price, got %s", number)
	}
}

// TestProformaGuardsMigrationStructure reads the version as PostgreSQL receives it and
// asserts the shape these two guards own: the completed line function with its share lock,
// the deferred money rule of the lines, and the refusals 086 already named. It also proves
// the fix did not travel into the applied version.
func TestProformaGuardsMigrationStructure(t *testing.T) {
	b, err := migrations.Files.ReadFile(proformaGuardsMigration)
	if err != nil {
		t.Fatalf("%s must be embedded: %v", proformaGuardsMigration, err)
	}
	// Comments are dropped first: the header explains the holes on purpose.
	sql := statements(string(b))
	for _, required := range []string{
		// The floor is read with the share lock it deserves.
		"CREATE OR REPLACE FUNCTION apply_proforma_line()",
		"SELECT min_price INTO branch_min FROM branch_prices",
		"FOR SHARE;",
		// The refusals of the line are restated, never dropped.
		"ERRCODE='LV111'",
		"ERRCODE='LV112'",
		"ERRCODE='LV113'",
		"ERRCODE='LV114'",
		"ERRCODE='LV115'",
		"NEW.min_price := branch_min;",
		"NEW.subtotal := line_money;",
		// The money of the document is judged from the side that changed, at commit.
		"CREATE FUNCTION require_proforma_lines_total()",
		"SELECT total INTO header_total FROM proformas WHERE id=document_id",
		"IF lines_total IS DISTINCT FROM header_total THEN",
		"ERRCODE='LV122'",
		"CREATE CONSTRAINT TRIGGER require_proforma_lines_total",
		"AFTER INSERT OR UPDATE OR DELETE ON proforma_lines",
		"DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_proforma_lines_total();",
	} {
		if !strings.Contains(sql, required) {
			t.Errorf("the guard migration must state %s", required)
		}
	}
	// The version is forward-only and touches no row: a guard is never a data rewrite.
	for _, forbidden := range []string{
		"ALTER TABLE", "DROP ", "INSERT INTO proformas", "UPDATE proformas", "DELETE FROM proformas",
		"INSERT INTO proforma_lines", "UPDATE proforma_lines", "DELETE FROM proforma_lines",
		"UPDATE branch_prices", "INSERT INTO branch_prices", "inventory_balances",
		"branch_cash_movements", "branch_fund_movements", "branch_closings",
	} {
		if strings.Contains(sql, forbidden) {
			t.Errorf("the guard migration must be additive and move nothing: found %s", forbidden)
		}
	}
	// The applied version still states exactly what it always stated: the guard lives here,
	// not in a file that some database already ran.
	applied, err := migrations.Files.ReadFile(proformaMigration)
	if err != nil {
		t.Fatalf("%s must be embedded: %v", proformaMigration, err)
	}
	appliedSQL := statements(string(applied))
	if !strings.Contains(appliedSQL, "SELECT min_price INTO branch_min FROM branch_prices") {
		t.Error("086 must keep the floor read it was applied with")
	}
	if strings.Contains(appliedSQL, "FOR SHARE") {
		t.Error("086 is applied and checksummed: the share lock belongs to 087")
	}
	if strings.Contains(appliedSQL, "require_proforma_lines_total") {
		t.Error("086 is applied and checksummed: the line money guard belongs to 087")
	}
}
