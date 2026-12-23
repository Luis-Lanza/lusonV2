package sales_test

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"luson/api/internal/auth"
	"luson/api/internal/sales"
)

// returnSeq numbers every operation key of this file: the key is the caller's and 080 states
// its shape (sixteen to a hundred and twenty-eight characters of letters, digits, dash and
// underscore), so a fixture key is long enough without sharing state between tests.
var returnSeq atomic.Int64

func returnKey() string { return fmt.Sprintf("sale-return-%014d", returnSeq.Add(1)) }

// reason is the motive every fixture return states: a return without one is not a document of
// this domain, so no test can omit it.
const reason = "Cliente devuelve la batería"

// soldIn registers one sale of the fixture with the actor that signs it and answers its
// persisted detail, so a test reads the serials the counter actually registered instead of
// inventing them.
func soldIn(t *testing.T, e *env, actor auth.Identity, variantID, quantity int64, unit string) sales.Detail {
	t.Helper()
	created, err := e.store.Create(e.ctx, actor, sale(variantID, quantity, unit))
	if err != nil {
		t.Fatalf("the sale fixture must be admitted: %v", err)
	}
	detail, err := e.store.Read(e.ctx, actor, created.ID)
	if err != nil {
		t.Fatalf("the sale fixture must be readable: %v", err)
	}
	return detail
}

// soldAt is soldIn in the branch's own account: bootstrap assigns account N to location N, so
// the cashier of a branch is the only account that sells and returns there (S4).
func soldAt(t *testing.T, e *env, branch, variantID, quantity int64, unit string) sales.Detail {
	t.Helper()
	return soldIn(t, e, clerk(int(branch)), variantID, quantity, unit)
}

// cardSale settles one sale with a card, so the branch's drawer collects no cash: the money of
// that sale was never in the till and a return of it has nothing to pay with (S3, S19).
func cardSale(variantID, quantity int64, unit string) sales.CreateInput {
	total, err := sales.LineTotal(sales.Money(unit), quantity)
	if err != nil {
		panic("fixture sale amount is not canonical: " + err.Error())
	}
	return sales.CreateInput{
		Payments: []sales.Payment{{Method: sales.PaymentCard, Amount: total}},
		Customer: sales.Customer{Name: "Cliente Mostrador", Phone: "700-00000", Document: "V-123"},
		Lines: []sales.LineInput{{VariantID: variantID, Quantity: quantity,
			UnitPrice: sales.Money(unit), Units: units(quantity, months(6))}},
	}
}

// backdate moves the sale's own clock, which is what the month of a return is counted against.
// A sale is immutable by trigger (025), so the one guard that freezes its row is disabled for
// the shortest possible window, exactly as the fixtures of this repository do.
func (e *env) backdate(t *testing.T, saleID int64, days int) {
	t.Helper()
	enable := func() {
		cleanup, done := context.WithTimeout(context.Background(), 10*time.Second)
		defer done()
		_, _ = e.pool.Exec(cleanup, "ALTER TABLE sales ENABLE TRIGGER protect_sales")
	}
	t.Cleanup(enable)
	if _, err := e.pool.Exec(e.ctx, "ALTER TABLE sales DISABLE TRIGGER protect_sales"); err != nil {
		t.Fatalf("the backdating fixture could not open: %v", err)
	}
	if _, err := e.pool.Exec(e.ctx,
		"UPDATE sales SET created_at = now() - ($1::int || ' days')::interval WHERE id=$2", days, saleID); err != nil {
		enable()
		t.Fatalf("the sale could not be backdated: %v", err)
	}
	enable()
}

// preVerticalSale stores a sale the counter of this vertical can no longer write: one battery
// line and not one sold unit, which is the shape the ledger held before the series existed
// (S11). The unit count of a document is a deferred guard (LV012) with a door on the sale and
// a door on its lines, so both are disabled for the shortest possible window -- the document
// predates the rule, at either door -- and it is written whole inside one transaction.
func (e *env) preVerticalSale(t *testing.T, variantID, quantity int64, unit string) int64 {
	t.Helper()
	enable := func() {
		cleanup, done := context.WithTimeout(context.Background(), 10*time.Second)
		defer done()
		_, _ = e.pool.Exec(cleanup, "ALTER TABLE sales ENABLE TRIGGER require_sale_units")
		_, _ = e.pool.Exec(cleanup, "ALTER TABLE sale_lines ENABLE TRIGGER require_sale_line_units")
	}
	t.Cleanup(enable)
	if _, err := e.pool.Exec(e.ctx, "ALTER TABLE sales DISABLE TRIGGER require_sale_units"); err != nil {
		t.Fatalf("the pre-vertical fixture could not open: %v", err)
	}
	if _, err := e.pool.Exec(e.ctx, "ALTER TABLE sale_lines DISABLE TRIGGER require_sale_line_units"); err != nil {
		t.Fatalf("the pre-vertical fixture could not step around the line door: %v", err)
	}
	amount, err := sales.LineTotal(sales.Money(unit), quantity)
	if err != nil {
		enable()
		t.Fatalf("the pre-vertical amount is not canonical money: %v", err)
	}
	tx, err := e.pool.Begin(e.ctx)
	if err != nil {
		enable()
		t.Fatal("the pre-vertical sale transaction failed")
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	var id int64
	if err := tx.QueryRow(e.ctx, `INSERT INTO sales(branch_location_id,customer_name,customer_phone,
 customer_document,cash_amount,total,created_by_account_id)
 VALUES(2,'Cliente Mostrador','700-00000','V-123',$1,$1,2) RETURNING id`, string(amount)).Scan(&id); err != nil {
		enable()
		t.Fatalf("the pre-vertical sale header failed: %v", err)
	}
	if _, err := tx.Exec(e.ctx, `INSERT INTO sale_lines(sale_id,variant_id,quantity,unit_price)
 VALUES($1,$2,$3,$4)`, id, int32(variantID), quantity, unit); err != nil {
		enable()
		t.Fatalf("the pre-vertical sale line failed: %v", err)
	}
	if err := tx.Commit(e.ctx); err != nil {
		enable()
		t.Fatalf("the pre-vertical sale must commit: %v", err)
	}
	enable()
	return id
}

// freeze opens the settlement of a branch, which is the freeze every write of that branch reads
// (LC001): the branch closes or waits it out, and it is never an outage.
func (e *env) freeze(t *testing.T, branch int64) {
	t.Helper()
	if _, err := e.pool.Exec(e.ctx, `INSERT INTO branch_closings(branch_location_id,period_start,opened_by_account_id)
 VALUES($1,now(),1)`, int16(branch)); err != nil {
		t.Fatalf("the settlement fixture must be admitted: %v", err)
	}
}

// fund puts money in the branch's till the way a movement of the period does: a return pays
// cash out of the drawer, so a test that wants the money to leave starts by making sure it is
// there.
func (e *env) fund(t *testing.T, branch int64, amount string) {
	t.Helper()
	if _, err := e.pool.Exec(e.ctx, `INSERT INTO branch_cash_movements(
        branch_location_id,kind,amount,description,created_by_account_id)
 VALUES($1,'aporte',$2::numeric,'Fondo de la prueba',$3)`,
		int16(branch), amount, int64(branch)); err != nil {
		t.Fatalf("the fund of the till must be admitted: %v", err)
	}
}

// claim opens the warranty claim of one sold serial, in the shape the branch states it: the
// serial and the failure, and the database resolves the live sale from the serial.
func (e *env) claim(t *testing.T, serial sales.SerialNumber) {
	t.Helper()
	if _, err := e.pool.Exec(e.ctx, `INSERT INTO warranty_cases(branch_location_id,origin,serial_number,
 declared_failure,created_by_account_id)
 VALUES(2,'warranty_claim',$1,'No arranca el motor',2)`, string(serial)); err != nil {
		t.Fatalf("the claim fixture must be admitted: %v", err)
	}
}

// movement is one row of the branch's till, as the book states it.
type movement struct{ Kind, Amount, Description string }

// movements reads the cash book of one branch in the order it was written.
func (e *env) movements(t *testing.T, branch int64) []movement {
	t.Helper()
	rows, err := e.pool.Query(e.ctx, `SELECT kind,amount::text,description FROM branch_cash_movements
 WHERE branch_location_id=$1 ORDER BY id`, int16(branch))
	if err != nil {
		t.Fatal("cash book read failed")
	}
	defer rows.Close()
	result := []movement{}
	for rows.Next() {
		var row movement
		if rows.Scan(&row.Kind, &row.Amount, &row.Description) != nil {
			t.Fatal("cash book read failed")
		}
		result = append(result, row)
	}
	if rows.Err() != nil {
		t.Fatal("cash book read failed")
	}
	return result
}

// refunds reads only the movements a return wrote, so a test never counts the fund of the
// drawer as money that came back.
func (e *env) refunds(t *testing.T, branch int64) []movement {
	t.Helper()
	result := []movement{}
	for _, row := range e.movements(t, branch) {
		if row.Kind == "devolucion" {
			result = append(result, row)
		}
	}
	return result
}

// saleRow reads one persisted sale exactly as the database states it, so a test proves a return
// wrote no sale: no credit note, no edited column, no rewritten money (S3, S16).
func (e *env) saleRow(t *testing.T, saleID int64) string {
	t.Helper()
	var row string
	if err := e.pool.QueryRow(e.ctx,
		"SELECT to_jsonb(sale)::text FROM sales sale WHERE sale.id=$1", saleID).Scan(&row); err != nil {
		t.Fatalf("the sale row could not be read: %v", err)
	}
	return row
}

// storedText reads one value of the database's own state as text, so a test states a column the
// way the database wrote it instead of the way a reader formats it.
func (e *env) storedText(t *testing.T, query string, args ...any) string {
	t.Helper()
	var value string
	if err := e.pool.QueryRow(e.ctx, query, args...).Scan(&value); err != nil {
		t.Fatalf("stored text query failed: %v", err)
	}
	return value
}

// drawerExpected reads the drawer of one branch exactly the way the till's own bound reads it, so
// the money a return pays is asserted on the number that decides whether the drawer holds it
// (S3, S19).
func (e *env) drawerExpected(t *testing.T, branch int64) string {
	t.Helper()
	var amount string
	if err := e.pool.QueryRow(e.ctx, "SELECT branch_drawer_expected($1)::text",
		int16(branch)).Scan(&amount); err != nil {
		t.Fatalf("the drawer expectation could not be read: %v", err)
	}
	return amount
}

// returnsSnapshot captures every table a return writes on top of the sale snapshot, so a
// refusal is proven to leave the stock, the document and the till exactly as they were.
func (e *env) returnsSnapshot(t *testing.T) string {
	t.Helper()
	var extra string
	if err := e.pool.QueryRow(e.ctx, `SELECT jsonb_build_object(
  'returns',(SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.id),'[]'::jsonb) FROM sale_returns r),
  'return_lines',(SELECT coalesce(jsonb_agg(to_jsonb(l) ORDER BY l.return_id,l.sale_id,l.variant_id),'[]'::jsonb) FROM sale_return_lines l),
  'return_units',(SELECT coalesce(jsonb_agg(to_jsonb(u) ORDER BY u.return_id,u.sale_id,u.variant_id,u.unit_ordinal),'[]'::jsonb) FROM sale_return_units u),
  'ledger',(SELECT coalesce(jsonb_agg(to_jsonb(m) ORDER BY m.id),'[]'::jsonb) FROM branch_cash_movements m))::text`).Scan(&extra); err != nil {
		t.Fatal("return snapshot failed")
	}
	return e.snapshot(t) + extra
}

// TestSaleReturnWholeSaleComesBack pins S1, S2, S3, S6 and S14 on the database: a cancellation
// returns the whole sale, the units are sellable stock again, the serial is free, the warranty
// of the returned units dies with the document, and the money leaves the drawer as one movement
// of its own kind.
func TestSaleReturnWholeSaleComesBack(t *testing.T) {
	e := fixture(t)
	e.price(t, e.entryOf(t, 1), "85000", "96000", 2)
	original := soldAt(t, e, 2, 1, 3, "85000.00")
	before, beforeReserved := e.stock(t, 2, 1)
	refunded, err := e.store.Cancel(e.ctx, clerk(2), original.ID, returnKey(),
		"  Cliente devuelve las tres baterías  ")
	if err != nil {
		t.Fatalf("a cancellation must be admitted: %v", err)
	}
	// The document: the whole sale, at the price it was sold for, with the motive the counter
	// stated, canonical.
	if refunded.Kind != sales.ReturnCancellation || refunded.SaleID != original.ID ||
		refunded.BranchLocationID != 2 || refunded.Amount != "255000.00" ||
		refunded.Reason != "Cliente devuelve las tres baterías" ||
		refunded.CreatedByAccountID != 2 || refunded.ID < 1 || refunded.CreatedAt.IsZero() {
		t.Fatalf("the cancellation must state the whole sale: %+v", refunded)
	}
	if len(refunded.Lines) != 1 {
		t.Fatalf("the document must state one line: %+v", refunded.Lines)
	}
	line := refunded.Lines[0]
	if line.VariantID != 1 || line.Quantity != 3 || line.UnitPrice != "85000.00" ||
		line.Subtotal != "255000.00" {
		t.Fatalf("the line must state the sold quantity at the sold price: %+v", line)
	}
	// The units are the sale's own, in ordinal order: the counter does not choose serials (S6).
	if len(line.Units) != 3 {
		t.Fatalf("a battery line brings back one unit per battery: %+v", line.Units)
	}
	for i, unit := range line.Units {
		if unit.Ordinal != i+1 || unit.SerialNumber != original.Lines[0].Units[i].SerialNumber {
			t.Fatalf("the units must be the sale's own in ordinal order: %+v", line.Units)
		}
	}
	// S2: the sold stock is on the shelf again and the reservation was never touched.
	after, afterReserved := e.stock(t, 2, 1)
	if after != before+3 || afterReserved != beforeReserved {
		t.Fatalf("the returned units must be sellable stock: %d/%d, want %d/%d",
			after, afterReserved, before+3, beforeReserved)
	}
	// S3: one movement of the till, of its own kind, for the money the document states, naming
	// the sale of the branch it answers.
	refunds := e.refunds(t, 2)
	if len(refunds) != 1 || refunds[0].Amount != "255000.00" {
		t.Fatalf("a cancellation pays once: %+v", refunds)
	}
	if !strings.Contains(refunds[0].Description, fmt.Sprintf("%06d", original.BranchSequence)) {
		t.Fatalf("the movement must name the sale it answers: %q", refunds[0].Description)
	}
	// S6: the unit rows are what frees the serial and kills the warranty, and the same battery
	// is sold again to a second buyer.
	if count := e.scalar(t, "SELECT count(*) FROM sale_return_units WHERE sale_id=$1", original.ID); count != 3 {
		t.Fatalf("the document must name its three units, got %d", count)
	}
	resale := sale(1, 1, "85000.00")
	resale.Lines[0].Units = []sales.Unit{{SerialNumber: original.Lines[0].Units[2].SerialNumber,
		WarrantyMonths: months(6)}}
	if _, err := e.store.Create(e.ctx, clerk(2), resale); err != nil {
		t.Fatalf("a serial that came back must be sellable again: %v", err)
	}
	// The sale reads as returned whole, so the counter no longer offers the button (S15).
	status, err := e.store.Status(e.ctx, clerk(2), original.ID)
	if err != nil {
		t.Fatalf("the return status must be readable: %v", err)
	}
	if !status.FullyReturned || status.ReturnedAmount != "255000.00" {
		t.Fatalf("a cancelled sale must read as returned whole: %+v", status)
	}
}

// TestSaleReturnPartialBringsOnlyWhatItStates pins S1 and S2 for the partial document: one unit
// of three comes back, the stock moves by one, the money is proportional to what came back and
// the rest of the sale stays sold.
func TestSaleReturnPartialBringsOnlyWhatItStates(t *testing.T) {
	e := fixture(t)
	e.price(t, e.entryOf(t, 1), "85000", "96000", 2)
	original := soldAt(t, e, 2, 1, 3, "85000.00")
	before, _ := e.stock(t, 2, 1)
	refunded, err := e.store.Return(e.ctx, clerk(2), original.ID, sales.ReturnInput{
		OperationKey: returnKey(), Reason: reason,
		Lines: []sales.ReturnLineInput{{VariantID: 1, Quantity: 1}},
	})
	if err != nil {
		t.Fatalf("a partial return must be admitted: %v", err)
	}
	if refunded.Kind != sales.ReturnPartial || refunded.Amount != "85000.00" {
		t.Fatalf("a partial return states what it brings back: %+v", refunded)
	}
	if len(refunded.Lines) != 1 || refunded.Lines[0].Quantity != 1 ||
		len(refunded.Lines[0].Units) != 1 || refunded.Lines[0].Units[0].Ordinal != 1 ||
		refunded.Lines[0].Units[0].SerialNumber != original.Lines[0].Units[0].SerialNumber {
		t.Fatalf("the document must bring back the first free unit: %+v", refunded.Lines)
	}
	if after, _ := e.stock(t, 2, 1); after != before+1 {
		t.Fatalf("only the returned unit must be credited: %d, want %d", after, before+1)
	}
	if refunds := e.refunds(t, 2); len(refunds) != 1 || refunds[0].Amount != "85000.00" {
		t.Fatalf("a partial return pays what it states: %+v", refunds)
	}
	// The rest of the sale is still sold: the status says so and the units that stayed are
	// still live units of the sale.
	status, err := e.store.Status(e.ctx, clerk(2), original.ID)
	if err != nil {
		t.Fatalf("the return status must be readable: %v", err)
	}
	if status.FullyReturned || status.Lines[0].Returned != 1 || status.Lines[0].Remaining != 2 ||
		!status.Units[0].Returned || status.Units[1].Returned || status.Units[2].Returned {
		t.Fatalf("a partial return must leave the rest sold: %+v", status)
	}
}

// TestSaleReturnIsSuccessiveUntilNothingIsLeft pins S15: a sale comes back in parts until
// nothing is left, every unit is credited exactly once, the money of each document leaves the
// drawer once, and a return above what is left is refused.
func TestSaleReturnIsSuccessiveUntilNothingIsLeft(t *testing.T) {
	e := fixture(t)
	e.price(t, e.entryOf(t, 1), "85000", "96000", 2)
	original := soldAt(t, e, 2, 1, 3, "85000.00")
	before, _ := e.stock(t, 2, 1)
	for _, ordinal := range []int{1, 2} {
		refunded, err := e.store.Return(e.ctx, clerk(2), original.ID, sales.ReturnInput{
			OperationKey: returnKey(), Reason: reason,
			Lines: []sales.ReturnLineInput{{VariantID: 1, Quantity: 1}},
		})
		if err != nil {
			t.Fatalf("the partial return of unit %d must be admitted: %v", ordinal, err)
		}
		if got := refunded.Lines[0].Units[0].Ordinal; got != ordinal {
			t.Fatalf("the next free unit must come back: ordinal %d, want %d", got, ordinal)
		}
	}
	if after, _ := e.stock(t, 2, 1); after != before+2 {
		t.Fatalf("every returned unit must be credited once: %d, want %d", after, before+2)
	}
	if refunds := e.refunds(t, 2); len(refunds) != 2 {
		t.Fatalf("every return must pay once: %+v", refunds)
	}
	// The last unit comes back with the third document, and the sale is then exhausted.
	if _, err := e.store.Return(e.ctx, clerk(2), original.ID, sales.ReturnInput{
		OperationKey: returnKey(), Reason: reason,
		Lines: []sales.ReturnLineInput{{VariantID: 1, Quantity: 1}},
	}); err != nil {
		t.Fatalf("the last unit of the sale must come back: %v", err)
	}
	status, err := e.store.Status(e.ctx, clerk(2), original.ID)
	if err != nil {
		t.Fatalf("the return status must be readable: %v", err)
	}
	if !status.FullyReturned || status.Lines[0].Remaining != 0 || status.ReturnedAmount != "255000.00" {
		t.Fatalf("the sale must read as returned whole: %+v", status)
	}
	exhausted, _ := e.stock(t, 2, 1)
	// One more unit is refused with the class of the refusal, never with a raw SQLSTATE, and
	// the refusal names the line whose remainder it exceeded.
	_, err = e.store.Return(e.ctx, clerk(2), original.ID, sales.ReturnInput{
		OperationKey: returnKey(), Reason: reason,
		Lines: []sales.ReturnLineInput{{VariantID: 1, Quantity: 1}},
	})
	var exceeds *sales.ReturnExceeds
	if !errors.As(err, &exceeds) || !errors.Is(err, sales.ErrReturnExceeds) {
		t.Fatalf("a return above what is left must be the exceeds refusal: %v", err)
	}
	if exceeds.VariantID != 1 {
		t.Fatalf("the refusal must name the line it refused: %+v", exceeds)
	}
	if after, _ := e.stock(t, 2, 1); after != exhausted {
		t.Fatalf("a refused return must not move the stock: %d, want %d", after, exhausted)
	}
}

// TestSaleReturnReplayStatesTheSameDocument pins S16 for a return: the operation key is the
// caller's, a replay of the same key with the same target and canonical reason answers the
// document already stated, and not one row is written twice.
func TestSaleReturnReplayStatesTheSameDocument(t *testing.T) {
	e := fixture(t)
	e.price(t, e.entryOf(t, 1), "85000", "96000", 2)
	original := soldAt(t, e, 2, 1, 2, "85000.00")
	input := sales.ReturnInput{OperationKey: returnKey(), Reason: reason,
		Lines: []sales.ReturnLineInput{{VariantID: 1, Quantity: 2}}}
	first, err := e.store.Return(e.ctx, clerk(2), original.ID, input)
	if err != nil {
		t.Fatalf("the first document must be admitted: %v", err)
	}
	// The second sale of the fixture is written before the replay, so the snapshots below compare
	// only what a replay and a conflict wrote.
	other := soldAt(t, e, 2, 1, 2, "85000.00")
	before := e.returnsSnapshot(t)
	// The replay is the same whole sale coming back again: the sale has nothing left, and the
	// answer is the stored document, never a refusal and never a second document.
	again, err := e.store.Return(e.ctx, clerk(2), original.ID, input)
	if err != nil {
		t.Fatalf("a replay must answer the stored document: %v", err)
	}
	if again.ID != first.ID || again.Amount != first.Amount || again.Kind != first.Kind ||
		len(again.Lines) != 1 || again.Lines[0].Quantity != 2 ||
		len(again.Lines[0].Units) != 2 || again.Reason != first.Reason {
		t.Fatalf("a replay must state the same document: %+v", again)
	}
	if e.returnsSnapshot(t) != before {
		t.Fatal("a replay must not write a second document nor move the stock or the till")
	}
	// The same key with another document is a conflict: another reason, another target and
	// another set of lines are three different documents and none of them is a replay.
	for name, conflicting := range map[string]struct {
		saleID int64
		input  sales.ReturnInput
	}{
		"another_reason": {original.ID, sales.ReturnInput{OperationKey: input.OperationKey,
			Reason: "Cliente cambió de opinión", Lines: input.Lines}},
		"another_sale": {other.ID, sales.ReturnInput{OperationKey: input.OperationKey,
			Reason: reason, Lines: input.Lines}},
		"another_quantity": {original.ID, sales.ReturnInput{OperationKey: input.OperationKey,
			Reason: reason, Lines: []sales.ReturnLineInput{{VariantID: 1, Quantity: 1}}}},
	} {
		if _, err := e.store.Return(e.ctx, clerk(2), conflicting.saleID, conflicting.input); !errors.Is(err, sales.ErrRetryConflict) {
			t.Fatalf("%s must be a conflict, got %v", name, err)
		}
	}
	if e.returnsSnapshot(t) != before {
		t.Fatal("a conflict must not state a second document")
	}
	// A different key states the second document, so the key is what makes the difference.
	if _, err := e.store.Return(e.ctx, clerk(2), other.ID, sales.ReturnInput{
		OperationKey: returnKey(), Reason: reason, Lines: input.Lines}); err != nil {
		t.Fatalf("a new key must state a new document: %v", err)
	}
	// A cancellation is replayed by its own entry point, which never states lines of its own.
	cancelled := soldAt(t, e, 2, 1, 1, "85000.00")
	key := returnKey()
	whole, err := e.store.Cancel(e.ctx, clerk(2), cancelled.ID, key, reason)
	if err != nil {
		t.Fatalf("the cancellation must be admitted: %v", err)
	}
	replayed, err := e.store.Cancel(e.ctx, clerk(2), cancelled.ID, key, reason)
	if err != nil {
		t.Fatalf("a cancellation replay must answer the stored document: %v", err)
	}
	if replayed.ID != whole.ID || replayed.Kind != sales.ReturnCancellation ||
		replayed.Amount != "85000.00" {
		t.Fatalf("a cancellation replay must state the same document: %+v", replayed)
	}
	if _, err := e.store.Cancel(e.ctx, clerk(2), cancelled.ID, key, "Otro motivo"); !errors.Is(err, sales.ErrRetryConflict) {
		t.Fatalf("a cancellation key with another document must be a conflict: %v", err)
	}
}

// TestSaleReturnStatusPublishesWhatIsLeft pins the read model T3 and T4 write against: what the
// sale sold, what came back, what is left, unit by unit, before and after a partial return, and
// the month the return lives in, which is the server's answer and never the screen's.
func TestSaleReturnStatusPublishesWhatIsLeft(t *testing.T) {
	e := fixture(t)
	e.price(t, e.entryOf(t, 1), "85000", "96000", 2)
	original := soldAt(t, e, 2, 1, 3, "85000.00")
	before, err := e.store.Status(e.ctx, clerk(2), original.ID)
	if err != nil {
		t.Fatalf("a sale with no return must be readable: %v", err)
	}
	if before.SaleID != original.ID || before.BranchLocationID != 2 ||
		before.ReturnedAmount != "0.00" || before.FullyReturned ||
		before.SoldAt.IsZero() || !before.Deadline.Equal(before.SoldAt.Add(30*24*time.Hour)) ||
		before.Expired {
		t.Fatalf("a sale with no return must read as nothing returned: %+v", before)
	}
	if len(before.Lines) != 1 || before.Lines[0].VariantID != 1 || before.Lines[0].Sold != 3 ||
		before.Lines[0].Returned != 0 || before.Lines[0].Remaining != 3 {
		t.Fatalf("the line must state the whole sale as remaining: %+v", before.Lines)
	}
	if len(before.Units) != 3 {
		t.Fatalf("the status must publish one row per sold unit: %+v", before.Units)
	}
	for i, unit := range before.Units {
		if unit.VariantID != 1 || unit.Ordinal != i+1 ||
			unit.SerialNumber != original.Lines[0].Units[i].SerialNumber || unit.Returned {
			t.Fatalf("every sold unit must read as live: %+v", before.Units)
		}
	}
	if _, err := e.store.Return(e.ctx, clerk(2), original.ID, sales.ReturnInput{
		OperationKey: returnKey(), Reason: reason,
		Lines: []sales.ReturnLineInput{{VariantID: 1, Quantity: 1}},
	}); err != nil {
		t.Fatalf("the partial return must be admitted: %v", err)
	}
	after, err := e.store.Status(e.ctx, clerk(2), original.ID)
	if err != nil {
		t.Fatalf("the status must be readable after a return: %v", err)
	}
	if after.ReturnedAmount != "85000.00" || after.FullyReturned ||
		after.Lines[0].Returned != 1 || after.Lines[0].Remaining != 2 || after.Lines[0].Sold != 3 {
		t.Fatalf("the status must state what came back and what is left: %+v", after)
	}
	if !after.Units[0].Returned || after.Units[1].Returned || after.Units[2].Returned {
		t.Fatalf("the status must name the unit that came back: %+v", after.Units)
	}
	// The month is the server's: a sale of thirty-one days cannot be returned and the read model
	// says so, so the screen neither offers the button nor guesses the date.
	e.backdate(t, original.ID, 31)
	expired, err := e.store.Status(e.ctx, clerk(2), original.ID)
	if err != nil {
		t.Fatalf("an old sale must still be readable: %v", err)
	}
	if !expired.Expired || !expired.Deadline.Equal(expired.SoldAt.Add(30*24*time.Hour)) {
		t.Fatalf("the window must be the server's own answer: %+v", expired)
	}
}

// TestSaleReturnBelongsToTheBranchThatSold pins S4: only the branch that sold returns, the
// refusal is its own class and never a raw SQLSTATE, a sale of another branch is not readable
// through this branch, and the branch's own cashier returns its own sale.
func TestSaleReturnBelongsToTheBranchThatSold(t *testing.T) {
	e := fixture(t)
	e.price(t, e.entryOf(t, 1), "85000", "96000", 2, 3)
	theirs := soldAt(t, e, 3, 1, 1, "85000.00")
	before := e.returnsSnapshot(t)
	if _, err := e.store.Cancel(e.ctx, clerk(2), theirs.ID, returnKey(), reason); !errors.Is(err, sales.ErrOtherBranch) {
		t.Fatalf("a sale of another branch must be refused as the branch's refusal: %v", err)
	}
	if e.returnsSnapshot(t) != before {
		t.Fatal("a refused branch must not write a return")
	}
	// The read model of another branch's sale is not found, exactly like the sale detail.
	if _, err := e.store.Status(e.ctx, clerk(2), theirs.ID); !errors.Is(err, sales.ErrNotFound) {
		t.Fatalf("another branch's sale is not found: %v", err)
	}
	// The cashier of the branch that sold it returns it: any cashier of the branch may (S4).
	if _, err := e.store.Cancel(e.ctx, clerk(3), theirs.ID, returnKey(), reason); err != nil {
		t.Fatalf("the branch that sold must return its own sale: %v", err)
	}
	// The warehouse never sold and has no till: it returns nothing anywhere.
	if _, err := e.store.Cancel(e.ctx, warehouse(), theirs.ID, returnKey(), reason); !errors.Is(err, sales.ErrForbidden) {
		t.Fatalf("the warehouse returns nothing: %v", err)
	}
}

// TestSaleReturnLivesInsideTheMonth pins S5: thirty running days from the sale, decided by the
// server. The day thirty-one is refused and nothing of the document is written; the day
// twenty-nine is admitted.
func TestSaleReturnLivesInsideTheMonth(t *testing.T) {
	e := fixture(t)
	e.price(t, e.entryOf(t, 1), "85000", "96000", 2)
	old := soldAt(t, e, 2, 1, 1, "85000.00")
	e.backdate(t, old.ID, 31)
	before := e.returnsSnapshot(t)
	if _, err := e.store.Cancel(e.ctx, clerk(2), old.ID, returnKey(), reason); !errors.Is(err, sales.ErrReturnWindow) {
		t.Fatalf("a sale past its month must be refused as outside the window: %v", err)
	}
	if e.returnsSnapshot(t) != before {
		t.Fatal("a return outside the month must write nothing")
	}
	fresh := soldAt(t, e, 2, 1, 1, "85000.00")
	e.backdate(t, fresh.ID, 29)
	if _, err := e.store.Cancel(e.ctx, clerk(2), fresh.ID, returnKey(), reason); err != nil {
		t.Fatalf("a sale inside its month must be returnable: %v", err)
	}
}

// TestSaleReturnRefusesTheUnitUnderClaim pins S7 and L4(c): a battery in custody for repair is
// not bought back, the refusal names its serial, and the clean battery sold beside it still
// comes back on its own.
func TestSaleReturnRefusesTheUnitUnderClaim(t *testing.T) {
	e := fixture(t)
	e.price(t, e.entryOf(t, 1), "85000", "96000", 2)
	original := soldAt(t, e, 2, 1, 2, "85000.00")
	claimed := original.Lines[0].Units[1].SerialNumber
	e.claim(t, claimed)
	before := e.returnsSnapshot(t)
	_, err := e.store.Cancel(e.ctx, clerk(2), original.ID, returnKey(), reason)
	var refused *sales.UnitClaimed
	if !errors.As(err, &refused) || !errors.Is(err, sales.ErrUnitClaimed) {
		t.Fatalf("a claimed unit must be its own refusal: %v", err)
	}
	if refused.Serial != claimed {
		t.Fatalf("the refusal must name the claimed serial, got %q want %q", refused.Serial, claimed)
	}
	if e.returnsSnapshot(t) != before {
		t.Fatal("a refused unit must leave the document unwritten")
	}
	// The clean sibling comes back alone: the rule is the unit's, never the sale's.
	refunded, err := e.store.Return(e.ctx, clerk(2), original.ID, sales.ReturnInput{
		OperationKey: returnKey(), Reason: reason,
		Lines: []sales.ReturnLineInput{{VariantID: 1, Quantity: 1}},
	})
	if err != nil {
		t.Fatalf("the clean unit of a claimed sale must come back: %v", err)
	}
	if refunded.Lines[0].Units[0].SerialNumber != original.Lines[0].Units[0].SerialNumber {
		t.Fatalf("the clean unit must be the one that came back: %+v", refunded.Lines)
	}
	// The claimed unit is still refused on its own, now that it is the only one left.
	if _, err := e.store.Return(e.ctx, clerk(2), original.ID, sales.ReturnInput{
		OperationKey: returnKey(), Reason: reason,
		Lines: []sales.ReturnLineInput{{VariantID: 1, Quantity: 1}},
	}); !errors.Is(err, sales.ErrUnitClaimed) {
		t.Fatalf("the claimed unit must stay refused: %v", err)
	}
}

// TestSaleReturnRefusesASaleIssuedBeforeTheSoldUnits pins S11: a sale of the vertical before the
// series has no unit to put back on a shelf, so it is refused as not returnable instead of
// inventing a battery that was never recorded.
func TestSaleReturnRefusesASaleIssuedBeforeTheSoldUnits(t *testing.T) {
	e := fixture(t)
	e.price(t, e.entryOf(t, 1), "85000", "96000", 2)
	old := e.preVerticalSale(t, 1, 1, "85000.00")
	before := e.returnsSnapshot(t)
	if _, err := e.store.Cancel(e.ctx, clerk(2), old, returnKey(), reason); !errors.Is(err, sales.ErrPreUnitsSale) {
		t.Fatalf("a cancellation of a sale with no unit must be refused as pre-vertical: %v", err)
	}
	if _, err := e.store.Return(e.ctx, clerk(2), old, sales.ReturnInput{
		OperationKey: returnKey(), Reason: reason,
		Lines: []sales.ReturnLineInput{{VariantID: 1, Quantity: 1}},
	}); !errors.Is(err, sales.ErrPreUnitsSale) {
		t.Fatalf("a partial return of a sale with no unit must be refused as pre-vertical: %v", err)
	}
	if e.returnsSnapshot(t) != before {
		t.Fatal("a pre-vertical sale must not write a return")
	}
}

// TestSaleReturnIsBoundedByTheDrawer pins S3 and S19: the money of a return leaves the drawer of
// the open period, and a return the till cannot pay is refused with its own class, so a sale
// settled by card is not returnable until the branch records the cash it pays with.
func TestSaleReturnIsBoundedByTheDrawer(t *testing.T) {
	e := fixture(t)
	e.price(t, e.entryOf(t, 1), "85000", "96000", 2)
	card, err := e.store.Create(e.ctx, clerk(2), cardSale(1, 1, "85000.00"))
	if err != nil {
		t.Fatalf("a card sale must be admitted: %v", err)
	}
	before := e.returnsSnapshot(t)
	if _, err := e.store.Cancel(e.ctx, clerk(2), card.ID, returnKey(), reason); !errors.Is(err, sales.ErrDrawerInsufficient) {
		t.Fatalf("a till that cannot pay must refuse the return as the drawer's own refusal: %v", err)
	}
	if e.returnsSnapshot(t) != before {
		t.Fatal("a refused return must not move the stock, the document or the till")
	}
	// The branch records the cash of its till, and then the same return is admitted: the bound
	// is the drawer's and no exception of the return (S19).
	e.fund(t, 2, "100000.00")
	if _, err := e.store.Cancel(e.ctx, clerk(2), card.ID, returnKey(), reason); err != nil {
		t.Fatalf("the funded till must pay the return: %v", err)
	}
}

// TestSaleReturnComesBackAsCashWhateverPaidIt pins S3 for every method the counter admits: a sale
// settled in cash, by card, by transfer, by Cheque or by a mix of them comes back as cash out of the
// drawer, for the whole amount the document states. The method of the sale never decides how the
// money returns -- there is no credit note and none is created -- so the drawer is what pays it:
// the sale's own electronic columns buy nothing, and a till that does not hold the money refuses
// the return whatever the sale was paid with. The sale itself is never rewritten.
func TestSaleReturnComesBackAsCashWhateverPaidIt(t *testing.T) {
	const amount = "85000.00"
	for name, tc := range map[string]struct {
		payments []sales.Payment
		// recorded is the method the sale's own row carries, so the fixture states a sale the
		// counter admits and not a row this test invented.
		recorded string
		// drawerBefore is what the till holds when the return is first attempted: the cash the
		// sale itself collected, or nothing at all when it was paid outside the drawer.
		drawerBefore string
		// refused states that the till whose sale was paid outside it cannot pay the return.
		refused bool
		// till is the cash the branch records so its drawer can pay that return.
		till string
		// drawerAfter is what the till holds once the money left as cash.
		drawerAfter string
	}{
		"cash": {payments: []sales.Payment{{Method: sales.PaymentCash, Amount: amount}},
			recorded: "cash", drawerBefore: amount, refused: false, till: "", drawerAfter: "0.00"},
		"card": {payments: []sales.Payment{{Method: sales.PaymentCard, Amount: amount}},
			recorded: "card", drawerBefore: "0.00", refused: true, till: "100000.00",
			drawerAfter: "15000.00"},
		"transfer": {payments: []sales.Payment{{Method: sales.PaymentTransfer, Amount: amount}},
			recorded: "transfer", drawerBefore: "0.00", refused: true, till: "100000.00",
			drawerAfter: "15000.00"},
		"cheque": {payments: []sales.Payment{{Method: sales.PaymentCheque, Amount: amount}},
			recorded: "cheque", drawerBefore: "0.00", refused: true, till: "100000.00",
			drawerAfter: "15000.00"},
		"mixed": {payments: []sales.Payment{
			// A mixed sale with no cash leg at all: the counter collected it by card and by
			// transfer, so the drawer of this branch holds nothing of it.
			{Method: sales.PaymentCard, Amount: "40000.00"},
			{Method: sales.PaymentTransfer, Amount: "45000.00"}},
			recorded: "mixed", drawerBefore: "0.00", refused: true, till: "100000.00",
			drawerAfter: "15000.00"},
	} {
		t.Run(name, func(t *testing.T) {
			e := fixture(t)
			e.price(t, e.entryOf(t, 1), "85000", "96000", 2)
			input := sale(1, 1, amount)
			input.Payments = tc.payments
			original, err := e.store.Create(e.ctx, clerk(2), input)
			if err != nil {
				t.Fatalf("a sale paid as %s must be admitted: %v", name, err)
			}
			saleRow := e.saleRow(t, original.ID)
			if got := e.storedText(t, "SELECT payment_method FROM sales WHERE id=$1",
				original.ID); got != tc.recorded {
				t.Fatalf("the sale must record the method it was paid with: %q, want %q", got, tc.recorded)
			}
			if drawer := e.drawerExpected(t, 2); drawer != tc.drawerBefore {
				t.Fatalf("the till must hold %q before the return, got %q", tc.drawerBefore, drawer)
			}
			// The point: the money returns in cash, so what pays it is the drawer and never the
			// method the sale was collected with.
			if tc.refused {
				before := e.returnsSnapshot(t)
				if _, err := e.store.Cancel(e.ctx, clerk(2), original.ID, returnKey(),
					reason); !errors.Is(err, sales.ErrDrawerInsufficient) {
					t.Fatalf("a till that holds nothing must refuse the %s return: %v", name, err)
				}
				if e.returnsSnapshot(t) != before {
					t.Fatal("a return the drawer cannot pay must write nothing")
				}
				if drawer := e.drawerExpected(t, 2); drawer != tc.drawerBefore {
					t.Fatalf("a refused return must leave the drawer as it was: %q", drawer)
				}
				e.fund(t, 2, tc.till)
				if drawer := e.drawerExpected(t, 2); drawer != tc.till {
					t.Fatalf("the funded till must hold %q, got %q", tc.till, drawer)
				}
			}
			refunded, err := e.store.Cancel(e.ctx, clerk(2), original.ID, returnKey(), reason)
			if err != nil {
				t.Fatalf("a sale paid as %s must come back as cash: %v", name, err)
			}
			if refunded.Amount != amount {
				t.Fatalf("the document must state the money it pays: %+v", refunded)
			}
			// S3: one movement of the till's book, of the return's own kind, for the whole amount,
			// naming the sale. Nothing else was written: no cash-back by card, transfer or Cheque.
			want := []movement{}
			if tc.till != "" {
				want = append(want, movement{Kind: "aporte", Amount: tc.till})
			}
			want = append(want, movement{Kind: "devolucion", Amount: amount})
			got := e.movements(t, 2)
			if len(got) != len(want) {
				t.Fatalf("the return must write the till and nothing else: %+v", got)
			}
			for i := range want {
				if got[i].Kind != want[i].Kind || got[i].Amount != want[i].Amount {
					t.Fatalf("movement %d is %+v, want %+v", i, got[i], want[i])
				}
			}
			if !strings.Contains(got[len(got)-1].Description,
				fmt.Sprintf("%06d", original.BranchSequence)) {
				t.Fatalf("the movement must name the sale it answers: %q", got[len(got)-1].Description)
			}
			// The money left the drawer: the number the till's own bound reads fell by exactly the
			// amount of the document.
			if drawer := e.drawerExpected(t, 2); drawer != tc.drawerAfter {
				t.Fatalf("the return must come out of the drawer: %q, want %q", drawer, tc.drawerAfter)
			}
			// S3 and S16: no note of credit and no rewritten sale. The sale's own row, its four
			// money columns and its recorded method are exactly what the counter wrote.
			if after := e.saleRow(t, original.ID); after != saleRow {
				t.Fatalf("the return must not write the sale: %s", after)
			}
		})
	}
}

// TestSaleReturnCancellationIsTheOnlyReturn pins S1: a cancellation is the whole sale coming
// back at once, so it is refused, before anything is written, once the sale already has a
// return, and the refusal says why.
func TestSaleReturnCancellationIsTheOnlyReturn(t *testing.T) {
	e := fixture(t)
	e.price(t, e.entryOf(t, 1), "85000", "96000", 2)
	original := soldAt(t, e, 2, 1, 2, "85000.00")
	if _, err := e.store.Return(e.ctx, clerk(2), original.ID, sales.ReturnInput{
		OperationKey: returnKey(), Reason: reason,
		Lines: []sales.ReturnLineInput{{VariantID: 1, Quantity: 1}},
	}); err != nil {
		t.Fatalf("the partial return must be admitted: %v", err)
	}
	before := e.returnsSnapshot(t)
	_, err := e.store.Cancel(e.ctx, clerk(2), original.ID, returnKey(), reason)
	if !errors.Is(err, sales.ErrCancellationOnly) {
		t.Fatalf("a cancellation after another return must be its own refusal: %v", err)
	}
	if !strings.Contains(err.Error(), "return") {
		t.Fatalf("the refusal must say why the cancellation was refused: %v", err)
	}
	if e.returnsSnapshot(t) != before {
		t.Fatal("a refused cancellation must write nothing")
	}
}

// TestSaleReturnIsRefusedByAFrozenBranch pins the freeze of 035 on this door: a branch with an
// open settlement returns nothing, and the refusal is the frozen-branch class the rest of the
// package publishes, never an outage.
func TestSaleReturnIsRefusedByAFrozenBranch(t *testing.T) {
	e := fixture(t)
	e.price(t, e.entryOf(t, 1), "85000", "96000", 2)
	original := soldAt(t, e, 2, 1, 1, "85000.00")
	e.freeze(t, 2)
	before := e.returnsSnapshot(t)
	if _, err := e.store.Cancel(e.ctx, clerk(2), original.ID, returnKey(), reason); !errors.Is(err, sales.ErrBranchFrozen) {
		t.Fatalf("a frozen branch must be the freeze's own refusal: %v", err)
	}
	if e.returnsSnapshot(t) != before {
		t.Fatal("a frozen branch must not write a return")
	}
}

// TestSaleReturnOfABatteryComesBackWithItsUnitsAndAProductWithNone pins the unit rule of the
// document on a mixed sale: one unit per returned battery, none per returned product, and the
// stock of both comes back.
func TestSaleReturnOfABatteryComesBackWithItsUnitsAndAProductWithNone(t *testing.T) {
	e := fixture(t)
	e.price(t, e.entryOf(t, 1), "85000", "96000", 2)
	_, product := pricedProduct(t, e, 2, "1500", "1900", 10)
	whole := sales.CreateInput{
		Payments: []sales.Payment{{Method: sales.PaymentCash, Amount: "88800.00"}},
		Customer: sales.Customer{Name: "Cliente Mostrador", Phone: "700-00000", Document: "V-123"},
		Lines: []sales.LineInput{
			{VariantID: 1, Quantity: 1, UnitPrice: "85000.00", Units: units(1, months(6))},
			{VariantID: product, Quantity: 2, UnitPrice: "1900.00", Units: []sales.Unit{}},
		},
	}
	created, err := e.store.Create(e.ctx, clerk(2), whole)
	if err != nil {
		t.Fatalf("a mixed sale must be admitted: %v", err)
	}
	batteryStock, _ := e.stock(t, 2, 1)
	productStock, _ := e.stock(t, 2, product)
	refunded, err := e.store.Cancel(e.ctx, clerk(2), created.ID, returnKey(), reason)
	if err != nil {
		t.Fatalf("a mixed sale must be returnable: %v", err)
	}
	if refunded.Amount != "88800.00" || len(refunded.Lines) != 2 {
		t.Fatalf("the cancellation must state both lines: %+v", refunded)
	}
	products := 0
	for _, line := range refunded.Lines {
		switch line.VariantID {
		case product:
			products++
			if line.Quantity != 2 || len(line.Units) != 0 {
				t.Fatalf("a product line states no unit: %+v", line)
			}
		case 1:
			if line.Quantity != 1 || len(line.Units) != 1 || line.Units[0].Ordinal != 1 {
				t.Fatalf("a battery line states one unit per battery: %+v", line)
			}
		}
	}
	if products != 1 {
		t.Fatalf("the product line must be stated: %+v", refunded.Lines)
	}
	if after, _ := e.stock(t, 2, 1); after != batteryStock+1 {
		t.Fatalf("the battery must come back to stock: %d, want %d", after, batteryStock+1)
	}
	if after, _ := e.stock(t, 2, product); after != productStock+2 {
		t.Fatalf("the products must come back to stock: %d, want %d", after, productStock+2)
	}
}

// TestSaleReturnRequestShape pins the contract of the store itself: a refused actor and a
// refused request never reach the database, an unknown sale is not found, and every entry point
// fails closed on a missing context, pool or store.
func TestSaleReturnRequestShape(t *testing.T) {
	e := fixture(t)
	e.price(t, e.entryOf(t, 1), "85000", "96000", 2)
	original := soldAt(t, e, 2, 1, 2, "85000.00")
	valid := sales.ReturnInput{OperationKey: returnKey(), Reason: reason,
		Lines: []sales.ReturnLineInput{{VariantID: 1, Quantity: 1}}}
	nilPool := sales.New(nil)
	var nilStore *sales.Store
	before := e.returnsSnapshot(t)
	for name, call := range map[string]func() error{
		"return_nil_pool":  func() error { _, err := nilPool.Return(e.ctx, clerk(2), original.ID, valid); return err },
		"return_nil_ctx":   func() error { _, err := nilPool.Return(nil, clerk(2), original.ID, valid); return err },
		"return_nil_store": func() error { _, err := nilStore.Return(e.ctx, clerk(2), original.ID, valid); return err },
		"cancel_nil_pool": func() error {
			_, err := nilPool.Cancel(e.ctx, clerk(2), original.ID, valid.OperationKey, reason)
			return err
		},
		"cancel_nil_ctx": func() error {
			_, err := nilPool.Cancel(nil, clerk(2), original.ID, valid.OperationKey, reason)
			return err
		},
		"cancel_nil_store": func() error {
			_, err := nilStore.Cancel(e.ctx, clerk(2), original.ID, valid.OperationKey, reason)
			return err
		},
		"status_nil_pool":  func() error { _, err := nilPool.Status(e.ctx, clerk(2), original.ID); return err },
		"status_nil_ctx":   func() error { _, err := nilPool.Status(nil, clerk(2), original.ID); return err },
		"status_nil_store": func() error { _, err := nilStore.Status(e.ctx, clerk(2), original.ID); return err },
	} {
		if err := call(); !errors.Is(err, sales.ErrUnavailable) {
			t.Fatalf("%s must fail closed, got %v", name, err)
		}
	}
	// An impossible document id and an unknown sale are the not-found class of every read.
	if _, err := e.store.Return(e.ctx, clerk(2), 0, valid); !errors.Is(err, sales.ErrNotFound) {
		t.Fatalf("an impossible sale id must be not found, got %v", err)
	}
	if _, err := e.store.Status(e.ctx, clerk(2), 999_999); !errors.Is(err, sales.ErrNotFound) {
		t.Fatalf("an unknown sale must be not found, got %v", err)
	}
	pending := clerk(2)
	pending.MustChangePassword = true
	for name, actor := range map[string]auth.Identity{
		"warehouse":             warehouse(),
		"warehouse_of_branch":   {AccountID: 2, Location: auth.Location{ID: 1}},
		"clerk_of_other_branch": {AccountID: 2, Location: auth.Location{ID: 3}},
		"unknown_account":       {AccountID: 99, Location: auth.Location{ID: 2}},
		"no_identity":           {},
		"password_change":       pending,
	} {
		if _, err := e.store.Return(e.ctx, actor, original.ID, valid); !errors.Is(err, sales.ErrForbidden) {
			t.Fatalf("%s return must be forbidden, got %v", name, err)
		}
		if _, err := e.store.Cancel(e.ctx, actor, original.ID, valid.OperationKey, reason); !errors.Is(err, sales.ErrForbidden) {
			t.Fatalf("%s cancellation must be forbidden, got %v", name, err)
		}
		if _, err := e.store.Status(e.ctx, actor, original.ID); !errors.Is(err, sales.ErrForbidden) {
			t.Fatalf("%s status must be forbidden, got %v", name, err)
		}
	}
	// Every request shape the database would refuse is refused here, before the first statement.
	for name, bad := range map[string]sales.ReturnInput{
		"empty_key":     {OperationKey: "", Reason: reason, Lines: valid.Lines},
		"short_key":     {OperationKey: "short", Reason: reason, Lines: valid.Lines},
		"long_key":      {OperationKey: strings.Repeat("k", 129), Reason: reason, Lines: valid.Lines},
		"spaced_key":    {OperationKey: strings.Repeat("k", 15) + " ", Reason: reason, Lines: valid.Lines},
		"empty_reason":  {OperationKey: returnKey(), Reason: "", Lines: valid.Lines},
		"blank_reason":  {OperationKey: returnKey(), Reason: "   ", Lines: valid.Lines},
		"long_reason":   {OperationKey: returnKey(), Reason: strings.Repeat("ñ", 501), Lines: valid.Lines},
		"nul_reason":    {OperationKey: returnKey(), Reason: "a\x00b", Lines: valid.Lines},
		"no_lines":      {OperationKey: returnKey(), Reason: reason},
		"zero_quantity": {OperationKey: returnKey(), Reason: reason, Lines: []sales.ReturnLineInput{{VariantID: 1}}},
		"negative":      {OperationKey: returnKey(), Reason: reason, Lines: []sales.ReturnLineInput{{VariantID: 1, Quantity: -1}}},
		"above_bound":   {OperationKey: returnKey(), Reason: reason, Lines: []sales.ReturnLineInput{{VariantID: 1, Quantity: sales.MaxQuantity + 1}}},
		"zero_variant":  {OperationKey: returnKey(), Reason: reason, Lines: []sales.ReturnLineInput{{VariantID: 0, Quantity: 1}}},
		"variant_bound": {OperationKey: returnKey(), Reason: reason, Lines: []sales.ReturnLineInput{{VariantID: math.MaxInt32 + 1, Quantity: 1}}},
		"duplicate": {OperationKey: returnKey(), Reason: reason, Lines: []sales.ReturnLineInput{
			{VariantID: 1, Quantity: 1}, {VariantID: 1, Quantity: 1}}},
		"not_a_line": {OperationKey: returnKey(), Reason: reason, Lines: []sales.ReturnLineInput{
			{VariantID: 3, Quantity: 1}}},
	} {
		if _, err := e.store.Return(e.ctx, clerk(2), original.ID, bad); !errors.Is(err, sales.ErrInvalid) {
			t.Fatalf("%s must be an invalid request, got %v", name, err)
		}
	}
	for name, bad := range map[string]struct{ key, reason string }{
		"empty_key":    {"", reason},
		"short_key":    {"short", reason},
		"empty_reason": {returnKey(), ""},
		"blank_reason": {returnKey(), "   "},
	} {
		if _, err := e.store.Cancel(e.ctx, clerk(2), original.ID, bad.key, bad.reason); !errors.Is(err, sales.ErrInvalid) {
			t.Fatalf("%s cancellation must be an invalid request, got %v", name, err)
		}
	}
	if e.returnsSnapshot(t) != before {
		t.Fatal("a refused actor or an invalid request must not change any stored value")
	}
}

// TestSaleReturnConcurrentSubmissionsOfOneKeyStateOne pins S16 under contention, the half the
// sequential replay test cannot see: the same key submitted by several cashiers at the same
// moment states exactly one document, every other submission answers that same document, and the
// shelf, the till and the book moved exactly once -- the money of one return, never two.
func TestSaleReturnConcurrentSubmissionsOfOneKeyStateOne(t *testing.T) {
	e := fixture(t)
	e.price(t, e.entryOf(t, 1), "85000", "96000", 2)
	e.fund(t, 2, "500000.00")
	original := soldAt(t, e, 2, 1, 2, "85000.00")
	const submitters = 8
	key := returnKey()
	input := sales.ReturnInput{OperationKey: key, Reason: reason,
		Lines: []sales.ReturnLineInput{{VariantID: 1, Quantity: 2}}}
	before := e.returnsSnapshot(t)
	answers := make([]sales.Return, submitters)
	failures := make([]error, submitters)
	var wg sync.WaitGroup
	for i := 0; i < submitters; i++ {
		wg.Add(1)
		go func(index int) {
			defer wg.Done()
			answers[index], failures[index] = e.store.Return(e.ctx, clerk(2), original.ID, input)
		}(i)
	}
	wg.Wait()
	stated := int64(0)
	var id int64
	for i := range answers {
		if failures[i] != nil {
			t.Fatalf("submitter %d must answer the document, got %v", i, failures[i])
		}
		if id == 0 {
			id = answers[i].ID
		}
		if answers[i].ID != id {
			t.Fatalf("submitter %d answered document %d instead of %d", i, answers[i].ID, id)
		}
		stated++
	}
	if stated != submitters {
		t.Fatalf("every submitter must be answered, got %d of %d", stated, submitters)
	}
	if n := e.scalar(t, "SELECT count(*) FROM sale_returns"); n != 1 {
		t.Fatalf("one key is one document, got %d", n)
	}
	// The money left the till once, not once per submitter, and the shelf took the two units back
	// once. A return of the whole sale has nothing left to give, so a second document would be
	// refused anyway -- what this pins is that no second document is even attempted.
	after := e.returnsSnapshot(t)
	if after == before {
		t.Fatal("the return must have written something")
	}
	if n := e.scalar(t, "SELECT count(*) FROM sale_return_lines"); n != 1 {
		t.Fatalf("one document states one line, got %d", n)
	}
	if n := e.scalar(t, "SELECT count(*) FROM sale_return_units"); n != 2 {
		t.Fatalf("one document states the two units, got %d", n)
	}
}
