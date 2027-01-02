package httpapi

import (
	"io"
	"net/http"
	"time"

	"luson/api/internal/closings"
)

const (
	// closingsFundMovementsPath records one `aporte` in the branch's own purchase fund book (S1, S3).
	// It is a literal path beside {id}, exactly like `cash-movements`, so it is never read as a
	// settlement id.
	closingsFundMovementsPath = closingsCollectionPath + "/fund-movements"
	// closingsFundCorrectionsPath records the compensating movement of one row of that fund book (S4):
	// the book is immutable, so a wrong row is answered by its opposite and never edited or deleted.
	closingsFundCorrectionsPath = closingsCollectionPath + "/fund-corrections"
	// closingsFundLedgerPath is the book of the purchase fund over one window (S5), the read the
	// Compras screen's Fondo tab uses.
	closingsFundLedgerPath = closingsCollectionPath + "/fund-ledger"
)

// closingFundMovementInput is the body of one fund aporte, judged before the store is touched: only
// `aporte` is admitted (S2), the amount is canonical money greater than zero and the description is
// the canonical mandatory text.
type closingFundMovementInput struct {
	Kind        string
	Amount      closings.Money
	Description string
}

// decodeClosingFundMovement reads the exact three keys of an aporte: kind, amount and description.
// The branch and the instant are the session's and the database's, so they are never part of the body,
// and any other kind than `aporte` is `400 invalid_request` (S2, S3).
func decodeClosingFundMovement(r *http.Request) (closingFundMovementInput, error) {
	d, err := closingDecoder(r)
	if err != nil || !closingDelimiter(d, '{') {
		return closingFundMovementInput{}, closings.ErrInvalid
	}
	input := closingFundMovementInput{}
	seen := map[string]bool{}
	for d.More() {
		key, err := closingString(d)
		if err != nil || seen[key] {
			return closingFundMovementInput{}, closings.ErrInvalid
		}
		seen[key] = true
		switch key {
		case "kind":
			input.Kind, err = closingString(d)
		case "amount":
			input.Amount, err = closingAmount(d)
		case "description":
			input.Description, err = closingString(d)
		default:
			return closingFundMovementInput{}, closings.ErrInvalid
		}
		if err != nil {
			return closingFundMovementInput{}, closings.ErrInvalid
		}
	}
	if len(seen) != 3 || !closingDelimiter(d, '}') {
		return closingFundMovementInput{}, closings.ErrInvalid
	}
	if _, err := d.Token(); err != io.EOF {
		return closingFundMovementInput{}, closings.ErrInvalid
	}
	if input.Kind != "aporte" || input.Amount == "0.00" {
		return closingFundMovementInput{}, closings.ErrInvalid
	}
	canonical, ok := closings.CanonicalDescription(input.Description)
	if !ok || canonical != input.Description {
		return closingFundMovementInput{}, closings.ErrInvalid
	}
	input.Description = canonical
	return input, nil
}

// decodeClosingFundCorrection reads the new value of one row of the fund book: the movement it
// answers, the corrected new amount (canonical, two decimals and non-negative, with no upper cap) and
// the mandatory motive, and nothing else (S4). The old `amount` key is not part of this contract.
func decodeClosingFundCorrection(r *http.Request) (int64, closings.Money, string, error) {
	d, err := closingDecoder(r)
	if err != nil || !closingDelimiter(d, '{') {
		return 0, "", "", closings.ErrInvalid
	}
	var corrects int64
	var newAmount closings.Money
	var description string
	seen := map[string]bool{}
	for d.More() {
		key, err := closingString(d)
		if err != nil || seen[key] {
			return 0, "", "", closings.ErrInvalid
		}
		seen[key] = true
		switch key {
		case "corrects_id":
			corrects, err = closingID(d, 9223372036854775807)
		case "new_amount":
			newAmount, err = closingAmount(d)
		case "description":
			description, err = closingString(d)
		default:
			return 0, "", "", closings.ErrInvalid
		}
		if err != nil {
			return 0, "", "", closings.ErrInvalid
		}
	}
	if len(seen) != 3 || !closingDelimiter(d, '}') {
		return 0, "", "", closings.ErrInvalid
	}
	if _, err := d.Token(); err != io.EOF {
		return 0, "", "", closings.ErrInvalid
	}
	canonical, ok := closings.CanonicalDescription(description)
	if !ok || canonical != description {
		return 0, "", "", closings.ErrInvalid
	}
	// A new amount of zero is valid: it lowers the answered movement all the way to zero.
	return corrects, newAmount, canonical, nil
}

// closingFundMovements records one aporte in the branch's own purchase fund book (S1, S3). The branch
// is the session's own account and the instant is the database's, so neither is part of the body. A
// frozen branch is `409 branch_frozen` (LC001), the warehouse is `403 forbidden` and any malformed
// body is `400 invalid_request` before the store is touched.
func (a *API) closingFundMovements(store *closings.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !method(w, r, http.MethodPost) {
			return
		}
		actor, ok := a.inventoryIdentity(w, r)
		if !ok {
			return
		}
		if !a.closingMutation(w, r) {
			return
		}
		body, err := decodeClosingFundMovement(r)
		if err != nil {
			closingFailure(w, err)
			return
		}
		movement, err := store.RecordFundMovement(r.Context(), actor, body.Kind, body.Amount,
			body.Description)
		if err != nil {
			closingFailure(w, err)
			return
		}
		record, err := closingFundMovementRecord(movement)
		if err != nil {
			closingFailure(w, err)
			return
		}
		respond(w, 201, record)
	}
}

// closingFundCorrections records the compensating movement of one row of the branch's purchase fund
// book (S4): the target shape, the excess over the corrected amount, the freeze and the fund's
// never-negative bound keep their own codes and none of them is an outage.
func (a *API) closingFundCorrections(store *closings.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !method(w, r, http.MethodPost) {
			return
		}
		actor, ok := a.inventoryIdentity(w, r)
		if !ok {
			return
		}
		if !a.closingMutation(w, r) {
			return
		}
		corrects, newAmount, description, err := decodeClosingFundCorrection(r)
		if err != nil {
			closingFailure(w, err)
			return
		}
		movement, err := store.CorrectFundMovement(r.Context(), actor, corrects, newAmount,
			description)
		if err != nil {
			closingFailure(w, err)
			return
		}
		record, err := closingFundMovementRecord(movement)
		if err != nil {
			closingFailure(w, err)
			return
		}
		respond(w, 201, record)
	}
}

// closingFundLedger reads the purchase fund book of the session's branch over one window (S5). The
// query rules are the cash ledger's own: optional from and to as RFC3339 instants, each at most once,
// and any unknown, duplicated or empty value is `400 invalid_request`.
func (a *API) closingFundLedger(store *closings.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !method(w, r, http.MethodGet) {
			return
		}
		actor, ok := a.inventoryIdentity(w, r)
		if !ok {
			return
		}
		if r.URL.RawQuery == "" && r.URL.ForceQuery {
			failure(w, 400, "invalid_request")
			return
		}
		from, to, err := closingCashLedgerQueryOf(r.URL.RawQuery)
		if err != nil {
			closingFailure(w, err)
			return
		}
		book, err := store.FundLedger(r.Context(), actor, from, to)
		if err != nil {
			closingFailure(w, err)
			return
		}
		record, err := closingFundLedgerRecord(book)
		if err != nil {
			closingFailure(w, err)
			return
		}
		respond(w, 200, record)
	}
}

// closingFundMovementDTO is one movement of the purchase fund as the write routes publish it: the
// kind, the positive amount, what it says, the instant the database stamped and the account that
// wrote it; `corrects_id` is present on a correction only.
type closingFundMovementDTO struct {
	ID                 int64  `json:"id"`
	BranchLocationID   int64  `json:"branch_location_id"`
	Kind               string `json:"kind"`
	Amount             string `json:"amount"`
	Description        string `json:"description"`
	OccurredAt         string `json:"occurred_at"`
	CreatedByAccountID int64  `json:"created_by_account_id"`
	CorrectsID         *int64 `json:"corrects_id,omitempty"`
	// Direction and Effect belong to a correction (S4): reduce/increase and the signed effect the
	// book publishes for it. The aporte response states neither key.
	Direction string `json:"direction,omitempty"`
	Effect    string `json:"effect,omitempty"`
}

// closingFundLedgerMovementDTO is one row of the fund book as the screen reads it: its kind, the
// signed effect the ledger view publishes, the positive amount it stated, what it says, who signed it
// and the target a correction answers.
type closingFundLedgerMovementDTO struct {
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

// closingFundLedgerDTO is the fund book over one window and the whole-book balance: `since` and
// `until` are the requested bounds (null when absent), `truncated` states that the list kept the
// newest 500 rows of a longer window, and `balance` is always the signed sum of the whole book.
type closingFundLedgerDTO struct {
	Since     *string                        `json:"since"`
	Until     *string                        `json:"until"`
	Balance   string                         `json:"balance"`
	Truncated bool                           `json:"truncated"`
	Movements []closingFundLedgerMovementDTO `json:"movements"`
}

// closingFundMovementRecord admits only a complete movement a write route returned: an `aporte` or a
// `correccion` with its target when it corrects, canonical positive money, canonical text, the branch
// it belongs to, the account that wrote it and the database's instant.
func closingFundMovementRecord(movement closings.FundMovement) (closingFundMovementDTO, error) {
	unavailable := func() (closingFundMovementDTO, error) {
		return closingFundMovementDTO{}, closings.ErrUnavailable
	}
	amount, ok := closingAmountText(movement.Amount)
	if !ok || amount == "0.00" {
		return unavailable()
	}
	description, ok := closings.CanonicalDescription(movement.Description)
	if !ok || description != movement.Description || movement.ID < 1 ||
		movement.BranchID < closingsFirstBranch || movement.BranchID > closings.MaxBranchID ||
		movement.CreatedByAccountID < 1 {
		return unavailable()
	}
	record := closingFundMovementDTO{ID: movement.ID, BranchLocationID: movement.BranchID,
		Kind: movement.Kind, Amount: amount, Description: description,
		CreatedByAccountID: movement.CreatedByAccountID, CorrectsID: movement.CorrectsID}
	switch movement.Kind {
	case "aporte":
		if movement.CorrectsID != nil || movement.Direction != "" || movement.Effective != "" ||
			movement.EffectKind != "" || movement.AnsweredAmount != nil {
			return unavailable()
		}
	case "correccion":
		if movement.CorrectsID == nil || *movement.CorrectsID < 1 ||
			(movement.Direction != "reduce" && movement.Direction != "increase") ||
			movement.AnsweredAmount == nil || !closingFundLedgerEffectKind(movement.EffectKind) {
			return unavailable()
		}
		effect, ok := closingSignedText(movement.Effective)
		if !ok || effect == "0.00" {
			return unavailable()
		}
		amountCents, ok := closings.Signed(amount).Cents()
		effectCents, okEffect := closings.Signed(effect).Cents()
		if !ok || amountCents < 1 || !okEffect || effectCents == 0 ||
			!closingFundLedgerDirection(movement, amountCents, effectCents) {
			return unavailable()
		}
		record.Direction = movement.Direction
		record.Effect = effect
	default:
		return unavailable()
	}
	occurred, ok := closingMoment(movement.OccurredAt)
	if !ok {
		return unavailable()
	}
	record.OccurredAt = occurred
	return record, nil
}

// closingFundLedgerRecord admits only a complete fund book of one window: the bounds it states, the
// signed balance and movement rows in (occurred_at, id) order, with every number and text revalidated
// before it is published.
func closingFundLedgerRecord(book closings.FundLedger) (closingFundLedgerDTO, error) {
	unavailable := func() (closingFundLedgerDTO, error) {
		return closingFundLedgerDTO{}, closings.ErrUnavailable
	}
	record := closingFundLedgerDTO{Truncated: book.Truncated,
		Movements: make([]closingFundLedgerMovementDTO, 0, len(book.Movements))}
	for _, bound := range []struct {
		moment *time.Time
		stored **string
	}{{book.Since, &record.Since}, {book.Until, &record.Until}} {
		if bound.moment == nil {
			continue
		}
		moment, ok := closingMoment(*bound.moment)
		if !ok {
			return unavailable()
		}
		*bound.stored = &moment
	}
	balance, ok := closingSignedText(book.Balance)
	if !ok {
		return unavailable()
	}
	record.Balance = balance
	for index, movement := range book.Movements {
		row, ok := closingFundLedgerMovementRecord(movement)
		if !ok {
			return unavailable()
		}
		if index > 0 {
			previous := book.Movements[index-1]
			if previous.OccurredAt.After(movement.OccurredAt) ||
				(previous.OccurredAt.Equal(movement.OccurredAt) && previous.ID >= movement.ID) {
				return unavailable()
			}
		}
		record.Movements = append(record.Movements, row)
	}
	return record, nil
}

// closingFundLedgerMovementRecord admits one row of the fund book and publishes it as money: the
// signed effect the view states and the amount it states, with the same shape the store revalidated.
func closingFundLedgerMovementRecord(movement closings.FundMovement) (closingFundLedgerMovementDTO,
	bool) {
	amount, ok := closingSignedText(closings.Signed(movement.Amount))
	if !ok || amount == "0.00" {
		return closingFundLedgerMovementDTO{}, false
	}
	effect, ok := closingSignedText(movement.Effective)
	if !ok || effect == "0.00" {
		return closingFundLedgerMovementDTO{}, false
	}
	description, ok := closings.CanonicalDescription(movement.Description)
	if !ok || description != movement.Description || movement.ID < 1 ||
		movement.CreatedByAccountID < 1 || !closings.AccountUsername(movement.CreatedByUsername) ||
		!closingFundLedgerKind(movement.Kind) || !closingFundLedgerEffectKind(movement.EffectKind) {
		return closingFundLedgerMovementDTO{}, false
	}
	if (movement.Kind == "correccion") != (movement.CorrectsID != nil) ||
		(movement.CorrectsID != nil && *movement.CorrectsID < 1) {
		return closingFundLedgerMovementDTO{}, false
	}
	amountCents, ok := closings.Signed(amount).Cents()
	if !ok || amountCents == 0 || (amountCents < 0 && movement.Kind != "reposicion") {
		return closingFundLedgerMovementDTO{}, false
	}
	effectCents, ok := closings.Signed(effect).Cents()
	if !ok || effectCents == 0 {
		return closingFundLedgerMovementDTO{}, false
	}
	if !closingFundLedgerDirection(movement, amountCents, effectCents) {
		return closingFundLedgerMovementDTO{}, false
	}
	occurred, ok := closingMoment(movement.OccurredAt)
	if !ok {
		return closingFundLedgerMovementDTO{}, false
	}
	return closingFundLedgerMovementDTO{ID: movement.ID, Kind: movement.Kind, Effect: effect,
		Amount: amount, Description: description, OccurredAt: occurred,
		CreatedByAccountID: movement.CreatedByAccountID,
		CreatedByUsername:  movement.CreatedByUsername, CorrectsID: movement.CorrectsID}, true
}

// closingFundLedgerDirection admits the signed effect of one row of the book: the kind's direction
// for every row that is not a correction (a legacy negative reposicion is money out), and for a
// correction its own direction relative to the signed direction of the answered movement: `reduce`
// carries the opposite effect of the answered movement and `increase` carries the same effect.
func closingFundLedgerDirection(movement closings.FundMovement, amountCents, effectCents int64) bool {
	magnitude := func(value int64) int64 {
		if value < 0 {
			return -value
		}
		return value
	}
	if magnitude(effectCents) != magnitude(amountCents) {
		return false
	}
	if movement.Kind != "correccion" {
		if movement.EffectKind != movement.Kind || movement.Direction != "" ||
			movement.AnsweredAmount != nil {
			return false
		}
		into := movement.EffectKind == "aporte" || movement.EffectKind == "reposicion"
		if movement.EffectKind == "reposicion" && amountCents < 0 {
			into = false
		}
		return (effectCents > 0) == into
	}
	if movement.Direction != "reduce" && movement.Direction != "increase" ||
		movement.AnsweredAmount == nil {
		return false
	}
	answeredCents, ok := closings.Signed(string(*movement.AnsweredAmount)).Cents()
	if !ok || answeredCents == 0 {
		return false
	}
	answeredPositive := answeredCents > 0
	if movement.EffectKind == "compra" || movement.EffectKind == "devolucion" {
		answeredPositive = !answeredPositive
	}
	expectedPositive := answeredPositive
	if movement.Direction == "reduce" {
		expectedPositive = !answeredPositive
	}
	return (effectCents > 0) == expectedPositive
}

// closingFundLedgerKind admits the five kinds the purchase fund book records.
func closingFundLedgerKind(kind string) bool {
	switch kind {
	case "aporte", "compra", "reposicion", "devolucion", "correccion":
		return true
	}
	return false
}

// closingFundLedgerEffectKind admits the four directions a fund row can carry; a correction carries
// the kind of the movement it answers and never itself.
func closingFundLedgerEffectKind(kind string) bool {
	switch kind {
	case "aporte", "compra", "reposicion", "devolucion":
		return true
	}
	return false
}

// closingFundFailure is the response of the fund's own bound: the balance and the requested amount
// travel beside the code, exactly like the drawer's refusal (S8).
func closingFundFailure(w http.ResponseWriter, insufficient *closings.FundInsufficient) {
	respond(w, 409, map[string]any{"error": "fund_insufficient",
		"balance": string(insufficient.Balance), "requested": string(insufficient.Requested)})
}
