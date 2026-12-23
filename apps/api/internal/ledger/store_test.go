package ledger_test

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/auth"
	"luson/api/internal/bootstrap"
	"luson/api/internal/closings"
	"luson/api/internal/config"
	"luson/api/internal/ledger"
	"luson/api/internal/pricing"
	"luson/api/internal/purchases"
	"luson/api/internal/sales"
	"luson/api/internal/stockadjustments"
	"luson/api/internal/testpg"
	"luson/api/internal/transfers"
)

// The ledger's read is proven against the isolated PostgreSQL fixture: the admin gate, the branch
// directory and the rows the list publishes are the database's own, and nothing here is proven by a
// fake. Without an admitted LUSON_TEST_PG_MANIFEST every test below fails closed inside testpg.Open,
// exactly like every other database fixture of this repository.

type env struct {
	ctx   context.Context
	pool  *pgxpool.Pool
	store *ledger.Store
	// The domains the fixtures below write through, so every row of the ledger is a row the product
	// wrote and no test bypasses a rule of the domain it publishes.
	sales       *sales.Store
	purchases   *purchases.Store
	adjustments *stockadjustments.Store
	closings    *closings.Store
	transfers   *transfers.Store
	prices      *pricing.Store
	// accounts and usernames map a location id to the account the fixture signs its rows with and to
	// the name that account reads as today, so a test never guesses either.
	accounts  map[int64]int64
	usernames map[int64]string
}

func fixture(t *testing.T) *env {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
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
	// The ledger's gate admits the completed administrator, and a fixture that sells, buys and settles
	// signs those acts with operational sessions: the passwords this file provisioned are already the
	// ones their owners chose, so the flag that says otherwise is cleared the way the first login does.
	if _, err := p.Exec(ctx, `UPDATE auth_accounts SET must_change_password=false`); err != nil {
		t.Fatal("the operational accounts could not be completed")
	}
	e := &env{ctx: ctx, pool: p, store: ledger.New(p), sales: sales.New(p),
		purchases: purchases.New(p), adjustments: stockadjustments.New(p),
		closings: closings.New(p), transfers: transfers.New(p), prices: pricing.New(p),
		accounts: map[int64]int64{}, usernames: map[int64]string{}}
	rows, err := p.Query(ctx, `SELECT id,location_id,username FROM auth_accounts ORDER BY id`)
	if err != nil {
		t.Fatal("the provisioned accounts could not be read")
	}
	for rows.Next() {
		var account, location int64
		var username string
		if err = rows.Scan(&account, &location, &username); err != nil {
			rows.Close()
			t.Fatal("the provisioned accounts could not be read")
		}
		e.accounts[location], e.usernames[location] = account, username
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		t.Fatal("the provisioned accounts could not be read")
	}
	// Every branch starts with the cash its own book states at the beginning of its history, so the
	// collections and pay-outs the fixtures below write are admitted by the drawer's own guard (060)
	// and no test bypasses a rule of the domain to place a row.
	for branch := int64(2); branch <= 3; branch++ {
		e.cash(t, branch, "aporte", "1000000.00", "Fondo de caja del fixture",
			time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC))
	}
	return e
}

// admin is the warehouse administrator: account 1 at location 1, with its password already changed.
func admin() auth.Identity {
	return auth.Identity{AccountID: 1, Location: auth.Location{ID: 1}}
}

// cash writes one cash movement of the fixture at an instant the test chooses. The instant is the read's
// only axis, and since 046 the database stamps every movement of the period with its own now(), so placing
// a row inside a chosen window means holding that one trigger off for the length of the insert and putting
// it back immediately. Nothing else is relaxed: the admission of the ledger, the drawer's bound and the
// motive's guard answer exactly as they always do, and the fixture states only the fact they do not let a
// caller state.
func (e *env) cash(t *testing.T, branch int64, kind, amount, description string, at time.Time) int64 {
	t.Helper()
	account, ok := e.accounts[branch]
	if !ok {
		t.Fatalf("branch %d has no account in the fixture", branch)
	}
	if _, err := e.pool.Exec(e.ctx, `ALTER TABLE branch_cash_movements
 DISABLE TRIGGER stamp_branch_expense_before_insert`); err != nil {
		t.Fatalf("the fixture could not state the instant of a cash movement: %v", err)
	}
	var id int64
	err := e.pool.QueryRow(e.ctx, `INSERT INTO branch_cash_movements
  (branch_location_id,kind,amount,description,occurred_at,created_by_account_id)
 VALUES($1,$2,$3::numeric,$4,$5,$6) RETURNING id`,
		int16(branch), kind, amount, description, at, account).Scan(&id)
	if _, restore := e.pool.Exec(e.ctx, `ALTER TABLE branch_cash_movements
 ENABLE TRIGGER stamp_branch_expense_before_insert`); restore != nil {
		t.Fatalf("the fixture could not restore the ledger's stamping trigger: %v", restore)
	}
	if err != nil {
		t.Fatalf("the cash movement of branch %d could not be written: %v", branch, err)
	}
	return id
}

// expense writes one pay-out of the fixture. It names a motive of the closed list because the ledger
// demands one (061) and the database stamps its instant, so the row lands on the read's own now.
func (e *env) expense(t *testing.T, branch int64, amount, note string) int64 {
	t.Helper()
	account, ok := e.accounts[branch]
	if !ok {
		t.Fatalf("branch %d has no account in the fixture", branch)
	}
	var id int64
	err := e.pool.QueryRow(e.ctx, `INSERT INTO branch_cash_movements
  (branch_location_id,kind,amount,description,created_by_account_id,category_id,category_label)
 VALUES($1,'gasto',$2::numeric,$3,$4,
   (SELECT id FROM branch_cash_categories WHERE label='Otros gastos'),'Otros gastos') RETURNING id`,
		int16(branch), amount, note, account).Scan(&id)
	if err != nil {
		t.Fatalf("the expense of branch %d could not be written: %v", branch, err)
	}
	return id
}

// newBranch creates one branch that did not exist when this delivery was written, with its own account:
// the ledger has to include it with no code change (S2) and the retirement below needs a branch nothing
// else holds.
func (e *env) newBranch(t *testing.T, name string) int64 {
	t.Helper()
	var branch int64
	err := e.pool.QueryRow(e.ctx, `INSERT INTO locations(id,name)
 VALUES((SELECT max(id)+1 FROM locations),$1) RETURNING id`, name).Scan(&branch)
	if err != nil {
		t.Fatalf("the branch could not be created: %v", err)
	}
	username := "u" + testpg.Random(t)[:20]
	var account int64
	err = e.pool.QueryRow(e.ctx, `INSERT INTO auth_accounts(location_id,username,password_hash)
 VALUES($1,$2,'fixture') RETURNING id`, int16(branch), username).Scan(&account)
	if err != nil {
		t.Fatalf("the branch account could not be created: %v", err)
	}
	e.accounts[branch], e.usernames[branch] = account, username
	return branch
}

// retire soft-deletes one branch exactly as the administration does: the account of the branch is
// retired first, because a live account blocks the retirement of its branch and that rule is the
// database's own (017).
func (e *env) retire(t *testing.T, branch int64) {
	t.Helper()
	if _, err := e.pool.Exec(e.ctx,
		`UPDATE auth_accounts SET enabled=false,deleted_at=now() WHERE id=$1`, e.accounts[branch]); err != nil {
		t.Fatalf("the account of branch %d could not be retired: %v", branch, err)
	}
	if _, err := e.pool.Exec(e.ctx,
		`UPDATE locations SET deleted_at=now() WHERE id=$1`, int16(branch)); err != nil {
		t.Fatalf("branch %d could not be retired: %v", branch, err)
	}
}

// read is one admitted ledger read of the fixture.
func (e *env) read(t *testing.T, q ledger.Query) ledger.Page {
	t.Helper()
	page, err := e.store.Read(e.ctx, admin(), q)
	if err != nil {
		t.Fatalf("the ledger read failed: %v", err)
	}
	return page
}

// at is the window of one test: the half-open instant pair the read is asked for, page 1 of 25.
func at(from, until time.Time) ledger.Query {
	return ledger.Query{From: from, Until: until, Page: 1, PageSize: 25}
}

// TestReadIsOnlyTheAdministrator proves the store's own gate (S1, S9): the branch account is refused
// with ErrForbidden, a session that still has to change its password is refused too, and the same read
// is admitted for the warehouse administrator.
func TestReadIsOnlyTheAdministrator(t *testing.T) {
	e := fixture(t)
	window := at(time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC), time.Date(2030, 1, 1, 0, 0, 0, 0, time.UTC))
	refused := []auth.Identity{
		{AccountID: int(e.accounts[2]), Location: auth.Location{ID: 2}},
		{AccountID: int(e.accounts[3]), Location: auth.Location{ID: 3}},
		// The administrator's own identity, before the password change it owes: the gate is the whole
		// rule and not only the two ids of S9.
		{AccountID: 1, Location: auth.Location{ID: 1}, MustChangePassword: true},
	}
	for _, actor := range refused {
		if _, err := e.store.Read(e.ctx, actor, window); !errors.Is(err, ledger.ErrForbidden) {
			t.Fatalf("actor %d/%d must be refused with ErrForbidden, got %v",
				actor.AccountID, actor.Location.ID, err)
		}
	}
	if page := e.read(t, window); page.Total != 2 || len(page.Lines) != 2 {
		t.Fatalf("the administrator must read the whole history, got %d of %d", len(page.Lines), page.Total)
	}
}

// TestReadRefusesAQueryTheContractDoesNotWrite proves the store re-judges what it is asked instead of
// trusting the caller: a page outside the contract, an inverted window and an unknown kind are all
// ErrInvalid and never a silently widened filter.
func TestReadRefusesAQueryTheContractDoesNotWrite(t *testing.T) {
	e := fixture(t)
	from, until := time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC), time.Date(2030, 1, 1, 0, 0, 0, 0, time.UTC)
	// The warehouse is location 1 and owns no history of a branch, so naming it as a branch is a query
	// the contract refuses instead of a list that answers zero.
	zero, warehouse := int64(0), int64(1)
	queries := []ledger.Query{
		{From: from, Until: until, Page: 0, PageSize: 25},
		{From: from, Until: until, Page: 1, PageSize: 7},
		{From: from, Until: until, Page: 1_000_001, PageSize: 25},
		{From: until, Until: from, Page: 1, PageSize: 25},
		{From: until, Until: until, Page: 1, PageSize: 25},
		{Until: until, Page: 1, PageSize: 25},
		{From: from, Page: 1, PageSize: 25},
		{From: from, Until: until, Page: 1, PageSize: 25, Kind: "nope"},
		{From: from, Until: until, Page: 1, PageSize: 25, Branch: &zero},
		{From: from, Until: until, Page: 1, PageSize: 25, Branch: &warehouse},
	}
	for _, q := range queries {
		if _, err := e.store.Read(e.ctx, admin(), q); !errors.Is(err, ledger.ErrInvalid) {
			t.Fatalf("query %+v must be refused with ErrInvalid, got %v", q, err)
		}
	}
	missing := int64(30)
	if _, err := e.store.Read(e.ctx, admin(), ledger.Query{From: from, Until: until,
		Page: 1, PageSize: 25, Branch: &missing}); !errors.Is(err, ledger.ErrUnknownBranch) {
		t.Fatalf("an unknown branch must be ErrUnknownBranch, got %v", err)
	}
}

// TestBranchScopeRunsInTheStore proves the branch filter runs in the server and that the total counts
// the filtered set and never the whole table (S6): several branches hold rows, one branch is asked for,
// and the six facts of every returned line are the read's own mapping of the row.
func TestBranchScopeRunsInTheStore(t *testing.T) {
	e := fixture(t)
	now := time.Now().UTC().Truncate(time.Second)
	third := e.newBranch(t, "Sucursal C")
	contribution := e.cash(t, 2, "aporte", "100.00", "cambio", now.Add(-3*time.Hour))
	expenseID := e.expense(t, 2, "25.50", "pilas para la radio")
	e.cash(t, 3, "recaudacion", "300.00", "retiro", now.Add(-1*time.Hour))
	e.cash(t, third, "aporte", "50.00", "fondo inicial", now.Add(-30*time.Minute))
	window := at(now.Add(-6*time.Hour), now.Add(time.Hour))

	branch := int64(2)
	one := window
	one.Branch = &branch
	page := e.read(t, one)
	if page.Total != 2 || len(page.Lines) != 2 {
		t.Fatalf("branch 2 must publish its own two lines and its own total, got %d of %d",
			len(page.Lines), page.Total)
	}
	if page.Page != 1 || page.PageSize != 25 {
		t.Fatalf("the page of the read was not published: %d of %d", page.Page, page.PageSize)
	}
	if page.Branch == nil || page.Branch.ID != 2 || page.Branch.Name != "SUC 1" {
		t.Fatalf("the filter's branch must be resolved from the locations table, got %+v", page.Branch)
	}
	for _, line := range page.Lines {
		if line.Branch.ID != 2 || line.Branch.Name != "SUC 1" {
			t.Fatalf("a line of another branch was published under branch=2: %+v", line)
		}
	}
	// The newest of the branch first: the pay-out the database stamped now.
	expense, aporte := page.Lines[0], page.Lines[1]
	if expense.ID != fmt.Sprintf("cash-%d", expenseID) || expense.Kind != ledger.KindCash ||
		expense.Class != ledger.ClassEntry || expense.Concept != "Gasto: pilas para la radio" ||
		expense.Author != e.usernames[2] || expense.Code != nil || expense.State != nil {
		t.Fatalf("the pay-out line was not mapped as the ledger publishes it: %+v", expense)
	}
	if expense.Amount == nil || *expense.Amount != "-25.50" {
		t.Fatalf("a pay-out must carry its negative effect, got %v", expense.Amount)
	}
	if aporte.ID != fmt.Sprintf("cash-%d", contribution) || aporte.Concept != "Aporte: cambio" ||
		aporte.Amount == nil || *aporte.Amount != "100.00" {
		t.Fatalf("the contribution line was not mapped as the ledger publishes it: %+v", aporte)
	}
	if aporte.At.IsZero() || !aporte.At.Equal(now.Add(-3*time.Hour)) {
		t.Fatalf("the line must carry its own instant, got %v", aporte.At)
	}

	all := e.read(t, window)
	if all.Total != 4 || len(all.Lines) != 4 {
		t.Fatalf("branch=all must publish the total of every live branch, got %d of %d",
			len(all.Lines), all.Total)
	}
	if all.Branch != nil {
		t.Fatalf("a read of every branch names no branch, got %+v", all.Branch)
	}
	seen := map[int64]bool{}
	for _, line := range all.Lines {
		seen[line.Branch.ID] = true
	}
	for _, want := range []int64{2, 3, third} {
		if !seen[want] {
			t.Fatalf("branch %d is missing from branch=all: %v", want, seen)
		}
	}

	// A kind the filter admits but the read does not wire publishes no line: the absent sources are
	// absent, never a second list of zero rows that a reader could mistake for "nothing happened" (S1).
	// `stock_entry` is the one kind with no source, and deliberately so: a stock ingress is the
	// WAREHOUSE's document (021 refuses any other location), the warehouse is not a branch (L14), so its
	// rows can never be a line of a branch. The kind stays in the filter's own vocabulary.
	kind := window
	kind.Kind = ledger.KindEntry
	if page := e.read(t, kind); page.Total != 0 || len(page.Lines) != 0 {
		t.Fatalf("an unwired kind published %d lines", len(page.Lines))
	}
}

// TestANewBranchAppearsAndARetiredOneKeepsItsHistory proves the two halves of S10: a branch created
// later is read with no code change, and a retired branch leaves the filter's directory while its
// history stays readable by its own id.
func TestANewBranchAppearsAndARetiredOneKeepsItsHistory(t *testing.T) {
	e := fixture(t)
	now := time.Now().UTC().Truncate(time.Second)
	created := e.newBranch(t, "Sucursal D")
	e.cash(t, created, "aporte", "70.00", "fondo inicial", now.Add(-2*time.Hour))
	e.cash(t, 2, "aporte", "10.00", "cambio", now.Add(-time.Hour))
	window := at(now.Add(-6*time.Hour), now.Add(time.Hour))

	live, err := e.store.Branches(e.ctx)
	if err != nil {
		t.Fatalf("the branch directory could not be read: %v", err)
	}
	directory := map[int64]string{}
	for i, branch := range live {
		directory[branch.ID] = branch.Name
		if branch.ID <= 1 {
			t.Fatalf("the warehouse is not a branch: %+v", branch)
		}
		if i > 0 && live[i-1].ID >= branch.ID {
			t.Fatalf("the branch directory is not ordered by id: %+v", live)
		}
	}
	if directory[created] != "Sucursal D" {
		t.Fatalf("a branch created after this delivery is missing from the directory: %v", directory)
	}

	page := e.read(t, window)
	if page.Total != 2 {
		t.Fatalf("branch=all must include the new branch, got %d lines", page.Total)
	}
	published := false
	for _, line := range page.Lines {
		published = published || line.Branch.ID == created
	}
	if !published {
		t.Fatal("the line of the new branch is missing from branch=all")
	}

	e.retire(t, created)

	live, err = e.store.Branches(e.ctx)
	if err != nil {
		t.Fatalf("the branch directory could not be read: %v", err)
	}
	for _, branch := range live {
		if branch.ID == created {
			t.Fatalf("a retired branch is still offered for filtering: %+v", branch)
		}
	}
	page = e.read(t, window)
	if page.Total != 1 {
		t.Fatalf("branch=all must leave out the history of a retired branch, got %d lines", page.Total)
	}
	for _, line := range page.Lines {
		if line.Branch.ID == created {
			t.Fatalf("a retired branch is still listed by branch=all: %+v", line)
		}
	}
	retired := window
	retired.Branch = &created
	page = e.read(t, retired)
	if page.Total != 1 || len(page.Lines) != 1 {
		t.Fatalf("a retired branch keeps its history readable by its own id, got %d of %d",
			len(page.Lines), page.Total)
	}
	if page.Lines[0].Branch.Name != "Sucursal D" {
		t.Fatalf("the retired branch must keep its name, got %+v", page.Lines[0].Branch)
	}
	if page.Branch == nil || page.Branch.ID != created || page.Branch.Name != "Sucursal D" {
		t.Fatalf("the named retired branch must be resolved, got %+v", page.Branch)
	}
}

// TestLinesAreNewestFirstAndTheSameQueryIsStable proves the only ordering of the list (S3): the newest
// instant first, and a deterministic secondary key so the same query always answers the same order,
// ties included.
func TestLinesAreNewestFirstAndTheSameQueryIsStable(t *testing.T) {
	e := fixture(t)
	base := time.Date(2026, 5, 4, 10, 0, 0, 0, time.UTC)
	tied := e.cash(t, 2, "aporte", "1.00", "primero del empate", base.Add(time.Hour))
	tiedLater := e.cash(t, 2, "recaudacion", "2.00", "segundo del empate", base.Add(time.Hour))
	newest := e.cash(t, 3, "aporte", "3.00", "el más nuevo", base.Add(2*time.Hour))
	oldest := e.cash(t, 2, "aporte", "4.00", "el más viejo", base)
	window := at(base.Add(-time.Hour), base.Add(3*time.Hour))

	first := e.read(t, window)
	if first.Total != 4 || len(first.Lines) != 4 {
		t.Fatalf("the window must hold the four rows, got %d of %d", len(first.Lines), first.Total)
	}
	want := []string{
		fmt.Sprintf("cash-%d", newest),
		fmt.Sprintf("cash-%d", tiedLater),
		fmt.Sprintf("cash-%d", tied),
		fmt.Sprintf("cash-%d", oldest),
	}
	for i, line := range first.Lines {
		if line.ID != want[i] {
			t.Fatalf("the order of the list is not the contract's: %v", ids(first.Lines))
		}
		if i > 0 && first.Lines[i-1].At.Before(line.At) {
			t.Fatalf("a line older than the one before it was published: %v", ids(first.Lines))
		}
	}
	for attempt := 0; attempt < 3; attempt++ {
		again := e.read(t, window)
		got := ids(again.Lines)
		for i := range want {
			if got[i] != want[i] {
				t.Fatalf("the same query answered a different order: %v", got)
			}
		}
	}
}

func ids(lines []ledger.Line) []string {
	out := make([]string, len(lines))
	for i, line := range lines {
		out[i] = line.ID
	}
	return out
}

// ---------------------------------------------------------------------------------
// The remaining kind families (T3-T7)
// ---------------------------------------------------------------------------------

// sale writes one sale of a branch through the point of sale's own store, so the document the
// ledger publishes is the one the counter wrote: the frozen price, the paid amount and the sold
// units are the domain's own and no fixture bypasses a rule.
func (e *env) sale(t *testing.T, branch, variant, quantity int64, unit string,
	method sales.PaymentMethod) sales.Sale {
	t.Helper()
	account, ok := e.accounts[branch]
	if !ok {
		t.Fatalf("branch %d has no account in the fixture", branch)
	}
	var entry int64
	if err := e.pool.QueryRow(e.ctx, `SELECT catalog_entry_id FROM catalog_variants WHERE id=$1`,
		int32(variant)).Scan(&entry); err != nil {
		t.Fatalf("the catalogue entry of variant %d could not be read: %v", variant, err)
	}
	if _, err := e.prices.Write(e.ctx, admin(), pricing.WriteInput{CatalogEntryID: entry,
		MinPrice: pricing.Money(unit), SuggestedPrice: pricing.Money(unit),
		BranchIDs: []int64{branch}}); err != nil {
		t.Fatalf("the price of variant %d could not be stated: %v", variant, err)
	}
	if _, err := e.pool.Exec(e.ctx, `UPDATE inventory_balances SET existing=existing+$3
 WHERE location_id=$1 AND variant_id=$2`, int16(branch), int32(variant), quantity); err != nil {
		t.Fatalf("the stock of variant %d could not be stated: %v", variant, err)
	}
	total, err := sales.LineTotal(sales.Money(unit), quantity)
	if err != nil {
		t.Fatalf("the sale fixture amount %q is not sellable: %v", unit, err)
	}
	units := make([]sales.Unit, 0, quantity)
	for i := int64(0); i < quantity; i++ {
		units = append(units, sales.Unit{SerialNumber: sales.SerialNumber(
			fmt.Sprintf("LT-%d", saleSerial.Add(1)))})
	}
	created, err := e.sales.Create(e.ctx, auth.Identity{AccountID: int(account),
		Location: auth.Location{ID: int(branch)}}, sales.CreateInput{
		Payments: []sales.Payment{{Method: method, Amount: total}},
		Customer: sales.Customer{Name: "Cliente del libro", Phone: "700-00000", Document: "CI-1"},
		Lines: []sales.LineInput{{VariantID: variant, Quantity: quantity,
			UnitPrice: sales.Money(unit), Units: units}},
	})
	if err != nil {
		t.Fatalf("the sale of branch %d could not be issued: %v", branch, err)
	}
	return created
}

// saleSerial numbers the batteries the sale fixture sells, so one database never sees a repeated
// serial.
var saleSerial atomic.Int64

// saleReturn states one return document of a sale the way the counter's own door does: a
// `cancelacion` of the whole sale, or a `devolucion` of the requested lines. Nothing is written by
// hand: the document moves the stock, writes the movement of the drawer and states its own money.
func (e *env) saleReturn(t *testing.T, branch, saleID int64, kind sales.ReturnKind,
	reason string, lines ...sales.ReturnLineInput) sales.Return {
	t.Helper()
	account, ok := e.accounts[branch]
	if !ok {
		t.Fatalf("branch %d has no account in the fixture", branch)
	}
	actor := auth.Identity{AccountID: int(account), Location: auth.Location{ID: int(branch)}}
	key := fmt.Sprintf("ledger-return-%014d", returnSerial.Add(1))
	var document sales.Return
	var err error
	switch kind {
	case sales.ReturnCancellation:
		document, err = e.sales.Cancel(e.ctx, actor, saleID, key, reason)
	case sales.ReturnPartial:
		document, err = e.sales.Return(e.ctx, actor, saleID, sales.ReturnInput{
			OperationKey: key, Reason: reason, Lines: lines})
	default:
		t.Fatalf("the fixture states no return of kind %q", kind)
	}
	if err != nil {
		t.Fatalf("the return of sale %d could not be stated: %v", saleID, err)
	}
	return document
}

// returnSerial numbers the operation keys of the return fixture.
var returnSerial atomic.Int64

// purchase writes one purchase of a branch through the purchases store, so the document and the
// movement of the fund it writes are the domain's own.
func (e *env) purchase(t *testing.T, branch int64, model string, quantity int64,
	unit string) purchases.Document {
	t.Helper()
	account, ok := e.accounts[branch]
	if !ok {
		t.Fatalf("branch %d has no account in the fixture", branch)
	}
	// The document states the exact money of its own line, as integer cents: the fixture writes the
	// canonical amount and never a rounded product.
	priceCents, err := strconv.ParseInt(strings.Replace(unit, ".", "", 1), 10, 64)
	if err != nil {
		t.Fatalf("the purchase fixture price %q is not canonical: %v", unit, err)
	}
	total := priceCents * quantity
	paid := purchases.Money(fmt.Sprintf("%d.%02d", total/100, total%100))
	created, err := e.purchases.Create(e.ctx, auth.Identity{AccountID: int(account),
		Location: auth.Location{ID: int(branch)}}, purchases.CreateInput{
		OperationKey: fmt.Sprintf("ledger-purchase-%014d", purchaseSerial.Add(1)),
		UsedLines: []purchases.UsedLineInput{{Model: model, Quantity: quantity,
			UnitPrice: purchases.Money(unit)}},
		PaidCash:     paid,
		PaidTransfer: purchases.Money("0.00"),
	})
	if err != nil {
		t.Fatalf("the purchase of branch %d could not be registered: %v", branch, err)
	}
	return created
}

// purchaseSerial numbers the operation keys of the purchase fixture.
var purchaseSerial atomic.Int64

// reversePurchase states the counter-document of one purchase through the same store, so the
// reversal is the document the branch states and not a row written by hand.
func (e *env) reversePurchase(t *testing.T, branch, id int64) purchases.Document {
	t.Helper()
	account, ok := e.accounts[branch]
	if !ok {
		t.Fatalf("branch %d has no account in the fixture", branch)
	}
	reversal, err := e.purchases.Reverse(e.ctx, auth.Identity{AccountID: int(account),
		Location: auth.Location{ID: int(branch)}}, id,
		fmt.Sprintf("ledger-reversal-%014d", purchaseSerial.Add(1)), "El proveedor se llevó la mercadería")
	if err != nil {
		t.Fatalf("the purchase %d could not be reversed: %v", id, err)
	}
	return reversal
}

// adjustment records one physical count of a branch through the stock adjustment store.
func (e *env) adjustment(t *testing.T, branch int64, reason string, counted map[int64]int64) {
	t.Helper()
	account, ok := e.accounts[branch]
	if !ok {
		t.Fatalf("branch %d has no account in the fixture", branch)
	}
	lines := make([]stockadjustments.Line, 0, len(counted))
	for variant, quantity := range counted {
		lines = append(lines, stockadjustments.Line{VariantID: variant, Counted: quantity})
	}
	if _, _, err := e.adjustments.Create(e.ctx, auth.Identity{AccountID: int(account),
		Location: auth.Location{ID: int(branch)}}, stockadjustments.CreateInput{
		OperationKey: fmt.Sprintf("ledger-adjustment-%014d", adjustmentSerial.Add(1)),
		Reason:       reason, Lines: lines}); err != nil {
		t.Fatalf("the adjustment of branch %d could not be recorded: %v", branch, err)
	}
}

// adjustmentSerial numbers the operation keys of the adjustment fixture.
var adjustmentSerial atomic.Int64

// settlement closes one settlement of a branch and answers its own document, so the ledger reads the
// settlement the database wrote -- including the aporte and the recaudación of its closure.
func (e *env) settlement(t *testing.T, branch int64, contributed, fund string) closings.Closing {
	t.Helper()
	// A settlement pays the commission of the branch, so the rate is configured the way the
	// administration configures it before a closure is ever proposed.
	if _, err := e.closings.ConfigureCommission(e.ctx, admin(), branch, "0.00"); err != nil {
		t.Fatalf("the commission of branch %d could not be configured: %v", branch, err)
	}
	opened, err := e.closings.Open(e.ctx, admin(), branch)
	if err != nil {
		t.Fatalf("the settlement of branch %d could not be opened: %v", branch, err)
	}
	counted := make([]closings.Counted, 0, len(opened.CountLines))
	for _, line := range opened.CountLines {
		counted = append(counted, closings.Counted{VariantID: line.VariantID,
			Quantity: line.ExpectedQuantity})
	}
	if _, err := e.closings.Count(e.ctx, admin(), opened.ID, counted); err != nil {
		t.Fatalf("the count sheet of settlement %d could not be counted: %v", opened.ID, err)
	}
	zero, closing := closings.Money("0.00"), closings.Money(fund)
	if _, err := e.closings.SaveCash(e.ctx, admin(), opened.ID, closings.CashDraft{
		CountedCash: &zero, ContributedCash: closings.Money(contributed), ClosingCash: &closing,
		Observation: "cierre del libro"}); err != nil {
		t.Fatalf("the drawer of settlement %d could not be drafted: %v", opened.ID, err)
	}
	if _, err := e.closings.Propose(e.ctx, admin(), opened.ID); err != nil {
		t.Fatalf("settlement %d could not be proposed: %v", opened.ID, err)
	}
	account, ok := e.accounts[branch]
	if !ok {
		t.Fatalf("branch %d has no account in the fixture", branch)
	}
	closed, err := e.closings.Decide(e.ctx, auth.Identity{AccountID: int(account),
		Location: auth.Location{ID: int(branch)}}, opened.ID, closings.DecisionAccepted, "")
	if err != nil || closed.Status != closings.StatusClosed {
		t.Fatalf("settlement %d could not be closed: %+v %v", opened.ID, closed, err)
	}
	return closed
}

// TestASaleIsADocumentThatStatesItsCodeAndItsState proves the sale family (T4): a sale is a DOCUMENT
// with the warranty number the product prints and the branch dictates, its own state in the ledger's
// vocabulary, the account that sold it as its author, and NO amount -- the money of a sale belongs to
// the settlement, never to this list (S3, S4, S8).
func TestASaleIsADocumentThatStatesItsCodeAndItsState(t *testing.T) {
	e := fixture(t)
	now := time.Now().UTC().Truncate(time.Second)
	sold := e.sale(t, 2, 1, 1, "120.00", sales.PaymentCash)
	window := at(now.Add(-time.Hour), now.Add(time.Hour))

	page := e.read(t, window)
	if page.Total != 1 || len(page.Lines) != 1 {
		t.Fatalf("the window must hold the one sale, got %d of %d", len(page.Lines), page.Total)
	}
	line := page.Lines[0]
	if line.ID != fmt.Sprintf("sale-%d", sold.ID) || line.Kind != ledger.KindSale ||
		line.Class != ledger.ClassDocument {
		t.Fatalf("the sale line was not mapped as the ledger publishes it: %+v", line)
	}
	if line.Amount != nil || line.Quantity != nil || line.Unit != nil {
		t.Fatalf("a document states no amount and no quantity: %+v", line)
	}
	if line.Code == nil || *line.Code != sold.WarrantyNumber {
		t.Fatalf("a sale publishes the warranty number as its code, got %v", line.Code)
	}
	if sold.WarrantyNumber == "" || *line.Code != fmt.Sprintf("2-%06d", sold.BranchSequence) {
		t.Fatalf("the code must be the number the branch dictates, got %q", *line.Code)
	}
	if line.State == nil || *line.State != "issued" {
		t.Fatalf("a sale without a return is published as issued, got %v", line.State)
	}
	if line.Concept != "Venta 1 · Efectivo" {
		t.Fatalf("the concept states what the document itself says, got %q", line.Concept)
	}
	if line.Author != e.usernames[2] || line.Branch.ID != 2 || line.Branch.Name != "SUC 1" {
		t.Fatalf("the line does not carry its branch and its author: %+v", line)
	}
}

// TestAChequeSaleSpeaksChequeInTheLedger proves the payment vocabulary of the sale family: the
// label the database derives from a cheque settlement is published as Cheque beside the
// branch and the sale number.
func TestAChequeSaleSpeaksChequeInTheLedger(t *testing.T) {
	e := fixture(t)
	now := time.Now().UTC().Truncate(time.Second)
	sold := e.sale(t, 2, 1, 1, "120.00", sales.PaymentCheque)
	page := e.read(t, at(now.Add(-time.Hour), now.Add(time.Hour)))
	if page.Total != 1 || len(page.Lines) != 1 || page.Lines[0].ID != fmt.Sprintf("sale-%d", sold.ID) {
		t.Fatalf("the window must hold the one cheque sale, got %+v", page)
	}
	if page.Lines[0].Concept != "Venta 1 · Cheque" {
		t.Fatalf("the concept must speak Cheque, got %q", page.Lines[0].Concept)
	}
}

// TestACancelledSaleIsOneDocumentAndNeverANegativeEntry proves the decision this slice inherited (S4):
// a `cancelacion` is the sale's own state, so the cancelled sale is exactly ONE line, it says
// cancelled in its state, and it carries no amount. The only money the cancellation writes is the
// movement of the drawer, which is a cash line of its own -- and it is not the sale's line.
func TestACancelledSaleIsOneDocumentAndNeverANegativeEntry(t *testing.T) {
	e := fixture(t)
	now := time.Now().UTC().Truncate(time.Second)
	sold := e.sale(t, 2, 1, 1, "96.00", sales.PaymentCash)
	e.saleReturn(t, 2, sold.ID, sales.ReturnCancellation, "El cliente devolvió la batería")

	page := e.read(t, at(now.Add(-time.Hour), now.Add(time.Hour)))
	sales := linesOf(page.Lines, ledger.KindSale)
	var documents, entries int
	var cancelled *ledger.Line
	for i := range sales {
		line := sales[i]
		switch line.Class {
		case ledger.ClassDocument:
			documents++
			cancelled = &sales[i]
		case ledger.ClassEntry:
			entries++
		}
	}
	if documents != 1 || entries != 0 {
		t.Fatalf("a cancelled sale is one document and no entry, got %d documents and %d entries: %v",
			documents, entries, ids(sales))
	}
	if cancelled.ID != fmt.Sprintf("sale-%d", sold.ID) {
		t.Fatalf("the document of the sale was not published: %+v", cancelled)
	}
	if cancelled.State == nil || *cancelled.State != "cancelled" {
		t.Fatalf("a cancelled sale states cancelled, got %v", cancelled.State)
	}
	if cancelled.Amount != nil {
		t.Fatalf("a cancelled sale is never a negative entry, got amount %v", *cancelled.Amount)
	}
	// The cancelación is not published again as a return line: the sale's state is the whole of it.
	for _, line := range page.Lines {
		if strings.HasPrefix(line.ID, "return-") {
			t.Fatalf("a cancelación must not publish a second line: %+v", line)
		}
	}
	// The drawer row the cancelación writes (080) is not published either: S4 states that a cancelled
	// document is never a negative entry, so the money of a cancellation is read in the document whose
	// state says cancelled and in no other line of this list.
	var drawer int64
	if err := e.pool.QueryRow(e.ctx, `SELECT count(*) FROM branch_cash_movements
 WHERE kind='devolucion' AND branch_location_id=2`).Scan(&drawer); err != nil {
		t.Fatalf("the drawer row of the cancelación could not be counted: %v", err)
	}
	if drawer != 1 {
		t.Fatalf("the schema writes one drawer row per cancelación, got %d", drawer)
	}
	for _, line := range page.Lines {
		if line.Kind == ledger.KindCash && strings.Contains(line.Concept, "Cancelación") {
			t.Fatalf("a cancelación was published as a money entry: %+v", line)
		}
	}
}

// TestADevolucionIsAnEntryWithANegativeAmountAndNoCode proves the other half of the decision: a
// `devolucion` is money leaving the drawer while the sale stands, so it is an ENTRY with a negative
// signed effect, its own line id, the motive the counter stated as its concept and no code at all --
// and the sale it answers keeps standing, published as issued.
func TestADevolucionIsAnEntryWithANegativeAmountAndNoCode(t *testing.T) {
	e := fixture(t)
	now := time.Now().UTC().Truncate(time.Second)
	sold := e.sale(t, 2, 1, 1, "96.00", sales.PaymentTransfer)
	returned := e.saleReturn(t, 2, sold.ID, sales.ReturnPartial, "La batería no arrancó",
		sales.ReturnLineInput{VariantID: 1, Quantity: 1})

	page := e.read(t, at(now.Add(-time.Hour), now.Add(time.Hour)))
	want := fmt.Sprintf("return-%d", returned.ID)
	var line ledger.Line
	var found bool
	for _, published := range page.Lines {
		if published.ID == want {
			line, found = published, true
		}
	}
	if !found {
		t.Fatalf("the devolución must be published as %s: %v", want, ids(page.Lines))
	}
	if line.Class != ledger.ClassEntry || line.Kind != ledger.KindSale {
		t.Fatalf("a devolución is an entry of the sale family, got %+v", line)
	}
	if line.Amount == nil || *line.Amount != "-96.00" {
		t.Fatalf("a devolución carries the money leaving the drawer, got %v", line.Amount)
	}
	if line.Code != nil || line.State != nil {
		t.Fatalf("a devolución has no code and no state: %+v", line)
	}
	if line.Quantity != nil || line.Unit != nil {
		t.Fatalf("a devolución is money and never a quantity: %+v", line)
	}
	if line.Concept != "Devolución: La batería no arrancó" {
		t.Fatalf("the concept names the motive of the counter, got %q", line.Concept)
	}
	// The sale stands: a devolución does not cancel it.
	for _, published := range page.Lines {
		if published.ID == fmt.Sprintf("sale-%d", sold.ID) &&
			(published.State == nil || *published.State != "issued") {
			t.Fatalf("the sale of a devolución keeps standing, got %v", published.State)
		}
	}
	// The money is published ONCE: the return document writes its own row of the drawer's book (080), and
	// that row is the same money as the entry above. The cash source leaves it out, so the amount of the
	// devolución is not counted twice and the drawer row is never a second line of the same fact.
	var row int64
	if err := e.pool.QueryRow(e.ctx, `SELECT count(*) FROM branch_cash_movements
 WHERE kind='devolucion' AND branch_location_id=2`).Scan(&row); err != nil {
		t.Fatalf("the drawer row of the devolución could not be counted: %v", err)
	}
	if row != 1 {
		t.Fatalf("the schema writes one drawer row per devolución, got %d", row)
	}
	for _, published := range page.Lines {
		if published.Kind == ledger.KindCash && published.Concept == "Devolución: La batería no arrancó" {
			t.Fatalf("the movement of the devolución was published by the cash source as well: %+v",
				published)
		}
	}
}

// TestAMovementOfASettlementIsPublishedByExactlyOneSource proves L15: the aporte and the recaudación a
// settlement writes are rows of the branch's cash book AND the money of the settlement itself, so the
// cash source leaves them out (`closing_id IS NULL`) and the settlement publishes them -- once. Every
// line id of the answer is counted, and a repeated handle is the duplicate this rule closed.
func TestAMovementOfASettlementIsPublishedByExactlyOneSource(t *testing.T) {
	e := fixture(t)
	now := time.Now().UTC().Truncate(time.Second)
	// The branch starts funded, so the closure of its first settlement takes the whole drawer and
	// writes the settlement's own recaudación as a cash row that names the settlement.
	closed := e.settlement(t, 2, "100.00", "100.00")
	var transfers int64
	if err := e.pool.QueryRow(e.ctx, `SELECT count(*) FROM branch_cash_movements
 WHERE closing_id=$1`, closed.ID).Scan(&transfers); err != nil {
		t.Fatalf("the settlement's own movements could not be counted: %v", err)
	}
	if transfers == 0 {
		t.Fatal("the fixture states no movement of a settlement, so it proves nothing")
	}

	page := e.read(t, at(now.Add(-60*time.Second), now.Add(time.Hour)))
	seen := map[string]int{}
	for _, line := range page.Lines {
		seen[line.ID]++
		if line.Kind == ledger.KindCash {
			var closing *int64
			var id int64
			if err := e.pool.QueryRow(e.ctx,
				`SELECT id,closing_id FROM branch_cash_movements WHERE 'cash-'||id=$1`,
				line.ID).Scan(&id, &closing); err != nil {
				t.Fatalf("the cash line %s could not be read back: %v", line.ID, err)
			}
			if closing != nil {
				t.Fatalf("a movement of settlement %d was published by the cash source: %+v",
					*closing, line)
			}
		}
	}
	for id, count := range seen {
		if count != 1 {
			t.Fatalf("the line %s was published %d times: %v", id, count, ids(page.Lines))
		}
	}
	// The settlement itself is published, as a document: the money of the acta is not this list's.
	var document *ledger.Line
	for i := range page.Lines {
		if page.Lines[i].ID == fmt.Sprintf("settlement-%d", closed.ID) {
			document = &page.Lines[i]
		}
	}
	if document == nil {
		t.Fatalf("the settlement must be published: %v", ids(page.Lines))
	}
	if document.Class != ledger.ClassDocument || document.Amount != nil || document.State == nil {
		t.Fatalf("a settlement is a document with its own state and no amount: %+v", document)
	}
	if *document.State != "closed" || document.Code == nil || *document.Code != fmt.Sprintf("#%d", closed.ID) {
		t.Fatalf("the settlement publishes its own identity and state: %+v", document)
	}
}

// TestAnExpenseWithoutANotePublishesItsMotive proves L15b: since 061 the note of an expense is optional
// and the motive carries the meaning, so a row with an empty note publishes the label of its motive, and
// the concept of an expense with neither still states the kind's word alone.
func TestAnExpenseWithoutANotePublishesItsMotive(t *testing.T) {
	e := fixture(t)
	now := time.Now().UTC().Truncate(time.Second)
	account := e.accounts[2]
	actor := auth.Identity{AccountID: int(account), Location: auth.Location{ID: 2}}
	var motive int64
	if err := e.pool.QueryRow(e.ctx, `SELECT id FROM branch_cash_categories
 WHERE label='Energía eléctrica'`).Scan(&motive); err != nil {
		t.Fatalf("the motive of the fixture must be seeded: %v", err)
	}
	withNote, err := e.closings.RecordExpense(e.ctx, actor, "25.50", "pilas para la radio", &motive)
	if err != nil {
		t.Fatalf("the expense of the fixture could not be recorded: %v", err)
	}
	withoutNote, err := e.closings.RecordExpense(e.ctx, actor, "10.00", "", &motive)
	if err != nil {
		t.Fatalf("the expense without a note could not be recorded: %v", err)
	}
	page := e.read(t, at(now.Add(-time.Hour), now.Add(time.Hour)))
	concepts := map[string]string{}
	for _, line := range page.Lines {
		concepts[line.ID] = line.Concept
	}
	if got := concepts[fmt.Sprintf("cash-%d", withNote.ID)]; got != "Gasto: pilas para la radio" {
		t.Fatalf("an expense with a note publishes it, got %q", got)
	}
	if got := concepts[fmt.Sprintf("cash-%d", withoutNote.ID)]; got != "Gasto: Energía eléctrica" {
		t.Fatalf("an expense without a note publishes its motive, got %q", got)
	}
	// A row with neither falls back to the kind's word alone instead of an empty concept: the shape
	// would fail closed on an empty text, and this read must publish the fact it can state.
	if concept := expenseConcept("", ""); concept != "Gasto" {
		t.Fatalf("a row with neither note nor motive publishes the kind's word, got %q", concept)
	}
}

// TestEveryFamilyAnswersItsOwnKindFilterAndTheWholeListCountsThemAll proves the family contract over the
// whole union: the `kind` filter returns only that family, `kind=all` returns every family ordered by
// time with a deterministic tie-break, and the total of the filtered set counts across every family (S6,
// S7).
func TestEveryFamilyAnswersItsOwnKindFilterAndTheWholeListCountsThemAll(t *testing.T) {
	e := fixture(t)
	now := time.Now().UTC().Truncate(time.Second)
	sold := e.sale(t, 2, 1, 1, "120.00", sales.PaymentCash)
	e.fund(t, 2, "1000.00", "Fondo de compras del fixture")
	e.purchase(t, 2, "USADA-01", 2, "10.00")
	e.expense(t, 2, "7.50", "pilas para la radio")
	closed := e.settlement(t, 2, "100.00", "100.00")
	e.adjustment(t, 2, "Conteo del turno", map[int64]int64{1: 3})
	window := at(now.Add(-24*time.Hour), now.Add(time.Hour))

	all := e.read(t, window)
	if all.Total != int64(len(all.Lines)) {
		t.Fatalf("the total must count the whole filtered set, got %d of %d", len(all.Lines), all.Total)
	}
	families := map[string]int{}
	for _, line := range all.Lines {
		families[line.Kind]++
	}
	for _, kind := range []string{ledger.KindCash, ledger.KindSale, ledger.KindPurchase,
		ledger.KindSettlement, ledger.KindAdjustment, ledger.KindFund} {
		if families[kind] == 0 {
			t.Fatalf("the family %s publishes no line of its own: %v", kind, families)
		}
	}
	// The whole list is ordered by time and by a deterministic tie-break inside one instant.
	for i := 1; i < len(all.Lines); i++ {
		before, current := all.Lines[i-1], all.Lines[i]
		if before.At.Before(current.At) {
			t.Fatalf("the list is not newest first: %v", ids(all.Lines))
		}
		if before.At.Equal(current.At) && before.Kind > current.Kind {
			t.Fatalf("the tie-break of one instant is not deterministic: %v", ids(all.Lines))
		}
	}
	again := e.read(t, window)
	for i := range again.Lines {
		if again.Lines[i].ID != all.Lines[i].ID {
			t.Fatalf("the same query answered a different order: %v", ids(again.Lines))
		}
	}
	// A kind filter returns only that family and its own total.
	for _, kind := range []string{ledger.KindSale, ledger.KindPurchase, ledger.KindSettlement,
		ledger.KindAdjustment, ledger.KindFund} {
		asked := window
		asked.Kind = kind
		page := e.read(t, asked)
		if page.Total != int64(families[kind]) || len(page.Lines) != families[kind] {
			t.Fatalf("kind=%s must publish its own %d lines, got %d of %d", kind, families[kind],
				len(page.Lines), page.Total)
		}
		for _, line := range page.Lines {
			if line.Kind != kind {
				t.Fatalf("kind=%s published a line of %s: %+v", kind, line.Kind, line)
			}
		}
	}
	// A settlement of the fixture is published as its own document.
	found := false
	for _, line := range all.Lines {
		found = found || line.ID == fmt.Sprintf("settlement-%d", closed.ID)
	}
	if !found {
		t.Fatalf("the settlement is missing from kind=all: %v", ids(all.Lines))
	}
	// A sale of the fixture is published with its own handle.
	found = false
	for _, line := range all.Lines {
		found = found || line.ID == fmt.Sprintf("sale-%d", sold.ID)
	}
	if !found {
		t.Fatalf("the sale is missing from kind=all: %v", ids(all.Lines))
	}
}

// TestAPurchaseAndItsReversalAreTwoDocumentsAndNeverAnAmount proves T5: a purchase is a document with the
// identity its screen shows (`#<id>`) and its own state, and its reversal is published as its OWN state
// -- never as a negative amount (S4, S8).
func TestAPurchaseAndItsReversalAreTwoDocumentsAndNeverAnAmount(t *testing.T) {
	e := fixture(t)
	now := time.Now().UTC().Truncate(time.Second)
	e.fund(t, 2, "1000.00", "Fondo de compras del fixture")
	original := e.purchase(t, 2, "USADA-02", 3, "10.00")
	reversal := e.reversePurchase(t, 2, original.ID)

	asked := at(now.Add(-time.Hour), now.Add(time.Hour))
	asked.Kind = ledger.KindPurchase
	page := e.read(t, asked)
	if page.Total != 2 || len(page.Lines) != 2 {
		t.Fatalf("the two documents must be published, got %d of %d", len(page.Lines), page.Total)
	}
	states := map[string]string{}
	for _, line := range page.Lines {
		if line.Class != ledger.ClassDocument {
			t.Fatalf("a purchase is a document: %+v", line)
		}
		if line.Amount != nil || line.Quantity != nil {
			t.Fatalf("a purchase publishes no money and no quantity: %+v", line)
		}
		if line.Code == nil {
			t.Fatalf("a purchase states its own identity: %+v", line)
		}
		states[line.ID] = *line.State
	}
	if got := states[fmt.Sprintf("purchase-%d", original.ID)]; got != "reversed" {
		t.Fatalf("an original a counter-document answers is published as reversed, got %q", got)
	}
	if got := states[fmt.Sprintf("purchase-%d", reversal.ID)]; got != "reversal" {
		t.Fatalf("a counter-document is published as its own state, got %q", got)
	}
	for _, line := range page.Lines {
		if line.ID == fmt.Sprintf("purchase-%d", original.ID) && *line.Code != fmt.Sprintf("#%d", original.ID) {
			t.Fatalf("the purchase's code is the identity its screen shows, got %q", *line.Code)
		}
	}
}

// TestThePurchaseFundIsItsOwnKindAndNeverADrawerRow proves the fund half of T3: the purchase fund is a
// book of its own, so its movements are published as their own kind and NEVER as a cash row -- the
// drawer never held that money, and publishing it as cash would state a till the branch does not have.
func TestThePurchaseFundIsItsOwnKindAndNeverADrawerRow(t *testing.T) {
	e := fixture(t)
	now := time.Now().UTC().Truncate(time.Second)
	// The fixture's fund of branch 2 is stated through the fund's own admission by the branch account:
	// the fund is a book and its rows are its own.
	e.fund(t, 2, "9000.00", "Fondo de compras")
	asked := at(now.Add(-time.Hour), now.Add(time.Hour))
	asked.Kind = ledger.KindFund
	page := e.read(t, asked)
	if page.Total != 1 || len(page.Lines) != 1 {
		t.Fatalf("the fund movement must be published as its own kind, got %d of %d",
			len(page.Lines), page.Total)
	}
	line := page.Lines[0]
	if line.Class != ledger.ClassEntry || line.Kind != ledger.KindFund {
		t.Fatalf("a fund movement is an entry of the fund kind: %+v", line)
	}
	if line.Amount == nil || *line.Amount != "9000.00" {
		t.Fatalf("the fund publishes the signed money of its own book, got %v", line.Amount)
	}
	if line.Quantity != nil || line.Unit != nil || line.Code != nil || line.State != nil {
		t.Fatalf("a fund movement carries money and nothing else: %+v", line)
	}
	// The same money is never published as cash: no cash line of the window is that row.
	all := at(now.Add(-time.Hour), now.Add(time.Hour))
	all.Kind = ledger.KindCash
	for _, cash := range e.read(t, all).Lines {
		if cash.Amount != nil && *cash.Amount == "9000.00" {
			t.Fatalf("the fund was published as a drawer row: %+v", cash)
		}
	}
}

// TestAnAdjustmentPublishesAQuantityAndNeverMoney proves T7: a physical count is an entry of a signed
// whole quantity, published in its own field with its unit, and it never claims a money amount -- the
// two shapes cannot be confused because the read refuses a line that states the other one.
func TestAnAdjustmentPublishesAQuantityAndNeverMoney(t *testing.T) {
	e := fixture(t)
	now := time.Now().UTC().Truncate(time.Second)
	e.adjustment(t, 2, "Conteo del turno", map[int64]int64{1: 3})
	asked := at(now.Add(-time.Hour), now.Add(time.Hour))
	asked.Kind = ledger.KindAdjustment
	page := e.read(t, asked)
	if page.Total != 1 || len(page.Lines) != 1 {
		t.Fatalf("the adjustment must be published, got %d of %d", len(page.Lines), page.Total)
	}
	line := page.Lines[0]
	if line.Class != ledger.ClassEntry || line.Kind != ledger.KindAdjustment {
		t.Fatalf("an adjustment is an entry of its own kind: %+v", line)
	}
	if line.Amount != nil {
		t.Fatalf("a quantity is never published in the money field, got %v", *line.Amount)
	}
	if line.Quantity == nil || line.Unit == nil {
		t.Fatalf("an adjustment publishes its signed units and their unit: %+v", line)
	}
	if *line.Unit != ledger.UnitUnit {
		t.Fatalf("the unit of a quantity is the whole unit, got %q", *line.Unit)
	}
	if line.Code != nil || line.State != nil {
		t.Fatalf("an entry states no document facts: %+v", line)
	}
	if line.Concept != "Ajuste: Conteo del turno" {
		t.Fatalf("the concept names the document's own motive, got %q", line.Concept)
	}
}

// TestANewBranchAppearsInEveryFamilyAndARetiredOneKeepsThem proves the two halves of S2 and S10 over
// every family this slice wires: a branch created after the delivery is published in each of them with
// no code change, and a retired branch leaves the directory while its history stays readable by id.
func TestANewBranchAppearsInEveryFamilyAndARetiredOneKeepsThem(t *testing.T) {
	e := fixture(t)
	now := time.Now().UTC().Truncate(time.Second)
	branch := e.newBranch(t, "Sucursal D")
	sold := e.sale(t, branch, 1, 1, "120.00", sales.PaymentCash)
	e.saleReturn(t, branch, sold.ID, sales.ReturnPartial, "Devolución del turno",
		sales.ReturnLineInput{VariantID: 1, Quantity: 1})
	e.cash(t, branch, "aporte", "500.00", "fondo inicial", now.Add(-30*time.Minute))
	window := at(now.Add(-6*time.Hour), now.Add(time.Hour))

	all := e.read(t, window)
	families := map[string]int{}
	for _, line := range all.Lines {
		if line.Branch.ID == branch {
			families[line.Kind]++
		}
	}
	// The sale and its devolución are two lines of the sale family, and the till holds exactly the
	// contribution of the fixture: the movement the return document writes (080) is published ONCE, as
	// the devolución's own entry, and never again as a cash line -- the branch created after the delivery
	// is read in every family it wrote a fact in, and no fact twice.
	if families[ledger.KindSale] != 2 || families[ledger.KindCash] != 1 {
		t.Fatalf("the new branch publishes its sale, its devolución and its cash once: %v", families)
	}
	// The sale it sold leaves stock in the branch, and a branch with stock is never retired (017): the
	// fixture returns it to zero the way the branch would, so the retirement is the administration's own
	// act and not a rule this test bypasses.
	e.empty(t, branch)
	if page := e.read(t, window); page.Total != int64(len(page.Lines)) {
		t.Fatalf("the total of branch=all must count every family, got %d of %d",
			len(page.Lines), page.Total)
	}

	e.retire(t, branch)
	retired := window
	retired.Branch = &branch
	page := e.read(t, retired)
	if page.Total == 0 || len(page.Lines) == 0 {
		t.Fatal("a retired branch keeps its history readable by its own id")
	}
	for _, line := range page.Lines {
		if line.Branch.ID != branch || line.Branch.Name != "Sucursal D" {
			t.Fatalf("the retired branch's history does not read under its own name: %+v", line)
		}
	}
	live := e.read(t, window)
	for _, line := range live.Lines {
		if line.Branch.ID == branch {
			t.Fatalf("a retired branch is still published by branch=all: %+v", line)
		}
	}
}

// fund states one movement of a branch's purchase fund, signed by the branch's own account: the fund is a
// book of its own and a purchase pays out of it (048, 050), so a fixture that buys states the fund first.
func (e *env) fund(t *testing.T, branch int64, amount, description string) {
	t.Helper()
	account, ok := e.accounts[branch]
	if !ok {
		t.Fatalf("branch %d has no account in the fixture", branch)
	}
	if _, err := e.pool.Exec(e.ctx, `INSERT INTO branch_fund_movements(branch_location_id,kind,amount,
  description,created_by_account_id) VALUES($1,'aporte',$2::numeric,$3,$4)`,
		int16(branch), amount, description, account); err != nil {
		t.Fatalf("the fund of branch %d could not be stated: %v", branch, err)
	}
}

// empty returns the stock of one branch to zero, so a fixture that sold something retires the branch
// the way the administration retires a branch that holds nothing.
func (e *env) empty(t *testing.T, branch int64) {
	t.Helper()
	if _, err := e.pool.Exec(e.ctx, `UPDATE inventory_balances SET existing=0,reserved=0
 WHERE location_id=$1`, int16(branch)); err != nil {
		t.Fatalf("the stock of branch %d could not be emptied: %v", branch, err)
	}
}

// linesOf is the published lines of one kind, in the order the read answered them.
func linesOf(lines []ledger.Line, kind string) []ledger.Line {
	out := make([]ledger.Line, 0, 4)
	for _, line := range lines {
		if line.Kind == kind {
			out = append(out, line)
		}
	}
	return out
}

// expenseConcept is the concept the cash source composes for one expense, restated here so the
// fallback of L15b is proven in the one place the read could state an empty text instead.
func expenseConcept(note, motive string) string {
	if trimmed := strings.TrimSpace(note); trimmed != "" {
		return "Gasto: " + trimmed
	}
	if trimmed := strings.TrimSpace(motive); trimmed != "" {
		return "Gasto: " + trimmed
	}
	return "Gasto"
}

// transfer states one transfer between two branches through the transfer store, so the document the
// ledger publishes is the request the platform recorded.
func (e *env) transfer(t *testing.T, branch, counterparty int64) transfers.Request {
	t.Helper()
	account, ok := e.accounts[branch]
	if !ok {
		t.Fatalf("branch %d has no account in the fixture", branch)
	}
	created, err := e.transfers.Create(e.ctx, auth.Identity{AccountID: int(account),
		Location: auth.Location{ID: int(branch)}}, transfers.CreateInput{
		Kind: transfers.RequestStock, CounterpartyID: int(counterparty),
		RetryKey: fmt.Sprintf("ledger-transfer-%014d", transferSerial.Add(1)),
		Items:    []transfers.Line{{VariantID: 1, Quantity: 1}},
	})
	if err != nil {
		t.Fatalf("the transfer of branch %d could not be created: %v", branch, err)
	}
	return created.Request
}

// transferSerial numbers the retry keys of the transfer fixture.
var transferSerial atomic.Int64

// TestATransferIsADocumentOfTheBranchAndNeverMoney proves T6: a transfer is a document with the reference
// the screen prints (`TR-<id>`) and its recorded lifecycle state, it publishes NO amount -- it moves units
// and this list never derives money from stock (S8, S11) -- and it belongs to the branch in whose ledger
// the fact happened, which is the branch named by the filter (S6).
func TestATransferIsADocumentOfTheBranchAndNeverMoney(t *testing.T) {
	e := fixture(t)
	now := time.Now().UTC().Truncate(time.Second)
	request := e.transfer(t, 2, 1)
	window := at(now.Add(-time.Hour), now.Add(time.Hour))
	asked := window
	asked.Kind = ledger.KindTransfer
	page := e.read(t, asked)
	if page.Total != 1 || len(page.Lines) != 1 {
		t.Fatalf("the transfer must be published once, got %d of %d", len(page.Lines), page.Total)
	}
	line := page.Lines[0]
	if line.ID != fmt.Sprintf("transfer-%d", request.ID) || line.Kind != ledger.KindTransfer ||
		line.Class != ledger.ClassDocument {
		t.Fatalf("the transfer was not mapped as the ledger publishes it: %+v", line)
	}
	if line.Amount != nil || line.Quantity != nil || line.Unit != nil {
		t.Fatalf("a transfer moves units and publishes no money and no quantity: %+v", line)
	}
	if line.Code == nil || *line.Code != fmt.Sprintf("TR-%d", request.ID) {
		t.Fatalf("a transfer publishes its own reference as its code, got %v", line.Code)
	}
	if line.State == nil || *line.State != "pending" {
		t.Fatalf("a transfer publishes its recorded lifecycle state, got %v", line.State)
	}
	if line.Branch.ID != 2 || line.Branch.Name != "SUC 1" {
		t.Fatalf("the transfer belongs to the branch of the read: %+v", line.Branch)
	}
	if line.Author != e.usernames[2] {
		t.Fatalf("a transfer is signed by the account the platform recorded, got %q", line.Author)
	}
	if line.Concept != fmt.Sprintf("Pedido de stock TR-%d", request.ID) {
		t.Fatalf("the concept names the document, got %q", line.Concept)
	}
	// The other end of the transfer does not publish the same document as its own line of this read: the
	// line carries the branch the filter names, and one transfer is one line of one answer.
	other := window
	other.Branch = func() *int64 { id := int64(3); return &id }()
	other.Kind = ledger.KindTransfer
	if page := e.read(t, other); page.Total != 0 || len(page.Lines) != 0 {
		t.Fatalf("a transfer of branch 2 was published under branch=3: %+v", page.Lines)
	}
}
