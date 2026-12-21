package migrations_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"luson/api/internal/testpg"
	"luson/api/migrations"
)

const scrapBuyerMigration = "095_scrap_buyers.sql"

// TestScrapBuyersSchemaStructure reads the migration as PostgreSQL receives it and asserts
// the shape of the warehouse's scrap-buyer registry: trimmed text bounds, audit columns on
// both creation and editing, warehouse-only admission and a record that is never deleted.
func TestScrapBuyersSchemaStructure(t *testing.T) {
	b, err := migrations.Files.ReadFile(scrapBuyerMigration)
	if err != nil {
		t.Fatal("the scrap buyer migration must be embedded", err)
	}
	sql := statements(string(b))
	for _, required := range []string{
		"CREATE TABLE scrap_buyers",
		"id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY",
		// The name is mandatory and bounded; the contact is optional and bounded. Both are
		// stored trimmed, exactly like the other warehouse registries.
		"name text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 120)",
		"contact text NOT NULL DEFAULT '' CHECK (contact = btrim(contact) AND char_length(contact) <= 200)",
		// Audit columns on creation and editing.
		"created_by_account_id integer NOT NULL REFERENCES auth_accounts(id)",
		"created_at timestamptz NOT NULL DEFAULT now()",
		"updated_by_account_id integer NOT NULL REFERENCES auth_accounts(id)",
		"updated_at timestamptz NOT NULL DEFAULT now()",
		// The registry is edited, never deleted, and protected against DELETE and TRUNCATE.
		"CREATE FUNCTION admit_scrap_buyer() RETURNS trigger LANGUAGE plpgsql AS $$",
		"CREATE TRIGGER admit_scrap_buyer BEFORE INSERT OR UPDATE ON scrap_buyers",
		"CREATE FUNCTION protect_scrap_buyer() RETURNS trigger LANGUAGE plpgsql AS $$",
		"CREATE TRIGGER protect_scrap_buyers BEFORE DELETE ON scrap_buyers",
		"CREATE TRIGGER protect_scrap_buyers_truncate BEFORE TRUNCATE ON scrap_buyers",
		"ERRCODE='LM060'", "ERRCODE='LM061'", "ERRCODE='LM062'",
	} {
		if !strings.Contains(sql, required) {
			t.Errorf("the scrap buyer registry is incomplete: missing %s", required)
		}
	}
	// The registry is a warehouse record and carries no money, branch, retirement or history
	// of its own: it must stay ready for a later sale to reference it by a simple FK.
	for _, forbidden := range []string{
		"balance", "float", "double precision", "branch_location_id",
		"retired_at", "deleted_at timestamptz", "DELETE FROM scrap_buyers",
	} {
		if strings.Contains(sql, forbidden) {
			t.Errorf("the scrap buyer registry must not own %s", forbidden)
		}
	}
}

// TestScrapBuyersOnALiveDatabase proves the registry on a real database: the record is
// created and edited inside its bounds, only the warehouse account at location 1 may
// create or edit it, its origin stays immutable and nothing is ever deleted.
func TestScrapBuyersOnALiveDatabase(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	t.Cleanup(cancel)
	p := testpg.Open(t)
	applyMigrationRange(t, ctx, p, 95)
	seedPrefixCatalog(t, ctx, p)
	if _, err := p.Exec(ctx, `INSERT INTO auth_accounts(location_id,username,password_hash)
 VALUES(1,'almacen','x'),(2,'sucursal_a','x')`); err != nil {
		t.Fatal("the accounts could not be provisioned")
	}

	var buyer int64
	if err := p.QueryRow(ctx, `INSERT INTO scrap_buyers(name,contact,created_by_account_id,
 updated_by_account_id) VALUES('Recicladora del Sur','Marta Quispe · 2 555 0181',1,1)
 RETURNING id`).Scan(&buyer); err != nil {
		t.Fatalf("a scrap buyer must be admitted: %v", err)
	}
	var name, contact string
	var createdBy, updatedBy int64
	var createdAt time.Time
	if err := p.QueryRow(ctx, `SELECT name,contact,created_by_account_id,updated_by_account_id,created_at
 FROM scrap_buyers WHERE id=$1`, buyer).Scan(&name, &contact, &createdBy, &updatedBy, &createdAt); err != nil {
		t.Fatalf("the scrap buyer could not be read: %v", err)
	}
	if name != "Recicladora del Sur" || contact != "Marta Quispe · 2 555 0181" ||
		createdBy != 1 || updatedBy != 1 {
		t.Fatalf("a scrap buyer is its name, contact and audit origin, got %s/%s %d/%d",
			name, contact, createdBy, updatedBy)
	}

	// The bounds are the database's, and a refused record writes nothing.
	written := countRows(t, ctx, p, `SELECT count(*) FROM scrap_buyers`)
	for _, statement := range []string{
		`INSERT INTO scrap_buyers(name,created_by_account_id,updated_by_account_id) VALUES('',1,1)`,
		`INSERT INTO scrap_buyers(name,created_by_account_id,updated_by_account_id) VALUES(repeat('x',121),1,1)`,
		`INSERT INTO scrap_buyers(name,created_by_account_id,updated_by_account_id) VALUES(' Recicladora ',1,1)`,
		`INSERT INTO scrap_buyers(name,contact,created_by_account_id,updated_by_account_id) VALUES('Otra',repeat('x',201),1,1)`,
		`INSERT INTO scrap_buyers(name,contact,created_by_account_id,updated_by_account_id) VALUES('Otra',' x ',1,1)`,
	} {
		if _, err := p.Exec(ctx, statement); err == nil {
			t.Fatalf("a scrap buyer outside its bounds must be refused: %s", statement)
		}
	}
	if got := countRows(t, ctx, p, `SELECT count(*) FROM scrap_buyers`); got != written {
		t.Fatalf("a refused record writes nothing: %d before, %d after", written, got)
	}

	// Only the warehouse account at location 1 may create or edit a buyer.
	_, err := p.Exec(ctx, `INSERT INTO scrap_buyers(name,contact,created_by_account_id,updated_by_account_id)
 VALUES('Otra','',2,2)`)
	wholesaleRefusal(t, err, "LM061")
	_, err = p.Exec(ctx, `INSERT INTO scrap_buyers(name,contact,created_by_account_id,updated_by_account_id)
 VALUES('Otra','',1,2)`)
	wholesaleRefusal(t, err, "LM061")

	// The record is edited in place: contact and name change, updated_at is the database's
	// clock and the origin stays exactly as it was created.
	after := time.Now().Add(-time.Second)
	if _, err := p.Exec(ctx, `UPDATE scrap_buyers SET contact='Lucía Terceros · 2 555 0119',
 updated_by_account_id=1,updated_at='2020-01-01T00:00:00Z' WHERE id=$1`, buyer); err != nil {
		t.Fatalf("a scrap buyer must be editable: %v", err)
	}
	var updatedAt time.Time
	if err := p.QueryRow(ctx, `SELECT name,contact,created_at,updated_at FROM scrap_buyers WHERE id=$1`,
		buyer).Scan(&name, &contact, &createdAt, &updatedAt); err != nil {
		t.Fatalf("the edited scrap buyer could not be read: %v", err)
	}
	if contact != "Lucía Terceros · 2 555 0119" || name != "Recicladora del Sur" {
		t.Fatalf("the edit did not keep the untouched name and write the new contact: %s/%s", name, contact)
	}
	if updatedAt.Before(after) {
		t.Fatalf("the moment of an edit is the database's clock, got %v", updatedAt)
	}
	// Its origin is immutable.
	_, err = p.Exec(ctx, `UPDATE scrap_buyers SET created_at='2020-01-01T00:00:00Z' WHERE id=$1`, buyer)
	wholesaleRefusal(t, err, "LM060")
	// A branch account cannot take a buyer over.
	_, err = p.Exec(ctx, `UPDATE scrap_buyers SET contact='otro',updated_by_account_id=2 WHERE id=$1`, buyer)
	wholesaleRefusal(t, err, "LM061")
	if got := countRows(t, ctx, p, `SELECT count(*) FROM scrap_buyers WHERE id=`+
		itoa(buyer)+` AND contact='Lucía Terceros · 2 555 0119'`); got != 1 {
		t.Fatal("a refused edit leaves the buyer untouched")
	}

	// Nothing of the registry is ever deleted, with or without sales.
	_, err = p.Exec(ctx, `DELETE FROM scrap_buyers WHERE id=$1`, buyer)
	wholesaleRefusal(t, err, "LM062")
	if _, err := p.Exec(ctx, `TRUNCATE scrap_buyers`); err == nil {
		t.Fatal("the registry is never truncated, not even whole")
	}
	if got := countRows(t, ctx, p, `SELECT count(*) FROM scrap_buyers WHERE id=`+itoa(buyer)); got != 1 {
		t.Fatal("the scrap buyer keeps its row")
	}

	// The table is ready to be named by a later sale document through a simple foreign key.
	if _, err := p.Exec(ctx, `CREATE TABLE scrap_buyer_reference_probe(
 buyer_id bigint NOT NULL REFERENCES scrap_buyers(id))`); err != nil {
		t.Fatalf("a later document must be able to reference the buyer registry: %v", err)
	}
	if _, err := p.Exec(ctx, `INSERT INTO scrap_buyer_reference_probe(buyer_id) VALUES($1)`, buyer); err != nil {
		t.Fatalf("the buyer registry key must be referenceable: %v", err)
	}
	if _, err := p.Exec(ctx, `INSERT INTO scrap_buyer_reference_probe(buyer_id) VALUES($1)`, buyer+999); err == nil {
		t.Fatal("a reference to an unknown buyer must be refused")
	}
}
