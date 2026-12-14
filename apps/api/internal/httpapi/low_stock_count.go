package httpapi

import (
	"net/http"
	"strconv"
	"strings"

	"luson/api/internal/auth"
	"luson/api/internal/config"
	"luson/api/internal/inventory"
)

// lowStockCountPath is the single admitted resource of this contract: the low stock counter
// of the session's own assigned location (S7). It lives in the inventory namespace beside
// the threshold pair, and it is one exact path -- there is no identity below it, because
// there is no location to name: the counter answers the branch the operator is assigned to
// and nothing else (S8).
const lowStockCountPath = "/api/inventory/low-stock/counts"

// NewWithLowStockCount mounts the low stock counter on a handler built by the inventory
// factory. Without this constructor the counter stays unregistered, exactly like every
// other composed surface, and every other request is forwarded unchanged.
func NewWithLowStockCount(base http.Handler, service *auth.Service, cfg config.Auth, stock *inventory.Store) (http.Handler, error) {
	if base == nil || service == nil || stock == nil {
		return nil, inventory.ErrInvalid
	}
	parsed, err := config.ParseAuth(config.LocalTrial, cfg.Origin, cfg.Listen, cfg.TLSCert, cfg.TLSKey)
	if err != nil || parsed != cfg {
		return nil, inventory.ErrInvalid
	}
	api := &API{service, cfg}
	counts := api.lowStockCount(stock)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		// An ambiguous spelling of the counter is refused before the handler can answer, so
		// ServeMux never cleans it into a different resource, exactly like the threshold pair
		// beside it.
		if !lowStockCountSafe(r) {
			failure(w, 404, "not_found")
			return
		}
		if lowStockCountRoute(r.URL.Path) {
			counts(w, r)
			return
		}
		base.ServeHTTP(w, r)
	}), nil
}

// lowStockCountRoute reports whether this path belongs to the counter contract.
func lowStockCountRoute(path string) bool {
	return path == lowStockCountPath || strings.HasPrefix(path, lowStockCountPath+"/")
}

// lowStockCountSafe refuses ambiguous spellings of the counter -- a doubled slash, a dot
// segment, a backslash, a NUL or an encoded alias -- and admits every other path, which is
// forwarded as it arrived.
func lowStockCountSafe(r *http.Request) bool {
	p := r.URL.Path
	if !lowStockCountRoute(p) {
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

// lowStockCount serves the counter, with the conventions of the transfers counter: one
// method, a query string refused because none is part of this contract, the passive read
// header admitted and never required -- the panel refreshes on its own -- and the counters
// as decimal text, the representation that endpoint already uses.
func (a *API) lowStockCount(store *inventory.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		// There is no resource below the counter, and no parameter names a location: the
		// assigned one is the only one this read answers (S8).
		if r.URL.Path != lowStockCountPath {
			failure(w, 404, "not_found")
			return
		}
		// A session that still owes its password change is refused here, with exactly the
		// status and body the composition refuses it with for every other inventory read.
		// This contract answers ahead of that preflight -- it is mounted on top of it, like the
		// threshold pair beside it -- so it states the same refusal instead of letting the
		// session fall through to a store that would answer a different shape.
		if token, unique := readCookie(r, sessionCookie); unique && token != "" {
			if session, _, err := a.service.Peek(r.Context(), token); err == nil && session.Identity.MustChangePassword {
				failure(w, 403, "password_change_required")
				return
			}
		}
		if !method(w, r, http.MethodGet) {
			return
		}
		// A malformed selector is refused instead of being read as absence.
		if _, valid := passiveMode(r); !valid {
			failure(w, 400, "invalid_request")
			return
		}
		// The counter is inherently passive even when no selector is supplied, so the badge
		// never keeps a session alive on its own. Clone rather than changing the caller's
		// request/header ownership.
		passive := r.Clone(r.Context())
		passive.Header.Set(passiveHeader, "1")
		actor, ok := a.inventoryIdentity(w, passive)
		if !ok {
			return
		}
		if r.URL.RawQuery != "" || r.URL.ForceQuery {
			failure(w, 400, "invalid_request")
			return
		}
		counts, err := store.LowStockCounts(r.Context(), actor)
		if err != nil {
			// The refusals of this read are the inventory read's own: an identity the store cannot
			// resolve is a malformed request -- every session that should not count was already
			// refused above or by the composition -- and the rest is the store being unavailable.
			inventoryFailure(w, err)
			return
		}
		respond(w, 200, struct {
			BatteryCount string `json:"battery_count"`
			OtherCount   string `json:"other_count"`
			TotalCount   string `json:"total_count"`
		}{strconv.FormatInt(counts.Battery, 10), strconv.FormatInt(counts.Other, 10),
			strconv.FormatInt(counts.Total, 10)})
	}
}
