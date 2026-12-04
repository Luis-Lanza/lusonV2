package httpapi

import (
	"errors"
	"net/http"
	"net/url"
	"path"
	"strconv"
	"strings"
	"time"

	"luson/api/internal/auth"
	"luson/api/internal/config"
	"luson/api/internal/ledger"
)

// ledgerPath is the one literal this wrapper owns: the warehouse administrator's consolidated ledger.
const ledgerPath = "/api/ledger"

// The bounded facts of the ledger's query: the transport ceiling of the raw query, the day layout the
// window's label is rendered with, the ceiling of a page and the page size a read starts with.
const (
	ledgerQueryCeiling    = 1024
	ledgerDayLayout       = "02/01/2006"
	ledgerMaxPage         = 1_000_000
	ledgerDefaultPageSize = 25
)

// ledgerZone is the calendar the window is stated in: Bolivia's, written as a fixed offset and never
// looked up by name. The production image is built from scratch with no time/tzdata, so a named zone
// would fail there while passing on a machine that has /usr/share/zoneinfo. Bolivia has not observed
// daylight saving since 1932, so one offset is the whole rule.
var ledgerZone = time.FixedZone("America/La_Paz", -4*60*60)

// NewWithLedger mounts the administrator's ledger on the composed handler. It is a wrapper on purpose,
// exactly like the other contracts: it owns one literal, every other request is forwarded unchanged, and
// no existing constructor is touched.
func NewWithLedger(base http.Handler, service *auth.Service, cfg config.Auth, store *ledger.Store) (http.Handler, error) {
	if base == nil || service == nil || store == nil {
		return nil, ledger.ErrUnavailable
	}
	parsed, err := config.ParseAuth(config.LocalTrial, cfg.Origin, cfg.Listen, cfg.TLSCert, cfg.TLSKey)
	if err != nil || parsed != cfg {
		return nil, ledger.ErrUnavailable
	}
	api := &API{service, cfg}
	mux := http.NewServeMux()
	mux.HandleFunc(ledgerPath, api.ledger(store))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if ledgerRequest(r) {
			// An ambiguous spelling of the ledger's path is refused here, before the handler can set its
			// response headers, and never cleaned into the literal: ServeMux would answer a different
			// resource for a doubled slash or a dot segment, so the discipline the settlement contract
			// applies to its own collection is applied to this one literal as well.
			if !ledgerExact(r) {
				failure(w, 404, "not_found")
				return
			}
			mux.ServeHTTP(w, r)
			return
		}
		base.ServeHTTP(w, r)
	}), nil
}

// ledgerRequest reports whether this request belongs to this contract at all: the exact literal, or a
// spelling of it that would name it if it were cleaned (a doubled slash, a dot segment, a trailing slash,
// a backslash read as a separator, a NUL, or an escaped alias of the same bytes).
func ledgerRequest(r *http.Request) bool {
	if r.URL == nil {
		return false
	}
	decoded := r.URL.Path
	if decoded == ledgerPath {
		return true
	}
	if strings.ContainsRune(decoded, 0) {
		return ledgerCleaned(strings.ReplaceAll(decoded, "\x00", "")) == ledgerPath
	}
	return ledgerCleaned(decoded) == ledgerPath
}

// ledgerCleaned is the lenient reading a mux would apply to a path: a backslash read as a separator and
// the dot segments, the doubled slashes and the trailing slash resolved away.
func ledgerCleaned(target string) string {
	return path.Clean(strings.ReplaceAll(target, `\`, "/"))
}

// ledgerExact reports whether this request names the ledger and nothing else: the literal, with no
// escaped spelling of the same bytes beside it.
func ledgerExact(r *http.Request) bool {
	return r.URL.Path == ledgerPath && r.URL.EscapedPath() == ledgerPath
}

// ledger serves the administrator's consolidated list (S1). Only the warehouse administrator reads it,
// and the read publishes no line that writes anything: this contract has no mutation at all.
func (a *API) ledger(store *ledger.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		token, unique := readCookie(r, sessionCookie)
		if !unique {
			failure(w, 400, "invalid_request")
			return
		}
		if token == "" {
			failure(w, 401, "unauthenticated")
			return
		}
		// Authorization precedes the method and the query, exactly like the administration's own reads: a
		// branch account learns nothing about this contract.
		if err := a.service.Administrator(r.Context(), token); err != nil {
			administrationFailure(w, err)
			return
		}
		if !method(w, r, http.MethodGet) {
			return
		}
		session, _, err := a.service.Peek(r.Context(), token)
		if err != nil {
			administrationFailure(w, err)
			return
		}
		filter, err := ledgerQuery(r.URL.RawQuery)
		if err != nil {
			failure(w, 400, "invalid_request")
			return
		}
		from, until, err := ledgerWindow(filter, time.Now())
		if err != nil {
			failure(w, 400, "invalid_request")
			return
		}
		page, err := store.Read(r.Context(), session.Identity, ledger.Query{
			Branch: filter.Branch, Kind: filter.Kind, From: from, Until: until,
			Page: filter.Page, PageSize: filter.PageSize})
		if err != nil {
			ledgerFailure(w, err)
			return
		}
		answer, err := ledgerAnswer(filter, from, until, page)
		if err != nil {
			failure(w, 503, "service_unavailable")
			return
		}
		respond(w, 200, answer)
	}
}

// ledgerFailure publishes the domain's own decision: another actor is forbidden, a branch that does not
// exist is not found, a query the contract refuses names the request, and anything unexpected fails
// closed instead of leaking a driver decision.
func ledgerFailure(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, ledger.ErrForbidden):
		failure(w, 403, "forbidden")
	case errors.Is(err, ledger.ErrUnknownBranch):
		failure(w, 404, "not_found")
	case errors.Is(err, ledger.ErrInvalid):
		failure(w, 400, "invalid_request")
	default:
		failure(w, 503, "service_unavailable")
	}
}

// ledgerFilter is the validated filter of one read, before the window is placed on the calendar.
type ledgerFilter struct {
	Branch   *int64
	Kind     string
	Window   string
	From, To time.Time
	Page     int
	PageSize int
}

// ledgerQuery reads the whole query of a ledger read. Every part is judged and nothing is guessed: an
// unknown key, a repeated key, an empty value, a bare separator, a value outside the closed vocabulary,
// a page outside the contract and a window whose bounds do not belong to it are all the same refusal,
// because a filter this server happened to parse is not the same thing as a filter the client asked for.
// A typo is never silently ignored, which is why a key this contract does not write is refused instead of
// dropped.
func ledgerQuery(raw string) (ledgerFilter, error) {
	filter := ledgerFilter{Window: ledger.WindowToday, Page: 1, PageSize: ledgerDefaultPageSize}
	invalid := func() (ledgerFilter, error) { return ledgerFilter{}, ledger.ErrInvalid }
	if raw == "" {
		return filter, nil
	}
	if len(raw) > ledgerQueryCeiling {
		return invalid()
	}
	// The query is DECODED before it is judged, which is the only reading that accepts every conforming
	// client: RFC3339 states its instants with colons and a colon in a query value is the one byte every
	// standard encoder escapes, so a server that read RawQuery and never unescaped it would accept only the
	// spelling a browser happens not to produce and answer 400 to `URLSearchParams` and to
	// `encodeURIComponent` alike. `url.ParseQuery` also keeps `+` meaning a space and `%2B` meaning a plus,
	// which is what lets an instant written in a positive offset keep its offset.
	values, err := url.ParseQuery(raw)
	if err != nil {
		// A broken escape (`%zz`) or an unterminated one is the contract's own refusal and never a cleaned
		// value read beside it.
		return invalid()
	}
	// A bare separator is refused even though `url.ParseQuery` drops it in silence: `?window=today&`, `?&`
	// and `?kind=cash&` all parse to the same map as their clean spelling, and the contract says they are
	// refused. The empty segment is visible only in the raw string -- the map cannot show what the parser
	// threw away -- so the segments are judged before the map is trusted. A segment that carries no `=` is
	// likewise a key with no value and is refused by the loop below.
	for _, segment := range strings.Split(raw, "&") {
		if segment == "" {
			return invalid()
		}
	}
	var from, to *time.Time
	for key, published := range values {
		// A repeated key states the filter twice, and a bare separator states a key with no value: neither is
		// a filter a client asked for, so both are refused instead of resolved by picking one.
		if len(published) != 1 || published[0] == "" {
			return invalid()
		}
		value := published[0]
		// A decoded value is judged by the same rules a literal one is: the NUL a `%00` decodes into is not
		// text this contract writes.
		if strings.ContainsRune(value, 0) {
			return invalid()
		}
		switch key {
		case "branch":
			if value == "all" {
				continue
			}
			id, ok := ledgerInteger(value, 2, 32767)
			if !ok {
				return invalid()
			}
			filter.Branch = &id
		case "kind":
			if value == "all" {
				continue
			}
			if !validLedgerKind(value) {
				return invalid()
			}
			filter.Kind = value
		case "window":
			switch value {
			case ledger.WindowToday, ledger.WindowYesterday, ledger.WindowWeek, ledger.WindowRange:
				filter.Window = value
			default:
				return invalid()
			}
		case "from", "to":
			moment, err := time.Parse(time.RFC3339, value)
			if err != nil || moment.IsZero() {
				return invalid()
			}
			if key == "from" {
				from = &moment
			} else {
				to = &moment
			}
		case "page":
			page, ok := ledgerInteger(value, 1, ledgerMaxPage)
			if !ok {
				return invalid()
			}
			filter.Page = int(page)
		case "page_size":
			size, ok := ledgerInteger(value, 10, 50)
			if !ok || (size != 10 && size != 25 && size != 50) {
				return invalid()
			}
			filter.PageSize = int(size)
		default:
			return invalid()
		}
	}
	// The bounds belong to the explicit range and to nothing else: a range without both of them describes
	// no window at all, and a bound beside `today`, `yesterday` or `week` would be a filter the request
	// states twice.
	if filter.Window != ledger.WindowRange {
		if from != nil || to != nil {
			return invalid()
		}
		return filter, nil
	}
	if from == nil || to == nil || !from.Before(*to) {
		return invalid()
	}
	filter.From, filter.To = *from, *to
	return filter, nil
}

// validLedgerKind admits the filter's closed vocabulary, which is the ledger's own constants and never a
// word this contract would have to guess.
func validLedgerKind(kind string) bool {
	switch kind {
	case ledger.KindSale, ledger.KindPurchase, ledger.KindTransfer, ledger.KindSettlement,
		ledger.KindCash, ledger.KindAdjustment, ledger.KindEntry, ledger.KindFund:
		return true
	}
	return false
}

// ledgerInteger admits one canonical integer of the query: digits only, no sign, no padding, inside the
// bound it is asked for. "007" and "+7" are spellings this contract never writes.
func ledgerInteger(value string, min, max int64) (int64, bool) {
	if value == "" || len(value) > 7 {
		return 0, false
	}
	for _, c := range value {
		if c < '0' || c > '9' {
			return 0, false
		}
	}
	n, err := strconv.ParseInt(value, 10, 64)
	if err != nil || n < min || n > max || strconv.FormatInt(n, 10) != value {
		return 0, false
	}
	return n, true
}

// ledgerWindow places the filter's window on the Bolivia calendar of the read's own instant (S7). Every
// mode is half-open, so the instant a window starts in belongs to it and the one it ends at does not:
// `today` is Bolivia's day of the read, `yesterday` the day before, `week` the seven days ending with
// today, and `range` states exactly the instants the request carried -- a bound a reader typed is never
// recomposed.
func ledgerWindow(filter ledgerFilter, now time.Time) (time.Time, time.Time, error) {
	if filter.Window == ledger.WindowRange {
		if filter.From.IsZero() || filter.To.IsZero() || !filter.From.Before(filter.To) {
			return time.Time{}, time.Time{}, ledger.ErrInvalid
		}
		return filter.From, filter.To, nil
	}
	if now.IsZero() {
		return time.Time{}, time.Time{}, ledger.ErrInvalid
	}
	today := now.In(ledgerZone)
	start := time.Date(today.Year(), today.Month(), today.Day(), 0, 0, 0, 0, ledgerZone)
	until := start.AddDate(0, 0, 1)
	switch filter.Window {
	case ledger.WindowToday:
		return start, until, nil
	case ledger.WindowYesterday:
		return start.AddDate(0, 0, -1), start, nil
	case ledger.WindowWeek:
		return start.AddDate(0, 0, -6), until, nil
	}
	return time.Time{}, time.Time{}, ledger.ErrInvalid
}

// ledgerWindowLabel states the days of a window from its own instants and never from the token that asked
// for it, so the words and the two published bounds can never disagree: one day states that day, and a
// longer window states its first and its last, both read in the Bolivia calendar the window was placed
// on.
func ledgerWindowLabel(from, until time.Time) (string, error) {
	if from.IsZero() || !from.Before(until) {
		return "", ledger.ErrInvalid
	}
	first := from.In(ledgerZone).Format(ledgerDayLayout)
	last := until.Add(-time.Nanosecond).In(ledgerZone).Format(ledgerDayLayout)
	if first == last {
		return first, nil
	}
	return "Del " + first + " al " + last, nil
}

// ledgerInstant is how every instant of this answer is published: in the Bolivia offset, as an RFC3339
// instant, so a reader never has to convert the list to the day the window states.
func ledgerInstant(moment time.Time) string { return moment.In(ledgerZone).Format(time.RFC3339) }

// ledgerWindowDTO is the window the answer was read for: its two half-open bounds and the days they cover.
type ledgerWindowDTO struct {
	From  string `json:"from"`
	To    string `json:"to"`
	Label string `json:"label"`
}

// ledgerFilterDTO is the filter the answer applied, published so a screen never has to remember what it
// asked for: "all" or the id of the branch with its resolved name, and "all" or the kind.
type ledgerFilterDTO struct {
	Branch     any     `json:"branch"`
	BranchName *string `json:"branch_name"`
	Kind       string  `json:"kind"`
}

// ledgerLineBranchDTO is the branch of one line: its id and the name the location reads today.
type ledgerLineBranchDTO struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
}

// ledgerLineDTO is one line of the ledger: the six facts of S3 and nothing else. Amount is the signed
// effect of a money entry, Quantity and Unit the signed units of a stock entry, and Code and State the
// document's; exactly one of those three shapes is stated and the other two are null. A quantity is never
// published in the money field, which is why it travels in a field of its own with the unit it is counted
// in (T7).
type ledgerLineDTO struct {
	ID       string              `json:"id"`
	At       string              `json:"at"`
	Branch   ledgerLineBranchDTO `json:"branch"`
	Kind     string              `json:"kind"`
	Class    string              `json:"class"`
	Concept  string              `json:"concept"`
	Author   string              `json:"author"`
	Amount   *string             `json:"amount"`
	Quantity *string             `json:"quantity"`
	Unit     *string             `json:"unit"`
	Code     *string             `json:"code"`
	State    *string             `json:"state"`
}

// ledgerDTO is the whole answer of the read. Beside the list it publishes the window it was read for, the
// filter it applied, the page and the total of the filtered set -- and nothing else: no total of money, no
// balance, no stock balance and no cross-branch comparison (S8). Those live in the settlement, which is
// the document the branches sign.
type ledgerDTO struct {
	Window   ledgerWindowDTO `json:"window"`
	Filter   ledgerFilterDTO `json:"filter"`
	Page     int             `json:"page"`
	PageSize int             `json:"page_size"`
	Total    int64           `json:"total"`
	Lines    []ledgerLineDTO `json:"lines"`
}

// ledgerAnswer projects the stored page into the answer. A page of a branch that does not carry that same
// branch is a shape this server cannot have written, so it fails closed instead of publishing a name
// beside a filter it does not describe.
func ledgerAnswer(filter ledgerFilter, from, until time.Time, page ledger.Page) (ledgerDTO, error) {
	label, err := ledgerWindowLabel(from, until)
	if err != nil {
		return ledgerDTO{}, err
	}
	answer := ledgerDTO{
		Window:   ledgerWindowDTO{From: ledgerInstant(from), To: ledgerInstant(until), Label: label},
		Page:     page.Page,
		PageSize: page.PageSize,
		Total:    page.Total,
		Filter:   ledgerFilterDTO{Branch: "all", Kind: "all"},
	}
	if filter.Kind != "" {
		answer.Filter.Kind = filter.Kind
	}
	if filter.Branch != nil {
		if page.Branch == nil || page.Branch.ID != *filter.Branch {
			return ledgerDTO{}, ledger.ErrUnavailable
		}
		name := page.Branch.Name
		answer.Filter.Branch, answer.Filter.BranchName = *filter.Branch, &name
	}
	answer.Lines = make([]ledgerLineDTO, 0, len(page.Lines))
	for _, line := range page.Lines {
		var amount, quantity, unit *string
		if line.Amount != nil {
			signed := string(*line.Amount)
			amount = &signed
		}
		if line.Quantity != nil {
			units := string(*line.Quantity)
			quantity = &units
		}
		if line.Unit != nil {
			counted := *line.Unit
			unit = &counted
		}
		answer.Lines = append(answer.Lines, ledgerLineDTO{
			ID:       line.ID,
			At:       ledgerInstant(line.At),
			Branch:   ledgerLineBranchDTO{ID: line.Branch.ID, Name: line.Branch.Name},
			Kind:     line.Kind,
			Class:    line.Class,
			Concept:  line.Concept,
			Author:   line.Author,
			Amount:   amount,
			Quantity: quantity,
			Unit:     unit,
			Code:     line.Code,
			State:    line.State,
		})
	}
	return answer, nil
}
