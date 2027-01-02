package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"luson/api/internal/closings"
	"luson/api/internal/ledger"
	"luson/api/internal/purchases"
)

// closingFundMovementWire is one movement of the purchase fund as the write routes publish it: the
// kind and amount the branch stated, what for, the database's instant, the account that wrote it and
// -- on a correction only -- the movement it answers.
type closingFundMovementWire struct {
	ID                 int64  `json:"id"`
	BranchLocationID   int64  `json:"branch_location_id"`
	Kind               string `json:"kind"`
	Amount             string `json:"amount"`
	Description        string `json:"description"`
	OccurredAt         string `json:"occurred_at"`
	CreatedByAccountID int64  `json:"created_by_account_id"`
	CorrectsID         *int64 `json:"corrects_id"`
	Direction          string `json:"direction"`
	Effect             string `json:"effect"`
}

// closingFundLedgerRowWire is one row of the fund's book: the kind, its signed effect, the positive
// amount it stated, what it says, who signed it and the target a correction answers.
type closingFundLedgerRowWire struct {
	ID                 int64  `json:"id"`
	Kind               string `json:"kind"`
	Effect             string `json:"effect"`
	Amount             string `json:"amount"`
	Description        string `json:"description"`
	OccurredAt         string `json:"occurred_at"`
	CreatedByAccountID int64  `json:"created_by_account_id"`
	CreatedByUsername  string `json:"created_by_username"`
	CorrectsID         *int64 `json:"corrects_id"`
}

// closingFundLedgerWire is the fund's book over one window and the whole-book balance.
type closingFundLedgerWire struct {
	Since     *string                    `json:"since"`
	Until     *string                    `json:"until"`
	Balance   string                     `json:"balance"`
	Truncated bool                       `json:"truncated"`
	Movements []closingFundLedgerRowWire `json:"movements"`
}

var (
	closingFundMovementKeys = []string{"id", "branch_location_id", "kind", "amount", "description",
		"occurred_at", "created_by_account_id"}
	closingFundCorrectionKeys = append(append([]string{}, closingFundMovementKeys...),
		"corrects_id", "direction", "effect")
	closingFundLedgerKeys    = []string{"since", "until", "balance", "truncated", "movements"}
	closingFundLedgerRowKeys = []string{"id", "kind", "effect", "amount", "description",
		"occurred_at", "created_by_account_id", "created_by_username", "corrects_id"}
)

func closingFundMovementReply(t *testing.T, w *httptest.ResponseRecorder, status int,
	keys []string) closingFundMovementWire {
	t.Helper()
	var record closingFundMovementWire
	closingCashWire(t, w, status, keys, &record)
	return record
}

func closingFundLedgerReply(t *testing.T, w *httptest.ResponseRecorder) closingFundLedgerWire {
	t.Helper()
	var book closingFundLedgerWire
	closingCashWire(t, w, 200, closingFundLedgerKeys, &book)
	return book
}

// fundSnapshot captures every table a fund movement could touch, so a refusal is proven to write
// nothing and to leave the operational drawer and the settlements exact.
func (f *closingHTTPFixture) fundSnapshot(t *testing.T) string {
	t.Helper()
	var data string
	err := f.p.QueryRow(f.ctx, `SELECT jsonb_build_object(
  'fund',(SELECT coalesce(jsonb_agg(to_jsonb(m) ORDER BY m.id),'[]'::jsonb) FROM branch_fund_movements m),
  'cash',(SELECT coalesce(jsonb_agg(to_jsonb(m) ORDER BY m.id),'[]'::jsonb) FROM branch_cash_movements m),
  'writes',(SELECT coalesce(jsonb_agg(to_jsonb(w) ORDER BY w.purchase_id),'[]'::jsonb) FROM purchase_fund_writes w),
  'closings',(SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY c.id),'[]'::jsonb) FROM branch_closings c))::text`).
		Scan(&data)
	if err != nil {
		t.Fatal("fund snapshot failed")
	}
	return data
}

func (f *closingHTTPFixture) refusedFund(t *testing.T, r *http.Request, status int, want string) {
	t.Helper()
	before := f.fundSnapshot(t)
	closingFailureBody(t, f.serve(t, r), status, want)
	if f.fundSnapshot(t) != before {
		t.Fatal("a refused fund request changed stored state")
	}
}

// TestClosingsFundMovementsAndCorrectionsOfTheBook pins S1-S4 and S8 over HTTP: the branch records
// an aporte and corrects a movement of its own fund book, the warehouse writes nothing, every
// invalid shape, invalid target, excess and frozen branch keeps its own answer and writes nothing,
// and no fund write ever touches the operational drawer.
func TestClosingsFundMovementsAndCorrectionsOfTheBook(t *testing.T) {
	f := closingFixture(t)
	// The fund write routes exist with their own methods, and an anonymous caller is unauthenticated.
	for _, tc := range []struct {
		method, target, allow string
		status                int
		code                  string
	}{
		{"POST", "/api/closings/fund-movements", "", 401, "unauthenticated"},
		{"GET", "/api/closings/fund-movements", "POST", 405, "method_not_allowed"},
		{"POST", "/api/closings/fund-corrections", "", 401, "unauthenticated"},
		{"GET", "/api/closings/fund-corrections", "POST", 405, "method_not_allowed"},
		{"GET", "/api/closings/fund-ledger", "", 401, "unauthenticated"},
		{"POST", "/api/closings/fund-ledger", "GET", 405, "method_not_allowed"},
	} {
		r := f.request(0, tc.method, tc.target, "")
		w := f.serve(t, r)
		if w.Code != tc.status {
			t.Fatalf("%s %s must answer %d, got %d %s", tc.method, tc.target, tc.status, w.Code,
				w.Body.String())
		}
		if tc.status == 401 {
			closingFailureBody(t, w, 401, `{"error":"`+tc.code+`"}`)
		} else {
			closingFailureBody(t, w, 405, `{"error":"`+tc.code+`"}`)
			if w.Header().Get("Allow") != tc.allow {
				t.Fatalf("%s %s must advertise %q, got %q", tc.method, tc.target, tc.allow,
					w.Header().Get("Allow"))
			}
		}
	}

	aporte := closingFundMovementReply(t, f.serve(t, f.request(2, "POST",
		"/api/closings/fund-movements",
		`{"kind":"aporte","amount":"250.00","description":"Cambio para compras"}`)), 201,
		closingFundMovementKeys)
	if aporte.ID < 1 || aporte.BranchLocationID != 2 || aporte.Kind != "aporte" ||
		aporte.Amount != "250.00" || aporte.Description != "Cambio para compras" ||
		aporte.CreatedByAccountID != 2 || aporte.OccurredAt == "" || aporte.CorrectsID != nil {
		t.Fatalf("the recorded fund aporte is not the published movement: %+v", aporte)
	}
	// The warehouse has no fund of its own, and another branch writes only its own.
	f.refusedFund(t, f.request(1, "POST", "/api/closings/fund-movements",
		`{"kind":"aporte","amount":"10.00","description":"Aporte del almacén"}`), 403,
		`{"error":"forbidden"}`)
	other := closingFundMovementReply(t, f.serve(t, f.request(3, "POST",
		"/api/closings/fund-movements",
		`{"kind":"aporte","amount":"50.00","description":"Aporte de la otra sucursal"}`)), 201,
		closingFundMovementKeys)
	if other.BranchLocationID != 3 || other.CreatedByAccountID != 3 {
		t.Fatalf("a branch records only its own fund: %+v", other)
	}
	// A malformed aporte body writes nothing: only `aporte` is admitted (S2), no branch or instant is
	// in the body, the amount and text are canonical and no other key is allowed.
	for _, body := range []string{
		`{"kind":"compra","amount":"1.00","description":"Compra manual"}`,
		`{"kind":"reposicion","amount":"1.00","description":"Reposición manual"}`,
		`{"kind":"devolucion","amount":"1.00","description":"Devolución manual"}`,
		`{"kind":"correccion","amount":"1.00","description":"Corrección manual"}`,
		`{"kind":"aporte","amount":"1.00","description":"Aporte","branch_location_id":3}`,
		`{"kind":"aporte","amount":"1.00","description":"Aporte","occurred_at":"2026-03-02T09:15:00Z"}`,
		`{"kind":"aporte","amount":"1.00","description":"Aporte","corrects_id":1}`,
		`{"kind":"aporte","amount":"0.00","description":"Aporte"}`,
		`{"kind":"aporte","amount":"-1.00","description":"Aporte"}`,
		`{"kind":"aporte","amount":"1.5","description":"Aporte"}`,
		`{"kind":"aporte","amount":"1.234","description":"Aporte"}`,
		`{"kind":"aporte","amount":1.00,"description":"Aporte"}`,
		`{"kind":"aporte","amount":"1.00"}`,
		`{"kind":"aporte","amount":"1.00","description":""}`,
		`{"kind":"aporte","amount":"1.00","description":"   "}`,
		`{"kind":"aporte","amount":"1.00","description":" Aporte "}`,
		`{"kind":"aporte","amount":"1.00","description":"` + strings.Repeat("ñ", closings.MaxDescription+1) + `"}`,
		`{"kind":"aporte","amount":"1.00","description":"Aporte"} {}`,
		`{"kind":"aporte","amount":"1.00","kind":"aporte","description":"Aporte"}`,
	} {
		f.refusedFund(t, f.request(2, "POST", "/api/closings/fund-movements", body), 400,
			`{"error":"invalid_request"}`)
	}

	// The branch states the new value of the original aporte: 250.00 -> 200.00 is a reduce of 50.00.
	correction := closingFundMovementReply(t, f.serve(t, f.request(2, "POST",
		"/api/closings/fund-corrections", fmt.Sprintf(
			`{"corrects_id":%d,"new_amount":"200.00","description":"Aporte mal cargado"}`, aporte.ID))), 201,
		closingFundCorrectionKeys)
	if correction.ID <= aporte.ID || correction.Kind != "correccion" || correction.Amount != "50.00" ||
		correction.Direction != "reduce" || correction.Effect != "-50.00" ||
		correction.BranchLocationID != 2 || correction.CreatedByAccountID != 2 ||
		correction.CorrectsID == nil || *correction.CorrectsID != aporte.ID {
		t.Fatalf("the fund correction is not the row this book states: %+v", correction)
	}
	// The same new value again is not a change: 409 correction_no_change and nothing is written.
	f.refusedFund(t, f.request(2, "POST", "/api/closings/fund-corrections", fmt.Sprintf(
		`{"corrects_id":%d,"new_amount":"200.00","description":"Sin cambio"}`, aporte.ID)), 409,
		`{"error":"correction_no_change"}`)
	// Raising the new value above the original is admitted with the original's direction: 200.00 ->
	// 300.00 is an increase of 100.00 that adds money to the fund.
	raised := closingFundMovementReply(t, f.serve(t, f.request(2, "POST",
		"/api/closings/fund-corrections", fmt.Sprintf(
			`{"corrects_id":%d,"new_amount":"300.00","description":"Aporte mal contado"}`, aporte.ID))), 201,
		closingFundCorrectionKeys)
	if raised.ID <= correction.ID || raised.Kind != "correccion" || raised.Amount != "100.00" ||
		raised.Direction != "increase" || raised.Effect != "100.00" ||
		raised.CorrectsID == nil || *raised.CorrectsID != aporte.ID {
		t.Fatalf("the raise correction is not the row this book states: %+v", raised)
	}
	f.refusedFund(t, f.request(2, "POST", "/api/closings/fund-corrections", fmt.Sprintf(
		`{"corrects_id":%d,"new_amount":"300.00","description":"Sin cambio tras subir"}`, aporte.ID)), 409,
		`{"error":"correction_no_change"}`)
	// A target the fund may not answer -- unknown, another branch's, another correction -- is its own
	// 400, never an outage.
	for _, target := range []int64{correction.ID, other.ID, aporte.ID + 100_000} {
		f.refusedFund(t, f.request(2, "POST", "/api/closings/fund-corrections", fmt.Sprintf(
			`{"corrects_id":%d,"new_amount":"1.00","description":"Objetivo que no se corrige"}`, target)), 400,
			`{"error":"correction_target_invalid"}`)
	}
	// A malformed correction body writes nothing: the three keys are mandatory, no old `amount` key
	// rides beside them, and new_amount is a canonical non-negative decimal.
	for _, body := range []string{
		fmt.Sprintf(`{"corrects_id":%d,"amount":"50.00","description":"Contrato viejo"}`, aporte.ID),
		fmt.Sprintf(`{"corrects_id":%d,"new_amount":"1.00","description":"Aporte","amount":"1.00"}`, aporte.ID),
		fmt.Sprintf(`{"corrects_id":%d,"new_amount":"1.00","description":"Aporte","kind":"aporte"}`, aporte.ID),
		fmt.Sprintf(`{"corrects_id":%d,"new_amount":"1.00"}`, aporte.ID),
		fmt.Sprintf(`{"corrects_id":%d,"new_amount":"-1.00","description":"Aporte"}`, aporte.ID),
		fmt.Sprintf(`{"corrects_id":%d,"new_amount":"1.5","description":"Aporte"}`, aporte.ID),
		fmt.Sprintf(`{"corrects_id":%d,"new_amount":"1.234","description":"Aporte"}`, aporte.ID),
		fmt.Sprintf(`{"corrects_id":%d,"new_amount":1.00,"description":"Aporte"}`, aporte.ID),
		fmt.Sprintf(`{"corrects_id":"%d","new_amount":"1.00","description":"Aporte"}`, aporte.ID),
		`{"corrects_id":0,"new_amount":"1.00","description":"Aporte"}`,
		`{"new_amount":"1.00","description":"Aporte"}`,
		fmt.Sprintf(`{"corrects_id":%d,"new_amount":"1.00","description":" Aporte "}`, aporte.ID),
		fmt.Sprintf(`{"corrects_id":%d,"new_amount":"1.00","description":""}`, aporte.ID),
		fmt.Sprintf(`{"corrects_id":%d,"new_amount":"1.00","description":"   "}`, aporte.ID),
		fmt.Sprintf(`{"corrects_id":%d,"new_amount":"1.00","description":"`+
			strings.Repeat("ñ", closings.MaxDescription+1)+`"}`, aporte.ID),
		fmt.Sprintf(`{"corrects_id":%d,"new_amount":"1.00","description":"Aporte"} {}`, aporte.ID),
		fmt.Sprintf(`{"corrects_id":%d,"new_amount":"1.00","new_amount":"1.00","description":"Aporte"}`, aporte.ID),
	} {
		f.refusedFund(t, f.request(2, "POST", "/api/closings/fund-corrections", body), 400,
			`{"error":"invalid_request"}`)
	}
	// The warehouse writes no fund correction, and the branch's whole book never touched the drawer.
	f.refusedFund(t, f.request(1, "POST", "/api/closings/fund-corrections", fmt.Sprintf(
		`{"corrects_id":%d,"new_amount":"1.00","description":"Aporte del almacén"}`, aporte.ID)), 403,
		`{"error":"forbidden"}`)
	var cashRows int64
	if err := f.p.QueryRow(f.ctx, `SELECT count(*) FROM branch_cash_movements`).Scan(&cashRows); err != nil ||
		cashRows != 0 {
		t.Fatalf("fund movements must never write the operational drawer: %d %v", cashRows, err)
	}
	// While a settlement holds the branch both writes are refused by name and leave the book as it was (S9).
	f.open(t, 2)
	f.refusedFund(t, f.request(2, "POST", "/api/closings/fund-movements",
		`{"kind":"aporte","amount":"5.00","description":"Aporte durante rendición"}`), 409,
		`{"error":"branch_frozen"}`)
	f.refusedFund(t, f.request(2, "POST", "/api/closings/fund-corrections", fmt.Sprintf(
		`{"corrects_id":%d,"new_amount":"1.00","description":"Corrección durante rendición"}`, aporte.ID)), 409,
		`{"error":"branch_frozen"}`)
}

// TestClosingsFundRefusalIsTheBound pins S8 over HTTP: a correction that would leave the fund below
// zero answers 409 fund_insufficient with the two numbers in the same pattern as drawer_insufficient,
// writes nothing and never leaks the SQLSTATE or the database's text.
func TestClosingsFundRefusalIsTheBound(t *testing.T) {
	f := closingFixture(t)
	var initialID int64
	if err := f.p.QueryRow(f.ctx, `SELECT id FROM branch_fund_movements
 WHERE branch_location_id=3 AND kind='aporte' ORDER BY id LIMIT 1`).Scan(&initialID); err != nil {
		t.Fatalf("the initial fund of branch 3 could not be read: %v", err)
	}
	// The branch spent almost everything: 5,000,000.00 held minus 4,999,980.00 spent leaves 20.00.
	if _, err := f.p.Exec(f.ctx, `INSERT INTO branch_fund_movements(branch_location_id,kind,amount,
 description,created_by_account_id) VALUES(3,'compra',4999980.00,'Compra del fixture',3)`); err != nil {
		t.Fatalf("the purchase movement could not be written: %v", err)
	}
	f.refusedFund(t, f.request(3, "POST", "/api/closings/fund-corrections", fmt.Sprintf(
		`{"corrects_id":%d,"new_amount":"4999950.00","description":"Corrijo el aporte"}`, initialID)), 409,
		`{"balance":"20.00","error":"fund_insufficient","requested":"50.00"}`)
	// A refused body names neither the database's code nor its text.
	w := f.serve(t, f.request(3, "POST", "/api/closings/fund-corrections", fmt.Sprintf(
		`{"corrects_id":%d,"new_amount":"4999950.00","description":"Corrijo el aporte"}`, initialID)))
	if strings.Contains(w.Body.String(), "LF003") || strings.Contains(w.Body.String(), "never goes negative") {
		t.Fatalf("the answer must never leak a SQLSTATE or the database's text: %s", w.Body.String())
	}
	// What still fits lands the fund exactly on zero and is admitted (S8): lowering the aporte to
	// 4,999,980.00 reduces 20.00.
	if w := f.serve(t, f.request(3, "POST", "/api/closings/fund-corrections", fmt.Sprintf(
		`{"corrects_id":%d,"new_amount":"4999980.00","description":"Corrijo el resto del aporte"}`, initialID))); w.Code != 201 {
		t.Fatalf("a correction that lands the fund on zero must be admitted: %d %s", w.Code, w.Body.String())
	}
	book := closingFundLedgerReply(t, f.serve(t, f.request(3, "GET", "/api/closings/fund-ledger", "")))
	if book.Balance != "0.00" {
		t.Fatalf("the fund must land on zero: %+v", book)
	}
	// Raising the purchase above its original takes more money out and is bounded by the fund too.
	var compraID int64
	if err := f.p.QueryRow(f.ctx, `SELECT id FROM branch_fund_movements
 WHERE branch_location_id=3 AND kind='compra' ORDER BY id DESC LIMIT 1`).Scan(&compraID); err != nil {
		t.Fatalf("the purchase id could not be read: %v", err)
	}
	f.refusedFund(t, f.request(3, "POST", "/api/closings/fund-corrections", fmt.Sprintf(
		`{"corrects_id":%d,"new_amount":"5000010.00","description":"La compra era mayor"}`, compraID)), 409,
		`{"balance":"0.00","error":"fund_insufficient","requested":"30.00"}`)
}

// TestClosingsFundLedgerRead pins S5 over HTTP: the book of the fund lists the window oldest first
// with the signed effect of each row, its balance is always the whole book, the query follows the
// cash-ledger rules and the warehouse reads no branch fund.
func TestClosingsFundLedgerRead(t *testing.T) {
	f := closingFixture(t)
	aporte := closingFundMovementReply(t, f.serve(t, f.request(2, "POST",
		"/api/closings/fund-movements",
		`{"kind":"aporte","amount":"100.00","description":"Aporte a la vista"}`)), 201,
		closingFundMovementKeys)
	correction := closingFundMovementReply(t, f.serve(t, f.request(2, "POST",
		"/api/closings/fund-corrections", fmt.Sprintf(
			`{"corrects_id":%d,"new_amount":"70.00","description":"Ajuste del aporte"}`, aporte.ID))), 201,
		closingFundCorrectionKeys)
	f.buyUsed(t, "closings-fund-ledger-purchase-01", "NS60ZL", 2, "20.00")
	future := time.Now().UTC().Add(time.Hour).Truncate(time.Second)

	reply := f.serve(t, f.request(2, "GET", "/api/closings/fund-ledger", ""))
	book := closingFundLedgerReply(t, reply)
	if book.Since != nil || book.Until != nil || book.Balance != "5000050.00" || book.Truncated {
		t.Fatalf("the whole fund book must state the whole balance: %+v", book)
	}
	var shape struct {
		Movements []map[string]json.RawMessage `json:"movements"`
	}
	if json.Unmarshal(reply.Body.Bytes(), &shape) != nil || len(shape.Movements) != 4 {
		t.Fatalf("the book must publish every movement of the branch: %s", reply.Body.String())
	}
	foundAporte, foundCorrection, foundPurchase := false, false, false
	for index, row := range book.Movements {
		if len(shape.Movements[index]) != len(closingFundLedgerRowKeys) {
			t.Fatalf("row %d states %d keys, want %d: %s", index, len(shape.Movements[index]),
				len(closingFundLedgerRowKeys), reply.Body.String())
		}
		for _, key := range closingFundLedgerRowKeys {
			if _, ok := shape.Movements[index][key]; !ok {
				t.Fatalf("row %d must state %q: %s", index, key, reply.Body.String())
			}
		}
		if row.CreatedByUsername != f.usernames[1] || row.OccurredAt == "" {
			t.Fatalf("row %d must name the branch account that signed it: %+v", index, row)
		}
		switch row.ID {
		case aporte.ID:
			foundAporte = true
			if row.Kind != "aporte" || row.Effect != "100.00" || row.Amount != "100.00" ||
				row.Description != "Aporte a la vista" || row.CorrectsID != nil {
				t.Fatalf("the aporte row is not the one that was written: %+v", row)
			}
		case correction.ID:
			foundCorrection = true
			if row.Kind != "correccion" || row.Effect != "-30.00" || row.Amount != "30.00" ||
				row.Description != "Ajuste del aporte" || row.CorrectsID == nil ||
				*row.CorrectsID != aporte.ID {
				t.Fatalf("the correction row must invert the effect it answers: %+v", row)
			}
		default:
			if row.Kind == "compra" {
				foundPurchase = true
				if row.Effect != "-20.00" || row.Amount != "20.00" || row.CorrectsID != nil {
					t.Fatalf("the purchase row must subtract its cash from the fund: %+v", row)
				}
			}
		}
	}
	if !foundAporte || !foundCorrection || !foundPurchase {
		t.Fatalf("the book must list the aporte, its correction and the purchase: %+v", book.Movements)
	}

	// A window keeps its own bounds and rows while the balance stays the whole book.
	from := url.QueryEscape(aporte.OccurredAt)
	until := url.QueryEscape(future.Format(time.RFC3339))
	window := closingFundLedgerReply(t, f.serve(t, f.request(2, "GET",
		"/api/closings/fund-ledger?from="+from+"&to="+until, "")))
	if window.Since == nil || *window.Since != aporte.OccurredAt || window.Until == nil ||
		*window.Until != future.Format(time.RFC3339) || window.Balance != "5000050.00" ||
		len(window.Movements) != 3 || window.Truncated {
		t.Fatalf("the window must state its bounds and the whole-book balance: %+v", window)
	}
	if window.Movements[0].ID != aporte.ID || window.Movements[1].ID != correction.ID ||
		window.Movements[2].Kind != "compra" {
		t.Fatalf("the window must list only its own rows oldest first: %+v", window.Movements)
	}
	later := url.QueryEscape(time.Now().UTC().Add(2 * time.Hour).Truncate(time.Second).Format(time.RFC3339))
	empty := closingFundLedgerReply(t, f.serve(t, f.request(2, "GET",
		"/api/closings/fund-ledger?from="+later, "")))
	if empty.Since == nil || empty.Until != nil || len(empty.Movements) != 0 ||
		empty.Balance != "5000050.00" || empty.Truncated {
		t.Fatalf("an empty window is a book of nothing with the whole-book balance: %+v", empty)
	}

	// The query rules are the cash ledger's own.
	for _, query := range []string{
		"?from=" + until + "&to=" + from,
		"?location_id=2",
		"?from=" + from + "&from=" + from,
		"?from=ayer",
		"?from=",
		"?",
	} {
		f.refusedFund(t, f.request(2, "GET", "/api/closings/fund-ledger"+query, ""), 400,
			`{"error":"invalid_request"}`)
	}
	f.refusedFund(t, f.request(1, "GET", "/api/closings/fund-ledger", ""), 403,
		`{"error":"forbidden"}`)

	// A window longer than the bound publishes its newest 500 rows and states it; the balance counts all.
	if _, err := f.p.Exec(f.ctx, `INSERT INTO branch_fund_movements(branch_location_id,kind,amount,
 description,created_by_account_id)
 SELECT 3,'aporte',1.00,'Aporte '||row,3 FROM generate_series(1,500) row`); err != nil {
		t.Fatalf("the long fund book could not be filled: %v", err)
	}
	var oldest int64
	if err := f.p.QueryRow(f.ctx, `SELECT min(id) FROM branch_fund_movements WHERE branch_location_id=3`).
		Scan(&oldest); err != nil {
		t.Fatalf("the oldest fund row could not be read: %v", err)
	}
	longReply := f.serve(t, f.request(3, "GET", "/api/closings/fund-ledger", ""))
	long := closingFundLedgerReply(t, longReply)
	if len(long.Movements) != 500 || !long.Truncated || long.Balance != "5000500.00" {
		t.Fatalf("a long fund ledger must publish the newest 500 rows and its whole balance: %+v", long)
	}
	for index, row := range long.Movements {
		if row.ID == oldest {
			t.Fatalf("the dropped oldest row must not be published: %+v", row)
		}
		if index > 0 && long.Movements[index-1].ID >= row.ID {
			t.Fatalf("the published rows must advance by id: %d then %d",
				long.Movements[index-1].ID, row.ID)
		}
	}
}

// TestClosingsPurchaseFundExpectedIncludesFundMovements pins S9-S10 over HTTP: the expected fund of
// a period includes the branch's aportes and corrections, the closed acta is never recalculated by
// later movements, the following period adds only its own, and the operational drawer is untouched.
func TestClosingsPurchaseFundExpectedIncludesFundMovements(t *testing.T) {
	f := closingFixture(t)
	first := f.closeSettlement(t, 2, `{"counted_cash":"0.00","contributed_cash":"500.00",`+
		`"closing_cash":"500.00","observation":"fondo inicial",`+
		`"purchase_fund_counted":"300.00","purchase_fund_cash":"300.00"}`)
	if first.PurchaseFundOpening != "0.00" || first.PurchaseFundExpected != "5000000.00" {
		t.Fatalf("the first settlement must include the fixture's opening fund aporte: %+v", first)
	}
	aporte := closingFundMovementReply(t, f.serve(t, f.request(2, "POST",
		"/api/closings/fund-movements",
		`{"kind":"aporte","amount":"200.00","description":"Aporte del período"}`)), 201,
		closingFundMovementKeys)
	if w := f.serve(t, f.request(2, "POST", "/api/closings/fund-corrections", fmt.Sprintf(
		`{"corrects_id":%d,"new_amount":"150.00","description":"Aporte mal cargado"}`, aporte.ID))); w.Code != 201 {
		t.Fatalf("the period correction must be admitted: %d %s", w.Code, w.Body.String())
	}
	f.buyUsed(t, "closings-fund-expected-http-01", "NS60ZL", 10, "100.00")
	closed := f.closeSettlement(t, 2, `{"counted_cash":"0.00","contributed_cash":"500.00",`+
		`"closing_cash":"200.00","observation":"segundo período",`+
		`"purchase_fund_counted":"350.00","purchase_fund_cash":"200.00"}`)
	if closed.PurchaseFundOpening != "300.00" || closed.PurchasesCash != "100.00" ||
		closed.PurchaseFundExpected != "350.00" || closed.PurchaseFundCounted == nil ||
		*closed.PurchaseFundCounted != "350.00" || closed.PurchaseFundDifference == nil ||
		*closed.PurchaseFundDifference != "0.00" || closed.PurchaseFundCash == nil ||
		*closed.PurchaseFundCash != "200.00" {
		t.Fatalf("the expected fund must include the period's aporte and correction: %+v", closed)
	}
	if closed.ExpectedCash != "500.00" || closed.OpeningCash != "500.00" {
		t.Fatalf("the fund movements must not move the drawer: %+v", closed)
	}
	// Later movements in the following period do not recalculate the closed acta.
	if w := f.serve(t, f.request(2, "POST", "/api/closings/fund-movements",
		`{"kind":"aporte","amount":"100.00","description":"Aporte del período siguiente"}`)); w.Code != 201 {
		t.Fatalf("the following aporte must be admitted: %d %s", w.Code, w.Body.String())
	}
	if w := f.serve(t, f.request(2, "POST", "/api/closings/fund-corrections", fmt.Sprintf(
		`{"corrects_id":%d,"new_amount":"125.00","description":"Corrección del período siguiente"}`, aporte.ID))); w.Code != 201 {
		t.Fatalf("the following correction must be admitted: %d %s", w.Code, w.Body.String())
	}
	again := closingWire(t, f.serve(t, f.request(1, "GET",
		fmt.Sprintf("/api/closings/%d", closed.ID), "")), 200)
	if again.PurchaseFundOpening != "300.00" || again.PurchasesCash != "100.00" ||
		again.PurchaseFundExpected != "350.00" || again.PurchaseFundCash == nil ||
		*again.PurchaseFundCash != "200.00" {
		t.Fatalf("a closed acta must keep the envelope it signed: %+v", again)
	}
	// The following period inherits the 200.00 the closure left and adds only its own movements.
	id := f.open(t, 2)
	next := closingWire(t, f.serve(t, f.request(1, "GET",
		fmt.Sprintf("/api/closings/%d", id), "")), 200)
	if next.PurchaseFundOpening != "200.00" || next.PurchasesCash != "0.00" ||
		next.PurchaseFundExpected != "275.00" {
		t.Fatalf("the following period must include its own funds movements only: %+v", next)
	}
}

// TestClosingsFundMovementsReachMetricsAndLedger pins S10: the existing consolidated ledger publishes
// the new fund movements as `fund` entries with their signed effects and the metrics card publishes
// the real balance of the book, without crossing into the operational drawer.
func TestClosingsFundMovementsReachMetricsAndLedger(t *testing.T) {
	f := closingFixture(t)
	metricsHandler, err := NewWithMetrics(f.handler, f.service, f.cfg, purchases.New(f.p), closings.New(f.p))
	if err != nil {
		t.Fatalf("the metrics constructor is unavailable: %v", err)
	}
	ledgerHandler, err := NewWithLedger(metricsHandler, f.service, f.cfg, ledger.New(f.p))
	if err != nil {
		t.Fatalf("the ledger constructor is unavailable: %v", err)
	}
	f.handler = ledgerHandler

	aporte := closingFundMovementReply(t, f.serve(t, f.request(2, "POST",
		"/api/closings/fund-movements",
		`{"kind":"aporte","amount":"100.00","description":"Aporte a la vista"}`)), 201,
		closingFundMovementKeys)
	if w := f.serve(t, f.request(2, "POST", "/api/closings/fund-corrections", fmt.Sprintf(
		`{"corrects_id":%d,"new_amount":"70.00","description":"Ajuste del aporte"}`, aporte.ID))); w.Code != 201 {
		t.Fatalf("the fund correction must be admitted: %d %s", w.Code, w.Body.String())
	}
	// Raising the movement above its net (70.00 -> 120.00) writes an increase and adds money.
	if w := f.serve(t, f.request(2, "POST", "/api/closings/fund-corrections", fmt.Sprintf(
		`{"corrects_id":%d,"new_amount":"120.00","description":"Aporte mal contado"}`, aporte.ID))); w.Code != 201 {
		t.Fatalf("the fund raise correction must be admitted: %d %s", w.Code, w.Body.String())
	}
	// The metrics read of the branch publishes the real balance of the fund book and an untouched drawer.
	answer := metricsAnswer(t, f.serve(t, f.request(2, "GET", "/api/metrics", "")), 200)
	if answer.FundToday.Balance != "5000120.00" || answer.FundToday.Effective != "5000120.00" ||
		answer.Today.Expected != "0.00" || len(answer.Today.Movements) != 0 {
		t.Fatalf("the metrics must publish the fund balance and keep the drawer apart: %+v %+v",
			answer.FundToday, answer.Today)
	}
	var book string
	if err := f.p.QueryRow(f.ctx, `SELECT coalesce(sum(effective),0)::numeric(12,2)::text
 FROM purchase_fund_ledger WHERE branch_location_id=2`).Scan(&book); err != nil || book != answer.FundToday.Balance {
		t.Fatalf("the metrics balance must be the book's own sum: %q vs %q %v", answer.FundToday.Balance, book, err)
	}
	// The consolidated ledger publishes the new aporte and its correction as `fund` entries.
	values := url.Values{}
	values.Set("branch", "2")
	values.Set("kind", "fund")
	values.Set("window", "range")
	values.Set("from", time.Now().UTC().Add(-time.Hour).Format(time.RFC3339))
	values.Set("to", time.Now().UTC().Add(time.Hour).Format(time.RFC3339))
	w := f.serve(t, f.request(1, "GET", "/api/ledger?"+values.Encode(), ""))
	if w.Code != 200 || w.Header().Get("Content-Type") != "application/json" {
		t.Fatalf("the ledger must answer the fund entries: %d %s", w.Code, w.Body.String())
	}
	var consolidated ledgerAnswerWire
	if json.Unmarshal(w.Body.Bytes(), &consolidated) != nil {
		t.Fatalf("the ledger answer is not decodable: %s", w.Body.String())
	}
	foundAporte, foundCorrection, foundRaise := false, false, false
	for _, line := range consolidated.Lines {
		if line.Kind != "fund" || line.Branch.ID != 2 || line.Amount == nil || line.Author == "" {
			t.Fatalf("every line of this filter is a fund entry of branch 2: %+v", line)
		}
		if strings.Contains(line.Concept, "Aporte a la vista") && *line.Amount == "100.00" {
			foundAporte = true
		}
		if strings.Contains(line.Concept, "Ajuste del aporte") && *line.Amount == "-30.00" {
			foundCorrection = true
		}
		if strings.Contains(line.Concept, "Aporte mal contado") && *line.Amount == "50.00" {
			foundRaise = true
		}
	}
	if !foundAporte || !foundCorrection || !foundRaise {
		t.Fatalf("the consolidated ledger must publish the new fund movements: %+v", consolidated.Lines)
	}
}

// TestClosingsFundLedgerPublishesIncreaseCorrection pins S4/S5 over HTTP for an increase: the ledger
// publishes the correction's own signed effect and its balance follows the raised movement.
func TestClosingsFundLedgerPublishesIncreaseCorrection(t *testing.T) {
	f := closingFixture(t)
	aporte := closingFundMovementReply(t, f.serve(t, f.request(2, "POST",
		"/api/closings/fund-movements",
		`{"kind":"aporte","amount":"100.00","description":"Aporte a la vista"}`)), 201,
		closingFundMovementKeys)
	raised := closingFundMovementReply(t, f.serve(t, f.request(2, "POST",
		"/api/closings/fund-corrections", fmt.Sprintf(
			`{"corrects_id":%d,"new_amount":"150.00","description":"El aporte era 150"}`, aporte.ID))), 201,
		closingFundCorrectionKeys)
	if raised.Amount != "50.00" || raised.Direction != "increase" || raised.Effect != "50.00" {
		t.Fatalf("the raise correction must state its amount, direction and effect: %+v", raised)
	}
	book := closingFundLedgerReply(t, f.serve(t, f.request(2, "GET", "/api/closings/fund-ledger", "")))
	if book.Balance != "5000150.00" {
		t.Fatalf("the balance must include the increase, got %+v", book.Balance)
	}
	found := false
	for _, row := range book.Movements {
		if row.ID == raised.ID {
			found = true
			if row.Kind != "correccion" || row.Effect != "50.00" || row.Amount != "50.00" ||
				row.CorrectsID == nil || *row.CorrectsID != aporte.ID {
				t.Fatalf("the ledger row of the increase is not the one written: %+v", row)
			}
		}
	}
	if !found {
		t.Fatalf("the ledger must publish the raised correction: %+v", book.Movements)
	}
}
