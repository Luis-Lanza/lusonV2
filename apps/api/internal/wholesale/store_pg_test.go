package wholesale_test

import (
	"context"
	"errors"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/auth"
	"luson/api/internal/bootstrap"
	"luson/api/internal/config"
	"luson/api/internal/testpg"
	"luson/api/internal/wholesale"
)

// wholesaleFixture provisions the isolated database exactly like the price and
// supplier stores do. Without an admitted LUSON_TEST_PG_MANIFEST every database test
// below fails closed at testpg.Open and that is the expected local outcome.
//
// It waits for the fixture to serve PostgreSQL first (fixture_ready_test.go): the fixture
// is announced ready while the image's temporary server still owns the unix socket and
// nothing listens on 5432 yet, and testpg.Open connects exactly once and reports a refused
// dial as a database failure.
func wholesaleFixture(t *testing.T) (context.Context, *pgxpool.Pool, *wholesale.Store) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	t.Cleanup(cancel)
	waitFixtureServing(t)
	p := testpg.Open(t)
	if bootstrap.Initialize(ctx, p, config.LocalTrial) != nil {
		t.Fatal("wholesale test initialization failed")
	}
	credentials := make([]bootstrap.Credentials, 3)
	for i := range credentials {
		credentials[i] = bootstrap.Credentials{Username: "u" + testpg.Random(t)[:20], Password: testpg.Random(t)}
	}
	if bootstrap.Provision(ctx, p, credentials) != nil {
		t.Fatal("wholesale test account provisioning failed")
	}
	if _, err := p.Exec(ctx, "UPDATE auth_accounts SET must_change_password=false"); err != nil {
		t.Fatal("wholesale test operational fixture setup failed")
	}
	return ctx, p, wholesale.New(p)
}

func warehouseIdentity() auth.Identity {
	return auth.Identity{AccountID: 1, Location: auth.Location{ID: 1}}
}

func branchIdentity() auth.Identity {
	return auth.Identity{AccountID: 2, Location: auth.Location{ID: 2}}
}

// businessSnapshot captures the only table this slice writes, so a refused request is
// proven to leave nothing behind.
func businessSnapshot(t *testing.T, ctx context.Context, p *pgxpool.Pool) string {
	t.Helper()
	var data string
	if err := p.QueryRow(ctx, `SELECT coalesce(jsonb_agg(to_jsonb(b) ORDER BY b.id),'[]'::jsonb)::text
 FROM businesses b`).Scan(&data); err != nil {
		t.Fatal("business snapshot failed")
	}
	return data
}

// viewBalance is the balance the database's own view reports, read straight from the
// database and never from the store's answer.
func viewBalance(t *testing.T, ctx context.Context, p *pgxpool.Pool, businessID int64) string {
	t.Helper()
	var balance string
	if err := p.QueryRow(ctx, `SELECT balance::text FROM business_balances WHERE business_id=$1`,
		businessID).Scan(&balance); err != nil {
		t.Fatal("business balance read failed")
	}
	return balance
}

// sell writes one issued wholesale sale of the warehouse directly, so the registry is
// exercised against the schema's own account instead of a second copy of the money.
// The preloaded battery of entry 1 holds warehouse stock, so a sale of it is a sale the
// schema admits.
func sell(t *testing.T, ctx context.Context, p *pgxpool.Pool, businessID, quantity int64) int64 {
	t.Helper()
	if _, err := p.Exec(ctx, `INSERT INTO wholesale_prices(catalog_entry_id,price,updated_by_account_id)
 VALUES(1,5000.00,1) ON CONFLICT (catalog_entry_id) DO NOTHING`); err != nil {
		t.Fatal("wholesale price fixture setup failed")
	}
	total := strconv.FormatInt(quantity*5000, 10) + ".00"
	tx, err := p.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		t.Fatal("sale fixture transaction failed")
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	var sale int64
	if err = tx.QueryRow(ctx, `INSERT INTO wholesale_sales(business_id,total,collected_at_issue,issued_by_account_id)
 VALUES($1,$2::numeric,0.00,1) RETURNING id`, businessID, total).Scan(&sale); err != nil {
		t.Fatal("sale fixture header failed")
	}
	if _, err = tx.Exec(ctx, `INSERT INTO wholesale_sale_lines(sale_id,variant_id,quantity)
 VALUES($1,1,$2)`, sale, quantity); err != nil {
		t.Fatal("sale fixture line failed")
	}
	if err = tx.Commit(ctx); err != nil {
		t.Fatal("sale fixture commit failed")
	}
	return sale
}

func pointer(value string) *string { return &value }

// TestBusinessStoreGuards proves the registry fails closed on a missing dependency and
// that only the warehouse administrator is admitted on every operation, without
// touching a stored record.
func TestBusinessStoreGuards(t *testing.T) {
	ctx, p, s := wholesaleFixture(t)
	create := wholesale.CreateInput{Name: "Distribuidora Norte"}
	edit := wholesale.EditInput{Name: pointer("Distribuidora Sur")}
	query := wholesale.BusinessQuery{Page: 1, PageSize: 10}
	nilPool := wholesale.New(nil)
	var nilStore *wholesale.Store
	for name, call := range map[string]func() error{
		"authorize_nil_pool": func() error { return nilPool.Authorize(ctx, warehouseIdentity()) },
		"create_nil_pool":    func() error { _, err := nilPool.Create(ctx, warehouseIdentity(), create); return err },
		"create_nil_ctx":     func() error { _, err := nilPool.Create(nil, warehouseIdentity(), create); return err },
		"create_nil_store":   func() error { _, err := nilStore.Create(ctx, warehouseIdentity(), create); return err },
		"edit_nil_pool":      func() error { _, err := nilPool.Edit(ctx, warehouseIdentity(), 1, edit); return err },
		"retire_nil_ctx":     func() error { _, err := nilPool.Retire(nil, warehouseIdentity(), 1); return err },
		"retire_nil_store":   func() error { _, err := nilStore.Retire(ctx, warehouseIdentity(), 1); return err },
		"list_nil_pool":      func() error { _, err := nilPool.List(ctx, warehouseIdentity(), query); return err },
		"list_nil_store":     func() error { _, err := nilStore.List(ctx, warehouseIdentity(), query); return err },
	} {
		if err := call(); !errors.Is(err, wholesale.ErrUnavailable) {
			t.Fatalf("%s must fail closed", name)
		}
	}
	pending := warehouseIdentity()
	pending.MustChangePassword = true
	for name, actor := range map[string]auth.Identity{
		"branch":          branchIdentity(),
		"branch_third":    {AccountID: 3, Location: auth.Location{ID: 3}},
		"warehouse_label": {AccountID: 2, Location: auth.Location{ID: 1}},
		"clerk":           {AccountID: 1, Location: auth.Location{ID: 2}},
		"unassigned":      {},
		"password_change": pending,
	} {
		before := businessSnapshot(t, ctx, p)
		if err := s.Authorize(ctx, actor); !errors.Is(err, wholesale.ErrForbidden) {
			t.Fatalf("%s authorization must be forbidden", name)
		}
		if _, err := s.Create(ctx, actor, create); !errors.Is(err, wholesale.ErrForbidden) {
			t.Fatalf("%s creation must be forbidden", name)
		}
		if _, err := s.Edit(ctx, actor, 1, edit); !errors.Is(err, wholesale.ErrForbidden) {
			t.Fatalf("%s edit must be forbidden", name)
		}
		if _, err := s.Retire(ctx, actor, 1); !errors.Is(err, wholesale.ErrForbidden) {
			t.Fatalf("%s retirement must be forbidden", name)
		}
		if _, err := s.List(ctx, actor, query); !errors.Is(err, wholesale.ErrForbidden) {
			t.Fatalf("%s list must be forbidden", name)
		}
		if businessSnapshot(t, ctx, p) != before {
			t.Fatalf("%s must not change a stored business", name)
		}
	}
	// Every inadmissible document, identity and filter stops before the first statement.
	for name, call := range map[string]func() error{
		"create_empty_name": func() error { _, err := s.Create(ctx, warehouseIdentity(), wholesale.CreateInput{}); return err },
		"edit_nothing":      func() error { _, err := s.Edit(ctx, warehouseIdentity(), 1, wholesale.EditInput{}); return err },
		"edit_zero_id":      func() error { _, err := s.Edit(ctx, warehouseIdentity(), 0, edit); return err },
		"retire_zero_id":    func() error { _, err := s.Retire(ctx, warehouseIdentity(), 0); return err },
		"list_page_size": func() error {
			_, err := s.List(ctx, warehouseIdentity(), wholesale.BusinessQuery{Page: 1, PageSize: 15})
			return err
		},
		"list_page_zero": func() error {
			_, err := s.List(ctx, warehouseIdentity(), wholesale.BusinessQuery{Page: 0, PageSize: 10})
			return err
		},
		"list_long_search": func() error {
			_, err := s.List(ctx, warehouseIdentity(), wholesale.BusinessQuery{Search: strings.Repeat("a", wholesale.MaxSearch+1), Page: 1, PageSize: 10})
			return err
		},
	} {
		if err := call(); !errors.Is(err, wholesale.ErrInvalid) {
			t.Fatalf("%s must be an invalid request", name)
		}
	}
}

// TestBusinessStoreCreateEdit is the record of S7: the creation writes the trimmed
// record with the session as its origin, an edit changes each field and leaves the
// ones it does not state, and a retired business leaves the editable list.
func TestBusinessStoreCreateEdit(t *testing.T) {
	ctx, p, s := wholesaleFixture(t)
	created, err := s.Create(ctx, warehouseIdentity(), wholesale.CreateInput{
		Name: "  Distribuidora Norte  ", Phone: " 555-1234 ", Document: " J-12345678-9 ",
		Address: " Av. Principal 100 ",
	})
	if err != nil {
		t.Fatalf("a valid business was not created: %v", err)
	}
	if created.ID < 1 || created.Name != "Distribuidora Norte" || created.Phone != "555-1234" ||
		created.Document != "J-12345678-9" || created.Address != "Av. Principal 100" ||
		created.Retired || !created.RetiredAt.IsZero() || created.Balance != "0.00" {
		t.Fatalf("the created record does not match the contract: %+v", created)
	}
	// The stored row is the trimmed record with the session as its origin, and the
	// balance is the view's own answer.
	var name, phone, document, address string
	var origin int64
	if err := p.QueryRow(ctx, `SELECT name,phone,document,address,created_by_account_id
 FROM businesses WHERE id=$1`, created.ID).Scan(&name, &phone, &document, &address, &origin); err != nil {
		t.Fatal("persisted business read failed")
	}
	if name != "Distribuidora Norte" || phone != "555-1234" || document != "J-12345678-9" ||
		address != "Av. Principal 100" || origin != 1 {
		t.Fatalf("persisted business mismatch: %q %q %q %q by %d", name, phone, document, address, origin)
	}
	if view := viewBalance(t, ctx, p, created.ID); string(created.Balance) != view {
		t.Fatalf("the created record must carry the view's balance: %s want %s", created.Balance, view)
	}
	// An edit changes each field of the document.
	edited, err := s.Edit(ctx, warehouseIdentity(), created.ID, wholesale.EditInput{
		Name: pointer("  Distribuidora Norte CA "), Phone: pointer(" 555-9999 "),
		Document: pointer(" J-99999999-9 "), Address: pointer(" Av. Principal 200 "),
	})
	if err != nil {
		t.Fatalf("a valid edit was not applied: %v", err)
	}
	if edited.Name != "Distribuidora Norte CA" || edited.Phone != "555-9999" ||
		edited.Document != "J-99999999-9" || edited.Address != "Av. Principal 200" ||
		edited.ID != created.ID || edited.Balance != created.Balance {
		t.Fatalf("the edited record does not match the contract: %+v", edited)
	}
	// An edit states only what it changes: an absent field is untouched, never cleared.
	partial, err := s.Edit(ctx, warehouseIdentity(), created.ID, wholesale.EditInput{Phone: pointer("555-0000")})
	if err != nil {
		t.Fatalf("a partial edit was not applied: %v", err)
	}
	if partial.Phone != "555-0000" || partial.Name != "Distribuidora Norte CA" ||
		partial.Document != "J-99999999-9" || partial.Address != "Av. Principal 200" {
		t.Fatalf("a partial edit must leave the other fields alone: %+v", partial)
	}
	// An optional field is cleared by stating the empty value.
	cleared, err := s.Edit(ctx, warehouseIdentity(), created.ID, wholesale.EditInput{
		Phone: pointer(""), Address: pointer("  "),
	})
	if err != nil || cleared.Phone != "" || cleared.Address != "" ||
		cleared.Name != "Distribuidora Norte CA" || cleared.Document != "J-99999999-9" {
		t.Fatalf("an optional field must be clearable: %+v %v", cleared, err)
	}
	// An unknown identity is not found, and a retired business has left the editable
	// list: the same answer, because the client cannot act on it differently.
	if _, err := s.Edit(ctx, warehouseIdentity(), created.ID+1000, wholesale.EditInput{Name: pointer("X")}); !errors.Is(err, wholesale.ErrNotFound) {
		t.Fatalf("an unknown business must not be editable: %v", err)
	}
	if _, err := s.Retire(ctx, warehouseIdentity(), created.ID); err != nil {
		t.Fatalf("a business with a zero balance must be retired: %v", err)
	}
	if _, err := s.Edit(ctx, warehouseIdentity(), created.ID, wholesale.EditInput{Name: pointer("Otra")}); !errors.Is(err, wholesale.ErrNotFound) {
		t.Fatalf("a retired business must not be editable: %v", err)
	}
	var retired bool
	if err := p.QueryRow(ctx, `SELECT retired_at IS NOT NULL FROM businesses WHERE id=$1`,
		created.ID).Scan(&retired); err != nil || !retired {
		t.Fatalf("a retired business must keep its row retired: %v", err)
	}
}

// TestBusinessStoreRetirement is S7 and Resolved 9.1: a business with a zero balance is
// retired one way and keeps its row, and a business that still owes is refused with its
// own identity and the balance the view reports.
func TestBusinessStoreRetirement(t *testing.T) {
	ctx, p, s := wholesaleFixture(t)
	free, err := s.Create(ctx, warehouseIdentity(), wholesale.CreateInput{Name: "Distribuidora Libre"})
	if err != nil {
		t.Fatalf("the retirement fixture was not created: %v", err)
	}
	before := businessSnapshot(t, ctx, p)
	retired, err := s.Retire(ctx, warehouseIdentity(), free.ID)
	if err != nil {
		t.Fatalf("a business with a zero balance must be retired: %v", err)
	}
	if !retired.Retired || retired.RetiredAt.IsZero() || retired.Balance != "0.00" {
		t.Fatalf("the retired record does not match the contract: %+v", retired)
	}
	// Retirement is not deletion: the row stays with who retired it and when.
	var retiredAt *time.Time
	var account int64
	if err := p.QueryRow(ctx, `SELECT retired_at,retired_by_account_id FROM businesses WHERE id=$1`,
		free.ID).Scan(&retiredAt, &account); err != nil {
		t.Fatal("a retired business must keep its row")
	}
	if retiredAt == nil || account != 1 {
		t.Fatalf("the retirement must be a fact with who and when: %v by %d", retiredAt, account)
	}
	if !retiredAt.Equal(retired.RetiredAt) {
		t.Fatalf("the answered retirement differs from the stored one: %v want %v", retired.RetiredAt, retiredAt)
	}
	// The retirement is taken once.
	if _, err := s.Retire(ctx, warehouseIdentity(), free.ID); !errors.Is(err, wholesale.ErrConflict) {
		t.Fatalf("a second retirement must be a conflict: %v", err)
	}
	if _, err := s.Retire(ctx, warehouseIdentity(), free.ID+1000); !errors.Is(err, wholesale.ErrNotFound) {
		t.Fatalf("an unknown business must not be retired: %v", err)
	}
	// A business that owes money is refused, and the refusal names its identity and the
	// balance the database's own view reports.
	owing, err := s.Create(ctx, warehouseIdentity(), wholesale.CreateInput{Name: "Distribuidora Deudora"})
	if err != nil {
		t.Fatalf("the owing fixture was not created: %v", err)
	}
	sell(t, ctx, p, owing.ID, 2)
	want := viewBalance(t, ctx, p, owing.ID)
	if want != "10000.00" {
		t.Fatalf("the fixture sale must leave the debt the view reports: %s", want)
	}
	before = businessSnapshot(t, ctx, p)
	_, err = s.Retire(ctx, warehouseIdentity(), owing.ID)
	var outstanding *wholesale.OutstandingBalance
	if !errors.As(err, &outstanding) {
		t.Fatalf("a business with a balance must be refused by its balance: %v", err)
	}
	if outstanding.BusinessID != owing.ID || outstanding.Balance != wholesale.Money(want) {
		t.Fatalf("the refusal must name the identity and the balance: %+v want %d/%s",
			outstanding, owing.ID, want)
	}
	if !errors.Is(err, wholesale.ErrInvalid) {
		t.Fatalf("a refused retirement keeps the invalid request of its family: %v", err)
	}
	if !strings.Contains(err.Error(), strconv.FormatInt(owing.ID, 10)) ||
		!strings.Contains(err.Error(), want) {
		t.Fatalf("the refusal must name the identity and the balance: %v", err)
	}
	if after := businessSnapshot(t, ctx, p); after != before {
		t.Fatal("a refused retirement must leave the business exactly as it was")
	}
	// The balance is the view's, not the store's: paying the debt retires the business.
	if _, err := p.Exec(ctx, `INSERT INTO wholesale_collections(sale_id,amount,method,registered_by_account_id)
 SELECT id,10000.00,'cash',1 FROM wholesale_sales WHERE business_id=$1`, owing.ID); err != nil {
		t.Fatal("collection fixture failed")
	}
	if got := viewBalance(t, ctx, p, owing.ID); got != "0.00" {
		t.Fatalf("a collected sale must leave a zero balance: %s", got)
	}
	if _, err := s.Retire(ctx, warehouseIdentity(), owing.ID); err != nil {
		t.Fatalf("a settled business must be retired: %v", err)
	}
}

// TestBusinessStoreList is the customer book: one page per read, the search of the
// price matrix on the record's own text, the active rows first and the retired ones
// last, and every row's balance taken from the view, including a business with no
// sales at all.
func TestBusinessStoreList(t *testing.T) {
	ctx, p, s := wholesaleFixture(t)
	created := make(map[string]int64, 4)
	for _, name := range []string{"Zeta Repuestos", "alfa Baterías", "Beta Mayorista"} {
		business, err := s.Create(ctx, warehouseIdentity(), wholesale.CreateInput{
			Name: name, Phone: "555-1234", Document: "J-" + name[:1], Address: "Calle 1",
		})
		if err != nil {
			t.Fatalf("the list fixture was not created: %v", err)
		}
		created[name] = business.ID
	}
	sell(t, ctx, p, created["alfa Baterías"], 2)
	page, err := s.List(ctx, warehouseIdentity(), wholesale.BusinessQuery{Page: 1, PageSize: 10})
	if err != nil {
		t.Fatalf("the registry was not listed: %v", err)
	}
	if page.Total != 3 || page.Page != 1 || page.PageSize != 10 || len(page.Businesses) != 3 {
		t.Fatalf("the page does not describe the registry: %+v", page)
	}
	// The order is the contract's: active rows by name ignoring case.
	want := []string{"alfa Baterías", "Beta Mayorista", "Zeta Repuestos"}
	for i, name := range want {
		if page.Businesses[i].Name != name {
			t.Fatalf("row %d must be %q, got %+v", i, name, page.Businesses[i])
		}
	}
	// Every row carries the view's own balance, and a business with no sales carries the
	// canonical zero.
	for _, row := range page.Businesses {
		if got := viewBalance(t, ctx, p, row.ID); string(row.Balance) != got {
			t.Fatalf("the row balance must be the view's: %s want %s for %+v", row.Balance, got, row)
		}
		if row.Name != "alfa Baterías" && row.Balance != "0.00" {
			t.Fatalf("a business with no sales has no balance: %+v", row)
		}
	}
	if page.Businesses[0].Balance != "10000.00" {
		t.Fatalf("the debt of the fixture sale must be the row's balance: %+v", page.Businesses[0])
	}
	// A retired business stays in the same listing, marked, after the active ones.
	if _, err := s.Retire(ctx, warehouseIdentity(), created["Zeta Repuestos"]); err != nil {
		t.Fatalf("the retirement fixture was not applied: %v", err)
	}
	retiredPage, err := s.List(ctx, warehouseIdentity(), wholesale.BusinessQuery{Page: 1, PageSize: 10})
	if err != nil || retiredPage.Total != 3 || len(retiredPage.Businesses) != 3 {
		t.Fatalf("a retired business must stay readable in the list: %+v %v", retiredPage, err)
	}
	last := retiredPage.Businesses[2]
	if last.Name != "Zeta Repuestos" || !last.Retired || last.RetiredAt.IsZero() || last.Balance != "0.00" {
		t.Fatalf("the retired business must be listed last and marked: %+v", last)
	}
	for _, row := range retiredPage.Businesses[:2] {
		if row.Retired {
			t.Fatalf("an active business must not be marked retired: %+v", row)
		}
	}
	// The search is the price matrix's: a literal substring of the record's own text.
	for name, tc := range map[string]struct {
		search string
		want   int
	}{
		"name":      {"alfa", 1},
		"name_case": {"REPUESTOS", 1},
		"document":  {"J-B", 1},
		"phone":     {"555-1234", 3},
		"address":   {"Calle", 3},
		"missing":   {"no existe", 0},
	} {
		found, err := s.List(ctx, warehouseIdentity(), wholesale.BusinessQuery{Search: tc.search, Page: 1, PageSize: 10})
		if err != nil {
			t.Fatalf("%s search failed: %v", name, err)
		}
		if int(found.Total) != tc.want || len(found.Businesses) != tc.want {
			t.Fatalf("%s search must answer %d rows, got %d of %d", name, tc.want,
				len(found.Businesses), found.Total)
		}
	}
	// A typed % is a literal character, never a wildcard.
	if _, err := s.Create(ctx, warehouseIdentity(), wholesale.CreateInput{Name: "Cien por Ciento 100%"}); err != nil {
		t.Fatalf("the literal fixture was not created: %v", err)
	}
	literal, err := s.List(ctx, warehouseIdentity(), wholesale.BusinessQuery{Search: "%", Page: 1, PageSize: 10})
	if err != nil || literal.Total != 1 || len(literal.Businesses) != 1 ||
		literal.Businesses[0].Name != "Cien por Ciento 100%" {
		t.Fatalf("a typed %% must be a literal substring: %+v %v", literal, err)
	}
	// Pagination is the price matrix's, over the database's own count.
	second, err := s.List(ctx, warehouseIdentity(), wholesale.BusinessQuery{Page: 2, PageSize: 10})
	if err != nil || second.Total != 4 || len(second.Businesses) != 0 {
		t.Fatalf("a page beyond the last one is legitimately empty and keeps the total: %+v %v", second, err)
	}
	first, err := s.List(ctx, warehouseIdentity(), wholesale.BusinessQuery{Page: 1, PageSize: 50})
	if err != nil || first.Total != 4 || len(first.Businesses) != 4 || first.PageSize != 50 {
		t.Fatalf("the admitted page sizes must answer the same registry: %+v %v", first, err)
	}
}

// TestBusinessStoreUnknownAndRetiredShape keeps the document answers of the store
// honest: an empty registry is listable, an unknown identity is not found on both write
// paths, and the database's own deletion guard still refuses what this contract never
// offers a path to.
func TestBusinessStoreUnknownAndRetiredShape(t *testing.T) {
	ctx, p, s := wholesaleFixture(t)
	var count int64
	if err := p.QueryRow(ctx, "SELECT count(*) FROM businesses").Scan(&count); err != nil || count != 0 {
		t.Fatalf("the fixture must start with an empty registry: %d %v", count, err)
	}
	empty, err := s.List(ctx, warehouseIdentity(), wholesale.BusinessQuery{Page: 1, PageSize: 10})
	if err != nil || empty.Total != 0 || len(empty.Businesses) != 0 || empty.Businesses == nil {
		t.Fatalf("an empty registry must be listable: %+v %v", empty, err)
	}
	if _, err = s.Edit(ctx, warehouseIdentity(), 7, wholesale.EditInput{Name: pointer("X")}); !errors.Is(err, wholesale.ErrNotFound) {
		t.Fatalf("an unknown edit must be not found: %v", err)
	}
	if _, err = s.Retire(ctx, warehouseIdentity(), 7); !errors.Is(err, wholesale.ErrNotFound) {
		t.Fatalf("an unknown retirement must be not found: %v", err)
	}
	// The deletion rule is the database's own: this contract offers no path to it and
	// the guard refuses even a direct statement.
	if _, err = s.Create(ctx, warehouseIdentity(), wholesale.CreateInput{Name: "Distribuidora Borrada"}); err != nil {
		t.Fatalf("the deletion fixture was not created: %v", err)
	}
	if _, err = p.Exec(ctx, "DELETE FROM businesses"); err == nil {
		t.Fatal("a business is retired, never deleted")
	}
	if _, err = p.Exec(ctx, "TRUNCATE businesses"); err == nil {
		t.Fatal("the whole registry is never deleted either")
	}
}
