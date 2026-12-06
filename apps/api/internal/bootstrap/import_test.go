package bootstrap_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/auth"
	"luson/api/internal/bootstrap"
	"luson/api/internal/catalog"
	"luson/api/internal/config"
	"luson/api/internal/db"
	"luson/api/internal/testpg"
)

// theImportOrigin is the provenance a first installation from the versioned files
// records: the catalog and the locations this repository versions, imported with the
// zero balance matrix. It is stated here, once, so the migration and the Go side are
// compared by a test instead of by memory.
const theImportOrigin = "versioned-catalog-import-v1"

// installationSnapshot returns every row the installation procedure owns as one text.
// "Writes nothing" is then an equality of the whole dataset, not of six counts: a
// changed name, a duplicated key or a rewritten quantity all change the snapshot.
func installationSnapshot(t *testing.T, ctx context.Context, p *pgxpool.Pool) string {
	t.Helper()
	var snapshot string
	err := p.QueryRow(ctx, `SELECT jsonb_build_object(
 'locations',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.id),'[]'::jsonb) FROM locations x),
 'entries',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.id),'[]'::jsonb) FROM catalog_entries x),
 'variants',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.id),'[]'::jsonb) FROM catalog_variants x),
 'balances',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.location_id,x.variant_id),'[]'::jsonb) FROM inventory_balances x),
 'metadata',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.id),'[]'::jsonb) FROM initialization_metadata x),
 'accounts',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.id),'[]'::jsonb) FROM auth_accounts x)
)::text`).Scan(&snapshot)
	if err != nil {
		t.Fatal(err)
	}
	return snapshot
}

// theSource reads the one versioned source, exactly as the procedure does.
func theSource(t *testing.T) catalog.Source {
	t.Helper()
	source, err := catalog.LoadSource()
	if err != nil {
		t.Fatal("the versioned source must decode:", err)
	}
	return source
}

// generatedAdmin is a private, generated administrator for one isolated database,
// never an operational credential.
func generatedAdmin(t *testing.T) bootstrap.Admin {
	t.Helper()
	return bootstrap.Admin{Username: "admin" + testpg.Random(t)[:9], Password: testpg.Random(t)}
}

// TestImport is the first installation of a clean deployment (S1): the versioned
// locations and catalog, the zero balance matrix, the provenance of the import and the
// first administrator, in one transaction, with no listener and no route.
func TestImport(t *testing.T) {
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
	apply := func(t *testing.T, p *pgxpool.Pool) {
		t.Helper()
		if err := db.Apply(ctx, p); err != nil {
			t.Fatal(err)
		}
	}
	install := func(t *testing.T, p *pgxpool.Pool) bootstrap.Admin {
		t.Helper()
		apply(t, p)
		admin := generatedAdmin(t)
		if err := bootstrap.Import(ctx, p, source, admin); err != nil {
			t.Fatal(err)
		}
		return admin
	}

	t.Run("a_clean_database_provisions_and_then_authenticates_its_first_administrator", func(t *testing.T) {
		p := testpg.Open(t)
		admin := install(t, p)
		for table, want := range map[string]int{"locations": 3, "catalog_entries": 95, "catalog_variants": 190, "inventory_balances": 570, "initialization_metadata": 1, "auth_accounts": 1} {
			if n := scalar(t, p, "SELECT count(*) FROM "+table); n != want {
				t.Fatalf("%s count %d, want %d", table, n, want)
			}
		}
		// The matrix the importer writes itself: every place, every variant, zero.
		if n := scalar(t, p, "SELECT count(*) FROM inventory_balances WHERE existing<>0 OR reserved<>0 OR available<>0"); n != 0 {
			t.Fatal("the imported stock matrix must be zero")
		}
		if n := scalar(t, p, "SELECT count(*) FROM locations WHERE (id=1 AND name='Almacén') OR (id=2 AND name='Sucursal A') OR (id=3 AND name='Sucursal B')"); n != 3 {
			t.Fatal("the imported locations must be the versioned ones")
		}
		// The provenance is the import, never the fiction of the trial.
		var sourceSHA, fixtureSHA, origin string
		if err := p.QueryRow(ctx, "SELECT source_sha256,fixture_sha256,stock_origin FROM initialization_metadata WHERE id=1").Scan(&sourceSHA, &fixtureSHA, &origin); err != nil {
			t.Fatal(err)
		}
		if sourceSHA != source.Catalog.SourceSHA || fixtureSHA != catalog.FixtureSHA256() || origin != theImportOrigin {
			t.Fatalf("import provenance: %s %s %s", sourceSHA, fixtureSHA, origin)
		}
		// `migrate check` and the server's startup accept this installation, and the trial
		// seed cannot take it over: the installation declares the import's provenance.
		if err := db.Check(ctx, p); err != nil {
			t.Fatal(err)
		}
		if err := bootstrap.Check(ctx, p); err != nil {
			t.Fatalf("a complete import must satisfy the installation check: %v", err)
		}
		if err := bootstrap.Seed(ctx, p, config.LocalTrial); err == nil {
			t.Fatal("the trial seed must refuse an imported installation")
		}
		// The first administrator is the account 1 of the warehouse and nothing else.
		if n := scalar(t, p, "SELECT count(*) FROM auth_accounts WHERE id=1 AND location_id=1 AND enabled AND must_change_password"); n != 1 {
			t.Fatal("the first administrator must be the enabled account 1 of the warehouse")
		}
		// A first installation creates no session: login is the existing authenticated
		// route's act, and the procedure opens no listener of its own.
		if n := scalar(t, p, "SELECT count(*) FROM auth_sessions"); n != 0 {
			t.Fatal("the installation must not create a session")
		}
		// The login the documented procedure promises: 200 for the administrator, who
		// states a new password and then holds the administrator authority.
		service, err := auth.New(p, nil)
		if err != nil {
			t.Fatal(err)
		}
		session, token, err := service.Login(ctx, admin.Username, admin.Password, "10.0.0.1", "")
		if err != nil {
			t.Fatalf("the first administrator must log in: %v", err)
		}
		if session.Identity.AccountID != 1 || session.Identity.Location.ID != 1 || session.Identity.Location.Name != "Almacén" {
			t.Fatalf("login assigned %+v", session.Identity)
		}
		if !session.Identity.MustChangePassword {
			t.Fatal("the first administrator must state a new password at first login")
		}
		// The provisional password cannot administer anything, and the stated one can.
		if err := service.Administrator(ctx, token); !errors.Is(err, auth.ErrAdminForbidden) {
			t.Fatalf("the provisional password must not administer: %v", err)
		}
		next := testpg.Random(t)
		if err := service.ChangePassword(ctx, token, admin.Password, next); err != nil {
			t.Fatalf("the first administrator must state a new password: %v", err)
		}
		if _, token, err = service.Login(ctx, admin.Username, next, "10.0.0.1", ""); err != nil {
			t.Fatal(err)
		}
		if err := service.Administrator(ctx, token); err != nil {
			t.Fatalf("the first account must hold administrator authority: %v", err)
		}
	})

	t.Run("the_second_run_writes_nothing_and_duplicates_nothing", func(t *testing.T) {
		p := testpg.Open(t)
		admin := install(t, p)
		before := installationSnapshot(t, ctx, p)
		if err := bootstrap.Import(ctx, p, source, generatedAdmin(t)); !errors.Is(err, bootstrap.ErrAccountsExist) {
			t.Fatalf("the second run must refuse by name, got %v", err)
		}
		if after := installationSnapshot(t, ctx, p); after != before {
			t.Fatalf("the second run wrote: %s -> %s", before, after)
		}
		// The procedure's own refusal is also the record of the first one: the account
		// it created is untouched and still authenticates.
		service, err := auth.New(p, nil)
		if err != nil {
			t.Fatal(err)
		}
		if _, _, err := service.Login(ctx, admin.Username, admin.Password, "10.0.0.1", ""); err != nil {
			t.Fatal("the refusal must not disturb the installation it protects")
		}
	})

	t.Run("existing_accounts_refuse_by_name_before_any_row", func(t *testing.T) {
		p := testpg.Open(t)
		apply(t, p)
		hash, err := auth.HashPassword(testpg.Random(t))
		if err != nil {
			t.Fatal(err)
		}
		if _, err := p.Exec(ctx, "INSERT INTO locations(id,name) VALUES(1,'Almacén')"); err != nil {
			t.Fatal(err)
		}
		if _, err := p.Exec(ctx, "INSERT INTO auth_accounts(id,location_id,username,password_hash) VALUES(1,1,$1,$2)", "admin"+testpg.Random(t)[:9], hash); err != nil {
			t.Fatal(err)
		}
		before := installationSnapshot(t, ctx, p)
		if err := bootstrap.Import(ctx, p, source, generatedAdmin(t)); !errors.Is(err, bootstrap.ErrAccountsExist) {
			t.Fatalf("an existing operator must be refused by name, got %v", err)
		}
		if after := installationSnapshot(t, ctx, p); after != before {
			t.Fatalf("the refusal wrote: %s -> %s", before, after)
		}
	})

	t.Run("a_partial_dataset_is_refused_and_leaves_nothing_behind", func(t *testing.T) {
		p := testpg.Open(t)
		apply(t, p)
		if _, err := p.Exec(ctx, "INSERT INTO locations(id,name) VALUES(2,'Sucursal A')"); err != nil {
			t.Fatal(err)
		}
		before := installationSnapshot(t, ctx, p)
		err := bootstrap.Import(ctx, p, source, generatedAdmin(t))
		if err == nil || errors.Is(err, bootstrap.ErrAccountsExist) {
			t.Fatalf("a partial dataset must be refused as partial, got %v", err)
		}
		if after := installationSnapshot(t, ctx, p); after != before {
			t.Fatalf("the refusal wrote: %s -> %s", before, after)
		}
	})

	t.Run("a_duplicate_key_is_refused_and_leaves_nothing_behind", func(t *testing.T) {
		p := testpg.Open(t)
		apply(t, p)
		broken := source
		broken.Locations = append([]catalog.Location(nil), source.Locations...)
		broken.Locations[1].ID = broken.Locations[0].ID
		before := installationSnapshot(t, ctx, p)
		if err := bootstrap.Import(ctx, p, broken, generatedAdmin(t)); err == nil {
			t.Fatal("a duplicate identity must be refused")
		}
		if after := installationSnapshot(t, ctx, p); after != before {
			t.Fatalf("the refusal wrote: %s -> %s", before, after)
		}
		// The same for a duplicated catalog identity: one transaction, one rollback.
		duplicated := source
		duplicated.Catalog.Entries = append([]catalog.Entry(nil), source.Catalog.Entries...)
		duplicated.Catalog.Entries[1].ID = duplicated.Catalog.Entries[0].ID
		if err := bootstrap.Import(ctx, p, duplicated, generatedAdmin(t)); err == nil {
			t.Fatal("a duplicate catalog identity must be refused")
		}
		if after := installationSnapshot(t, ctx, p); after != before {
			t.Fatalf("the refusal wrote: %s -> %s", before, after)
		}
	})

	t.Run("a_source_without_its_locations_is_refused_and_leaves_nothing_behind", func(t *testing.T) {
		p := testpg.Open(t)
		apply(t, p)
		before := installationSnapshot(t, ctx, p)
		// A file that lost a place decodes to a source with two of them, or to none at
		// all; either way the procedure refuses and the transaction leaves no row.
		missing := source
		missing.Locations = source.Locations[:2]
		if err := bootstrap.Import(ctx, p, missing, generatedAdmin(t)); err == nil {
			t.Fatal("a source without its locations must be refused")
		}
		if after := installationSnapshot(t, ctx, p); after != before {
			t.Fatalf("the refusal wrote: %s -> %s", before, after)
		}
	})

	t.Run("an_injected_failure_leaves_nothing_behind", func(t *testing.T) {
		p := testpg.Open(t)
		apply(t, p)
		if _, err := p.Exec(ctx, `CREATE FUNCTION fail_import() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected failure'; END $$; CREATE TRIGGER fail_import BEFORE INSERT ON inventory_balances FOR EACH ROW EXECUTE FUNCTION fail_import()`); err != nil {
			t.Fatal(err)
		}
		before := installationSnapshot(t, ctx, p)
		if err := bootstrap.Import(ctx, p, source, generatedAdmin(t)); err == nil {
			t.Fatal("an injected failure must be reported")
		}
		if after := installationSnapshot(t, ctx, p); after != before {
			t.Fatalf("the failed installation committed: %s -> %s", before, after)
		}
	})

	t.Run("the_seed_and_the_importer_share_one_source", func(t *testing.T) {
		seeded := testpg.Open(t)
		apply(t, seeded)
		if err := bootstrap.Seed(ctx, seeded, config.LocalTrial); err != nil {
			t.Fatal(err)
		}
		imported := testpg.Open(t)
		install(t, imported)
		// The locations and the catalog are the same source, so the two procedures
		// produce the same places, batteries and polarities: only the quantities and
		// the provenance differ, by design.
		for _, table := range []struct{ name, order string }{
			{"locations", "id"},
			{"catalog_entries", "id"},
			{"catalog_variants", "id"},
		} {
			var from, to string
			query := "SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x." + table.order + "),'[]'::jsonb)::text FROM " + table.name + " x"
			if err := seeded.QueryRow(ctx, query).Scan(&from); err != nil {
				t.Fatal(err)
			}
			if err := imported.QueryRow(ctx, query).Scan(&to); err != nil {
				t.Fatal(err)
			}
			if from != to {
				t.Fatalf("%s differs between the seed and the importer: %s / %s", table.name, from, to)
			}
		}
		// The same source means the same provenance of the source itself.
		for _, p := range []*pgxpool.Pool{seeded, imported} {
			var sourceSHA string
			if err := p.QueryRow(ctx, "SELECT source_sha256 FROM initialization_metadata").Scan(&sourceSHA); err != nil {
				t.Fatal(err)
			}
			if sourceSHA != source.Catalog.SourceSHA {
				t.Fatalf("source SHA %s", sourceSHA)
			}
		}
		// The one difference the two procedures are allowed: the trial invented its
		// quantities and the import starts every one of them at zero.
		if n := scalar(t, imported, "SELECT count(*) FROM inventory_balances WHERE existing=0 AND reserved=0"); n != 570 {
			t.Fatal("the import must write the zero matrix")
		}
		if n := scalar(t, seeded, "SELECT count(*) FROM inventory_balances WHERE existing=0"); n == 570 {
			t.Fatal("the trial must keep its invented quantities")
		}
	})

	t.Run("the_widened_constraint_admits_the_import_and_refuses_an_invented_origin", func(t *testing.T) {
		p := testpg.Open(t)
		apply(t, p)
		// The value the importer writes is admissible beside the trial's.
		if _, err := p.Exec(ctx, "INSERT INTO initialization_metadata(id,source_sha256,fixture_sha256,stock_origin) VALUES(1,'source','fixture',$1)", theImportOrigin); err != nil {
			t.Fatalf("the import provenance must be admissible: %v", err)
		}
		// An origin nobody can justify is refused by the same constraint, by name.
		q := testpg.Open(t)
		apply(t, q)
		_, err := q.Exec(ctx, "INSERT INTO initialization_metadata(id,source_sha256,fixture_sha256,stock_origin) VALUES(1,'source','fixture','acme-internal-2026')")
		refuse(t, err, "23514", "initialization_metadata_stock_origin_check")
	})
}

// The versioned source is refused by its decoder, before any database is reached: a
// malformed file, an unknown field, a duplicate key and a missing location are defects of
// the file, so `internal/catalog` refuses them without a connection. This test states the
// seam the procedure uses, so the refusal cannot quietly move behind the connection.
func TestImportRefusesAnInvalidSourceBeforeWriting(t *testing.T) {
	if _, err := catalog.LoadSource(); err != nil {
		t.Fatal("the versioned source must decode")
	}
	for _, c := range []struct{ name, locations string }{
		{"malformed", `{"locations": [`},
		{"unknown field", `{"locations":[{"id":1,"name":"Almacén","opened_at":"2026-12-05"},{"id":2,"name":"Sucursal A"},{"id":3,"name":"Sucursal B"}]}`},
		{"duplicate key", `{"locations":[{"id":1,"name":"Almacén"},{"id":1,"name":"Sucursal A"},{"id":3,"name":"Sucursal B"}]}`},
		{"missing location", `{"locations":[{"id":1,"name":"Almacén"},{"id":2,"name":"Sucursal A"}]}`},
	} {
		t.Run(c.name, func(t *testing.T) {
			if _, err := catalog.DecodeLocations([]byte(c.locations)); err == nil {
				t.Fatalf("accepted %s", c.name)
			}
		})
	}
	if _, err := catalog.Decode([]byte(`{"source_sha256":"` + catalog.SourceSHA + `","sheet":"baae de datos","nonempty_triplets":101,"excluded_headers":[],"entries":[],"imported_at":"2026-12-05"}`)); err == nil {
		t.Fatal("an unknown catalog field must be refused")
	}
}
