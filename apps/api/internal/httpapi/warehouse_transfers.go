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
	"luson/api/internal/transfers"
)

// warehouseTransfersPath is the one literal this wrapper owns: the warehouse administrator's audit of
// every dispatch of every branch.
const warehouseTransfersPath = "/api/warehouse/transfers"

// The bounded facts of this contract's query: the transport ceiling of the raw query, the day layout an
// operator types, the ceiling of a page and the page size a read starts with -- the same defaults and
// the same caps the participant list states, so the two lists page alike (S8).
const (
	warehouseTransfersQueryCeiling    = 1024
	warehouseTransfersDayLayout       = "2006-01-02"
	warehouseTransfersMaxPage         = 1_000_000
	warehouseTransfersDefaultPageSize = 25
)

// NewWithWarehouseTransfers mounts the warehouse's dispatch audit on the composed handler. It is a
// wrapper on purpose, exactly like the ledger: it owns one literal, every other request is forwarded
// unchanged, and no existing constructor is touched -- the route is additive and warehouse-only (S9).
func NewWithWarehouseTransfers(base http.Handler, service *auth.Service, cfg config.Auth, store *transfers.Store) (http.Handler, error) {
	if base == nil || service == nil || store == nil {
		return nil, transfers.ErrUnavailable
	}
	parsed, err := config.ParseAuth(config.LocalTrial, cfg.Origin, cfg.Listen, cfg.TLSCert, cfg.TLSKey)
	if err != nil || parsed != cfg {
		return nil, transfers.ErrUnavailable
	}
	api := &API{service, cfg}
	mux := http.NewServeMux()
	mux.HandleFunc(warehouseTransfersPath, api.warehouseTransfers(store))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if warehouseTransfersRequest(r) {
			// An ambiguous spelling of this literal is refused here, before the handler can set its
			// response headers, and never cleaned into the literal: ServeMux would answer a different
			// resource for a doubled slash or a dot segment, so the discipline the ledger applies to its
			// own literal is applied to this one as well.
			if !warehouseTransfersExact(r) {
				failure(w, 404, "not_found")
				return
			}
			mux.ServeHTTP(w, r)
			return
		}
		base.ServeHTTP(w, r)
	}), nil
}

// warehouseTransfersRequest reports whether this request belongs to this contract at all: the exact
// literal, or a spelling of it that would name it if it were cleaned (a doubled slash, a dot segment, a
// trailing slash, a backslash read as a separator, a NUL, or an escaped alias of the same bytes).
func warehouseTransfersRequest(r *http.Request) bool {
	if r.URL == nil {
		return false
	}
	decoded := r.URL.Path
	if decoded == warehouseTransfersPath {
		return true
	}
	if strings.ContainsRune(decoded, 0) {
		return warehouseTransfersCleaned(strings.ReplaceAll(decoded, "\x00", "")) == warehouseTransfersPath
	}
	return warehouseTransfersCleaned(decoded) == warehouseTransfersPath
}

// warehouseTransfersCleaned is the lenient reading a mux would apply to a path: a backslash read as a
// separator and the dot segments, the doubled slashes and the trailing slash resolved away.
func warehouseTransfersCleaned(target string) string {
	return path.Clean(strings.ReplaceAll(target, `\`, "/"))
}

// warehouseTransfersExact reports whether this request names the audit and nothing else: the literal,
// with no escaped spelling of the same bytes beside it.
func warehouseTransfersExact(r *http.Request) bool {
	return r.URL.Path == warehouseTransfersPath && r.URL.EscapedPath() == warehouseTransfersPath
}

// warehouseTransfers serves the audit of every transfer of the installation (S2). Only the warehouse
// administrator reads it, and the read publishes no line that writes anything: this contract has no
// mutation at all, so it takes no part in the approval, dispatch, receipt or cancellation cycle (S1).
func (a *API) warehouseTransfers(store *transfers.Store) http.HandlerFunc {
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
		// Authorization precedes the method and the query, and it is the ledger's own gate: account 1,
		// location 1 and no pending password change (S3). A branch therefore learns nothing about this
		// contract, and it is refused with the same code and the same envelope the ledger already gives
		// it -- one permission, one refusal.
		if err := a.service.Administrator(r.Context(), token); err != nil {
			administrationFailure(w, err)
			return
		}
		if !method(w, r, http.MethodGet) {
			return
		}
		filter, err := warehouseTransfersQuery(r.URL.RawQuery)
		if err != nil {
			failure(w, 400, "invalid_request")
			return
		}
		page, err := store.WarehouseList(r.Context(), filter.query())
		if err != nil {
			warehouseTransfersFailure(w, err)
			return
		}
		answer, err := warehouseTransfersAnswer(filter, page)
		if err != nil {
			failure(w, 503, "service_unavailable")
			return
		}
		respond(w, 200, answer)
	}
}

// warehouseTransfersFailure publishes the read model's own decision: a query the contract refuses names
// the request, and anything unexpected fails closed instead of leaking a driver decision.
func warehouseTransfersFailure(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, transfers.ErrInvalid):
		failure(w, 400, "invalid_request")
	default:
		failure(w, 503, "service_unavailable")
	}
}

// warehouseTransfersFilter is the validated filter of one read, with both windows already placed on
// the Bolivia calendar as the half-open pairs the read model wants: the creation window and, beside it
// and independently, the dispatch window (S7, S12).
type warehouseTransfersFilter struct {
	Status      string
	Origin      int
	Destination int
	// From and Until are the creation window; DispatchedFrom and DispatchedUntil are the dispatch
	// window. They are composed by one helper and are two terms of one read, so stating both intersects
	// them and neither replaces the other.
	From, Until                     *time.Time
	DispatchedFrom, DispatchedUntil *time.Time
	Page                            int64
	PageSize                        int
}

// query is the read model's own query, composed here and validated nowhere else twice: the handler
// states both windows the store can only accept, and the store keeps its own guard for every other
// caller.
func (f warehouseTransfersFilter) query() transfers.WarehouseQuery {
	return transfers.WarehouseQuery{
		Page: f.Page, PageSize: f.PageSize, Status: f.Status,
		Origin: f.Origin, Destination: f.Destination,
		CreatedFrom: f.From, CreatedUntil: f.Until,
		DispatchedFrom: f.DispatchedFrom, DispatchedUntil: f.DispatchedUntil,
	}
}

// warehouseTransfersQuery reads the whole query of an audit read. Every part is judged and nothing is
// guessed: an unknown key, a repeated key, an empty value, a bare separator, a value outside the closed
// vocabulary, a page outside the contract and a day that does not belong to the calendar are all the
// same refusal, because a filter this server happened to parse is not the same thing as a filter the
// client asked for -- the discipline the neighbouring ledger read already states.
func warehouseTransfersQuery(raw string) (warehouseTransfersFilter, error) {
	filter := warehouseTransfersFilter{Status: "all", Page: 1, PageSize: warehouseTransfersDefaultPageSize}
	invalid := func() (warehouseTransfersFilter, error) { return warehouseTransfersFilter{}, transfers.ErrInvalid }
	if raw == "" {
		return filter, nil
	}
	if len(raw) > warehouseTransfersQueryCeiling {
		return invalid()
	}
	// The query is decoded before it is judged, exactly like the ledger's: a conforming encoder escapes
	// the bytes it must, and a server that read RawQuery would refuse the spelling a browser produces.
	values, err := url.ParseQuery(raw)
	if err != nil {
		return invalid()
	}
	// A bare separator is refused even though url.ParseQuery drops it in silence: `?status=all&` parses
	// to the same map as its clean spelling, and the contract says they are refused.
	for _, segment := range strings.Split(raw, "&") {
		if segment == "" {
			return invalid()
		}
	}
	var from, until, dispatchedFrom, dispatchedUntil *time.Time
	for key, published := range values {
		if len(published) != 1 || published[0] == "" {
			return invalid()
		}
		value := published[0]
		if strings.ContainsRune(value, 0) {
			return invalid()
		}
		switch key {
		case "status":
			if !warehouseTransfersStatus(value) {
				return invalid()
			}
			filter.Status = value
		case "origin", "destination":
			// "all" is every location, and the warehouse is a location like any other here: a transfer to
			// or from it is one of the transfers this audit lists (S2).
			if value == "all" {
				continue
			}
			id, ok := ledgerInteger(value, 1, 32767)
			if !ok {
				return invalid()
			}
			if key == "origin" {
				filter.Origin = int(id)
			} else {
				filter.Destination = int(id)
			}
		case "created_from", "created_until", "dispatched_from", "dispatched_until":
			// Both windows are read by the same day reader and composed by the same day-to-window
			// helper below, so the dispatch pair obeys the creation pair's rule instead of a second one
			// (S12): one calendar, one day layout, one half-open composition, one refusal.
			day, ok := warehouseTransfersDay(value)
			if !ok {
				return invalid()
			}
			switch key {
			case "created_from":
				from = &day
			case "created_until":
				until = &day
			case "dispatched_from":
				dispatchedFrom = &day
			default:
				dispatchedUntil = &day
			}
		case "page":
			page, ok := ledgerInteger(value, 1, warehouseTransfersMaxPage)
			if !ok {
				return invalid()
			}
			filter.Page = page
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
	composedFrom, composedUntil, err := warehouseTransfersWindow(from, until)
	if err != nil {
		return invalid()
	}
	dispatchedStart, dispatchedEnd, err := warehouseTransfersWindow(dispatchedFrom, dispatchedUntil)
	if err != nil {
		return invalid()
	}
	filter.From, filter.Until = composedFrom, composedUntil
	filter.DispatchedFrom, filter.DispatchedUntil = dispatchedStart, dispatchedEnd
	return filter, nil
}

// warehouseTransfersStatus admits the filter's closed vocabulary, which is the transfer domain's own
// list plus its "all", and never a word this contract would have to guess.
func warehouseTransfersStatus(status string) bool {
	switch status {
	case "all", "pending", "approved", "rejected", "in_transit", "received", "cancelled":
		return true
	}
	return false
}

// warehouseTransfersDay reads the day an operator typed: one calendar date, `YYYY-MM-DD`, and nothing
// else. "2026-12-1" and "2026-12-01T00:00:00Z" are spellings this contract never writes, and a date that
// is not a day of the calendar (2026-02-30) is refused by the calendar itself.
func warehouseTransfersDay(value string) (time.Time, bool) {
	day, err := time.Parse(warehouseTransfersDayLayout, value)
	if err != nil || day.IsZero() || day.Format(warehouseTransfersDayLayout) != value {
		return time.Time{}, false
	}
	return day, true
}

// warehouseTransfersWindow composes the two typed days into the half-open pair the read model wants,
// with the repository's own rule: both are Bolivia calendar days and both are inclusive, so the window
// starts at midnight of the first typed day and ends where the day after the last one starts (S6, S7).
// It is the one composer of this contract: the creation pair and the dispatch pair of S12 both come
// through it, so the two windows obey one rule and never two. The offset is the ledger's -- a fixed
// -04:00, never a named zone, because the production image carries no tzdata -- and no bound is ever
// recomposed here: a window a reader is shown is the window that was read. Either bound may be absent,
// and the absent one stays absent: an open end is open.
func warehouseTransfersWindow(from, until *time.Time) (start, end *time.Time, err error) {
	midnight := func(day *time.Time, days int) *time.Time {
		if day == nil {
			return nil
		}
		moment := time.Date(day.Year(), day.Month(), day.Day(), 0, 0, 0, 0, ledgerZone).
			AddDate(0, 0, days)
		return &moment
	}
	// The half-open end is the instant the day AFTER the last typed one starts, which is what makes the
	// typed day inclusive on both ends.
	start, end = midnight(from, 0), midnight(until, 1)
	if start != nil && end != nil && !start.Before(*end) {
		// A window that is inverted or empty is not a stretch of time, exactly as the read model states.
		return nil, nil, transfers.ErrInvalid
	}
	return start, end, nil
}

// warehouseTransferRowDTO is one transfer as the audit publishes it: the reference, the kind, the state,
// both branches, the creation date, the dispatch date, the line count and the total units (S4). Its
// naming and its time format are the transfer DTOs' own, so one screen reads the same words on both
// contracts, and it publishes the two facts the acta rule reads (state and dispatch instant) without
// deciding anything: there is deliberately no "acta available" boolean here, because the route that
// serves the paper stays the only authority on whether the paper exists (S5).
type warehouseTransferRowDTO struct {
	ID                      string         `json:"id"`
	Reference               string         `json:"reference"`
	Kind                    transfers.Kind `json:"kind"`
	Status                  string         `json:"status"`
	OriginLocationID        int            `json:"origin_location_id"`
	OriginLocationName      string         `json:"origin_location_name"`
	DestinationLocationID   int            `json:"destination_location_id"`
	DestinationLocationName string         `json:"destination_location_name"`
	CreatedAt               string         `json:"created_at"`
	// DispatchedAt is present exactly when the transfer was dispatched, like the participant DTO states
	// it: a transfer that was never dispatched publishes no instant at all.
	DispatchedAt *string `json:"dispatched_at,omitempty"`
	// LineCount and Units are the S4 aggregates, published as decimal text like every other bigint of
	// this API.
	LineCount string `json:"line_count"`
	Units     string `json:"units"`
}

// warehouseTransferPageDTO is the whole answer: the page, its size, the state the filter applied, the
// count of the whole filtered set and the rows of this page -- the same envelope the participant list
// publishes, so a screen pages this one the way it pages that one.
type warehouseTransferPageDTO struct {
	Page       int64                     `json:"page"`
	PageSize   int                       `json:"page_size"`
	Status     string                    `json:"status"`
	TotalCount string                    `json:"total_count"`
	Records    []warehouseTransferRowDTO `json:"records"`
}

// warehouseTransfersAnswer projects the stored page into the answer. A page whose own numbers, whose
// state or whose rows do not describe the filter that was asked for is a shape this server cannot have
// written, so it fails closed instead of publishing it.
func warehouseTransfersAnswer(filter warehouseTransfersFilter, page transfers.WarehousePage) (warehouseTransferPageDTO, error) {
	if page.Page != filter.Page || page.PageSize != filter.PageSize || page.Total < 0 ||
		page.Records == nil {
		return warehouseTransferPageDTO{}, transfers.ErrUnavailable
	}
	answer := warehouseTransferPageDTO{
		Page: page.Page, PageSize: page.PageSize, Status: filter.Status,
		TotalCount: strconv.FormatInt(page.Total, 10),
		Records:    make([]warehouseTransferRowDTO, 0, len(page.Records)),
	}
	for _, row := range page.Records {
		if row.ID < 1 || row.Reference == "" || !warehouseTransfersStatus(row.Status) ||
			row.Status == "all" || row.Origin.ID < 1 || row.Origin.Name == "" ||
			row.Destination.ID < 1 || row.Destination.Name == "" || row.CreatedAt.IsZero() ||
			row.LineCount < 0 || row.Units < 0 {
			return warehouseTransferPageDTO{}, transfers.ErrUnavailable
		}
		dto := warehouseTransferRowDTO{
			ID: strconv.FormatInt(row.ID, 10), Reference: row.Reference, Kind: row.Kind,
			Status:           row.Status,
			OriginLocationID: row.Origin.ID, OriginLocationName: row.Origin.Name,
			DestinationLocationID: row.Destination.ID, DestinationLocationName: row.Destination.Name,
			CreatedAt: row.CreatedAt.UTC().Format(time.RFC3339Nano),
			LineCount: strconv.FormatInt(row.LineCount, 10),
			Units:     strconv.FormatInt(row.Units, 10),
		}
		if row.DispatchedAt != nil {
			stamp := row.DispatchedAt.UTC().Format(time.RFC3339Nano)
			dto.DispatchedAt = &stamp
		}
		answer.Records = append(answer.Records, dto)
	}
	return answer, nil
}
