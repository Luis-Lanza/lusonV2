package closings_test

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"luson/api/internal/auth"
	"luson/api/internal/closings"
)

// TestFundMovementRecordIsTheBranchOwn pins S1, S2 and S3 at the store: the branch records an
// `aporte` in its own purchase fund book, the warehouse writes none, no other kind is admitted
// through this path and every refused shape leaves the book and the operational drawer untouched.
func TestFundMovementRecordIsTheBranchOwn(t *testing.T) {
	e := fixture(t)
	cashBefore := e.scalar(t, `SELECT count(*) FROM branch_cash_movements`)
	movement, err := e.store.RecordFundMovement(e.ctx, identity(2), "aporte",
		closings.Money("150.50"), "Aporte de la sucursal")
	if err != nil {
		t.Fatalf("the branch must record its own fund aporte: %v", err)
	}
	if movement.ID < 1 || movement.BranchID != 2 || movement.Kind != "aporte" ||
		movement.Amount != "150.50" || movement.Description != "Aporte de la sucursal" ||
		movement.CreatedByAccountID != 2 || movement.OccurredAt.IsZero() ||
		movement.CorrectsID != nil {
		t.Fatalf("the recorded fund movement is not the published row: %+v", movement)
	}
	if rows := e.scalar(t, `SELECT count(*) FROM branch_fund_movements WHERE branch_location_id=2`); rows != 1 {
		t.Fatalf("the branch must own exactly the row it recorded, got %d", rows)
	}
	if cashAfter := e.scalar(t, `SELECT count(*) FROM branch_cash_movements`); cashAfter != cashBefore {
		t.Fatalf("a fund movement must never touch the operational drawer: %d before, %d after",
			cashBefore, cashAfter)
	}
	// Every branch writes its own book only, and the warehouse has none.
	other, err := e.store.RecordFundMovement(e.ctx, identity(3), "aporte",
		closings.Money("25.00"), "Aporte de la otra sucursal")
	if err != nil || other.BranchID != 3 || other.CreatedByAccountID != 3 {
		t.Fatalf("another branch records only its own fund: %+v %v", other, err)
	}
	for name, actor := range map[string]auth.Identity{
		"warehouse":    warehouse(),
		"empty":        {},
		"wrong branch": {AccountID: 2, Location: auth.Location{ID: 3}},
		"must change":  {AccountID: 2, Location: auth.Location{ID: 2}, MustChangePassword: true},
	} {
		_, err := e.store.RecordFundMovement(e.ctx, actor, "aporte",
			closings.Money("10.00"), "Movimiento no admitido")
		if !errors.Is(err, closings.ErrForbidden) {
			t.Fatalf("%s must be forbidden: %v", name, err)
		}
	}
	// No manual money-out kind exists here (S2): only `aporte` is admitted, and every malformed
	// shape is refused before the database is touched.
	before := e.scalar(t, `SELECT count(*) FROM branch_fund_movements`)
	for _, tc := range []struct{ kind, amount, description string }{
		{"compra", "1.00", "Compra manual"},
		{"reposicion", "1.00", "Reposición manual"},
		{"devolucion", "1.00", "Devolución manual"},
		{"correccion", "1.00", "Corrección sin objetivo"},
		{"", "1.00", "Aporte sin tipo"},
		{"aporte", "0.00", "Aporte en cero"},
		{"aporte", "-1.00", "Aporte negativo"},
		{"aporte", "1.234", "Aporte con tres decimales"},
		{"aporte", "1.00", ""},
		{"aporte", "1.00", "   "},
		{"aporte", "1.00", strings.Repeat("ñ", closings.MaxDescription+1)},
	} {
		_, err := e.store.RecordFundMovement(e.ctx, identity(2), tc.kind,
			closings.Money(tc.amount), tc.description)
		if !errors.Is(err, closings.ErrInvalid) {
			t.Fatalf("%s/%q/%q must be refused as invalid, got %v", tc.kind, tc.amount,
				tc.description, err)
		}
	}
	if after := e.scalar(t, `SELECT count(*) FROM branch_fund_movements`); after != before {
		t.Fatalf("a refused fund movement wrote a row: %d after %d", after, before)
	}
	// The database's own admission still refuses a branch-written `devolucion` (LF001, S2).
	_, err = e.pool.Exec(e.ctx, `INSERT INTO branch_fund_movements(branch_location_id,kind,amount,
 description,created_by_account_id) VALUES(3,'devolucion',1.00,'Devolución manual',3)`)
	var pg *pgconn.PgError
	if !errors.As(err, &pg) || pg.Code != "LF001" ||
		!strings.Contains(pg.Message, "Only the closing of a settlement") {
		t.Fatalf("a branch-written devolucion must be refused by LF001, got %v", err)
	}
	// A frozen branch writes no fund movement.
	if _, err := e.store.Open(e.ctx, warehouse(), 2); err != nil {
		t.Fatalf("the settlement could not be opened: %v", err)
	}
	written := e.scalar(t, `SELECT count(*) FROM branch_fund_movements WHERE branch_location_id=2`)
	_, err = e.store.RecordFundMovement(e.ctx, identity(2), "aporte",
		closings.Money("5.00"), "Aporte durante rendición")
	refused(t, err, closings.ErrBranchFrozen)
	if after := e.scalar(t, `SELECT count(*) FROM branch_fund_movements
 WHERE branch_location_id=2`); after != written {
		t.Fatalf("a refused fund movement wrote a row: %d after %d", after, written)
	}
}

// TestFundCorrectionRefusalsAreNotOutages pins S4 at the store: a correction answers a movement
// of its own branch with the opposite effect, the tope is the sum of the corrections against the
// original amount (LF002), and an unknown, foreign or correction target is the named target
// refusal (LF001) rather than an outage.
func TestFundCorrectionRefusalsAreNotOutages(t *testing.T) {
	e := fixture(t)
	original, err := e.store.RecordFundMovement(e.ctx, identity(2), "aporte",
		closings.Money("100.00"), "Aporte inicial")
	if err != nil {
		t.Fatalf("the initial fund aporte must be admitted: %v", err)
	}
	first, err := e.store.CorrectFundMovement(e.ctx, identity(2), original.ID,
		closings.Money("30.00"), "Aporte mal cargado")
	if err != nil {
		t.Fatalf("a movement of its own branch must be correctable: %v", err)
	}
	if first.ID <= original.ID || first.Kind != "correccion" || first.CorrectsID == nil ||
		*first.CorrectsID != original.ID || first.Amount != "30.00" || first.BranchID != 2 ||
		first.CreatedByAccountID != 2 {
		t.Fatalf("the correction is not the row this book states: %+v", first)
	}
	if book := e.fundBook(t, 2); book != "70.00" {
		t.Fatalf("a correction of an aporte reverses its direction, got %s", book)
	}

	// LF002 is the sum against abs(original amount): 30.00 is used, 70.01 exceeds and 70.00 fits.
	_, err = e.store.CorrectFundMovement(e.ctx, identity(2), original.ID,
		closings.Money("70.01"), "Corrijo de más")
	refused(t, err, closings.ErrStateConflict)
	if errors.Is(err, closings.ErrUnavailable) {
		t.Fatalf("an excess over the corrected amount is a conflict, never an outage: %v", err)
	}
	var exceeds *closings.CorrectionExceeds
	if !errors.As(err, &exceeds) {
		t.Fatalf("the excess must be named for the route that acts on it: %v", err)
	}
	if _, err := e.store.CorrectFundMovement(e.ctx, identity(2), original.ID,
		closings.Money("70.00"), "El resto del aporte"); err != nil {
		t.Fatalf("the rest of the movement still fits under its amount: %v", err)
	}
	_, err = e.store.CorrectFundMovement(e.ctx, identity(2), original.ID,
		closings.Money("0.01"), "Un centavo más")
	refused(t, err, closings.ErrStateConflict)
	if book := e.fundBook(t, 2); book != "0.00" {
		t.Fatalf("the corrections brought the fund to zero, got %s", book)
	}

	// LF001 is a target the book may not answer: unknown, another branch's, another correction.
	for name, corrects := range map[string]int64{
		"unknown":    original.ID + 100_000,
		"correction": first.ID,
	} {
		_, err := e.store.CorrectFundMovement(e.ctx, identity(2), corrects,
			closings.Money("1.00"), "Objetivo que no se corrige")
		refused(t, err, closings.ErrInvalid)
		var target *closings.CorrectionTargetInvalid
		if !errors.As(err, &target) {
			t.Fatalf("%s must be named as an invalid correction target: %v", name, err)
		}
		if errors.Is(err, closings.ErrUnavailable) {
			t.Fatalf("%s must never be an outage: %v", name, err)
		}
	}
	other, err := e.store.RecordFundMovement(e.ctx, identity(3), "aporte",
		closings.Money("50.00"), "Aporte de la otra sucursal")
	if err != nil {
		t.Fatalf("the other branch's fund must be admitted: %v", err)
	}
	_, err = e.store.CorrectFundMovement(e.ctx, identity(2), other.ID,
		closings.Money("5.00"), "No es un movimiento mío")
	var target *closings.CorrectionTargetInvalid
	if !errors.As(err, &target) {
		t.Fatalf("a foreign movement must be an invalid correction target: %v", err)
	}

	// A malformed shape writes nothing; a movement id is never zero and the text is the book's.
	before := e.scalar(t, `SELECT count(*) FROM branch_fund_movements`)
	if _, err := e.store.CorrectFundMovement(e.ctx, identity(2), 0,
		closings.Money("1.00"), "Sin movimiento"); !errors.Is(err, closings.ErrInvalid) {
		t.Fatalf("a zero movement id must be invalid, got %v", err)
	}
	for _, tc := range []struct {
		corrects            int64
		amount, description string
	}{
		{original.ID, "0.00", "Corrección en cero"},
		{original.ID, "-1.00", "Corrección negativa"},
		{original.ID, "1.00", ""},
		{original.ID, "1.00", "   "},
		{original.ID, "1.00", strings.Repeat("ñ", closings.MaxDescription+1)},
	} {
		_, err := e.store.CorrectFundMovement(e.ctx, identity(2), tc.corrects,
			closings.Money(tc.amount), tc.description)
		if !errors.Is(err, closings.ErrInvalid) {
			t.Fatalf("correction %q/%q must be invalid, got %v", tc.amount, tc.description, err)
		}
	}
	for name, actor := range map[string]auth.Identity{
		"warehouse":    warehouse(),
		"wrong branch": {AccountID: 2, Location: auth.Location{ID: 3}},
		"must change":  {AccountID: 2, Location: auth.Location{ID: 2}, MustChangePassword: true},
	} {
		_, err := e.store.CorrectFundMovement(e.ctx, actor, other.ID,
			closings.Money("1.00"), "Corrección no autorizada")
		if !errors.Is(err, closings.ErrForbidden) {
			t.Fatalf("%s must be forbidden: %v", name, err)
		}
	}
	if after := e.scalar(t, `SELECT count(*) FROM branch_fund_movements`); after != before {
		t.Fatalf("a refused correction wrote a row: %d after %d", after, before)
	}
	// A frozen branch corrects nothing.
	if _, err := e.store.Open(e.ctx, warehouse(), 2); err != nil {
		t.Fatalf("the settlement could not be opened: %v", err)
	}
	_, err = e.store.CorrectFundMovement(e.ctx, identity(2), original.ID,
		closings.Money("1.00"), "Corrección durante rendición")
	refused(t, err, closings.ErrBranchFrozen)
	if after := e.scalar(t, `SELECT count(*) FROM branch_fund_movements`); after != before {
		t.Fatalf("a refused correction wrote a row: %d after %d", after, before)
	}
}

// TestFundCorrectionNeverLeavesTheFundNegative pins S8 at the store: a correction whose effect
// would leave the fund below zero is refused with LF003's own typed refusal carrying the balance
// and the requested amount, writes nothing, and a correction that lands the fund on zero is
// admitted.
func TestFundCorrectionNeverLeavesTheFundNegative(t *testing.T) {
	e := fixture(t)
	original, err := e.store.RecordFundMovement(e.ctx, identity(2), "aporte",
		closings.Money("100.00"), "Aporte inicial")
	if err != nil {
		t.Fatalf("the initial fund aporte must be admitted: %v", err)
	}
	e.purchase(t, "fund-bound-purchase-01", "80.00")
	if book := e.fundBook(t, 2); book != "20.00" {
		t.Fatalf("the purchase must charge the fund to 20.00, got %s", book)
	}
	before := e.scalar(t, `SELECT count(*) FROM branch_fund_movements`)
	_, err = e.store.CorrectFundMovement(e.ctx, identity(2), original.ID,
		closings.Money("50.00"), "Corrección que excede el saldo")
	refused(t, err, closings.ErrStateConflict)
	if errors.Is(err, closings.ErrUnavailable) {
		t.Fatalf("an insufficient fund is a conflict, never an outage: %v", err)
	}
	var insufficient *closings.FundInsufficient
	if !errors.As(err, &insufficient) {
		t.Fatalf("the bound must be the named fund refusal: %v", err)
	}
	if insufficient.Balance != "20.00" || insufficient.Requested != "50.00" {
		t.Fatalf("the refusal must state the balance and the request: %+v", insufficient)
	}
	if after := e.scalar(t, `SELECT count(*) FROM branch_fund_movements`); after != before {
		t.Fatalf("a refused correction wrote a row: %d after %d", after, before)
	}
	if book := e.fundBook(t, 2); book != "20.00" {
		t.Fatalf("a refused correction left the book unchanged, got %s", book)
	}
	// Zero is not negative: correcting the rest of the original amount is admitted.
	if _, err := e.store.CorrectFundMovement(e.ctx, identity(2), original.ID,
		closings.Money("20.00"), "Corrección hasta cero"); err != nil {
		t.Fatalf("a correction that lands the fund on zero must be admitted: %v", err)
	}
	if book := e.fundBook(t, 2); book != "0.00" {
		t.Fatalf("the correction must bring the fund to zero, got %s", book)
	}
	// A correction of a `compra` puts money back in and is admitted on an empty fund.
	var compraID int64
	if err := e.pool.QueryRow(e.ctx, `SELECT id FROM branch_fund_movements
 WHERE branch_location_id=2 AND kind='compra' ORDER BY id DESC LIMIT 1`).Scan(&compraID); err != nil {
		t.Fatalf("the compra id could not be read: %v", err)
	}
	moneyIn, err := e.store.CorrectFundMovement(e.ctx, identity(2), compraID,
		closings.Money("30.00"), "La compra fue menor")
	if err != nil {
		t.Fatalf("a correction that returns money to the fund must be admitted: %v", err)
	}
	if moneyIn.Kind != "correccion" || moneyIn.CorrectsID == nil || *moneyIn.CorrectsID != compraID ||
		e.fundBook(t, 2) != "30.00" {
		t.Fatalf("the correction of a compra must return money to the fund: %+v %s",
			moneyIn, e.fundBook(t, 2))
	}
}

// TestFundLedgerReadsTheBookRangeAndBalance pins S5 at the store: the ledger publishes every
// movement of the requested half-open window oldest first with its signed effect and author, its
// balance is the signed sum of the whole book whatever the window, the newest 500 rows are kept
// with truncated, and the branch scope is the session's own.
func TestFundLedgerReadsTheBookRangeAndBalance(t *testing.T) {
	e := fixture(t)
	aporte, err := e.store.RecordFundMovement(e.ctx, identity(2), "aporte",
		closings.Money("300.00"), "Carga inicial")
	if err != nil {
		t.Fatalf("the initial fund aporte must be recorded: %v", err)
	}
	time.Sleep(2 * time.Millisecond)
	correction, err := e.store.CorrectFundMovement(e.ctx, identity(2), aporte.ID,
		closings.Money("50.00"), "Carga mal contada")
	if err != nil {
		t.Fatalf("the fund correction must be recorded: %v", err)
	}
	time.Sleep(2 * time.Millisecond)
	e.purchase(t, "fund-ledger-purchase-01", "80.00")
	time.Sleep(2 * time.Millisecond)
	e.closeFundWindow(t, "500.00", "120.00")
	if other, err := e.store.RecordFundMovement(e.ctx, identity(3), "aporte",
		closings.Money("999.00"), "Aporte de la otra sucursal"); err != nil || other.BranchID != 3 {
		t.Fatalf("the other branch's fund must stay its own: %+v %v", other, err)
	}

	book, err := e.store.FundLedger(e.ctx, identity(2), nil, nil)
	if err != nil {
		t.Fatalf("the branch must read its own fund ledger: %v", err)
	}
	if book.Since != nil || book.Until != nil || book.Truncated || book.Balance != "120.00" {
		t.Fatalf("the whole book states its whole balance and no bounds: %+v", book)
	}
	if len(book.Movements) != 4 {
		t.Fatalf("the book must list every movement of the branch: %+v", book.Movements)
	}
	want := []struct {
		kind, amount, effect string
		corrects             int64
		account              int64
	}{
		{"aporte", "300.00", "300.00", 0, 2},
		{"correccion", "50.00", "-50.00", aporte.ID, 2},
		{"compra", "80.00", "-80.00", 0, 2},
		{"devolucion", "50.00", "-50.00", 0, 1},
	}
	for index, expected := range want {
		movement := book.Movements[index]
		if movement.Kind != expected.kind || movement.Amount != closings.Money(expected.amount) ||
			movement.Effective != closings.Signed(expected.effect) ||
			movement.CreatedByAccountID != expected.account || movement.OccurredAt.IsZero() ||
			movement.BranchID != 2 || !closings.AccountUsername(movement.CreatedByUsername) {
			t.Fatalf("row %d must be %s %s %s: %+v", index, expected.kind, expected.amount,
				expected.effect, movement)
		}
		if expected.corrects == 0 {
			if movement.CorrectsID != nil {
				t.Fatalf("row %d is not a correction and names no target: %+v", index, movement)
			}
		} else if movement.CorrectsID == nil || *movement.CorrectsID != expected.corrects {
			t.Fatalf("row %d must name the movement it answers: %+v", index, movement)
		}
	}
	if book.Movements[1].ID != correction.ID {
		t.Fatalf("the correction row must be the one that was written: %+v", book.Movements[1])
	}
	// The window is half-open and still states the balance of the whole book (S5).
	from := correction.OccurredAt
	until := book.Movements[3].OccurredAt
	window, err := e.store.FundLedger(e.ctx, identity(2), &from, &until)
	if err != nil {
		t.Fatalf("an explicit fund window must be readable: %v", err)
	}
	if window.Since == nil || !window.Since.Equal(from) || window.Until == nil ||
		!window.Until.Equal(until) || window.Balance != "120.00" || len(window.Movements) != 2 ||
		window.Movements[0].ID != correction.ID || window.Movements[1].Kind != "compra" {
		t.Fatalf("the window must keep its rows and the whole-book balance: %+v", window)
	}
	// An empty window keeps the same whole-book balance, and an inverted window is invalid.
	future := time.Now().Add(time.Hour)
	empty, err := e.store.FundLedger(e.ctx, identity(2), &future, nil)
	if err != nil || len(empty.Movements) != 0 || empty.Balance != "120.00" || empty.Truncated {
		t.Fatalf("an empty fund window is a book of nothing: %+v %v", empty, err)
	}
	tooEarly := time.Now().Add(time.Hour)
	later := tooEarly.Add(time.Minute)
	if _, err := e.store.FundLedger(e.ctx, identity(2), &tooEarly, &later); err != nil {
		t.Fatalf("a future window is valid: %v", err)
	}
	invertedFrom := later
	if _, err := e.store.FundLedger(e.ctx, identity(2), &invertedFrom, &tooEarly); !errors.Is(err, closings.ErrInvalid) {
		t.Fatalf("an inverted window must be invalid, got %v", err)
	}

	// A branch that never closed inherits no cut; the warehouse and an unprovisioned session read nothing.
	for name, actor := range map[string]auth.Identity{
		"warehouse":    warehouse(),
		"empty":        {},
		"wrong branch": {AccountID: 2, Location: auth.Location{ID: 3}},
		"must change":  {AccountID: 2, Location: auth.Location{ID: 2}, MustChangePassword: true},
	} {
		_, err := e.store.FundLedger(e.ctx, actor, nil, nil)
		if !errors.Is(err, closings.ErrForbidden) {
			t.Fatalf("%s must be forbidden on the fund ledger: %v", name, err)
		}
	}

	// More than 500 rows keep the newest 500 and state it; the balance still counts every row.
	if _, err := e.pool.Exec(e.ctx, `INSERT INTO branch_fund_movements(branch_location_id,kind,amount,
 description,created_by_account_id)
 SELECT 3,'aporte',1.00,'Aporte '||row,3 FROM generate_series(1,501) row`); err != nil {
		t.Fatalf("the long fund book could not be filled: %v", err)
	}
	// The inserted rows share one instant, so their order is the id order; the oldest id is dropped.
	all := e.text(t, `SELECT count(*) FROM branch_fund_movements WHERE branch_location_id=3`)
	if all != "502" {
		t.Fatalf("branch 3 must hold its own initial plus 501 rows, got %s", all)
	}
	long, err := e.store.FundLedger(e.ctx, identity(3), nil, nil)
	if err != nil {
		t.Fatalf("a long fund ledger must be readable: %v", err)
	}
	if len(long.Movements) != 500 || !long.Truncated || long.Balance != "1500.00" {
		t.Fatalf("a long book must publish its newest 500 rows and its whole balance: %d %+v",
			len(long.Movements), long)
	}
	for index := 1; index < len(long.Movements); index++ {
		if long.Movements[index-1].ID >= long.Movements[index].ID {
			t.Fatalf("the published rows must advance by id: %d then %d", long.Movements[index-1].ID,
				long.Movements[index].ID)
		}
	}
}

// TestPurchaseFundExpectedIncludesFundMovementsAndFreezesClosedActas pins S9 at the store: the
// expected fund of a period is its inherited balance plus the signed sum of the non-closing fund
// movements of its own window (the one rule), the metrics and the acta publish the same number,
// and a closed settlement is never recalculated by what happens after its cut.
func TestPurchaseFundExpectedIncludesFundMovementsAndFreezesClosedActas(t *testing.T) {
	e := fixture(t)
	first := e.closeFundWindow(t, "500.00", "300.00")
	if book := e.fundBook(t, 2); book != "300.00" {
		t.Fatalf("the first closure must leave 300.00 in the book, got %s", book)
	}
	aporte, err := e.store.RecordFundMovement(e.ctx, identity(2), "aporte",
		closings.Money("200.00"), "Aporte del período")
	if err != nil {
		t.Fatalf("the period aporte must be admitted: %v", err)
	}
	if _, err := e.store.CorrectFundMovement(e.ctx, identity(2), aporte.ID,
		closings.Money("50.00"), "Aporte mal cargado"); err != nil {
		t.Fatalf("the period correction must be admitted: %v", err)
	}
	charged := e.purchase(t, "fund-expected-01", "100.00")
	if _, err := e.purchases.Reverse(e.ctx, identity(2), charged.ID,
		"fund-expected-reverse-01", "la batería no servía"); err != nil {
		t.Fatalf("the reversal must be admitted: %v", err)
	}
	e.purchase(t, "fund-expected-02", "40.00")

	opened, err := e.store.Open(e.ctx, warehouse(), 2)
	if err != nil {
		t.Fatalf("the second settlement could not be opened: %v", err)
	}
	read := mustRead(t, e, opened.ID)
	if read.PurchaseFundOpening != "300.00" || read.PurchasesCash != "40.00" ||
		read.PurchasesTotal != "40.00" || read.PurchaseFundExpected != "410.00" ||
		read.PurchaseFundEffective != "110.00" {
		t.Fatalf("the expectation must include the period's non-closing movements: %+v", read)
	}
	period := opened.ID
	metrics, err := e.store.Metrics(e.ctx, identity(2), closings.MetricsPeriod{ClosingID: &period})
	if err != nil {
		t.Fatalf("the period metrics could not be read: %v", err)
	}
	if metrics.Fund == nil || metrics.Fund.Expected != "410.00" || metrics.Fund.Opening != "300.00" ||
		metrics.Fund.Purchases != "40.00" {
		t.Fatalf("the metrics envelope must publish the same expectation as the acta: %+v", metrics.Fund)
	}

	// Close the second period leaving 200.00, then move the book in the following period: the
	// closed acta keeps the 410.00 expectation it signed.
	e.countAll(t, opened.ID)
	zero, contribution, held := closings.Money("0.00"), closings.Money("500.00"), closings.Money("200.00")
	if _, err := e.store.SaveCash(e.ctx, warehouse(), opened.ID, closings.CashDraft{
		CountedCash: &zero, ContributedCash: contribution, ClosingCash: &contribution,
		PurchaseFundCounted: &held, PurchaseFundCash: &held, Observation: "segundo período",
	}); err != nil {
		t.Fatalf("the second period drawer could not be drafted: %v", err)
	}
	if _, err := e.store.Propose(e.ctx, warehouse(), opened.ID); err != nil {
		t.Fatalf("the second period could not be proposed: %v", err)
	}
	closed, err := e.store.Decide(e.ctx, identity(2), opened.ID, closings.DecisionAccepted, "")
	if err != nil {
		t.Fatalf("the second period must close: %v", err)
	}
	if closed.PurchaseFundExpected != "410.00" || closed.PurchaseFundCash == nil ||
		*closed.PurchaseFundCash != "200.00" {
		t.Fatalf("the closed second acta must keep its envelope: %+v", closed)
	}
	if _, err := e.store.RecordFundMovement(e.ctx, identity(2), "aporte",
		closings.Money("100.00"), "Aporte del período siguiente"); err != nil {
		t.Fatalf("the following period aporte must be admitted: %v", err)
	}
	if _, err := e.store.CorrectFundMovement(e.ctx, identity(2), aporte.ID,
		closings.Money("25.00"), "Corrección del período siguiente"); err != nil {
		t.Fatalf("the following period correction must be admitted: %v", err)
	}
	again := mustRead(t, e, closed.ID)
	if again.PurchaseFundOpening != "300.00" || again.PurchasesCash != "40.00" ||
		again.PurchaseFundExpected != "410.00" || again.PurchaseFundCash == nil ||
		*again.PurchaseFundCash != "200.00" {
		t.Fatalf("a closed acta must never be recalculated by later movements: %+v", again)
	}
	// The following period inherits the fund the closure left and adds its own movements only.
	third, err := e.store.Open(e.ctx, warehouse(), 2)
	if err != nil {
		t.Fatalf("the third settlement could not be opened: %v", err)
	}
	next := mustRead(t, e, third.ID)
	if next.PurchaseFundOpening != "200.00" || next.PurchasesCash != "0.00" ||
		next.PurchaseFundExpected != "275.00" || next.PurchaseFundEffective != "75.00" {
		t.Fatalf("the following period must include only its own non-closing movements: %+v", next)
	}
	period = third.ID
	nextMetrics, err := e.store.Metrics(e.ctx, identity(2), closings.MetricsPeriod{ClosingID: &period})
	if err != nil {
		t.Fatalf("the third period metrics could not be read: %v", err)
	}
	if nextMetrics.Fund == nil || nextMetrics.Fund.Expected != "275.00" {
		t.Fatalf("the metrics of the following period must publish the same expectation: %+v",
			nextMetrics.Fund)
	}
	_ = first
}

// TestPurchaseFundExpectedIsOpeningPlusTheSignedEffect pins the one arithmetic of S9 as its own
// rule: canonical amounts only, and a negative effect states a shortage instead of an outage.
func TestPurchaseFundExpectedIsOpeningPlusTheSignedEffect(t *testing.T) {
	expected, err := closings.PurchaseFundExpected(amount(t, "300.00"), closings.Signed("110.00"))
	if err != nil || expected != "410.00" {
		t.Fatalf("300.00 + 110.00 must be 410.00, got %q %v", expected, err)
	}
	shortfall, err := closings.PurchaseFundExpected(amount(t, "0.00"), closings.Signed("-120.50"))
	if err != nil || shortfall != "-120.50" {
		t.Fatalf("0.00 - 120.50 must keep its sign, got %q %v", shortfall, err)
	}
	for _, tc := range []struct{ opening, effect string }{
		{"0.0", "0.00"}, {"-1.00", "0.00"}, {"1.00", "0.0"}, {"1.00", ""},
	} {
		if _, err := closings.PurchaseFundExpected(closings.Money(tc.opening),
			closings.Signed(tc.effect)); !errors.Is(err, closings.ErrInvalid) {
			t.Fatalf("%q + %q must be refused", tc.opening, tc.effect)
		}
	}
}
