package auth_test

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/auth"
	"luson/api/internal/bootstrap"
	"luson/api/internal/config"
	"luson/api/internal/testpg"
)

// branchFunds is one installation with its three accounts and the administrator
// signed in: the state the founding of a branch is reached from. The installation
// starts with seven places, so the branch it creates is the eighth location.
type branchFunds struct {
	t       *testing.T
	ctx     context.Context
	pool    *pgxpool.Pool
	service *auth.Service
	token   string
	// tokens is one live session per provisioned account, in account order: the administrator is
	// tokens[0] and the branches are the rest, which is what a refusal signed by a branch reads.
	tokens []string
}

func newBranchFunds(t *testing.T) *branchFunds {
	t.Helper()
	f := &branchFunds{t: t, ctx: context.Background(), pool: testpg.Open(t)}
	if err := bootstrap.Initialize(f.ctx, f.pool, config.LocalTrial); err != nil {
		t.Fatal(err)
	}
	creds := make([]bootstrap.Credentials, 3)
	for i := range creds {
		creds[i] = bootstrap.Credentials{Username: fmt.Sprintf("operator_%d", i), Password: testpg.Random(t)}
	}
	if err := bootstrap.Provision(f.ctx, f.pool, creds); err != nil {
		t.Fatal(err)
	}
	// The administrator of the warehouse is the one the founding is signed by, and
	// a completed initial password change is what Administrator admits.
	if _, err := f.pool.Exec(f.ctx, `UPDATE auth_accounts SET must_change_password=false`); err != nil {
		t.Fatal(err)
	}
	var err error
	if f.service, err = auth.New(f.pool, nil); err != nil {
		t.Fatal(err)
	}
	if _, f.token, err = f.service.Login(f.ctx, creds[0].Username, creds[0].Password, "192.0.2.1", ""); err != nil {
		t.Fatal(err)
	}
	f.tokens = []string{f.token}
	for i := 1; i < len(creds); i++ {
		_, token, err := f.service.Login(f.ctx, creds[i].Username, creds[i].Password, fmt.Sprintf("192.0.2.%d", i+1), "")
		if err != nil {
			t.Fatal(err)
		}
		f.tokens = append(f.tokens, token)
	}
	return f
}

// branches lists the live locations by identity, so "no branch was created" is
// one comparison instead of a promise about a row.
func (f *branchFunds) branches() []int {
	f.t.Helper()
	rows, err := f.pool.Query(f.ctx, `SELECT id FROM locations WHERE deleted_at IS NULL ORDER BY id`)
	if err != nil {
		f.t.Fatal(err)
	}
	defer rows.Close()
	var ids []int
	for rows.Next() {
		var id int
		if err = rows.Scan(&id); err != nil {
			f.t.Fatal(err)
		}
		ids = append(ids, id)
	}
	if err = rows.Err(); err != nil {
		f.t.Fatal(err)
	}
	return ids
}

// openings is the whole ledger of a branch as one value: the row the founding
// wrote, with the amount and the administrator it is signed by.
func (f *branchFunds) openings(branch int) (drawer, fund string) {
	f.t.Helper()
	if err := f.pool.QueryRow(f.ctx, `SELECT coalesce(string_agg(kind||':'||amount::text||':'
         ||created_by_account_id||':'||description,',' ORDER BY id),'')
         FROM branch_cash_movements WHERE branch_location_id=$1`, branch).Scan(&drawer); err != nil {
		f.t.Fatalf("the drawer of branch %d could not be read: %v", branch, err)
	}
	if err := f.pool.QueryRow(f.ctx, `SELECT coalesce(string_agg(kind||':'||amount::text||':'
         ||created_by_account_id||':'||description,',' ORDER BY id),'')
         FROM branch_fund_movements WHERE branch_location_id=$1`, branch).Scan(&fund); err != nil {
		f.t.Fatalf("the fund of branch %d could not be read: %v", branch, err)
	}
	return drawer, fund
}

// balances reads the two boxes of a branch from the views that own their
// arithmetic, so no test states a balance a second way.
func (f *branchFunds) balances(branch int) (drawer, fund string) {
	f.t.Helper()
	if err := f.pool.QueryRow(f.ctx, `SELECT coalesce(sum(effective),0)::numeric(12,2)::text
         FROM branch_cash_ledger WHERE branch_location_id=$1 AND closing_id IS NULL`,
		branch).Scan(&drawer); err != nil {
		f.t.Fatalf("the drawer of branch %d could not be read: %v", branch, err)
	}
	if err := f.pool.QueryRow(f.ctx, `SELECT coalesce(sum(effective),0)::numeric(12,2)::text
         FROM purchase_fund_ledger WHERE branch_location_id=$1`, branch).Scan(&fund); err != nil {
		f.t.Fatalf("the fund of branch %d could not be read: %v", branch, err)
	}
	return drawer, fund
}

// TestAdministrationCreateBranchFoundsTheBranchAtZero proves S3 and S4 on a live database: the
// administration states the name and nothing else, and the branch it creates is born with a drawer
// and a purchase fund of 0,00 -- no movement of either ledger, because the creation calls the house
// seam with the canonical zeroes. One transaction: the branch exists or it does not.
func TestAdministrationCreateBranchFoundsTheBranchAtZero(t *testing.T) {
	f := newBranchFunds(t)
	location, err := f.service.CreateBranch(f.ctx, f.token, "Sucursal C")
	if err != nil {
		t.Fatalf("the branch must be founded: %v", err)
	}
	if location != (auth.Location{ID: 8, Name: "Sucursal C"}) {
		t.Fatalf("the founding returns the created location, got %+v", location)
	}
	if got := f.branches(); len(got) != 8 || got[7] != 8 {
		t.Fatalf("the branch is the next identity of the catalogue, got %v", got)
	}
	// The money of a branch is not stated by the administration (S2): the two books receive no row,
	// and what the branch reads is the empty sum of each of them.
	if drawer, fund := f.openings(8); drawer != "" || fund != "" {
		t.Fatalf("a founding writes no movement, got %q and %q", drawer, fund)
	}
	if cash, purchase := f.balances(8); cash != "0.00" || purchase != "0.00" {
		t.Fatalf("the branch is born at zero, got %s and %s", cash, purchase)
	}
}

// TestAdministrationCreateBranchStatesOnlyItsName proves S3 at the service: an invalid or reserved
// name is invalid input, and the refusal leaves no branch and no movement behind.
func TestAdministrationCreateBranchStatesOnlyItsName(t *testing.T) {
	f := newBranchFunds(t)
	before := f.branches()
	for _, name := range []string{"", " ", "   Almacén  ", strings.Repeat("a", 129), "Su\x00cursal"} {
		if _, err := f.service.CreateBranch(f.ctx, f.token, name); !errors.Is(err, auth.ErrAdminInvalid) {
			t.Fatalf("the name %q must be refused as invalid input, got %v", name, err)
		}
		if got := f.branches(); fmt.Sprint(got) != fmt.Sprint(before) {
			t.Fatalf("the name %q must create no branch, got %v before %v", name, got, before)
		}
		var rows int
		if err := f.pool.QueryRow(f.ctx, `SELECT (SELECT count(*) FROM branch_cash_movements)
                 + (SELECT count(*) FROM branch_fund_movements)`).Scan(&rows); err != nil || rows != 0 {
			t.Fatalf("the name %q must write no movement, got %d rows: %v", name, rows, err)
		}
	}
}

// freeze opens the live settlement of a branch, which is what freezes it: the warehouse is the only
// account that settles and the commission rate is a fact of the proposal, so the opener states none.
func (f *branchFunds) freeze(branch int) int64 {
	f.t.Helper()
	if _, err := f.pool.Exec(f.ctx, `INSERT INTO branch_settings(branch_location_id,
         commission_rate_percent,updated_by_account_id) VALUES($1,12.50,1)
         ON CONFLICT (branch_location_id) DO UPDATE SET commission_rate_percent=12.50`,
		int16(branch)); err != nil {
		f.t.Fatalf("the commission of branch %d could not be configured: %v", branch, err)
	}
	var closing int64
	if err := f.pool.QueryRow(f.ctx, `INSERT INTO branch_closings(branch_location_id,period_start,
         opened_by_account_id) VALUES($1,now(),1) RETURNING id`, int16(branch)).Scan(&closing); err != nil {
		f.t.Fatalf("the settlement of branch %d could not be opened: %v", branch, err)
	}
	return closing
}

// TestAdministrationBranchBooksPublishTheTwoBalances proves S7 and S8: the administration reads the
// two balances of every live branch by branch, from the books and with the terms the drawer's own
// rule reads, and it says which branch a live settlement has frozen. The warehouse is not a branch
// and owns no drawer, so it is not published here.
func TestAdministrationBranchBooksPublishTheTwoBalances(t *testing.T) {
	f := newBranchFunds(t)
	books, err := f.service.ListBranchBooks(f.ctx, f.token)
	if err != nil {
		t.Fatalf("the balances of the branches must be readable: %v", err)
	}
	// One row per live branch, ordered by identity, and no row for the warehouse (1).
	if len(books) != 6 {
		t.Fatalf("the read publishes one row per live branch, got %+v", books)
	}
	for i, book := range books {
		if book.BranchID != 2+i {
			t.Fatalf("the branches are published in identity order, got %+v", books)
		}
		if book.OpeningCash != "0.00" || book.CashSales != "0.00" || book.CashEffective != "0.00" ||
			book.FundBalance != "0.00" || book.Frozen {
			t.Fatalf("a branch that never operated reads zero and unfrozen, got %+v", book)
		}
	}
	// The money of a branch is its own (S2): its drawer receives the `aporte` its own account
	// registers, and its fund receives money before it spends any, because the fund never goes
	// negative. The administration states neither.
	if _, err := f.pool.Exec(f.ctx, `INSERT INTO branch_cash_movements(branch_location_id,kind,
         amount,description,created_by_account_id) VALUES(2,'aporte',5000.00,'Aporte de caja',2)`); err != nil {
		t.Fatalf("the branch must be able to fund its own drawer: %v", err)
	}
	if _, err := f.pool.Exec(f.ctx, `INSERT INTO branch_fund_movements(branch_location_id,kind,
         amount,description,created_by_account_id) VALUES(2,'aporte',3000.00,'Aporte al fondo',2)`); err != nil {
		t.Fatalf("the branch must be able to fund its own purchase fund: %v", err)
	}
	if _, err := f.pool.Exec(f.ctx, `INSERT INTO branch_cash_movements(branch_location_id,kind,
         amount,description,category_id,created_by_account_id)
         VALUES(2,'gasto',150.00,'Gasto del dia',1,2)`); err != nil {
		t.Fatalf("the branch must be able to record its own expense: %v", err)
	}
	books, err = f.service.ListBranchBooks(f.ctx, f.token)
	if err != nil {
		t.Fatal(err)
	}
	if books[0].CashEffective != "4850.00" || books[0].FundBalance != "3000.00" {
		t.Fatalf("the balances are the aporte minus the expense and the fund, got %+v", books[0])
	}
	// The drawer's terms are the ones its own rule needs, and the amounts are the canonical text the
	// books store.
	for _, amount := range []string{books[0].OpeningCash, books[0].CashSales, books[0].CashEffective,
		books[0].FundBalance} {
		if !canonicalBookAmount(amount) {
			t.Fatalf("a published term is canonical money, got %q", amount)
		}
	}
	// A live settlement is published as the freeze: the panel says the drawer's number is about to
	// change instead of presenting it as settled (S8).
	f.freeze(2)
	books, err = f.service.ListBranchBooks(f.ctx, f.token)
	if err != nil {
		t.Fatal(err)
	}
	for i, book := range books {
		if (i == 0) != book.Frozen {
			t.Fatalf("only the branch being counted is frozen, got %+v", books)
		}
	}
}

// canonicalBookAmount states the canonical money contract of the vertical: at most ten integral
// digits and exactly two decimals, never negative, padded or approximated.
func canonicalBookAmount(text string) bool {
	whole, fraction, found := strings.Cut(text, ".")
	if !found || len(fraction) != 2 || whole == "" || len(whole) > 10 {
		return false
	}
	if whole != "0" && whole[0] == '0' {
		return false
	}
	for _, ch := range whole + fraction {
		if ch < '0' || ch > '9' {
			return false
		}
	}
	return true
}
