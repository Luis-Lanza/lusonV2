package migrations_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/migrations"
)

// TestWholesaleCollectionsStructure reads the version as PostgreSQL receives it and asserts
// the shape of the collections and of the one balance BOTH the API and the guards read (S10,
// S16): one payment against one named sale, one method of the product's own vocabulary, the
// database's clock and an append-only row.
func TestWholesaleCollectionsStructure(t *testing.T) {
	b, err := migrations.Files.ReadFile(wholesaleSaleMigration)
	if err != nil {
		t.Fatal("the wholesale sale migration must be embedded", err)
	}
	sql := statements(string(b))
	for _, required := range []string{
		"CREATE TABLE wholesale_collections",
		// A collection names its sale, so the sale, the paper and the business agree.
		"sale_id bigint NOT NULL REFERENCES wholesale_sales(id)",
		"amount numeric(12,2) NOT NULL CHECK (amount > 0 AND amount <> 'NaN'::numeric)",
		// One payment is one method: no `mixed`.
		"method text NOT NULL CHECK (method IN ('cash','card','transfer'))",
		"collected_at timestamptz NOT NULL DEFAULT now()",
		"registered_by_account_id integer NOT NULL REFERENCES auth_accounts(id)",
		// The balance of the sale is read under the header's own row lock, so two payments can
		// never spend the same money.
		"CREATE FUNCTION admit_wholesale_collection() RETURNS trigger LANGUAGE plpgsql AS $$",
		"SELECT * INTO header FROM wholesale_sales WHERE id=NEW.sale_id FOR UPDATE;",
		"SELECT balance INTO outstanding FROM wholesale_sale_balances WHERE sale_id=NEW.sale_id;",
		"IF NEW.amount > outstanding THEN",
		"NEW.collected_at := now();",
		"CREATE TRIGGER admit_wholesale_collection BEFORE INSERT ON wholesale_collections",
		"ERRCODE='LM050'", "ERRCODE='LM051'", "ERRCODE='LM052'", "ERRCODE='LM053'",
		// A collection is written once and never rewritten nor removed, including TRUNCATE.
		"CREATE TRIGGER protect_wholesale_collections BEFORE UPDATE OR DELETE ON wholesale_collections",
		"CREATE TRIGGER protect_wholesale_collections_truncate BEFORE TRUNCATE ON wholesale_collections",
		// The one place the money is derived: what was paid at issue plus every payment, and
		// what is left, both numeric(12,2).
		"(sale.collected_at_issue + coalesce(collected.paid,0))::numeric(12,2) AS collected",
		"(sale.total - sale.collected_at_issue - coalesce(collected.paid,0))::numeric(12,2) AS balance",
		"LEFT JOIN (",
		"SELECT payment.sale_id, sum(payment.amount) AS paid",
	} {
		if !strings.Contains(sql, required) {
			t.Errorf("the collections are incomplete: missing %s", required)
		}
	}
	// The vocabulary of the product has no `mixed` method, and no second balance of its own:
	// the derived money lives in the two views and in no column.
	for _, forbidden := range []string{
		"'mixed'", "balance numeric", "collected numeric", "double precision", "float",
	} {
		if strings.Contains(sql, forbidden) {
			t.Errorf("the collections must not carry %s", forbidden)
		}
	}
}

// TestWholesaleCollectionsAndBalanceOnALiveDatabase proves S10 and S16 on a real database:
// the sale is created with what was collected on the spot, every later payment lowers the
// sale's balance and no payment can exceed it, the business's balance is the sum of its live
// sales, the money is exact to the cent, and a collection is never rewritten.
func TestWholesaleCollectionsAndBalanceOnALiveDatabase(t *testing.T) {
	ctx, p := wholesaleFixture(t)
	business := wholesaleBusiness(t, ctx, p, "Distribuidora Andina")

	// One cent was collected at the counter, so the balance is the rest of the document and
	// the arithmetic never rounds: 96000.00 - 0.01 = 95999.99 (S16).
	partial, _ := wholesaleIssue(t, ctx, p, business, 9_600_000, 1, [2]int64{1, 1})
	total, collected, balance := wholesaleSaleBalance(t, ctx, p, partial)
	if total != "96000.00" || collected != "0.01" || balance != "95999.99" {
		t.Fatalf("the balance of the sale is exact to the cent, got %s/%s/%s", total, collected, balance)
	}
	// The payment names its sale and states its method, and the moment is the database's.
	before := time.Now().Add(-time.Second)
	if _, err := p.Exec(ctx, `INSERT INTO wholesale_collections(sale_id,amount,method,collected_at,
 registered_by_account_id) VALUES($1,95999.99,'card','2020-01-01T00:00:00Z',1)`, partial); err != nil {
		t.Fatalf("the collection of the outstanding balance must be admitted: %v", err)
	}
	total, collected, balance = wholesaleSaleBalance(t, ctx, p, partial)
	if total != "96000.00" || collected != "96000.00" || balance != "0.00" {
		t.Fatalf("a payment lowers the balance of its sale, got %s/%s/%s", total, collected, balance)
	}
	var paidAt time.Time
	if err := p.QueryRow(ctx, `SELECT collected_at FROM wholesale_collections WHERE sale_id=$1`,
		partial).Scan(&paidAt); err != nil {
		t.Fatalf("the collection could not be read: %v", err)
	}
	if paidAt.Before(before) {
		t.Fatalf("the moment of a collection is the database's clock, got %v", paidAt)
	}

	// A document that owes everything: the collection above the balance is refused and writes
	// nothing, and exactly the balance is admitted.
	owing, _ := wholesaleIssue(t, ctx, p, business, 9_600_000, 0, [2]int64{1, 1})
	written := countRows(t, ctx, p, `SELECT count(*) FROM wholesale_collections`)
	_, err := p.Exec(ctx, `INSERT INTO wholesale_collections(sale_id,amount,method,
 registered_by_account_id) VALUES($1,96000.01,'cash',1)`, owing)
	wholesaleRefusal(t, err, "LM052")
	if got := countRows(t, ctx, p, `SELECT count(*) FROM wholesale_collections`); got != written {
		t.Fatalf("a refused collection writes no row: %d became %d", written, got)
	}
	if _, _, left := wholesaleSaleBalance(t, ctx, p, owing); left != "96000.00" {
		t.Fatalf("a refused collection leaves the balance whole, got %s", left)
	}
	// The amount is greater than zero and the method is one payment of the product's own
	// vocabulary: `mixed` is not a collection (S10).
	for _, statement := range []string{
		`INSERT INTO wholesale_collections(sale_id,amount,method,registered_by_account_id)
 VALUES(` + itoa(owing) + `,0,'cash',1)`,
		`INSERT INTO wholesale_collections(sale_id,amount,method,registered_by_account_id)
 VALUES(` + itoa(owing) + `,-10.00,'cash',1)`,
		`INSERT INTO wholesale_collections(sale_id,amount,method,registered_by_account_id)
 VALUES(` + itoa(owing) + `,10.00,'mixed',1)`,
	} {
		if _, err := p.Exec(ctx, statement); err == nil {
			t.Fatalf("a collection outside its contract must be refused: %s", statement)
		}
	}
	// A collection against a sale that does not exist names nothing.
	_, err = p.Exec(ctx, `INSERT INTO wholesale_collections(sale_id,amount,method,
 registered_by_account_id) VALUES(999999,10.00,'cash',1)`)
	wholesaleRefusal(t, err, "LM050")

	// The two live documents of this business are its debt, to the cent, and a cancelled one
	// is not.
	if got := wholesaleBusinessBalance(t, ctx, p, business); got != "96000.00" {
		t.Fatalf("the business owes the balance of its live sales, got %s", got)
	}
	// A collection is written once: it is never corrected nor removed, and neither is the
	// table as a whole.
	_, err = p.Exec(ctx, `UPDATE wholesale_collections SET amount=1.00 WHERE sale_id=$1`, partial)
	wholesaleRefusal(t, err, "LM053")
	_, err = p.Exec(ctx, `DELETE FROM wholesale_collections WHERE sale_id=$1`, partial)
	wholesaleRefusal(t, err, "LM053")
	_, err = p.Exec(ctx, `TRUNCATE wholesale_collections`)
	wholesaleRefusal(t, err, "LM053")

	// A sale with collections is never cancelled: this vertical models no refund, because the
	// money would have to leave a till it does not have (S14, L7).
	_, err = p.Exec(ctx, `UPDATE wholesale_sales SET status='cancelled',
 cancellation_motive='Cliente devuelve todo' WHERE id=$1`, partial)
	wholesaleRefusal(t, err, "LM033")

	// A cancelled sale takes no collection at all, and it is not the business's debt any more.
	if _, err := p.Exec(ctx, `UPDATE wholesale_sales SET status='cancelled',
 cancellation_motive='Error de carga' WHERE id=$1`, owing); err != nil {
		t.Fatalf("a sale without collections must be cancelled: %v", err)
	}
	_, err = p.Exec(ctx, `INSERT INTO wholesale_collections(sale_id,amount,method,
 registered_by_account_id) VALUES($1,10.00,'cash',1)`, owing)
	wholesaleRefusal(t, err, "LM051")
	if got := wholesaleBusinessBalance(t, ctx, p, business); got != "0.00" {
		t.Fatalf("a cancelled sale leaves no debt behind, got %s", got)
	}
	// The cancelled document still states its own total and its own collection: nothing of it
	// disappeared, only its debt left the business's books (S14).
	total, collected, _ = wholesaleSaleBalance(t, ctx, p, owing)
	if total != "96000.00" || collected != "0.00" {
		t.Fatalf("a cancelled sale keeps its own money, got %s/%s", total, collected)
	}
}

// wholesaleSaleBalance reads the one place a sale's money is derived from, exactly as the API
// reads it and exactly as the collection guard reads it (S10, S16).
func wholesaleSaleBalance(t *testing.T, ctx context.Context, p *pgxpool.Pool,
	sale int64) (string, string, string) {
	t.Helper()
	var total, collected, balance string
	if err := p.QueryRow(ctx, `SELECT total::text,collected::text,balance::text
 FROM wholesale_sale_balances WHERE sale_id=$1`, sale).Scan(&total, &collected, &balance); err != nil {
		t.Fatalf("the balance of sale %d could not be read: %v", sale, err)
	}
	return total, collected, balance
}
