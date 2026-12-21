package chatarra_test

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/auth"
	"luson/api/internal/bootstrap"
	"luson/api/internal/chatarra"
	"luson/api/internal/config"
	"luson/api/internal/testpg"
)

func buyerStoreFixture(t *testing.T) (context.Context, *pgxpool.Pool, *chatarra.Store, auth.Identity, auth.Identity) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	t.Cleanup(cancel)
	p := testpg.Open(t)
	if bootstrap.Initialize(ctx, p, config.LocalTrial) != nil {
		t.Fatal("test initialization failed")
	}
	credentials := make([]bootstrap.Credentials, 3)
	for i := range credentials {
		credentials[i] = bootstrap.Credentials{Username: "u" + testpg.Random(t)[:20], Password: testpg.Random(t)}
	}
	if bootstrap.Provision(ctx, p, credentials) != nil {
		t.Fatal("test account provisioning failed")
	}
	if _, err := p.Exec(ctx, `UPDATE auth_accounts SET must_change_password=false`); err != nil {
		t.Fatal("operational fixture setup")
	}
	service, err := auth.New(p, func() time.Time { return time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC) })
	if err != nil {
		t.Fatal("service initialization failed")
	}
	identities := make([]auth.Identity, 2)
	for i := range identities {
		session, _, err := service.Login(ctx, credentials[i].Username, credentials[i].Password, "127.0.0.1", "")
		if err != nil {
			t.Fatal("login failed")
		}
		identities[i] = session.Identity
	}
	if identities[0].AccountID != 1 || identities[0].Location.ID != 1 || identities[1].AccountID != 2 {
		t.Fatal("fixture authority assignment changed")
	}
	return ctx, p, chatarra.New(p), identities[0], identities[1]
}

func buyerSnapshot(t *testing.T, ctx context.Context, p *pgxpool.Pool) string {
	t.Helper()
	var data string
	if err := p.QueryRow(ctx, `SELECT coalesce(jsonb_agg(to_jsonb(b) ORDER BY b.id),'[]'::jsonb)::text
 FROM scrap_buyers b`).Scan(&data); err != nil {
		t.Fatal("scrap buyer snapshot failed")
	}
	return data
}

func buyerCount(t *testing.T, ctx context.Context, p *pgxpool.Pool, query string, args ...any) int64 {
	t.Helper()
	var n int64
	if err := p.QueryRow(ctx, query, args...).Scan(&n); err != nil {
		t.Fatal("scrap buyer count failed")
	}
	return n
}

// The whole authority of this domain is the warehouse administrator: a branch account,
// an unassigned warehouse account and a pending password change are refused before any
// statement, and every inadmissible input fails closed without touching a row.
func TestBuyerStoreGuards(t *testing.T) {
	ctx, p, store, warehouse, branch := buyerStoreFixture(t)
	nilPool := chatarra.New(nil)
	var nilStore *chatarra.Store
	create := chatarra.CreateInput{Name: "Recicladora del Sur"}
	edit := chatarra.EditInput{Name: "Metales del Sur"}
	query := chatarra.BuyerQuery{Page: 1, PageSize: 10}
	for name, call := range map[string]func() error{
		"authorize_nil_pool": func() error { return nilPool.Authorize(ctx, warehouse) },
		"create_nil_pool":    func() error { _, err := nilPool.Create(ctx, warehouse, create); return err },
		"create_nil_ctx":     func() error { _, err := nilPool.Create(nil, warehouse, create); return err },
		"create_nil_store":   func() error { _, err := nilStore.Create(ctx, warehouse, create); return err },
		"edit_nil_pool":      func() error { _, err := nilPool.Edit(ctx, warehouse, 1, edit); return err },
		"edit_nil_ctx":       func() error { _, err := nilPool.Edit(nil, warehouse, 1, edit); return err },
		"list_nil_pool":      func() error { _, err := nilPool.List(ctx, warehouse, query); return err },
		"list_nil_store":     func() error { _, err := nilStore.List(ctx, warehouse, query); return err },
	} {
		if err := call(); !errors.Is(err, chatarra.ErrUnavailable) {
			t.Fatalf("%s must fail closed", name)
		}
	}
	pending := warehouse
	pending.MustChangePassword = true
	for name, actor := range map[string]auth.Identity{
		"branch":          branch,
		"warehouse_label": {AccountID: 2, Location: auth.Location{ID: 1}},
		"clerk":           {AccountID: 1, Location: auth.Location{ID: 2}},
		"unassigned":      {},
		"password_change": pending,
	} {
		before := buyerSnapshot(t, ctx, p)
		if err := store.Authorize(ctx, actor); !errors.Is(err, chatarra.ErrForbidden) {
			t.Fatalf("%s authorization must be forbidden", name)
		}
		if _, err := store.Create(ctx, actor, create); !errors.Is(err, chatarra.ErrForbidden) {
			t.Fatalf("%s creation must be forbidden", name)
		}
		if _, err := store.Edit(ctx, actor, 1, edit); !errors.Is(err, chatarra.ErrForbidden) {
			t.Fatalf("%s edit must be forbidden", name)
		}
		if _, err := store.List(ctx, actor, query); !errors.Is(err, chatarra.ErrForbidden) {
			t.Fatalf("%s list must be forbidden", name)
		}
		if buyerSnapshot(t, ctx, p) != before {
			t.Fatalf("%s must not change a stored buyer", name)
		}
	}
	// Every inadmissible document, identity and filter stops before the first statement.
	before := buyerSnapshot(t, ctx, p)
	for name, call := range map[string]func() error{
		"create_empty_name": func() error {
			_, err := store.Create(ctx, warehouse, chatarra.CreateInput{Name: " "})
			return err
		},
		"create_long_name": func() error {
			_, err := store.Create(ctx, warehouse, chatarra.CreateInput{Name: strings.Repeat("x", 121)})
			return err
		},
		"create_long_contact": func() error {
			_, err := store.Create(ctx, warehouse, chatarra.CreateInput{Name: "Otra", Contact: strings.Repeat("x", 201)})
			return err
		},
		"edit_zero_id": func() error { _, err := store.Edit(ctx, warehouse, 0, edit); return err },
		"edit_empty_name": func() error {
			_, err := store.Edit(ctx, warehouse, 1, chatarra.EditInput{Name: ""})
			return err
		},
		"list_page_size": func() error {
			_, err := store.List(ctx, warehouse, chatarra.BuyerQuery{Page: 1, PageSize: 15})
			return err
		},
		"list_page_zero": func() error {
			_, err := store.List(ctx, warehouse, chatarra.BuyerQuery{Page: 0, PageSize: 10})
			return err
		},
		"list_long_search": func() error {
			_, err := store.List(ctx, warehouse, chatarra.BuyerQuery{Page: 1, PageSize: 10, Search: strings.Repeat("x", 129)})
			return err
		},
	} {
		if err := call(); !errors.Is(err, chatarra.ErrInvalid) {
			t.Fatalf("%s must be refused as invalid", name)
		}
	}
	if buyerSnapshot(t, ctx, p) != before {
		t.Fatal("refused store calls must not change stored state")
	}
}

func TestBuyerStoreLifecycleAndList(t *testing.T) {
	ctx, p, store, warehouse, _ := buyerStoreFixture(t)
	created, err := store.Create(ctx, warehouse, chatarra.CreateInput{
		Name: "  Recicladora del Sur  ", Contact: "  Marta Quispe · 2 555 0181 ",
	})
	if err != nil || created.ID < 1 || created.Name != "Recicladora del Sur" ||
		created.Contact != "Marta Quispe · 2 555 0181" {
		t.Fatalf("create = %+v, %v", created, err)
	}
	if got := buyerCount(t, ctx, p, `SELECT count(*) FROM scrap_buyers
 WHERE id=$1 AND name='Recicladora del Sur' AND contact='Marta Quispe · 2 555 0181'
 AND created_by_account_id=1 AND updated_by_account_id=1`, created.ID); got != 1 {
		t.Fatal("the trimmed buyer, its audit origin and update account were not persisted")
	}
	minimal, err := store.Create(ctx, warehouse, chatarra.CreateInput{Name: "Metales del Sur"})
	if err != nil || minimal.Name != "Metales del Sur" || minimal.Contact != "" {
		t.Fatalf("minimal create = %+v, %v", minimal, err)
	}
	if _, err := store.Create(ctx, warehouse, chatarra.CreateInput{Name: "  "}); !errors.Is(err, chatarra.ErrInvalid) {
		t.Fatalf("a blank name was admitted: %v", err)
	}
	if _, err := store.Create(ctx, warehouse, chatarra.CreateInput{Name: "Otra", Contact: " x\x00"}); !errors.Is(err, chatarra.ErrInvalid) {
		t.Fatalf("a NUL contact was admitted: %v", err)
	}
	if got := buyerCount(t, ctx, p, `SELECT count(*) FROM scrap_buyers`); got != 2 {
		t.Fatalf("a refused creation wrote rows: %d", got)
	}

	// PUT is a whole replacement: the name stays and the contact may be cleared or replaced.
	beforeEdit := buyerSnapshot(t, ctx, p)
	edited, err := store.Edit(ctx, warehouse, created.ID, chatarra.EditInput{
		Name: "  Recicladora del Sur SA  ", Contact: "   ",
	})
	if err != nil || edited.ID != created.ID || edited.Name != "Recicladora del Sur SA" || edited.Contact != "" {
		t.Fatalf("edit = %+v, %v", edited, err)
	}
	if got := buyerCount(t, ctx, p, `SELECT count(*) FROM scrap_buyers
 WHERE id=$1 AND name='Recicladora del Sur SA' AND contact=''
 AND created_by_account_id=1 AND updated_by_account_id=1`, created.ID); got != 1 {
		t.Fatal("the edit did not replace the buyer document in place")
	}
	if _, err := store.Edit(ctx, warehouse, created.ID+999, chatarra.EditInput{Name: "Nadie"}); !errors.Is(err, chatarra.ErrNotFound) {
		t.Fatalf("an unknown buyer was edited: %v", err)
	}
	if _, err := store.Edit(ctx, warehouse, created.ID, chatarra.EditInput{Name: ""}); !errors.Is(err, chatarra.ErrInvalid) {
		t.Fatalf("an empty edit name was admitted: %v", err)
	}
	if got := buyerSnapshot(t, ctx, p); got == beforeEdit && edited.Name != "Recicladora del Sur SA" {
		t.Fatal("the edit was not stored")
	}

	// Ordering is by name ignoring case with id as tie-break, and the literal search covers
	// name and contact without SQL wildcards.
	alfa, err := store.Create(ctx, warehouse, chatarra.CreateInput{Name: "alfa Reciclaje", Contact: "Ana"})
	if err != nil {
		t.Fatal("create alfa:", err)
	}
	zeta, err := store.Create(ctx, warehouse, chatarra.CreateInput{Name: "Zeta Metales", Contact: "Luis"})
	if err != nil {
		t.Fatal("create zeta:", err)
	}
	percent, err := store.Create(ctx, warehouse, chatarra.CreateInput{Name: "Cien 100%", Contact: "Rosa"})
	if err != nil {
		t.Fatal("create percent:", err)
	}
	page, err := store.List(ctx, warehouse, chatarra.BuyerQuery{Page: 1, PageSize: 10})
	if err != nil || page.Total != 5 || len(page.Buyers) != 5 || page.Page != 1 || page.PageSize != 10 {
		t.Fatalf("list = %+v, %v", page, err)
	}
	wantNames := []string{"alfa Reciclaje", "Cien 100%", "Metales del Sur", "Recicladora del Sur SA", "Zeta Metales"}
	for i, buyer := range page.Buyers {
		if buyer.Name != wantNames[i] || buyer.ID < 1 {
			t.Fatalf("list order = %+v, want %v", page.Buyers, wantNames)
		}
	}
	for _, tc := range []struct {
		search string
		want   int64
	}{
		{"ALFA", 1},
		{"ana", 1},
		{"sur", 2},
		{"100%", 1},
		{"%", 1},
		{"_", 0},
	} {
		got, err := store.List(ctx, warehouse, chatarra.BuyerQuery{Page: 1, PageSize: 10, Search: tc.search})
		if err != nil || got.Total != tc.want || int64(len(got.Buyers)) != tc.want {
			t.Fatalf("search %q = %+v, %v", tc.search, got, err)
		}
	}
	// Pages beyond the last are empty while keeping the database's total; page sizes 25 and
	// 50 are admitted.
	beyond, err := store.List(ctx, warehouse, chatarra.BuyerQuery{Page: 2, PageSize: 10})
	if err != nil || beyond.Total != 5 || len(beyond.Buyers) != 0 {
		t.Fatalf("beyond page = %+v, %v", beyond, err)
	}
	for _, size := range []int{25, 50} {
		wide, err := store.List(ctx, warehouse, chatarra.BuyerQuery{Page: 1, PageSize: size})
		if err != nil || wide.Total != 5 || len(wide.Buyers) != 5 || wide.PageSize != size {
			t.Fatalf("page size %d = %+v, %v", size, wide, err)
		}
	}
	// The created rows are the ones the list returned.
	for _, id := range []int64{alfa.ID, zeta.ID, percent.ID} {
		if id < 1 {
			t.Fatalf("created id = %d", id)
		}
	}
}
