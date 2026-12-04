package ledger_test

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/auth"
	"luson/api/internal/bootstrap"
	"luson/api/internal/config"
	"luson/api/internal/ledger"
	"luson/api/internal/testpg"
)

// The ledger's read is proven against the isolated PostgreSQL fixture: the admin gate, the branch
// directory and the rows the list publishes are the database's own, and nothing here is proven by a
// fake. Without an admitted LUSON_TEST_PG_MANIFEST every test below fails closed inside testpg.Open,
// exactly like every other database fixture of this repository.

type env struct {
	ctx   context.Context
	pool  *pgxpool.Pool
	store *ledger.Store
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
	e := &env{ctx: ctx, pool: p, store: ledger.New(p), accounts: map[int64]int64{},
		usernames: map[int64]string{}}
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
// the filtered set and never the whole table (S6): three branches hold rows, one branch is asked for,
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
	if page.Branch == nil || page.Branch.ID != 2 || page.Branch.Name != "Sucursal A" {
		t.Fatalf("the filter's branch must be resolved from the locations table, got %+v", page.Branch)
	}
	for _, line := range page.Lines {
		if line.Branch.ID != 2 || line.Branch.Name != "Sucursal A" {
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

	// A kind the filter admits but the read does not wire yet publishes no line: the absent sources are
	// absent, never a second list of zero rows that a reader could mistake for "nothing happened" (S1).
	kind := window
	kind.Kind = ledger.KindPurchase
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
