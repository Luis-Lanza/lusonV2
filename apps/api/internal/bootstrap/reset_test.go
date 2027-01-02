package bootstrap_test

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/auth"
	"luson/api/internal/bootstrap"
	"luson/api/internal/catalog"
	"luson/api/internal/config"
	"luson/api/internal/db"
	"luson/api/internal/testpg"
)

// fullDatabaseSnapshot hashes every row of every public table, ordered by the
// row's own JSON text so two reads of the same data compare equal. A refusal or a
// rollback must leave this value exactly as it was, not merely the installation
// tables, because a wipe that had begun could otherwise leave debris elsewhere.
func fullDatabaseSnapshot(t *testing.T, ctx context.Context, p *pgxpool.Pool) string {
	t.Helper()
	rows, err := p.Query(ctx, "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")
	if err != nil {
		t.Fatal(err)
	}
	var tables []string
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			rows.Close()
			t.Fatal(err)
		}
		tables = append(tables, name)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		t.Fatal(err)
	}
	rows.Close()
	sum := sha256.New()
	for _, table := range tables {
		var content string
		query := fmt.Sprintf("SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text),'[]'::jsonb)::text FROM %s x", pgx.Identifier{table}.Sanitize())
		if err := p.QueryRow(ctx, query).Scan(&content); err != nil {
			t.Fatalf("snapshot %s: %v", table, err)
		}
		fmt.Fprintf(sum, "%s=%s\n", table, content)
	}
	return hex.EncodeToString(sum.Sum(nil))
}

// seedLegacy builds an installation that already ran with old-style data: trial
// balances, three accounts, an extra branch, an extra battery and its variants,
// branch and wholesale prices, a supplier and offer, a stock ingress and a retail
// sale. A reset must remove every one of those rows, not only the counts.
func seedLegacy(t *testing.T, ctx context.Context, p *pgxpool.Pool) {
	t.Helper()
	if err := db.Apply(ctx, p); err != nil {
		t.Fatal(err)
	}
	if err := bootstrap.Seed(ctx, p, config.LocalTrial); err != nil {
		t.Fatal(err)
	}
	credentials := make([]bootstrap.Credentials, 3)
	for i := range credentials {
		credentials[i] = bootstrap.Credentials{Username: "u" + testpg.Random(t)[:20], Password: testpg.Random(t)}
	}
	if err := bootstrap.Provision(ctx, p, credentials); err != nil {
		t.Fatal(err)
	}

	tx, err := p.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	for _, statement := range []string{
		"INSERT INTO locations(id,name) VALUES(8,'SUC 7')",
	} {
		if _, err := tx.Exec(ctx, statement); err != nil {
			t.Fatal(err)
		}
	}
	var extraEntry int
	if err := tx.QueryRow(ctx, "INSERT INTO catalog_entries(brand,model,capacity_ah) VALUES('ANTIGUA','VIEJO','40') RETURNING id").Scan(&extraEntry); err != nil {
		t.Fatal(err)
	}
	for _, polarity := range []string{"L", "R"} {
		if _, err := tx.Exec(ctx, "INSERT INTO catalog_variants(catalog_entry_id,polarity) VALUES($1,$2)", extraEntry, polarity); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := tx.Exec(ctx, "INSERT INTO branch_prices(branch_location_id,catalog_entry_id,min_price,suggested_price,updated_by_account_id) VALUES(2,1,500.00,600.00,2)"); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, "INSERT INTO wholesale_prices(catalog_entry_id,price,updated_by_account_id) VALUES(1,500.00,1)"); err != nil {
		t.Fatal(err)
	}
	var supplier int
	if err := tx.QueryRow(ctx, "INSERT INTO suppliers(name) VALUES('PROVEEDOR ANTIGUO') RETURNING id").Scan(&supplier); err != nil {
		t.Fatal(err)
	}
	for _, entryID := range []int{extraEntry, 1} {
		if _, err := tx.Exec(ctx, "INSERT INTO supplier_offers(supplier_id,catalog_entry_id) VALUES($1,$2)", supplier, entryID); err != nil {
			t.Fatal(err)
		}
	}
	var entry int
	if err := tx.QueryRow(ctx, "INSERT INTO stock_entries(operation_key,location_id,supplier_id,created_by_account_id) VALUES('legacy-reset-entry-0001',1,$1,1) RETURNING id", supplier).Scan(&entry); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, "INSERT INTO stock_entry_lines(entry_id,variant_id,quantity) VALUES($1,1,5)", entry); err != nil {
		t.Fatal(err)
	}
	var sale int
	if err := tx.QueryRow(ctx, "INSERT INTO sales(branch_location_id,cash_amount,customer_name,customer_phone,customer_document,total,created_by_account_id) VALUES(2,600.00,'CLIENTE ANTIGUO','70000000','LEGACY-1',600.00,2) RETURNING id").Scan(&sale); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, "INSERT INTO sale_lines(sale_id,variant_id,quantity,unit_price) VALUES($1,1,1,600.00)", sale); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, "INSERT INTO sale_units(sale_id,variant_id,unit_ordinal,serial_number) VALUES($1,1,1,'LEGACY-SERIAL-0001')", sale); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
}

// TestResetAndImport is T2 (S8): the wipe of the current database content and the
// load of the real dataset through the same first-installation procedure, refused
// without the database's own name and atomic when anything fails.
func TestResetAndImport(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	source := theSource(t)
	scalar := func(t *testing.T, p *pgxpool.Pool, query string) int {
		t.Helper()
		var n int
		if err := p.QueryRow(ctx, query).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}

	t.Run("wrong_or_missing_confirmation_refuses_before_any_write", func(t *testing.T) {
		p := testpg.Open(t)
		seedLegacy(t, ctx, p)
		before := fullDatabaseSnapshot(t, ctx, p)
		database := p.Config().ConnConfig.Database
		admin := generatedAdmin(t)
		for name, confirmation := range map[string]string{
			"empty":        "",
			"empty target": database,
			"wrong word":   "not-" + database,
		} {
			if name == "empty target" {
				if err := bootstrap.ResetAndImport(ctx, p, source, admin, confirmation, ""); !errors.Is(err, bootstrap.ErrResetConfirmation) {
					t.Fatalf("%s: confirmation must be refused by name, got %v", name, err)
				}
			} else {
				if err := bootstrap.ResetAndImport(ctx, p, source, admin, confirmation, database); !errors.Is(err, bootstrap.ErrResetConfirmation) {
					t.Fatalf("%s: confirmation must be refused by name, got %v", name, err)
				}
			}
			if after := fullDatabaseSnapshot(t, ctx, p); after != before {
				t.Fatalf("%s: the refused reset wrote to the database", name)
			}
		}
	})

	t.Run("confirmed_reset_removes_every_old_row_and_loads_the_real_dataset", func(t *testing.T) {
		p := testpg.Open(t)
		seedLegacy(t, ctx, p)
		database := p.Config().ConnConfig.Database
		admin := generatedAdmin(t)
		if err := bootstrap.ResetAndImport(ctx, p, source, admin, database, database); err != nil {
			t.Fatalf("confirmed reset refused: %v", err)
		}
		for table, want := range map[string]int{
			"locations": 7, "catalog_entries": 81, "catalog_variants": 157,
			"inventory_balances": 1099, "branch_prices": 486, "wholesale_prices": 76,
			"initialization_metadata": 1, "auth_accounts": 7, "branch_settings": 6, "schema_migrations": 101,
			"suppliers": 0, "supplier_offers": 0, "stock_entries": 0, "stock_entry_lines": 0,
			"sales": 0, "sale_lines": 0, "auth_sessions": 0,
		} {
			if n := scalar(t, p, "SELECT count(*) FROM "+table); n != want {
				t.Fatalf("%s count %d, want %d", table, n, want)
			}
		}
		// The old branch, old battery identity and the old accounts are gone, not
		// merely outnumbered.
		if n := scalar(t, p, "SELECT count(*) FROM locations WHERE id=8 OR name='SUC 7'"); n != 0 {
			t.Fatal("old extra branch survived the reset")
		}
		if n := scalar(t, p, "SELECT count(*) FROM catalog_entries WHERE brand='ANTIGUA' OR id NOT BETWEEN 1 AND 81"); n != 0 {
			t.Fatal("old extra catalog entry survived the reset")
		}
		assertSeededStaffInstallation(t, ctx, p, admin.Username)
		if n := scalar(t, p, "SELECT count(*) FROM auth_accounts WHERE username LIKE 'u%'"); n != 0 {
			t.Fatal("old accounts survived the reset")
		}
		// Every balance is the zero matrix the import writes, including the places
		// where the old trial held nonzero stock.
		if n := scalar(t, p, "SELECT count(*) FROM inventory_balances WHERE existing<>0 OR reserved<>0 OR available<>0"); n != 0 {
			t.Fatal("the reset left nonzero stock")
		}
		for _, location := range source.Locations {
			if n := scalar(t, p, fmt.Sprintf("SELECT count(*) FROM inventory_balances WHERE location_id=%d", location.ID)); n != 157 {
				t.Fatalf("location %d balance rows %d, want 157", location.ID, n)
			}
		}
		// The prices are the real source values, not the old rows. Check every
		// branch price against the fixture.
		entries := expectedImportEntries(t)
		priceRows, err := p.Query(ctx, `SELECT branch_location_id,catalog_entry_id,min_price::text,suggested_price::text
 FROM branch_prices ORDER BY branch_location_id,catalog_entry_id`)
		if err != nil {
			t.Fatal(err)
		}
		count := 0
		for _, branch := range []int{2, 3, 4, 5, 6, 7} {
			for _, entry := range entries {
				count++
				if !priceRows.Next() {
					priceRows.Close()
					t.Fatalf("missing branch price branch %d entry %d", branch, entry.ID)
				}
				var gotBranch, gotEntry int
				var gotMin, gotSuggested string
				if err := priceRows.Scan(&gotBranch, &gotEntry, &gotMin, &gotSuggested); err != nil {
					priceRows.Close()
					t.Fatal(err)
				}
				suggested := moneyCents(t, entry.SuggestedPrice)
				minimum := suggested
				if entry.Kind == "battery" {
					minimum -= 5000
				}
				if gotBranch != branch || gotEntry != entry.ID || gotSuggested != moneyText(suggested) || gotMin != moneyText(minimum) {
					priceRows.Close()
					t.Fatalf("branch price branch %d entry %d differs: got %d/%d/%s/%s want %d/%d/%s/%s", branch, entry.ID, gotBranch, gotEntry, gotMin, gotSuggested, branch, entry.ID, moneyText(minimum), moneyText(suggested))
				}
			}
		}
		if priceRows.Next() {
			priceRows.Close()
			t.Fatal("unexpected extra branch price")
		}
		priceRows.Close()
		if count != 486 {
			t.Fatalf("expected branch prices %d, want 486", count)
		}
		wholesaleRows, err := p.Query(ctx, `SELECT catalog_entry_id,price::text FROM wholesale_prices ORDER BY catalog_entry_id`)
		if err != nil {
			t.Fatal(err)
		}
		wholesale := 0
		for _, entry := range entries {
			if entry.Kind != "battery" {
				continue
			}
			wholesale++
			if !wholesaleRows.Next() {
				wholesaleRows.Close()
				t.Fatalf("missing wholesale price entry %d", entry.ID)
			}
			var id int
			var price string
			if err := wholesaleRows.Scan(&id, &price); err != nil {
				wholesaleRows.Close()
				t.Fatal(err)
			}
			if id != entry.ID || price != moneyText(moneyCents(t, *entry.WholesalePrice)) {
				wholesaleRows.Close()
				t.Fatalf("wholesale price entry %d differs: got %d/%s", entry.ID, id, price)
			}
		}
		wholesaleRows.Close()
		if wholesale != 76 {
			t.Fatalf("expected wholesale rows %d, want 76", wholesale)
		}
		// No operational movement or document of the old installation remains.
		for _, table := range []string{
			"stock_entries", "stock_entry_lines", "stock_adjustments", "stock_adjustment_lines",
			"transfer_requests", "transfer_request_items", "purchases", "branch_closings",
			"sales", "sale_lines", "sale_units", "wholesale_sales", "wholesale_sale_lines",
			"warranty_cases", "warranty_case_events", "proformas", "proforma_lines",
			"suppliers", "supplier_offers", "scrap_sales", "scrap_sale_scrap_lines",
			"sale_returns", "sale_return_lines", "branch_cash_movements", "branch_fund_movements",
		} {
			if n := scalar(t, p, "SELECT count(*) FROM "+table); n != 0 {
				t.Fatalf("table %s has %d rows after reset, want zero", table, n)
			}
		}
		var sourceSHA, fixtureSHA, origin string
		if err := p.QueryRow(ctx, "SELECT source_sha256,fixture_sha256,stock_origin FROM initialization_metadata WHERE id=1").Scan(&sourceSHA, &fixtureSHA, &origin); err != nil {
			t.Fatal(err)
		}
		if sourceSHA != source.Catalog.SourceSHA || fixtureSHA != catalog.FixtureSHA256() || origin != theImportOrigin {
			t.Fatalf("reset provenance: %s %s %s", sourceSHA, fixtureSHA, origin)
		}
		if err := db.Check(ctx, p); err != nil {
			t.Fatal(err)
		}
		if err := bootstrap.Check(ctx, p); err != nil {
			t.Fatalf("a complete reset must satisfy the installation check: %v", err)
		}
		// The recreated schema still carries its guards: a guarded table cannot be
		// truncated or deleted from, and the first administrator logs in as account 1.
		if _, err := p.Exec(ctx, "TRUNCATE branch_prices"); err == nil {
			t.Fatal("the reset did not restore the guarded-table triggers")
		}
		service, err := auth.New(p, nil)
		if err != nil {
			t.Fatal(err)
		}
		session, _, err := service.Login(ctx, admin.Username, admin.Password, "10.0.0.1", "")
		if err != nil {
			t.Fatalf("the reset first administrator must log in: %v", err)
		}
		if session.Identity.AccountID != 1 || session.Identity.Location.ID != 1 || session.Identity.Location.Name != "Almacén" || session.Identity.DisplayName != "ARIEL COSON" || !session.Identity.MustChangePassword {
			t.Fatalf("login assigned %+v", session.Identity)
		}
	})

	t.Run("normal_import_without_confirmation_keeps_refusing_existing_accounts", func(t *testing.T) {
		p := testpg.Open(t)
		seedLegacy(t, ctx, p)
		before := fullDatabaseSnapshot(t, ctx, p)
		if err := bootstrap.Import(ctx, p, source, generatedAdmin(t)); !errors.Is(err, bootstrap.ErrAccountsExist) {
			t.Fatalf("normal import must keep refusing existing accounts by name, got %v", err)
		}
		if after := fullDatabaseSnapshot(t, ctx, p); after != before {
			t.Fatal("the refused normal import wrote to the database")
		}
	})

	t.Run("a_failed_reset_does_not_leave_a_complete_looking_installation", func(t *testing.T) {
		t.Run("failed migration reapply rolls back the old installation", func(t *testing.T) {
			p := testpg.Open(t)
			seedLegacy(t, ctx, p)
			before := fullDatabaseSnapshot(t, ctx, p)
			database := p.Config().ConnConfig.Database
			if _, err := p.Exec(ctx, `CREATE SCHEMA reset_probe;
CREATE FUNCTION reset_probe.refuse_migration() RETURNS event_trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_event_trigger_ddl_commands()
               WHERE command_tag = 'CREATE TABLE' AND object_identity = 'public.locations') THEN
        RAISE EXCEPTION 'reset probe refuses migration reapply';
    END IF;
END $$;
CREATE EVENT TRIGGER reset_probe_refuse_migration ON ddl_command_end
EXECUTE FUNCTION reset_probe.refuse_migration()`); err != nil {
				t.Fatal(err)
			}
			err := bootstrap.ResetAndImport(ctx, p, source, generatedAdmin(t), database, database)
			if err == nil || errors.Is(err, bootstrap.ErrResetConfirmation) {
				t.Fatalf("a failed migration reapply must be reported, got %v", err)
			}
			if after := fullDatabaseSnapshot(t, ctx, p); after != before {
				t.Fatal("a failed reset left the old installation changed")
			}
			// The old installation is still the old one, not a half-new import that
			// pretends to be complete: its old accounts remain and a normal install
			// still refuses.
			if n := scalar(t, p, "SELECT count(*) FROM locations WHERE id=8"); n != 1 {
				t.Fatal("failed reset dropped the old branch")
			}
			if err := bootstrap.Import(ctx, p, source, generatedAdmin(t)); !errors.Is(err, bootstrap.ErrAccountsExist) {
				t.Fatalf("failed reset left a complete-looking new installation: %v", err)
			}
		})

		t.Run("failed import rolls back the migrated schema", func(t *testing.T) {
			p := testpg.Open(t)
			seedLegacy(t, ctx, p)
			before := fullDatabaseSnapshot(t, ctx, p)
			database := p.Config().ConnConfig.Database
			if _, err := p.Exec(ctx, `CREATE SCHEMA reset_probe;
CREATE FUNCTION reset_probe.fail_balance() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'reset probe refuses imported balances';
END $$;
CREATE FUNCTION reset_probe.arm_balance_failure() RETURNS event_trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_event_trigger_ddl_commands()
               WHERE command_tag = 'CREATE TABLE' AND object_identity = 'public.inventory_balances') THEN
        EXECUTE 'CREATE TRIGGER reset_probe_fail_balance BEFORE INSERT ON public.inventory_balances FOR EACH ROW EXECUTE FUNCTION reset_probe.fail_balance()';
    END IF;
END $$;
CREATE EVENT TRIGGER reset_probe_arm_balance_failure ON ddl_command_end
EXECUTE FUNCTION reset_probe.arm_balance_failure()`); err != nil {
				t.Fatal(err)
			}
			err := bootstrap.ResetAndImport(ctx, p, source, generatedAdmin(t), database, database)
			if err == nil || errors.Is(err, bootstrap.ErrResetConfirmation) {
				t.Fatalf("a failed import must be reported, got %v", err)
			}
			if after := fullDatabaseSnapshot(t, ctx, p); after != before {
				t.Fatal("a failed import left the old installation changed")
			}
			// Not a half-installed new schema: the old accounts remain, the old
			// metadata remains, and the new import cannot be mistaken for complete.
			if n := scalar(t, p, "SELECT count(*) FROM auth_accounts"); n != 3 {
				t.Fatalf("failed import left %d accounts, want the old 3", n)
			}
			if n := scalar(t, p, "SELECT count(*) FROM initialization_metadata WHERE stock_origin='fictional-local-trial-v1'"); n != 1 {
				t.Fatal("failed import replaced the old provenance")
			}
			if err := bootstrap.Check(ctx, p); err != nil {
				t.Fatalf("failed import left the old installation invalid: %v", err)
			}
		})
	})
}
