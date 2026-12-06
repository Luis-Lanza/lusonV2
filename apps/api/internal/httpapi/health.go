package httpapi

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"
)

// healthRoutePath is the one unauthenticated probe of the service. It is
// registered beside the auth contract and answers with a fixed document only.
const healthRoutePath = "/api/health"

// healthTimeout bounds the database round trip so a hung database answers
// unavailable long before the container probe gives up on the response.
const healthTimeout = 2 * time.Second

// Pinger is the whole database capability the probe needs. A pool satisfies it,
// and nothing else is reachable from the handler: a health request cannot write,
// count rows or read migration state.
type Pinger interface {
	Ping(ctx context.Context) error
}

// NewWithHealth mounts the service health probe on a handler built by another
// factory, following the composed surfaces of this package. It owns only its own
// path, every other request is forwarded unchanged, and the answer is derived
// from the database ping instead of any stored or compiled detail.
func NewWithHealth(base http.Handler, database Pinger) (http.Handler, error) {
	if base == nil || database == nil {
		return nil, errors.New("health probe unavailable")
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// An ambiguous health path is refused before the handler can set its own
		// response headers, exactly like every other composed path of this package.
		if !healthPath(r) {
			failure(w, 404, "not_found")
			return
		}
		if r.URL.Path == healthRoutePath {
			health(w, r, database)
			return
		}
		// Every other request is forwarded untouched: this wrapper owns one path
		// and must not add a header to the responses of any other route.
		base.ServeHTTP(w, r)
	}), nil
}

// healthPath refuses an ambiguous health path: anything below the route and any
// encoded alias of the route itself is not_found, never a silent redirect. Every
// path outside the route is admitted here and forwarded as is.
func healthPath(r *http.Request) bool {
	p := r.URL.Path
	if p == healthRoutePath {
		return r.URL.EscapedPath() == p
	}
	return !strings.HasPrefix(p, healthRoutePath+"/")
}

// health publishes exactly one field: the database answered the bounded ping or
// it did not. No DSN, build version, row count, migration state or driver error
// reaches the response, and no cookie is written on either branch.
func health(w http.ResponseWriter, r *http.Request, database Pinger) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if !method(w, r, http.MethodGet) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), healthTimeout)
	defer cancel()
	if database.Ping(ctx) != nil {
		respond(w, 503, map[string]string{"status": "unavailable"})
		return
	}
	respond(w, 200, map[string]string{"status": "ok"})
}
