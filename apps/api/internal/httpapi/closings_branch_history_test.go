package httpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"luson/api/internal/closings"
)

// TestClosingBranchHistoryQuery pins the branch history query: the branch is mandatory, the page
// contract admits exactly 25, 50 and 100, the status admits the four real states plus the pending
// correction marker, and the search is the canonical decoded free text. Every parameter is stated
// once and in its canonical spelling; unknown keys, duplicates and non-canonical values are
// rejections, never defaults.
func TestClosingBranchHistoryQuery(t *testing.T) {
	for name, tc := range map[string]struct {
		raw  string
		want closingBranchHistoryQuery
		ok   bool
	}{
		"branch":           {"branch_location_id=2", closingBranchHistoryQuery{BranchID: 2, Page: 1, PageSize: 25}, true},
		"all":              {"branch_location_id=3&page=2&page_size=50&status=closed&search=marzo", closingBranchHistoryQuery{BranchID: 3, Page: 2, PageSize: 50, Status: "closed", Search: "marzo"}, true},
		"hundred":          {"page_size=100&branch_location_id=2", closingBranchHistoryQuery{BranchID: 2, Page: 1, PageSize: 100}, true},
		"pending_marker":   {"branch_location_id=2&status=correction_pending", closingBranchHistoryQuery{BranchID: 2, Page: 1, PageSize: 25, Status: "correction_pending"}, true},
		"search_decoded":   {"branch_location_id=2&search=periodo+05", closingBranchHistoryQuery{BranchID: 2, Page: 1, PageSize: 25, Search: "periodo 05"}, true},
		"search_utf8":      {"branch_location_id=2&search=marzo%20%c3%b1", closingBranchHistoryQuery{BranchID: 2, Page: 1, PageSize: 25, Search: "marzo ñ"}, true},
		"bound_page":       {"branch_location_id=2&page=1000000", closingBranchHistoryQuery{BranchID: 2, Page: 1000000, PageSize: 25}, true},
		"bound_branch":     {"branch_location_id=32767", closingBranchHistoryQuery{BranchID: 32767, Page: 1, PageSize: 25}, true},
		"no_branch":        {"", closingBranchHistoryQuery{}, false},
		"warehouse":        {"branch_location_id=1", closingBranchHistoryQuery{}, false},
		"branch_bound":     {"branch_location_id=32768", closingBranchHistoryQuery{}, false},
		"padded_branch":    {"branch_location_id=02", closingBranchHistoryQuery{}, false},
		"encoded_branch":   {"branch_location_id=%32", closingBranchHistoryQuery{}, false},
		"page_zero":        {"branch_location_id=2&page=0", closingBranchHistoryQuery{}, false},
		"page_bound":       {"branch_location_id=2&page=1000001", closingBranchHistoryQuery{}, false},
		"padded_page":      {"branch_location_id=2&page=01", closingBranchHistoryQuery{}, false},
		"encoded_page":     {"branch_location_id=2&page=%32", closingBranchHistoryQuery{}, false},
		"page_size_10":     {"branch_location_id=2&page_size=10", closingBranchHistoryQuery{}, false},
		"page_size_15":     {"branch_location_id=2&page_size=15", closingBranchHistoryQuery{}, false},
		"page_size_0":      {"branch_location_id=2&page_size=0", closingBranchHistoryQuery{}, false},
		"page_size_51":     {"branch_location_id=2&page_size=51", closingBranchHistoryQuery{}, false},
		"page_size_101":    {"branch_location_id=2&page_size=101", closingBranchHistoryQuery{}, false},
		"page_size_padded": {"branch_location_id=2&page_size=025", closingBranchHistoryQuery{}, false},
		"status_pending":   {"branch_location_id=2&status=pending", closingBranchHistoryQuery{}, false},
		"status_upper":     {"branch_location_id=2&status=OPEN", closingBranchHistoryQuery{}, false},
		"status_alias":     {"branch_location_id=2&status=correction-pending", closingBranchHistoryQuery{}, false},
		"status_encoded":   {"branch_location_id=2&status=%63losed", closingBranchHistoryQuery{}, false},
		"search_blank":     {"branch_location_id=2&search=%20", closingBranchHistoryQuery{}, false},
		"search_padded":    {"branch_location_id=2&search=marzo%20", closingBranchHistoryQuery{}, false},
		"search_long":      {"branch_location_id=2&search=" + strings.Repeat("a", 129), closingBranchHistoryQuery{}, false},
		"repeated_branch":  {"branch_location_id=2&branch_location_id=3", closingBranchHistoryQuery{}, false},
		"repeated_status":  {"branch_location_id=2&status=open&status=closed", closingBranchHistoryQuery{}, false},
		"unknown":          {"branch_location_id=2&branch=2", closingBranchHistoryQuery{}, false},
		"empty_value":      {"branch_location_id=2&search=", closingBranchHistoryQuery{}, false},
		"no_value":         {"branch_location_id", closingBranchHistoryQuery{}, false},
		"empty_part":       {"branch_location_id=2&", closingBranchHistoryQuery{}, false},
		"malformed_escape": {"branch_location_id=2&search=%zz", closingBranchHistoryQuery{}, false},
	} {
		got, err := closingBranchHistoryQueryOf(tc.raw)
		if tc.ok && (err != nil || got != tc.want) {
			t.Fatalf("%s must be admitted as %+v, got %+v %v", name, tc.want, got, err)
		}
		if !tc.ok && !errors.Is(err, closings.ErrInvalid) {
			t.Fatalf("%s must be refused, got %v", name, err)
		}
	}
}

// TestClosingBranchHistoryRecord pins the branch history projection: the page fits the frozen page
// contract, the status totals are non-negative, the rows are newest first and each row publishes
// exactly its identity, period, state and pending-correction marker. A stored shape that disagrees
// with any of those is never published.
func TestClosingBranchHistoryRecord(t *testing.T) {
	start := time.Date(2026, 3, 1, 0, 0, 0, 0, time.UTC)
	pending := true
	newer := closings.BranchHistoryRow{ID: 2, BranchID: 2, BranchName: "Sucursal A",
		Status: closings.StatusClosed, PeriodStart: start.Add(time.Hour),
		CutAt: start.Add(2 * time.Hour), PendingCorrection: pending}
	closedAt := start.Add(2*time.Hour + 30*time.Minute)
	newer.ClosedAt = &closedAt
	older := closings.BranchHistoryRow{ID: 1, BranchID: 2, BranchName: "Sucursal A",
		Status: closings.StatusOpen, PeriodStart: start, CutAt: start.Add(time.Hour)}
	page, err := closingBranchHistoryRecord(closings.BranchHistoryPage{
		Page: 1, PageSize: 25, TotalClosings: 2,
		StatusCounts: closings.BranchHistoryStatusCounts{Open: 1, Closed: 1, CorrectionPending: 1},
		Closings:     []closings.BranchHistoryRow{newer, older},
	})
	if err != nil {
		t.Fatalf("a complete branch history page must be described: %v", err)
	}
	if page.Page != 1 || page.PageSize != 25 || page.TotalClosings != 2 ||
		page.StatusCounts.Open != 1 || page.StatusCounts.Closed != 1 ||
		page.StatusCounts.CorrectionPending != 1 || len(page.Closings) != 2 {
		t.Fatalf("the branch history page does not match the published contract: %+v", page)
	}
	if row := page.Closings[0]; row.ID != 2 || row.BranchLocationID != 2 ||
		row.BranchName != "Sucursal A" || row.Status != "closed" || !row.PendingCorrection ||
		row.ClosedAt == nil || row.PeriodStart != "2026-03-01T01:00:00Z" ||
		row.CutAt != "2026-03-01T02:00:00Z" {
		t.Fatalf("a closed row must publish its identity, period and pending marker: %+v", row)
	}
	if row := page.Closings[1]; row.ID != 1 || row.Status != "open" ||
		row.PendingCorrection || row.ClosedAt != nil {
		t.Fatalf("a live row must publish its open state and no closure: %+v", row)
	}
	// A page beyond the last one is legitimately empty and still publishes an empty array.
	if beyond, err := closingBranchHistoryRecord(closings.BranchHistoryPage{Page: 9, PageSize: 25,
		TotalClosings: 2, Closings: []closings.BranchHistoryRow{}}); err != nil ||
		beyond.Closings == nil || len(beyond.Closings) != 0 {
		t.Fatalf("a page beyond the last one must be an empty history: %+v %v", beyond, err)
	}
	for name, value := range map[string]closings.BranchHistoryPage{
		"zero_page":       {Page: 0, PageSize: 25},
		"page_bound":      {Page: closingMaxPage + 1, PageSize: 25},
		"bad_size":        {Page: 1, PageSize: 10},
		"hundred_ok_size": {Page: 1, PageSize: 100, TotalClosings: 0},
		"negative_total":  {Page: 1, PageSize: 25, TotalClosings: -1},
		"negative_counts": {Page: 1, PageSize: 25, TotalClosings: 0,
			StatusCounts: closings.BranchHistoryStatusCounts{Closed: -1}},
		"too_many_rows": {Page: 1, PageSize: 25, TotalClosings: 26,
			Closings: func() []closings.BranchHistoryRow {
				rows := make([]closings.BranchHistoryRow, 26)
				for i := range rows {
					rows[i] = older
					rows[i].ID = int64(100 - i)
					rows[i].CutAt = start.Add(time.Duration(100-i) * time.Hour)
					rows[i].PeriodStart = rows[i].CutAt
				}
				return rows
			}()},
		"beyond_total": {Page: 2, PageSize: 25, TotalClosings: 25,
			Closings: []closings.BranchHistoryRow{older}},
		"older_first": {Page: 1, PageSize: 25, TotalClosings: 2,
			Closings: []closings.BranchHistoryRow{older, newer}},
		"repeated_row": {Page: 1, PageSize: 25, TotalClosings: 2,
			Closings: []closings.BranchHistoryRow{older, older}},
		"pending_on_open": {Page: 1, PageSize: 25, TotalClosings: 1,
			Closings: []closings.BranchHistoryRow{func() closings.BranchHistoryRow {
				row := older
				row.PendingCorrection = true
				return row
			}()}},
	} {
		if name == "hundred_ok_size" {
			if _, err := closingBranchHistoryRecord(value); err != nil {
				t.Fatalf("%s must be admitted: %v", name, err)
			}
			continue
		}
		if _, err := closingBranchHistoryRecord(value); !errors.Is(err, closings.ErrUnavailable) {
			t.Fatalf("%s must fail closed: %v", name, err)
		}
	}
}

// closeNextBranchPeriod settles one branch period through the HTTP contract, with the commission
// rate already configured, so a fixture can build a history of any length through real operations.
func closeNextBranchPeriod(t *testing.T, f *closingHTTPFixture, branch int64,
	observation string) closingWireRecord {
	t.Helper()
	id := f.open(t, branch)
	f.countAll(t, id)
	drawer := fmt.Sprintf(`{"counted_cash":"0.00","contributed_cash":"0.00",`+
		`"closing_cash":"0.00","observation":%q}`, observation)
	if w := f.serve(t, f.request(1, "POST", fmt.Sprintf("/api/closings/%d/cash", id), drawer)); w.Code != 200 {
		t.Fatalf("the drawer of period %d must be drafted: %d %s", id, w.Code, w.Body.String())
	}
	if w := f.serve(t, f.request(1, "POST", fmt.Sprintf("/api/closings/%d/propose", id), "")); w.Code != 200 {
		t.Fatalf("period %d must be proposed: %d %s", id, w.Code, w.Body.String())
	}
	closed := closingWire(t, f.serve(t, f.request(int(branch), "POST",
		fmt.Sprintf("/api/closings/%d/decision", id), `{"decision":"accepted"}`)), 200)
	if closed.Status != "closed" || closed.ClosedAt == nil {
		t.Fatalf("period %d must close: %+v", id, closed)
	}
	return closed
}

// urlQueryEscape spells a search literal as the query string a client sends.
func urlQueryEscape(value string) string {
	return strings.ReplaceAll(strings.ReplaceAll(value, "#", "%23"), " ", "+")
}

// closingBranchHistoryRowWire is one row of the branch history exactly as the contract publishes
// it: the identity, period, state and the pending-correction marker the tray's chips need.
type closingBranchHistoryRowWire struct {
	ID                int64   `json:"id"`
	BranchLocationID  int64   `json:"branch_location_id"`
	BranchName        string  `json:"branch_name"`
	Status            string  `json:"status"`
	PeriodStart       string  `json:"period_start"`
	CutAt             string  `json:"cut_at"`
	ClosedAt          *string `json:"closed_at"`
	PendingCorrection bool    `json:"pending_correction"`
}

var closingBranchHistoryRowKeys = []string{"id", "branch_location_id", "branch_name", "status",
	"period_start", "cut_at", "closed_at", "pending_correction"}

var closingBranchHistoryCountKeys = []string{"open", "proposed", "rejected", "closed",
	"correction_pending"}

// closingBranchHistoryWire admits only the frozen branch history shape: the five page keys, the
// five status counters and rows with exactly the eight keys of a branch history row.
func closingBranchHistoryWire(t *testing.T, w *httptest.ResponseRecorder, status int) struct {
	Page          int                           `json:"page"`
	PageSize      int                           `json:"page_size"`
	TotalClosings int64                         `json:"total_closings"`
	StatusCounts  map[string]int64              `json:"status_counts"`
	Closings      []closingBranchHistoryRowWire `json:"closings"`
} {
	t.Helper()
	var page struct {
		Page          int                           `json:"page"`
		PageSize      int                           `json:"page_size"`
		TotalClosings int64                         `json:"total_closings"`
		StatusCounts  map[string]int64              `json:"status_counts"`
		Closings      []closingBranchHistoryRowWire `json:"closings"`
	}
	var value map[string]json.RawMessage
	if w.Code != status || w.Header().Get("Content-Type") != "application/json" ||
		json.Unmarshal(w.Body.Bytes(), &value) != nil {
		t.Fatalf("branch history response mismatch: status=%d want=%d body=%s", w.Code, status, w.Body.String())
	}
	if len(value) != 5 {
		t.Fatalf("branch history whitelist changed: %s", w.Body.String())
	}
	for _, key := range []string{"page", "page_size", "total_closings", "status_counts", "closings"} {
		if _, ok := value[key]; !ok {
			t.Fatalf("branch history key %q missing: %s", key, w.Body.String())
		}
	}
	var counts map[string]json.RawMessage
	if json.Unmarshal(value["status_counts"], &counts) != nil || len(counts) != len(closingBranchHistoryCountKeys) {
		t.Fatalf("branch history status counts whitelist changed: %s", w.Body.String())
	}
	for _, key := range closingBranchHistoryCountKeys {
		if _, ok := counts[key]; !ok {
			t.Fatalf("branch history status count %q missing: %s", key, w.Body.String())
		}
	}
	var rows []map[string]json.RawMessage
	if json.Unmarshal(value["closings"], &rows) != nil {
		t.Fatalf("branch history closings are not an array: %s", w.Body.String())
	}
	for _, row := range rows {
		if len(row) != len(closingBranchHistoryRowKeys) {
			t.Fatalf("branch history row whitelist changed: %s", w.Body.String())
		}
		for _, key := range closingBranchHistoryRowKeys {
			if _, ok := row[key]; !ok {
				t.Fatalf("branch history row key %q missing: %s", key, w.Body.String())
			}
		}
	}
	if json.Unmarshal(w.Body.Bytes(), &page) != nil {
		t.Fatalf("branch history is not decodable: %s", w.Body.String())
	}
	return page
}

// TestClosingsBranchHistory pins S5 and S6 over HTTP: the branch history endpoint pages, filters
// and searches on the server over the branch's own rendiciones, reports the per-status totals the
// tray's chips read, and answers the branch identity for its own branch only without widening the
// warehouse's established access. The existing history and warehouse board keep their own
// contracts, and every rejected request leaves stored state untouched.
func TestClosingsBranchHistory(t *testing.T) {
	f := closingFixture(t)
	for _, branch := range []int64{2, 3} {
		if w := f.serve(t, f.request(1, "POST", fmt.Sprintf("/api/closings/branches/%d/commission", branch),
			`{"commission_rate_percent":"10.00"}`)); w.Code != 200 {
			t.Fatalf("the rate of branch %d must be configured: %d %s", branch, w.Code, w.Body.String())
		}
	}
	// Branch 2 closes 26 periods, so the frozen page sizes differ: 25 pages the history, 50 and
	// 100 cover it whole, and the newest period first is the database's own cut order.
	ids := make([]int64, 0, 26)
	var oldest closingWireRecord
	for i := 0; i < 26; i++ {
		closed := closeNextBranchPeriod(t, f, 2, fmt.Sprintf("periodo %02d", i))
		if i == 0 {
			oldest = closed
		}
		ids = append(ids, closed.ID)
	}
	// The last closed period holds a correction waiting for the branch, so the pending marker is
	// distinguishable from a closed period without one.
	lastClosed := ids[25]
	closingCorrectionWire(t, f.serve(t, f.request(1, "POST",
		fmt.Sprintf("/api/closings/%d/corrections", lastClosed),
		`{"reason":"conté mal la caja","payload":{"counted_cash":"1.00"}}`)), 201)
	openID := f.open(t, 2)
	// Branch 3 holds a proposed settlement, so the remaining real statuses are covered too.
	proposedID := f.open(t, 3)
	f.countAll(t, proposedID)
	if w := f.serve(t, f.request(1, "POST", fmt.Sprintf("/api/closings/%d/cash", proposedID),
		`{"counted_cash":"0.00","contributed_cash":"0.00","closing_cash":"0.00","observation":"propuesta"}`)); w.Code != 200 {
		t.Fatalf("the drawer of branch 3 must be drafted: %d %s", w.Code, w.Body.String())
	}
	if w := f.serve(t, f.request(1, "POST", fmt.Sprintf("/api/closings/%d/propose", proposedID), "")); w.Code != 200 {
		t.Fatalf("branch 3 must be proposed: %d %s", w.Code, w.Body.String())
	}

	// An unknown or ambiguous path below the collection stays 404 and the route is GET only.
	for _, target := range []string{"/api/closings/branch-history/", "/api/closings/branch-history/2"} {
		closingFailureBody(t, f.serve(t, f.request(1, "GET", target, "")), 404, `{"error":"not_found"}`)
	}
	for _, verb := range []string{"POST", "PUT", "DELETE"} {
		w := f.serve(t, f.request(1, verb, "/api/closings/branch-history?branch_location_id=2", ""))
		closingFailureBody(t, w, 405, `{"error":"method_not_allowed"}`)
		if w.Header().Get("Allow") != "GET" {
			t.Fatalf("%s on the branch history must advertise GET, got %q", verb, w.Header().Get("Allow"))
		}
	}

	// The default page is 1 and 25 rows, ordered newest cut instant first with the newer id as
	// stable tiebreaker, and the status counts are the totals of the branch's whole history.
	page := closingBranchHistoryWire(t, f.serve(t, f.request(1, "GET",
		"/api/closings/branch-history?branch_location_id=2", "")), 200)
	if page.Page != 1 || page.PageSize != 25 || page.TotalClosings != 27 || len(page.Closings) != 25 {
		t.Fatalf("the branch history is not the default page: %+v", page)
	}
	wantCounts := map[string]int64{"open": 1, "proposed": 0, "rejected": 0, "closed": 26,
		"correction_pending": 1}
	for key, want := range wantCounts {
		if page.StatusCounts[key] != want {
			t.Fatalf("the status count %q must be %d, got %d", key, want, page.StatusCounts[key])
		}
	}
	if page.Closings[0].ID != openID || page.Closings[0].Status != "open" ||
		page.Closings[0].ClosedAt != nil || page.Closings[0].PendingCorrection {
		t.Fatalf("the newest live period must lead the history: %+v", page.Closings[0])
	}
	if page.Closings[1].ID != lastClosed || page.Closings[1].Status != "closed" ||
		page.Closings[1].ClosedAt == nil || !page.Closings[1].PendingCorrection {
		t.Fatalf("the closed period with a pending correction must carry its marker: %+v", page.Closings[1])
	}
	for i := 2; i < len(page.Closings); i++ {
		wantID := ids[26-i] // row 1 is ids[25], row 2 is ids[24], row 24 is ids[2]
		if page.Closings[i].ID != wantID || page.Closings[i].PendingCorrection {
			t.Fatalf("row %d must be the next period newest first: got %+v want %d", i, page.Closings[i], wantID)
		}
	}
	// The second page finishes the history without repeating a row.
	second := closingBranchHistoryWire(t, f.serve(t, f.request(1, "GET",
		"/api/closings/branch-history?branch_location_id=2&page=2", "")), 200)
	if second.Page != 2 || second.PageSize != 25 || second.TotalClosings != 27 ||
		len(second.Closings) != 2 || second.Closings[0].ID != ids[1] ||
		second.Closings[1].ID != ids[0] {
		t.Fatalf("the second page must finish the history: %+v", second)
	}
	// The 50 and 100 page sizes cover the same history whole.
	for _, size := range []int{50, 100} {
		whole := closingBranchHistoryWire(t, f.serve(t, f.request(1, "GET",
			fmt.Sprintf("/api/closings/branch-history?branch_location_id=2&page_size=%d", size), "")), 200)
		if whole.Page != 1 || whole.PageSize != size || whole.TotalClosings != 27 ||
			len(whole.Closings) != 27 || whole.Closings[0].ID != openID ||
			whole.Closings[26].ID != ids[0] {
			t.Fatalf("page_size=%d must cover the whole history: %+v", size, whole)
		}
	}
	// A page beyond the last one is an empty array of the whole total, never an error.
	beyond := closingBranchHistoryWire(t, f.serve(t, f.request(1, "GET",
		"/api/closings/branch-history?branch_location_id=2&page=9&page_size=50", "")), 200)
	if beyond.TotalClosings != 27 || len(beyond.Closings) != 0 {
		t.Fatalf("a page beyond the last one must be empty: %+v", beyond)
	}

	// The status filter narrows only the page and its total; the chips' counts stay the totals of
	// the search scope.
	for _, tc := range []struct {
		status string
		total  int64
		ids    []int64
	}{
		{"open", 1, []int64{openID}},
		{"closed", 26, nil},
		{"correction_pending", 1, []int64{lastClosed}},
		{"proposed", 0, nil},
		{"rejected", 0, nil},
	} {
		filtered := closingBranchHistoryWire(t, f.serve(t, f.request(1, "GET",
			"/api/closings/branch-history?branch_location_id=2&status="+tc.status, "")), 200)
		if filtered.TotalClosings != tc.total || int64(len(filtered.Closings)) != minInt64(tc.total, 25) {
			t.Fatalf("the %s filter is not the asked page: %+v", tc.status, filtered)
		}
		for i, id := range tc.ids {
			if filtered.Closings[i].ID != id {
				t.Fatalf("the %s filter must keep the asked periods: %+v", tc.status, filtered.Closings)
			}
		}
		for key, want := range wantCounts {
			if filtered.StatusCounts[key] != want {
				t.Fatalf("the %s filter must not change the chip count %q: got %d want %d",
					tc.status, key, filtered.StatusCounts[key], want)
			}
		}
	}
	pendingOnly := closingBranchHistoryWire(t, f.serve(t, f.request(1, "GET",
		"/api/closings/branch-history?branch_location_id=2&status=correction_pending", "")), 200)
	if len(pendingOnly.Closings) != 1 || !pendingOnly.Closings[0].PendingCorrection ||
		pendingOnly.Closings[0].Status != "closed" {
		t.Fatalf("the pending marker filter must select the corrected closed period: %+v", pendingOnly.Closings)
	}
	// Branch 3's proposed settlement is its own and the status filter follows its transitions.
	proposed := closingBranchHistoryWire(t, f.serve(t, f.request(1, "GET",
		"/api/closings/branch-history?branch_location_id=3&status=proposed", "")), 200)
	if proposed.TotalClosings != 1 || len(proposed.Closings) != 1 ||
		proposed.Closings[0].ID != proposedID || proposed.Closings[0].Status != "proposed" ||
		proposed.StatusCounts["proposed"] != 1 || proposed.StatusCounts["closed"] != 0 {
		t.Fatalf("the proposed filter must select branch 3's proposal: %+v", proposed)
	}
	if w := f.serve(t, f.request(3, "POST", fmt.Sprintf("/api/closings/%d/decision", proposedID),
		`{"decision":"rejected","reason":"faltó contar la bodega"}`)); w.Code != 200 {
		t.Fatalf("branch 3 must reject its proposal: %d %s", w.Code, w.Body.String())
	}
	rejected := closingBranchHistoryWire(t, f.serve(t, f.request(1, "GET",
		"/api/closings/branch-history?branch_location_id=3&status=rejected", "")), 200)
	if rejected.TotalClosings != 1 || len(rejected.Closings) != 1 ||
		rejected.Closings[0].ID != proposedID || rejected.Closings[0].Status != "rejected" ||
		rejected.StatusCounts["rejected"] != 1 || rejected.StatusCounts["proposed"] != 0 {
		t.Fatalf("the rejected filter must follow the rejection: %+v", rejected)
	}

	// The search matches the rendition's own observation and its period dates, literally, and the
	// search scope drives the chip totals while the status filter narrows only the rows.
	searched := closingBranchHistoryWire(t, f.serve(t, f.request(1, "GET",
		"/api/closings/branch-history?branch_location_id=2&search=periodo%2005", "")), 200)
	if searched.TotalClosings != 1 || len(searched.Closings) != 1 ||
		searched.Closings[0].ID != ids[5] ||
		searched.StatusCounts["closed"] != 1 || searched.StatusCounts["open"] != 0 {
		t.Fatalf("the search must match the period observation: %+v", searched)
	}
	searchedOpen := closingBranchHistoryWire(t, f.serve(t, f.request(1, "GET",
		"/api/closings/branch-history?branch_location_id=2&search=periodo%2005&status=open", "")), 200)
	if searchedOpen.TotalClosings != 0 || len(searchedOpen.Closings) != 0 ||
		searchedOpen.StatusCounts["closed"] != 1 {
		t.Fatalf("search and status must narrow the rows independently: %+v", searchedOpen)
	}
	// The tray prints every rendition as `#N`: searching `#N` or `N` finds the rendition's own
	// row by its id while the literal text and period matching above still holds.
	for _, id := range []int64{ids[5], lastClosed} {
		hashed := closingBranchHistoryWire(t, f.serve(t, f.request(1, "GET",
			fmt.Sprintf("/api/closings/branch-history?branch_location_id=2&search=%%23%d", id), "")), 200)
		if hashed.TotalClosings != 1 || len(hashed.Closings) != 1 || hashed.Closings[0].ID != id ||
			hashed.StatusCounts["closed"] != 1 {
			t.Fatalf("search #%d must find its own rendition: %+v", id, hashed)
		}
		plain := closingBranchHistoryWire(t, f.serve(t, f.request(1, "GET",
			fmt.Sprintf("/api/closings/branch-history?branch_location_id=2&search=%d", id), "")), 200)
		found := false
		for _, row := range plain.Closings {
			if row.ID == id {
				found = true
			}
		}
		if !found || plain.TotalClosings < 1 {
			t.Fatalf("search %d must find its own rendition: %+v", id, plain)
		}
	}
	for _, literal := range []string{"#999999", "999999"} {
		none := closingBranchHistoryWire(t, f.serve(t, f.request(1, "GET",
			"/api/closings/branch-history?branch_location_id=2&search="+urlQueryEscape(literal), "")), 200)
		if none.TotalClosings != 0 || len(none.Closings) != 0 {
			t.Fatalf("an id that does not exist must find nothing (%q): %+v", literal, none)
		}
	}
	byDate := closingBranchHistoryWire(t, f.serve(t, f.request(1, "GET",
		"/api/closings/branch-history?branch_location_id=2&page_size=100&search="+oldest.CutAt[:10], "")), 200)
	foundOldest := false
	for _, row := range byDate.Closings {
		if row.ID == ids[0] {
			foundOldest = true
		}
	}
	if !foundOldest || byDate.TotalClosings == 0 {
		t.Fatalf("the search must match the period dates: %+v", byDate)
	}
	for _, literal := range []string{"%25", "_", "1999-12-31"} {
		none := closingBranchHistoryWire(t, f.serve(t, f.request(1, "GET",
			"/api/closings/branch-history?branch_location_id=2&search="+literal, "")), 200)
		if none.TotalClosings != 0 || len(none.Closings) != 0 {
			t.Fatalf("a literal search %q must not match wildcards or unknown dates: %+v", literal, none)
		}
		for key, count := range none.StatusCounts {
			if count != 0 {
				t.Fatalf("an empty search scope must report zero %q: %+v", key, none.StatusCounts)
			}
		}
	}

	// Branch scope: a branch reads its own history and never another branch's; the warehouse keeps
	// the access the closing history already grants it over any branch, and an unknown branch does
	// not exist. Every refusal writes nothing.
	own := closingBranchHistoryWire(t, f.serve(t, f.request(2, "GET",
		"/api/closings/branch-history?branch_location_id=2", "")), 200)
	if own.TotalClosings != 27 || len(own.Closings) == 0 {
		t.Fatalf("a branch must read its own history: %+v", own)
	}
	own3 := closingBranchHistoryWire(t, f.serve(t, f.request(3, "GET",
		"/api/closings/branch-history?branch_location_id=3", "")), 200)
	if own3.TotalClosings != 1 || own3.Closings[0].ID != proposedID {
		t.Fatalf("branch 3 must read its own history: %+v", own3)
	}
	snapshot := f.snapshot(t)
	refuse := func(r *http.Request, status int, want string) {
		t.Helper()
		closingFailureBody(t, f.serve(t, r), status, want)
	}
	refuse(f.request(0, "GET", "/api/closings/branch-history?branch_location_id=2", ""), 401,
		`{"error":"unauthenticated"}`)
	refuse(f.request(2, "GET", "/api/closings/branch-history?branch_location_id=3", ""), 403,
		`{"error":"forbidden"}`)
	refuse(f.request(3, "GET", "/api/closings/branch-history?branch_location_id=2", ""), 403,
		`{"error":"forbidden"}`)
	refuse(f.request(1, "GET", "/api/closings/branch-history?branch_location_id=99", ""), 404,
		`{"error":"not_found"}`)
	for _, query := range []string{
		"/api/closings/branch-history",
		"/api/closings/branch-history?",
		"/api/closings/branch-history?branch_location_id=1",
		"/api/closings/branch-history?branch_location_id=02",
		"/api/closings/branch-history?branch_location_id=32768",
		"/api/closings/branch-history?branch_location_id=%32",
		"/api/closings/branch-history?branch_location_id=2&page=0",
		"/api/closings/branch-history?branch_location_id=2&page=-1",
		"/api/closings/branch-history?branch_location_id=2&page=01",
		"/api/closings/branch-history?branch_location_id=2&page=abc",
		"/api/closings/branch-history?branch_location_id=2&page=%32",
		"/api/closings/branch-history?branch_location_id=2&page=1000001",
		"/api/closings/branch-history?branch_location_id=2&page_size=0",
		"/api/closings/branch-history?branch_location_id=2&page_size=10",
		"/api/closings/branch-history?branch_location_id=2&page_size=15",
		"/api/closings/branch-history?branch_location_id=2&page_size=51",
		"/api/closings/branch-history?branch_location_id=2&page_size=101",
		"/api/closings/branch-history?branch_location_id=2&page_size=05",
		"/api/closings/branch-history?branch_location_id=2&page_size=025",
		"/api/closings/branch-history?branch_location_id=2&status=",
		"/api/closings/branch-history?branch_location_id=2&status=pending",
		"/api/closings/branch-history?branch_location_id=2&status=OPEN",
		"/api/closings/branch-history?branch_location_id=2&status=correction-pending",
		"/api/closings/branch-history?branch_location_id=2&status=%63losed",
		"/api/closings/branch-history?branch_location_id=2&search=",
		"/api/closings/branch-history?branch_location_id=2&search=%20",
		"/api/closings/branch-history?branch_location_id=2&search=marzo%20",
		"/api/closings/branch-history?branch_location_id=2&search=" + strings.Repeat("a", 129),
		"/api/closings/branch-history?branch_location_id=2&branch_location_id=3",
		"/api/closings/branch-history?branch_location_id=2&page=1&page=2",
		"/api/closings/branch-history?branch_location_id=2&status=open&status=closed",
		"/api/closings/branch-history?branch_location_id=2&unknown=1",
		"/api/closings/branch-history?branch_location_id=2&",
		"/api/closings/branch-history?branch_location_id",
		"/api/closings/branch-history?branch_location_id=",
	} {
		refuse(f.request(1, "GET", query, ""), 400, `{"error":"invalid_request"}`)
	}
	if f.snapshot(t) != snapshot {
		t.Fatal("a refused branch history request changed stored state")
	}

	// S6: the existing branch history and warehouse board keep their own contracts and scope.
	legacy := closingPageWire(t, f.serve(t, f.request(1, "GET",
		"/api/closings?branch_location_id=2", "")), 200)
	if legacy.TotalClosings != 27 || len(legacy.Closings) != 25 {
		t.Fatalf("the existing branch history must keep its own contract: %+v", legacy)
	}
	for _, query := range []string{
		"/api/closings?branch_location_id=2&page_size=100",
		"/api/closings?branch_location_id=2&status=closed",
		"/api/closings?branch_location_id=2&search=periodo",
	} {
		refuse(f.request(1, "GET", query, ""), 400, `{"error":"invalid_request"}`)
	}
	board := closingBoardWire(t, f.serve(t, f.request(1, "GET", "/api/closings/board", "")), 200)
	if board.TotalClosings != 28 || len(board.Closings) == 0 {
		t.Fatalf("the warehouse board must keep its own contract: %+v", board)
	}
	refuse(f.request(2, "GET", "/api/closings/board", ""), 403, `{"error":"forbidden"}`)
}

func minInt64(a, b int64) int64 {
	if a < b {
		return a
	}
	return b
}
