package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// The branch's own period list is a second read of the metrics surface (S4): a paginated,
// server-searched list of the branch's closed settlements plus the fixed anchors the selector always
// shows. The tests below prove the page contract, the ordering, the rendered-text search, the query
// refusals, the authorization matrix and the anchors with and without a live settlement.

var metricsPeriodsWireKeys = []string{"search", "page", "page_size", "total", "pinned", "periods"}

type metricsPeriodsAnswerWire struct {
	Search   string              `json:"search"`
	Page     int                 `json:"page"`
	PageSize int                 `json:"page_size"`
	Total    int64               `json:"total"`
	Pinned   []metricsPeriodWire `json:"pinned"`
	Periods  []metricsPeriodWire `json:"periods"`
}

func metricsPeriodsAnswer(t *testing.T, w *httptest.ResponseRecorder, status int) metricsPeriodsAnswerWire {
	t.Helper()
	if w.Code != status || w.Header().Get("Content-Type") != "application/json" {
		t.Fatalf("period list response mismatch: status=%d want=%d body=%s", w.Code, status, w.Body.String())
	}
	root := metricsObject(t, w.Body.Bytes(), metricsPeriodsWireKeys)
	for _, key := range []string{"pinned", "periods"} {
		var rows []json.RawMessage
		if json.Unmarshal(root[key], &rows) != nil || rows == nil {
			t.Fatalf("the %s key must be a list and never null: %s", key, w.Body.String())
		}
		for _, row := range rows {
			metricsObject(t, row, metricsPeriodWireKeys)
		}
	}
	var answer metricsPeriodsAnswerWire
	if json.Unmarshal(w.Body.Bytes(), &answer) != nil {
		t.Fatalf("the period list answer is not decodable: %s", w.Body.String())
	}
	return answer
}

// metricsPeriodSeed is one closed settlement seeded with the dates its rendered range must show.
type metricsPeriodSeed struct {
	id         int64
	start, cut time.Time
}

// metricsPeriodSeeds is the fixture's history: thirteen closed settlements whose ids rise with their
// cut. Id 104 is the example of the design (22 dic 2026 -> 5 ene 2027); id 92 crosses midnight UTC so
// its La Paz days are the 28th of September and the 5th of October, pinning the es-BO / America/La_Paz
// rendering the server search matches.
func metricsPeriodSeeds(t *testing.T) []metricsPeriodSeed {
	t.Helper()
	moment := func(value string) time.Time {
		parsed, err := time.Parse(time.RFC3339, value)
		if err != nil {
			t.Fatalf("the fixture date %q is not an instant: %v", value, err)
		}
		return parsed
	}
	ranges := []struct{ start, cut string }{
		{"2026-09-29T02:00:00Z", "2026-10-06T02:00:00Z"}, // id 92
		{"2026-10-06T12:00:00Z", "2026-10-13T12:00:00Z"}, // id 93
		{"2026-10-13T12:00:00Z", "2026-10-20T12:00:00Z"}, // id 94
		{"2026-10-20T12:00:00Z", "2026-10-27T12:00:00Z"}, // id 95
		{"2026-10-27T12:00:00Z", "2026-11-03T12:00:00Z"}, // id 96
		{"2026-11-03T12:00:00Z", "2026-11-10T12:00:00Z"}, // id 97
		{"2026-11-10T12:00:00Z", "2026-11-17T12:00:00Z"}, // id 98
		{"2026-11-17T12:00:00Z", "2026-11-24T12:00:00Z"}, // id 99
		{"2026-11-24T12:00:00Z", "2026-12-01T12:00:00Z"}, // id 100
		{"2026-12-01T12:00:00Z", "2026-12-08T12:00:00Z"}, // id 101
		{"2026-12-08T12:00:00Z", "2026-12-15T12:00:00Z"}, // id 102
		{"2026-12-15T12:00:00Z", "2026-12-22T12:00:00Z"}, // id 103
		{"2026-12-22T12:00:00Z", "2027-01-05T12:00:00Z"}, // id 104
	}
	seeds := make([]metricsPeriodSeed, 0, len(ranges))
	for i, span := range ranges {
		seeds = append(seeds, metricsPeriodSeed{id: int64(92 + i),
			start: moment(span.start), cut: moment(span.cut)})
	}
	return seeds
}

// seedClosedMetricsPeriods writes closed settlements with the database's replica role, exactly like
// the settlement fixtures do for the settlements of the past: the document's own identity, window and
// closure are the ones the selector reads.
func seedClosedMetricsPeriods(t *testing.T, f *metricsHTTPFixture, branch int64, rows []metricsPeriodSeed) {
	t.Helper()
	tx, err := f.p.Begin(f.ctx)
	if err != nil {
		t.Fatalf("the settlement fixture transaction failed: %v", err)
	}
	defer func() { _ = tx.Rollback(f.ctx) }()
	if _, err := tx.Exec(f.ctx, `SET LOCAL session_replication_role = replica`); err != nil {
		t.Fatalf("the settlement guards could not be stepped around: %v", err)
	}
	for _, row := range rows {
		if _, err := tx.Exec(f.ctx, `INSERT INTO branch_closings(id,branch_location_id,status,
 period_start,cut_at,closed_at,commission_rate_percent,counted_cash,contributed_cash,closing_cash,
 opened_by_account_id) OVERRIDING SYSTEM VALUE
 VALUES($1,$2::smallint,'closed',$3,$4,$4,10.00,0.00,0.00,0.00,1)`, row.id, int16(branch),
			row.start, row.cut); err != nil {
			t.Fatalf("the settlement %d could not be seeded: %v", row.id, err)
		}
	}
	if err := tx.Commit(f.ctx); err != nil {
		t.Fatalf("the settlement fixture commit failed: %v", err)
	}
}

// seedLiveMetricsPeriod writes one live settlement of a branch, so the anchors published beside the
// closed list can be proven with and without it.
func seedLiveMetricsPeriod(t *testing.T, f *metricsHTTPFixture, branch, id int64, start, cut time.Time) {
	t.Helper()
	tx, err := f.p.Begin(f.ctx)
	if err != nil {
		t.Fatalf("the live settlement fixture transaction failed: %v", err)
	}
	defer func() { _ = tx.Rollback(f.ctx) }()
	if _, err := tx.Exec(f.ctx, `SET LOCAL session_replication_role = replica`); err != nil {
		t.Fatalf("the settlement guards could not be stepped around: %v", err)
	}
	if _, err := tx.Exec(f.ctx, `INSERT INTO branch_closings(id,branch_location_id,status,
 period_start,cut_at,opened_by_account_id) OVERRIDING SYSTEM VALUE
 VALUES($1,$2::smallint,'open',$3,$4,1)`, id, int16(branch), start, cut); err != nil {
		t.Fatalf("the live settlement %d could not be seeded: %v", id, err)
	}
	if err := tx.Commit(f.ctx); err != nil {
		t.Fatalf("the live settlement fixture commit failed: %v", err)
	}
}

func metricsPeriodIDs(answer metricsPeriodsAnswerWire) []int64 {
	ids := make([]int64, 0, len(answer.Periods))
	for _, period := range answer.Periods {
		if period.ClosingID != nil {
			ids = append(ids, *period.ClosingID)
		}
	}
	return ids
}

func metricsPeriodKinds(periods []metricsPeriodWire) []string {
	kinds := make([]string, 0, len(periods))
	for _, period := range periods {
		kinds = append(kinds, period.Kind)
	}
	return kinds
}

func checkMetricsPeriodIDs(t *testing.T, got, want []int64) {
	t.Helper()
	if len(got) != len(want) {
		t.Fatalf("the period ids are %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("the period ids are %v, want %v", got, want)
		}
	}
}

func checkMetricsPinned(t *testing.T, pinned []metricsPeriodWire, kinds []string) {
	t.Helper()
	got := metricsPeriodKinds(pinned)
	if len(got) != len(kinds) {
		t.Fatalf("the pinned anchors are %v, want %v", got, kinds)
	}
	for i := range kinds {
		if got[i] != kinds[i] {
			t.Fatalf("the pinned anchors are %v, want %v", got, kinds)
		}
	}
}

func TestMetricsPeriodsHTTPPaginationAndOrder(t *testing.T) {
	f := metricsFixture(t)
	seedClosedMetricsPeriods(t, f, 2, metricsPeriodSeeds(t))

	first := metricsPeriodsAnswer(t, f.serve(t, f.request(2, "GET", "/api/metrics/periods", "")), 200)
	if first.Search != "" || first.Page != 1 || first.PageSize != 12 || first.Total != 13 {
		t.Fatalf("the first page must be twelve of thirteen closed settlements: %+v", first)
	}
	if len(first.Periods) != 12 {
		t.Fatalf("the first page must hold twelve rows: %+v", first.Periods)
	}
	for i, period := range first.Periods {
		wantID := int64(104 - i)
		if period.Kind != "settlement" || period.ClosingID == nil || *period.ClosingID != wantID ||
			period.From == nil || period.To == nil ||
			period.Label != fmt.Sprintf("Rendición #%d", wantID) {
			t.Fatalf("the closed settlements must descend by cut and id: %+v", first.Periods)
		}
	}
	// The newest settlement is the design's example and pins the RFC3339 bounds the DTO publishes.
	top := first.Periods[0]
	if *top.ClosingID != 104 || *top.From != "2026-12-22T12:00:00Z" ||
		*top.To != "2027-01-05T12:00:00Z" || top.Label != "Rendición #104" {
		t.Fatalf("the newest settlement must publish its own window and label: %+v", top)
	}
	// With closed settlements and no live one the anchors are the last-cut window, the pending balance
	// and the whole history, in the selector's frozen order.
	checkMetricsPinned(t, first.Pinned, []string{"current", "pending", "all"})
	current := first.Pinned[0]
	if current.ClosingID != nil || current.To != nil || current.From == nil ||
		*current.From != "2027-01-05T12:00:00Z" || current.Label != "Desde el último corte" {
		t.Fatalf("the computed window must start at the last cut and name no settlement: %+v", current)
	}
	if first.Pinned[1].ClosingID != nil || first.Pinned[1].From != nil || first.Pinned[1].To != nil ||
		first.Pinned[1].Label != "Pendiente" {
		t.Fatalf("the pending anchor must be the pending balance: %+v", first.Pinned[1])
	}
	if first.Pinned[2].ClosingID != nil || first.Pinned[2].From != nil || first.Pinned[2].To != nil ||
		first.Pinned[2].Label != "Todo el historial" {
		t.Fatalf("the history anchor must be the whole history: %+v", first.Pinned[2])
	}

	second := metricsPeriodsAnswer(t, f.serve(t, f.request(2, "GET", "/api/metrics/periods?page=2", "")), 200)
	if second.Search != "" || second.Page != 2 || second.PageSize != 12 || second.Total != 13 {
		t.Fatalf("the second page must keep the real total and page size: %+v", second)
	}
	checkMetricsPeriodIDs(t, metricsPeriodIDs(second), []int64{92})
	if second.Periods[0].Label != "Rendición #92" ||
		*second.Periods[0].From != "2026-09-29T02:00:00Z" ||
		*second.Periods[0].To != "2026-10-06T02:00:00Z" {
		t.Fatalf("the second page must hold the oldest settlement: %+v", second.Periods[0])
	}
	checkMetricsPinned(t, second.Pinned, []string{"current", "pending", "all"})
	if second.Pinned[0].From == nil || *second.Pinned[0].From != "2027-01-05T12:00:00Z" {
		t.Fatalf("the anchors do not depend on the requested page: %+v", second.Pinned)
	}

	beyond := metricsPeriodsAnswer(t, f.serve(t, f.request(2, "GET", "/api/metrics/periods?page=3", "")), 200)
	if beyond.Page != 3 || beyond.Total != 13 || len(beyond.Periods) != 0 {
		t.Fatalf("a page beyond the end must be an empty page with the real total: %+v", beyond)
	}
	max := metricsPeriodsAnswer(t, f.serve(t, f.request(2, "GET",
		"/api/metrics/periods?page=1000000", "")), 200)
	if max.Page != 1000000 || max.Total != 13 || len(max.Periods) != 0 {
		t.Fatalf("the largest admitted page is still an empty page: %+v", max)
	}
}

func TestMetricsPeriodsHTTPSearch(t *testing.T) {
	f := metricsFixture(t)
	seedClosedMetricsPeriods(t, f, 2, metricsPeriodSeeds(t))

	for _, tc := range []struct {
		name       string
		query      string
		wantSearch string
		wantIDs    []int64
		wantTotal  int64
	}{
		{"number", "?search=104", "104", []int64{104}, 1},
		{"hash number", "?search=%23104", "#104", []int64{104}, 1},
		{"from date", "?search=22%20dic%202026", "22 dic 2026", []int64{104, 103}, 2},
		{"short date", "?search=15%20dic", "15 dic", []int64{103, 102}, 2},
		{"month and year", "?search=dic%202026", "dic 2026", []int64{104, 103, 102, 101, 100}, 5},
		{"form encoded space", "?search=dic+2026", "dic 2026", []int64{104, 103, 102, 101, 100}, 5},
		{"case insensitive", "?search=DiC%202026", "DiC 2026", []int64{104, 103, 102, 101, 100}, 5},
		{"case insensitive label", "?search=RENDICI%C3%93N%20%23104", "RENDICIÓN #104", []int64{104}, 1},
		{"september abbreviation", "?search=sept%202026", "sept 2026", []int64{92}, 1},
		{"la paz day boundary", "?search=28%20sept%202026", "28 sept 2026", []int64{92}, 1},
		{"utc day does not match", "?search=29%20sept%202026", "29 sept 2026", []int64{}, 0},
		{"no match", "?search=no-existe", "no-existe", []int64{}, 0},
		{"trimmed search", "?search=%20104%20", "104", []int64{104}, 1},
		{"boundary length", "?search=" + strings.Repeat("a", 128),
			strings.Repeat("a", 128), []int64{}, 0},
	} {
		answer := metricsPeriodsAnswer(t, f.serve(t, f.request(2, "GET",
			"/api/metrics/periods"+tc.query, "")), 200)
		if answer.Search != tc.wantSearch || answer.Page != 1 || answer.PageSize != 12 ||
			answer.Total != tc.wantTotal {
			t.Fatalf("%s: unexpected answer %+v", tc.name, answer)
		}
		checkMetricsPeriodIDs(t, metricsPeriodIDs(answer), tc.wantIDs)
		if len(answer.Pinned) == 0 {
			t.Fatalf("%s: the fixed anchors must survive the search", tc.name)
		}
		// The fixed anchors are never filtered by the search.
		checkMetricsPinned(t, answer.Pinned, []string{"current", "pending", "all"})
	}

	// Absent, empty and blank searches are no filter; the anchors stay visible with no match.
	for _, query := range []string{"", "?search=", "?search=%20%20"} {
		answer := metricsPeriodsAnswer(t, f.serve(t, f.request(2, "GET",
			"/api/metrics/periods"+query, "")), 200)
		if answer.Search != "" || answer.Total != 13 || len(answer.Periods) != 12 {
			t.Fatalf("a blank search must be no filter: %+v", answer)
		}
	}
	none := metricsPeriodsAnswer(t, f.serve(t, f.request(2, "GET",
		"/api/metrics/periods?search=nada", "")), 200)
	if none.Total != 0 || len(none.Periods) != 0 {
		t.Fatalf("a search without matches publishes an empty list and zero total: %+v", none)
	}
	checkMetricsPinned(t, none.Pinned, []string{"current", "pending", "all"})
}

func TestMetricsPeriodsHTTPQueryRefusals(t *testing.T) {
	f := metricsFixture(t)
	seedClosedMetricsPeriods(t, f, 2, metricsPeriodSeeds(t))
	before := f.serve(t, f.request(2, "GET", "/api/metrics/periods", "")).Body.String()
	for name, target := range map[string]string{
		"repeated search":      "/api/metrics/periods?search=104&search=104",
		"repeated page":        "/api/metrics/periods?page=1&page=2",
		"empty page":           "/api/metrics/periods?page=",
		"zero page":            "/api/metrics/periods?page=0",
		"negative page":        "/api/metrics/periods?page=-1",
		"padded page":          "/api/metrics/periods?page=01",
		"non numeric page":     "/api/metrics/periods?page=abc",
		"page above the bound": "/api/metrics/periods?page=1000001",
		"encoded page value":   "/api/metrics/periods?page=%31",
		"encoded page key":     "/api/metrics/periods?%70age=1",
		"encoded search key":   "/api/metrics/periods?%73earch=104",
		"foreign page_size":    "/api/metrics/periods?page_size=12",
		"foreign period":       "/api/metrics/periods?period=all",
		"foreign Search case":  "/api/metrics/periods?Search=104",
		"bare separator":       "/api/metrics/periods?search=104&",
		"bare key":             "/api/metrics/periods?page",
		"empty key":            "/api/metrics/periods?=104",
		"nul search":           "/api/metrics/periods?search=%00",
		"invalid utf8 search":  "/api/metrics/periods?search=%FF",
		"search above bound":   "/api/metrics/periods?search=" + strings.Repeat("a", 129),
		"empty force query":    "/api/metrics/periods?",
	} {
		w := f.serve(t, f.request(2, "GET", target, ""))
		if w.Code != 400 || w.Body.String() != "{\"error\":\"invalid_request\"}\n" {
			t.Fatalf("%s must be an invalid request, got %d %s", name, w.Code, w.Body.String())
		}
	}
	for _, verb := range []string{"POST", "PUT", "PATCH", "DELETE"} {
		w := f.serve(t, f.request(2, verb, "/api/metrics/periods", `{}`))
		if w.Code != 405 || w.Header().Get("Allow") != "GET" ||
			w.Body.String() != "{\"error\":\"method_not_allowed\"}\n" {
			t.Fatalf("%s must be refused with the allowed method, got %d %s", verb, w.Code,
				w.Body.String())
		}
	}
	if after := f.serve(t, f.request(2, "GET", "/api/metrics/periods", "")).Body.String(); after != before {
		t.Fatalf("a refused read changed the answer: %s want %s", after, before)
	}
}

func TestMetricsPeriodsHTTPAuth(t *testing.T) {
	f := metricsFixture(t)
	seedClosedMetricsPeriods(t, f, 2, metricsPeriodSeeds(t))

	branch := metricsPeriodsAnswer(t, f.serve(t, f.request(2, "GET", "/api/metrics/periods", "")), 200)
	if branch.Total != 13 {
		t.Fatalf("the branch must read its own period list: %+v", branch)
	}
	// Another branch reads its own history, never branch 2's.
	other := metricsPeriodsAnswer(t, f.serve(t, f.request(3, "GET", "/api/metrics/periods", "")), 200)
	if other.Total != 0 || len(other.Periods) != 0 {
		t.Fatalf("another branch must not read branch 2's settlements: %+v", other)
	}
	// The warehouse owns no branch drawer and has no period list of its own.
	if w := f.serve(t, f.request(1, "GET", "/api/metrics/periods", "")); w.Code != 403 ||
		w.Body.String() != "{\"error\":\"forbidden\"}\n" {
		t.Fatalf("the warehouse must be refused: %d %s", w.Code, w.Body.String())
	}
	// No session is unauthenticated, never an anonymous answer.
	if w := f.serve(t, f.request(0, "GET", "/api/metrics/periods", "")); w.Code != 401 ||
		w.Body.String() != "{\"error\":\"unauthenticated\"}\n" {
		t.Fatalf("the read must require a session: %d %s", w.Code, w.Body.String())
	}
	// A pending password change refuses the read with the house token.
	if _, err := f.p.Exec(f.ctx, `UPDATE auth_accounts SET must_change_password=true WHERE id=2`); err != nil {
		t.Fatalf("the pending password change could not be stated: %v", err)
	}
	if w := f.serve(t, f.request(2, "GET", "/api/metrics/periods", "")); w.Code != 403 ||
		w.Body.String() != "{\"error\":\"password_change_required\"}\n" {
		t.Fatalf("a pending password change must be refused: %d %s", w.Code, w.Body.String())
	}
	if _, err := f.p.Exec(f.ctx, `UPDATE auth_accounts SET must_change_password=false WHERE id=2`); err != nil {
		t.Fatalf("the password change state could not be cleared: %v", err)
	}
	// A branch token only ever reads its own branch: the branch authority of the read refuses an
	// account whose session location is not its provisioned branch (proved at the store boundary).
}

func TestMetricsPeriodsHTTPPinned(t *testing.T) {
	f := metricsFixture(t)
	// A branch with no closed settlement and no live one offers only the pending balance and the
	// whole history.
	empty := metricsPeriodsAnswer(t, f.serve(t, f.request(3, "GET", "/api/metrics/periods", "")), 200)
	if empty.Search != "" || empty.Page != 1 || empty.PageSize != 12 || empty.Total != 0 ||
		len(empty.Periods) != 0 {
		t.Fatalf("a branch without settlements publishes an empty page: %+v", empty)
	}
	checkMetricsPinned(t, empty.Pinned, []string{"pending", "all"})
	if empty.Pinned[0].Label != "Pendiente" || empty.Pinned[1].Label != "Todo el historial" {
		t.Fatalf("the two always-present anchors must publish their labels: %+v", empty.Pinned)
	}

	// A live settlement offers the open anchor and takes the computed window away.
	moment := func(value string) time.Time {
		parsed, err := time.Parse(time.RFC3339, value)
		if err != nil {
			t.Fatalf("the fixture date %q is not an instant: %v", value, err)
		}
		return parsed
	}
	seedLiveMetricsPeriod(t, f, 3, 201,
		moment("2027-01-01T12:00:00Z"), moment("2027-01-10T12:00:00Z"))
	live := metricsPeriodsAnswer(t, f.serve(t, f.request(3, "GET", "/api/metrics/periods", "")), 200)
	if live.Total != 0 || len(live.Periods) != 0 {
		t.Fatalf("a live settlement is never a closed row of the list: %+v", live)
	}
	checkMetricsPinned(t, live.Pinned, []string{"open", "pending", "all"})
	open := live.Pinned[0]
	if open.ClosingID == nil || *open.ClosingID != 201 || open.From == nil || open.To == nil ||
		*open.From != "2027-01-01T12:00:00Z" || *open.To != "2027-01-10T12:00:00Z" ||
		open.Label != "En curso" {
		t.Fatalf("the open anchor must publish its own live settlement: %+v", open)
	}

	// A branch with a closed settlement and a live one offers the open anchor and no computed
	// window, because the live settlement already covers that stretch.
	seedClosedMetricsPeriods(t, f, 2, metricsPeriodSeeds(t)[len(metricsPeriodSeeds(t))-1:])
	seedLiveMetricsPeriod(t, f, 2, 105,
		moment("2027-01-05T12:00:00Z"), moment("2027-01-12T12:00:00Z"))
	mixed := metricsPeriodsAnswer(t, f.serve(t, f.request(2, "GET", "/api/metrics/periods", "")), 200)
	if mixed.Total != 1 {
		t.Fatalf("the branch has one closed settlement beside its live one: %+v", mixed)
	}
	checkMetricsPinned(t, mixed.Pinned, []string{"open", "pending", "all"})
	if mixed.Pinned[0].Label != "En curso" || mixed.Pinned[1].Label != "Pendiente" ||
		mixed.Pinned[2].Label != "Todo el historial" {
		t.Fatalf("a live settlement takes the computed window away: %+v", mixed.Pinned)
	}
}
