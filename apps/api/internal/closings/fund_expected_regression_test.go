package closings_test

import (
	"testing"
	"time"

	"luson/api/internal/closings"
)

// TestFundExpectedIncludesFirstPeriodAporte pins the first-period boundary of S9: the first
// settlement of a branch starts at its earliest activity, which includes a fund movement, so an
// aporte registered before the first rendición enters the expectation of its own period.
func TestFundExpectedIncludesFirstPeriodAporte(t *testing.T) {
	e := fixture(t)
	if _, err := e.store.RecordFundMovement(e.ctx, identity(2), "aporte",
		closings.Money("200.00"), "Aporte previo a la primera rendicion"); err != nil {
		t.Fatal(err)
	}
	opened, err := e.store.Open(e.ctx, warehouse(), 2)
	if err != nil {
		t.Fatal(err)
	}
	read := mustRead(t, e, opened.ID)
	if read.PurchaseFundExpected != "200.00" {
		t.Fatalf("opening=%q effective=%q expected=%q book=%s", read.PurchaseFundOpening,
			read.PurchaseFundEffective, read.PurchaseFundExpected, e.fundBook(t, 2))
	}
}

// insertPastFundState writes a closed settlement of the past and an old fund aporte: at now-3h by
// default, or exactly at the settlement's closed_at when backfillAtClosed is true to reproduce the
// opening row of migration 048.
func insertPastFundState(t *testing.T, e *env, stated string, backfillAtClosed bool) {
	t.Helper()
	tx, err := e.pool.Begin(e.ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(e.ctx) }()
	if _, err := tx.Exec(e.ctx, `SET LOCAL session_replication_role = replica`); err != nil {
		t.Fatal(err)
	}
	var closedAt time.Time
	if err := tx.QueryRow(e.ctx, `INSERT INTO branch_closings(branch_location_id,status,
 period_start,cut_at,closed_at,commission_rate_percent,counted_cash,contributed_cash,closing_cash,
 purchase_fund_counted,purchase_fund_cash,opened_by_account_id)
 VALUES(2,'closed',now()-interval '4 hours',now()-interval '2 hours',
 now()-interval '2 hours',12.50,500.00,0.00,500.00,$1::numeric,$1::numeric,1) RETURNING closed_at`,
		stated).Scan(&closedAt); err != nil {
		t.Fatal(err)
	}
	at := "now()-interval '3 hours'"
	if backfillAtClosed {
		at = "$1"
	}
	if _, err := tx.Exec(e.ctx, `INSERT INTO branch_fund_movements(branch_location_id,kind,amount,
 description,occurred_at,created_by_account_id)
 VALUES(2,'aporte',500.00,'Carga de fondo anterior a la rendición',`+at+`,2)`, closedAt); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(e.ctx); err != nil {
		t.Fatal(err)
	}
}

// TestFundExpectedDoesNotDoubleBackfilledOpening pins the boundary rule of S9: the legacy opening
// row written at the previous closure's instant is already inside purchase_fund_opening, so the
// next window must not count it again.
func TestFundExpectedDoesNotDoubleBackfilledOpening(t *testing.T) {
	e := fixture(t)
	insertPastFundState(t, e, "300.00", true)
	next, err := e.store.Open(e.ctx, warehouse(), 2)
	if err != nil {
		t.Fatal(err)
	}
	read := mustRead(t, e, next.ID)
	if read.PurchaseFundOpening != "300.00" || read.PurchaseFundExpected != "300.00" {
		t.Fatalf("opening=%q effective=%q expected=%q", read.PurchaseFundOpening,
			read.PurchaseFundEffective, read.PurchaseFundExpected)
	}
}

// TestClosedActaFundExpectedIsFrozen pins the frozen rule of S9: a closed settlement recorded
// under the previous semantics keeps the expectation it published instead of recomputing the new
// formula over its old window.
func TestClosedActaFundExpectedIsFrozen(t *testing.T) {
	e := fixture(t)
	id := e.pastFundSettlement(t, 2, "300.00", false)
	acta := mustRead(t, e, id)
	if acta.PurchaseFundExpected != "0.00" {
		t.Fatalf("closed acta expected=%q opening=%q effective=%q",
			acta.PurchaseFundExpected, acta.PurchaseFundOpening, acta.PurchaseFundEffective)
	}
}

// TestNewClosedActaFreezesExpectedIncludingAporte proves the other half of the frozen rule: a
// settlement closed under the new formula freezes the expectation that includes its period's
// aporte, stores it in the row, and keeps it after later periods move the book.
func TestNewClosedActaFreezesExpectedIncludingAporte(t *testing.T) {
	e := fixture(t)
	if _, err := e.store.RecordFundMovement(e.ctx, identity(2), "aporte",
		closings.Money("200.00"), "Aporte del primer período"); err != nil {
		t.Fatal(err)
	}
	opened, err := e.store.Open(e.ctx, warehouse(), 2)
	if err != nil {
		t.Fatal(err)
	}
	e.countAll(t, opened.ID)
	zero, contribution, envelope := closings.Money("0.00"), closings.Money("500.00"),
		closings.Money("200.00")
	if _, err := e.store.SaveCash(e.ctx, warehouse(), opened.ID, closings.CashDraft{
		CountedCash: &zero, ContributedCash: contribution, ClosingCash: &contribution,
		PurchaseFundCounted: &envelope, PurchaseFundCash: &envelope,
		Observation: "fondo del primer período",
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := e.store.Propose(e.ctx, warehouse(), opened.ID); err != nil {
		t.Fatal(err)
	}
	closed, err := e.store.Decide(e.ctx, identity(2), opened.ID, closings.DecisionAccepted, "")
	if err != nil {
		t.Fatal(err)
	}
	if closed.PurchaseFundExpected != "200.00" {
		t.Fatalf("the new closed acta must freeze its expected fund: %+v", closed)
	}
	if stored := e.text(t, `SELECT coalesce(purchase_fund_expected::text,'NULL')
 FROM branch_closings WHERE id=$1`, closed.ID); stored != "200.00" {
		t.Fatalf("the closure must freeze the expected fund in the row, got %q", stored)
	}
	if _, err := e.store.RecordFundMovement(e.ctx, identity(2), "aporte",
		closings.Money("300.00"), "Aporte del período siguiente"); err != nil {
		t.Fatal(err)
	}
	again := mustRead(t, e, closed.ID)
	if again.PurchaseFundExpected != "200.00" {
		t.Fatalf("a later period must never recalculate the closed expected fund: %+v", again)
	}
}

// TestRejectedActaKeepsFrozenFundExpected pins the rejected half of the frozen rule: a branch
// rejection keeps the expectation of the offer it answered, including a new-settlement aporte, and
// the frozen column keeps that value after the rejection.
func TestRejectedActaKeepsFrozenFundExpected(t *testing.T) {
	e := fixture(t)
	if _, err := e.store.RecordFundMovement(e.ctx, identity(2), "aporte",
		closings.Money("200.00"), "Aporte del período rechazado"); err != nil {
		t.Fatal(err)
	}
	opened, err := e.store.Open(e.ctx, warehouse(), 2)
	if err != nil {
		t.Fatal(err)
	}
	e.countAll(t, opened.ID)
	zero, contribution := closings.Money("0.00"), closings.Money("500.00")
	if _, err := e.store.SaveCash(e.ctx, warehouse(), opened.ID, closings.CashDraft{
		CountedCash: &zero, ContributedCash: contribution, ClosingCash: &contribution,
		Observation: "oferta rechazada",
	}); err != nil {
		t.Fatal(err)
	}
	proposed, err := e.store.Propose(e.ctx, warehouse(), opened.ID)
	if err != nil {
		t.Fatal(err)
	}
	if proposed.PurchaseFundExpected != "200.00" {
		t.Fatalf("the proposal must freeze the expected fund: %+v", proposed)
	}
	rejected, err := e.store.Decide(e.ctx, identity(2), opened.ID, closings.DecisionRejected,
		"el conteo estaba mal")
	if err != nil {
		t.Fatal(err)
	}
	if rejected.PurchaseFundExpected != "200.00" {
		t.Fatalf("the rejected offer must keep its frozen expected fund: %+v", rejected)
	}
	if stored := e.text(t, `SELECT coalesce(purchase_fund_expected::text,'NULL')
 FROM branch_closings WHERE id=$1`, rejected.ID); stored != "200.00" {
		t.Fatalf("the rejected row must keep its frozen expected fund, got %q", stored)
	}
}
