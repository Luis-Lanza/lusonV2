package bootstrap_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/fixtures"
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
 'branch_prices',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.branch_location_id,x.catalog_entry_id),'[]'::jsonb) FROM branch_prices x),
 'wholesale_prices',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.catalog_entry_id),'[]'::jsonb) FROM wholesale_prices x),
 'metadata',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.id),'[]'::jsonb) FROM initialization_metadata x),
 'accounts',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.id),'[]'::jsonb) FROM auth_accounts x),
 'settings',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.branch_location_id),'[]'::jsonb) FROM branch_settings x)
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

type expectedImportEntry struct {
	ID             int          `json:"id"`
	Kind           string       `json:"kind"`
	Brand          string       `json:"brand"`
	Model          string       `json:"model"`
	Capacity       json.Number  `json:"capacity_ah"`
	Name           string       `json:"name"`
	SuggestedPrice json.Number  `json:"suggested_price"`
	WholesalePrice *json.Number `json:"wholesale_price"`
}

func expectedImportEntries(t *testing.T) []expectedImportEntry {
	t.Helper()
	var file struct {
		Entries []expectedImportEntry `json:"entries"`
	}
	decoder := json.NewDecoder(bytes.NewReader(fixtures.Catalog))
	if err := decoder.Decode(&file); err != nil {
		t.Fatal("fixture is not readable:", err)
	}
	if len(file.Entries) != 81 {
		t.Fatalf("fixture entries %d, want 81", len(file.Entries))
	}
	return file.Entries
}

func moneyCents(t *testing.T, value interface{ String() string }) int64 {
	t.Helper()
	text := value.String()
	parts := strings.Split(text, ".")
	if len(parts) > 2 || len(parts) == 2 && len(parts[1]) > 2 {
		t.Fatalf("invalid money %q", text)
	}
	whole, err := strconv.ParseInt(parts[0], 10, 64)
	if err != nil {
		t.Fatalf("invalid money %q: %v", text, err)
	}
	fraction := ""
	if len(parts) == 2 {
		fraction = parts[1]
	}
	for len(fraction) < 2 {
		fraction += "0"
	}
	// Every source price has at most two decimals.
	fractionValue, err := strconv.ParseInt(fraction, 10, 64)
	if err != nil {
		t.Fatalf("invalid money %q: %v", text, err)
	}
	return whole*100 + fractionValue
}

func moneyText(cents int64) string {
	return fmt.Sprintf("%d.%02d", cents/100, cents%100)
}

func capacityText(value interface{ String() string }) string {
	text := value.String()
	if strings.Contains(text, ".") {
		text = strings.TrimRight(strings.TrimRight(text, "0"), ".")
	}
	return text
}

// TestImport is the first installation of a clean deployment (S1-S7): the versioned
// locations and real catalog, their prices, the zero balance matrix, the provenance of
// the import and the first administrator, in one transaction, with no listener and no
// route.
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
		for table, want := range map[string]int{
			"locations": 7, "catalog_entries": 81, "catalog_variants": 157,
			"inventory_balances": 1099, "branch_prices": 486, "wholesale_prices": 76,
			"initialization_metadata": 1, "auth_accounts": 7, "branch_settings": 6,
		} {
			if n := scalar(t, p, "SELECT count(*) FROM "+table); n != want {
				t.Fatalf("%s count %d, want %d", table, n, want)
			}
		}
		// The seven places, all active, only their names: warehouse canonical, branches
		// SUC 1..SUC 6 trimmed from the source sheet.
		if n := scalar(t, p, `SELECT count(*) FROM locations WHERE deleted_at IS NULL AND (
 (id=1 AND name='Almacén') OR (id=2 AND name='SUC 1') OR (id=3 AND name='SUC 2') OR
 (id=4 AND name='SUC 3') OR (id=5 AND name='SUC 4') OR (id=6 AND name='SUC 5') OR
 (id=7 AND name='SUC 6'))`); n != 7 {
			t.Fatal("the imported locations must be the seven versioned places")
		}
		if n := scalar(t, p, "SELECT count(*) FROM catalog_entries WHERE kind='battery'"); n != 76 {
			t.Fatalf("battery entries %d, want 76", n)
		}
		if n := scalar(t, p, "SELECT count(*) FROM catalog_entries WHERE kind='other'"); n != 5 {
			t.Fatalf("complementary entries %d, want 5", n)
		}
		if n := scalar(t, p, "SELECT count(DISTINCT brand) FROM catalog_entries WHERE kind='battery'"); n != 8 {
			t.Fatalf("battery brands %d, want 8", n)
		}
		if n := scalar(t, p, "SELECT count(*) FROM catalog_entries WHERE brand='CAR BATTERY' AND model='80D31' AND capacity_ah=80"); n != 1 {
			t.Fatal("doubtful CAR BATTERY 80D31 row not loaded verbatim")
		}
		if n := scalar(t, p, "SELECT count(*) FROM catalog_entries WHERE brand='FM-POWER' AND model='150' AND capacity_ah=150"); n != 1 {
			t.Fatal("doubtful FM-POWER 150 row not loaded verbatim")
		}
		if n := scalar(t, p, "SELECT count(*) FROM catalog_entries WHERE brand='TOYO' AND model='BT50L' AND capacity_ah=50"); n != 1 {
			t.Fatal("doubtful TOYO BT50L row not loaded verbatim")
		}
		if n := scalar(t, p, "SELECT count(*) FROM catalog_entries WHERE brand='TOYO' AND model IN ('BT70','N70') AND capacity_ah=70"); n != 2 {
			t.Fatal("duplicated 70 Ah models not loaded verbatim")
		}
		if n := scalar(t, p, "SELECT count(*) FROM catalog_entries WHERE kind='other' AND name IN ('Agua destilada 1 lts','agua destilada 2 lts','Agua acidulada 1 lts','borne positivo','borne negativo')"); n != 5 {
			t.Fatal("complementary product names not loaded verbatim")
		}

		// Every entry is persisted exactly as the source fixture states it.
		entries := expectedImportEntries(t)
		rows, err := p.Query(ctx, `SELECT id,kind,coalesce(brand,''),coalesce(model,''),coalesce(trim_scale(capacity_ah)::text,''),coalesce(name,'') FROM catalog_entries ORDER BY id`)
		if err != nil {
			t.Fatal(err)
		}
		stored := 0
		for rows.Next() {
			var id int
			var kind, brand, model, capacity, name string
			if err := rows.Scan(&id, &kind, &brand, &model, &capacity, &name); err != nil {
				rows.Close()
				t.Fatal(err)
			}
			want := entries[stored]
			wantCapacity := ""
			if want.Kind == "battery" {
				wantCapacity = capacityText(want.Capacity)
			}
			if id != want.ID || kind != want.Kind || brand != want.Brand || model != want.Model ||
				capacity != wantCapacity || name != want.Name {
				rows.Close()
				t.Fatalf("entry %d differs: got %d %s %q %q %q %q", want.ID, id, kind, brand, model, capacity, name)
			}
			stored++
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			t.Fatal(err)
		}
		rows.Close()
		if stored != 81 {
			t.Fatalf("stored entries %d, want 81", stored)
		}

		// Every battery has its L/R pair and every complementary product its single
		// null-polarity variant, exactly 157 variants.
		variants, err := p.Query(ctx, `SELECT id,catalog_entry_id,coalesce(polarity,'') FROM catalog_variants ORDER BY id`)
		if err != nil {
			t.Fatal(err)
		}
		variantID := 0
		for _, entry := range entries {
			if entry.Kind == "battery" {
				for _, polarity := range []string{"L", "R"} {
					variantID++
					var id, entryID int
					var gotPolarity string
					if !variants.Next() {
						variants.Close()
						t.Fatalf("missing variant %d", variantID)
					}
					if err := variants.Scan(&id, &entryID, &gotPolarity); err != nil {
						variants.Close()
						t.Fatal(err)
					}
					if id != variantID || entryID != entry.ID || gotPolarity != polarity {
						variants.Close()
						t.Fatalf("variant %d differs: got %d %d %q", variantID, id, entryID, gotPolarity)
					}
				}
			} else {
				variantID++
				var id, entryID int
				var gotPolarity string
				if !variants.Next() {
					variants.Close()
					t.Fatalf("missing variant %d", variantID)
				}
				if err := variants.Scan(&id, &entryID, &gotPolarity); err != nil {
					variants.Close()
					t.Fatal(err)
				}
				if id != variantID || entryID != entry.ID || gotPolarity != "" {
					variants.Close()
					t.Fatalf("complementary variant %d differs: got %d %d %q", variantID, id, entryID, gotPolarity)
				}
			}
		}
		if variants.Next() {
			variants.Close()
			t.Fatal("unexpected extra variant")
		}
		if err := variants.Err(); err != nil {
			variants.Close()
			t.Fatal(err)
		}
		variants.Close()
		if variantID != 157 {
			t.Fatalf("variant count %d, want 157", variantID)
		}
		if n := scalar(t, p, "SELECT count(*) FROM catalog_entry_fields"); n != 0 {
			t.Fatal("complementary products must have no custom fields")
		}

		// The matrix the importer writes itself: every place, every variant, zero.
		if n := scalar(t, p, "SELECT count(*) FROM inventory_balances WHERE existing<>0 OR reserved<>0 OR available<>0"); n != 0 {
			t.Fatal("the imported stock matrix must be zero")
		}
		for _, location := range source.Locations {
			if n := scalar(t, p, fmt.Sprintf("SELECT count(*) FROM inventory_balances WHERE location_id=%d", location.ID)); n != 157 {
				t.Fatalf("location %d balance rows %d, want 157", location.ID, n)
			}
		}
		for variant := 1; variant <= 157; variant++ {
			if n := scalar(t, p, fmt.Sprintf("SELECT count(*) FROM inventory_balances WHERE variant_id=%d", variant)); n != 7 {
				t.Fatalf("variant %d balance rows %d, want 7", variant, n)
			}
		}

		// Branch prices: only branches 2..7, batteries suggested=sheet and min=suggested-50,
		// complementary products min=suggested=listed price, identical in every branch.
		if n := scalar(t, p, "SELECT count(*) FROM branch_prices WHERE branch_location_id=1"); n != 0 {
			t.Fatal("the warehouse must never hold a branch price")
		}
		if n := scalar(t, p, "SELECT count(DISTINCT branch_location_id) FROM branch_prices"); n != 6 {
			t.Fatal("branch prices must cover six branches")
		}
		if n := scalar(t, p, "SELECT count(*) FROM branch_prices WHERE min_price<=0 OR suggested_price<min_price"); n != 0 {
			t.Fatal("branch prices must satisfy min > 0 and suggested >= min")
		}
		priceRows, err := p.Query(ctx, `SELECT branch_location_id,catalog_entry_id,min_price::text,suggested_price::text
 FROM branch_prices ORDER BY branch_location_id,catalog_entry_id`)
		if err != nil {
			t.Fatal(err)
		}
		expectedBranchPrices := 0
		for _, branch := range []int{2, 3, 4, 5, 6, 7} {
			for _, entry := range entries {
				expectedBranchPrices++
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
				suggestedCents := moneyCents(t, entry.SuggestedPrice)
				minCents := suggestedCents
				if entry.Kind == "battery" {
					minCents -= 5000
				}
				if gotBranch != branch || gotEntry != entry.ID || gotSuggested != moneyText(suggestedCents) || gotMin != moneyText(minCents) {
					priceRows.Close()
					t.Fatalf("branch price branch %d entry %d differs: got %d/%s/%s want %d/%s/%s",
						branch, entry.ID, gotBranch, gotMin, gotSuggested, branch, moneyText(minCents), moneyText(suggestedCents))
				}
			}
		}
		if priceRows.Next() {
			priceRows.Close()
			t.Fatal("unexpected extra branch price")
		}
		if err := priceRows.Err(); err != nil {
			priceRows.Close()
			t.Fatal(err)
		}
		priceRows.Close()
		if expectedBranchPrices != 486 {
			t.Fatalf("expected branch prices %d, want 486", expectedBranchPrices)
		}
		// Representative literal source values from the sheet.
		if n := scalar(t, p, "SELECT count(*) FROM branch_prices WHERE branch_location_id=2 AND catalog_entry_id=1 AND suggested_price=700.00 AND min_price=650.00"); n != 1 {
			t.Fatal("TOYO NS40ZL branch price not loaded from PRECIOS POR SUCURSAL")
		}
		if n := scalar(t, p, "SELECT count(*) FROM branch_prices WHERE catalog_entry_id=77 AND min_price=5.00 AND suggested_price=5.00"); n != 6 {
			t.Fatal("Agua destilada 1 lts branch prices must be min = suggested = 5.00 in all six branches")
		}

		// Wholesale prices: one row per battery only, from PRECIOS CLIENTES POR MAYOR.
		wholesale, err := p.Query(ctx, `SELECT catalog_entry_id,price::text FROM wholesale_prices ORDER BY catalog_entry_id`)
		if err != nil {
			t.Fatal(err)
		}
		expectedWholesale := 0
		for _, entry := range entries {
			if entry.Kind != "battery" {
				continue
			}
			expectedWholesale++
			if !wholesale.Next() {
				wholesale.Close()
				t.Fatalf("missing wholesale price entry %d", entry.ID)
			}
			var id int
			var price string
			if err := wholesale.Scan(&id, &price); err != nil {
				wholesale.Close()
				t.Fatal(err)
			}
			want := moneyText(moneyCents(t, *entry.WholesalePrice))
			if id != entry.ID || price != want {
				wholesale.Close()
				t.Fatalf("wholesale price entry %d differs: got %d/%s want %s", entry.ID, id, price, want)
			}
		}
		if wholesale.Next() {
			wholesale.Close()
			t.Fatal("unexpected extra wholesale price")
		}
		if err := wholesale.Err(); err != nil {
			wholesale.Close()
			t.Fatal(err)
		}
		wholesale.Close()
		if expectedWholesale != 76 {
			t.Fatalf("expected wholesale rows %d, want 76", expectedWholesale)
		}
		if n := scalar(t, p, "SELECT count(*) FROM wholesale_prices WHERE catalog_entry_id=1 AND price=540.00"); n != 1 {
			t.Fatal("TOYO NS40ZL wholesale price not loaded from PRECIOS CLIENTES POR MAYOR")
		}
		if n := scalar(t, p, "SELECT count(*) FROM wholesale_prices w JOIN catalog_entries e ON e.id=w.catalog_entry_id WHERE e.kind='other'"); n != 0 {
			t.Fatal("complementary products must have no wholesale price")
		}

		// The installation holds no operational movement at all.
		for _, table := range []string{
			"stock_entries", "stock_entry_lines", "stock_adjustments", "stock_adjustment_lines",
			"transfer_requests", "transfer_request_items", "purchases", "branch_closings",
			"sales", "sale_lines", "sale_units", "wholesale_sales", "wholesale_sale_lines",
			"warranty_cases", "warranty_case_events", "proformas", "proforma_lines",
			"suppliers", "supplier_offers", "scrap_sales", "scrap_sale_scrap_lines",
			"scrap_sale_used_lines", "sale_returns", "sale_return_lines",
			"branch_cash_movements", "branch_fund_movements",
		} {
			if n := scalar(t, p, "SELECT count(*) FROM "+table); n != 0 {
				t.Fatalf("table %s has %d rows, want zero", table, n)
			}
		}

		// The provenance is the import, never the fiction of the trial.
		var sourceSHA, fixtureSHA, origin string
		if err := p.QueryRow(ctx, "SELECT source_sha256,fixture_sha256,stock_origin FROM initialization_metadata WHERE id=1").Scan(&sourceSHA, &fixtureSHA, &origin); err != nil {
			t.Fatal(err)
		}
		if sourceSHA != source.Catalog.SourceSHA || fixtureSHA != catalog.FixtureSHA256() || origin != theImportOrigin {
			t.Fatalf("import provenance: %s %s %s", sourceSHA, fixtureSHA, origin)
		}
		if sourceSHA != "8d24a19582c733c663bab7f0efaf182dec6a7c554fea2d7943977cf48297d381" {
			t.Fatalf("source SHA must be the real source file: %s", sourceSHA)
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
		// The first administrator is the account 1 of the warehouse and nothing else;
		// the six branch operators and their commissions are seeded beside it.
		assertSeededStaffInstallation(t, ctx, p, admin.Username)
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
		if session.Identity.AccountID != 1 || session.Identity.Location.ID != 1 || session.Identity.Location.Name != "Almacén" || session.Identity.DisplayName != "ARIEL COSON" {
			t.Fatalf("login assigned %+v", session.Identity)
		}
		if !session.Identity.MustChangePassword {
			t.Fatal("the first administrator must state a new password at first login")
		}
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
		if _, err := p.Exec(ctx, "INSERT INTO locations(id,name) VALUES(2,'SUC 1')"); err != nil {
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
		missing := source
		missing.Locations = source.Locations[:2]
		if err := bootstrap.Import(ctx, p, missing, generatedAdmin(t)); err == nil {
			t.Fatal("a source without its locations must be refused")
		}
		if after := installationSnapshot(t, ctx, p); after != before {
			t.Fatalf("the refusal wrote: %s -> %s", before, after)
		}
	})

	t.Run("an_invalid_admin_is_refused_before_any_row", func(t *testing.T) {
		p := testpg.Open(t)
		apply(t, p)
		before := installationSnapshot(t, ctx, p)
		for _, admin := range []bootstrap.Admin{
			{Username: "", Password: testpg.Random(t)},
			{Username: "admin" + testpg.Random(t)[:9], Password: "short"},
		} {
			if err := bootstrap.Import(ctx, p, source, admin); !errors.Is(err, bootstrap.ErrAdminCredentials) {
				t.Fatalf("invalid admin credentials must be refused by name, got %v", err)
			}
		}
		if after := installationSnapshot(t, ctx, p); after != before {
			t.Fatalf("the refusal wrote: %s -> %s", before, after)
		}
	})

	t.Run("an_invalid_source_price_is_refused_before_any_row", func(t *testing.T) {
		p := testpg.Open(t)
		apply(t, p)
		before := installationSnapshot(t, ctx, p)
		for name, mutate := range map[string]func(*catalog.Entry){
			"empty catalog":        nil,
			"minimum not positive": func(entry *catalog.Entry) { entry.SuggestedPrice = catalog.Decimal("50") },
			"missing wholesale":    func(entry *catalog.Entry) { entry.WholesalePrice = nil },
		} {
			broken := source
			broken.Catalog.Entries = append([]catalog.Entry(nil), source.Catalog.Entries...)
			if mutate == nil {
				broken.Catalog.Entries = broken.Catalog.Entries[:0]
			} else {
				mutate(&broken.Catalog.Entries[0])
			}
			if err := bootstrap.Import(ctx, p, broken, generatedAdmin(t)); err == nil {
				t.Fatalf("%s must be refused", name)
			}
			if after := installationSnapshot(t, ctx, p); after != before {
				t.Fatalf("the refusal for %s wrote: %s -> %s", name, before, after)
			}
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
		for _, p := range []*pgxpool.Pool{seeded, imported} {
			var sourceSHA string
			if err := p.QueryRow(ctx, "SELECT source_sha256 FROM initialization_metadata").Scan(&sourceSHA); err != nil {
				t.Fatal(err)
			}
			if sourceSHA != source.Catalog.SourceSHA {
				t.Fatalf("source SHA %s", sourceSHA)
			}
		}
		if n := scalar(t, imported, "SELECT count(*) FROM inventory_balances WHERE existing=0 AND reserved=0"); n != 1099 {
			t.Fatal("the import must write the zero matrix")
		}
		if n := scalar(t, seeded, "SELECT count(*) FROM inventory_balances WHERE existing=0"); n == 1099 {
			t.Fatal("the trial must keep its invented quantities")
		}
	})

	t.Run("the_widened_constraint_admits_the_import_and_refuses_an_invented_origin", func(t *testing.T) {
		p := testpg.Open(t)
		apply(t, p)
		if _, err := p.Exec(ctx, "INSERT INTO initialization_metadata(id,source_sha256,fixture_sha256,stock_origin) VALUES(1,'source','fixture',$1)", theImportOrigin); err != nil {
			t.Fatalf("the import provenance must be admissible: %v", err)
		}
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
		{"unknown field", `{"locations":` + `[{"id":1,"name":"Almacén","opened_at":"2026-12-05"},{"id":2,"name":"SUC 1"},{"id":3,"name":"SUC 2"},{"id":4,"name":"SUC 3"},{"id":5,"name":"SUC 4"},{"id":6,"name":"SUC 5"},{"id":7,"name":"SUC 6"}]}`},
		{"duplicate key", `{"locations":[{"id":1,"name":"Almacén"},{"id":1,"name":"SUC 1"},{"id":3,"name":"SUC 2"},{"id":4,"name":"SUC 3"},{"id":5,"name":"SUC 4"},{"id":6,"name":"SUC 5"},{"id":7,"name":"SUC 6"}]}`},
		{"missing location", `{"locations":[{"id":1,"name":"Almacén"},{"id":2,"name":"SUC 1"}]}`},
	} {
		t.Run(c.name, func(t *testing.T) {
			if _, err := catalog.DecodeLocations([]byte(c.locations)); err == nil {
				t.Fatalf("accepted %s", c.name)
			}
		})
	}
	if _, err := catalog.Decode([]byte(`{"source_sha256":"` + catalog.SourceSHA + `","sheets":["PRECIOS","INFORMACION DE SUCURSALES","PRODUCTOS COMPLEMENTARIOS"],"counts":{"locations":7,"battery_entries":76,"other_entries":5,"battery_variants":152,"other_variants":5},"entries":[],"imported_at":"2026-12-05"}`)); err == nil {
		t.Fatal("an unknown catalog field must be refused")
	}
}
