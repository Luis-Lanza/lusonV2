package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"strings"
	"unicode/utf8"

	"luson/api/internal/auth"
	"luson/api/internal/chatarra"
	"luson/api/internal/config"
)

const (
	// chatarraBuyersRoutePath is the collection of the warehouse's scrap-buyer registry.
	// It is the chatarra vertical's own prefix, so the buyer registry and the scrap sale
	// later mounted beside it share a vertical no branch surface publishes.
	chatarraBuyersRoutePath = "/api/chatarra/buyers"
	// chatarraBuyerBodyLimit bounds decoding work well below the HTTP read timeout: the
	// widest admitted document is a 120-character name and a 200-character contact.
	chatarraBuyerBodyLimit = 4 << 10
	// chatarraBuyerMaxPageSize restates the store bound, so an inadmissible page never
	// reaches it.
	chatarraBuyerMaxPageSize = 50
)

// ChatarraBuyers is the scrap-buyer registry this surface mounts: the warehouse
// administrator gate the rest of the warehouse surface applies and the three operations
// of this contract. The store implements it and rechecks the same gate inside every
// operation, so the surface never derives authority from the request alone.
type ChatarraBuyers interface {
	Authorize(ctx context.Context, actor auth.Identity) error
	List(ctx context.Context, actor auth.Identity, q chatarra.BuyerQuery) (chatarra.BuyerPage, error)
	Create(ctx context.Context, actor auth.Identity, in chatarra.CreateInput) (chatarra.Buyer, error)
	Edit(ctx context.Context, actor auth.Identity, id int64, in chatarra.EditInput) (chatarra.Buyer, error)
}

// NewWithChatarraBuyers mounts the warehouse scrap-buyer registry on a handler built by
// another factory, following the warehouse business registry. The composed constructor
// keeps every existing factory untouched: this one owns only its own collection path,
// every other request is forwarded unchanged, and the store is the final authority for
// both the reads and the writes.
func NewWithChatarraBuyers(base http.Handler, service *auth.Service, cfg config.Auth,
	store ChatarraBuyers) (http.Handler, error) {
	if base == nil || service == nil || store == nil {
		return nil, chatarra.ErrUnavailable
	}
	parsed, err := config.ParseAuth(config.LocalTrial, cfg.Origin, cfg.Listen, cfg.TLSCert, cfg.TLSKey)
	if err != nil || parsed != cfg {
		return nil, chatarra.ErrUnavailable
	}
	api := &API{service, cfg}
	routes := api.chatarraBuyerRoutes(store)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		// An ambiguous buyer path is refused before the handler can set its response headers,
		// exactly like the other warehouse registries.
		if !chatarraBuyerPath(r) {
			failure(w, 404, "not_found")
			return
		}
		if chatarraBuyerRoute(r.URL.Path) {
			routes.ServeHTTP(w, r)
			return
		}
		base.ServeHTTP(w, r)
	}), nil
}

// chatarraBuyerRoute reports whether this path belongs to the scrap-buyer contract.
func chatarraBuyerRoute(path string) bool {
	return path == chatarraBuyersRoutePath || strings.HasPrefix(path, chatarraBuyersRoutePath+"/")
}

// chatarraBuyerPath refuses ambiguous buyer paths: a doubled slash, a dot segment, a
// backslash, a NUL or an encoded alias is not_found, never a silent redirect to a
// different resource. Every path outside the collection is admitted here and forwarded
// as is.
func chatarraBuyerPath(r *http.Request) bool {
	p := r.URL.Path
	if !chatarraBuyerRoute(p) {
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

// chatarraBuyerRoutes registers the collection, the identity and the fallback of this
// contract. Any other path below the collection is an unknown route answered as JSON,
// never a cleaned or redirected path.
func (a *API) chatarraBuyerRoutes(store ChatarraBuyers) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc(chatarraBuyersRoutePath, a.chatarraBuyersCollection(store))
	mux.HandleFunc(chatarraBuyersRoutePath+"/{id}", a.chatarraBuyerItem(store))
	mux.HandleFunc(chatarraBuyersRoutePath+"/", func(w http.ResponseWriter, r *http.Request) {
		failure(w, 404, "not_found")
	})
	return mux
}

// chatarraBuyerFailure publishes the domain's own decision and nothing else.
func chatarraBuyerFailure(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, chatarra.ErrInvalid):
		failure(w, 400, "invalid_request")
	case errors.Is(err, chatarra.ErrForbidden):
		failure(w, 403, "forbidden")
	case errors.Is(err, chatarra.ErrNotFound):
		failure(w, 404, "not_found")
	case errors.Is(err, chatarra.ErrConflict):
		failure(w, 409, "conflict")
	default:
		failure(w, 503, "service_unavailable")
	}
}

// chatarraBuyerAdmin is the surface gate: the session identity resolved by the same
// reader the rest of the warehouse surface uses, admitted here by the store's warehouse
// administrator decision before any method, payload or body work. Authorization therefore
// precedes everything else, and a refused caller never reaches a statement or the
// mutation guard.
func (a *API) chatarraBuyerAdmin(w http.ResponseWriter, r *http.Request,
	store ChatarraBuyers) (auth.Identity, bool) {
	actor, ok := a.inventoryIdentity(w, r)
	if !ok {
		return auth.Identity{}, false
	}
	if err := store.Authorize(r.Context(), actor); err != nil {
		chatarraBuyerFailure(w, err)
		return auth.Identity{}, false
	}
	return actor, true
}

// chatarraBuyerIdentity is the strict reader of this contract: decimal digits only, no
// sign, no padding and no fraction. The identity column is a bigint, so no other bound
// applies.
func chatarraBuyerIdentity(raw string) (int64, error) {
	id, err := canonicalAdjustmentInteger(raw, math.MaxInt64)
	if err != nil {
		return 0, chatarra.ErrInvalid
	}
	return id, nil
}

// chatarraBuyersCollection lists one page of the registry or creates one buyer. The
// guards run in the other warehouse contracts' order: authority, method, framing, then
// the same-origin and CSRF guard, then the canonical document.
func (a *API) chatarraBuyersCollection(store ChatarraBuyers) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		actor, ok := a.chatarraBuyerAdmin(w, r, store)
		if !ok {
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodPost {
			w.Header().Set("Allow", "GET, POST")
			failure(w, 405, "method_not_allowed")
			return
		}
		if r.Method == http.MethodGet {
			// A bare separator is an ambiguous framing, not the default page.
			if r.URL.RawQuery == "" && r.URL.ForceQuery {
				failure(w, 400, "invalid_request")
				return
			}
			query, err := chatarraBuyerQuery(r.URL.RawQuery)
			if err != nil {
				chatarraBuyerFailure(w, err)
				return
			}
			page, err := store.List(r.Context(), actor, query)
			if err != nil {
				chatarraBuyerFailure(w, err)
				return
			}
			record, err := chatarraBuyerPageRecord(page)
			if err != nil {
				chatarraBuyerFailure(w, err)
				return
			}
			respond(w, 200, record)
			return
		}
		// A write never carries a query string.
		if r.URL.RawQuery != "" || r.URL.ForceQuery {
			failure(w, 400, "invalid_request")
			return
		}
		if !a.GuardMutation(w, r) {
			return
		}
		in, err := decodeChatarraBuyerCreate(r)
		if err != nil {
			chatarraBuyerFailure(w, err)
			return
		}
		buyer, err := store.Create(r.Context(), actor, in)
		if err != nil {
			chatarraBuyerFailure(w, err)
			return
		}
		record, err := chatarraBuyerRecord(buyer)
		if err != nil {
			chatarraBuyerFailure(w, err)
			return
		}
		respond(w, 201, record)
	}
}

// chatarraBuyerItem replaces the buyer document the path names. PUT states the whole
// editable document: the mandatory name and the optional contact.
func (a *API) chatarraBuyerItem(store ChatarraBuyers) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		actor, ok := a.chatarraBuyerAdmin(w, r, store)
		if !ok {
			return
		}
		if r.URL.RawQuery != "" || r.URL.ForceQuery {
			failure(w, 400, "invalid_request")
			return
		}
		if r.Method != http.MethodPut {
			w.Header().Set("Allow", "PUT")
			failure(w, 405, "method_not_allowed")
			return
		}
		id, err := chatarraBuyerIdentity(r.PathValue("id"))
		if err != nil {
			chatarraBuyerFailure(w, err)
			return
		}
		if !a.GuardMutation(w, r) {
			return
		}
		in, err := decodeChatarraBuyerEdit(r)
		if err != nil {
			chatarraBuyerFailure(w, err)
			return
		}
		buyer, err := store.Edit(r.Context(), actor, id, in)
		if err != nil {
			chatarraBuyerFailure(w, err)
			return
		}
		record, err := chatarraBuyerRecord(buyer)
		if err != nil {
			chatarraBuyerFailure(w, err)
			return
		}
		respond(w, 200, record)
	}
}

// chatarraBuyerQuery reads the frozen list query: the literal search, the page and the
// page size, each exactly once. Order is irrelevant; duplicates, empty values, unknown
// keys and encoding aliases are rejections, never defaults. The numeric parameters stay
// canonical on their raw spelling.
func chatarraBuyerQuery(raw string) (chatarra.BuyerQuery, error) {
	query := chatarra.BuyerQuery{Page: 1, PageSize: chatarra.DefaultPageSize}
	values, err := stockAdjustmentQueryValues(raw)
	if err != nil {
		return query, chatarra.ErrInvalid
	}
	for key, value := range values {
		switch key {
		case "search":
			if utf8.RuneCountInString(value.decoded) > chatarra.MaxSearch {
				return query, chatarra.ErrInvalid
			}
			query.Search = value.decoded
		case "page":
			n, err := canonicalAdjustmentInteger(value.raw, chatarra.MaxPage)
			if err != nil {
				return query, chatarra.ErrInvalid
			}
			query.Page = int(n)
		case "page_size":
			n, err := canonicalAdjustmentInteger(value.raw, chatarraBuyerMaxPageSize)
			if err != nil {
				return query, chatarra.ErrInvalid
			}
			query.PageSize = int(n)
		default:
			return query, chatarra.ErrInvalid
		}
	}
	if !chatarra.ValidQuery(query) {
		return query, chatarra.ErrInvalid
	}
	return query, nil
}

// decodeChatarraBuyerFields reads the admitted key set of one buyer document: exact
// names, string values, presence and duplicate keys (including escaped-equivalent keys)
// are enforced at the object level, and the terminal EOF rejects trailing input. Every
// value is a JSON string; a number, a boolean, a null, an object or an array is never an
// alias for text, and the record is never nested.
func decodeChatarraBuyerFields(r *http.Request) (map[string]string, error) {
	body, err := priceBody(r, chatarraBuyerBodyLimit)
	if err != nil {
		return nil, chatarra.ErrInvalid
	}
	d := json.NewDecoder(bytes.NewReader(body))
	d.UseNumber()
	if !transferDelimiter(d, '{') {
		return nil, chatarra.ErrInvalid
	}
	fields := make(map[string]string, 2)
	for d.More() {
		key, err := transferString(d)
		if err != nil {
			return nil, chatarra.ErrInvalid
		}
		if _, seen := fields[key]; seen {
			return nil, chatarra.ErrInvalid
		}
		value, err := transferString(d)
		if err != nil {
			return nil, chatarra.ErrInvalid
		}
		switch key {
		case "name", "contact":
			fields[key] = value
		default:
			return nil, chatarra.ErrInvalid
		}
	}
	if !transferDelimiter(d, '}') {
		return nil, chatarra.ErrInvalid
	}
	if _, err := d.Token(); err != io.EOF {
		return nil, chatarra.ErrInvalid
	}
	return fields, nil
}

// decodeChatarraBuyerCreate reads the creation document: the name is mandatory and the
// optional contact defaults to its absence.
func decodeChatarraBuyerCreate(r *http.Request) (chatarra.CreateInput, error) {
	fields, err := decodeChatarraBuyerFields(r)
	if err != nil {
		return chatarra.CreateInput{}, err
	}
	name, ok := fields["name"]
	if !ok {
		return chatarra.CreateInput{}, chatarra.ErrInvalid
	}
	return chatarra.CreateInput{Name: name, Contact: fields["contact"]}, nil
}

// decodeChatarraBuyerEdit reads the PUT document: it is the whole buyer document, so the
// mandatory name must be stated and the optional contact defaults to the empty text.
func decodeChatarraBuyerEdit(r *http.Request) (chatarra.EditInput, error) {
	fields, err := decodeChatarraBuyerFields(r)
	if err != nil {
		return chatarra.EditInput{}, err
	}
	name, ok := fields["name"]
	if !ok {
		return chatarra.EditInput{}, chatarra.ErrInvalid
	}
	return chatarra.EditInput{Name: name, Contact: fields["contact"]}, nil
}

// chatarraBuyerDTO is one record of the buyer registry: the allocated identity, the
// mandatory name and the optional contact the sale prints.
type chatarraBuyerDTO struct {
	ID      int64  `json:"id"`
	Name    string `json:"name"`
	Contact string `json:"contact"`
}

// chatarraBuyerPageDTO is the frozen list response: one page of the registry and the
// total the filter answers.
type chatarraBuyerPageDTO struct {
	Buyers      []chatarraBuyerDTO `json:"buyers"`
	Page        int                `json:"page"`
	PageSize    int                `json:"page_size"`
	TotalBuyers int64              `json:"total_buyers"`
}

// chatarraBuyerRecord validates the persisted buyer once more before echoing it. The
// fields are already the trimmed text the columns hold.
func chatarraBuyerRecord(buyer chatarra.Buyer) (chatarraBuyerDTO, error) {
	unavailable := func() (chatarraBuyerDTO, error) { return chatarraBuyerDTO{}, chatarra.ErrUnavailable }
	if buyer.ID < 1 {
		return unavailable()
	}
	name, err := chatarra.CanonicalName(buyer.Name)
	if err != nil || name != buyer.Name {
		return unavailable()
	}
	contact, err := chatarra.CanonicalContact(buyer.Contact)
	if err != nil || contact != buyer.Contact {
		return unavailable()
	}
	return chatarraBuyerDTO{ID: buyer.ID, Name: name, Contact: contact}, nil
}

// chatarraBuyerPageRecord validates one page of the registry before echoing it: the page
// window, the total, the absence of repeated rows and every row, so a payload can never
// contradict itself.
func chatarraBuyerPageRecord(page chatarra.BuyerPage) (chatarraBuyerPageDTO, error) {
	unavailable := func() (chatarraBuyerPageDTO, error) {
		return chatarraBuyerPageDTO{}, chatarra.ErrUnavailable
	}
	if !chatarra.ValidPage(page.Page, page.PageSize) || page.Total < 0 ||
		len(page.Buyers) > page.PageSize ||
		// A page beyond the last one is legitimately empty; a page with rows must still fit
		// inside the reported total.
		(len(page.Buyers) > 0 &&
			int64(page.Page-1)*int64(page.PageSize)+int64(len(page.Buyers)) > page.Total) {
		return unavailable()
	}
	rows := make([]chatarraBuyerDTO, 0, len(page.Buyers))
	seen := make(map[int64]bool, len(page.Buyers))
	for _, buyer := range page.Buyers {
		if seen[buyer.ID] {
			return unavailable()
		}
		seen[buyer.ID] = true
		record, err := chatarraBuyerRecord(buyer)
		if err != nil {
			return unavailable()
		}
		rows = append(rows, record)
	}
	return chatarraBuyerPageDTO{Buyers: rows, Page: page.Page, PageSize: page.PageSize,
		TotalBuyers: page.Total}, nil
}
