package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"luson/api/internal/auth"
	"luson/api/internal/config"
	"luson/api/internal/inventory"
)

// lowStockThresholdPath is the single admitted resource of this contract: the global pair
// of low stock thresholds (S1). It lives in the inventory namespace because it is a number
// an inventory read means, and it is one exact path -- there is no identity below it.
const lowStockThresholdPath = "/api/inventory/thresholds"

// NewWithLowStockSettings mounts the global low stock threshold pair on a handler built by
// the inventory factory. Without this constructor the pair stays unregistered, exactly like
// every other composed surface, and every other request is forwarded unchanged.
func NewWithLowStockSettings(base http.Handler, service *auth.Service, cfg config.Auth, stock *inventory.Store) (http.Handler, error) {
	if base == nil || service == nil || stock == nil {
		return nil, inventory.ErrThresholdUnavailable
	}
	parsed, err := config.ParseAuth(config.LocalTrial, cfg.Origin, cfg.Listen, cfg.TLSCert, cfg.TLSKey)
	if err != nil || parsed != cfg {
		return nil, inventory.ErrThresholdUnavailable
	}
	api := &API{service, cfg}
	thresholds := api.lowStockThresholds(stock)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		// An ambiguous threshold path is refused before the handler can set its response
		// headers, exactly like the ingress, adjustment and catalog routes.
		if !lowStockThresholdSafe(r) {
			failure(w, 404, "not_found")
			return
		}
		if lowStockThresholdRoute(r.URL.Path) {
			thresholds(w, r)
			return
		}
		base.ServeHTTP(w, r)
	}), nil
}

// lowStockThresholdRoute reports whether this path belongs to the threshold contract.
func lowStockThresholdRoute(path string) bool {
	return path == lowStockThresholdPath || strings.HasPrefix(path, lowStockThresholdPath+"/")
}

// lowStockThresholdSafe refuses ambiguous threshold paths -- a doubled slash, a dot segment,
// a backslash, a NUL or an encoded alias -- and admits every other path, which is forwarded
// as it arrived.
func lowStockThresholdSafe(r *http.Request) bool {
	p := r.URL.Path
	if !lowStockThresholdRoute(p) {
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

// lowStockFailure publishes the store's own decision and nothing else. The authentication and
// authorization refusals are delegated to the administration surface's own mapping, so a
// branch operator and an unauthenticated caller are refused exactly there as here.
func lowStockFailure(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, auth.ErrSession), errors.Is(err, auth.ErrAdminForbidden),
		errors.Is(err, auth.ErrAdminInvalid), errors.Is(err, auth.ErrLimited):
		administrationFailure(w, err)
	case errors.Is(err, inventory.ErrInvalid):
		failure(w, 400, "invalid_request")
	case errors.Is(err, inventory.ErrThresholdForbidden):
		failure(w, 403, "forbidden")
	default:
		failure(w, 503, "service_unavailable")
	}
}

// lowStockAdministrator is the write surface gate: the same authority /api/admin already
// applies -- account 1 of the warehouse, not under a forced password change -- and it runs
// before the query, the body and any idle renewal, so a refused caller never reaches a
// statement, the mutation guard or the decoder (S2). The pending password change is refused
// earlier still, ahead of the method check, so this gate never judges one.
func (a *API) lowStockAdministrator(w http.ResponseWriter, r *http.Request) bool {
	token, unique := readCookie(r, sessionCookie)
	if !unique {
		failure(w, 400, "invalid_request")
		return false
	}
	if token == "" {
		failure(w, 401, "unauthenticated")
		return false
	}
	if err := a.service.Administrator(r.Context(), token); err != nil {
		administrationFailure(w, err)
		return false
	}
	return true
}

// lowStockThresholds serves the pair. The GET answers it to any authenticated session and is
// the only method that accepts the passive read header; the PUT replaces it for the
// warehouse administrator only. Both refuse a session whose password change is still pending,
// with the composition's own refusal and before the method is judged, and both refuse a query
// string, because none is part of this contract.
func (a *API) lowStockThresholds(store *inventory.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		// There is no resource below the pair: the price, the amount and the location a
		// threshold would be scoped to do not exist here, because the pair is global (S1).
		if r.URL.Path != lowStockThresholdPath {
			failure(w, 404, "not_found")
			return
		}
		// A session that still owes its password change is refused here, with exactly the
		// status and body the composition refuses it with for every other inventory read, and
		// before the method check, so neither method tells that session anything about the
		// pair. This contract answers ahead of that preflight -- it is mounted on top of it --
		// so it states the same refusal itself.
		if token, unique := readCookie(r, sessionCookie); unique && token != "" {
			if session, _, err := a.service.Peek(r.Context(), token); err == nil && session.Identity.MustChangePassword {
				failure(w, 403, "password_change_required")
				return
			}
		}
		if r.Method != http.MethodGet && r.Method != http.MethodPut {
			w.Header().Set("Allow", "GET, PUT")
			failure(w, 405, "method_not_allowed")
			return
		}
		if r.Method == http.MethodPut {
			if !a.lowStockAdministrator(w, r) {
				return
			}
			if r.URL.RawQuery != "" || r.URL.ForceQuery {
				failure(w, 400, "invalid_request")
				return
			}
			if !a.GuardMutation(w, r) {
				return
			}
			pair, err := decodeLowStockThresholds(r)
			if err != nil {
				lowStockFailure(w, err)
				return
			}
			// The actor is the session's, never the body's: the store re-checks it, so a
			// caller outside this surface cannot write the pair either.
			actor, ok := a.inventoryIdentity(w, r)
			if !ok {
				return
			}
			written, err := store.SetThresholds(r.Context(), actor, pair)
			if err != nil {
				lowStockFailure(w, err)
				return
			}
			respond(w, 200, written)
			return
		}
		actor, ok := a.inventoryIdentity(w, r)
		if !ok {
			return
		}
		if r.URL.RawQuery != "" || r.URL.ForceQuery {
			failure(w, 400, "invalid_request")
			return
		}
		stored, err := store.Thresholds(r.Context(), actor)
		if err != nil {
			lowStockFailure(w, err)
			return
		}
		respond(w, 200, stored)
	}
}

// decodeLowStockThresholds reads the one document of this contract: exactly the two counters
// of the pair, both required, each one a canonical non-negative decimal integer no wider than
// the column. The administration decoder supplies the framing -- one JSON content type, a
// bounded body, no duplicate or unknown keys, no nulls, no nested objects -- so this function
// only decides the two numbers.
func decodeLowStockThresholds(r *http.Request) (inventory.Thresholds, error) {
	fields, err := administrationFields(r, "battery_threshold", "other_threshold")
	if err != nil {
		return inventory.Thresholds{}, err
	}
	battery, batteryOK := lowStockThreshold(fields, "battery_threshold")
	other, otherOK := lowStockThreshold(fields, "other_threshold")
	if len(fields) != 2 || !batteryOK || !otherOK {
		return inventory.Thresholds{}, inventory.ErrInvalid
	}
	pair := inventory.Thresholds{Battery: battery, Other: other}
	if !pair.Valid() {
		return inventory.Thresholds{}, inventory.ErrInvalid
	}
	return pair, nil
}

// lowStockThreshold reads one counter: a JSON number token in canonical decimal form, from
// zero to the column's own bound. A fraction, an exponent, a padded spelling, a sign, a text
// value or a boolean is never an alias for one of these integers.
func lowStockThreshold(fields map[string]any, key string) (int64, bool) {
	value, ok := fields[key].(json.Number)
	if !ok {
		return 0, false
	}
	text := value.String()
	n, err := strconv.ParseInt(text, 10, 32)
	if err != nil || n < 0 || strconv.FormatInt(n, 10) != text {
		return 0, false
	}
	return n, true
}
