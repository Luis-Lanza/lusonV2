package httpapi

import (
	"errors"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"luson/api/internal/auth"
	"luson/api/internal/catalog"
	"luson/api/internal/closings"
	"luson/api/internal/config"
	"luson/api/internal/purchases"
)

// metricsCollectionPath is the metrics read of one branch. There is no per-branch parameter: an
// account reads the branch it belongs to, exactly like its settlements and its sales, so the route
// cannot be asked for someone else's numbers.
const metricsCollectionPath = "/api/metrics"

// metricsPeriodsPath is the branch's own searchable, paginated period list (S4): the only other
// literal of the metrics collection. It hangs beside the metrics read and never captures a period
// token or a closing id, because it is a literal path of its own.
const metricsPeriodsPath = metricsCollectionPath + "/periods"

// The two literals of the administrator's consolidated read. They live here and not beside the other
// settlement paths because they are the only routes of that collection needing both stores: the selector of
// a branch is the purchase contract's and the numbers are the settlement contract's. The last-closing read
// is a literal of its own -- `branches/metrics`, with no branch segment -- and the range read is the same
// literal with its own query, so the two share one admission and can never be read as a branch id, which is
// exactly what makes them coexist with `branches/{branch}/metrics` beside them.
const (
	metricsBranchesPath = closingsCollectionPath + "/branches/metrics"
	// metricsBranchesPrefix is the branch segment those literals hang from: every consolidated path is this
	// prefix plus the one trailing word, and nothing else of the collection is claimed here.
	metricsBranchesPrefix = closingsCollectionPath + "/branches/"
	// metricsBranchWord is that trailing word: the literal that names the administrator's reads and never a
	// branch id, because a branch id is admitted by `closingPathBranch` and this word is not one.
	metricsBranchWord = "metrics"
)

// The two bounded facts of the range read's query: the transport limit above which a query is a framing
// error rather than a request, and the window the label states in words.
const (
	// metricsRangeQueryCeiling bounds the raw query of the range mode. The two bounds of a window are RFC3339
	// instants of at most a few dozen bytes each, so anything above this bound is not a window this contract
	// wrote and the request is refused before the window is even parsed.
	metricsRangeQueryCeiling = 512
	// metricsRangeDayLayout is the day-first date the range period states for each bound of its window: the
	// words the screen prints, and only ever rendered from the instants the database holds.
	metricsRangeDayLayout = "02/01/2006"
)

// metricsRangeZone is the calendar the range mode states its days in: Bolivia's, written as a fixed offset and
// never looked up by name. The production image is built from scratch with no time/tzdata, so
// time.LoadLocation would fail there while passing on a machine that has /usr/share/zoneinfo. Bolivia has not
// observed daylight saving since 1932, so one offset is the whole rule (S1, S4).
var metricsRangeZone = time.FixedZone("America/La_Paz", -4*60*60)

// The computed period this read publishes first: the window from the cut of the last closed
// settlement of the branch to the instant of the read (S3, S4). Its kind and its token are the same
// word, and it is this contract's own period -- never a fourth kind of the Compras selector, which
// keeps its three exactly as they are (S9).
const (
	metricsCurrentKind  purchases.PeriodKind = "current"
	metricsCurrentToken                      = "current"
	// metricsCurrentLabel is the exact words the selector and the chosen period state for it (S4).
	metricsCurrentLabel = "Desde el último corte"
	// metricsRangeKind is the calendar window of the consolidated read (S5b). It is a period of that screen and
	// of nothing else: the Compras selector keeps its three kinds exactly as they are (S9), and a range is
	// deliberately not one of them, because a calendar day is not a settlement.
	metricsRangeKind purchases.PeriodKind = "range"
)

// metricsRangeSource is the origin a range read states. The three origins the metrics contract already
// publishes are a closed acta, the live period and the whole history; a range is a fourth question -- what
// happened in these days -- so it states its own origin instead of borrowing the name of a document it never
// read (S5, S5b).
const metricsRangeSource = "range"

// metricsMoneyPattern and metricsSignedPattern admit the canonical money and difference text this
// contract publishes: exactly two decimals for an amount, with an optional sign only where a
// difference states one. Anything else is a shape this server never wrote.
var (
	metricsMoneyPattern  = regexp.MustCompile(`^\d{1,12}\.\d{2}$`)
	metricsSignedPattern = regexp.MustCompile(`^-?\d{1,12}\.\d{2}$`)
)

// metricsTodayMovements is the bound of the ledger list the drawer of today publishes: the read keeps
// the newest rows, so a long history can never flood the answer.
const metricsTodayMovements = 50

// NewWithMetrics mounts the metrics read beside the purchase and settlement contracts. It is a
// wrapper on purpose, exactly like the other contracts: the route is added without changing any
// existing constructor, and every other request is forwarded unchanged.
func NewWithMetrics(base http.Handler, service *auth.Service, cfg config.Auth,
	purchaseStore *purchases.Store, store *closings.Store) (http.Handler, error) {
	if base == nil || service == nil || purchaseStore == nil || store == nil {
		return nil, closings.ErrUnavailable
	}
	parsed, err := config.ParseAuth(config.LocalTrial, cfg.Origin, cfg.Listen, cfg.TLSCert, cfg.TLSKey)
	if err != nil || parsed != cfg {
		return nil, closings.ErrUnavailable
	}
	api := &API{service, cfg}
	mux := http.NewServeMux()
	mux.HandleFunc(metricsCollectionPath, api.metrics(purchaseStore, store))
	mux.HandleFunc(metricsPeriodsPath, api.metricsPeriods(purchaseStore))
	// The administrator's consolidated read is registered here, where both stores are in hand: its selector
	// is the named branch's own history and its numbers are that branch's own read, so a wrapper holding
	// only one of the two could not answer it (S1-S4). The route is a literal of its own and never the whole
	// collection: every other settlement request keeps flowing to the handler the settlement constructor
	// composed.
	mux.HandleFunc(closingsBranchMetricsPath, api.closingBranchMetrics(purchaseStore, store))
	// The two consolidated reads of every branch are registered on the same mux, and that is the point: the
	// last-closing literal and the range literal are the same path with and without a query, while the
	// wildcard of one branch lives beside them. Go's ServeMux gives the more specific literal precedence over
	// the wildcard, and a test drives both to prove it instead of trusting the comment; the admission of the
	// ambiguity discipline is the settlement contract's own and is reused for the three alike.
	mux.HandleFunc(metricsBranchesPath, api.closingBranchesMetrics(purchaseStore, store))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if metricsRoute(r.URL.Path) {
			// An ambiguous metrics path is refused here, before the handler can set its response headers,
			// exactly as the settlement wrapper refuses one: the consolidated read lives below the settlements
			// collection, so a doubled slash, a dot segment, a backslash, a NUL or an encoded alias is not_found
			// and never a cleaned path that reaches a different resource. The discipline is that contract's own
			// and is reused instead of restated.
			if !closingPath(r) {
				failure(w, 404, "not_found")
				return
			}
			mux.ServeHTTP(w, r)
			return
		}
		base.ServeHTTP(w, r)
	}), nil
}

// metricsRoute reports whether this path is one of the reads of this contract: the branch's own metrics,
// the administrator's read of one named branch, and the administrator's consolidated reads of every branch.
// It is deliberately narrow -- the exact literal of the first, the five segments of the second and the one
// literal of the third -- because the rest of the settlements collection still belongs to the settlement
// wrapper and has to keep flowing there. Claiming `/api/closings/branches/` whole would make this wrapper the
// owner of a path the settlement contract answers, which is why the consolidated literal is named in so many
// words and never matched by a prefix.
func metricsRoute(path string) bool {
	if path == metricsCollectionPath || path == metricsPeriodsPath || path == metricsBranchesPath {
		return true
	}
	trimmed, ok := strings.CutPrefix(path, metricsBranchesPrefix)
	if !ok {
		return false
	}
	branch, rest, ok := strings.Cut(trimmed, "/")
	// A branch segment that is empty is the last-closing literal, which is admitted above and never a
	// wildcard match: the doubled slash that would spell it here is refused by the ambiguity discipline
	// before it reaches this function's answer, and `metricsBranchesPath` is the only spelling of it.
	return ok && branch != "" && rest == metricsBranchWord
}

// metrics serves the metrics of one period of the actor's own branch. The selector is the one the
// Compras contract publishes, so the two screens offer the same periods in the same order; the
// pending balance is not a period and is not offered here.
func (a *API) metrics(purchaseStore *purchases.Store, store *closings.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !method(w, r, http.MethodGet) {
			return
		}
		actor, ok := a.inventoryIdentity(w, r)
		if !ok {
			return
		}
		selection, err := metricsPeriodQuery(r.URL.RawQuery)
		if err != nil {
			metricsFailure(w, err)
			return
		}
		// The computed window is this contract's own period and names no settlement, so it is resolved
		// before the Compras selector is asked (S3): the selector is read for the list the branch already
		// has and the window is placed in front of it.
		window := selection.Kind == metricsCurrentKind
		if window {
			selection = purchases.PeriodSelection{Kind: purchases.PeriodAll}
		}
		periods, period, err := purchaseStore.ResolvePeriod(r.Context(), actor, selection)
		if err != nil {
			metricsFailure(w, err)
			return
		}
		// A pending balance is material bought and not yet taken to the warehouse: it is not a
		// stretch of time, so it has no sales, no drawer and no envelope to state.
		if period.Kind == purchases.PeriodPending {
			failure(w, 400, "invalid_request")
			return
		}
		// The window is placed in front of the selector on every read, not only when it is asked for:
		// a period the branch can choose has to be published by the read that offers it (S4). When a
		// live settlement exists, or the branch never closed one, the window does not exist and the
		// selector is the one the branch already has.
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
		result, err := store.Metrics(r.Context(), actor, chosen)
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

// metricsPeriodsQuery is one request of the branch's period list: the search already trimmed and the
// page in the frozen bound, both judged before the store is asked.
type metricsPeriodsQuery struct {
	Search string
	Page   int
}

// metricsPeriodsQueryOf reads the query of the new read: optional `search` and optional `page`, each
// at most once and in its canonical spelling. Repeated, unknown, empty, padded or encoded-alias keys
// and values are rejections, never defaults; only the free-text search is unescaped, and it is
// validated as UTF-8 without NUL, trimmed and bounded to 128 characters. Absent, empty and blank
// searches are no filter, and page defaults to 1.
func metricsPeriodsQueryOf(raw string, force bool) (metricsPeriodsQuery, error) {
	query := metricsPeriodsQuery{Page: 1}
	if raw == "" {
		if force {
			return metricsPeriodsQuery{}, purchases.ErrInvalid
		}
		return query, nil
	}
	if len(raw) > 4096 {
		return metricsPeriodsQuery{}, purchases.ErrInvalid
	}
	seen := make(map[string]bool)
	for _, part := range strings.Split(raw, "&") {
		key, value, ok := strings.Cut(part, "=")
		if !ok || key == "" || seen[key] {
			return metricsPeriodsQuery{}, purchases.ErrInvalid
		}
		seen[key] = true
		switch key {
		case "search":
			decoded, err := url.QueryUnescape(value)
			if err != nil || !utf8.ValidString(decoded) || strings.ContainsRune(decoded, 0) {
				return metricsPeriodsQuery{}, purchases.ErrInvalid
			}
			trimmed := strings.TrimSpace(decoded)
			if utf8.RuneCountInString(trimmed) > purchases.MaxPeriodSearch {
				return metricsPeriodsQuery{}, purchases.ErrInvalid
			}
			query.Search = trimmed
		case "page":
			page, err := closingPathID(value, closingMaxPage)
			if err != nil {
				return metricsPeriodsQuery{}, purchases.ErrInvalid
			}
			query.Page = int(page)
		default:
			return metricsPeriodsQuery{}, purchases.ErrInvalid
		}
	}
	if query.Page < 1 || query.Page > closingMaxPage {
		return metricsPeriodsQuery{}, purchases.ErrInvalid
	}
	return query, nil
}

// metricsPeriodsDTO is the whole answer of the branch's period list (S4): the accepted search, the
// page contract, the filtered total, the fixed anchors and one page of closed settlements. The keys
// are exactly these six, in the order the design states them.
type metricsPeriodsDTO struct {
	Search   string              `json:"search"`
	Page     int                 `json:"page"`
	PageSize int                 `json:"page_size"`
	Total    int64               `json:"total"`
	Pinned   []purchasePeriodDTO `json:"pinned"`
	Periods  []purchasePeriodDTO `json:"periods"`
}

// metricsPeriods serves the branch's own searchable, paginated period list (S4): a read-only GET
// with the same identity as GET /api/metrics (branch account only, no CSRF because it writes
// nothing). The query is judged before the store is asked and every answer fails closed if the
// store's page is not the shape this contract writes.
func (a *API) metricsPeriods(purchaseStore *purchases.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !method(w, r, http.MethodGet) {
			return
		}
		actor, ok := a.inventoryIdentity(w, r)
		if !ok {
			return
		}
		// The base wrapper publishes this token for a session that still must change its password;
		// this route is mounted beside it in the metrics wrapper, so the same refusal is stated here.
		if actor.MustChangePassword {
			failure(w, 403, "password_change_required")
			return
		}
		query, err := metricsPeriodsQueryOf(r.URL.RawQuery, r.URL.ForceQuery)
		if err != nil {
			metricsFailure(w, err)
			return
		}
		page, err := purchaseStore.PeriodsPage(r.Context(), actor,
			purchases.PeriodPageQuery{Search: query.Search, Page: query.Page})
		if err != nil {
			metricsFailure(w, err)
			return
		}
		record, err := metricsPeriodsPageRecord(page)
		if err != nil {
			metricsFailure(w, err)
			return
		}
		respond(w, 200, record)
	}
}

// metricsPeriodsPageRecord admits one page of the period list whole: the accepted search, the fixed
// page contract, non-negative total, the pinned anchors in their frozen order and at most one page
// of closed settlements descending by cut and id. A page this server could not have written fails
// closed instead of reaching the screen.
func metricsPeriodsPageRecord(page purchases.PeriodPage) (metricsPeriodsDTO, error) {
	unavailable := func() (metricsPeriodsDTO, error) {
		return metricsPeriodsDTO{}, purchases.ErrUnavailable
	}
	if !purchaseText(page.Search) ||
		utf8.RuneCountInString(page.Search) > purchases.MaxPeriodSearch ||
		strings.TrimSpace(page.Search) != page.Search ||
		page.Page < 1 || page.Page > closingMaxPage ||
		page.PageSize != purchases.PeriodPageSize || page.Total < 0 ||
		len(page.Periods) > page.PageSize {
		return unavailable()
	}
	offset := int64(page.Page-1) * int64(page.PageSize)
	if len(page.Periods) > 0 &&
		(offset >= page.Total || int64(len(page.Periods)) > page.Total-offset) {
		return unavailable()
	}
	pinned, err := metricsPinnedPeriodRecords(page.Pinned)
	if err != nil {
		return unavailable()
	}
	periods := make([]purchasePeriodDTO, 0, len(page.Periods))
	var previousCut time.Time
	var previousID int64
	for _, period := range page.Periods {
		if period.Kind != purchases.PeriodSettlement || period.To == nil || period.To.IsZero() {
			return unavailable()
		}
		record, err := metricsPeriodEntry(period)
		if err != nil || record.ClosingID == nil || *record.ClosingID < 1 {
			return unavailable()
		}
		if previousID > 0 && (period.To.After(previousCut) ||
			(period.To.Equal(previousCut) && *record.ClosingID >= previousID)) {
			return unavailable()
		}
		previousCut, previousID = *period.To, *record.ClosingID
		periods = append(periods, record)
	}
	return metricsPeriodsDTO{Search: page.Search, Page: page.Page, PageSize: page.PageSize,
		Total: page.Total, Pinned: pinned, Periods: periods}, nil
}

// metricsPinnedPeriodRecords admits the fixed anchors of the branch's period list: only the four
// anchor kinds, each at most once, in the selector's frozen order (computed window, live period,
// pending balance, whole history) with the pending balance and the whole history always present.
func metricsPinnedPeriodRecords(periods []purchases.Period) ([]purchasePeriodDTO, error) {
	unavailable := func() ([]purchasePeriodDTO, error) {
		return nil, purchases.ErrUnavailable
	}
	rank := map[purchases.PeriodKind]int{
		metricsCurrentKind:      0,
		purchases.PeriodOpen:    1,
		purchases.PeriodPending: 2,
		purchases.PeriodAll:     3,
	}
	published := make([]purchasePeriodDTO, 0, len(periods))
	last := -1
	pending, all := false, false
	for _, period := range periods {
		position, ok := rank[period.Kind]
		if !ok || position <= last {
			return unavailable()
		}
		last = position
		record, err := metricsPeriodEntry(period)
		if err != nil {
			return unavailable()
		}
		if period.Kind == purchases.PeriodPending {
			pending = true
		}
		if period.Kind == purchases.PeriodAll {
			all = true
		}
		published = append(published, record)
	}
	if !pending || !all || len(published) == 0 {
		return unavailable()
	}
	return published, nil
}

// metricsPeriodQuery reads the period of the wire: the same tokens the Compras contract reads plus the
// one computed window of this read, with nothing else admitted. A bare separator is an ambiguous
// framing, never the default period, a query without a period reads the whole history, and every part
// of the query is judged -- a repeated or foreign key is a rejection, never the first one that happens
// to be a period.
func metricsPeriodQuery(raw string) (purchases.PeriodSelection, error) {
	selection := purchases.PeriodSelection{Kind: purchases.PeriodAll}
	if raw == "" {
		return selection, nil
	}
	if len(raw) > 512 {
		return purchases.PeriodSelection{}, purchases.ErrInvalid
	}
	seen := false
	for _, part := range strings.Split(raw, "&") {
		key, value, ok := strings.Cut(part, "=")
		if !ok || key != "period" || value == "" || seen {
			return purchases.PeriodSelection{}, purchases.ErrInvalid
		}
		read, err := metricsPeriodToken(value)
		if err != nil {
			return purchases.PeriodSelection{}, err
		}
		selection, seen = read, true
	}
	if !seen {
		return purchases.PeriodSelection{}, purchases.ErrInvalid
	}
	return selection, nil
}

// metricsPeriodToken reads one period token: the computed window is this contract's own and every
// other token is judged by the Compras contract's own parser, so the two selectors can never admit a
// different set of settlements.
func metricsPeriodToken(value string) (purchases.PeriodSelection, error) {
	if value == metricsCurrentToken {
		return purchases.PeriodSelection{Kind: metricsCurrentKind}, nil
	}
	return purchasePeriodQuery(value)
}

// metricsCurrentPeriod places the computed window in front of the selector the branch already has and
// returns it as the chosen period (S4). The window is published only when the branch has a closed
// settlement to start from and no live one: a live settlement already covers that same stretch of time
// as «En curso», and offering both would be the same number twice. Otherwise it is not published at all
// and asking for it is a period the branch does not have (S4, S7).
func metricsCurrentPeriod(periods []purchases.Period) ([]purchases.Period, purchases.Period, error) {
	var cut *time.Time
	for _, period := range periods {
		switch {
		case period.Kind == purchases.PeriodOpen:
			return nil, purchases.Period{}, closings.ErrNotFound
		case period.Kind == purchases.PeriodSettlement && cut == nil:
			// The selector is newest first, so the first closed settlement is the last one of the branch
			// and its cut is where the window starts.
			cut = period.To
		}
	}
	if cut == nil || cut.IsZero() {
		return nil, purchases.Period{}, closings.ErrNotFound
	}
	from := *cut
	window := purchases.Period{Kind: metricsCurrentKind, From: &from, Label: metricsCurrentLabel}
	return append([]purchases.Period{window}, periods...), window, nil
}

// metricsRangeQuery reads the window of the calendar mode: exactly `from` and `to`, each once, each an
// RFC3339 instant, from strictly before to, and nothing else at all. Every part of the query is judged --
// a missing key, a repeated one, an empty value, a foreign key, a bare separator, an instant that does not
// parse and an inverted or empty window are all refusals -- because a window this server happened to parse is
// not the same thing as a window the client asked for (S5b). The bytes are read as they arrive and never
// decoded: an encoded spelling of a bound is an alias this contract does not write, and the offset of a zone
// is the sign it states.
func metricsRangeQuery(raw string) (time.Time, time.Time, error) {
	invalid := func() (time.Time, time.Time, error) {
		return time.Time{}, time.Time{}, purchases.ErrInvalid
	}
	if raw == "" || len(raw) > metricsRangeQueryCeiling {
		return invalid()
	}
	var from, to *time.Time
	for _, part := range strings.Split(raw, "&") {
		key, value, ok := strings.Cut(part, "=")
		if !ok || value == "" {
			return invalid()
		}
		var bound **time.Time
		switch key {
		case "from":
			bound = &from
		case "to":
			bound = &to
		default:
			return invalid()
		}
		if *bound != nil {
			return invalid()
		}
		moment, err := time.Parse(time.RFC3339, value)
		if err != nil || moment.IsZero() {
			return invalid()
		}
		*bound = &moment
	}
	if from == nil || to == nil || !from.Before(*to) {
		return invalid()
	}
	return *from, *to, nil
}

// metricsRangeSelector is the whole selector of a range read: one period that names the window and nothing
// else, so a row cannot offer a settlement it did not read. The period states both bounds as the instants the
// request stated and labels them with the Bolivia calendar days they cover, which is the one thing a reader of
// a range needs and a settlement's cut cannot give -- a cut is an instant of a document and a range is a
// stretch of the calendar (S5, S5b). The days are rendered from the same instants that are published beside
// them and in the fixed Bolivia offset those days are read in, so the words and the numbers can never disagree
// (S1, S3).
func metricsRangeSelector(from, to time.Time) ([]purchases.Period, purchases.Period, error) {
	start, end := from, to
	if start.IsZero() || end.IsZero() || !start.Before(end) {
		return nil, purchases.Period{}, purchases.ErrInvalid
	}
	period := purchases.Period{Kind: metricsRangeKind, From: &start, To: &end,
		Label: "Del " + start.In(metricsRangeZone).Format(metricsRangeDayLayout) + " al " +
			end.In(metricsRangeZone).Format(metricsRangeDayLayout)}
	return []purchases.Period{period}, period, nil
}

// metricsFailure publishes the domain's own decision: an invalid request names the request, a
// foreign branch is forbidden, a settlement of another branch is not found, and anything unexpected
// fails closed instead of leaking a driver decision.
func metricsFailure(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, purchases.ErrInvalid):
		failure(w, 400, "invalid_request")
	case errors.Is(err, purchases.ErrForbidden), errors.Is(err, closings.ErrForbidden):
		failure(w, 403, "forbidden")
	case errors.Is(err, purchases.ErrNotFound), errors.Is(err, closings.ErrNotFound):
		failure(w, 404, "not_found")
	default:
		failure(w, 503, "service_unavailable")
	}
}

// metricsDTO is the whole answer of one period: the period that was chosen, where its numbers came
// from, and the accounts themselves. A null account is a period that has none, never a zero: the
// history states no drawer, and a period whose successor was not opened states no replacement. The
// metrics answer no longer publishes the period selector (S5): the chosen period is still validated
// against the branch's periods, and the selector list is read from GET /api/metrics/periods.
type metricsDTO struct {
	Period    purchasePeriodDTO    `json:"period"`
	Source    string               `json:"source"`
	Sales     metricsSalesDTO      `json:"sales"`
	Cash      *metricsCashDTO      `json:"cash"`
	Fund      *metricsFundDTO      `json:"fund"`
	Materials *metricsMaterialsDTO `json:"materials"`
	Top       []metricsModelDTO    `json:"top_models"`
	Stock     metricsStockDTO      `json:"stock"`
	// Today is never null: the drawer of the branch today exists whether or not the period on
	// screen has one (S12). Neither is FundToday, the second money box of the branch, which has no
	// other screen to be read from (S15).
	Today     metricsTodayDTO     `json:"today"`
	FundToday metricsFundTodayDTO `json:"fund_today"`
}

// metricsMovementDTO is one row of the branch's cash ledger after the last cut: the kind the ledger
// writes, the amount it states, the effect signed the way the drawer moves and the instant it happened.
// Effective is the very term the expectation of the window sums, so a screen can state a correction as
// money coming back instead of as a second expense (S4, S13).
type metricsMovementDTO struct {
	Kind   string `json:"kind"`
	Amount string `json:"amount"`
	// Effective is positive into the drawer and negative out of it; a correction carries the opposite
	// direction of the movement it answers (S6).
	Effective  string `json:"effective"`
	OccurredAt string `json:"occurred_at"`
}

// metricsTodayDTO is the drawer of today: the cut it starts from -- null for a branch that never
// closed a settlement -- the three terms of the drawer's own identity, the expectation they produce and
// the ledger rows of the window with their signed effect (S4, S12-S13).
type metricsTodayDTO struct {
	Since    *string `json:"since"`
	Opening  string  `json:"opening"`
	Sales    string  `json:"sales"`
	Expenses string  `json:"expenses"`
	// Effective is the signed sum of every movement of the window that belongs to no settlement: the
	// third term of the identity, opening + sales + effective = expected (S4, S13).
	Effective string `json:"effective"`
	Expected  string `json:"expected"`
	// The rate is null for a branch the warehouse never configured: the absence of a rate is a state
	// of its own and never a zero percentage (S20). Sold is every sale of the window, and CommissionBase
	// is the battery sales of that same window -- the amount the commission was computed on, which
	// `sold` is not (S1, S2, S4). Commission is what the branch is earning -- not what it holds: the
	// amount is settled when the settlement is proposed and until then it is a projection, pinned by
	// the identity that produces it (S18, S19).
	Rate           *string              `json:"rate"`
	Sold           string               `json:"sold"`
	CommissionBase string               `json:"commission_base"`
	Commission     string               `json:"commission"`
	Movements      []metricsMovementDTO `json:"movements"`
}

// metricsFundTodayDTO is the purchase envelope of today: the cut its window starts from -- null for a
// branch that never closed a settlement -- what the last closure left in it, the cash the branch spent
// on purchases after that cut, the signed effect of the movements of that same window, the balance the
// book holds and the volume those documents bought (S15-S17). The balance and the window's effect are
// signed; the counts are not. `balance` is the book's own sum and `effective` the term that, added to
// `opening`, produces it: `purchases` is the cash of the window's documents, a volume and not the second
// term of the balance.
type metricsFundTodayDTO struct {
	Since      *string `json:"since"`
	Opening    string  `json:"opening"`
	Purchases  string  `json:"purchases"`
	Effective  string  `json:"effective"`
	Balance    string  `json:"balance"`
	Documents  int64   `json:"documents"`
	UsedUnits  int64   `json:"used_units"`
	ScrapMilli int64   `json:"scrap_milli"`
}

type metricsSalesDTO struct {
	Total string `json:"total"`
	// Batteries is the part of Total the period sold as batteries, and never the total itself: the client
	// states the rest as other products (S2, S3).
	Batteries  string `json:"batteries"`
	Cash       string `json:"cash"`
	Card       string `json:"card"`
	Transfer   string `json:"transfer"`
	Cheque     string `json:"cheque"`
	Commission string `json:"commission"`
	Sales      int64  `json:"sales"`
	Units      int64  `json:"units"`
}

type metricsCashDTO struct {
	Opening  string `json:"opening"`
	Sales    string `json:"sales"`
	Expenses string `json:"expenses"`
	// Effective is the signed effect of every movement of the window that belongs to no settlement: the third
	// term of the drawer's identity, opening + sales + effective = expected. `expenses` is the net of the
	// `gasto` rows ALONE -- the return of a sale is money out and no expense of the branch -- so it is never a
	// term of that identity and never a way for a client to rederive the expectation (S17).
	Effective  string  `json:"effective"`
	Expected   string  `json:"expected"`
	Counted    *string `json:"counted"`
	Difference *string `json:"difference"`
}

type metricsFundDTO struct {
	Opening     string  `json:"opening"`
	Purchases   string  `json:"purchases"`
	Expected    string  `json:"expected"`
	Counted     *string `json:"counted"`
	Difference  *string `json:"difference"`
	Replacement *string `json:"replacement"`
}

type metricsMaterialDTO struct {
	MaterialID int64  `json:"material_id"`
	Material   string `json:"material"`
	Bought     int64  `json:"bought_milli"`
	Delivered  *int64 `json:"delivered_milli"`
}

type metricsMaterialsDTO struct {
	Used           int64                `json:"used_units"`
	UsedDelivered  *int64               `json:"used_delivered_units"`
	Scrap          int64                `json:"scrap_milli"`
	ScrapDelivered *int64               `json:"scrap_delivered_milli"`
	Materials      []metricsMaterialDTO `json:"materials"`
}

// metricsModelDTO is one row of the ranking, discriminated by its own shape and never by a tag beside
// it: a battery carries the six keys it always published -- its catalogue entry, its brand, its model,
// its capacity, its units and its money -- and an other product carries its free name where the battery
// carries its identity, with no battery key at all. A product never publishes a capacity, because it
// has none and a number nobody stored would read as if the catalogue had one; the row's own volume is
// the same for both kinds (S6).
type metricsModelDTO struct {
	CatalogEntryID int64   `json:"catalog_entry_id"`
	Brand          *string `json:"brand,omitempty"`
	Model          *string `json:"model,omitempty"`
	Capacity       *string `json:"capacity_ah,omitempty"`
	Name           *string `json:"name,omitempty"`
	Units          int64   `json:"units"`
	Money          string  `json:"money"`
}

type metricsStockDTO struct {
	Units int64 `json:"units"`
}

// metricsRecord admits the read and renders it. The selector is published without the pending
// balance, in its frozen order, and the chosen period must be one of the entries published, so the
// screen can never say it is showing a period the selector does not offer.
func metricsRecord(periods []purchases.Period, chosen purchases.Period,
	metrics closings.Metrics) (metricsDTO, error) {
	selector, err := metricsPeriodsRecord(periods)
	if err != nil {
		return metricsDTO{}, err
	}
	period, err := metricsPeriodEntry(chosen)
	if err != nil {
		return metricsDTO{}, err
	}
	offered := false
	for _, entry := range selector {
		if entry.key() == period.key() {
			offered = true
			break
		}
	}
	if !offered {
		return metricsDTO{}, closings.ErrUnavailable
	}
	// The origin is judged by the kind of period that was chosen, so a range can never widen what a settlement
	// is allowed to publish: the three origins of a settlement read stay exactly as they were, and the range's
	// own origin is admitted only for the range's own period (S5b).
	if chosen.Kind != metricsRangeKind {
		if !metricsSourceValid(metrics.Source) {
			return metricsDTO{}, closings.ErrUnavailable
		}
	}
	// The computed window is a period without an acta and it is never a frozen one: its origin is the
	// live read, the three accounts a closure states are null, and the money it publishes is the total
	// the same answer says the branch sold since the last cut, so the screen cannot contradict itself
	// (S5, S6).
	if chosen.Kind == metricsCurrentKind && (metrics.Source != "live" || metrics.Cash != nil ||
		metrics.Fund != nil || metrics.Materials != nil || metrics.Sales.Total != metrics.Today.Sold) {
		return metricsDTO{}, closings.ErrUnavailable
	}
	// A range is a window and never a document, so it states its own origin and the three accounts a
	// closure counts are null: there is no drawer to count, no envelope to settle and no material sheet to
	// deliver inside a stretch of the calendar, and a zero would read as an acta in which all three were
	// zero (S5, S5b, S9). The money of a range is its own, so no identity of a settlement is restated here.
	if chosen.Kind == metricsRangeKind && (metrics.Source != metricsRangeSource || metrics.Cash != nil ||
		metrics.Fund != nil || metrics.Materials != nil) {
		return metricsDTO{}, closings.ErrUnavailable
	}
	sales, err := metricsSalesRecord(metrics.Sales)
	if err != nil {
		return metricsDTO{}, err
	}
	today, err := metricsTodayRecord(metrics.Today)
	if err != nil {
		return metricsDTO{}, err
	}
	fundToday, err := metricsFundTodayRecord(metrics.FundToday)
	if err != nil {
		return metricsDTO{}, err
	}
	record := metricsDTO{Period: period, Source: metrics.Source,
		Sales: sales, Top: make([]metricsModelDTO, 0, len(metrics.Top)),
		Stock: metricsStockDTO{Units: metrics.Stock.Units}, Today: today, FundToday: fundToday}
	if record.Stock.Units < 0 {
		return metricsDTO{}, closings.ErrUnavailable
	}
	if metrics.Cash != nil {
		cash, err := metricsCashRecord(*metrics.Cash)
		if err != nil {
			return metricsDTO{}, err
		}
		record.Cash = &cash
	}
	if metrics.Fund != nil {
		fund, err := metricsFundRecord(*metrics.Fund)
		if err != nil {
			return metricsDTO{}, err
		}
		record.Fund = &fund
	}
	if metrics.Materials != nil {
		materials, err := metricsMaterialsRecord(*metrics.Materials)
		if err != nil {
			return metricsDTO{}, err
		}
		record.Materials = &materials
	}
	for _, model := range metrics.Top {
		entry, err := metricsModelRecord(model)
		if err != nil {
			return metricsDTO{}, err
		}
		record.Top = append(record.Top, entry)
	}
	return record, nil
}

// metricsPeriodsRecord publishes the selector of the metrics read: the computed window when the branch
// can publish it, then every closed settlement newest first, then the live one, then the whole history.
// The pending balance is left out because it is not a period, and a list that repeats an entry is not a
// selector this domain wrote. The frozen order is checked here and not assumed: the window is published
// first and only beside a closed settlement with no live one covering it (S4), the settlements descend
// strictly by their own id, the live period comes after every settlement and at most once, and the whole
// history closes the list, so a screen can never offer a period beside the one it is showing.
func metricsPeriodsRecord(periods []purchases.Period) ([]purchasePeriodDTO, error) {
	unavailable := func() ([]purchasePeriodDTO, error) { return nil, purchases.ErrUnavailable }
	published := make([]purchasePeriodDTO, 0, len(periods))
	seen := make(map[purchasePeriodKey]bool, len(periods))
	previousSettlement := int64(math.MaxInt64)
	open, windowed, settled := false, false, false
	for i, period := range periods {
		if period.Kind == purchases.PeriodPending {
			continue
		}
		record, err := metricsPeriodEntry(period)
		if err != nil {
			return unavailable()
		}
		switch period.Kind {
		case metricsRangeKind:
			// A range's selector is one entry and nothing else: a window is the whole question the read
			// answered, so a second period beside it -- or a range that is not the only one -- is a selector
			// this server never wrote (S5b).
			if len(periods) != 1 {
				return unavailable()
			}
		case metricsCurrentKind:
			// The computed window is the first entry of the selector and it is published once: nothing
			// is offered before it, because it is the window the branch is living (S4).
			if windowed || len(published) != 0 {
				return unavailable()
			}
			windowed = true
		case purchases.PeriodSettlement:
			// The selector is ordered by the cut, which is also the order of the ids: a
			// settlement that does not descend is not a history this domain wrote, and neither
			// is a closed one after the live period, because the live one is the newest.
			if open || *record.ClosingID >= previousSettlement {
				return unavailable()
			}
			previousSettlement, settled = *record.ClosingID, true
		case purchases.PeriodOpen:
			// The branch is inside one settlement at a time, so a second live period is not a
			// state this domain wrote.
			if open {
				return unavailable()
			}
			open = true
		case purchases.PeriodAll:
			// The whole history is what closes the selector: nothing is offered after it.
			if i != len(periods)-1 {
				return unavailable()
			}
		}
		if key := record.key(); seen[key] {
			return unavailable()
		} else {
			seen[key] = true
		}
		published = append(published, record)
	}
	if len(published) == 0 ||
		(published[0].Kind != string(metricsRangeKind) &&
			published[len(published)-1].Kind != string(purchases.PeriodAll)) {
		return unavailable()
	}
	// The window is offered only when it exists: a branch with no closed settlement has no cut to start
	// from, and a live settlement already covers that same window as «En curso» (S4).
	if windowed && (open || !settled) {
		return unavailable()
	}
	return published, nil
}

// metricsPeriodEntry admits one period of the selector and renders it: the computed window is this
// read's own kind and every settlement is the Compras contract's, judged by its own record.
func metricsPeriodEntry(period purchases.Period) (purchasePeriodDTO, error) {
	switch period.Kind {
	case metricsCurrentKind:
		return metricsCurrentPeriodRecord(period)
	case metricsRangeKind:
		return metricsRangePeriodRecord(period)
	}
	return purchasePeriodRecord(period)
}

// metricsRangePeriodRecord publishes the calendar window of a range read (S5b): its two bounds as the
// instants the request stated, the words of the Bolivia days they cover, and no settlement, because a range
// names no document. The label is rebuilt here instead of trusted, so a period whose words disagree with its
// own bounds is a shape this contract never wrote and fails closed instead of printing two versions of one
// window. The days are Bolivia's -- the fixed offset and never a named-zone lookup -- so the words name the same
// days the instants cover for the operator who typed them (S1, S3, S4).
func metricsRangePeriodRecord(period purchases.Period) (purchasePeriodDTO, error) {
	unavailable := func() (purchasePeriodDTO, error) {
		return purchasePeriodDTO{}, purchases.ErrUnavailable
	}
	if period.ClosingID != nil || period.From == nil || period.To == nil ||
		period.From.IsZero() || period.To.IsZero() || !period.From.Before(*period.To) {
		return unavailable()
	}
	from, ok := purchaseMoment(*period.From)
	if !ok {
		return unavailable()
	}
	to, ok := purchaseMoment(*period.To)
	if !ok {
		return unavailable()
	}
	expected := "Del " + period.From.In(metricsRangeZone).Format(metricsRangeDayLayout) + " al " +
		period.To.In(metricsRangeZone).Format(metricsRangeDayLayout)
	if period.Label != expected {
		return unavailable()
	}
	return purchasePeriodDTO{Kind: string(metricsRangeKind), From: &from, To: &to,
		Label: period.Label}, nil
}

// metricsCurrentPeriodRecord publishes the computed window (S4): the exact words the selector states for
// it, where it starts -- the cut of the last closed settlement -- and no end, because it ends at the
// instant of the read. It names no settlement, so it states no closing id and no `to`; a window that
// names a document is a period this read never offered.
func metricsCurrentPeriodRecord(period purchases.Period) (purchasePeriodDTO, error) {
	unavailable := func() (purchasePeriodDTO, error) {
		return purchasePeriodDTO{}, purchases.ErrUnavailable
	}
	if period.Label != metricsCurrentLabel || period.ClosingID != nil || period.From == nil ||
		period.To != nil || period.From.IsZero() {
		return unavailable()
	}
	from, ok := purchaseMoment(*period.From)
	if !ok {
		return unavailable()
	}
	return purchasePeriodDTO{Kind: string(metricsCurrentKind), From: &from, Label: period.Label}, nil
}

// metricsSourceValid admits the three origins a settlement read publishes: the closed acta, the live period
// and the whole history. The calendar window is deliberately absent: it is a fourth question with its own
// origin, and admitting it here would let a settlement publish the name of a range, which is exactly the
// widening this read cannot make (S5b).
func metricsSourceValid(source string) bool {
	return source == "settlement" || source == "live" || source == "history"
}

// metricsSalesRecord renders the money and the volume of a period, admitting only canonical text
// and non-negative counts.
func metricsSalesRecord(sales closings.MetricsSales) (metricsSalesDTO, error) {
	amounts := []closings.Money{sales.Total, sales.Batteries, sales.Cash, sales.Card, sales.Transfer,
		sales.Cheque, sales.Commission}
	for _, amount := range amounts {
		if !metricsMoneyPattern.MatchString(string(amount)) {
			return metricsSalesDTO{}, closings.ErrUnavailable
		}
	}
	if sales.Sales < 0 || sales.Units < 0 {
		return metricsSalesDTO{}, closings.ErrUnavailable
	}
	// The battery share is a part of the period: a share above the total is a number this read could not
	// have produced, so the whole answer fails closed instead of publishing it (S3).
	total, okTotal := metricsSignedCents(closings.Signed(sales.Total))
	batteries, okBatteries := metricsSignedCents(closings.Signed(sales.Batteries))
	if !okTotal || !okBatteries || batteries > total {
		return metricsSalesDTO{}, closings.ErrUnavailable
	}
	return metricsSalesDTO{Total: string(sales.Total), Batteries: string(sales.Batteries),
		Cash: string(sales.Cash), Card: string(sales.Card), Transfer: string(sales.Transfer),
		Cheque: string(sales.Cheque), Commission: string(sales.Commission), Sales: sales.Sales,
		Units: sales.Units}, nil
}

// metricsCashRecord renders the drawer of one period and admits every value of it: the three amounts are
// canonical money, the signed effect is canonical signed money, the expectation is exactly
// opening + sales + effective -- the drawer's ONE rule, applied by the store's own function, so a card whose
// terms do not produce it is a number this read could not have written -- and the count and the difference
// are present together or not at all (S4, S13, S17).
func metricsCashRecord(cash closings.MetricsCash) (metricsCashDTO, error) {
	unavailable := func() (metricsCashDTO, error) { return metricsCashDTO{}, closings.ErrUnavailable }
	for _, amount := range []closings.Money{cash.Opening, cash.Sales, cash.Expenses} {
		if !metricsMoneyPattern.MatchString(string(amount)) {
			return unavailable()
		}
	}
	if !metricsSignedPattern.MatchString(string(cash.Effective)) ||
		!metricsSignedPattern.MatchString(string(cash.Expected)) {
		return unavailable()
	}
	expected, err := closings.DrawerExpected(cash.Opening, cash.Sales, cash.Effective)
	if err != nil || expected != cash.Expected {
		return unavailable()
	}
	record := metricsCashDTO{Opening: string(cash.Opening), Sales: string(cash.Sales),
		Expenses: string(cash.Expenses), Effective: string(cash.Effective),
		Expected: string(cash.Expected)}
	if cash.Counted != nil {
		if !metricsMoneyPattern.MatchString(string(*cash.Counted)) {
			return unavailable()
		}
		counted := string(*cash.Counted)
		record.Counted = &counted
	}
	if cash.Difference != nil {
		if !metricsSignedPattern.MatchString(string(*cash.Difference)) {
			return unavailable()
		}
		difference := string(*cash.Difference)
		record.Difference = &difference
	}
	return record, nil
}

// metricsTodayRecord renders the drawer of today and admits every value of it: the cut is an
// RFC3339 instant or null, the amounts and the signed effect are canonical money, the expectation is
// exactly opening + sales + effective, and every movement is one of the four kinds the ledger writes
// with a positive amount, the effect its kind states and a real moment. The list is bounded and ordered
// oldest first, because a list the server never wrote is another answer (S4, S13).
func metricsTodayRecord(today closings.MetricsToday) (metricsTodayDTO, error) {
	unavailable := func() (metricsTodayDTO, error) { return metricsTodayDTO{}, closings.ErrUnavailable }
	record := metricsTodayDTO{Opening: string(today.Opening), Sales: string(today.Sales),
		Expenses: string(today.Expenses), Effective: string(today.Effective),
		Expected:  string(today.Expected),
		Movements: make([]metricsMovementDTO, 0, len(today.Movements))}
	for _, amount := range []closings.Money{today.Opening, today.Sales, today.Expenses} {
		if !metricsMoneyPattern.MatchString(string(amount)) {
			return unavailable()
		}
	}
	if !metricsSignedPattern.MatchString(string(today.Effective)) ||
		!metricsSignedPattern.MatchString(string(today.Expected)) {
		return unavailable()
	}
	// The expectation is the drawer's ONE rule over every term of the window -- the opening it inherited,
	// the cash its sales collected and the signed effect of its movements -- applied by the store's own
	// function: a drawer whose terms do not produce it is a number this read could not have written (S4,
	// S13).
	judged, err := closings.DrawerExpected(today.Opening, today.Sales, today.Effective)
	if err != nil || judged != today.Expected {
		return unavailable()
	}
	// The commission is the settlement's own rule applied to the window the branch is living: its
	// configured rate times the batteries it sold there -- never the whole sale, because an other
	// product earns no commission (S1, S2) -- rounded once. A branch the warehouse never gave a rate
	// to earns nothing and states a null rate, never a zero percentage that would read as a rate
	// (S20); a rate that produces a different commission, or a commission with no rate behind it, is
	// a number this read could not have written (S18).
	for _, amount := range []closings.Money{today.Sold, today.CommissionBase} {
		if !metricsMoneyPattern.MatchString(string(amount)) {
			return unavailable()
		}
	}
	record.Sold, record.CommissionBase = string(today.Sold), string(today.CommissionBase)
	record.Commission = "0.00"
	if today.Rate != nil {
		rate, err := closings.ParsePercent(string(*today.Rate))
		if err != nil {
			return unavailable()
		}
		commission, err := closings.Commission(today.CommissionBase, rate)
		if err != nil || string(commission) != string(today.Commission) {
			return unavailable()
		}
		configured := string(rate)
		record.Rate, record.Commission = &configured, string(commission)
	} else if string(today.Commission) != "0.00" {
		return unavailable()
	}
	if today.Since != nil {
		if today.Since.IsZero() {
			return unavailable()
		}
		since := today.Since.UTC().Format(time.RFC3339)
		if _, err := time.Parse(time.RFC3339, since); err != nil {
			return unavailable()
		}
		record.Since = &since
	}
	if len(today.Movements) > metricsTodayMovements {
		return unavailable()
	}
	previous := time.Time{}
	for _, movement := range today.Movements {
		if !metricsMovementKindPublished(movement.Kind) {
			return unavailable()
		}
		// The ledger writes a positive amount: a movement exists because money moved.
		amount := string(movement.Amount)
		cents, ok := metricsSignedCents(closings.Signed(amount))
		if !metricsMoneyPattern.MatchString(amount) || !ok || cents < 1 {
			return unavailable()
		}
		// The signed effect is the term the expectation reads, so it is judged as the row's own amount in
		// the direction its kind states: anything else is money this ledger never derived (S4, S13).
		effect := string(movement.Effective)
		effectCents, okEffect := metricsSignedCents(movement.Effective)
		if !metricsSignedPattern.MatchString(effect) || !okEffect ||
			(effectCents != cents && effectCents != -cents) ||
			!metricsMovementDirection(movement.Kind, effectCents) {
			return unavailable()
		}
		if movement.OccurredAt.IsZero() {
			return unavailable()
		}
		moment := movement.OccurredAt.UTC().Format(time.RFC3339)
		if _, err := time.Parse(time.RFC3339, moment); err != nil {
			return unavailable()
		}
		// The list is one moment after the other from the cut on: an order nobody read is not the
		// ledger this server publishes.
		if !previous.IsZero() && movement.OccurredAt.Before(previous) {
			return unavailable()
		}
		previous = movement.OccurredAt
		record.Movements = append(record.Movements,
			metricsMovementDTO{Kind: movement.Kind, Amount: amount, Effective: effect,
				OccurredAt: moment})
	}
	return record, nil
}

// metricsFundTodayRecord renders the purchase envelope of today and admits every value of it: the cut
// is an RFC3339 instant or null, the opening is canonical money, the purchases, the window's effect and
// the balance are signed readings, the balance is exactly opening + effective and the counts are
// non-negative (S15-S17). A branch without a previous closure states no cut and inherits nothing, which
// is the one pair this contract publishes: a null cut beside an opening somebody wrote is not a state
// the read produces.
func metricsFundTodayRecord(fund closings.MetricsFundToday) (metricsFundTodayDTO, error) {
	unavailable := func() (metricsFundTodayDTO, error) { return metricsFundTodayDTO{}, closings.ErrUnavailable }
	record := metricsFundTodayDTO{Opening: string(fund.Opening), Purchases: string(fund.Purchases),
		Effective: string(fund.Effective), Balance: string(fund.Balance), Documents: fund.Documents,
		UsedUnits: fund.UsedUnits, ScrapMilli: fund.ScrapMilli}
	// What the last closure left in the envelope is money the branch holds, never a signed reading.
	if !metricsMoneyPattern.MatchString(record.Opening) {
		return unavailable()
	}
	// A window's cash, its signed effect and the book's balance are net figures: a counter-document can
	// leave the cash negative and a correction can move the balance in either direction.
	if !metricsSignedPattern.MatchString(record.Purchases) ||
		!metricsSignedPattern.MatchString(record.Effective) ||
		!metricsSignedPattern.MatchString(record.Balance) {
		return unavailable()
	}
	opening, okOpening := metricsSignedCents(closings.Signed(record.Opening))
	_, okPurchases := metricsSignedCents(closings.Signed(record.Purchases))
	effect, okEffect := metricsSignedCents(closings.Signed(record.Effective))
	balance, okBalance := metricsSignedCents(closings.Signed(record.Balance))
	// The breakdown the card states is the book's: the amount the closure left plus the signed effect of
	// the movements of the window. A balance its terms do not produce, with the numbers on screen, is a
	// number this read could not have written. `purchases` is the cash of the same window's documents --
	// the volume they paid, not a term of the balance -- so it is admitted without entering the identity.
	if !okOpening || !okPurchases || !okEffect || !okBalance || balance != opening+effect {
		return unavailable()
	}
	// The documents are a count; the units and the kilograms are the NET of those documents, and a
	// counter-document that reversed a purchase of an earlier period can leave them below zero. Signing
	// them is the honest reading: refusing them would answer 503 for a branch that did nothing wrong.
	if record.Documents < 0 {
		return unavailable()
	}
	if fund.Since != nil {
		if fund.Since.IsZero() {
			return unavailable()
		}
		since := fund.Since.UTC().Format(time.RFC3339)
		if _, err := time.Parse(time.RFC3339, since); err != nil {
			return unavailable()
		}
		record.Since = &since
	} else if opening != 0 {
		// A branch that never closed a settlement inherits nothing: an opening nobody could have left is
		// not the answer of this read.
		return unavailable()
	}
	return record, nil
}

// metricsMovementKindValid admits the three kinds the branch records of its own period and nothing
// else: the expense it pays out, the contribution it receives and the collection it gives up. A
// correction is not one of them -- it answers another movement instead of stating a direction of its
// own -- so the write that records a movement of the period refuses it here (S6).
func metricsMovementKindValid(kind string) bool {
	return kind == "gasto" || kind == "recaudacion" || kind == "aporte"
}

// metricsMovementKindPublished admits the five kinds a row of the ledger can be when the drawer of
// today lists it: the three the branch records of its own period, the correction that answers one of
// them and the return a sale document writes when a sale comes back (S4, S6, S13, S17). It is the read's
// admission and never the write's: nothing is recorded as a correction or as a return through the path
// above -- a return is written by the document that states it and by no route of this API.
func metricsMovementKindPublished(kind string) bool {
	return metricsMovementKindValid(kind) || kind == "correccion" || kind == "devolucion"
}

// metricsMovementEffectKindValid admits every kind a row's effect can carry: the three directions the
// branch records of its own period and the return, which states a direction of its own (S6, S17). The
// correction is not one of them -- an effect is never the kind of a correction, because a correction
// carries the kind of the movement it answers.
func metricsMovementEffectKindValid(kind string) bool {
	return metricsMovementKindValid(kind) || kind == "devolucion"
}

// metricsMovementDirection reports whether one signed effect is the direction the ledger states for a row
// of that kind: an aporte puts money into the drawer, and every other kind states money out of it -- the
// gasto, the recaudacion and the devolucion a sale hands back -- while a correction states the opposite
// direction of the movement it answers, so either sign is a reading and the zero is not one (S6, S13,
// S17). The return is stated as its own case and never left to the default: the database signs every
// kind that is not an aporte negative, so a return whose effect entered the drawer is not a row this
// read wrote.
func metricsMovementDirection(kind string, cents int64) bool {
	switch kind {
	case "aporte":
		return cents > 0
	case "gasto", "recaudacion", "devolucion":
		return cents < 0
	default:
		return cents != 0
	}
}

// metricsSignedCents reads one canonical amount of the answer as exact integer cents, so every
// identity of the contract is checked with whole cents and never with a float.
func metricsSignedCents(amount closings.Signed) (int64, bool) { return amount.Cents() }

func metricsFundRecord(fund closings.MetricsFund) (metricsFundDTO, error) {
	if !metricsMoneyPattern.MatchString(string(fund.Opening)) {
		return metricsFundDTO{}, closings.ErrUnavailable
	}
	// The net of the period's purchases is a difference and not a collection: a counter-document
	// that reversed a purchase of an earlier period leaves it negative, and the envelope still
	// closes -- expected = opening − purchases -- with the sign it states.
	if !metricsSignedPattern.MatchString(string(fund.Purchases)) {
		return metricsFundDTO{}, closings.ErrUnavailable
	}
	if !metricsSignedPattern.MatchString(string(fund.Expected)) {
		return metricsFundDTO{}, closings.ErrUnavailable
	}
	record := metricsFundDTO{Opening: string(fund.Opening), Purchases: string(fund.Purchases),
		Expected: string(fund.Expected)}
	if fund.Counted != nil {
		if !metricsMoneyPattern.MatchString(string(*fund.Counted)) {
			return metricsFundDTO{}, closings.ErrUnavailable
		}
		counted := string(*fund.Counted)
		record.Counted = &counted
	}
	if fund.Difference != nil {
		if !metricsSignedPattern.MatchString(string(*fund.Difference)) {
			return metricsFundDTO{}, closings.ErrUnavailable
		}
		difference := string(*fund.Difference)
		record.Difference = &difference
	}
	if fund.Replacement != nil {
		if !metricsMoneyPattern.MatchString(string(*fund.Replacement)) {
			return metricsFundDTO{}, closings.ErrUnavailable
		}
		replacement := string(*fund.Replacement)
		record.Replacement = &replacement
	}
	return record, nil
}

func metricsMaterialsRecord(materials closings.MetricsMaterials) (metricsMaterialsDTO, error) {
	if materials.Used < 0 || materials.Scrap < 0 {
		return metricsMaterialsDTO{}, closings.ErrUnavailable
	}
	record := metricsMaterialsDTO{Used: materials.Used, Scrap: materials.Scrap,
		Materials: make([]metricsMaterialDTO, 0, len(materials.Materials))}
	if materials.UsedDelivered != nil {
		// The delivered units are the counted ones: a count above the bought quantity is
		// informed and blocks nothing, exactly like the cash difference of a drawer.
		if *materials.UsedDelivered < 0 {
			return metricsMaterialsDTO{}, closings.ErrUnavailable
		}
		delivered := *materials.UsedDelivered
		record.UsedDelivered = &delivered
	}
	if materials.ScrapDelivered != nil {
		delivered := *materials.ScrapDelivered
		record.ScrapDelivered = &delivered
	}
	total := int64(0)
	for _, material := range materials.Materials {
		if material.MaterialID < 1 || material.Material == "" || material.Bought < 1 {
			return metricsMaterialsDTO{}, closings.ErrUnavailable
		}
		entry := metricsMaterialDTO{MaterialID: material.MaterialID, Material: material.Material,
			Bought: material.Bought}
		if material.Delivered != nil {
			if *material.Delivered < 0 {
				return metricsMaterialsDTO{}, closings.ErrUnavailable
			}
			delivered := *material.Delivered
			entry.Delivered = &delivered
		}
		total += material.Bought
		record.Materials = append(record.Materials, entry)
	}
	if total != materials.Scrap {
		return metricsMaterialsDTO{}, closings.ErrUnavailable
	}
	return record, nil
}

// metricsModelRecord publishes one row of the ranking. Each kind is judged against its own shape and
// against the absence of the other's: a battery still needs its brand, its model and a canonical
// capacity -- an empty brand or a capacity that is not the stored one is refused exactly as before
// (S6) -- and an other product states its name and no battery attribute, so the read is never relaxed
// into accepting a malformed battery.
func metricsModelRecord(model closings.MetricsModel) (metricsModelDTO, error) {
	record := metricsModelDTO{CatalogEntryID: model.CatalogEntryID, Units: model.Units,
		Money: string(model.Money)}
	if model.CatalogEntryID < 1 || model.Units < 1 ||
		!metricsMoneyPattern.MatchString(record.Money) {
		return metricsModelDTO{}, closings.ErrUnavailable
	}
	switch model.Kind {
	case catalog.BatteryKind:
		if model.Brand == "" || model.Model == "" || model.Name != "" ||
			!metricsCapacityPattern.MatchString(model.Capacity) {
			return metricsModelDTO{}, closings.ErrUnavailable
		}
		brand, modelName, capacity := model.Brand, model.Model, model.Capacity
		record.Brand, record.Model, record.Capacity = &brand, &modelName, &capacity
	case catalog.OtherKind:
		if model.Name == "" || model.Brand != "" || model.Model != "" || model.Capacity != "" {
			return metricsModelDTO{}, closings.ErrUnavailable
		}
		name := model.Name
		record.Name = &name
	default:
		return metricsModelDTO{}, closings.ErrUnavailable
	}
	return record, nil
}

// metricsCapacityPattern admits the rendered capacity of a model: whole or fractional ampere-hours
// without a padded fraction or a sign.
var metricsCapacityPattern = regexp.MustCompile(`^\d{1,9}(\.\d{1,6})?$`)
