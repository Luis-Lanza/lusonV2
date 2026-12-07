package migrations_test

import (
	"context"
	"errors"
	"regexp"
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

// proformaMigration is the version under test. The number is the next free one after the
// highest version already applied: a quote document owns a new table pair, so it is a new
// version and never an edit of an applied one.
const proformaMigration = "086_proformas.sql"

// The quote document is the paper of this vertical: it names products and prices and it
// moves nothing. Every test below is stated against a real database, because the rules
// this unit owns -- the origin's own numbering, the quoted branch's floor, the frozen
// prices, the single admitted transition and the prohibition of deletion -- are the
// database's, not the caller's.
//
// proformaPrefix provisions what every test needs: the admitted prefix through this
// version, the three provisioned locations with their accounts, the price list the quotes
// are judged against (entry 1 priced in branches 2 and 3 at different prices, entry 2 only
// in branch 2) and one retired branch, which is a branch whose prices may never be quoted.
func proformaPrefix(t *testing.T) (context.Context, *pgxpool.Pool) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	t.Cleanup(cancel)
	p := testpg.Open(t)
	applyMigrationRange(t, ctx, p, 86)
	seedPrefixCatalog(t, ctx, p)
	if _, err := p.Exec(ctx, `INSERT INTO auth_accounts(location_id,username,password_hash)
 VALUES(1,'almacen','x'),(2,'sucursal_a','x'),(3,'sucursal_b','x')`); err != nil {
		t.Fatal("the proforma accounts could not be provisioned")
	}
	if _, err := p.Exec(ctx, `INSERT INTO branch_prices(branch_location_id,catalog_entry_id,min_price,suggested_price,updated_by_account_id) VALUES
 (2,1,2000.00,2500.00,1),(2,2,5000.00,6000.00,1),(3,1,1100.00,1300.00,1)`); err != nil {
		t.Fatal("the proforma price fixture failed")
	}
	// One retired branch, created the way this installation creates one: the founding writes
	// the branch and its zero inventory, and then the branch is retired by its soft delete.
	if _, err := p.Exec(ctx, `INSERT INTO initialization_metadata(id,source_sha256,fixture_sha256,stock_origin)
 VALUES(1,'proforma-source','proforma-fixture','fictional-local-trial-v1')`); err != nil {
		t.Fatal("the initialization fixture failed")
	}
	var retired int16
	if err := p.QueryRow(ctx, `SELECT create_branch_funded('Sucursal Retirada','0.00','0.00',1)`).Scan(&retired); err != nil {
		t.Fatal("the retired branch fixture failed")
	}
	if _, err := p.Exec(ctx, `UPDATE locations SET deleted_at=now() WHERE id=$1`, retired); err != nil {
		t.Fatal("the retired branch could not be retired")
	}
	return ctx, p
}

// proformaWrite runs one writing transaction the way the store writes a document: the
// header first, then its lines, and the commit that judges the whole document. A refused
// statement rolls the entire document back, so nothing of a refused quote survives.
func proformaWrite(ctx context.Context, p *pgxpool.Pool, write func(pgx.Tx) error) error {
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

// proformaHeader writes one header and answers the identity and the number the database
// allocated. Every column the database owns is omitted on purpose: the number, the
// sequence, the issue time and the expiry are never a caller's value.
func proformaHeader(ctx context.Context, tx pgx.Tx, origin, quoted int16, account int64,
	days int, totalCents int64) (int64, string, error) {
	var id int64
	var number string
	err := tx.QueryRow(ctx, `INSERT INTO proformas(origin_location_id,quoted_branch_location_id,valid_days,
  customer_name,total,created_by_account_id) VALUES($1,$2,$3,'Cliente',$4::numeric,$5) RETURNING id,number`,
		origin, quoted, int16(days), proformaMoney(totalCents), account).Scan(&id, &number)
	return id, number, err
}

// proformaMoney renders integer cents as the canonical amount the money columns hold. The
// tests state their amounts in cents because that is the arithmetic of the domain; the
// document stores numeric(12,2), exactly like a sale.
func proformaMoney(cents int64) string {
	return strconv.FormatInt(cents/100, 10) + "." + string([]byte{byte('0' + cents/10%10), byte('0' + cents%10)})
}

// proformaline writes one line, leaving the frozen minimum and the subtotal to the
// database.
func proformaline(ctx context.Context, tx pgx.Tx, id int64, ordinal int, entry int32,
	quantity, unitCents int64) error {
	_, err := tx.Exec(ctx, `INSERT INTO proforma_lines(proforma_id,ordinal,catalog_entry_id,quantity,unit_price)
 VALUES($1,$2,$3,$4,$5::numeric)`, id, int16(ordinal), entry, quantity, proformaMoney(unitCents))
	return err
}

// oneLineProforma writes the smallest admitted document: one header and one line at the
// price the quoted branch holds for entry 1.
func oneLineProforma(t *testing.T, ctx context.Context, p *pgxpool.Pool, origin, quoted int16,
	account int64, unitCents, quantity int64) (int64, string) {
	t.Helper()
	var id int64
	var number string
	total := unitCents * quantity
	if err := proformaWrite(ctx, p, func(tx pgx.Tx) error {
		var err error
		id, number, err = proformaHeader(ctx, tx, origin, quoted, account, 15, total)
		if err != nil {
			return err
		}
		return proformaline(ctx, tx, id, 1, 1, quantity, unitCents)
	}); err != nil {
		t.Fatalf("the admitted proforma failed: %v", err)
	}
	return id, number
}

// proformaRefusal proves one refusal of the database and nothing else: the SQLSTATE is
// the only evidence that the intended guard answered, and a refusal that named an entry
// must name the one the test wrote.
func proformaRefusal(t *testing.T, err error, code string) *pgconn.PgError {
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

// TestProformaNumberingIsPerOrigin proves S13: the series belongs to the origin, the two
// branches and the warehouse never share a number, and a quote number is never written in
// the shape of a sale number.
func TestProformaNumberingIsPerOrigin(t *testing.T) {
	ctx, p := proformaPrefix(t)
	_, branchA := oneLineProforma(t, ctx, p, 2, 2, 2, 200_000, 1)
	_, branchB := oneLineProforma(t, ctx, p, 3, 3, 3, 110_000, 1)
	_, warehouse := oneLineProforma(t, ctx, p, 1, 2, 1, 200_000, 1)
	_, again := oneLineProforma(t, ctx, p, 2, 2, 2, 200_000, 1)
	for _, want := range []struct{ name, got, expected string }{
		{"branch 2", branchA, "PF-2-000001"},
		{"branch 3", branchB, "PF-3-000001"},
		{"warehouse", warehouse, "PF-1-000001"},
		{"the second quote of branch 2", again, "PF-2-000002"},
	} {
		if want.got != want.expected {
			t.Fatalf("%s must be numbered %s, got %s", want.name, want.expected, want.got)
		}
	}
	numberShape := regexp.MustCompile(`^PF-[0-9]+-[0-9]{6}$`)
	// A sale's warranty number is <branch>-<digits>: no quote number may ever match it.
	saleShape := regexp.MustCompile(`^[0-9]+-[0-9]{6,}$`)
	for _, number := range []string{branchA, branchB, warehouse, again} {
		if !numberShape.MatchString(number) {
			t.Fatalf("a quote number must be PF-<origin>-<six digits>, got %s", number)
		}
		if saleShape.MatchString(number) {
			t.Fatalf("a quote number must never be readable as a sale number: %s", number)
		}
	}
	// The sequence is the origin's own: two documents of one origin, one of each other.
	rows, err := p.Query(ctx, "SELECT origin_location_id,count(*),max(origin_sequence) FROM proformas GROUP BY origin_location_id ORDER BY origin_location_id")
	if err != nil {
		t.Fatal("the allocated numbers could not be read")
	}
	defer rows.Close()
	got := make([]string, 0, 3)
	for rows.Next() {
		var origin, count, highest int64
		if rows.Scan(&origin, &count, &highest) != nil {
			t.Fatal("the allocated numbers could not be read")
		}
		got = append(got, itoa(origin)+":"+itoa(count)+":"+itoa(highest))
	}
	if strings.Join(got, ",") != "1:1:1,2:2:2,3:1:1" {
		t.Fatalf("every origin must own its series, got %v", got)
	}
	t.Logf("086 numbering: %s %s %s %s", branchA, branchB, warehouse, again)
}

// TestProformaLineFloorIsTheQuotedBranches proves S8 and S7: the floor and the subtotal
// are the database's, resolved from the quoted branch's own price row and frozen with the
// line, so a caller that states its own minimum, subtotal or price under the floor is
// refused or overwritten.
func TestProformaLineFloorIsTheQuotedBranches(t *testing.T) {
	ctx, p := proformaPrefix(t)
	// One cent under the quoted branch's floor: refused, and nothing of the document is
	// left behind.
	err := proformaWrite(ctx, p, func(tx pgx.Tx) error {
		id, _, err := proformaHeader(ctx, tx, 2, 2, 2, 15, 199_999)
		if err != nil {
			return err
		}
		return proformaline(ctx, tx, id, 1, 1, 1, 199_999)
	})
	refused := proformaRefusal(t, err, "LV114")
	if refused.Detail != "1" {
		t.Fatalf("the refusal must name the quoted entry, got %q", refused.Detail)
	}
	if n := countRows(t, ctx, p, "SELECT count(*) FROM proformas"); n != 0 {
		t.Fatalf("a refused quote must write no document, found %d", n)
	}
	if n := countRows(t, ctx, p, "SELECT count(*) FROM proforma_lines"); n != 0 {
		t.Fatalf("a refused quote must write no line, found %d", n)
	}
	// The frozen minimum and the subtotal are never the caller's: a stated minimum of one
	// cent and a stated subtotal of one cent are overwritten from the quoted branch's pair
	// and from the quantity.
	if err := proformaWrite(ctx, p, func(tx pgx.Tx) error {
		id, _, err := proformaHeader(ctx, tx, 2, 2, 2, 15, 600_000)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `INSERT INTO proforma_lines(proforma_id,ordinal,catalog_entry_id,quantity,
  unit_price,min_price,subtotal) VALUES($1,1,1,3,2000.00,1.00,1.00)`, id)
		return err
	}); err != nil {
		t.Fatalf("the admitted line failed: %v", err)
	}
	var minimum, subtotal string
	if err := p.QueryRow(ctx, "SELECT min_price::text,subtotal::text FROM proforma_lines").Scan(&minimum, &subtotal); err != nil {
		t.Fatal("the frozen line could not be read")
	}
	if minimum != proformaMoney(200_000) || subtotal != proformaMoney(600_000) {
		t.Fatalf("the line must freeze the branch minimum and derive its subtotal: %s/%s", minimum, subtotal)
	}
	// The same battery in another branch freezes that branch's own pair, and a line
	// exactly at the floor is admitted.
	_, number := oneLineProforma(t, ctx, p, 3, 3, 3, 110_000, 1)
	var frozen string
	if err := p.QueryRow(ctx, "SELECT l.min_price::text FROM proforma_lines l JOIN proformas p ON p.id=l.proforma_id WHERE p.number=$1",
		number).Scan(&frozen); err != nil {
		t.Fatal("the frozen floor of the other branch could not be read")
	}
	if frozen != proformaMoney(110_000) {
		t.Fatalf("the floor must be the quoted branch's, got %s", frozen)
	}
	// The money of a line stays inside numeric(12,2): the product of a line is compared
	// before it could overflow the column, so the refusal is this contract's own.
	err = proformaWrite(ctx, p, func(tx pgx.Tx) error {
		id, _, err := proformaHeader(ctx, tx, 2, 2, 2, 15, 100_000)
		if err != nil {
			return err
		}
		return proformaline(ctx, tx, id, 1, 1, 2, 999_999_999_999)
	})
	proformaRefusal(t, err, "LV115")
	t.Logf("086 floor: branch 2 freezes %s, branch 3 freezes %s", proformaMoney(200_000), proformaMoney(110_000))
}

// TestProformaRefusesAnEntryWithoutAPriceInTheQuotedBranch proves the other side of S8:
// an entry the quoted branch holds no price for has no real list price, so it cannot be
// quoted at all.
func TestProformaRefusesAnEntryWithoutAPriceInTheQuotedBranch(t *testing.T) {
	ctx, p := proformaPrefix(t)
	err := proformaWrite(ctx, p, func(tx pgx.Tx) error {
		id, _, err := proformaHeader(ctx, tx, 3, 3, 3, 15, 500_000)
		if err != nil {
			return err
		}
		return proformaline(ctx, tx, id, 1, 2, 1, 500_000)
	})
	refused := proformaRefusal(t, err, "LV113")
	if refused.Detail != "2" {
		t.Fatalf("the refusal must name the entry, got %q", refused.Detail)
	}
	if n := countRows(t, ctx, p, "SELECT count(*) FROM proformas"); n != 0 {
		t.Fatalf("a refused quote must write no document, found %d", n)
	}
	if n := countRows(t, ctx, p, "SELECT count(*) FROM proforma_lines"); n != 0 {
		t.Fatalf("a refused quote must write no line, found %d", n)
	}
}

// TestProformaIsImmutableAndVoidedOnce proves S7 and S14 at the database: an issued quote
// keeps its prices, its client and its money, its lines are frozen, the only admitted
// transition is issued to voided, a quote is annulled once, and neither the document nor
// its lines can ever be deleted.
func TestProformaIsImmutableAndVoidedOnce(t *testing.T) {
	ctx, p := proformaPrefix(t)
	id, number := oneLineProforma(t, ctx, p, 2, 2, 2, 200_000, 1)
	// Every commercial column of an issued quote is refused, one by one.
	for _, query := range []string{
		"UPDATE proformas SET total=1.00 WHERE id=$1",
		"UPDATE proformas SET customer_name='Otro' WHERE id=$1",
		"UPDATE proformas SET customer_phone='999' WHERE id=$1",
		"UPDATE proformas SET quoted_branch_location_id=3 WHERE id=$1",
		"UPDATE proformas SET valid_days=30 WHERE id=$1",
		"UPDATE proformas SET number=number||'0' WHERE id=$1",
		"UPDATE proformas SET issued_at=issued_at+interval '1 hour' WHERE id=$1",
	} {
		_, err := p.Exec(ctx, query, id)
		proformaRefusal(t, err, "LV131")
	}
	// A frozen line is refused, and so is any deletion of it.
	for _, query := range []string{
		"UPDATE proforma_lines SET unit_price=1.00 WHERE proforma_id=$1",
		"UPDATE proforma_lines SET quantity=2 WHERE proforma_id=$1",
		"UPDATE proforma_lines SET min_price=1.00 WHERE proforma_id=$1",
	} {
		_, err := p.Exec(ctx, query, id)
		proformaRefusal(t, err, "LV143")
	}
	_, err := p.Exec(ctx, "DELETE FROM proforma_lines WHERE proforma_id=$1", id)
	proformaRefusal(t, err, "LV142")
	_, err = p.Exec(ctx, "DELETE FROM proformas WHERE id=$1", id)
	proformaRefusal(t, err, "LV141")
	_, err = p.Exec(ctx, "TRUNCATE proforma_lines")
	proformaRefusal(t, err, "LV142")
	// The header is referenced by its own lines, so PostgreSQL needs the cascade to reach the
	// table at all: what refuses the truncation is still the guard of this document (LV141).
	_, err = p.Exec(ctx, "TRUNCATE proformas CASCADE")
	proformaRefusal(t, err, "LV141")
	// Only one transition is admitted: a no-op is not one, and an annulment without its
	// motive, its actor and its time is not one either.
	_, err = p.Exec(ctx, "UPDATE proformas SET status='issued' WHERE id=$1", id)
	proformaRefusal(t, err, "LV133")
	_, err = p.Exec(ctx, "UPDATE proformas SET status='voided' WHERE id=$1", id)
	proformaRefusal(t, err, "LV134")
	// The admitted transition, once.
	if _, err := p.Exec(ctx, `UPDATE proformas SET status='voided',void_motive='Error de digitación',
 void_note='el cliente pidió otro producto',voided_at=now(),voided_by_account_id=2 WHERE id=$1`, id); err != nil {
		t.Fatalf("the admitted annulment must be accepted: %v", err)
	}
	_, err = p.Exec(ctx, `UPDATE proformas SET status='voided',void_motive='Otra vez',voided_at=now(),
 voided_by_account_id=2 WHERE id=$1`, id)
	proformaRefusal(t, err, "LV132")
	_, err = p.Exec(ctx, "UPDATE proformas SET void_note='tarde' WHERE id=$1", id)
	proformaRefusal(t, err, "LV132")
	// A no-op update of an annulled quote is still the second annulment.
	_, err = p.Exec(ctx, "UPDATE proformas SET status='voided' WHERE id=$1", id)
	proformaRefusal(t, err, "LV132")
	// No new line may join an annulled quote.
	err = proformaWrite(ctx, p, func(tx pgx.Tx) error {
		return proformaline(ctx, tx, id, 2, 2, 1, 500_000)
	})
	proformaRefusal(t, err, "LV112")
	// The document is exactly what it was, plus its annulment.
	var status, stored, motive, total string
	var lines int64
	if err := p.QueryRow(ctx, `SELECT p.status,p.number,p.void_motive,p.total::text,
  (SELECT count(*) FROM proforma_lines l WHERE l.proforma_id=p.id) FROM proformas p WHERE p.id=$1`,
		id).Scan(&status, &stored, &motive, &total, &lines); err != nil {
		t.Fatal("the annulled quote could not be read")
	}
	if status != "voided" || stored != number || motive != "Error de digitación" ||
		total != proformaMoney(200_000) || lines != 1 {
		t.Fatalf("the refusals must leave the document untouched: %s/%s/%s/%s/%d", status, stored, motive, total, lines)
	}
}

// TestProformaVoidKeepsTheDocument proves S14: an annulled quote stays visible with its
// motive, its actor and its lines, and it never disappears from the table.
func TestProformaVoidKeepsTheDocument(t *testing.T) {
	ctx, p := proformaPrefix(t)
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
		t.Fatalf("the two-line quote must be issued: %v", err)
	}
	if _, err := p.Exec(ctx, `UPDATE proformas SET status='voided',void_motive='Precio vencido',
 void_note='el cliente compró en otra sucursal',voided_at=now(),voided_by_account_id=2 WHERE id=$1`, id); err != nil {
		t.Fatalf("the annulment must be accepted: %v", err)
	}
	var status, motive, note, stored, total string
	var actor int64
	var voidedAt *time.Time
	if err := p.QueryRow(ctx, `SELECT status,void_motive,void_note,venue.number,voided_by_account_id,voided_at,total::text
  FROM proformas venue WHERE venue.id=$1`, id).Scan(&status, &motive, &note, &stored, &actor, &voidedAt, &total); err != nil {
		t.Fatalf("the annulled quote must stay readable: %v", err)
	}
	if status != "voided" || motive != "Precio vencido" || note != "el cliente compró en otra sucursal" ||
		stored != number || actor != 2 || voidedAt == nil || total != proformaMoney(700_000) {
		t.Fatalf("the annulment must be recorded on the surviving document: %s/%s/%s/%s/%d/%v/%s",
			status, motive, note, stored, actor, voidedAt, total)
	}
	// Its lines are still there, with the prices they were issued at.
	rows, err := p.Query(ctx, `SELECT ordinal,catalog_entry_id,unit_price::text,min_price::text,subtotal::text
  FROM proforma_lines WHERE proforma_id=$1 ORDER BY ordinal`, id)
	if err != nil {
		t.Fatal("the lines of an annulled quote must stay readable")
	}
	defer rows.Close()
	got := make([]string, 0, 2)
	for rows.Next() {
		var ordinal, entry int64
		var unit, minimum, subtotal string
		if rows.Scan(&ordinal, &entry, &unit, &minimum, &subtotal) != nil {
			t.Fatal("the lines of an annulled quote must stay readable")
		}
		got = append(got, itoa(ordinal)+":"+itoa(entry)+":"+unit+":"+minimum+":"+subtotal)
	}
	want := "1:1:" + proformaMoney(200_000) + ":" + proformaMoney(200_000) + ":" + proformaMoney(200_000) +
		",2:2:" + proformaMoney(500_000) + ":" + proformaMoney(500_000) + ":" + proformaMoney(500_000)
	if strings.Join(got, ",") != want {
		t.Fatalf("the lines must keep their frozen prices: %v", got)
	}
	if n := countRows(t, ctx, p, "SELECT count(*) FROM proformas"); n != 1 {
		t.Fatalf("the annulled quote must survive, found %d rows", n)
	}
}

// TestProformaWritesNoOtherTable proves S4 and S11 where they can be proven: a quote, and
// the annulment of a quote, leave the sale document, the stock, the price list, the
// purchases, the cash, the fund ledger, the closings, the warranty cases and the realtime
// revisions byte identical. The evidence is the whole content of every one of those
// tables before and after, so a single written row would be visible.
func TestProformaWritesNoOtherTable(t *testing.T) {
	ctx, p := proformaPrefix(t)
	// A real sale first, so the stock and the money tables this quote must never touch
	// hold rows and a phantom decrement or a phantom ledger entry would change the digest.
	seedBranchStock(t, ctx, p, 50, 1)
	if err := proformaWrite(ctx, p, func(tx pgx.Tx) error {
		var sale int64
		if err := tx.QueryRow(ctx, `INSERT INTO sales(branch_location_id,cash_amount,card_amount,transfer_amount,
  customer_name,customer_phone,customer_document,total,created_by_account_id)
 VALUES(2,2000.00,0.00,0.00,'Cliente','70012345','CI-123',2000.00,2) RETURNING id`).Scan(&sale); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO sale_lines(sale_id,variant_id,quantity,unit_price)
 VALUES($1,1,1,2000.00)`, sale); err != nil {
			return err
		}
		// A battery line carries one unit per sold piece, and the unit carries the serial the
		// seller read at the counter.
		_, err := tx.Exec(ctx, `INSERT INTO sale_units(sale_id,variant_id,unit_ordinal,serial_number,warranty_months)
 VALUES($1,1,1,'PROFORMA-NEIGHBOUR-1',6)`, sale)
		return err
	}); err != nil {
		t.Fatalf("the sale fixture failed: %v", err)
	}
	before := proformaTableDigests(t, ctx, p)
	id, _ := oneLineProforma(t, ctx, p, 2, 2, 2, 200_000, 2)
	if _, err := p.Exec(ctx, `UPDATE proformas SET status='voided',void_motive='Error de digitación',
 voided_at=now(),voided_by_account_id=2 WHERE id=$1`, id); err != nil {
		t.Fatalf("the annulment must be accepted: %v", err)
	}
	after := proformaTableDigests(t, ctx, p)
	names := make([]string, 0, len(before))
	for name := range before {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		if before[name] != after[name] {
			t.Fatalf("a quote must never write %s", name)
		}
	}
	if n := countRows(t, ctx, p, "SELECT count(*) FROM proformas"); n != 1 {
		t.Fatalf("the quote itself must be the only new document, found %d", n)
	}
	if n := countRows(t, ctx, p, "SELECT count(*) FROM proforma_lines"); n != 1 {
		t.Fatalf("the quote must carry its own line, found %d", n)
	}
	t.Logf("086 isolation: %d tables unchanged across issuing and annulling a quote", len(before))
}

// proformaTableDigests is the whole content of every table a quote must never write, one
// digest per table. The rows are ordered by their own text, so the digest describes the
// content and not the physical order.
func proformaTableDigests(t *testing.T, ctx context.Context, p *pgxpool.Pool) map[string]string {
	t.Helper()
	tables := []string{
		"sales", "sale_lines", "sale_units", "sale_returns", "sale_return_lines", "sale_return_units",
		"inventory_balances", "branch_prices", "purchases", "purchase_used_lines",
		"purchase_scrap_lines", "purchase_fund_writes", "branch_cash_movements",
		"branch_fund_movements", "branch_closings", "closing_count_lines", "closing_proposals",
		"closing_corrections", "closing_correction_effects", "closing_material_lines",
		"branch_cash_categories", "warranty_cases", "warranty_case_loans", "warranty_case_events",
		"realtime_revisions", "suppliers", "supplier_offers", "stock_entries",
		"stock_entry_lines", "stock_adjustments", "stock_adjustment_lines", "materials",
		"initialization_metadata",
	}
	digests := make(map[string]string, len(tables))
	for _, table := range tables {
		var digest string
		query := "SELECT md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY to_jsonb(t)::text),'')) FROM " + table + " t"
		if err := p.QueryRow(ctx, query).Scan(&digest); err != nil {
			t.Fatalf("%s must be readable: %v", table, err)
		}
		digests[table] = digest
	}
	return digests
}

// TestProformaOriginAndQuotedBranchScope proves the database's own authority over who
// issues a quote and for which branch: the warehouse is never a quoted branch, the quoted
// branch must be active, a quote is issued only by the account of its own origin, the
// origin must be active, and a quote is born issued.
func TestProformaOriginAndQuotedBranchScope(t *testing.T) {
	ctx, p := proformaPrefix(t)
	refusals := []struct {
		name           string
		origin, quoted int16
		account        int64
		code           string
	}{
		{"the warehouse quotes itself", 1, 1, 1, "LV103"},
		{"a retired branch is quoted", 1, 4, 1, "LV104"},
		{"an account of another origin", 2, 2, 3, "LV102"},
		{"a retired origin", 4, 2, 2, "LV101"},
	}
	for _, tc := range refusals {
		err := proformaWrite(ctx, p, func(tx pgx.Tx) error {
			id, _, err := proformaHeader(ctx, tx, tc.origin, tc.quoted, tc.account, 15, 200_000)
			if err != nil {
				return err
			}
			return proformaline(ctx, tx, id, 1, 1, 1, 200_000)
		})
		proformaRefusal(t, err, tc.code)
		t.Logf("086 %s: %s", tc.name, tc.code)
	}
	// A client never claims the voided state of a document at birth.
	_, err := p.Exec(ctx, `INSERT INTO proformas(origin_location_id,quoted_branch_location_id,valid_days,
  customer_name,total,status,void_motive,voided_at,voided_by_account_id,created_by_account_id)
 VALUES(2,2,15,'Cliente',2000.00,'voided','Error',now(),2,2)`)
	proformaRefusal(t, err, "LV106")
	// The admitted warehouse document keeps its own series and the quoted branch's prices.
	id, number := oneLineProforma(t, ctx, p, 1, 2, 1, 200_000, 1)
	if number != "PF-1-000001" {
		t.Fatalf("the warehouse has its own series, got %s", number)
	}
	var origin, quoted int64
	var unit string
	if err := p.QueryRow(ctx, `SELECT p.origin_location_id,p.quoted_branch_location_id,l.unit_price::text
  FROM proformas p JOIN proforma_lines l ON l.proforma_id=p.id WHERE p.id=$1`, id).
		Scan(&origin, &quoted, &unit); err != nil {
		t.Fatal("the warehouse document could not be read")
	}
	if origin != 1 || quoted != 2 || unit != proformaMoney(200_000) {
		t.Fatalf("the warehouse quotes the chosen branch at its prices: %d/%d/%s", origin, quoted, unit)
	}
	if n := countRows(t, ctx, p, "SELECT count(*) FROM proformas"); n != 1 {
		t.Fatalf("the refusals must write nothing, found %d", n)
	}
}

// TestProformaDocumentGuards proves the shape of the document at the database: a quote
// needs at least one line, its total is the money of its lines, its lines are numbered
// 1..n without a gap and at most 190 of them, one entry is quoted once, the validity is
// one to 365 days and the client's text is trimmed and bounded.
func TestProformaDocumentGuards(t *testing.T) {
	ctx, p := proformaPrefix(t)
	// A quote without a line is refused at commit, after every line was inserted or not.
	err := proformaWrite(ctx, p, func(tx pgx.Tx) error {
		_, _, err := proformaHeader(ctx, tx, 2, 2, 2, 15, 200_000)
		return err
	})
	proformaRefusal(t, err, "LV121")
	// The total is the money of the lines, compared at the statement of the document.
	err = proformaWrite(ctx, p, func(tx pgx.Tx) error {
		id, _, err := proformaHeader(ctx, tx, 2, 2, 2, 15, 199_999)
		if err != nil {
			return err
		}
		return proformaline(ctx, tx, id, 1, 1, 1, 200_000)
	})
	proformaRefusal(t, err, "LV122")
	// The lines are numbered 1..n: a gap is refused.
	err = proformaWrite(ctx, p, func(tx pgx.Tx) error {
		id, _, err := proformaHeader(ctx, tx, 2, 2, 2, 15, 700_000)
		if err != nil {
			return err
		}
		if err := proformaline(ctx, tx, id, 1, 1, 1, 200_000); err != nil {
			return err
		}
		return proformaline(ctx, tx, id, 3, 2, 1, 500_000)
	})
	proformaRefusal(t, err, "LV123")
	// One entry is quoted once in one document, and one position holds one line.
	for name, second := range map[string]struct {
		ordinal int
		entry   int32
	}{
		"repeated_entry":   {2, 1},
		"repeated_ordinal": {1, 2},
	} {
		err = proformaWrite(ctx, p, func(tx pgx.Tx) error {
			id, _, err := proformaHeader(ctx, tx, 2, 2, 2, 15, 700_000)
			if err != nil {
				return err
			}
			if err := proformaline(ctx, tx, id, 1, 1, 1, 200_000); err != nil {
				return err
			}
			return proformaline(ctx, tx, id, second.ordinal, second.entry, 1, 500_000)
		})
		var pg *pgconn.PgError
		if !errors.As(err, &pg) || pg.Code != "23505" {
			t.Fatalf("%s must be refused as a unique violation, got %v", name, err)
		}
	}
	// A document of 191 lines is impossible: the position is bounded to 190.
	err = proformaWrite(ctx, p, func(tx pgx.Tx) error {
		id, _, err := proformaHeader(ctx, tx, 2, 2, 2, 15, 200_000)
		if err != nil {
			return err
		}
		return proformaline(ctx, tx, id, 191, 1, 1, 200_000)
	})
	proformaRefusal(t, err, "23514")
	// The validity is one to 365 days, and the document is born issued without any
	// annulment data.
	for _, days := range []int{0, 366} {
		_, err := p.Exec(ctx, `INSERT INTO proformas(origin_location_id,quoted_branch_location_id,valid_days,
  customer_name,total,created_by_account_id) VALUES(2,2,$1,'Cliente',2000.00,2)`, int16(days))
		proformaRefusal(t, err, "23514")
	}
	// The client's text is stored trimmed: a blank name and a padded phone are refused by
	// the same guard, so a padded name can never be stored beside a trimmed one.
	for name, query := range map[string]string{
		"blank_name": `INSERT INTO proformas(origin_location_id,quoted_branch_location_id,valid_days,
  customer_name,total,created_by_account_id) VALUES(2,2,15,'   ',2000.00,2)`,
		"padded_name": `INSERT INTO proformas(origin_location_id,quoted_branch_location_id,valid_days,
  customer_name,total,created_by_account_id) VALUES(2,2,15,' Cliente ',2000.00,2)`,
		"padded_phone": `INSERT INTO proformas(origin_location_id,quoted_branch_location_id,valid_days,
  customer_name,customer_phone,total,created_by_account_id) VALUES(2,2,15,'Cliente',' 70012345 ',2000.00,2)`,
	} {
		if _, err := p.Exec(ctx, query); err == nil {
			t.Fatalf("%s must be refused", name)
		}
	}
	if n := countRows(t, ctx, p, "SELECT count(*) FROM proformas"); n != 0 {
		t.Fatalf("the refused documents must write nothing, found %d", n)
	}
}

// TestProformaMigrationStructure reads the version as PostgreSQL receives it and asserts
// the shape this unit owns: the two tables, the integer-cent money, the origin's own
// series, the guards and one SQLSTATE per refusal. It is the static half of the evidence
// above: the live tests prove the behaviour, this one proves the file states it.
func TestProformaMigrationStructure(t *testing.T) {
	b, err := migrations.Files.ReadFile(proformaMigration)
	if err != nil {
		t.Fatalf("%s must be embedded: %v", proformaMigration, err)
	}
	// Comments are dropped first: the header explains the price list's own numeric money
	// contract on purpose.
	sql := statements(string(b))
	for _, required := range []string{
		"CREATE TABLE proformas",
		"id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY",
		"origin_location_id smallint NOT NULL REFERENCES locations(id)",
		"quoted_branch_location_id smallint NOT NULL REFERENCES locations(id)",
		"origin_sequence bigint NOT NULL DEFAULT 0 CHECK (origin_sequence BETWEEN 1 AND 999999)",
		"number text NOT NULL DEFAULT ''",
		"CHECK (number ~ '^PF-[1-9][0-9]{0,4}-[0-9]{6}$')",
		"issued_at timestamptz NOT NULL",
		"valid_days smallint NOT NULL CHECK (valid_days BETWEEN 1 AND 365)",
		"valid_until timestamptz NOT NULL",
		"customer_name text NOT NULL CHECK (customer_name = btrim(customer_name)",
		"customer_phone text NOT NULL DEFAULT '' CHECK (customer_phone = btrim(customer_phone)",
		"customer_document text NOT NULL DEFAULT '' CHECK (customer_document = btrim(customer_document)",
		"total numeric(12,2) NOT NULL DEFAULT 0 CHECK (total > 0 AND total <> 'NaN'::numeric)",
		"status text NOT NULL DEFAULT 'issued' CHECK (status IN ('issued','voided'))",
		"void_motive text NOT NULL DEFAULT ''",
		"void_note text NOT NULL DEFAULT ''",
		"voided_at timestamptz",
		"voided_by_account_id bigint REFERENCES auth_accounts(id)",
		"created_by_account_id bigint NOT NULL REFERENCES auth_accounts(id)",
		"UNIQUE (origin_location_id, origin_sequence)",
		"UNIQUE (number)",
		"CREATE INDEX proformas_origin_history ON proformas(origin_location_id, issued_at DESC, id DESC)",
		"CREATE INDEX proformas_quoted_history ON proformas(quoted_branch_location_id, issued_at DESC, id DESC)",
		"CREATE TABLE proforma_lines",
		"proforma_id bigint NOT NULL REFERENCES proformas(id)",
		"ordinal smallint NOT NULL CHECK (ordinal BETWEEN 1 AND 190)",
		"catalog_entry_id integer NOT NULL REFERENCES catalog_entries(id)",
		"quantity bigint NOT NULL CHECK (quantity BETWEEN 1 AND 1000000)",
		"unit_price numeric(12,2) NOT NULL CHECK (unit_price > 0 AND unit_price <> 'NaN'::numeric)",
		"min_price numeric(12,2) NOT NULL DEFAULT 0 CHECK (min_price > 0 AND min_price <> 'NaN'::numeric)",
		"subtotal numeric(12,2) NOT NULL DEFAULT 0 CHECK (subtotal > 0 AND subtotal <> 'NaN'::numeric)",
		"CONSTRAINT proforma_lines_price_floor CHECK (unit_price >= min_price)",
		"UNIQUE (proforma_id, catalog_entry_id)",
		"UNIQUE (proforma_id, ordinal)",
		"CREATE TRIGGER admit_proforma BEFORE INSERT ON proformas",
		"CREATE TRIGGER apply_proforma_line BEFORE INSERT ON proforma_lines",
		"CREATE CONSTRAINT TRIGGER require_proforma_total AFTER INSERT ON proformas",
		"DEFERRABLE INITIALLY DEFERRED",
		"CREATE TRIGGER protect_proformas BEFORE UPDATE ON proformas",
		"CREATE TRIGGER protect_proformas_delete BEFORE DELETE ON proformas",
		"CREATE TRIGGER protect_proformas_truncate BEFORE TRUNCATE ON proformas",
		"CREATE TRIGGER protect_proforma_lines BEFORE UPDATE ON proforma_lines",
		"CREATE TRIGGER protect_proforma_lines_delete BEFORE DELETE ON proforma_lines",
		"CREATE TRIGGER protect_proforma_lines_truncate BEFORE TRUNCATE ON proforma_lines",
		"SELECT deleted_at IS NULL INTO origin_active FROM locations WHERE id=NEW.origin_location_id FOR UPDATE",
		"NEW.number := 'PF-' || NEW.origin_location_id::text || '-' || lpad(next_sequence::text,6,'0');",
		"NEW.issued_at := now();",
		"NEW.valid_until := NEW.issued_at + make_interval(days => NEW.valid_days::int);",
		"SELECT min_price INTO branch_min FROM branch_prices",
		"IF NEW.unit_price < branch_min THEN",
		"NEW.min_price := branch_min;",
		"NEW.subtotal := line_money;",
		"line_money := NEW.unit_price * NEW.quantity;",
		"IF lines_total IS DISTINCT FROM NEW.total THEN",
	} {
		if !strings.Contains(sql, required) {
			t.Errorf("the quote migration must state %s", required)
		}
	}
	// Money is the house contract and there is no second dialect: the four money columns are
	// numeric(12,2) exactly like a sale, and no column of this document is named in cents.
	if strings.Contains(sql, "_cents") {
		t.Error("a quote stores its money as the house numeric(12,2), never as cents")
	}
	for _, money := range []string{"    total numeric(12,2)", "    unit_price numeric(12,2)",
		"    min_price numeric(12,2)", "    subtotal numeric(12,2)"} {
		if !strings.Contains(sql, money) {
			t.Errorf("the money of a quote must be the house contract: missing %s", money)
		}
	}
	// The database compares numeric against numeric: no trigger converts money into cents.
	for _, forbidden := range []string{"*100", "/100", "::bigint"} {
		if strings.Contains(sql, forbidden) {
			t.Errorf("the database never converts money into cents: found %s", forbidden)
		}
	}
	// One SQLSTATE per refusal, all of them in the LV1xx family of this vertical.
	for _, code := range []string{"LV101", "LV102", "LV103", "LV104", "LV105", "LV106",
		"LV111", "LV112", "LV113", "LV114", "LV115", "LV121", "LV122", "LV123",
		"LV131", "LV132", "LV133", "LV134", "LV141", "LV142", "LV143"} {
		if !strings.Contains(sql, "ERRCODE='"+code+"'") {
			t.Errorf("missing SQLSTATE %s", code)
		}
	}
	// The version is additive: it owns new tables and functions and never rewrites one.
	for _, forbidden := range []string{"ALTER TABLE", "DROP ", "CREATE OR REPLACE"} {
		if strings.Contains(sql, forbidden) {
			t.Errorf("the quote migration must be additive: found %s", forbidden)
		}
	}
	// A quote moves nothing: no statement of this version addresses stock, sales, cash,
	// the fund ledger or a closing.
	for _, forbidden := range []string{"INSERT INTO sales", "UPDATE sales", "INSERT INTO sale_lines",
		"inventory_balances", "branch_cash_movements", "branch_fund_movements", "branch_closings",
		"purchases", "warranty", "realtime", "branch_prices SET", "DELETE FROM branch_prices"} {
		if strings.Contains(sql, forbidden) {
			t.Errorf("a quote must never move anything: found %s", forbidden)
		}
	}
}
