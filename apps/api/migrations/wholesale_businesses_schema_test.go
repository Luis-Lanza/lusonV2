package migrations_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"luson/api/migrations"
)

// TestBusinessRegistryStructure reads the version as PostgreSQL receives it and asserts the
// shape of the registry (S7): a record with the house text bounds, who created it, and a
// retirement that is never a deletion.
func TestBusinessRegistryStructure(t *testing.T) {
	b, err := migrations.Files.ReadFile(wholesaleSaleMigration)
	if err != nil {
		t.Fatal("the wholesale sale migration must be embedded", err)
	}
	sql := statements(string(b))
	for _, required := range []string{
		"CREATE TABLE businesses",
		"id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY",
		// The bounds are the ones a sale's customer already carries, and the name is
		// mandatory: the business is a record, not free text of one sale.
		"name text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 120)",
		"phone text NOT NULL DEFAULT '' CHECK (phone = btrim(phone) AND char_length(phone) <= 40)",
		"document text NOT NULL DEFAULT '' CHECK (document = btrim(document) AND char_length(document) <= 40)",
		"address text NOT NULL DEFAULT '' CHECK (address = btrim(address) AND char_length(address) <= 200)",
		"created_by_account_id integer NOT NULL REFERENCES auth_accounts(id)",
		"created_at timestamptz NOT NULL DEFAULT now()",
		// Retirement, with who and when, and never a half-written state.
		"retired_at timestamptz",
		"retired_by_account_id integer REFERENCES auth_accounts(id)",
		"CONSTRAINT businesses_retirement_shape CHECK",
		// The record is edited, retired once and never re-identified.
		"CREATE FUNCTION guard_business() RETURNS trigger LANGUAGE plpgsql AS $$",
		"CREATE TRIGGER guard_businesses BEFORE UPDATE ON businesses",
		"ERRCODE='LM011'", "ERRCODE='LM012'", "ERRCODE='LM013'",
		// A business is retired, never deleted, including TRUNCATE (the guard of 024).
		"CREATE FUNCTION reject_business_deletion() RETURNS trigger LANGUAGE plpgsql AS $$",
		"CREATE TRIGGER protect_businesses BEFORE DELETE ON businesses",
		"CREATE TRIGGER protect_businesses_truncate BEFORE TRUNCATE ON businesses",
		"ERRCODE='LM014'",
		// Resolved 9.1: retirement is refused while the business owes money, and the refusal
		// names the id and the balance in its message.
		"CREATE FUNCTION refuse_business_retirement() RETURNS trigger LANGUAGE plpgsql AS $$",
		"CREATE TRIGGER refuse_business_balance_retirement BEFORE UPDATE ON businesses",
		"SELECT balance INTO outstanding FROM business_balances WHERE business_id=NEW.id;",
		"MESSAGE='Business ' || NEW.id::text || ' cannot be retired: outstanding balance ' || outstanding::text",
		"ERRCODE='LM015'",
	} {
		if !strings.Contains(sql, required) {
			t.Errorf("the business registry is incomplete: missing %s", required)
		}
	}
	// The registry is not free text of a sale and it carries no money of its own: the balance
	// is derived by the single view the API reads as well (S7, S10, S16).
	for _, forbidden := range []string{
		"balance numeric", "balance money", "branch_location_id", "float",
		"double precision", "DELETE FROM businesses",
	} {
		if strings.Contains(sql, forbidden) {
			t.Errorf("the business registry must not own %s", forbidden)
		}
	}
}

// TestBusinessRegistryOnALiveDatabase proves S7 and Resolved 9.1 on a real database: the
// record is created and edited inside the house bounds, retirement is refused while the
// business owes money and names the id and the balance, a business with a zero balance is
// retired normally, and no business is ever deleted.
func TestBusinessRegistryOnALiveDatabase(t *testing.T) {
	ctx, p := wholesaleFixture(t)

	// The record: a mandatory name and the optional data the counter writes down.
	var business int64
	if err := p.QueryRow(ctx, `INSERT INTO businesses(name,phone,document,address,created_by_account_id)
 VALUES('Ferretería La Paz','700-12345','CI-654321','Av. América 123',1) RETURNING id`).Scan(&business); err != nil {
		t.Fatalf("the business record must be admitted: %v", err)
	}
	var name, phone, document, address string
	if err := p.QueryRow(ctx, `SELECT name,phone,document,address FROM businesses WHERE id=$1`, business).
		Scan(&name, &phone, &document, &address); err != nil {
		t.Fatalf("the business record could not be read: %v", err)
	}
	if name != "Ferretería La Paz" || phone != "700-12345" || document != "CI-654321" ||
		address != "Av. América 123" {
		t.Fatalf("a business is its name, phone, document and address, got %s/%s/%s/%s",
			name, phone, document, address)
	}

	// The bounds are the database's, and a refused record writes nothing.
	written := countRows(t, ctx, p, `SELECT count(*) FROM businesses`)
	for _, statement := range []string{
		`INSERT INTO businesses(name,created_by_account_id) VALUES('',1)`,
		`INSERT INTO businesses(name,created_by_account_id) VALUES(repeat('x',121),1)`,
		`INSERT INTO businesses(name,created_by_account_id) VALUES(' Ferretería La Paz ',1)`,
		`INSERT INTO businesses(name,phone,created_by_account_id) VALUES('Otra',repeat('7',41),1)`,
		`INSERT INTO businesses(name,document,created_by_account_id) VALUES('Otra',repeat('7',41),1)`,
		`INSERT INTO businesses(name,address,created_by_account_id) VALUES('Otra',repeat('A',201),1)`,
	} {
		if _, err := p.Exec(ctx, statement); err == nil {
			t.Fatalf("a business record outside its bounds must be refused: %s", statement)
		}
	}
	if got := countRows(t, ctx, p, `SELECT count(*) FROM businesses`); got != written {
		t.Fatalf("a refused record writes nothing: %d before, %d after", written, got)
	}

	// The record is edited: a phone that changed is replaced in place.
	if _, err := p.Exec(ctx, `UPDATE businesses SET phone='701-99999' WHERE id=$1`, business); err != nil {
		t.Fatalf("a business record must be editable: %v", err)
	}

	// Retirement is one transition and nothing else: the record never travels with it.
	_, err := p.Exec(ctx, `UPDATE businesses SET name='Otra',retired_at=now(),retired_by_account_id=1
 WHERE id=$1`, business)
	wholesaleRefusal(t, err, "LM013")

	// A business that owes nothing is retired normally, and the moment is the database's.
	before := time.Now().Add(-time.Second)
	if _, err := p.Exec(ctx, `UPDATE businesses SET retired_at='2020-01-01T00:00:00Z',
 retired_by_account_id=1 WHERE id=$1`, business); err != nil {
		t.Fatalf("a business with a zero balance must be retired: %v", err)
	}
	var retiredAt time.Time
	var retiredName string
	if err := p.QueryRow(ctx, `SELECT retired_at,name FROM businesses WHERE id=$1`, business).
		Scan(&retiredAt, &retiredName); err != nil {
		t.Fatalf("the retired business could not be read: %v", err)
	}
	if retiredAt.Before(before) {
		t.Fatalf("the moment of a retirement is the database's clock, got %v", retiredAt)
	}
	if retiredName != "Ferretería La Paz" {
		t.Fatalf("retirement keeps the record readable, got %s", retiredName)
	}
	// A retired business keeps its record and is retired once.
	_, err = p.Exec(ctx, `UPDATE businesses SET phone='700-00000' WHERE id=$1`, business)
	wholesaleRefusal(t, err, "LM012")
	_, err = p.Exec(ctx, `UPDATE businesses SET retired_at=now(),retired_by_account_id=1 WHERE id=$1`,
		business)
	wholesaleRefusal(t, err, "LM012")

	// Nothing of the registry is ever deleted, with sales or without them (S7).
	_, err = p.Exec(ctx, `DELETE FROM businesses WHERE id=$1`, business)
	wholesaleRefusal(t, err, "LM014")
	// The whole table is refused as well, by this guard or by the foreign key of the document
	// that reads it: either way no business is ever truncated.
	if _, err := p.Exec(ctx, `TRUNCATE businesses CASCADE`); err == nil {
		t.Fatal("the registry is never truncated, not even whole")
	}

	// Resolved 9.1: a business that owes money is not retired, and the refusal names it and
	// its balance, because retiring it would leave its debt with no door to collect through.
	owing := wholesaleBusiness(t, ctx, p, "Repuestos del Sur")
	sale, _ := wholesaleIssue(t, ctx, p, owing, 9_600_000, 0, [2]int64{1, 1})
	if got := wholesaleBusinessBalance(t, ctx, p, owing); got != "96000.00" {
		t.Fatalf("a business that paid nothing owes the whole sale, got %s", got)
	}
	_, err = p.Exec(ctx, `UPDATE businesses SET retired_at=now(),retired_by_account_id=1 WHERE id=$1`,
		owing)
	refusal := wholesaleRefusal(t, err, "LM015")
	if !strings.Contains(refusal.Message, itoa(owing)) ||
		!strings.Contains(refusal.Message, "96000.00") {
		t.Fatalf("the refusal names the business and its balance, got %q", refusal.Message)
	}
	// The sale is untouched by the refusal and the business stays active.
	if got := countRows(t, ctx, p, `SELECT count(*) FROM businesses WHERE id=`+itoa(owing)+
		` AND retired_at IS NULL`); got != 1 {
		t.Fatal("a refused retirement leaves the business active")
	}
	// The collection of the whole balance is the door the debt is collected through, and then
	// the business is retired with a zero balance.
	if _, err := p.Exec(ctx, `INSERT INTO wholesale_collections(sale_id,amount,method,
 registered_by_account_id) VALUES($1,96000.00,'transfer',1)`, sale); err != nil {
		t.Fatalf("the collection of the outstanding balance must be admitted: %v", err)
	}
	if got := wholesaleBusinessBalance(t, ctx, p, owing); got != "0.00" {
		t.Fatalf("a collected business owes nothing, got %s", got)
	}
	if _, err := p.Exec(ctx, `UPDATE businesses SET retired_at=now(),retired_by_account_id=1 WHERE id=$1`,
		owing); err != nil {
		t.Fatalf("a business with a zero balance must be retired: %v", err)
	}
	// A business with sales is never deleted, and its history stays readable.
	_, err = p.Exec(ctx, `DELETE FROM businesses WHERE id=$1`, owing)
	wholesaleRefusal(t, err, "LM014")
	if got := countRows(t, ctx, p, `SELECT count(*) FROM businesses WHERE id=`+itoa(owing)); got != 1 {
		t.Fatal("a business with sales keeps its row")
	}

	// The registry read carries the outstanding balance of every business, which is the
	// single derivation the retirement rule above reads too (S7, S10).
	var registryName, registryBalance string
	if err := p.QueryRow(ctx, `SELECT name,balance::text FROM business_balances WHERE business_id=$1`,
		owing).Scan(&registryName, &registryBalance); err != nil {
		t.Fatalf("the registry could not be read: %v", err)
	}
	if registryName != "Repuestos del Sur" || registryBalance != "0.00" {
		t.Fatalf("the registry shows the business and its balance, got %s/%s",
			registryName, registryBalance)
	}
	// A business that was never sold to owes nothing, and there is no row it could have
	// invented.
	empty := wholesaleBusiness(t, ctx, p, "Sin ventas")
	if got := wholesaleBusinessBalance(t, ctx, p, empty); got != "0.00" {
		t.Fatalf("a business with no sale owes nothing, got %s", got)
	}
}

// TestBusinessRetirementWaitsForTheSaleOnALiveDatabase proves the other half of Resolved 9.1:
// a retirement cannot step in between a sale and the debt it creates. The document reads the
// business row FOR SHARE for the rest of its transaction, so the concurrent retirement waits
// and is then refused for the balance it could not see (S7).
func TestBusinessRetirementWaitsForTheSaleOnALiveDatabase(t *testing.T) {
	ctx, p := wholesaleFixture(t)
	business := wholesaleBusiness(t, ctx, p, "Distribuidora Andina")

	sale, err := p.Begin(ctx)
	if err != nil {
		t.Fatal("the sale transaction could not be opened")
	}
	defer func() { _ = sale.Rollback(context.WithoutCancel(ctx)) }()
	id, _, err := wholesaleHeader(ctx, sale, business, 9_600_000, 0, 1)
	if err != nil {
		t.Fatalf("the sale header must name a live business: %v", err)
	}
	// The concurrent retirement cannot proceed: the business row is held FOR SHARE by the
	// document that is being issued, and the bounded lock wait expires with PostgreSQL's own
	// 55P03 instead of retiring a business a sale is being written for.
	retirement, err := p.Begin(ctx)
	if err != nil {
		t.Fatal("the retirement transaction could not be opened")
	}
	defer func() { _ = retirement.Rollback(context.WithoutCancel(ctx)) }()
	if _, err := retirement.Exec(ctx, `SET LOCAL lock_timeout='250ms'`); err != nil {
		t.Fatal("the lock budget could not be set")
	}
	_, err = retirement.Exec(ctx, `UPDATE businesses SET retired_at=now(),retired_by_account_id=1
 WHERE id=$1`, business)
	wholesaleRefusal(t, err, "55P03")
	if err := retirement.Rollback(context.WithoutCancel(ctx)); err != nil {
		t.Fatalf("the refused retirement must roll back: %v", err)
	}
	// The sale commits with its line, and the retirement is then refused for the balance it
	// would leave with no door to be collected through.
	if err := wholesaleLine(ctx, sale, id, 1, 1); err != nil {
		t.Fatalf("the sale line must be applied: %v", err)
	}
	if err := sale.Commit(ctx); err != nil {
		t.Fatalf("the sale must commit once the retirement gave up: %v", err)
	}
	_, err = p.Exec(ctx, `UPDATE businesses SET retired_at=now(),retired_by_account_id=1 WHERE id=$1`,
		business)
	if refusal := wholesaleRefusal(t, err, "LM015"); !strings.Contains(refusal.Message, "96000.00") {
		t.Fatalf("the refusal names the balance the debt created, got %q", refusal.Message)
	}
}
