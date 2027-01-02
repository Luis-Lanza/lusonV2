package httpapi

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"math"
	"mime"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"luson/api/internal/auth"
	"luson/api/internal/catalog"
	"luson/api/internal/closings"
	"luson/api/internal/config"
	"luson/api/internal/purchases"
)

// This file is the HTTP contract of the branch account settlement ("rendición de
// cuentas"): the warehouse configures a branch's commission rate, opens the period, counts
// the stock and the materials, drafts the drawer, proposes the settlement and reads it, the
// branch accepts or rejects the offer and records the small expenses of its own till.
// Everything below is either a request shape judged before the store is touched or the store's
// own decision published as one status and one stable code; no rule of the vertical is restated
// here.
//
// Two things the surface must always say, because they are what an operator acts on: a
// refusal names what is missing (the variant still to count, the excess of a fund over the
// drawer, the settlement holding the branch, the branch without a commission rate) instead of
// a generic 400, and the derived money is published as it is computed. The commission is
// reported, never part of a cash identity (S9): expected_cash, cash_difference and taken_cash
// are the drawer's, and commission_amount sits beside them, not inside them.
//
// Corrections of a closed settlement (S16) are the second half of the vertical: the warehouse
// proposes one with a mandatory reason and the branch accepts or rejects it with one, and the
// document publishes the accepted corrections beside the numbers they moved. The routes and the
// payload below are that contract; what an accepted correction applies is the database's own work,
// never a rule restated here. The history of a branch's settlements is read through the collection
// route (GET), and a correction is a document of its own, so no route lists them separately.
//
// Nothing here restates a rule of the vertical: this file judges the framing of a request and
// publishes the store's own decision as one status and one stable code.

const (
	// closingsCollectionPath is the one literal path of this contract; every settlement
	// route hangs from it and the commission configuration of a branch lives below it.
	closingsCollectionPath = "/api/closings"
	// closingsBoardPath is the warehouse board across branches (S12): the lightweight index of
	// every settlement with its count differences and cash difference. It is a literal path
	// beside {id}, so it is never read as a settlement id and never captured by its detail route.
	closingsBoardPath = closingsCollectionPath + "/board"
	// closingsBranchHistoryPath is the branch-scoped history of the branch tray (S5): one
	// newest-first page of one branch's rendiciones with server-side status filtering, pending
	// correction marker, literal search and per-status chip totals. It is a literal path beside
	// {id} like the warehouse board, so it is never read as a settlement id.
	closingsBranchHistoryPath = closingsCollectionPath + "/branch-history"
	// closingsCommissionPath is the commission rate of one branch. Its path is longer than a
	// settlement id, so it can never be read as one nor collide with the literal suffix of a
	// settlement operation.
	closingsCommissionPath = closingsCollectionPath + "/branches/{branch}/commission"
	// closingsCommissionsPath is every configured commission in one answer: the administration
	// panel lists the rate of each branch with its author and moment, and a branch the warehouse
	// never configured is absent instead of reported as zero. It is a literal path beside
	// {branch}/commission, never a branch id.
	closingsCommissionsPath = closingsCollectionPath + "/branches/commissions"
	// closingsBranchMetricsPath is the consolidated metrics read of one branch: the
	// administrator reads the same answer the branch's own screen reads (S1-S4). It hangs from the
	// same collection as the settings and it is a literal suffix of the branch segment, so it is never
	// read as a branch id nor as a settlement id.
	closingsBranchMetricsPath = closingsCollectionPath + "/branches/{branch}/metrics"
	// closingsExpensesPath is the branch's own till: the small expenses it pays out of it while
	// it operates. It is a literal path beside {id}, so it is never read as a settlement id, and
	// it names no settlement because the settlement that covers an expense is decided by the
	// instant the expense happened (S12).
	closingsExpensesPath = closingsCollectionPath + "/expenses"
	// closingsCashMovementsPath is the branch's operational drawer: the movements it writes of its own
	// period -- the expense it pays out, the contribution it receives and the collection it gives up.
	// It is a literal path beside {id}, exactly like `expenses`, so it is never read as a settlement id,
	// and it names no settlement: the one that covers the movement is decided by its instant (S1, S2,
	// S12).
	closingsCashMovementsPath = closingsCollectionPath + "/cash-movements"
	// closingsCashCorrectionsPath is the compensating movement of one row of that drawer: the book is
	// immutable, so a wrong row is answered by its opposite movement and never edited or deleted (S6).
	closingsCashCorrectionsPath = closingsCollectionPath + "/cash-corrections"
	// closingsCashLedgerPath is the book of that drawer over one window, which is what the screen of the
	// operational till reads (S4, S8). It is the second read of this contract that accepts a query of
	// its own: the two instants of the window it asks for.
	closingsCashLedgerPath = closingsCollectionPath + "/cash-ledger"
	// closingsCashEvidencePath is the receipt of one movement of that drawer (S8): the photograph the
	// branch uploaded with its pay-out, served with the content type that was validated when it was
	// stored. The `{id}` is a movement of the book and never a settlement, and it is a literal path
	// beside `{id}` exactly like `cash-movements`, so it is never read as a settlement id.
	closingsCashEvidencePath = closingsCollectionPath + "/cash-movements/{id}/evidence"
	// closingsCashCategoriesPath is the closed list of motives an expense is recorded with (S2, S5): the
	// options the screen offers, global to every branch and seeded by the database. It is a literal path
	// beside `{id}`, so it is never read as a settlement id.
	closingsCashCategoriesPath = closingsCollectionPath + "/cash-categories"
	// closingsCorrectionsPath is the corrections of one closed settlement: the warehouse appends one
	// and the branch decides it, exactly like a round of a live settlement (S16). `corrections` is a
	// literal suffix of the settlement id, so it is never read as one.
	closingsCorrectionsPath = closingsCollectionPath + "/{id}/corrections"
	// closingsMaterialsPath is the material sheet of one settlement: the used batteries in units per
	// model and the scrap in kilograms per material that the warehouse counted at the cut (S8). It is
	// a literal suffix of the settlement id like the count sheet of the stock, so the counts of the
	// third account are one request of their own and never a field of the drawer.
	closingsMaterialsPath = closingsCollectionPath + "/{id}/materials"
	// closingsCorrectionDecisionPath is the branch's answer to one correction. A correction is named
	// by its own id and not below its settlement, because the correction is what the branch decides
	// and the database answers for the correction it locked, never for a document the path guessed.
	closingsCorrectionDecisionPath = closingsCollectionPath + "/corrections/{correction}/decision"
	// closingsBodyLimit bounds decoding work well above any admitted payload: the widest
	// settlement body is a count sheet with one line per variant the branch holds in stock plus a
	// bounded observation, and that sheet has no bound of its own -- the catalogue bounds it (see
	// canonicalCount) and the catalogue is operational data. So the one number that can bind a
	// request here is this transport limit, and it wins: closingsCountLineCeiling is derived from it
	// instead of restating a sheet size, and a body above the limit is `400 invalid_request`.
	closingsBodyLimit = 32 << 10
	// closingsShortestCountLine is the fewest bytes one counted line can take on the wire:
	// `{"variant_id":1,"counted_quantity":0}` plus the comma that can precede it. The array cap of
	// closingCountLines is computed from the body limit with it, so the two can never disagree and
	// neither of them is a sheet size copied from another file. The sheet's own bound is the
	// catalogue's, which the store proves before it writes a line.
	closingsShortestCountLine = len(`{"variant_id":1,"counted_quantity":0},`)
	// closingsCountLineCeiling is how many counted lines one body of the limit above can carry.
	closingsCountLineCeiling = closingsBodyLimit / closingsShortestCountLine
	// closingsShortestMaterialLine is the fewest bytes one counted material line can take on the
	// wire, for the same reason: the material sheet of a period holds one line per model and per
	// material it bought and states no bound of its own -- the purchases of the window bound it (see
	// canonicalMaterials) -- so the transport limit is the one number that can bind the list.
	closingsShortestMaterialLine = len(`{"kind":"used","model":"A","counted_quantity":"0"},`)
	// closingsMaterialLineCeiling is how many material lines one body of the limit above can carry.
	closingsMaterialLineCeiling = closingsBodyLimit / closingsShortestMaterialLine
	// closingsFirstBranch is the first branch id. The warehouse is location 1 and never
	// settles itself, so a branch below this is not a branch at all.
	closingsFirstBranch = 2
)

// NewWithClosings mounts the branch account settlement on a handler built by the purchase
// factory. The optional store keeps every existing constructor untouched: without it the
// settlement routes stay unregistered, exactly like stock ingress on the legacy factories, so
// a deployment without the store still serves every other surface unchanged.
func NewWithClosings(base http.Handler, service *auth.Service, cfg config.Auth, store *closings.Store) (http.Handler, error) {
	if base == nil || service == nil {
		return nil, closings.ErrUnavailable
	}
	parsed, err := config.ParseAuth(config.LocalTrial, cfg.Origin, cfg.Listen, cfg.TLSCert, cfg.TLSKey)
	if err != nil || parsed != cfg {
		return nil, closings.ErrUnavailable
	}
	if store == nil {
		// A missing settlement store is not a broken server: the routes are simply not
		// registered and every request is forwarded to the composed handler unchanged.
		return base, nil
	}
	api := &API{service, cfg}
	routes := api.closingRoutes(store)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		// An ambiguous settlement path is refused before the handler can set its response
		// headers, exactly like the sale, ingress and adjustment routes.
		if !closingPath(r) {
			failure(w, 404, "not_found")
			return
		}
		if closingRoute(r.URL.Path) {
			routes.ServeHTTP(w, r)
			return
		}
		base.ServeHTTP(w, r)
	}), nil
}

// closingRoute reports whether this path belongs to the settlement contract.
func closingRoute(path string) bool {
	return path == closingsCollectionPath || strings.HasPrefix(path, closingsCollectionPath+"/") ||
		cashCategoryAdminRoute(path)
}

// closingPath refuses ambiguous settlement paths: a doubled slash, a dot segment, a
// backslash, a NUL or an encoded alias is not_found, never a silent redirect to a different
// resource. Every path outside the collection is admitted here and forwarded as is.
func closingPath(r *http.Request) bool {
	p := r.URL.Path
	if !closingRoute(p) {
		return true
	}
	if strings.Contains(p, "//") || strings.ContainsAny(p, "\\\x00") {
		return false
	}
	for _, part := range strings.Split(p, "/") {
		if part == "." || part == ".." {
			return false
		}
	}
	return r.URL.EscapedPath() == p
}

// closingRoutes registers the settlement contract. The literal commission path is registered
// beside the {id} pattern and is never captured by it, and every operation of one settlement
// is a literal suffix of its id, so a document id is always one segment. Any other path below
// the collection is an unknown route answered as JSON, never a cleaned or redirected path.
func (a *API) closingRoutes(store *closings.Store) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc(closingsCollectionPath, a.closingCollection(store))
	mux.HandleFunc(closingsBoardPath, a.closingBoard(store))
	mux.HandleFunc(closingsBranchHistoryPath, a.closingBranchHistory(store))
	mux.HandleFunc(closingsCommissionPath, a.closingSettings(store))
	mux.HandleFunc(closingsCommissionsPath, a.closingCommissions(store))
	mux.HandleFunc(closingsExpensesPath, a.closingExpenses(store))
	mux.HandleFunc(closingsCashMovementsPath, a.closingCashMovements(store))
	mux.HandleFunc(closingsCashEvidencePath, a.closingCashEvidence(store))
	mux.HandleFunc(closingsCashCorrectionsPath, a.closingCashCorrections(store))
	mux.HandleFunc(closingsCashLedgerPath, a.closingCashLedger(store))
	mux.HandleFunc(closingsFundMovementsPath, a.closingFundMovements(store))
	mux.HandleFunc(closingsFundCorrectionsPath, a.closingFundCorrections(store))
	mux.HandleFunc(closingsFundLedgerPath, a.closingFundLedger(store))
	mux.HandleFunc(closingsCashCategoriesPath, a.closingCashCategories(store))
	mux.HandleFunc(closingCashCategoryAdminPath, a.adminCashCategories(store))
	mux.HandleFunc(closingCashCategoryAdminRenamePath, a.adminCashCategoryRename(store))
	mux.HandleFunc(closingCashCategoryAdminRetirePath, a.adminCashCategoryRetire(store))
	mux.HandleFunc(closingCashCategoryAdminReactivatePath, a.adminCashCategoryReactivate(store))
	mux.HandleFunc(closingCashCategoryAdminPath+"/", func(w http.ResponseWriter, r *http.Request) {
		failure(w, 404, "not_found")
	})
	mux.HandleFunc(closingsCorrectionsPath, a.closingCorrections(store))
	mux.HandleFunc(closingsCorrectionDecisionPath, a.closingCorrectionDecision(store))
	mux.HandleFunc(closingsCollectionPath+"/{id}/count", a.closingCount(store))
	mux.HandleFunc(closingsMaterialsPath, a.closingMaterials(store))
	mux.HandleFunc(closingsCollectionPath+"/{id}/cash", a.closingCash(store))
	mux.HandleFunc(closingsCollectionPath+"/{id}/propose", a.closingPropose(store))
	mux.HandleFunc(closingsCollectionPath+"/{id}/decision", a.closingDecision(store))
	mux.HandleFunc(closingsCollectionPath+"/{id}", a.closingDetail(store))
	mux.HandleFunc(closingsCollectionPath+"/", func(w http.ResponseWriter, r *http.Request) {
		failure(w, 404, "not_found")
	})
	return mux
}

// closingFailure publishes the domain's own decision and nothing else. A refusal that names
// what is missing is answered with that fact beside the code, so the operator can act on the
// exact line, amount, branch or rate instead of guessing which one it was.
func closingFailure(w http.ResponseWriter, err error) {
	var pending *closings.CountPending
	var excess *closings.FundExceedsDrawer
	var retired *closings.RetiredBranch
	var notStated *closings.CashNotStated
	var reserved *closings.ReservedStock
	var moved *closings.StockMoved
	var stale *closings.StaleProposal
	var notClosed *closings.CorrectionNotClosed
	var target *closings.CorrectionTargetInvalid
	var exceeds *closings.CorrectionExceeds
	var noChange *closings.CorrectionNoChange
	var drawer *closings.DrawerInsufficient
	var fund *closings.FundInsufficient
	switch {
	case errors.As(err, &pending):
		// The sheet of a live settlement never lacks a counted quantity: the opener seeds it with
		// the expected one (S1), so this refusal is the safety net of a sheet written before that
		// seeding, or of a line emptied out of band (S3). It keeps its own code instead of folding into closure_refused, so a
		// receipt of that shape still names the one line it has to state.
		closingFailureRecord(w, 409, "count_pending", "variant_id", pending.VariantID)
	case errors.As(err, &excess):
		closingFailureRecord(w, 409, "fund_exceeds_drawer", "excess", string(excess.Excess))
	case errors.As(err, &retired):
		closingFailureRecord(w, 409, "branch_retired", "branch_location_id", retired.BranchID)
	case errors.As(err, &notStated):
		failure(w, 409, "cash_not_stated")
	case errors.As(err, &reserved):
		// The closure is refused by a reservation of the branch, and the refusal names the
		// variant that is still owed to a transfer, exactly like the pending line does (S5).
		closingFailureRecord(w, 409, "reserved_stock", "variant_id", reserved.VariantID)
	case errors.As(err, &moved):
		// A variant moved during the settlement, so the count is stale: the warehouse recounts
		// that line instead of reading an outage (S5).
		closingFailureRecord(w, 409, "stock_moved", "variant_id", moved.VariantID)
	case errors.As(err, &stale):
		// The line lost the counted quantity the opener seeded while the offer was being
		// recorded, so the settlement is re-read and proposed again; the refusal names that
		// variant, whichever of the two ways the loss was reached.
		closingFailureRecord(w, 409, "proposal_stale", "variant_id", stale.VariantID)
	case errors.As(err, &notClosed):
		// A correction belongs to a closed settlement, and a live one is corrected by its own
		// proposal rounds: the refusal names the document the operator has to look at (LC012).
		closingFailureRecord(w, 409, "correction_not_closed", "closing_id", notClosed.ClosingID)
	case errors.As(err, &target):
		// A correction of the branch's own book names a movement it may not answer: an unknown movement,
		// one of another branch, another correction, the transfer of a settlement or a movement of a
		// period a closure already signed (LC030, S6, S7). It is a request error and never an outage,
		// because the branch can act on it by naming a movement of its own open period.
		failure(w, 400, "correction_target_invalid")
	case errors.As(err, &exceeds):
		// The corrections of one movement never exceed the amount that movement stated (LC031, S6): the
		// branch states less, and the book stays the sum of what it states.
		failure(w, 409, "correction_exceeds")
	case errors.As(err, &noChange):
		// The new amount equals the movement's current net value (S4): there is no correction to write.
		failure(w, 409, "correction_no_change")
	case errors.As(err, &drawer):
		// The movement spends more than the branch's till holds (LC032, S1). The refusal states both
		// quantities -- what the drawer holds and what the movement asked -- so the operator states a
		// smaller amount or records the cash it is spending, instead of discovering a negative drawer at
		// the settlement (S4). It answers before the state conflict it unwraps to.
		respond(w, 409, map[string]any{"error": "drawer_insufficient",
			"balance": string(drawer.Balance), "requested": string(drawer.Requested)})
	case errors.As(err, &fund):
		// The movement would leave the purchase fund below zero (LF003, S8). The refusal states both
		// quantities in the same pattern as the drawer's: what the fund holds and what the movement asks.
		closingFundFailure(w, fund)
	case errors.Is(err, closings.ErrNoCommissionRate):
		// The missing fact is the rate itself, which is what the code names: without it no
		// branch can be proposed (S6).
		failure(w, 409, "commission_rate_missing")
	case errors.Is(err, closings.ErrCountFrozen):
		failure(w, 409, "count_frozen")
	case errors.Is(err, closings.ErrStateConflict):
		failure(w, 409, "state_conflict")
	case errors.Is(err, closings.ErrClosureRefused):
		failure(w, 409, "closure_refused")
	case errors.Is(err, closings.ErrReservedStock):
		failure(w, 409, "reserved_stock")
	case errors.Is(err, closings.ErrStockMoved):
		failure(w, 409, "stock_moved")
	case errors.Is(err, closings.ErrProposalStale):
		failure(w, 409, "proposal_stale")
	case errors.Is(err, closings.ErrRoundNotAccepted):
		failure(w, 409, "round_not_accepted")
	case errors.Is(err, closings.ErrCorrectionNotClosed):
		// Only a closed settlement is corrected (LC012).
		failure(w, 409, "correction_not_closed")
	case errors.Is(err, closings.ErrCorrectionDecided):
		// A correction is decided once, and a decided one is final (LC013).
		failure(w, 409, "correction_decided")
	case errors.Is(err, closings.ErrCorrectionPending):
		// One correction waits at a time: the second one is refused until the branch answers the
		// first (the one-pending index of 034).
		failure(w, 409, "correction_pending")
	case errors.Is(err, closings.ErrCorrectionPayload):
		// The payload is not one this domain applies: a value of the wrong shape, or a variant the
		// closed settlement never counted (LC021).
		failure(w, 409, "correction_payload")
	case errors.Is(err, closings.ErrCorrectionFundStarted):
		// The next period already inherited its opening cash from the recorded fund (LC022).
		failure(w, 409, "correction_fund_started")
	case errors.Is(err, closings.ErrCorrectionJournal):
		// A delta is journalled by the acceptance of its own correction and by nothing else
		// (LC023).
		failure(w, 409, "correction_journal")
	case errors.Is(err, closings.ErrBranchFrozen):
		// The settlement holding the branch is what froze it, and the code names the freeze
		// instead of reporting a generic state conflict (LC001, S3, S12).
		failure(w, 409, "branch_frozen")
	case errors.Is(err, closings.ErrNotBranchExpense):
		// The till of an expense is the branch's own, so the warehouse recording one is not the
		// actor of this operation (LC011).
		failure(w, 403, "forbidden")
	case errors.Is(err, closings.ErrCategoryRequired):
		// An expense names the motive of the closed list and this request names none (LC033, S3). It is a
		// request the branch completes by picking an option, so the code names the missing fact instead of
		// the generic malformed body.
		failure(w, 400, "category_required")
	case errors.Is(err, closings.ErrCategoryUnknown):
		// The motive is not one the list offers, or it is archived (LC033, S3, S8): neither is an option of
		// the screen, so the request is answered with the fact the operator acts on.
		failure(w, 400, "category_unknown")
	case errors.Is(err, closings.ErrEvidenceEmpty):
		// The part of the receipt states no bytes (S6): an empty file is not a photo, and the branch
		// either uploads one or records the pay-out without it (S1).
		failure(w, 400, "evidence_empty")
	case errors.Is(err, closings.ErrEvidenceTooLarge):
		// The receipt is above the cap of 8 MB (S6). The body was not read past it, so a large upload
		// is refused without being buffered.
		failure(w, 400, "evidence_too_large")
	case errors.Is(err, closings.ErrEvidenceUnsupported):
		// The bytes are not a JPEG nor a PNG, or they do not decode to the end (S6): the format is
		// decided by the content, so an SVG, a renamed script and a truncated image answer the same.
		failure(w, 400, "evidence_unsupported")
	case errors.Is(err, closings.ErrEvidenceDimensions):
		// The image is above the pixel cap of 6000 a side (S6).
		failure(w, 400, "evidence_dimensions")
	case errors.Is(err, closings.ErrEvidenceNotApplicable):
		// Only a pay-out carries a receipt (S2): a contribution, a collection and a correction name
		// none, whatever the request uploaded.
		failure(w, 400, "evidence_not_applicable")
	case errors.Is(err, closings.ErrCategoryNotApplicable):
		// A motive on a kind that states none (LC033, S3, S4): only an expense is recorded with one, so the
		// contribution and the collection are answered with their own code.
		failure(w, 400, "category_not_applicable")
	case errors.Is(err, closings.ErrCategoryMissing):
		// The administration named a motive the catalogue does not hold (S13).
		failure(w, 404, "category_unknown")
	case errors.Is(err, closings.ErrCategoryDuplicate):
		// The label is already a row of the catalogue (S13).
		failure(w, 409, "duplicate_label")
	case errors.Is(err, closings.ErrCategoryPinned):
		// The catch-all is never archived (LC035, S10).
		failure(w, 409, "category_pinned")
	case errors.Is(err, closings.ErrCategoryLastActive):
		// The last offered motive is never archived (LC036, S10).
		failure(w, 409, "last_category")
	case errors.Is(err, closings.ErrInvalid):
		failure(w, 400, "invalid_request")
	case errors.Is(err, closings.ErrForbidden):
		failure(w, 403, "forbidden")
	case errors.Is(err, closings.ErrNotFound):
		failure(w, 404, "not_found")
	default:
		failure(w, 503, "service_unavailable")
	}
}

// closingFailureRecord answers a refusal with the fact it is about. The code is the one
// closingFailure publishes for that class, so a refusal has exactly one status and one code;
// the companion key is what makes it actionable.
func closingFailureRecord(w http.ResponseWriter, status int, code, key string, value any) {
	respond(w, status, map[string]any{"error": code, key: value})
}

// closingOpenFailure refuses a second live settlement of a branch by naming both the branch and
// the settlement that already holds it, which is the document the operator has to read or close.
// A conflict whose document the store could not read still names the branch, so the refusal is
// always actionable and never invents a document id.
func closingOpenFailure(w http.ResponseWriter, err error, branchID int64) {
	var conflict *closings.LiveConflict
	switch {
	case errors.As(err, &conflict):
		respond(w, 409, map[string]any{"error": "settlement_live",
			"branch_location_id": branchID, "closing_id": conflict.ClosingID})
	case errors.Is(err, closings.ErrLiveConflict):
		closingFailureRecord(w, 409, "settlement_live", "branch_location_id", branchID)
	default:
		closingFailure(w, err)
	}
}

// closingDecoder admits one canonical JSON body of this contract: exactly one Content-Type,
// application/json with at most a utf-8 charset, a body inside the limit, valid UTF-8, and a
// decoder that keeps numbers as text so no binary float ever touches an amount.
func closingDecoder(r *http.Request) (*json.Decoder, error) {
	if r == nil || r.Body == nil || len(r.Header.Values("Content-Type")) != 1 {
		return nil, closings.ErrInvalid
	}
	contentType := r.Header.Get("Content-Type")
	media, params, err := mime.ParseMediaType(contentType)
	// MIME parsing collapses identical duplicate parameters and admits a trailing separator;
	// neither is an unambiguous framing here.
	if err != nil || media != "application/json" || len(params) > 1 ||
		strings.Count(contentType, ";") != len(params) {
		return nil, closings.ErrInvalid
	}
	for key, value := range params {
		if key != "charset" || !strings.EqualFold(value, "utf-8") {
			return nil, closings.ErrInvalid
		}
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, closingsBodyLimit+1))
	if err != nil || len(body) > closingsBodyLimit || !utf8.Valid(body) {
		return nil, closings.ErrInvalid
	}
	d := json.NewDecoder(bytes.NewReader(body))
	d.UseNumber()
	return d, nil
}

// closingEmptyBody admits an operation that takes no argument at all: a proposal states
// nothing the store does not already know, so any body is a framing error and never a silently
// ignored document.
func closingEmptyBody(r *http.Request) error {
	if r == nil || r.Body == nil {
		return nil
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, 1))
	if err != nil || len(body) != 0 {
		return closings.ErrInvalid
	}
	return nil
}

// closingString is the transfer contract's strict token reader with this domain's own refusal,
// so an invalid body never surfaces another package's error.
func closingString(d *json.Decoder) (string, error) {
	if value, err := transferString(d); err == nil {
		return value, nil
	}
	return "", closings.ErrInvalid
}

func closingDelimiter(d *json.Decoder, want json.Delim) bool {
	return transferDelimiter(d, want)
}

// closingWhole reads a canonical whole number: decimal digits only, no sign, no padding, no
// fraction and a hard upper bound.
func closingWhole(value string, max int64) (int64, error) {
	if len(value) == 0 || len(value) > 19 || value[0] < '1' || value[0] > '9' {
		return 0, closings.ErrInvalid
	}
	for _, c := range value {
		if c < '0' || c > '9' {
			return 0, closings.ErrInvalid
		}
	}
	n, err := strconv.ParseInt(value, 10, 64)
	if err != nil || n > max {
		return 0, closings.ErrInvalid
	}
	return n, nil
}

// closingID reads a canonical identifier: a settlement id and a branch id are never zero and
// never padded.
func closingID(d *json.Decoder, max int64) (int64, error) {
	token, err := d.Token()
	if err != nil {
		return 0, closings.ErrInvalid
	}
	number, ok := token.(json.Number)
	if !ok {
		return 0, closings.ErrInvalid
	}
	return closingWhole(string(number), max)
}

// closingCounted reads one counted quantity: zero is a legitimate result of a physical count,
// while a negative, padded or differently typed value is never a promise the client may make.
func closingCounted(d *json.Decoder) (int64, error) {
	token, err := d.Token()
	if err != nil {
		return 0, closings.ErrInvalid
	}
	number, ok := token.(json.Number)
	if !ok {
		return 0, closings.ErrInvalid
	}
	if string(number) == "0" {
		return 0, nil
	}
	return closingWhole(string(number), closings.MaxCounted)
}

// closingAmount admits the canonical two-decimal text this contract publishes: a value that
// would not round-trip is never a promise of this domain.
func closingAmount(d *json.Decoder) (closings.Money, error) {
	text, err := closingString(d)
	if err != nil {
		return "", closings.ErrInvalid
	}
	amount, err := closings.ParseAmount(text)
	if err != nil || string(amount) != text {
		return "", closings.ErrInvalid
	}
	return amount, nil
}

// closingOptionalAmount admits a money field that may still be uncounted, which the draft of
// the drawer states as JSON null and never as an invented zero.
func closingOptionalAmount(d *json.Decoder) (*closings.Money, error) {
	token, err := d.Token()
	if err != nil {
		return nil, closings.ErrInvalid
	}
	if token == nil {
		return nil, nil
	}
	text, ok := token.(string)
	if !ok {
		return nil, closings.ErrInvalid
	}
	amount, err := closings.ParseAmount(text)
	if err != nil || string(amount) != text {
		return nil, closings.ErrInvalid
	}
	return &amount, nil
}

// closingPercent admits the configured commission percentage: canonical two-decimal text
// between 0 and 100, exactly like the column it is stored in.
func closingPercent(d *json.Decoder) (closings.Percent, error) {
	text, err := closingString(d)
	if err != nil {
		return "", closings.ErrInvalid
	}
	rate, err := closings.ParsePercent(text)
	if err != nil || string(rate) != text {
		return "", closings.ErrInvalid
	}
	return rate, nil
}

// decodeClosingOpen reads the opening request: the branch to settle and nothing else. The cut
// instant, the period start, the inherited fund and the expected snapshot are the database's
// own facts, so no client can promise them.
func decodeClosingOpen(r *http.Request) (int64, error) {
	d, err := closingDecoder(r)
	if err != nil || !closingDelimiter(d, '{') {
		return 0, closings.ErrInvalid
	}
	var branch int64
	seen := map[string]bool{}
	for d.More() {
		key, err := closingString(d)
		if err != nil || seen[key] {
			return 0, closings.ErrInvalid
		}
		seen[key] = true
		if key != "branch_location_id" {
			return 0, closings.ErrInvalid
		}
		if branch, err = closingID(d, closings.MaxBranchID); err != nil || branch < closingsFirstBranch {
			return 0, closings.ErrInvalid
		}
	}
	if !seen["branch_location_id"] || !closingDelimiter(d, '}') {
		return 0, closings.ErrInvalid
	}
	if _, err := d.Token(); err != io.EOF {
		return 0, closings.ErrInvalid
	}
	return branch, nil
}

// decodeClosingSettings reads the commission configuration: the percentage and nothing else.
// The branch is in the path, so the body cannot disagree with it.
func decodeClosingSettings(r *http.Request) (closings.Percent, error) {
	d, err := closingDecoder(r)
	if err != nil || !closingDelimiter(d, '{') {
		return "", closings.ErrInvalid
	}
	var rate closings.Percent
	seen := map[string]bool{}
	for d.More() {
		key, err := closingString(d)
		if err != nil || seen[key] {
			return "", closings.ErrInvalid
		}
		seen[key] = true
		if key != "commission_rate_percent" {
			return "", closings.ErrInvalid
		}
		if rate, err = closingPercent(d); err != nil {
			return "", closings.ErrInvalid
		}
	}
	if !seen["commission_rate_percent"] || !closingDelimiter(d, '}') {
		return "", closings.ErrInvalid
	}
	if _, err := d.Token(); err != io.EOF {
		return "", closings.ErrInvalid
	}
	return rate, nil
}

// decodeClosingCount reads the count sheet: what was counted, per variant, and nothing else.
// The expected quantity, the difference and the branch are not part of this body at all, so a
// blinded count cannot even be expressed.
func decodeClosingCount(r *http.Request) ([]closings.Counted, error) {
	d, err := closingDecoder(r)
	if err != nil || !closingDelimiter(d, '{') {
		return nil, closings.ErrInvalid
	}
	var lines []closings.Counted
	seen := map[string]bool{}
	for d.More() {
		key, err := closingString(d)
		if err != nil || seen[key] {
			return nil, closings.ErrInvalid
		}
		seen[key] = true
		if key != "lines" {
			return nil, closings.ErrInvalid
		}
		if lines, err = closingCountLines(d); err != nil {
			return nil, closings.ErrInvalid
		}
	}
	if !seen["lines"] || !closingDelimiter(d, '}') {
		return nil, closings.ErrInvalid
	}
	if _, err := d.Token(); err != io.EOF {
		return nil, closings.ErrInvalid
	}
	variants := make(map[int64]bool, len(lines))
	for _, line := range lines {
		if variants[line.VariantID] {
			return nil, closings.ErrInvalid
		}
		variants[line.VariantID] = true
	}
	return lines, nil
}

// closingCountLines reads the counted lines: exact names, presence, types and duplicate keys at
// every object level, one line per variant, inside the database's own bounds.
func closingCountLines(d *json.Decoder) ([]closings.Counted, error) {
	if !closingDelimiter(d, '[') {
		return nil, closings.ErrInvalid
	}
	lines := make([]closings.Counted, 0)
	for d.More() {
		if len(lines) >= closingsCountLineCeiling || !closingDelimiter(d, '{') {
			return nil, closings.ErrInvalid
		}
		var line closings.Counted
		seen := map[string]bool{}
		for d.More() {
			key, err := closingString(d)
			if err != nil || seen[key] {
				return nil, closings.ErrInvalid
			}
			seen[key] = true
			switch key {
			case "variant_id":
				line.VariantID, err = closingID(d, math.MaxInt32)
			case "counted_quantity":
				line.Quantity, err = closingCounted(d)
			default:
				return nil, closings.ErrInvalid
			}
			if err != nil {
				return nil, closings.ErrInvalid
			}
		}
		if len(seen) != 2 || !closingDelimiter(d, '}') {
			return nil, closings.ErrInvalid
		}
		lines = append(lines, line)
	}
	if len(lines) == 0 || !closingDelimiter(d, ']') {
		return nil, closings.ErrInvalid
	}
	return lines, nil
}

// decodeClosingCash reads the draft of the drawer: what the warehouse counted, the contribution
// it made, the fund it leaves behind and its observation. The cash sales and the cash expenses
// of the period are the ledgers' own facts, so they are not part of this body at all, exactly
// like the derived amounts the store computes on read.
//
// purchase_fund_counted and purchase_fund_cash are the second envelope (S1, S5): both are optional,
// because a warehouse that has not counted the envelope yet states neither, and both are amounts of
// the same canonical shape as every other money of this contract. An absent key leaves the envelope
// unstated instead of inventing a zero. What the draft states is the statement the branch will
// decide: the fund the settlement leaves is written by the closure as a movement of the fund's book --
// a `reposicion` when it loads the fund, a `devolucion` when it takes the surplus back (migrations
// 051, 052) -- and from then the amount every read publishes is the one rule of a closed
// settlement's fund and not this column (S9).
func decodeClosingCash(r *http.Request) (closings.CashDraft, error) {
	draft := closings.CashDraft{}
	d, err := closingDecoder(r)
	if err != nil || !closingDelimiter(d, '{') {
		return closings.CashDraft{}, closings.ErrInvalid
	}
	seen := map[string]bool{}
	for d.More() {
		key, err := closingString(d)
		if err != nil || seen[key] {
			return closings.CashDraft{}, closings.ErrInvalid
		}
		seen[key] = true
		switch key {
		case "counted_cash":
			draft.CountedCash, err = closingOptionalAmount(d)
		case "contributed_cash":
			draft.ContributedCash, err = closingAmount(d)
		case "closing_cash":
			draft.ClosingCash, err = closingOptionalAmount(d)
		case "observation":
			draft.Observation, err = closingString(d)
		case "purchase_fund_counted":
			draft.PurchaseFundCounted, err = closingOptionalAmount(d)
		case "purchase_fund_cash":
			draft.PurchaseFundCash, err = closingOptionalAmount(d)
		default:
			return closings.CashDraft{}, closings.ErrInvalid
		}
		if err != nil {
			return closings.CashDraft{}, closings.ErrInvalid
		}
	}
	// The four keys of the drawer are mandatory, so a draft states the drawer whole: an absent key
	// would be an omitted fact and not an uncounted amount, which is the JSON null of this contract.
	// The two keys of the purchase envelope are the only optional ones: they are its own draft and an
	// absent one leaves the envelope unstated (S1, S5).
	if !seen["counted_cash"] || !seen["contributed_cash"] || !seen["closing_cash"] ||
		!seen["observation"] || !closingDelimiter(d, '}') {
		return closings.CashDraft{}, closings.ErrInvalid
	}
	if _, err := d.Token(); err != io.EOF {
		return closings.CashDraft{}, closings.ErrInvalid
	}
	if !closings.ValidObservation(draft.Observation) {
		return closings.CashDraft{}, closings.ErrInvalid
	}
	return draft, nil
}

// decodeClosingMaterials reads the counted quantities of the material sheet: one line per model of a
// used battery or per material of scrap, and nothing else. The expected quantity, the difference and
// the delivery are not part of this body at all -- the first is the fact of the opening and the
// other two are derived from it on read -- so a blinded count of this sheet cannot even be expressed,
// exactly like the count sheet of the stock (S7, S8).
//
// A line names its kind and the one key that kind names -- `model` for a used line and
// `material_id` for a scrap one -- plus what was counted as the canonical text of its unit: whole
// units for a battery and kilograms with exactly three decimals for scrap. Every quantity of this
// contract is text and never a JSON number, because a weight with three decimals has no exact
// spelling as a binary float.
func decodeClosingMaterials(r *http.Request) ([]closings.MaterialCounted, error) {
	d, err := closingDecoder(r)
	if err != nil || !closingDelimiter(d, '{') {
		return nil, closings.ErrInvalid
	}
	var lines []closings.MaterialCounted
	seen := map[string]bool{}
	for d.More() {
		key, err := closingString(d)
		if err != nil || seen[key] {
			return nil, closings.ErrInvalid
		}
		seen[key] = true
		if key != "lines" {
			return nil, closings.ErrInvalid
		}
		if lines, err = closingMaterialLines(d); err != nil {
			return nil, closings.ErrInvalid
		}
	}
	if !seen["lines"] || !closingDelimiter(d, '}') {
		return nil, closings.ErrInvalid
	}
	if _, err := d.Token(); err != io.EOF {
		return nil, closings.ErrInvalid
	}
	return lines, nil
}

// closingMaterialLines reads the counted lines of that sheet: exact names, presence, types and
// duplicate keys at every object level, the one key the kind names, and the canonical quantity of
// its unit. The sheet states no line bound of its own -- one line per model and per material the
// period bought -- so no number of lines is refused here either: the array cap is derived from the
// body limit of the request, so the two can never disagree and neither of them is a sheet size
// copied from another file. The request is accepted or refused whole.
func closingMaterialLines(d *json.Decoder) ([]closings.MaterialCounted, error) {
	if !closingDelimiter(d, '[') {
		return nil, closings.ErrInvalid
	}
	lines := make([]closings.MaterialCounted, 0)
	for d.More() {
		if len(lines) >= closingsMaterialLineCeiling || !closingDelimiter(d, '{') {
			return nil, closings.ErrInvalid
		}
		var line closings.MaterialCounted
		seen := map[string]bool{}
		for d.More() {
			key, err := closingString(d)
			if err != nil || seen[key] {
				return nil, closings.ErrInvalid
			}
			seen[key] = true
			switch key {
			case "kind":
				var text string
				if text, err = closingString(d); err == nil {
					line.Kind = closings.MaterialKind(text)
					if !line.Kind.Valid() {
						err = closings.ErrInvalid
					}
				}
			case "model":
				line.Model, err = closingString(d)
			case "material_id":
				line.MaterialID, err = closingID(d, closings.MaxMaterialID)
			case "counted_quantity":
				var text string
				if text, err = closingString(d); err == nil {
					line.Quantity = closings.Quantity(text)
				}
			default:
				return nil, closings.ErrInvalid
			}
			if err != nil {
				return nil, closings.ErrInvalid
			}
		}
		if len(seen) != 3 || !closingDelimiter(d, '}') {
			return nil, closings.ErrInvalid
		}
		// The key of a line is exactly the one its kind names: a used line states its model and never a
		// material, and a scrap line the other way round. The count is the canonical quantity of that
		// kind, so an uncounted line is a line the request does not state at all (S8).
		switch line.Kind {
		case closings.MaterialKindUsed:
			if !seen["model"] || seen["material_id"] {
				return nil, closings.ErrInvalid
			}
		case closings.MaterialKindScrap:
			if !seen["material_id"] || seen["model"] {
				return nil, closings.ErrInvalid
			}
		default:
			return nil, closings.ErrInvalid
		}
		quantity, err := closings.ParseQuantity(line.Kind, string(line.Quantity))
		if err != nil || quantity != line.Quantity {
			return nil, closings.ErrInvalid
		}
		line.Quantity = quantity
		lines = append(lines, line)
	}
	if len(lines) == 0 || !closingDelimiter(d, ']') {
		return nil, closings.ErrInvalid
	}
	return lines, nil
}

// closingExpenseInput is the body of one expense of the branch's own till, judged before the store is
// touched: the amount it paid out, the motive of the closed list it names and the optional note beside
// it (S3).
type closingExpenseInput struct {
	Amount      closings.Money
	CategoryID  *int64
	Description string
}

// decodeClosingExpense reads the expense of a branch: the amount it paid out of its till, the motive of
// the closed list and the note beside it, and nothing else. The branch is the session's own account and
// the instant is the database's, so neither is part of this body: a caller can never record an expense
// in another till nor backdate one into a settled period.
//
// The motive is mandatory and the note is not (S3): what the money paid for is the motive, and the note
// is the short clarification of an expense whose motive is "Otros gastos" or whose text adds something
// the motive cannot say. A request that names no motive is answered with that fact instead of the
// generic malformed body, so the screen can state what is missing.
func decodeClosingExpense(r *http.Request) (closingExpenseInput, error) {
	d, err := closingDecoder(r)
	if err != nil || !closingDelimiter(d, '{') {
		return closingExpenseInput{}, closings.ErrInvalid
	}
	input := closingExpenseInput{}
	seen := map[string]bool{}
	for d.More() {
		key, err := closingString(d)
		if err != nil || seen[key] {
			return closingExpenseInput{}, closings.ErrInvalid
		}
		seen[key] = true
		switch key {
		case "amount":
			input.Amount, err = closingAmount(d)
		case "category_id":
			var motive int64
			if motive, err = closingID(d, math.MaxInt64); err == nil {
				input.CategoryID = &motive
			}
		case "description":
			input.Description, err = closingString(d)
		default:
			return closingExpenseInput{}, closings.ErrInvalid
		}
		if err != nil {
			return closingExpenseInput{}, closings.ErrInvalid
		}
	}
	// The amount is mandatory and there is no other key: the motive and the note are read above.
	if !seen["amount"] || !closingDelimiter(d, '}') {
		return closingExpenseInput{}, closings.ErrInvalid
	}
	if _, err := d.Token(); err != io.EOF {
		return closingExpenseInput{}, closings.ErrInvalid
	}
	if input.CategoryID == nil {
		return closingExpenseInput{}, closings.ErrCategoryRequired
	}
	// The note is persisted verbatim, so it is exactly the canonical text the ledger admits: trimmed,
	// inside its own bound and empty when the branch states none (S3).
	note, ok := closings.CanonicalNote(input.Description)
	if !ok || note != input.Description {
		return closingExpenseInput{}, closings.ErrInvalid
	}
	input.Description = note
	return input, nil
}

// closingCashMovementInput is the body of one movement of the branch's operational drawer, judged before
// the store is touched: the kind it states, the amount, the motive an expense names and the text beside
// it (S3, S4).
type closingCashMovementInput struct {
	Kind        string
	Amount      closings.Money
	CategoryID  *int64
	Description string
}

// decodeClosingCashMovement reads one movement the branch writes in its own operational drawer: the kind
// it states, the amount, the motive of an expense and what it was for, and nothing else. The branch is the
// session's own account and the instant is the database's, so neither is part of this body: a caller
// records no movement in another drawer and backdates none into a settled period (S12).
//
// The four keys are read per kind, and the rule is the contract's own (S3, S4): an expense names a motive
// of the closed list and its note is optional, because what the money paid for is the motive; the
// contribution and the collection name no motive and still say what they are for. A motive where the kind
// does not state one is refused by name instead of being ignored, so the screen can never offer it.
func decodeClosingCashMovement(r *http.Request) (closingCashMovementInput, error) {
	d, err := closingDecoder(r)
	if err != nil {
		return closingCashMovementInput{}, err
	}
	return closingCashMovementTokens(d)
}

// decodeClosingCashMovementUpload reads the two forms the drawer route accepts (S9): the JSON body of
// always, which states no receipt, and the multipart body of a photo, whose `movement` part is exactly
// that same JSON object and whose `evidence` part is the file. The JSON fields never become form
// fields, so a client that records a pay-out without a photo keeps sending what it always sent.
func decodeClosingCashMovementUpload(r *http.Request) (closingCashMovementInput, *closings.EvidenceUpload, error) {
	if r == nil || len(r.Header.Values("Content-Type")) != 1 {
		return closingCashMovementInput{}, nil, closings.ErrInvalid
	}
	media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil {
		return closingCashMovementInput{}, nil, closings.ErrInvalid
	}
	if media != "multipart/form-data" {
		movement, err := decodeClosingCashMovement(r)
		return movement, nil, err
	}
	return decodeClosingCashMovementParts(r)
}

// decodeClosingCashMovementParts reads the two parts of one upload: the `movement` part, which is the
// JSON object of the route, and the `evidence` part, which is the file. A part named anything else, a
// second `evidence` and a body with no `movement` at all are framing errors of the request and not
// receipts this contract can judge, so each is `400 invalid_request` before any file is stored (S1).
func decodeClosingCashMovementParts(r *http.Request) (closingCashMovementInput, *closings.EvidenceUpload, error) {
	reader, err := r.MultipartReader()
	if err != nil {
		return closingCashMovementInput{}, nil, closings.ErrInvalid
	}
	var movement []byte
	var receipt *closings.EvidenceUpload
	var seenMovement, seenEvidence bool
	for {
		part, err := reader.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return closingCashMovementInput{}, nil, closings.ErrInvalid
		}
		switch part.FormName() {
		case "movement":
			if seenMovement {
				_ = part.Close()
				return closingCashMovementInput{}, nil, closings.ErrInvalid
			}
			seenMovement = true
			body, err := io.ReadAll(io.LimitReader(part, closingsBodyLimit+1))
			_ = part.Close()
			if err != nil || len(body) > closingsBodyLimit || !utf8.Valid(body) {
				return closingCashMovementInput{}, nil, closings.ErrInvalid
			}
			movement = body
		case "evidence":
			// One photo per movement (S1): a repeated part is the framing error the contract names, and
			// it is refused before the second file is read at all.
			if seenEvidence {
				_ = part.Close()
				return closingCashMovementInput{}, nil, closings.ErrInvalid
			}
			seenEvidence = true
			upload, err := closings.ReadEvidenceContext(r.Context(), part)
			_ = part.Close()
			if err != nil {
				return closingCashMovementInput{}, nil, err
			}
			receipt = &upload
		default:
			// Nothing else rides beside the movement and its receipt.
			_ = part.Close()
			return closingCashMovementInput{}, nil, closings.ErrInvalid
		}
	}
	if !seenMovement {
		return closingCashMovementInput{}, nil, closings.ErrInvalid
	}
	d := json.NewDecoder(bytes.NewReader(movement))
	d.UseNumber()
	tokens, err := closingCashMovementTokens(d)
	if err != nil {
		return closingCashMovementInput{}, nil, err
	}
	return tokens, receipt, nil
}

// closingCashMovementTokens reads the JSON object of one movement from an already framed body, which
// is the same reading for the body of the route and for the `movement` part of an upload: one decoder,
// so the two forms can never state two contracts.
func closingCashMovementTokens(d *json.Decoder) (closingCashMovementInput, error) {
	if !closingDelimiter(d, '{') {
		return closingCashMovementInput{}, closings.ErrInvalid
	}
	input := closingCashMovementInput{}
	seen := map[string]bool{}
	for d.More() {
		key, err := closingString(d)
		if err != nil || seen[key] {
			return closingCashMovementInput{}, closings.ErrInvalid
		}
		seen[key] = true
		switch key {
		case "kind":
			input.Kind, err = closingString(d)
		case "amount":
			input.Amount, err = closingAmount(d)
		case "category_id":
			var motive int64
			if motive, err = closingID(d, math.MaxInt64); err == nil {
				input.CategoryID = &motive
			}
		case "description":
			input.Description, err = closingString(d)
		default:
			return closingCashMovementInput{}, closings.ErrInvalid
		}
		if err != nil {
			return closingCashMovementInput{}, closings.ErrInvalid
		}
	}
	// The kind and the amount are mandatory and there is no other key: the motive and the text are read
	// above and are judged per kind below.
	if !seen["kind"] || !seen["amount"] || !closingDelimiter(d, '}') {
		return closingCashMovementInput{}, closings.ErrInvalid
	}
	if _, err := d.Token(); err != io.EOF {
		return closingCashMovementInput{}, closings.ErrInvalid
	}
	// A correction is not a direction of the drawer and is never recorded here: it answers another
	// movement and has a route of its own (S6).
	if !metricsMovementKindValid(input.Kind) {
		return closingCashMovementInput{}, closings.ErrInvalid
	}
	if input.Kind == "gasto" {
		if input.CategoryID == nil {
			return closingCashMovementInput{}, closings.ErrCategoryRequired
		}
		note, ok := closings.CanonicalNote(input.Description)
		if !ok || note != input.Description {
			return closingCashMovementInput{}, closings.ErrInvalid
		}
		input.Description = note
		return input, nil
	}
	if input.CategoryID != nil {
		return closingCashMovementInput{}, closings.ErrCategoryNotApplicable
	}
	// The text is persisted verbatim, so it is exactly the canonical text the ledger admits: trimmed,
	// never blank and inside its own bound.
	canonical, ok := closings.CanonicalDescription(input.Description)
	if !ok || canonical != input.Description {
		return closingCashMovementInput{}, closings.ErrInvalid
	}
	input.Description = canonical
	return input, nil
}

// decodeClosingCashCorrection reads the compensating movement of one row of the branch's book: the
// movement it answers, the amount it states and what for, and nothing else (S6). The sign is the
// database's own reading and never a caller value: a correction states a positive amount and the book
// inverts it, so no caller can write money in the direction the error did not.
func decodeClosingCashCorrection(r *http.Request) (int64, closings.Money, string, error) {
	d, err := closingDecoder(r)
	if err != nil || !closingDelimiter(d, '{') {
		return 0, "", "", closings.ErrInvalid
	}
	var corrects int64
	var amount closings.Money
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
			corrects, err = closingID(d, math.MaxInt64)
		case "amount":
			amount, err = closingAmount(d)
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
	return corrects, amount, canonical, nil
}

// decodeClosingDecision reads the branch's answer: accept, or reject with its mandatory motive.
// The two decisions are exclusive, so an acceptance that carries a reason is a malformed answer
// and not an accepted one with a stray field.
func decodeClosingDecision(r *http.Request) (closings.Decision, string, error) {
	d, err := closingDecoder(r)
	if err != nil || !closingDelimiter(d, '{') {
		return "", "", closings.ErrInvalid
	}
	var decision closings.Decision
	var reason string
	seen := map[string]bool{}
	for d.More() {
		key, err := closingString(d)
		if err != nil || seen[key] {
			return "", "", closings.ErrInvalid
		}
		seen[key] = true
		switch key {
		case "decision":
			var text string
			if text, err = closingString(d); err == nil {
				decision = closings.Decision(text)
			}
		case "reason":
			reason, err = closingString(d)
		default:
			return "", "", closings.ErrInvalid
		}
		if err != nil {
			return "", "", closings.ErrInvalid
		}
	}
	if !seen["decision"] || !closingDelimiter(d, '}') {
		return "", "", closings.ErrInvalid
	}
	if _, err := d.Token(); err != io.EOF {
		return "", "", closings.ErrInvalid
	}
	switch decision {
	case closings.DecisionRejected:
		// The motive is named by the branch, so it is exactly the canonical text that is
		// persisted: trimmed and non-blank, inside the database's bound.
		if !seen["reason"] {
			return "", "", closings.ErrInvalid
		}
		canonical, ok := closings.CanonicalReason(reason)
		if !ok || canonical != reason {
			return "", "", closings.ErrInvalid
		}
		return decision, canonical, nil
	case closings.DecisionAccepted:
		if seen["reason"] {
			return "", "", closings.ErrInvalid
		}
		return decision, "", nil
	}
	return "", "", closings.ErrInvalid
}

// decodeClosingCorrection reads the warehouse's correction of a closed settlement: the mandatory
// reason it corrects for and the payload of values it corrects. Every value of the payload is
// optional and at least one is stated, because a correction never restates a number it does not
// touch; a null is never an uncounted amount here, it is simply an absent value (S16).
func decodeClosingCorrection(r *http.Request) (closings.CorrectionOffer, string, error) {
	d, err := closingDecoder(r)
	if err != nil || !closingDelimiter(d, '{') {
		return closings.CorrectionOffer{}, "", closings.ErrInvalid
	}
	var offer closings.CorrectionOffer
	var reason string
	seen := map[string]bool{}
	for d.More() {
		key, err := closingString(d)
		if err != nil || seen[key] {
			return closings.CorrectionOffer{}, "", closings.ErrInvalid
		}
		seen[key] = true
		switch key {
		case "reason":
			reason, err = closingString(d)
		case "payload":
			offer, err = closingCorrectionPayload(d)
		default:
			return closings.CorrectionOffer{}, "", closings.ErrInvalid
		}
		if err != nil {
			return closings.CorrectionOffer{}, "", closings.ErrInvalid
		}
	}
	// Both keys are mandatory: a correction states why it is made and what it corrects.
	if len(seen) != 2 || !closingDelimiter(d, '}') {
		return closings.CorrectionOffer{}, "", closings.ErrInvalid
	}
	if _, err := d.Token(); err != io.EOF {
		return closings.CorrectionOffer{}, "", closings.ErrInvalid
	}
	// The reason is the warehouse's own and is persisted as written, so exactly the canonical text
	// the table admits: trimmed, never blank and inside its bound.
	canonical, ok := closings.CanonicalReason(reason)
	if !ok || canonical != reason {
		return closings.CorrectionOffer{}, "", closings.ErrInvalid
	}
	if !offer.Stated() {
		return closings.CorrectionOffer{}, "", closings.ErrInvalid
	}
	return offer, canonical, nil
}

// closingCorrectionPayload reads the five values a correction can state: the counted quantities, the
// corrected material sheet, the counted cash, the commission and the fund. A money value is canonical
// two-decimal text and never a JSON number, a counted sheet is the same one the count route admits,
// and the material sheet is the same list the material count route admits (S2): the kind, the one key
// that kind names and the count as the canonical text of its unit. The list is canonical in its own
// order and one line per key, which the domain's own canonicalizer refuses, so the rule is stated
// once and a refused list is the malformed body `invalid_request` either way.
func closingCorrectionPayload(d *json.Decoder) (closings.CorrectionOffer, error) {
	offer := closings.CorrectionOffer{}
	if !closingDelimiter(d, '{') {
		return offer, closings.ErrInvalid
	}
	seen := map[string]bool{}
	for d.More() {
		key, err := closingString(d)
		if err != nil || seen[key] {
			return closings.CorrectionOffer{}, closings.ErrInvalid
		}
		seen[key] = true
		switch key {
		case "counted_quantities":
			// One line per variant: a correction that corrected the same variant twice would apply
			// two differences against one recorded quantity.
			if offer.CountedQuantities, err = closingCountLines(d); err == nil {
				variants := make(map[int64]bool, len(offer.CountedQuantities))
				for _, line := range offer.CountedQuantities {
					if variants[line.VariantID] {
						err = closings.ErrInvalid
						break
					}
					variants[line.VariantID] = true
				}
			}
		case "material_quantities":
			// The sheet's own lines, exactly as the material count route admits them, and one line per
			// key: one correction moves each key once (S5). The order the list is canonical in is the
			// domain's own rule (closings.CanonicalCorrection), so it is stated once and not twice.
			if offer.MaterialQuantities, err = closingMaterialLines(d); err == nil {
				keys := make(map[string]bool, len(offer.MaterialQuantities))
				for _, line := range offer.MaterialQuantities {
					key := string(line.Kind) + "/" + line.Model + strconv.FormatInt(line.MaterialID, 10)
					if keys[key] {
						err = closings.ErrInvalid
						break
					}
					keys[key] = true
				}
			}
		case "counted_cash":
			var amount closings.Money
			if amount, err = closingAmount(d); err == nil {
				offer.CountedCash = &amount
			}
		case "commission_amount":
			var amount closings.Money
			if amount, err = closingAmount(d); err == nil {
				offer.CommissionAmount = &amount
			}
		case "closing_cash":
			var amount closings.Money
			if amount, err = closingAmount(d); err == nil {
				offer.ClosingCash = &amount
			}
		default:
			return closings.CorrectionOffer{}, closings.ErrInvalid
		}
		if err != nil {
			return closings.CorrectionOffer{}, closings.ErrInvalid
		}
	}
	if !closingDelimiter(d, '}') || !offer.Stated() {
		return closings.CorrectionOffer{}, closings.ErrInvalid
	}
	return offer, nil
}

// closingPathID admits one canonical identifier of a path segment: a padded, signed, zero,
// fractional or aliased spelling is a malformed request, never a cleaned id.
func closingPathID(value string, max int64) (int64, error) {
	return closingWhole(value, max)
}

// closingPathBranch admits the branch of the settings path. The warehouse never settles itself,
// so the bound starts at the first branch.
func closingPathBranch(value string) (int64, error) {
	branch, err := closingPathID(value, closings.MaxBranchID)
	if err != nil || branch < closingsFirstBranch {
		return 0, closings.ErrInvalid
	}
	return branch, nil
}

// closingSettingsDTO is the commission configuration of one branch: the branch it belongs to and
// the percentage its settlement pays on the sales total of a period.
type closingSettingsDTO struct {
	BranchID       int64  `json:"branch_location_id"`
	CommissionRate string `json:"commission_rate_percent"`
}

// closingSettingsRecord admits only a canonical setting: a branch inside the column range and
// the exact percentage the database stores.
func closingSettingsRecord(settings closings.Settings) (closingSettingsDTO, error) {
	unavailable := func() (closingSettingsDTO, error) { return closingSettingsDTO{}, closings.ErrUnavailable }
	rate, err := closings.ParsePercent(string(settings.CommissionRatePercent))
	if settings.BranchID < closingsFirstBranch || settings.BranchID > closings.MaxBranchID || err != nil ||
		string(rate) != string(settings.CommissionRatePercent) {
		return unavailable()
	}
	return closingSettingsDTO{BranchID: settings.BranchID, CommissionRate: string(rate)}, nil
}

// closingCommissionDTO is one configured commission as the administration panel reads it: the
// branch, the percentage its settlement pays, the moment the rate was fixed and the account that
// fixed it. The author is the point of the shape -- a money parameter is never shown anonymous.
type closingCommissionDTO struct {
	BranchID  int64  `json:"branch_location_id"`
	Rate      string `json:"commission_rate_percent"`
	UpdatedAt string `json:"updated_at"`
	UpdatedBy string `json:"updated_by"`
}

// closingCommissionRecord admits only a canonical entry: a branch inside the column range, the
// exact percentage the database stores and an instant that reads back as itself. Anything else is
// an answer this server could not have produced, so it is refused as unavailable instead of
// published as a rate the panel would show and the settlement would not pay.
func closingCommissionRecord(item closings.BranchCommission) (closingCommissionDTO, error) {
	unavailable := func() (closingCommissionDTO, error) { return closingCommissionDTO{}, closings.ErrUnavailable }
	rate, err := closings.ParsePercent(string(item.Rate))
	if item.BranchID < closingsFirstBranch || item.BranchID > closings.MaxBranchID || err != nil ||
		string(rate) != string(item.Rate) || item.UpdatedAt.IsZero() {
		return unavailable()
	}
	// The panel reads an instant to the second: the fractional part the database keeps is not
	// a fact the operator acts on, and the roundtrip is checked at that precision.
	moment := item.UpdatedAt.UTC().Format(time.RFC3339)
	if parsed, err := time.Parse(time.RFC3339, moment); err != nil ||
		!parsed.Equal(item.UpdatedAt.Truncate(time.Second)) {
		return unavailable()
	}
	return closingCommissionDTO{BranchID: item.BranchID, Rate: string(rate),
		UpdatedAt: moment, UpdatedBy: item.UpdatedBy}, nil
}

// closingCountLineDTO is one line of the count sheet with the catalogue identity of its variant, so
// the sheet is legible without a second lookup. The sheet counts the whole catalogue, so a line
// publishes the identity of its own kind and omits the other kind's attributes altogether: a battery
// line states brand, model, capacity_ah and polarity -- exactly the keys, values and order it
// published before the second kind existed -- and a product line states its name and detail (S2,
// S3). counted_quantity is JSON null while the variant is still pending, which is what blocks the
// proposal.
type closingCountLineDTO struct {
	VariantID        int64   `json:"variant_id"`
	CatalogEntryID   int64   `json:"catalog_entry_id"`
	Brand            *string `json:"brand,omitempty"`
	Model            *string `json:"model,omitempty"`
	Capacity         *string `json:"capacity_ah,omitempty"`
	Polarity         *string `json:"polarity,omitempty"`
	Name             *string `json:"name,omitempty"`
	Detail           *string `json:"detail,omitempty"`
	ExpectedQuantity int64   `json:"expected_quantity"`
	CountedQuantity  *int64  `json:"counted_quantity"`
	// HeldInCaseQuantity is how many units of this variant a stock defect of the branch holds instead
	// of the branch having them in stock: the read model derives it from the cases of the settlement's
	// own branch and this contract publishes it exactly as it was read, because it is a fact of the
	// shelf the operator has to be able to explain and never a term of the count or of its arithmetic
	// (S13, S16).
	HeldInCaseQuantity int64 `json:"held_in_case_quantity"`
}

// closingExpenseDTO is one row of a branch's till as the settlement publishes it: the kind the
// branch wrote -- a pay-out, or the correction that answers one -- the amount it stated, what for,
// when it was recorded, by which account, on a correction only the movement it answers and the motive
// the expense was recorded with. It is the same shape inside the settlement document and in the answer
// of the route that records an expense, so the operator reads one thing in both places, and it is the
// shape the screen's own decoder reads: the kind and the reference are keys of this row and not of a
// second contract (S6, S13). `category_id` and `category_label` are the motive of an expense and the
// copy of the label that motive had when the row was written -- exactly the pair the book publishes, and
// JSON null in both on the correction that names none and on every row recorded before the closed list
// existed -- so the acta accounts for an expense for the same reason the book does (S3, S7, S8).
type closingExpenseDTO struct {
	ID                 int64   `json:"id"`
	BranchLocationID   int64   `json:"branch_location_id"`
	Kind               string  `json:"kind"`
	Amount             string  `json:"amount"`
	Description        string  `json:"description"`
	OccurredAt         string  `json:"occurred_at"`
	CreatedByAccountID int64   `json:"created_by_account_id"`
	CorrectsID         *int64  `json:"corrects_id"`
	CategoryID         *int64  `json:"category_id"`
	CategoryLabel      *string `json:"category_label"`
}

// closingEvidenceDTO is the receipt of one movement as the book and the acta publish it (S7): the
// content type the server validated by decoding the uploaded bytes, the size of the bytes the row
// stores and their SHA-256. It states exactly these three keys, because the bytes never travel in an
// answer: a book of a long period would otherwise drag megabytes of photographs.
type closingEvidenceDTO struct {
	Type   string `json:"type"`
	Size   int64  `json:"size"`
	SHA256 string `json:"sha256"`
}

// closingActaExpenseDTO is one row of the acta's expense list: the row of the branch's till this
// contract always published -- it embeds that exact shape, so its keys are the keys of the row -- plus
// the receipt of the pay-out (S7). The route of the expense states no receipt, so its own answer keeps
// the ten keys of the row; the settlement is the document that publishes the photo's metadata.
type closingActaExpenseDTO struct {
	closingExpenseDTO
	Evidence *closingEvidenceDTO `json:"evidence"`
}

// closingCashMovementDTO is one movement of the branch's operational drawer as the route that records it
// publishes it: the kind the branch stated, the amount it stated, what for, the instant the database
// stamped it and the account that wrote it. `corrects_id` is present on a correction only, which is the
// one kind that answers another movement: the answer of a movement of the period states exactly the keys
// that movement owns and never a target it does not have (S1, S2, S6).
type closingCashMovementDTO struct {
	ID                 int64  `json:"id"`
	BranchLocationID   int64  `json:"branch_location_id"`
	Kind               string `json:"kind"`
	Amount             string `json:"amount"`
	Description        string `json:"description"`
	OccurredAt         string `json:"occurred_at"`
	CreatedByAccountID int64  `json:"created_by_account_id"`
	CorrectsID         *int64 `json:"corrects_id,omitempty"`
}

// closingCashCategoryDTO is one motive of the closed list an expense is recorded with (S2, S5): the
// identity the row states and the label the screen offers, which is what the branch picks and what the
// row keeps a copy of (S8).
type closingCashCategoryDTO struct {
	ID    int64  `json:"id"`
	Label string `json:"label"`
}

// closingCashCategoriesDTO is that list, in the order the database states: the options of the screen and
// nothing else, so a reader never has to know which of them is first.
type closingCashCategoriesDTO struct {
	Categories []closingCashCategoryDTO `json:"categories"`
}

// closingCashLedgerMovementDTO is one row of the book as the screen reads it: the kind the branch
// recorded, the kind whose direction the row carries -- its own, or the one it answers when it is a
// correction -- the positive amount it stated and the effect signed the way the drawer moves (S4, S13).
// `effective` is the only signed money of this contract and it is published as the decimal text it is, so
// a movement out of the drawer starts with `-`. `category_id` and `category_label` are the motive of an
// expense and the copy of the label it had; both are JSON null on every row that names none, so a reader
// of the book always finds the keys and never has to guess (S3, S8).
// `created_by_username` is who signed the row: the username of the account that wrote it, the same one
// its session reads as its own name, resolved from the account when the book is read. It is published
// beside the id and not instead of it, because the id is the reference a correction of the row states,
// while the name is what a person auditing the drawer can read (S8).
type closingCashLedgerMovementDTO struct {
	ID                 int64   `json:"id"`
	Kind               string  `json:"kind"`
	EffectKind         string  `json:"effect_kind"`
	Amount             string  `json:"amount"`
	Effective          string  `json:"effective"`
	Description        string  `json:"description"`
	OccurredAt         string  `json:"occurred_at"`
	CreatedByAccountID int64   `json:"created_by_account_id"`
	CreatedByUsername  string  `json:"created_by_username"`
	CorrectsID         *int64  `json:"corrects_id"`
	CategoryID         *int64  `json:"category_id"`
	CategoryLabel      *string `json:"category_label"`
	// Evidence is the receipt of the pay-out: its validated content type, its size and its SHA-256, and
	// JSON null on every row that carries none (S1, S7). The key is always published, so a screen reads
	// one shape and tells a pay-out with a photo from one without it.
	Evidence *closingEvidenceDTO `json:"evidence"`
}

// closingCashLedgerDTO is the book of the branch's operational drawer over one window (S4, S8): the amount
// the period inherited, the cash its sales collected, the signed effect of its movements and the
// expectation those three produce, beside the movements themselves, oldest first. `since` and `until` are
// the window the numbers describe and are null on the side it leaves open; `truncated` states that the
// list is the newest movements of a longer window while every number beside it counts the whole window.
type closingCashLedgerDTO struct {
	Since     *string                        `json:"since"`
	Until     *string                        `json:"until"`
	Opening   string                         `json:"opening"`
	Sales     string                         `json:"sales"`
	Effective string                         `json:"effective"`
	Expected  string                         `json:"expected"`
	Truncated bool                           `json:"truncated"`
	Movements []closingCashLedgerMovementDTO `json:"movements"`
}

// closingMaterialLineDTO is one line of the material sheet: what the period bought of one model or
// material and what the warehouse counted at the cut, with the difference between them and the
// quantity that goes to the warehouse. A used line states its model and a scrap line its material id
// and name -- the other side of each is JSON null, so every line carries the same keys -- and the
// unit states the scale of every quantity of the line: whole units or kilograms with three decimals.
// An uncounted line states null in counted_quantity, difference and delivered_quantity.
type closingMaterialLineDTO struct {
	Kind       string  `json:"kind"`
	Model      *string `json:"model"`
	MaterialID *int64  `json:"material_id"`
	Material   *string `json:"material"`
	Unit       string  `json:"unit"`
	Expected   string  `json:"expected_quantity"`
	Counted    *string `json:"counted_quantity"`
	Difference *string `json:"difference"`
	Delivered  *string `json:"delivered_quantity"`
}

// closingOfferLineDTO is one line of an offer: what the system expected at the cut and what the
// warehouse counted, both stated, because the branch is accepting that arithmetic.
type closingOfferLineDTO struct {
	VariantID        int64 `json:"variant_id"`
	ExpectedQuantity int64 `json:"expected_quantity"`
	CountedQuantity  int64 `json:"counted_quantity"`
}

// closingCorrectionLineDTO is one corrected quantity: the variant and the number the warehouse says
// it counted, which is a difference against the settlement's own count sheet.
type closingCorrectionLineDTO struct {
	VariantID       int64 `json:"variant_id"`
	CountedQuantity int64 `json:"counted_quantity"`
}

// closingCorrectionMaterialLineDTO is one corrected line of the material sheet: the line shape the
// material count route already publishes -- the kind, the one key that kind names and the count as the
// canonical text of its unit -- with the key the kind does not name absent, exactly as the client
// sends it (S2).
type closingCorrectionMaterialLineDTO struct {
	Kind            string  `json:"kind"`
	Model           *string `json:"model,omitempty"`
	MaterialID      *int64  `json:"material_id,omitempty"`
	CountedQuantity string  `json:"counted_quantity"`
}

// closingCorrectionPayloadDTO is the payload of one correction exactly as the warehouse offered it:
// the counted quantities, the corrected material sheet, the counted cash, the commission and the fund.
// A value the correction does not touch stays absent instead of restating the signed one, so a client
// reads which numbers this correction rewrote (S16).
type closingCorrectionPayloadDTO struct {
	CountedQuantities  []closingCorrectionLineDTO         `json:"counted_quantities,omitempty"`
	MaterialQuantities []closingCorrectionMaterialLineDTO `json:"material_quantities,omitempty"`
	CountedCash        string                             `json:"counted_cash,omitempty"`
	CommissionAmount   string                             `json:"commission_amount,omitempty"`
	ClosingCash        string                             `json:"closing_cash,omitempty"`
}

// closingCorrectionEffectDTO is one delta an accepted correction applied. Exactly one shape of delta is
// set, so an effect is never read as the wrong unit: a count carries its variant and a quantity, money
// carries a signed amount that both directions of a correction produce, and a material line carries the
// unit of the sheet, the one key that unit names and its own signed quantity -- `material_quantity_delta`
// -- which is the canonical text of the line's unit and never zero (S3).
type closingCorrectionEffectDTO struct {
	Kind                  string  `json:"kind"`
	VariantID             *int64  `json:"variant_id"`
	QuantityDelta         *int64  `json:"quantity_delta"`
	AmountDelta           *string `json:"amount_delta"`
	MaterialKind          *string `json:"material_kind"`
	Model                 *string `json:"model"`
	MaterialID            *int64  `json:"material_id"`
	MaterialQuantityDelta *string `json:"material_quantity_delta"`
}

// closingCorrectionDTO is one correction of a closed settlement: the reason the warehouse stated,
// the payload it offered, the branch's answer and the deltas that answer applied. The document
// publishes the accepted ones beside the corrected numbers they produced, so a corrected number is
// legible as the result of a correction and the signed one is recoverable from the delta (S16).
type closingCorrectionDTO struct {
	ID                  int64                        `json:"id"`
	ClosingID           int64                        `json:"closing_id"`
	Status              string                       `json:"status"`
	Reason              string                       `json:"reason"`
	Payload             closingCorrectionPayloadDTO  `json:"payload"`
	ProposedByAccountID int64                        `json:"proposed_by_account_id"`
	ProposedAt          string                       `json:"proposed_at"`
	DecidedByAccountID  *int64                       `json:"decided_by_account_id"`
	DecidedAt           *string                      `json:"decided_at"`
	DecisionReason      string                       `json:"decision_reason"`
	Effects             []closingCorrectionEffectDTO `json:"effects"`
}

// closingOfferDTO is one round's offer exactly as it was stored: the period, the collection by
// payment method, the reported commission of the period and the drawer. The commission is a
// reported amount and participates in no cash identity (S9); cheque_total is money the branch
// collected and never holds in its drawer (S13). The offer's own period is frozen, so the
// drawer it states is published as it was offered and never recomputed against today's rates.
type closingOfferDTO struct {
	PeriodStart string `json:"period_start"`
	CutAt       string `json:"cut_at"`
	SalesTotal  string `json:"sales_total"`
	// CommissionBase is the battery sales of the offer's period: the exact amount its commission was
	// computed on, published beside a sales_total that keeps counting every line (S1-S4). It is null
	// for an offer stored before that rule.
	CommissionBase        *string `json:"commission_base"`
	CommissionRatePercent string  `json:"commission_rate_percent"`
	CommissionAmount      string  `json:"commission_amount"`
	CashSales             string  `json:"cash_sales"`
	CashExpenses          string  `json:"cash_expenses"`
	TransferTotal         string  `json:"transfer_total"`
	ChequeTotal           string  `json:"cheque_total"`
	CountedCash           *string `json:"counted_cash"`
	ContributedCash       string  `json:"contributed_cash"`
	ClosingCash           *string `json:"closing_cash"`
	Observation           string  `json:"observation"`
	// PurchaseFundCounted and PurchaseFundCash are the envelope of the offer: what the warehouse
	// counted in the purchase fund and the amount it leaves there for the next period. They are
	// absent from an offer made before the warehouse stated the envelope (S1, S5, S6).
	PurchaseFundCounted *string               `json:"purchase_fund_counted,omitempty"`
	PurchaseFundCash    *string               `json:"purchase_fund_cash,omitempty"`
	CountLines          []closingOfferLineDTO `json:"count_lines"`
}

// closingRoundDTO is one proposal round with the branch's answer, if it has one. Rounds are
// numbered by the database and never rewritten, so the whole history stays legible (S15).
type closingRoundDTO struct {
	ID                  int64           `json:"id"`
	Round               int             `json:"round"`
	Offer               closingOfferDTO `json:"offer"`
	ProposedByAccountID int64           `json:"proposed_by_account_id"`
	ProposedAt          string          `json:"proposed_at"`
	Decision            string          `json:"decision"`
	DecisionReason      string          `json:"decision_reason"`
	DecidedByAccountID  *int64          `json:"decided_by_account_id"`
	DecidedAt           *string         `json:"decided_at"`
}

// closingMovementTotalDTO is one entry of the acta's movement totals (S17): the kind of movement the window
// wrote and the signed effect it adds to the drawer's expectation. It is the term the acta prints beside its
// net expense, so the lines a reader adds are the lines the expectation was computed from.
type closingMovementTotalDTO struct {
	Kind      string `json:"kind"`
	Effective string `json:"effective"`
}

// closingDTO is one settlement exactly as this contract publishes it. The derived numbers are the
// drawer's and are computed on read: `cash_effective` is the signed effect of every movement the branch
// wrote inside the window, `expected_cash` is the inherited fund plus the cash sales plus that effect --
// the drawer's one rule, the same one the book and the metrics card state (S4, S13) --, cash_difference
// is the counted cash against it with its sign (negative is a shortage), and taken_cash is what the
// warehouse takes out of the till. The net `cash_expenses` the document reports is already one term of
// `cash_effective` and is never subtracted a second time. commission_amount and the electronic
// collections are reported beside them and are added to none of them.
type closingDTO struct {
	ID                    int64   `json:"id"`
	BranchLocationID      int64   `json:"branch_location_id"`
	BranchName            string  `json:"branch_name"`
	Status                string  `json:"status"`
	PeriodStart           string  `json:"period_start"`
	CutAt                 string  `json:"cut_at"`
	ClosedAt              *string `json:"closed_at"`
	CommissionRatePercent *string `json:"commission_rate_percent"`
	OpeningCash           string  `json:"opening_cash"`
	CashSales             string  `json:"cash_sales"`
	CashExpenses          string  `json:"cash_expenses"`
	CashEffective         string  `json:"cash_effective"`
	ExpectedCash          string  `json:"expected_cash"`
	CountedCash           *string `json:"counted_cash"`
	CashDifference        *string `json:"cash_difference"`
	ContributedCash       string  `json:"contributed_cash"`
	ClosingCash           *string `json:"closing_cash"`
	TakenCash             *string `json:"taken_cash"`
	SalesTotal            string  `json:"sales_total"`
	// CommissionBase is the base the commission was computed on: the battery sales of the period, or
	// null for an acta recorded before that rule, which keeps the commission it settled with instead of
	// a backfilled number nobody multiplied (S5, S6).
	CommissionBase    *string               `json:"commission_base"`
	CommissionAmount  string                `json:"commission_amount"`
	TransferTotal     string                `json:"transfer_total"`
	ChequeTotal       string                `json:"cheque_total"`
	Observation       string                `json:"observation"`
	OpenedByAccountID int64                 `json:"opened_by_account_id"`
	CountLines        []closingCountLineDTO `json:"count_lines"`
	// MaterialLines is the third account of the document (S7, S8, S9): what the period bought of every
	// used model and of every scrap material, what the warehouse counted of it, the difference between
	// the two and the quantity that goes to the warehouse. The expected quantity is the fact of the
	// opening, the counted one is the warehouse's draft and is null while it has not counted the line,
	// and the difference and the delivery are derived on read: a pending line states null in all three
	// and blocks nothing, because the stock count sheet is the only gate of the proposal. It is
	// published by every read, the single document and each row of the history alike, ordered by model
	// for the used lines and by material id for the scrap ones. None of it is money and none of it
	// enters the drawer or the commission (S12).
	MaterialLines []closingMaterialLineDTO `json:"material_lines"`
	// The purchase fund is the branch's second envelope, counted and settled apart from the drawer
	// (S1). purchase_fund_opening is the amount the previous closure left in it, purchases_total and
	// purchases_cash are the sums of the purchases of the window — counter-documents included, so they
	// already subtract — and purchase_fund_expected is the signed one rule: the opening plus the signed
	// effect of the period's non-closing fund movements (S3, S9, S11); a closed or rejected settlement
	// keeps the expectation it froze (migration 100). purchase_fund_counted is what the warehouse
	// counted and purchase_fund_difference is that count against the expectation: informational, never a
	// block, and null while uncounted. purchase_fund_cash is the amount the warehouse leaves in it,
	// which opens the next period (S5, S6): on a closed settlement it is the number that settlement
	// published -- the book's sum at its own instant when its closure wrote the movement that
	// reconciled the book to it, and the amount it stated otherwise, so a historical acta is never
	// recalculated (S9, migration 052) -- and a live one publishes the draft or the offer the
	// warehouse stated. None of these amounts enters the drawer's identities nor the commission (S12).
	PurchaseFundOpening    string  `json:"purchase_fund_opening"`
	PurchasesTotal         string  `json:"purchases_total"`
	PurchasesCash          string  `json:"purchases_cash"`
	PurchaseFundExpected   string  `json:"purchase_fund_expected"`
	PurchaseFundCounted    *string `json:"purchase_fund_counted"`
	PurchaseFundDifference *string `json:"purchase_fund_difference"`
	PurchaseFundCash       *string `json:"purchase_fund_cash"`
	// Expenses are the small expenses of the window this settlement covers, in the order the branch
	// recorded them (S12). They are the facts its cash_expenses total was computed from, so the
	// warehouse sees what it subtracts and the branch what it is charged for.
	Expenses []closingActaExpenseDTO `json:"expenses"`
	// CashMovementTotals is the money of the same window by the kind of movement the branch wrote: one entry
	// per kind present and none for a kind nobody wrote, in the document's own order -- the contribution,
	// then the collection and the return of a sale (S17). They are the terms the acta prints beside its net
	// `cash_expenses`, which is the `gasto` kind and is not repeated here, and their signed effects minus
	// that expense are exactly `cash_effective`: a document whose lines do not produce its effect is never
	// published.
	CashMovementTotals []closingMovementTotalDTO `json:"cash_movement_totals"`
	Rounds             []closingRoundDTO         `json:"rounds"`
	// Corrections are the corrections of the closed settlement, oldest first: each one with the reason
	// the warehouse stated, its status, the branch's answer, the payload it offered and -- once
	// accepted -- the deltas it applied. The drawer above is the signed one plus those deltas, so the
	// document publishes a corrected number as corrected and the delta that produced it beside it
	// (S16). The pending correction is published with `status: "proposed"` and no decision, because it
	// is what the branch has to answer; a rejected one applied nothing and is not published. A live
	// settlement publishes none: it is corrected by its own rounds, not after the fact.
	Corrections []closingCorrectionDTO `json:"corrections"`
}

// closingExpenseRecord admits only a complete recorded expense: an amount the till can hold, a
// description the ledger admits, the branch it belongs to, the account that recorded it and the motive it
// was recorded with.
func closingExpenseRecord(expense closings.Expense) (closingExpenseDTO, error) {
	unavailable := func() (closingExpenseDTO, error) { return closingExpenseDTO{}, closings.ErrUnavailable }
	amount, ok := closingAmountText(expense.Amount)
	if !ok {
		return unavailable()
	}
	// The text of a row of this list is the note of the expense, which is optional because its motive
	// states what the money paid for (061, S3), and the mandatory description of the correction that
	// answers it. It is read by the one per-kind rule of the domain, exactly as it was written.
	description, ok := closings.CanonicalMovementText(expense.Kind, expense.Description)
	// A canonical amount of exactly "0.00" is the only non-positive amount canonical text can
	// hold, and an expense is never zero.
	if !ok || description != expense.Description || amount == "0.00" || expense.ID < 1 ||
		expense.BranchID < closingsFirstBranch || expense.BranchID > closings.MaxBranchID ||
		expense.CreatedByAccountID < 1 {
		return unavailable()
	}
	// The two rows this list holds, and the reference each one states (S6): an expense the branch
	// paid out names no other movement, and the correction that answers it names exactly one. A row
	// of any other shape is not a row of this document. The motive beside it is the pair the book
	// publishes, judged by the one rule of the domain: an expense states it, a correction states none,
	// and a row that states half of it is a shape this contract never writes (S3, S8).
	switch {
	case expense.Kind == "gasto":
		if expense.CorrectsID != nil {
			return unavailable()
		}
	case expense.Kind == "correccion":
		if expense.CorrectsID == nil || *expense.CorrectsID < 1 {
			return unavailable()
		}
	default:
		return unavailable()
	}
	if !closings.ValidMotive(expense.Kind, expense.CategoryID, expense.CategoryLabel) {
		return unavailable()
	}
	occurred, ok := closingMoment(expense.OccurredAt)
	if !ok {
		return unavailable()
	}
	return closingExpenseDTO{ID: expense.ID, BranchLocationID: expense.BranchID,
		Kind: expense.Kind, Amount: amount, Description: description, OccurredAt: occurred,
		CreatedByAccountID: expense.CreatedByAccountID, CorrectsID: expense.CorrectsID,
		CategoryID: expense.CategoryID, CategoryLabel: expense.CategoryLabel}, nil
}

// closingActaExpenseRecord admits one row of the acta's expense list: the row the route of the expense
// publishes, judged by the same rule, plus the receipt the ledger keeps for it (S7).
func closingActaExpenseRecord(expense closings.Expense) (closingActaExpenseDTO, error) {
	row, err := closingExpenseRecord(expense)
	if err != nil {
		return closingActaExpenseDTO{}, err
	}
	evidence, ok := closingEvidenceRecord(expense.Kind, expense.Evidence)
	if !ok {
		return closingActaExpenseDTO{}, closings.ErrUnavailable
	}
	return closingActaExpenseDTO{closingExpenseDTO: row, Evidence: evidence}, nil
}

// closingEvidenceRecord publishes the receipt of one row, or JSON null when the row carries none. A
// receipt is published only when it is the shape this domain writes (S2, S6): an accepted format, a
// positive size inside the cap and a lowercase SHA-256, stated by a pay-out and by no other kind.
func closingEvidenceRecord(kind string, evidence *closings.Evidence) (*closingEvidenceDTO, bool) {
	if !closings.ValidEvidence(kind, evidence) {
		return nil, false
	}
	if evidence == nil {
		return nil, true
	}
	return &closingEvidenceDTO{Type: evidence.Type, Size: evidence.Size, SHA256: evidence.SHA256}, true
}

// closingCashMovementRecord admits only a complete movement of the branch's book: a kind the branch
// records, an amount the drawer can hold, a canonical description, the branch it belongs to, the account
// that wrote it and -- for a correction and only for a correction -- the movement it answers.
func closingCashMovementRecord(movement closings.Expense) (closingCashMovementDTO, error) {
	unavailable := func() (closingCashMovementDTO, error) {
		return closingCashMovementDTO{}, closings.ErrUnavailable
	}
	amount, ok := closingAmountText(movement.Amount)
	if !ok {
		return unavailable()
	}
	// The text of the row is the per-kind rule of the book: the note of an expense, which is optional
	// because its motive states what the money paid for, and the mandatory description of every other kind
	// (061, S3).
	description, ok := closings.CanonicalMovementText(movement.Kind, movement.Description)
	// A canonical amount of exactly "0.00" is the only non-positive amount canonical text can hold, and a
	// movement of the book always moves the drawer.
	if !ok || description != movement.Description || amount == "0.00" || movement.ID < 1 ||
		movement.BranchID < closingsFirstBranch || movement.BranchID > closings.MaxBranchID ||
		movement.CreatedByAccountID < 1 {
		return unavailable()
	}
	// The two shapes a row of this book states: the three kinds the branch records name no movement, and
	// the correction names exactly one (S6).
	switch {
	case metricsMovementKindValid(movement.Kind):
		if movement.CorrectsID != nil {
			return unavailable()
		}
	case movement.Kind == "correccion":
		if movement.CorrectsID == nil || *movement.CorrectsID < 1 {
			return unavailable()
		}
	default:
		return unavailable()
	}
	occurred, ok := closingMoment(movement.OccurredAt)
	if !ok {
		return unavailable()
	}
	return closingCashMovementDTO{ID: movement.ID, BranchLocationID: movement.BranchID,
		Kind: movement.Kind, Amount: amount, Description: description, OccurredAt: occurred,
		CreatedByAccountID: movement.CreatedByAccountID, CorrectsID: movement.CorrectsID}, nil
}

// closingCashCategoriesRecord admits only a list this domain could have written: every option states a
// positive identity and a label that is exactly the canonical text the catalogue stores, and no option is
// stated twice. The list is the whole answer, so an empty catalogue is published as an empty list instead
// of as a missing key (S2, S5).
func closingCashCategoriesRecord(categories []closings.CashCategory) (closingCashCategoriesDTO, error) {
	record := closingCashCategoriesDTO{Categories: make([]closingCashCategoryDTO, 0, len(categories))}
	seenID := make(map[int64]bool, len(categories))
	seenLabel := make(map[string]bool, len(categories))
	for _, category := range categories {
		label, ok := closings.CanonicalLabel(category.Label)
		if !ok || label != category.Label || category.ID < 1 {
			return closingCashCategoriesDTO{}, closings.ErrUnavailable
		}
		if seenID[category.ID] || seenLabel[category.Label] {
			return closingCashCategoriesDTO{}, closings.ErrUnavailable
		}
		seenID[category.ID], seenLabel[category.Label] = true, true
		record.Categories = append(record.Categories, closingCashCategoryDTO{ID: category.ID,
			Label: category.Label})
	}
	return record, nil
}

// closingCashLedgerRecord admits only a complete book of one window: the two instants it describes, its
// four money numbers published as computed, the movements it lists oldest first and the fact that its list
// is a window of a longer period. The expectation is recomputed from the terms beside it, so an answer
// whose numbers do not close is never published (S4, S13).
func closingCashLedgerRecord(book closings.CashLedger) (closingCashLedgerDTO, error) {
	unavailable := func() (closingCashLedgerDTO, error) {
		return closingCashLedgerDTO{}, closings.ErrUnavailable
	}
	record := closingCashLedgerDTO{Truncated: book.Truncated,
		Movements: make([]closingCashLedgerMovementDTO, 0, len(book.Movements))}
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
	opening, ok := closingAmountText(book.Opening)
	if !ok {
		return unavailable()
	}
	sales, ok := closingAmountText(book.Sales)
	if !ok {
		return unavailable()
	}
	effective, ok := closingSignedText(book.Effective)
	if !ok {
		return unavailable()
	}
	expected, ok := closingSignedText(book.Expected)
	if !ok {
		return unavailable()
	}
	record.Opening, record.Sales, record.Effective, record.Expected = opening, sales, effective, expected
	// The one identity of the drawer, judged by the store's own rule over the numbers being published: the
	// expectation is what the period inherited plus the cash its sales collected plus the signed effect of
	// its movements, and an answer that does not close is not this contract's answer (S4, S13).
	judged, err := closings.DrawerExpected(book.Opening, book.Sales, book.Effective)
	if err != nil || judged != book.Expected {
		return unavailable()
	}
	for index, movement := range book.Movements {
		row, ok := closingCashLedgerMovementRecord(movement)
		if !ok {
			return unavailable()
		}
		// The book is read in the order it happened: a list whose rows do not advance in
		// (occurred_at, id) is not one this contract publishes.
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

// closingCashLedgerMovementRecord admits one row of the book and publishes it as money: the positive
// amount the branch stated, the signed effect the row carries and the direction that kind states -- into
// the drawer for an aporte, out of it for a gasto, a recaudacion or the devolucion of a sale that came
// back, and the opposite of the movement it answers for a correction (S13, S17).
func closingCashLedgerMovementRecord(movement closings.CashMovement) (closingCashLedgerMovementDTO, bool) {
	amount, ok := closingAmountText(movement.Amount)
	if !ok || amount == "0.00" {
		return closingCashLedgerMovementDTO{}, false
	}
	effective, ok := closingSignedText(movement.Effective)
	if !ok {
		return closingCashLedgerMovementDTO{}, false
	}
	// The text of a row is the per-kind rule of the book: the note of an expense, optional because its
	// motive states what the money paid for (061, S3), and the mandatory description of every other kind.
	description, ok := closings.CanonicalMovementText(movement.Kind, movement.Description)
	if !ok || description != movement.Description || movement.ID < 1 ||
		movement.CreatedByAccountID < 1 || !closings.AccountUsername(movement.CreatedByUsername) ||
		!closingCashMovementKind(movement.Kind) ||
		!metricsMovementEffectKindValid(movement.EffectKind) {
		return closingCashLedgerMovementDTO{}, false
	}
	if (movement.Kind == "correccion") != (movement.CorrectsID != nil) ||
		(movement.CorrectsID != nil && *movement.CorrectsID < 1) {
		return closingCashLedgerMovementDTO{}, false
	}
	// The motive of the row is one pair that travels together, names an identity and is stated by an
	// expense only, exactly as the ledger of 061 admits it (S3, S8): a row of any other shape is one this
	// domain did not write, so it is never published as a book.
	if !closings.ValidMotive(movement.Kind, movement.CategoryID, movement.CategoryLabel) {
		return closingCashLedgerMovementDTO{}, false
	}
	cents, ok := closings.Signed(effective).Cents()
	if !ok || cents == 0 {
		return closingCashLedgerMovementDTO{}, false
	}
	into := (movement.EffectKind == "aporte") != (movement.Kind == "correccion")
	if into != (cents > 0) {
		return closingCashLedgerMovementDTO{}, false
	}
	occurred, ok := closingMoment(movement.OccurredAt)
	if !ok {
		return closingCashLedgerMovementDTO{}, false
	}
	// The receipt of the row is the optional fact of a pay-out (S1, S2): it is published as its three
	// metadata keys and never as bytes, and a row that states one of a shape this domain does not write
	// is refused instead of described (S7).
	evidence, ok := closingEvidenceRecord(movement.Kind, movement.Evidence)
	if !ok {
		return closingCashLedgerMovementDTO{}, false
	}
	return closingCashLedgerMovementDTO{ID: movement.ID, Kind: movement.Kind,
		EffectKind: movement.EffectKind, Amount: amount, Effective: effective,
		Description: description, OccurredAt: occurred,
		CreatedByAccountID: movement.CreatedByAccountID,
		CreatedByUsername:  movement.CreatedByUsername, CorrectsID: movement.CorrectsID,
		CategoryID: movement.CategoryID, CategoryLabel: movement.CategoryLabel,
		Evidence: evidence}, true
}

// closingCashMovementKind admits every kind the branch's book publishes: the three the branch records as
// directions of its drawer, the correction that answers one of them and the return a sale document writes
// (S6, S17). The enumeration is stated once and reused, so the book and the card of the same drawer never
// spell the kinds differently; and it is the read's admission, never the write's, because the kinds the
// branch records itself stay the three of `metricsMovementKindValid` -- a return is written by the
// document that states it.
func closingCashMovementKind(kind string) bool { return metricsMovementKindPublished(kind) }

// closingAmountText admits only the canonical two-decimal text this contract publishes.
func closingAmountText(amount closings.Money) (string, bool) {
	canonical, err := closings.ParseAmount(string(amount))
	if err != nil || string(canonical) != string(amount) {
		return "", false
	}
	return string(canonical), true
}

// closingSignedText admits only a canonical signed amount, which is what a derived number always
// is.
func closingSignedText(amount closings.Signed) (string, bool) {
	text := amount.String()
	if text == "" {
		return "", false
	}
	return text, true
}

// closingText admits the free text of this domain: valid UTF-8 without a NUL.
func closingText(value string) bool {
	return utf8.ValidString(value) && !strings.ContainsRune(value, 0)
}

// closingMoment renders one persisted instant as RFC3339 in UTC at the precision the column holds,
// refusing a zero. The seconds are always stated and the fraction is published whenever the instant has
// one, because a truncated instant is a different window: a bound derived from a published `period_start`
// or `cut_at` that dropped the microseconds would describe another half-open interval and count a row
// recorded in the same second on the wrong side of it. The text is re-read before it is published, so a
// moment this contract cannot round-trip is never written.
func closingMoment(moment time.Time) (string, bool) {
	if moment.IsZero() {
		return "", false
	}
	text := moment.UTC().Format(time.RFC3339Nano)
	parsed, err := time.Parse(time.RFC3339Nano, text)
	if err != nil || !parsed.Equal(moment) {
		return "", false
	}
	return text, true
}

// closingOptionalAmountRecord admits one amount the warehouse has not stated yet, which is JSON
// null and never an invented zero.
func closingOptionalAmountRecord(amount *closings.Money) (*string, bool) {
	if amount == nil {
		return nil, true
	}
	text, ok := closingAmountText(*amount)
	if !ok {
		return nil, false
	}
	return &text, true
}

// closingRecord admits only a complete persisted settlement: the identity of the branch, the
// state machine, the money of the period, the drawer and the derived numbers, all of them
// recomputed here, so a stored shape that disagrees with its own facts is never published.
func closingRecord(closing closings.Closing) (closingDTO, error) {
	unavailable := func() (closingDTO, error) { return closingDTO{}, closings.ErrUnavailable }
	if closing.ID < 1 || closing.BranchID < closingsFirstBranch ||
		closing.BranchID > closings.MaxBranchID || closing.BranchName == "" ||
		!closingText(closing.BranchName) || !closing.Status.Valid() ||
		closing.OpenedByAccountID < 1 || !closings.ValidObservation(closing.Observation) {
		return unavailable()
	}
	periodStart, ok := closingMoment(closing.PeriodStart)
	if !ok {
		return unavailable()
	}
	cutAt, ok := closingMoment(closing.CutAt)
	if !ok || closing.CutAt.Before(closing.PeriodStart) {
		return unavailable()
	}
	// Only a closed settlement has a closure instant, and every closed one has it: the database
	// stamps both in the same transition.
	var closedAt *string
	if closing.Status == closings.StatusClosed {
		if closing.ClosedAt == nil {
			return unavailable()
		}
		moment, ok := closingMoment(*closing.ClosedAt)
		if !ok {
			return unavailable()
		}
		closedAt = &moment
	} else if closing.ClosedAt != nil {
		return unavailable()
	}
	// The rate is frozen when the warehouse proposes (S6): a settlement it still holds states
	// none, and every settlement that was ever proposed keeps the rate of its first offer.
	var rate *string
	if closing.CommissionRatePercent != nil {
		canonical, err := closings.ParsePercent(string(*closing.CommissionRatePercent))
		if err != nil || string(canonical) != string(*closing.CommissionRatePercent) {
			return unavailable()
		}
		if closing.Status == closings.StatusOpen {
			return unavailable()
		}
		text := string(canonical)
		rate = &text
	} else if closing.Status != closings.StatusOpen {
		return unavailable()
	}
	amounts := make([]string, 0, 8)
	for _, amount := range []closings.Money{closing.OpeningCash, closing.CashSales,
		closing.CashExpenses, closing.SalesTotal, closing.CommissionAmount,
		closing.TransferTotal, closing.ChequeTotal, closing.ContributedCash} {
		text, ok := closingAmountText(amount)
		if !ok {
			return unavailable()
		}
		amounts = append(amounts, text)
	}
	countedCash, ok := closingOptionalAmountRecord(closing.CountedCash)
	if !ok {
		return unavailable()
	}
	closingCash, ok := closingOptionalAmountRecord(closing.ClosingCash)
	if !ok {
		return unavailable()
	}
	// The base is the amount the commission was computed on: null for an acta recorded before that
	// rule (S6, S8), and -- when the document states it -- the one number the commission beside it must
	// produce with the frozen rate, by the settlement's own single rounding (S3, S5). A document whose
	// base and commission disagree is a shape this read could not have written, so it is never shown to
	// an operator.
	commissionBase, ok := closingOptionalAmountRecord(closing.CommissionBase)
	if !ok {
		return unavailable()
	}
	if closing.CommissionBase != nil && rate != nil {
		settled, err := closings.Commission(*closing.CommissionBase, closings.Percent(*rate))
		if err != nil || settled != closing.CommissionAmount {
			return unavailable()
		}
	}
	// The derived numbers are published as they are computed, and only from the facts that
	// produce them: a stored shape that disagrees is never shown to an operator. The expectation is the
	// drawer's ONE rule over this window -- opening, the cash its sales collected and the signed effect of
	// the movements the branch wrote in it -- and it is judged here by that same rule instead of by a
	// second arithmetic of the net expense (S4, S13). The commission is inside none of these identities
	// (S9).
	effectiveText, ok := closingSignedText(closing.CashEffective)
	if !ok {
		return unavailable()
	}
	expected, err := closings.DrawerExpected(closing.OpeningCash, closing.CashSales,
		closing.CashEffective)
	if err != nil || expected != closing.ExpectedCash {
		return unavailable()
	}
	expectedText, ok := closingSignedText(expected)
	if !ok {
		return unavailable()
	}
	// The movement totals are the terms the acta prints beside its net expense, so they are published only
	// when they produce the effect the same document states: one entry per kind present, in the document's
	// own order, each carrying the direction its kind states and never a zero. The net expense is the
	// `gasto` kind and is already `cash_expenses`, so `every other kind - the expense = the effect` is the
	// identity this whole document rests on (S17).
	effectCents, ok := closing.CashEffective.Cents()
	if !ok {
		return unavailable()
	}
	expenseCents, ok := closings.Signed(closing.CashExpenses).Cents()
	if !ok {
		return unavailable()
	}
	others := int64(0)
	previousRank := -1
	totals := make([]closingMovementTotalDTO, 0, len(closing.CashMovementTotals))
	for _, total := range closing.CashMovementTotals {
		rank, known := closings.CashMovementTotalRank(total.Kind)
		cents, signed := total.Effective.Cents()
		if !known || rank <= previousRank || !signed || cents == 0 ||
			(cents > 0) != (rank == 0) {
			return unavailable()
		}
		text, ok := closingSignedText(total.Effective)
		if !ok {
			return unavailable()
		}
		previousRank = rank
		others += cents
		totals = append(totals, closingMovementTotalDTO{Kind: total.Kind, Effective: text})
	}
	if others-expenseCents != effectCents {
		return unavailable()
	}
	var differenceText, takenText *string
	switch {
	case closing.CountedCash == nil:
		if closing.CashDifference != nil || closing.TakenCash != nil {
			return unavailable()
		}
	default:
		difference, err := closings.CashDifference(*closing.CountedCash, expected)
		if err != nil || closing.CashDifference == nil || difference != *closing.CashDifference {
			return unavailable()
		}
		text, ok := closingSignedText(difference)
		if !ok {
			return unavailable()
		}
		differenceText = &text
		if closing.ClosingCash == nil {
			if closing.TakenCash != nil {
				return unavailable()
			}
			break
		}
		taken, err := closings.TakenCash(*closing.CountedCash, closing.ContributedCash, *closing.ClosingCash)
		if err != nil || closing.TakenCash == nil || taken != *closing.TakenCash {
			return unavailable()
		}
		amount, ok := closingSignedText(taken)
		if !ok {
			return unavailable()
		}
		takenText = &amount
	}
	// The purchase envelope is revalidated with the same discipline as the drawer: its opening, the
	// sums of the purchases of the window and the expectation they produce are recomputed here, so a
	// number can never reach the screen without being rederived from the facts that produce it (S1,
	// S3, S11). The difference is published only against an envelope that was counted, exactly like
	// the cash difference, and its identity is the same arithmetic.
	purchaseFundOpening, ok := closingAmountText(closing.PurchaseFundOpening)
	if !ok {
		return unavailable()
	}
	// The two sums of the window are net figures that keep their sign — a counter-document is stored
	// with negative amounts — so they are published with the same signed validation the expectation
	// and the difference already get, and a window that returned more than it bought is published
	// negative instead of failing closed (S3, S11).
	purchasesTotal, ok := closingSignedText(closings.Signed(closing.PurchasesTotal))
	if !ok {
		return unavailable()
	}
	purchasesCash, ok := closingSignedText(closings.Signed(closing.PurchasesCash))
	if !ok {
		return unavailable()
	}
	purchaseFundExpected, err := closings.PurchaseFundExpected(closing.PurchaseFundOpening,
		closing.PurchaseFundEffective)
	if err != nil || purchaseFundExpected != closing.PurchaseFundExpected {
		return unavailable()
	}
	purchaseFundExpectedText, ok := closingSignedText(purchaseFundExpected)
	if !ok {
		return unavailable()
	}
	purchaseFundCounted, ok := closingOptionalAmountRecord(closing.PurchaseFundCounted)
	if !ok {
		return unavailable()
	}
	purchaseFundCash, ok := closingOptionalAmountRecord(closing.PurchaseFundCash)
	if !ok {
		return unavailable()
	}
	var purchaseFundDifferenceText *string
	if closing.PurchaseFundCounted == nil {
		// An uncounted envelope states no difference: a difference of zero would be a count nobody made.
		if closing.PurchaseFundDifference != nil {
			return unavailable()
		}
	} else {
		difference, err := closings.CashDifference(*closing.PurchaseFundCounted, purchaseFundExpected)
		if err != nil || closing.PurchaseFundDifference == nil ||
			difference != *closing.PurchaseFundDifference {
			return unavailable()
		}
		text, ok := closingSignedText(difference)
		if !ok {
			return unavailable()
		}
		purchaseFundDifferenceText = &text
	}
	lines := make([]closingCountLineDTO, 0, len(closing.CountLines))
	var previous int64
	for _, line := range closing.CountLines {
		record, ok := closingCountLineRecord(line, previous)
		if !ok {
			return unavailable()
		}
		previous = line.VariantID
		lines = append(lines, record)
	}
	// The material sheet is revalidated with the same discipline: the key every kind names, the unit of
	// that kind, and the difference and the delivery recomputed from the expected and the counted
	// quantity, so a number can never reach the screen without being rederived from its facts (S7,
	// S8, S9). The rows are published in the order the store reads them: the used lines by model and
	// then the scrap ones by material id.
	sheet := make([]closingMaterialLineDTO, 0, len(closing.MaterialLines))
	for index, line := range closing.MaterialLines {
		var previousLine *closings.MaterialLine
		if index > 0 {
			previousLine = &closing.MaterialLines[index-1]
		}
		record, ok := closingMaterialLineRecord(line, previousLine)
		if !ok {
			return unavailable()
		}
		sheet = append(sheet, record)
	}
	rounds := make([]closingRoundDTO, 0, len(closing.Rounds))
	for index, round := range closing.Rounds {
		record, ok := closingRoundRecord(round, index+1)
		if !ok {
			return unavailable()
		}
		rounds = append(rounds, record)
	}
	// The expenses of the document are the ledger of its own branch, in the order the branch
	// recorded them: another branch's expense is never published in this settlement.
	expenses := make([]closingActaExpenseDTO, 0, len(closing.Expenses))
	for _, expense := range closing.Expenses {
		record, err := closingActaExpenseRecord(expense)
		if err != nil || expense.BranchID != closing.BranchID ||
			(len(expenses) > 0 && expenses[len(expenses)-1].ID >= record.ID) {
			return unavailable()
		}
		expenses = append(expenses, record)
	}
	// The corrections of the document are the ones the branch accepted, oldest first, plus the one that
	// is still waiting for its decision. An accepted correction publishes the deltas it applied, so a
	// corrected number is legible as the result of a correction; the pending one publishes its reason,
	// its payload and its status, because that is what the branch has to answer and no other route
	// lists it (S16). A rejected correction applied nothing and is never published, and only a closed
	// settlement is corrected at all (LC012).
	corrections := make([]closingCorrectionDTO, 0, len(closing.Corrections))
	var previousCorrection int64
	pendingCorrection := false
	for _, correction := range closing.Corrections {
		if correction.ClosingID != closing.ID || correction.ID <= previousCorrection ||
			closing.Status != closings.StatusClosed {
			return unavailable()
		}
		switch correction.Status {
		case closings.CorrectionProposed:
			// One correction waits at a time (034), and it is always the newest one: a decided
			// correction is final, so a pending one never precedes an accepted one.
			if pendingCorrection {
				return unavailable()
			}
			pendingCorrection = true
		case closings.CorrectionAccepted:
			if pendingCorrection {
				return unavailable()
			}
		default:
			return unavailable()
		}
		record, err := closingCorrectionRecord(correction)
		if err != nil {
			return unavailable()
		}
		previousCorrection = correction.ID
		corrections = append(corrections, record)
	}
	return closingDTO{
		ID: closing.ID, BranchLocationID: closing.BranchID, BranchName: closing.BranchName,
		Status: string(closing.Status), PeriodStart: periodStart, CutAt: cutAt, ClosedAt: closedAt,
		CommissionRatePercent: rate, OpeningCash: amounts[0], CashSales: amounts[1],
		CashExpenses: amounts[2], CashEffective: effectiveText, ExpectedCash: expectedText,
		CountedCash:    countedCash,
		CashDifference: differenceText, ContributedCash: amounts[7], ClosingCash: closingCash,
		TakenCash: takenText, SalesTotal: amounts[3], CommissionBase: commissionBase,
		CommissionAmount: amounts[4],
		TransferTotal:    amounts[5], ChequeTotal: amounts[6],
		Observation: closing.Observation, OpenedByAccountID: closing.OpenedByAccountID,
		PurchaseFundOpening: purchaseFundOpening, PurchasesTotal: purchasesTotal,
		PurchasesCash: purchasesCash, PurchaseFundExpected: purchaseFundExpectedText,
		PurchaseFundCounted: purchaseFundCounted, PurchaseFundDifference: purchaseFundDifferenceText,
		PurchaseFundCash: purchaseFundCash,
		CountLines:       lines, MaterialLines: sheet, Rounds: rounds, Expenses: expenses,
		CashMovementTotals: totals, Corrections: corrections,
	}, nil
}

// closingMaterialLineRecord admits one line of the material sheet: the key its kind names, the unit
// that kind is counted in, the expected quantity of the opening, the counted one or null while the
// line is pending, and -- only against a counted line -- the difference and the delivery, both
// recomputed here from the same arithmetic the store derived them with. It also admits the order the
// sheet is published in, so a line that came back in another order is never described.
func closingMaterialLineRecord(line closings.MaterialLine, previous *closings.MaterialLine) (closingMaterialLineDTO, bool) {
	if !line.Kind.Valid() || line.Unit != line.Kind.Unit() || len(line.Expected) == 0 {
		return closingMaterialLineDTO{}, false
	}
	expected, err := closings.ParseQuantity(line.Kind, string(line.Expected))
	if err != nil || expected != line.Expected {
		return closingMaterialLineDTO{}, false
	}
	record := closingMaterialLineDTO{Kind: string(line.Kind), Unit: line.Unit,
		Expected: string(expected)}
	switch line.Kind {
	case closings.MaterialKindUsed:
		if line.Model == nil || line.MaterialID != nil || line.Material != nil ||
			!closings.ValidMaterialModel(*line.Model) {
			return closingMaterialLineDTO{}, false
		}
		model := *line.Model
		record.Model = &model
	case closings.MaterialKindScrap:
		if line.Model != nil || line.MaterialID == nil || line.Material == nil ||
			*line.MaterialID < 1 || *line.MaterialID > closings.MaxMaterialID ||
			*line.Material == "" || !closingText(*line.Material) {
			return closingMaterialLineDTO{}, false
		}
		materialID, name := *line.MaterialID, *line.Material
		record.MaterialID, record.Material = &materialID, &name
	}
	// The order is the sheet's own: the used lines first and by model, then the scrap ones by material id.
	if previous != nil {
		switch {
		case line.Kind != previous.Kind:
			if previous.Kind != closings.MaterialKindUsed || line.Kind != closings.MaterialKindScrap {
				return closingMaterialLineDTO{}, false
			}
		case line.Kind == closings.MaterialKindUsed:
			if record.Model == nil || previous.Model == nil || *record.Model <= *previous.Model {
				return closingMaterialLineDTO{}, false
			}
		default:
			if record.MaterialID == nil || previous.MaterialID == nil ||
				*record.MaterialID <= *previous.MaterialID {
				return closingMaterialLineDTO{}, false
			}
		}
	}
	if line.Counted != nil {
		counted, err := closings.ParseQuantity(line.Kind, string(*line.Counted))
		if err != nil || counted != *line.Counted {
			return closingMaterialLineDTO{}, false
		}
		text := string(counted)
		record.Counted = &text
	}
	difference, err := closings.MaterialDifference(line.Counted, expected, line.Kind)
	if err != nil || (difference == nil) != (line.Difference == nil) ||
		(difference != nil && *difference != *line.Difference) {
		return closingMaterialLineDTO{}, false
	}
	delivered, ok := closingDelivered(line)
	if !ok {
		return closingMaterialLineDTO{}, false
	}
	record.Delivered = delivered
	if difference != nil {
		text := difference.String()
		record.Difference = &text
	}
	return record, true
}

// closingDelivered recomputes the quantity that goes to the warehouse at the closure: everything that
// was counted, because the previous closure took everything and nothing is left behind (S9). It is
// derived on read and never stored, so a delivery that disagrees with the count is a shape this
// domain never wrote and is never published.
func closingDelivered(line closings.MaterialLine) (*string, bool) {
	delivered := closings.MaterialDelivery(line.Counted)
	if delivered == nil {
		return nil, line.Delivered == nil
	}
	quantity, err := closings.ParseQuantity(line.Kind, string(*delivered))
	if err != nil || quantity != *delivered || line.Delivered == nil || *line.Delivered != quantity {
		return nil, false
	}
	text := string(quantity)
	return &text, true
}

// closingCountLineRecord admits one line of the count sheet: the catalogue identity of its variant,
// the snapshot the database took at the cut and the counted quantity, which is null exactly while the
// variant is pending. The identity is revalidated by the rule of its own kind -- a battery with its
// brand, model, canonical capacity and polarity, a product with its name and the detail the catalogue
// composes -- so the gates are those of the catalogue and neither kind is published with the shape of
// the other (S3).
func closingCountLineRecord(line closings.CountLine, previous int64) (closingCountLineDTO, bool) {
	identity := line.Identity
	if line.VariantID < 1 || line.VariantID <= previous || line.CatalogEntryID < 1 ||
		int64(identity.VariantID) != line.VariantID ||
		line.ExpectedQuantity < 0 || line.ExpectedQuantity > closings.MaxCounted ||
		(line.CountedQuantity != nil &&
			(*line.CountedQuantity < 0 || *line.CountedQuantity > closings.MaxCounted)) ||
		line.HeldInCaseQuantity < 0 || line.HeldInCaseQuantity > closings.MaxCounted ||
		identity.Valid() != nil {
		return closingCountLineDTO{}, false
	}
	record := closingCountLineDTO{VariantID: line.VariantID, CatalogEntryID: line.CatalogEntryID,
		ExpectedQuantity: line.ExpectedQuantity, CountedQuantity: line.CountedQuantity,
		HeldInCaseQuantity: line.HeldInCaseQuantity}
	if identity.Battery == nil {
		// A product line states its name and the detail of its typed fields, and no battery attribute.
		name, detail := identity.Name, identity.Detail
		record.Name, record.Detail = &name, &detail
		return record, true
	}
	capacity, err := catalog.ParseDecimal(identity.Battery.Capacity)
	if err != nil {
		return closingCountLineDTO{}, false
	}
	brand, model, polarity := identity.Battery.Brand, identity.Battery.Model, identity.Battery.Polarity
	published := string(capacity)
	record.Brand, record.Model, record.Capacity, record.Polarity = &brand, &model, &published, &polarity
	return record, true
}

// closingRoundRecord admits one persisted round: its number is the database's own sequence, a
// decided round states who decided it and when, and the offer it carries is revalidated whole, so
// the branch is always shown exactly the numbers it answered.
func closingRoundRecord(round closings.Round, want int) (closingRoundDTO, bool) {
	if round.ID < 1 || round.Round != want || round.ProposedByAccountID < 1 {
		return closingRoundDTO{}, false
	}
	proposedAt, ok := closingMoment(round.ProposedAt)
	if !ok {
		return closingRoundDTO{}, false
	}
	offer, ok := closingOfferRecord(round.Payload)
	if !ok {
		return closingRoundDTO{}, false
	}
	decision := string(round.Decision)
	switch round.Decision {
	case closings.DecisionPending:
		if round.DecidedByAccountID != nil || round.DecidedAt != nil || round.DecisionReason != "" {
			return closingRoundDTO{}, false
		}
		return closingRoundDTO{ID: round.ID, Round: round.Round, Offer: offer,
			ProposedByAccountID: round.ProposedByAccountID, ProposedAt: proposedAt,
			Decision: decision}, true
	case closings.DecisionRejected:
		// The motive of a rejection is mandatory (S14) and is published as it was persisted.
		if _, ok := closings.CanonicalReason(round.DecisionReason); !ok {
			return closingRoundDTO{}, false
		}
	case closings.DecisionAccepted:
		if round.DecisionReason != "" {
			return closingRoundDTO{}, false
		}
	default:
		return closingRoundDTO{}, false
	}
	if round.DecidedByAccountID == nil || *round.DecidedByAccountID < 1 || round.DecidedAt == nil {
		return closingRoundDTO{}, false
	}
	decidedAt, ok := closingMoment(*round.DecidedAt)
	if !ok {
		return closingRoundDTO{}, false
	}
	decidedBy := *round.DecidedByAccountID
	return closingRoundDTO{ID: round.ID, Round: round.Round, Offer: offer,
		ProposedByAccountID: round.ProposedByAccountID, ProposedAt: proposedAt,
		Decision: decision, DecisionReason: round.DecisionReason,
		DecidedByAccountID: &decidedBy, DecidedAt: &decidedAt}, true
}

// closingOfferRecord admits one stored offer: the period, the collection by payment method, the
// reported commission, the drawer and the counted sheet. The commission is revalidated as the
// frozen rate over that offer's own total, rounded once (S6, S20), so a history entry that does
// not add up is never published.
func closingOfferRecord(payload closings.ProposalPayload) (closingOfferDTO, bool) {
	periodStart, ok := closingMoment(payload.PeriodStart)
	if !ok {
		return closingOfferDTO{}, false
	}
	cutAt, ok := closingMoment(payload.CutAt)
	if !ok || payload.CutAt.Before(payload.PeriodStart) {
		return closingOfferDTO{}, false
	}
	rate, err := closings.ParsePercent(string(payload.CommissionRatePercent))
	if err != nil || string(rate) != string(payload.CommissionRatePercent) {
		return closingOfferDTO{}, false
	}
	// The commission is the frozen rate over the base the offer states: the batteries of the period
	// when the offer records them (S1-S5), and the whole sale for an offer stored before this rule,
	// which was computed that way and is never rewritten (S6, S8).
	base := payload.SalesTotal
	if payload.CommissionBase != nil {
		base = *payload.CommissionBase
	}
	commission, err := closings.Commission(base, rate)
	if err != nil || commission != payload.CommissionAmount {
		return closingOfferDTO{}, false
	}
	amounts := make([]string, 0, 5)
	for _, amount := range []closings.Money{payload.SalesTotal, payload.CommissionAmount,
		payload.CashSales, payload.CashExpenses, payload.TransferTotal} {
		text, ok := closingAmountText(amount)
		if !ok {
			return closingOfferDTO{}, false
		}
		amounts = append(amounts, text)
	}
	chequeTotal, ok := closingAmountText(payload.ChequeTotal)
	if !ok {
		return closingOfferDTO{}, false
	}
	contributed, ok := closingAmountText(payload.ContributedCash)
	if !ok {
		return closingOfferDTO{}, false
	}
	countedCash, ok := closingOptionalAmountRecord(payload.CountedCash)
	if !ok {
		return closingOfferDTO{}, false
	}
	closingCash, ok := closingOptionalAmountRecord(payload.ClosingCash)
	// An offer is only made for a counted drawer, so both sides of it are stated.
	if !ok || countedCash == nil || closingCash == nil {
		return closingOfferDTO{}, false
	}
	// The purchase envelope of the offer is optional: an offer made before the warehouse stated it
	// carries neither amount, and one that states the counted amount does not have to state what it
	// leaves behind. Both are revalidated as the canonical money of this contract (S1, S5).
	purchaseCounted, ok := closingOptionalAmountRecord(payload.PurchaseFundCounted)
	if !ok {
		return closingOfferDTO{}, false
	}
	purchaseCash, ok := closingOptionalAmountRecord(payload.PurchaseFundCash)
	if !ok {
		return closingOfferDTO{}, false
	}
	if payload.Observation != "" && !closings.ValidObservation(payload.Observation) {
		return closingOfferDTO{}, false
	}
	lines := make([]closingOfferLineDTO, 0, len(payload.CountLines))
	var previous int64
	for _, line := range payload.CountLines {
		if line.VariantID < 1 || line.VariantID <= previous ||
			line.ExpectedQuantity < 0 || line.ExpectedQuantity > closings.MaxCounted ||
			line.CountedQuantity < 0 || line.CountedQuantity > closings.MaxCounted {
			return closingOfferDTO{}, false
		}
		previous = line.VariantID
		lines = append(lines, closingOfferLineDTO{VariantID: line.VariantID,
			ExpectedQuantity: line.ExpectedQuantity, CountedQuantity: line.CountedQuantity})
	}
	commissionBase, ok := closingOptionalAmountRecord(payload.CommissionBase)
	if !ok {
		return closingOfferDTO{}, false
	}
	return closingOfferDTO{PeriodStart: periodStart, CutAt: cutAt, SalesTotal: amounts[0],
		CommissionBase: commissionBase, CommissionRatePercent: string(rate),
		CommissionAmount: amounts[1], CashSales: amounts[2],
		CashExpenses: amounts[3], TransferTotal: amounts[4], ChequeTotal: chequeTotal,
		CountedCash: countedCash, ContributedCash: contributed, ClosingCash: closingCash,
		PurchaseFundCounted: purchaseCounted, PurchaseFundCash: purchaseCash,
		Observation: payload.Observation, CountLines: lines}, true
}

// closingCorrectionRecord admits one persisted correction: its state and the answer that state
// implies, the reason the warehouse stated, the payload it offered as it was stored, and the deltas
// the acceptance journalled. A shape this domain never wrote is never published, so the surface can
// always show which correction produced which number (S16).
func closingCorrectionRecord(correction closings.Correction) (closingCorrectionDTO, error) {
	unavailable := func() (closingCorrectionDTO, error) {
		return closingCorrectionDTO{}, closings.ErrUnavailable
	}
	if correction.ID < 1 || correction.ClosingID < 1 || !correction.Status.Valid() ||
		correction.ProposedByAccountID < 1 {
		return unavailable()
	}
	reason, ok := closings.CanonicalReason(correction.Reason)
	if !ok || reason != correction.Reason {
		return unavailable()
	}
	payload, ok := closingCorrectionPayloadRecord(correction.Payload)
	if !ok {
		return unavailable()
	}
	proposedAt, ok := closingMoment(correction.ProposedAt)
	if !ok {
		return unavailable()
	}
	// A correction is decided once, and only with the state the database stores: a pending one has
	// no answer at all, an acceptance carries no motive of its own and a rejection always states
	// the one the branch wrote (S16).
	var decidedBy *int64
	var decidedAt *string
	switch correction.Status {
	case closings.CorrectionProposed:
		if correction.DecidedByAccountID != nil || correction.DecidedAt != nil ||
			correction.DecisionReason != "" {
			return unavailable()
		}
	case closings.CorrectionRejected:
		motive, ok := closings.CanonicalReason(correction.DecisionReason)
		if !ok || motive != correction.DecisionReason {
			return unavailable()
		}
	case closings.CorrectionAccepted:
		if correction.DecisionReason != "" {
			return unavailable()
		}
	}
	if correction.Status != closings.CorrectionProposed {
		if correction.DecidedByAccountID == nil || *correction.DecidedByAccountID < 1 ||
			correction.DecidedAt == nil {
			return unavailable()
		}
		moment, ok := closingMoment(*correction.DecidedAt)
		if !ok {
			return unavailable()
		}
		by := *correction.DecidedByAccountID
		decidedBy, decidedAt = &by, &moment
	}
	// A delta exists because the branch accepted its own correction and for no other reason (LC023),
	// so a correction it has not accepted journals nothing.
	if correction.Status != closings.CorrectionAccepted && len(correction.Effects) > 0 {
		return unavailable()
	}
	effects := make([]closingCorrectionEffectDTO, 0, len(correction.Effects))
	for _, effect := range correction.Effects {
		record, ok := closingCorrectionEffectRecord(effect)
		if !ok {
			return unavailable()
		}
		effects = append(effects, record)
	}
	return closingCorrectionDTO{ID: correction.ID, ClosingID: correction.ClosingID,
		Status: string(correction.Status), Reason: reason, Payload: payload,
		ProposedByAccountID: correction.ProposedByAccountID, ProposedAt: proposedAt,
		DecidedByAccountID: decidedBy, DecidedAt: decidedAt,
		DecisionReason: correction.DecisionReason, Effects: effects}, nil
}

// closingCorrectionPayloadRecord admits the payload of one correction: at least one of the five
// values it can state, the counted sheet one line per variant, the corrected material sheet in the
// sheet's own line shape and order, and every amount the canonical money of this vertical. An absent
// value is published as absent, because a correction never restates a number it does not touch. The
// sheets of a correction have no line bound of their own either: every line they name must be one the
// closed settlement carries -- a variant it never counted and a material key its sheet does not carry
// are refused by the correction's own payload guard (036, 078) -- so the settlement's own sheets are
// what bound them.
func closingCorrectionPayloadRecord(payload closings.CorrectionOffer) (closingCorrectionPayloadDTO, bool) {
	if !payload.Stated() {
		return closingCorrectionPayloadDTO{}, false
	}
	record := closingCorrectionPayloadDTO{
		CountedQuantities:  make([]closingCorrectionLineDTO, 0, len(payload.CountedQuantities)),
		MaterialQuantities: make([]closingCorrectionMaterialLineDTO, 0, len(payload.MaterialQuantities))}
	variants := make(map[int64]bool, len(payload.CountedQuantities))
	for _, line := range payload.CountedQuantities {
		if line.VariantID < 1 || line.VariantID > math.MaxInt32 || variants[line.VariantID] ||
			line.Quantity < 0 || line.Quantity > closings.MaxCounted {
			return closingCorrectionPayloadDTO{}, false
		}
		variants[line.VariantID] = true
		record.CountedQuantities = append(record.CountedQuantities,
			closingCorrectionLineDTO{VariantID: line.VariantID, CountedQuantity: line.Quantity})
	}
	// The corrected material sheet is canonical in the sheet's own order -- the used lines by model and
	// then the scrap ones by material id, one line per key -- and every line is revalidated in the same
	// loop: the key its kind names and the canonical quantity of that unit, so a stored list this
	// domain never wrote is never described (S2).
	materialKeys := make(map[string]bool, len(payload.MaterialQuantities))
	for index, line := range payload.MaterialQuantities {
		key := string(line.Kind) + "/" + line.Model + strconv.FormatInt(line.MaterialID, 10)
		if materialKeys[key] {
			return closingCorrectionPayloadDTO{}, false
		}
		materialKeys[key] = true
		if index > 0 {
			previous := payload.MaterialQuantities[index-1]
			ordered := line.Kind == closings.MaterialKindScrap &&
				(previous.Kind != closings.MaterialKindScrap || line.MaterialID > previous.MaterialID)
			if line.Kind == closings.MaterialKindUsed {
				ordered = previous.Kind != closings.MaterialKindScrap && line.Model > previous.Model
			}
			if !ordered {
				return closingCorrectionPayloadDTO{}, false
			}
		}
		quantity, err := closings.ParseQuantity(line.Kind, string(line.Quantity))
		if err != nil || quantity != line.Quantity || !line.Kind.Valid() {
			return closingCorrectionPayloadDTO{}, false
		}
		entry := closingCorrectionMaterialLineDTO{Kind: string(line.Kind), CountedQuantity: string(quantity)}
		switch line.Kind {
		case closings.MaterialKindUsed:
			if line.MaterialID != 0 || !closings.ValidMaterialModel(line.Model) {
				return closingCorrectionPayloadDTO{}, false
			}
			model := line.Model
			entry.Model = &model
		case closings.MaterialKindScrap:
			if line.Model != "" || line.MaterialID < 1 || line.MaterialID > closings.MaxMaterialID {
				return closingCorrectionPayloadDTO{}, false
			}
			material := line.MaterialID
			entry.MaterialID = &material
		}
		record.MaterialQuantities = append(record.MaterialQuantities, entry)
	}
	for _, field := range []struct {
		amount *closings.Money
		into   *string
	}{{payload.CountedCash, &record.CountedCash},
		{payload.CommissionAmount, &record.CommissionAmount},
		{payload.ClosingCash, &record.ClosingCash}} {
		text, ok := closingOptionalAmountRecord(field.amount)
		if !ok {
			return closingCorrectionPayloadDTO{}, false
		}
		if text != nil {
			*field.into = *text
		}
	}
	return record, true
}

// closingCorrectionEffectRecord admits one delta an accepted correction applied. The unit is the
// kind's: a stock effect carries its variant and a non-zero whole quantity and no amount, money
// carries a non-zero signed amount and no key at all, and a material effect carries the unit of the
// sheet, the one key that unit names and the signed quantity of that unit -- never zero, and with the
// stock integer and the amount at null -- so an effect is never read as the wrong unit (036, 040, S3).
func closingCorrectionEffectRecord(effect closings.CorrectionEffect) (closingCorrectionEffectDTO, bool) {
	noMaterial := effect.MaterialKind == nil && effect.Model == nil &&
		effect.MaterialID == nil && effect.MaterialQuantityDelta == nil
	switch effect.Kind {
	case closings.CorrectionKindStock:
		if effect.VariantID == nil || *effect.VariantID < 1 || *effect.VariantID > math.MaxInt32 ||
			effect.QuantityDelta == nil || *effect.QuantityDelta == 0 ||
			*effect.QuantityDelta > closings.MaxCounted || *effect.QuantityDelta < -closings.MaxCounted ||
			effect.AmountDelta != nil || !noMaterial {
			return closingCorrectionEffectDTO{}, false
		}
		variant, quantity := *effect.VariantID, *effect.QuantityDelta
		return closingCorrectionEffectDTO{Kind: effect.Kind, VariantID: &variant,
			QuantityDelta: &quantity}, true
	case closings.CorrectionKindCountedCash, closings.CorrectionKindCommission, closings.CorrectionKindFund:
		if effect.VariantID != nil || effect.QuantityDelta != nil || effect.AmountDelta == nil ||
			!noMaterial {
			return closingCorrectionEffectDTO{}, false
		}
		amount, ok := closingSignedText(*effect.AmountDelta)
		if !ok || amount == "0.00" {
			return closingCorrectionEffectDTO{}, false
		}
		return closingCorrectionEffectDTO{Kind: effect.Kind, AmountDelta: &amount}, true
	case closings.CorrectionKindMaterials:
		if effect.VariantID != nil || effect.QuantityDelta != nil || effect.AmountDelta != nil ||
			effect.MaterialKind == nil || !effect.MaterialKind.Valid() ||
			effect.MaterialQuantityDelta == nil {
			return closingCorrectionEffectDTO{}, false
		}
		delta, err := closings.ParseSignedQuantity(*effect.MaterialKind,
			string(*effect.MaterialQuantityDelta))
		if err != nil || delta != *effect.MaterialQuantityDelta {
			return closingCorrectionEffectDTO{}, false
		}
		unit, difference := string(*effect.MaterialKind), string(delta)
		record := closingCorrectionEffectDTO{Kind: effect.Kind, MaterialKind: &unit,
			MaterialQuantityDelta: &difference}
		switch *effect.MaterialKind {
		case closings.MaterialKindUsed:
			if effect.Model == nil || effect.MaterialID != nil || !closings.ValidMaterialModel(*effect.Model) {
				return closingCorrectionEffectDTO{}, false
			}
			model := *effect.Model
			record.Model = &model
		case closings.MaterialKindScrap:
			if effect.Model != nil || effect.MaterialID == nil || *effect.MaterialID < 1 ||
				*effect.MaterialID > closings.MaxMaterialID {
				return closingCorrectionEffectDTO{}, false
			}
			material := *effect.MaterialID
			record.MaterialID = &material
		}
		return record, true
	}
	return closingCorrectionEffectDTO{}, false
}

// closingPageDTO is one newest-first page of one branch's settlements plus the total of that
// branch. Every row is the same document projection the single read publishes, so a history row
// and the settlement it summarises can never disagree; the count sheet and the rounds belong to
// the single read and are not unfolded here.
type closingPageDTO struct {
	Page          int          `json:"page"`
	PageSize      int          `json:"page_size"`
	TotalClosings int64        `json:"total_closings"`
	Closings      []closingDTO `json:"closings"`
}

// closingBoardRowDTO is one row of the warehouse board (S12): the identity, branch and period of
// one settlement, its count differences and the cash difference its document reports. The fields
// keep the exact shapes and serialization of closingDTO -- the instants as RFC3339 text at the
// precision the column holds, closed_at null until the closure and cash_difference null while
// the drawer is uncounted.
type closingBoardRowDTO struct {
	ID               int64   `json:"id"`
	BranchLocationID int64   `json:"branch_location_id"`
	BranchName       string  `json:"branch_name"`
	Status           string  `json:"status"`
	PeriodStart      string  `json:"period_start"`
	CutAt            string  `json:"cut_at"`
	ClosedAt         *string `json:"closed_at"`
	CountDifferences int64   `json:"count_differences"`
	CashDifference   *string `json:"cash_difference"`
}

// closingBoardDTO is one newest-first page of the warehouse board plus the total of every
// settlement it lists, independent of the requested page.
type closingBoardDTO struct {
	Page          int                  `json:"page"`
	PageSize      int                  `json:"page_size"`
	TotalClosings int64                `json:"total_closings"`
	Closings      []closingBoardRowDTO `json:"closings"`
}

// closingBoardQuery is the warehouse board query: the page contract of every history plus the
// optional status filter.
type closingBoardQuery struct {
	Page     int
	PageSize int
	Status   *closings.Status
}

// closingHistoryQuery is the history query: the branch to read plus the page contract of every
// history of this installation.
type closingHistoryQuery struct {
	BranchID int64
	Page     int
	PageSize int
}

// closingListPageSizes admits exactly the frozen page sizes of the history.
func closingListPageSize(size int64) bool {
	return size == 10 || size == closingDefaultPageSize || size == 50
}

const (
	// closingDefaultPageSize is the page size of every history of this installation.
	closingDefaultPageSize = 25
	// closingMaxPage is the bound of the page parameter, exactly like the other histories.
	closingMaxPage = 1_000_000
)

// closingListQueryValues splits a query string once per parameter, so repeated keys, empty
// sections, missing separators, empty values and malformed escapes are rejections, never
// defaults.
func closingListQueryValues(raw string) (map[string]string, error) {
	values := make(map[string]string)
	if raw == "" {
		return values, nil
	}
	if len(raw) > 4096 {
		return nil, closings.ErrInvalid
	}
	for _, part := range strings.Split(raw, "&") {
		key, value, ok := strings.Cut(part, "=")
		if !ok || key == "" || value == "" {
			return nil, closings.ErrInvalid
		}
		if _, exists := values[key]; exists {
			return nil, closings.ErrInvalid
		}
		// The numeric parameters of this contract are the raw spelling: a decoded alias of a
		// digit is still not a page number.
		if decoded, err := url.QueryUnescape(value); err != nil ||
			!utf8.ValidString(decoded) || strings.ContainsRune(decoded, 0) {
			return nil, closings.ErrInvalid
		}
		values[key] = value
	}
	return values, nil
}

// closingListQuery reads the history query: the branch, the page and the page size, each exactly
// once and each in its canonical spelling. Order is irrelevant; duplicates, empty values,
// unknown keys, a bare separator and encoding aliases are rejections, never defaults.
// closingBoardQueryOf reads the warehouse board query: the page and the page size are each
// optional, each at most once and each in its canonical spelling, and status is optional and one
// of the four states of the vertical. Unknown keys, duplicates, empty values, malformed escapes,
// encoding aliases and values outside the contract are rejections, never defaults.
func closingBoardQueryOf(raw string) (closingBoardQuery, error) {
	query := closingBoardQuery{Page: 1, PageSize: closingDefaultPageSize}
	values, err := closingListQueryValues(raw)
	if err != nil {
		return query, closings.ErrInvalid
	}
	for key, value := range values {
		switch key {
		case "page":
			page, err := closingPathID(value, closingMaxPage)
			if err != nil {
				return query, closings.ErrInvalid
			}
			query.Page = int(page)
		case "page_size":
			size, err := closingPathID(value, 50)
			if err != nil || !closingListPageSize(size) {
				return query, closings.ErrInvalid
			}
			query.PageSize = int(size)
		case "status":
			status := closings.Status(value)
			if !status.Valid() {
				return query, closings.ErrInvalid
			}
			query.Status = &status
		default:
			return query, closings.ErrInvalid
		}
	}
	if query.Page < 1 || query.Page > closingMaxPage {
		return closingBoardQuery{}, closings.ErrInvalid
	}
	return query, nil
}

// closingBoardPageRecord admits only a complete board page: the frozen page contract, the total
// shapes of its rows and the newest-first order the store promises. The row validations are the
// document's own for the fields both publish, so a board row and its settlement cannot disagree.
func closingBoardPageRecord(page closings.BoardPage) (closingBoardDTO, error) {
	unavailable := func() (closingBoardDTO, error) { return closingBoardDTO{}, closings.ErrUnavailable }
	if page.Page < 1 || page.Page > closingMaxPage || page.TotalClosings < 0 ||
		!closingListPageSize(int64(page.PageSize)) || len(page.Closings) > page.PageSize ||
		(len(page.Closings) > 0 &&
			int64(page.Page-1)*int64(page.PageSize)+int64(len(page.Closings)) > page.TotalClosings) {
		return unavailable()
	}
	rows := make([]closingBoardRowDTO, 0, len(page.Closings))
	for index, row := range page.Closings {
		if row.ID < 1 || row.BranchID < closingsFirstBranch || row.BranchID > closings.MaxBranchID ||
			row.BranchName == "" || !closingText(row.BranchName) || !row.Status.Valid() ||
			row.CountDifferences < 0 {
			return unavailable()
		}
		periodStart, ok := closingMoment(row.PeriodStart)
		if !ok {
			return unavailable()
		}
		cutAt, ok := closingMoment(row.CutAt)
		if !ok || row.CutAt.Before(row.PeriodStart) {
			return unavailable()
		}
		var closedAt *string
		if row.Status == closings.StatusClosed {
			if row.ClosedAt == nil {
				return unavailable()
			}
			moment, ok := closingMoment(*row.ClosedAt)
			if !ok {
				return unavailable()
			}
			closedAt = &moment
		} else if row.ClosedAt != nil {
			return unavailable()
		}
		var difference *string
		if row.CashDifference != nil {
			text, ok := closingSignedText(*row.CashDifference)
			if !ok {
				return unavailable()
			}
			difference = &text
		} else if row.Status == closings.StatusClosed {
			return unavailable()
		}
		if index > 0 {
			previous := page.Closings[index-1]
			if previous.CutAt.Before(row.CutAt) ||
				(previous.CutAt.Equal(row.CutAt) && previous.ID <= row.ID) {
				return unavailable()
			}
		}
		rows = append(rows, closingBoardRowDTO{ID: row.ID, BranchLocationID: row.BranchID,
			BranchName: row.BranchName, Status: string(row.Status), PeriodStart: periodStart,
			CutAt: cutAt, ClosedAt: closedAt, CountDifferences: row.CountDifferences,
			CashDifference: difference})
	}
	return closingBoardDTO{Page: page.Page, PageSize: page.PageSize,
		TotalClosings: page.TotalClosings, Closings: rows}, nil
}

func closingHistoryQueryOf(raw string) (closingHistoryQuery, error) {
	query := closingHistoryQuery{Page: 1, PageSize: closingDefaultPageSize}
	values, err := closingListQueryValues(raw)
	if err != nil {
		return query, closings.ErrInvalid
	}
	for key, value := range values {
		switch key {
		case "branch_location_id":
			branch, err := closingPathID(value, closings.MaxBranchID)
			if err != nil || branch < closingsFirstBranch {
				return query, closings.ErrInvalid
			}
			query.BranchID = branch
		case "page":
			page, err := closingPathID(value, closingMaxPage)
			if err != nil {
				return query, closings.ErrInvalid
			}
			query.Page = int(page)
		case "page_size":
			size, err := closingPathID(value, 50)
			if err != nil || !closingListPageSize(size) {
				return query, closings.ErrInvalid
			}
			query.PageSize = int(size)
		default:
			return query, closings.ErrInvalid
		}
	}
	// The branch is mandatory: this read is one branch's own history and never a listing of
	// every branch at once.
	if query.BranchID == 0 || query.Page < 1 || query.Page > closingMaxPage {
		return closingHistoryQuery{}, closings.ErrInvalid
	}
	return query, nil
}

// closingPageRecord admits only a complete history page: shape, the page inside the reported
// total and the newest-first order the store promises. Rows are projected exactly like the
// single read, so nothing here is a second description of a settlement.
func closingPageRecord(page closings.Page) (closingPageDTO, error) {
	unavailable := func() (closingPageDTO, error) { return closingPageDTO{}, closings.ErrUnavailable }
	if page.Page < 1 || page.Page > closingMaxPage || page.TotalClosings < 0 ||
		!closingListPageSize(int64(page.PageSize)) || len(page.Closings) > page.PageSize ||
		// A page beyond the last one is legitimately empty; a page with rows must still fit
		// inside the reported total.
		(len(page.Closings) > 0 &&
			int64(page.Page-1)*int64(page.PageSize)+int64(len(page.Closings)) > page.TotalClosings) {
		return unavailable()
	}
	rows := make([]closingDTO, 0, len(page.Closings))
	for index, closing := range page.Closings {
		record, err := closingRecord(closing)
		if err != nil {
			return unavailable()
		}
		// The rows are newest first and never repeat a settlement.
		if index > 0 {
			previous := page.Closings[index-1]
			if previous.CutAt.Before(closing.CutAt) ||
				(previous.CutAt.Equal(closing.CutAt) && previous.ID <= closing.ID) {
				return unavailable()
			}
		}
		rows = append(rows, record)
	}
	return closingPageDTO{Page: page.Page, PageSize: page.PageSize,
		TotalClosings: page.TotalClosings, Closings: rows}, nil
}

// closingBranchHistoryQuery is the branch tray's history query: the branch is mandatory, the page
// contract admits exactly 25, 50 and 100 rows, the status admits the four real states plus the
// pending correction marker, and the search is the canonical decoded free text.
type closingBranchHistoryQuery struct {
	BranchID int64
	Page     int
	PageSize int
	Status   string
	Search   string
}

// closingBranchHistoryMaxSearch is the free-text bound of the branch tray's search.
const closingBranchHistoryMaxSearch = 128

// closingBranchHistoryPageSize admits exactly the 25, 50 and 100 rows per page of the branch tray.
func closingBranchHistoryPageSize(size int64) bool {
	return size == 25 || size == 50 || size == 100
}

// closingBranchHistoryQueryOf reads the branch history query: branch_location_id, page, page_size,
// status and search, each at most once and in its canonical spelling. Numeric parameters stay raw
// so an encoded digit is still not a number; only the free-text search is decoded. Unknown keys,
// duplicates, empty values, malformed escapes, encoding aliases and values outside the contract
// are rejections, never defaults.
func closingBranchHistoryQueryOf(raw string) (closingBranchHistoryQuery, error) {
	query := closingBranchHistoryQuery{Page: 1, PageSize: closingDefaultPageSize}
	values, err := closingListQueryValues(raw)
	if err != nil {
		return query, closings.ErrInvalid
	}
	for key, value := range values {
		switch key {
		case "branch_location_id":
			branch, err := closingPathID(value, closings.MaxBranchID)
			if err != nil || branch < closingsFirstBranch {
				return closingBranchHistoryQuery{}, closings.ErrInvalid
			}
			query.BranchID = branch
		case "page":
			page, err := closingPathID(value, closingMaxPage)
			if err != nil {
				return closingBranchHistoryQuery{}, closings.ErrInvalid
			}
			query.Page = int(page)
		case "page_size":
			size, err := closingPathID(value, 100)
			if err != nil || !closingBranchHistoryPageSize(size) {
				return closingBranchHistoryQuery{}, closings.ErrInvalid
			}
			query.PageSize = int(size)
		case "status":
			if !closings.ValidBranchHistoryStatus(value) || value == "" {
				return closingBranchHistoryQuery{}, closings.ErrInvalid
			}
			query.Status = value
		case "search":
			decoded, err := url.QueryUnescape(value)
			if err != nil || !utf8.ValidString(decoded) || strings.ContainsRune(decoded, 0) ||
				decoded == "" || strings.TrimSpace(decoded) != decoded ||
				utf8.RuneCountInString(decoded) > closingBranchHistoryMaxSearch {
				return closingBranchHistoryQuery{}, closings.ErrInvalid
			}
			query.Search = decoded
		default:
			return closingBranchHistoryQuery{}, closings.ErrInvalid
		}
	}
	// The branch is mandatory: this read is one branch's own history and never a listing of
	// every branch at once.
	if query.BranchID == 0 || query.Page < 1 || query.Page > closingMaxPage {
		return closingBranchHistoryQuery{}, closings.ErrInvalid
	}
	return query, nil
}

// closingBranchHistoryRowDTO is one lightweight row of the branch history (S5): the identity and
// period of the settlement, its state and the pending-correction marker the tray's chips and rows
// read. The count sheet, the material sheet and the rounds belong to the single read.
type closingBranchHistoryRowDTO struct {
	ID                int64   `json:"id"`
	BranchLocationID  int64   `json:"branch_location_id"`
	BranchName        string  `json:"branch_name"`
	Status            string  `json:"status"`
	PeriodStart       string  `json:"period_start"`
	CutAt             string  `json:"cut_at"`
	ClosedAt          *string `json:"closed_at"`
	PendingCorrection bool    `json:"pending_correction"`
}

// closingBranchHistoryStatusCountsDTO is the total of the branch's history by status for the tray's
// filter chips. correction_pending is the orthogonal marker count beside the four real states.
type closingBranchHistoryStatusCountsDTO struct {
	Open              int64 `json:"open"`
	Proposed          int64 `json:"proposed"`
	Rejected          int64 `json:"rejected"`
	Closed            int64 `json:"closed"`
	CorrectionPending int64 `json:"correction_pending"`
}

// closingBranchHistoryDTO is one newest-first page of one branch's rendiciones, its filtered total
// and the per-status totals of the search scope.
type closingBranchHistoryDTO struct {
	Page          int                                 `json:"page"`
	PageSize      int                                 `json:"page_size"`
	TotalClosings int64                               `json:"total_closings"`
	StatusCounts  closingBranchHistoryStatusCountsDTO `json:"status_counts"`
	Closings      []closingBranchHistoryRowDTO        `json:"closings"`
}

// closingBranchHistoryRecord admits only a complete branch history page: the branch tray's page
// contract, non-negative totals, newest-first order with the id tiebreaker and rows whose identity,
// period, state, closure and pending marker agree with the settlement vertical.
func closingBranchHistoryRecord(page closings.BranchHistoryPage) (closingBranchHistoryDTO, error) {
	unavailable := func() (closingBranchHistoryDTO, error) {
		return closingBranchHistoryDTO{}, closings.ErrUnavailable
	}
	counts := page.StatusCounts
	if page.Page < 1 || page.Page > closingMaxPage || page.TotalClosings < 0 ||
		!closingBranchHistoryPageSize(int64(page.PageSize)) || len(page.Closings) > page.PageSize ||
		(len(page.Closings) > 0 &&
			int64(page.Page-1)*int64(page.PageSize)+int64(len(page.Closings)) > page.TotalClosings) ||
		counts.Open < 0 || counts.Proposed < 0 || counts.Rejected < 0 || counts.Closed < 0 ||
		counts.CorrectionPending < 0 {
		return unavailable()
	}
	rows := make([]closingBranchHistoryRowDTO, 0, len(page.Closings))
	for index, row := range page.Closings {
		if row.ID < 1 || row.BranchID < closingsFirstBranch || row.BranchID > closings.MaxBranchID ||
			row.BranchName == "" || !closingText(row.BranchName) || !row.Status.Valid() ||
			(row.PendingCorrection && row.Status != closings.StatusClosed) {
			return unavailable()
		}
		periodStart, ok := closingMoment(row.PeriodStart)
		if !ok {
			return unavailable()
		}
		cutAt, ok := closingMoment(row.CutAt)
		if !ok || row.CutAt.Before(row.PeriodStart) {
			return unavailable()
		}
		var closedAt *string
		if row.Status == closings.StatusClosed {
			if row.ClosedAt == nil {
				return unavailable()
			}
			moment, ok := closingMoment(*row.ClosedAt)
			if !ok {
				return unavailable()
			}
			closedAt = &moment
		} else if row.ClosedAt != nil {
			return unavailable()
		}
		if index > 0 {
			previous := page.Closings[index-1]
			if previous.CutAt.Before(row.CutAt) ||
				(previous.CutAt.Equal(row.CutAt) && previous.ID <= row.ID) {
				return unavailable()
			}
		}
		rows = append(rows, closingBranchHistoryRowDTO{ID: row.ID,
			BranchLocationID: row.BranchID, BranchName: row.BranchName, Status: string(row.Status),
			PeriodStart: periodStart, CutAt: cutAt, ClosedAt: closedAt,
			PendingCorrection: row.PendingCorrection})
	}
	return closingBranchHistoryDTO{Page: page.Page, PageSize: page.PageSize,
		TotalClosings: page.TotalClosings,
		StatusCounts: closingBranchHistoryStatusCountsDTO{Open: counts.Open,
			Proposed: counts.Proposed, Rejected: counts.Rejected, Closed: counts.Closed,
			CorrectionPending: counts.CorrectionPending},
		Closings: rows}, nil
}

// closingBranchHistory serves the branch tray's history (S5): a read-only GET over one branch's
// rendiciones with the tray's page contract, server-side status filter (including the pending
// correction marker), literal search and per-status chip totals. The store enforces the same
// branch scope as the existing history: a branch reads only its own and the warehouse reads any.
func (a *API) closingBranchHistory(store *closings.Store) http.HandlerFunc {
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
		query, err := closingBranchHistoryQueryOf(r.URL.RawQuery)
		if err != nil {
			closingFailure(w, err)
			return
		}
		page, err := store.BranchHistory(r.Context(), actor, closings.BranchHistoryQuery{
			BranchID: query.BranchID, Page: query.Page, PageSize: query.PageSize,
			Status: query.Status, Search: query.Search})
		if err != nil {
			closingFailure(w, err)
			return
		}
		record, err := closingBranchHistoryRecord(page)
		if err != nil {
			closingFailure(w, err)
			return
		}
		respond(w, 200, record)
	}
}

// closingBoard serves the warehouse board across branches (S12): a read-only GET with the page
// and optional status filter of the existing history. It carries the same identity and refusal
// framing as the rest of the contract, and the store's warehouse admission decides the scope.
func (a *API) closingBoard(store *closings.Store) http.HandlerFunc {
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
		query, err := closingBoardQueryOf(r.URL.RawQuery)
		if err != nil {
			closingFailure(w, err)
			return
		}
		page, err := store.Board(r.Context(), actor, query.Status, query.Page, query.PageSize)
		if err != nil {
			closingFailure(w, err)
			return
		}
		record, err := closingBoardPageRecord(page)
		if err != nil {
			closingFailure(w, err)
			return
		}
		respond(w, 200, record)
	}
}

// closingCollection serves the collection: the history of one branch (GET) and the opening of a
// new settlement of a branch (POST).
func (a *API) closingCollection(store *closings.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodPost {
			w.Header().Set("Allow", "GET, POST")
			failure(w, 405, "method_not_allowed")
			return
		}
		actor, ok := a.inventoryIdentity(w, r)
		if !ok {
			return
		}
		if r.Method == http.MethodGet {
			// A bare separator is an ambiguous framing, not the default page.
			if r.URL.RawQuery == "" && r.URL.ForceQuery {
				failure(w, 400, "invalid_request")
				return
			}
			query, err := closingHistoryQueryOf(r.URL.RawQuery)
			if err != nil {
				closingFailure(w, err)
				return
			}
			page, err := store.List(r.Context(), actor, query.BranchID, query.Page, query.PageSize)
			if err != nil {
				closingFailure(w, err)
				return
			}
			record, err := closingPageRecord(page)
			if err != nil {
				closingFailure(w, err)
				return
			}
			respond(w, 200, record)
			return
		}
		if !a.closingMutation(w, r) {
			return
		}
		branch, err := decodeClosingOpen(r)
		if err != nil {
			closingFailure(w, err)
			return
		}
		closing, err := store.Open(r.Context(), actor, branch)
		if err != nil {
			closingOpenFailure(w, err, branch)
			return
		}
		record, err := closingRecord(closing)
		if err != nil {
			closingFailure(w, err)
			return
		}
		respond(w, 201, record)
	}
}

// closingSettings serves the commission configuration of one branch: the warehouse reads and
// writes it, and a branch reads only its own. The branch in the path is the scope the store
// enforces, so a branch that names another one is refused there.
// closingCommissions answers the configured commission of every branch in one call, which is
// what the administration panel lists. It is a read: it writes nothing, admits no query and only
// the warehouse may ask.
func (a *API) closingCommissions(store *closings.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !method(w, r, http.MethodGet) {
			return
		}
		actor, ok := a.inventoryIdentity(w, r)
		if !ok {
			return
		}
		if !closingQueryAbsent(w, r) {
			return
		}
		configured, err := store.Commissions(r.Context(), actor)
		if err != nil {
			closingFailure(w, err)
			return
		}
		records := make([]closingCommissionDTO, 0, len(configured))
		for _, item := range configured {
			record, err := closingCommissionRecord(item)
			if err != nil {
				closingFailure(w, err)
				return
			}
			records = append(records, record)
		}
		respond(w, 200, records)
	}
}

// closingBranchMetrics serves the consolidated metrics read of one named branch: the warehouse settles
// the branches and answers for all of them, so it is the one identity that reads a branch that is not its
// own, and it reads exactly the answer that branch's own screen reads (S1-S4). It is a read and nothing
// else -- no count, no drawer and no settlement is written -- and it derives nothing here: the selector is
// the branch's own and the numbers are the branch's own read, so the consolidated screen and the branch's
// screen can never state two numbers for one period (S4, S11).
func (a *API) closingBranchMetrics(purchaseStore *purchases.Store,
	store *closings.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !method(w, r, http.MethodGet) {
			return
		}
		actor, ok := a.inventoryIdentity(w, r)
		if !ok {
			return
		}
		// The branch of the path is the scope of the whole read and never a hint beside a document somebody
		// else owns, so it is admitted by the same canonical segment the settings of a branch read.
		branch, err := closingPathBranch(r.PathValue("branch"))
		if err != nil {
			closingFailure(w, err)
			return
		}
		// The period is read by the same parser the branch's screen reads, so a second parser -- and with it
		// a second set of periods -- cannot exist (S4, S5).
		selection, err := metricsPeriodQuery(r.URL.RawQuery)
		if err != nil {
			metricsFailure(w, err)
			return
		}
		// A pending balance is material bought and not yet taken to the warehouse: it is not a stretch of
		// time, so it has no sales, no drawer and no envelope to state, here no more than on the branch's own
		// screen (S5).
		if selection.Kind == purchases.PeriodPending {
			failure(w, 400, "invalid_request")
			return
		}
		// The computed window is this contract's own period and names no settlement, so it is resolved before
		// the selector of the named branch is asked (S3).
		window := selection.Kind == metricsCurrentKind
		if window {
			selection = purchases.PeriodSelection{Kind: purchases.PeriodAll}
		}
		// The selector is the named branch's own history, which is why this read resolves it by branch instead
		// of by session: the authority to name a branch that is not the session's own is judged by the store
		// below, and the periods are resolved here.
		periods, period, err := purchaseStore.ResolvePeriodOf(r.Context(), int16(branch), selection)
		if err != nil {
			// A period the named branch does not offer is a period this read does not have, and not a malformed
			// request: the administrator names a branch and a period of that branch's own history, so a closing
			// id of another branch -- or one that names no settlement at all -- is answered as the missing period
			// it is (S5, S9). Every other decision of the selector is the class the contract already publishes.
			if errors.Is(err, purchases.ErrInvalid) {
				failure(w, 404, "not_found")
				return
			}
			metricsFailure(w, err)
			return
		}
		// The window is placed in front of the selector on every read, exactly as on the branch's own screen: a
		// period the branch can choose has to be published by the read that offers it (S4). When a live
		// settlement exists, or the branch never closed one, the window does not exist and the selector is the
		// one the branch already has.
		if withWindow, windowPeriod, windowErr := metricsCurrentPeriod(periods); windowErr == nil {
			periods = withWindow
			if window {
				period = windowPeriod
			}
		} else if window {
			metricsFailure(w, windowErr)
			return
		}
		chosen := closings.MetricsPeriod{ClosingID: period.ClosingID,
			History: period.Kind == purchases.PeriodAll, Window: window}
		result, err := store.MetricsOf(r.Context(), actor, branch, chosen)
		if err != nil {
			metricsFailure(w, err)
			return
		}
		record, err := metricsRecord(periods, period, result)
		if err != nil {
			metricsFailure(w, err)
			return
		}
		respond(w, 200, record)
	}
}

// closingBranchMetricsRow is one row of the consolidated read of every branch. It adds no number of its
// own: the branch it belongs to, the state that says whether it publishes a read at all, the settlement that
// read came from and that branch's own answer. Keeping this the whole vocabulary of the row is what makes the
// comparison screen a list of the answers the branch's own screen already reads instead of a second
// arithmetic (S4, S10). Metrics and ClosingID are pointers because a branch without a read is a state of its
// own and never a zero somebody invented (S9).
type closingBranchMetricsRow struct {
	BranchID   int64       `json:"branch_location_id"`
	BranchName string      `json:"branch_name"`
	State      string      `json:"state"`
	ClosingID  *int64      `json:"closing_id"`
	Metrics    *metricsDTO `json:"metrics"`
}

// closingBranchesMetrics serves the administrator's consolidated read of every live branch: one request for
// all of them instead of a loop the screen writes (S1, S10, S12). The route is one literal with two modes,
// told apart by the query alone -- no query is the last-closing mode, a `from`/`to` pair is the calendar one
// -- because the two answer two different questions and a screen that mixed them would compare two periods
// while claiming it compared one (S5).
//
// Neither mode derives a number here. A last-closing row is the branch's own read of its own last settlement
// and a range row is the branch's own read of the stated window; this handler only decides which period each
// row is read at, resolves the selector that period has to be published beside, and refuses a row it could
// not have written. It is a read and nothing else: no settlement, no count and no drawer is written (S1).
func (a *API) closingBranchesMetrics(purchaseStore *purchases.Store,
	store *closings.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !method(w, r, http.MethodGet) {
			return
		}
		actor, ok := a.inventoryIdentity(w, r)
		if !ok {
			return
		}
		// No query at all is the last-closing mode. Any query -- even a bare separator -- is the calendar one,
		// which is why the validator below refuses every part of it it does not recognise instead of falling back
		// to a default: a request whose window could not be read is a request error, never the other mode.
		if r.URL.RawQuery == "" && !r.URL.ForceQuery {
			a.closingBranchesLastClosing(w, r, purchaseStore, store, actor)
			return
		}
		// The window is judged before the store is touched: both bounds are mandatory, both are instants, the
		// half-open window has to have width and nothing else may ride beside them, so a range the store itself
		// would refuse is answered as the malformed request it is (S5b).
		from, to, err := metricsRangeQuery(r.URL.RawQuery)
		if err != nil {
			metricsFailure(w, err)
			return
		}
		rows, err := store.BranchMetricsRange(r.Context(), actor, from, to)
		if err != nil {
			metricsFailure(w, err)
			return
		}
		// The single period of a range is the window itself: a range names no document, so its selector is one
		// entry that states the two instants and the days they cover, and it is the chosen one, because
		// metricsRecord refuses a chosen period the selector does not offer (S5b).
		periods, period, err := metricsRangeSelector(from, to)
		if err != nil {
			metricsFailure(w, err)
			return
		}
		records := make([]closingBranchMetricsRow, 0, len(rows))
		for _, row := range rows {
			record, err := closingBranchMetricsRecord(row, periods, period)
			if err != nil {
				metricsFailure(w, err)
				return
			}
			records = append(records, record)
		}
		// The list is published in the store's own order -- branch id ascending -- and is never sorted here: the
		// comparison the screen draws has to be the installation's own order, so two reads of one installation
		// place the same branches in the same positions.
		respond(w, 200, records)
	}
}

// closingBranchesLastClosing answers the last-closing mode: for every live branch, the settlement it signed
// most recently, published as that branch's own read of that settlement. A branch that never closed one is a
// row that says so, which is a state of the domain and not an omission (S9).
func (a *API) closingBranchesLastClosing(w http.ResponseWriter, r *http.Request,
	purchaseStore *purchases.Store, store *closings.Store, actor auth.Identity) {
	rows, err := store.BranchMetrics(r.Context(), actor, closings.MetricsModeLastClosing)
	if err != nil {
		metricsFailure(w, err)
		return
	}
	records := make([]closingBranchMetricsRow, 0, len(rows))
	for _, row := range rows {
		// A branch without a closing has no period to resolve and no number to publish: its row is the state
		// itself, built without touching the selector, so a branch the warehouse never settled costs nothing.
		if row.State == closings.BranchNoClosing {
			record, err := closingBranchMetricsRecord(row, nil, purchases.Period{})
			if err != nil {
				metricsFailure(w, err)
				return
			}
			records = append(records, record)
			continue
		}
		if row.ClosingID == nil {
			metricsFailure(w, closings.ErrUnavailable)
			return
		}
		// The selector of the row is that branch's own, resolved by the branch the row names instead of by the
		// session: the administrator holds the warehouse's credential and not the branch's, and its authority to
		// read that branch is the store's own decision (S4).
		periods, period, err := purchaseStore.ResolvePeriodOf(r.Context(), int16(row.BranchID),
			purchases.PeriodSelection{Kind: purchases.PeriodSettlement, ClosingID: *row.ClosingID})
		if err != nil {
			metricsFailure(w, err)
			return
		}
		// The computed window is placed in front of the selector exactly as the branch's own read does it: a
		// period a branch can choose has to be published by the read that offers it (S4), and a consolidated row
		// is that same read. When the window does not exist -- a live settlement covers that same stretch of time
		// as «En curso», or there is no cut to start from -- the selector is the one the branch already has, and
		// that is not a refusal here: the settlement the row was read from is the chosen period.
		if withWindow, _, windowErr := metricsCurrentPeriod(periods); windowErr == nil {
			periods = withWindow
		}
		record, err := closingBranchMetricsRecord(row, periods, period)
		if err != nil {
			metricsFailure(w, err)
			return
		}
		records = append(records, record)
	}
	respond(w, 200, records)
}

// closingBranchMetricsRecord admits one row of a consolidated read and renders it. The row's own facts are
// the branch and the state; everything else is that branch's own answer, rendered by metricsRecord beside the
// selector the period belongs to, so the row can never state a period the selector does not offer nor a
// number the branch's screen would not publish (S4). The two modes are told apart by the period itself: a
// range names no document, so a range row states no closing, and a last-closing row states precisely the
// settlement its read came from.
func closingBranchMetricsRecord(row closings.BranchMetrics,
	periods []purchases.Period, period purchases.Period) (closingBranchMetricsRow, error) {
	unavailable := func() (closingBranchMetricsRow, error) {
		return closingBranchMetricsRow{}, closings.ErrUnavailable
	}
	if row.BranchID < closingsFirstBranch || row.BranchID > closings.MaxBranchID ||
		row.BranchName == "" || !closingText(row.BranchName) {
		return unavailable()
	}
	record := closingBranchMetricsRow{BranchID: row.BranchID, BranchName: row.BranchName,
		State: string(row.State)}
	switch row.State {
	case closings.BranchNoClosing:
		// The state is the whole row: a branch that never closed a settlement publishes no closing and no read,
		// because a zero would read as a period in which nothing happened (S9).
		if row.Metrics != nil || row.ClosingID != nil || period.Kind != "" {
			return unavailable()
		}
	case closings.BranchWithMetrics:
		if row.Metrics == nil {
			return unavailable()
		}
		// The closing a row states is the one its read came from: none for a range, which names no document, and
		// exactly the chosen settlement for the last-closing mode. A row that named another one would make the
		// screen print a period its numbers do not belong to.
		if period.Kind == metricsRangeKind {
			if row.ClosingID != nil {
				return unavailable()
			}
		} else if row.ClosingID == nil || period.ClosingID == nil || *row.ClosingID != *period.ClosingID {
			return unavailable()
		}
		read, err := metricsRecord(periods, period, *row.Metrics)
		if err != nil {
			return closingBranchMetricsRow{}, err
		}
		if row.ClosingID != nil {
			closingID := *row.ClosingID
			record.ClosingID = &closingID
		}
		record.Metrics = &read
	default:
		return unavailable()
	}
	return record, nil
}

func (a *API) closingSettings(store *closings.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodPost {
			w.Header().Set("Allow", "GET, POST")
			failure(w, 405, "method_not_allowed")
			return
		}
		actor, ok := a.inventoryIdentity(w, r)
		if !ok {
			return
		}
		if !closingQueryAbsent(w, r) {
			return
		}
		branch, err := closingPathBranch(r.PathValue("branch"))
		if err != nil {
			closingFailure(w, err)
			return
		}
		if r.Method == http.MethodGet {
			settings, err := store.ReadSettings(r.Context(), actor, branch)
			if err != nil {
				closingFailure(w, err)
				return
			}
			record, err := closingSettingsRecord(settings)
			if err != nil {
				closingFailure(w, err)
				return
			}
			respond(w, 200, record)
			return
		}
		if !a.closingMutation(w, r) {
			return
		}
		rate, err := decodeClosingSettings(r)
		if err != nil {
			closingFailure(w, err)
			return
		}
		settings, err := store.ConfigureCommission(r.Context(), actor, branch, rate)
		if err != nil {
			closingFailure(w, err)
			return
		}
		record, err := closingSettingsRecord(settings)
		if err != nil {
			closingFailure(w, err)
			return
		}
		respond(w, 200, record)
	}
}

// closingExpenses records one small expense of the branch's own till (S12). The branch is the
// session's own account, the instant is the database's and the settlement that covers the expense is
// decided by that instant, so this route names no settlement and takes no approval: the branch
// records the expense as it happens, and a frozen branch is refused by name.
func (a *API) closingExpenses(store *closings.Store) http.HandlerFunc {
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
		body, err := decodeClosingExpense(r)
		if err != nil {
			closingFailure(w, err)
			return
		}
		expense, err := store.RecordExpense(r.Context(), actor, body.Amount, body.Description,
			body.CategoryID)
		if err != nil {
			closingFailure(w, err)
			return
		}
		record, err := closingExpenseRecord(expense)
		if err != nil {
			closingFailure(w, err)
			return
		}
		respond(w, 201, record)
	}
}

// closingCashMovements records one movement the branch writes in its own operational drawer (S1, S2): the
// kind it states, the amount and what for. The branch is the session's own account and the instant is the
// database's, so this route names no branch, no settlement and no instant (S12), and a branch frozen by a
// live settlement is refused by name, exactly like the expense of the same till (S9).
func (a *API) closingCashMovements(store *closings.Store) http.HandlerFunc {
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
		body, receipt, err := decodeClosingCashMovementUpload(r)
		if err != nil {
			// The refusal is always written, even when the request is already gone: writing to a
			// connection nobody reads fails harmlessly, while returning without a status makes net/http
			// answer 200 to an upload this route never processed (S4, S6). An upload that was cut --
			// including one whose request was cancelled while it waited for the validator -- never
			// arrived complete, so it was never judged and is the malformed request it is.
			if r.Context().Err() != nil {
				err = closings.ErrInvalid
			}
			closingFailure(w, err)
			return
		}
		movement, err := store.RecordCashMovementEvidence(r.Context(), actor, body.Kind, body.Amount,
			body.Description, body.CategoryID, receipt)
		if err != nil {
			closingFailure(w, err)
			return
		}
		record, err := closingCashMovementRecord(movement)
		if err != nil {
			closingFailure(w, err)
			return
		}
		respond(w, 201, record)
	}
}

// closingCashEvidence serves the photo of one movement of the branch's drawer (S8). The authority is
// the one of the book: a valid session of the branch that owns the movement, so another branch's
// movement is not found and the warehouse reads no drawer at all. The route is a read and only a read:
// GET answers the bytes with the content type that was validated when they were stored, HEAD answers
// the same headers and no body, and every other method is refused with the `Allow` header of the two.
//
// A receipt is never cached and never sniffed: `no-store` and `nosniff` travel with the bytes, exactly
// like the rest of this contract, and the disposition is inline because the screen shows the photo in
// the page and does not download it as a file.
func (a *API) closingCashEvidence(store *closings.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			failure(w, 405, "method_not_allowed")
			return
		}
		actor, ok := a.inventoryIdentity(w, r)
		if !ok {
			return
		}
		if !closingQueryAbsent(w, r) {
			return
		}
		id, err := closingPathID(r.PathValue("id"), math.MaxInt64)
		if err != nil {
			closingFailure(w, err)
			return
		}
		served, err := store.CashMovementEvidence(r.Context(), actor, id)
		if err != nil {
			closingFailure(w, err)
			return
		}
		w.Header().Set("Content-Type", served.Type)
		w.Header().Set("Content-Length", strconv.FormatInt(served.Size, 10))
		w.Header().Set("Content-Disposition", `inline; filename="`+closingEvidenceName(id, served.Type)+`"`)
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.WriteHeader(200)
		if r.Method == http.MethodHead {
			return
		}
		_, _ = w.Write(served.Bytes)
	}
}

// closingEvidenceName is the file name of one receipt: the movement's own identity and the extension
// of the format that was validated, so a browser opens it inline with the right program.
func closingEvidenceName(id int64, contentType string) string {
	extension := ".png"
	if contentType == "image/jpeg" {
		extension = ".jpg"
	}
	return "comprobante-" + strconv.FormatInt(id, 10) + extension
}

// closingCashCorrections records the compensating movement of one row of the branch's book (S6): the book
// is immutable, so a wrong movement is answered by its opposite and never edited or deleted. The two
// refusals the branch acts on keep their own code -- a target the book may not answer and an amount above
// the one corrected -- so neither surfaces as an outage.
func (a *API) closingCashCorrections(store *closings.Store) http.HandlerFunc {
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
		corrects, amount, description, err := decodeClosingCashCorrection(r)
		if err != nil {
			closingFailure(w, err)
			return
		}
		movement, err := store.CorrectCashMovement(r.Context(), actor, corrects, amount, description)
		if err != nil {
			closingFailure(w, err)
			return
		}
		record, err := closingCashMovementRecord(movement)
		if err != nil {
			closingFailure(w, err)
			return
		}
		respond(w, 201, record)
	}
}

// closingCashLedger reads the book of the branch's drawer over one window (S4, S8): the amount the period
// inherited, the cash its sales collected, the signed effect of its movements, the expectation they
// produce and the movements themselves, oldest first. The branch is the session's own and never a query
// value (S12), and the two instants of the window are optional: an absent bound is the store's own
// default, which is the cut of the last closed settlement on the left and no end on the right.
func (a *API) closingCashLedger(store *closings.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !method(w, r, http.MethodGet) {
			return
		}
		actor, ok := a.inventoryIdentity(w, r)
		if !ok {
			return
		}
		// A bare separator is an ambiguous framing, not the default window.
		if r.URL.RawQuery == "" && r.URL.ForceQuery {
			failure(w, 400, "invalid_request")
			return
		}
		from, to, err := closingCashLedgerQueryOf(r.URL.RawQuery)
		if err != nil {
			closingFailure(w, err)
			return
		}
		book, err := store.CashLedger(r.Context(), actor, from, to)
		if err != nil {
			closingFailure(w, err)
			return
		}
		record, err := closingCashLedgerRecord(book)
		if err != nil {
			closingFailure(w, err)
			return
		}
		respond(w, 200, record)
	}
}

// closingCashCategories reads the closed list of motives an expense is recorded with (S2, S5): the
// options the screen offers, in the order the database states, global to every branch. It is a read of
// the catalogue and never of the branch's money, so the branch that spends and the warehouse that
// administers it read the same list, and an archived motive is not one of them (S8).
func (a *API) closingCashCategories(store *closings.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !method(w, r, http.MethodGet) {
			return
		}
		actor, ok := a.inventoryIdentity(w, r)
		if !ok {
			return
		}
		if !closingQueryAbsent(w, r) {
			return
		}
		categories, err := store.CashCategories(r.Context(), actor)
		if err != nil {
			closingFailure(w, err)
			return
		}
		record, err := closingCashCategoriesRecord(categories)
		if err != nil {
			closingFailure(w, err)
			return
		}
		respond(w, 200, record)
	}
}

// closingDetail serves one settlement: the period, the money, the count sheet, the expenses of its
// window and every proposal round with the answer it received.
func (a *API) closingDetail(store *closings.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !method(w, r, http.MethodGet) {
			return
		}
		actor, ok := a.inventoryIdentity(w, r)
		if !ok {
			return
		}
		if !closingQueryAbsent(w, r) {
			return
		}
		id, err := closingPathID(r.PathValue("id"), math.MaxInt64)
		if err != nil {
			closingFailure(w, err)
			return
		}
		closing, err := store.Read(r.Context(), actor, id)
		if err != nil {
			closingFailure(w, err)
			return
		}
		record, err := closingRecord(closing)
		if err != nil {
			closingFailure(w, err)
			return
		}
		respond(w, 200, record)
	}
}

// closingCount records what the warehouse counted, per variant.
func (a *API) closingCount(store *closings.Store) http.HandlerFunc {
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
		id, err := closingPathID(r.PathValue("id"), math.MaxInt64)
		if err != nil {
			closingFailure(w, err)
			return
		}
		counted, err := decodeClosingCount(r)
		if err != nil {
			closingFailure(w, err)
			return
		}
		closing, err := store.Count(r.Context(), actor, id, counted)
		if err != nil {
			closingFailure(w, err)
			return
		}
		record, err := closingRecord(closing)
		if err != nil {
			closingFailure(w, err)
			return
		}
		respond(w, 200, record)
	}
}

// closingMaterials records what the warehouse counted of the material sheet: the used batteries in
// units per model and the scrap in kilograms per material, in one request, exactly in the shape of the
// count sheet of the stock rather than as a field of the drawer (S8). A line it does not state keeps
// the count it has, so the same request written twice states the same sheet, and a line nobody counted
// stays pending without blocking anything: the stock count sheet is the only gate of the proposal.
func (a *API) closingMaterials(store *closings.Store) http.HandlerFunc {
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
		id, err := closingPathID(r.PathValue("id"), math.MaxInt64)
		if err != nil {
			closingFailure(w, err)
			return
		}
		counted, err := decodeClosingMaterials(r)
		if err != nil {
			closingFailure(w, err)
			return
		}
		closing, err := store.CountMaterials(r.Context(), actor, id, counted)
		if err != nil {
			closingFailure(w, err)
			return
		}
		record, err := closingRecord(closing)
		if err != nil {
			closingFailure(w, err)
			return
		}
		respond(w, 200, record)
	}
}

// closingCash saves the draft of the drawer while the warehouse holds the settlement.
func (a *API) closingCash(store *closings.Store) http.HandlerFunc {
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
		id, err := closingPathID(r.PathValue("id"), math.MaxInt64)
		if err != nil {
			closingFailure(w, err)
			return
		}
		draft, err := decodeClosingCash(r)
		if err != nil {
			closingFailure(w, err)
			return
		}
		closing, err := store.SaveCash(r.Context(), actor, id, draft)
		if err != nil {
			closingFailure(w, err)
			return
		}
		record, err := closingRecord(closing)
		if err != nil {
			closingFailure(w, err)
			return
		}
		respond(w, 200, record)
	}
}

// closingPropose offers the settlement to the branch: the round it states and the period numbers
// the database records with it. The route takes no body at all, because the offer is composed from
// the ledgers of the period and never from a client promise.
func (a *API) closingPropose(store *closings.Store) http.HandlerFunc {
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
		id, err := closingPathID(r.PathValue("id"), math.MaxInt64)
		if err != nil {
			closingFailure(w, err)
			return
		}
		if err := closingEmptyBody(r); err != nil {
			closingFailure(w, err)
			return
		}
		closing, err := store.Propose(r.Context(), actor, id)
		if err != nil {
			closingFailure(w, err)
			return
		}
		record, err := closingRecord(closing)
		if err != nil {
			closingFailure(w, err)
			return
		}
		respond(w, 200, record)
	}
}

// closingDecision records the branch's answer to the pending round: acceptance is the only thing
// that closes (and applies the counted stock), and a rejection states its mandatory motive, applies
// nothing and hands the settlement back to the warehouse.
func (a *API) closingDecision(store *closings.Store) http.HandlerFunc {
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
		id, err := closingPathID(r.PathValue("id"), math.MaxInt64)
		if err != nil {
			closingFailure(w, err)
			return
		}
		decision, reason, err := decodeClosingDecision(r)
		if err != nil {
			closingFailure(w, err)
			return
		}
		closing, err := store.Decide(r.Context(), actor, id, decision, reason)
		if err != nil {
			closingFailure(w, err)
			return
		}
		record, err := closingRecord(closing)
		if err != nil {
			closingFailure(w, err)
			return
		}
		respond(w, 200, record)
	}
}

// closingCorrections appends the warehouse's correction of a closed settlement (S16): the values it
// corrects and the reason it corrects them for. The correction is an offer, so nothing is applied
// and no number of the closed document moves until the branch accepts it; the answer is the
// proposed correction the branch has to decide.
func (a *API) closingCorrections(store *closings.Store) http.HandlerFunc {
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
		id, err := closingPathID(r.PathValue("id"), math.MaxInt64)
		if err != nil {
			closingFailure(w, err)
			return
		}
		offer, reason, err := decodeClosingCorrection(r)
		if err != nil {
			closingFailure(w, err)
			return
		}
		correction, err := store.ProposeCorrection(r.Context(), actor, id, offer, reason)
		if err != nil {
			closingFailure(w, err)
			return
		}
		record, err := closingCorrectionRecord(correction)
		if err != nil {
			closingFailure(w, err)
			return
		}
		respond(w, 201, record)
	}
}

// closingCorrectionDecision records the branch's answer to the pending correction of its closed
// settlement. Only an acceptance applies the deltas the correction states; a rejection states its
// mandatory motive and applies nothing, exactly like the rejection of a round (S16).
func (a *API) closingCorrectionDecision(store *closings.Store) http.HandlerFunc {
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
		id, err := closingPathID(r.PathValue("correction"), math.MaxInt64)
		if err != nil {
			closingFailure(w, err)
			return
		}
		// The two decisions are the ones the settlement's own rounds admit, so the body is the same
		// one and the same refusal answers a malformed answer here.
		decision, reason, err := decodeClosingDecision(r)
		if err != nil {
			closingFailure(w, err)
			return
		}
		correction, err := store.DecideCorrection(r.Context(), actor, id, decision, reason)
		if err != nil {
			closingFailure(w, err)
			return
		}
		record, err := closingCorrectionRecord(correction)
		if err != nil {
			closingFailure(w, err)
			return
		}
		respond(w, 200, record)
	}
}

// closingCashLedgerQueryOf reads the window of the book: an optional `from` and an optional `to`, each
// exactly once and each an RFC3339 instant, and nothing else. Order is irrelevant and a bound the query
// does not state is the store's own default, so an empty query reads the whole open period; a duplicate
// key, an empty value, an unknown key, a bare separator and an instant that does not parse are rejections
// and never defaults.
func closingCashLedgerQueryOf(raw string) (*time.Time, *time.Time, error) {
	values, err := closingListQueryValues(raw)
	if err != nil {
		return nil, nil, closings.ErrInvalid
	}
	var from, to *time.Time
	for key, text := range values {
		// The instant is read from its decoded spelling, so the offset of a zone is the `+` it means and
		// never the space a raw `+` would encode.
		value, err := url.QueryUnescape(text)
		if err != nil {
			return nil, nil, closings.ErrInvalid
		}
		moment, err := time.Parse(time.RFC3339, value)
		if err != nil {
			return nil, nil, closings.ErrInvalid
		}
		switch key {
		case "from":
			from = &moment
		case "to":
			to = &moment
		default:
			return nil, nil, closings.ErrInvalid
		}
	}
	return from, to, nil
}

// closingQueryAbsent refuses a query string on a route where it is not part of the contract: a
// framing error, never a silently ignored parameter.
func closingQueryAbsent(w http.ResponseWriter, r *http.Request) bool {
	if r.URL.RawQuery != "" || r.URL.ForceQuery {
		failure(w, 400, "invalid_request")
		return false
	}
	return true
}

// closingMutation applies the house mutation guards in their frozen order: same-origin, the CSRF
// token, then no query string. The actor and the branch scope stay the store's own rules.
func (a *API) closingMutation(w http.ResponseWriter, r *http.Request) bool {
	site := r.Header.Values("Sec-Fetch-Site")
	if len(site) > 1 || (len(site) == 1 && site[0] != "same-origin") {
		failure(w, 403, "forbidden")
		return false
	}
	return a.GuardMutation(w, r) && closingQueryAbsent(w, r)
}
