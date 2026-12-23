package transfers_test

import (
	"errors"
	"fmt"
	"reflect"
	"sync"
	"testing"

	"luson/api/internal/transfers"
)

func TestWarehouseHoldConcurrency(t *testing.T) {
	ctx, p, s := fixture(t)
	before := stocks(t, ctx, p)
	const branches = 2
	start := make(chan struct{})
	type reply struct {
		id     int
		key    string
		result transfers.CreateResult
		err    error
	}
	replies := make(chan reply, branches)
	var wg sync.WaitGroup
	for _, location := range []int{2, 3} {
		location := location
		key := fmt.Sprintf("warehouse-hold-race-key-%d", location)
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			in := transfers.CreateInput{
				Kind: transfers.RequestStock, CounterpartyID: 1, RetryKey: key,
				Items: []transfers.Line{{VariantID: 1, Quantity: 10}},
			}
			result, err := s.Create(ctx, actor(location), in)
			replies <- reply{id: location, key: key, result: result, err: err}
		}()
	}
	close(start)
	wg.Wait()
	close(replies)
	wins, refusals := 0, 0
	var winner, loser reply
	for got := range replies {
		switch {
		case got.err == nil:
			wins++
			winner = got
			if got.result.Replayed || got.result.Request.Status != "pending" {
				t.Fatal("concurrent winning warehouse creation is not a new pending request")
			}
		case errors.Is(got.err, transfers.ErrInsufficientStock):
			refusals++
			loser = got
			if !reflect.DeepEqual(got.result, transfers.CreateResult{}) {
				t.Fatal("refused concurrent warehouse creation leaked a partial result")
			}
		default:
			t.Fatal("concurrent warehouse creation returned an unexpected error", got.err)
		}
	}
	if wins != 1 || refusals != 1 {
		t.Fatalf("concurrent warehouse holds = %d wins, %d refusals; want exactly one of each", wins, refusals)
	}
	want := holdStock(before, 1, []transfers.Line{{VariantID: 1, Quantity: 10}}, true)
	if !reflect.DeepEqual(stocks(t, ctx, p), want) {
		t.Fatal("concurrent warehouse holds did not leave exactly one reservation")
	}
	if scalar(t, ctx, p, "SELECT count(*) FROM transfer_requests WHERE status='pending'") != 1 ||
		scalar(t, ctx, p, "SELECT count(*) FROM transfer_request_items") != 1 ||
		holdScalar(t, ctx, p, `SELECT count(*) FROM transfer_request_allocations
 WHERE request_id=$1 AND variant_id=1 AND quantity=10 AND origin_location_id=1
 AND consumed_at IS NULL AND released_at IS NULL`, winner.result.Request.ID) != 1 ||
		scalar(t, ctx, p, "SELECT count(*) FROM transfer_request_allocations") != 1 {
		t.Fatal("concurrent warehouse holds left partial or duplicate state")
	}
	// The losing branch retained no request or retry authority for a new attempt.
	if _, err := s.Create(ctx, actor(loser.id), transfers.CreateInput{
		Kind: transfers.RequestStock, CounterpartyID: 1, RetryKey: loser.key,
		Items: []transfers.Line{{VariantID: 2, Quantity: 1}},
	}); err != nil {
		t.Fatal("losing branch retry key was consumed by the refused warehouse hold", err)
	}
	if scalar(t, ctx, p, "SELECT count(*) FROM transfer_requests") != 2 {
		t.Fatal("refused concurrent creation or retry left wrong header count")
	}
}
