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
	"time"
	"unicode/utf8"

	"luson/api/internal/auth"
	"luson/api/internal/config"
	"luson/api/internal/wholesale"
)

const (
	// businessRoutePath is the collection of the warehouse's customer book. It is the
	// warehouse's own prefix, so the business registry and the wholesale sale it serves
	// share a vertical no branch surface publishes.
	businessRoutePath = "/api/wholesale/businesses"
	// businessRetirementSuffix is the one action of this contract: a business is retired,
	// never deleted, so the route that ends it is a decision and not a DELETE.
	businessRetirementSuffix = "/retirement"
	// businessBodyLimit bounds decoding work well below the HTTP read timeout: the widest
	// admitted document is a 120-character name and three optional fields.
	businessBodyLimit = 4 << 10
	// businessMaxPageSize restates the store bound, so an inadmissible page never reaches
	// it.
	businessMaxPageSize = 50
)

// Businesses is the customer book this surface mounts: the warehouse administrator gate
// the rest of the warehouse surface applies and the four operations of this contract. The
// store implements it and rechecks the same gate inside every operation, so the surface
// never derives authority from the request alone.
//
// The interface is the seam between the HTTP contract and the domain: the surface is
// exercised without a database through it, and wiring passes the one store the vertical
// uses.
type Businesses interface {
	Authorize(ctx context.Context, actor auth.Identity) error
	List(ctx context.Context, actor auth.Identity, q wholesale.BusinessQuery) (wholesale.BusinessPage, error)
	Create(ctx context.Context, actor auth.Identity, in wholesale.CreateInput) (wholesale.Business, error)
	Edit(ctx context.Context, actor auth.Identity, id int64, in wholesale.EditInput) (wholesale.Business, error)
	Retire(ctx context.Context, actor auth.Identity, id int64) (wholesale.Business, error)
}

// NewWithBusinesses mounts the warehouse business registry on a handler built by another
// factory, following the warehouse supplier contract. The composed constructor keeps
// every existing factory untouched: this one owns only its own prefix, every other request
// is forwarded unchanged, and the store is the final authority for both the reads and the
// writes.
func NewWithBusinesses(base http.Handler, service *auth.Service, cfg config.Auth, store Businesses) (http.Handler, error) {
	if base == nil || service == nil || store == nil {
		return nil, wholesale.ErrUnavailable
	}
	parsed, err := config.ParseAuth(config.LocalTrial, cfg.Origin, cfg.Listen, cfg.TLSCert, cfg.TLSKey)
	if err != nil || parsed != cfg {
		return nil, wholesale.ErrUnavailable
	}
	api := &API{service, cfg}
	routes := api.businessRoutes(store)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		// An ambiguous business path is refused before the handler can set its response
		// headers, exactly like the battery, price and supplier routes.
		if !businessPath(r) {
			failure(w, 404, "not_found")
			return
		}
		if businessRoute(r.URL.Path) {
			routes.ServeHTTP(w, r)
			return
		}
		base.ServeHTTP(w, r)
	}), nil
}

// businessRoute reports whether this path belongs to the business contract.
func businessRoute(path string) bool {
	return path == businessRoutePath || strings.HasPrefix(path, businessRoutePath+"/")
}

// businessPath refuses ambiguous business paths: a doubled slash, a dot segment, a
// backslash, a NUL or an encoded alias is not_found, never a silent redirect to a
// different resource. Every path outside the collection is admitted here and forwarded as
// is.
func businessPath(r *http.Request) bool {
	p := r.URL.Path
	if !businessRoute(p) {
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

// businessRoutes registers the collection, the identity and its one action. The literal
// retirement path is registered beside the identity pattern, which is never more specific
// than it. Any other path below the collection is an unknown route answered as JSON, never
// a cleaned or redirected path.
func (a *API) businessRoutes(store Businesses) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc(businessRoutePath, a.businessesCollection(store))
	mux.HandleFunc(businessRoutePath+"/{id}", a.businessItem(store))
	mux.HandleFunc(businessRoutePath+"/{id}"+businessRetirementSuffix, a.businessRetirement(store))
	mux.HandleFunc(businessRoutePath+"/", func(w http.ResponseWriter, r *http.Request) {
		failure(w, 404, "not_found")
	})
	return mux
}

// businessFailure publishes the domain's own decision and nothing else. A retirement
// refused by the balance names the identity and the balance the client must settle, in the
// same shape the branch price list names a retired branch; every other refusal keeps the
// product's existing vocabulary.
func businessFailure(w http.ResponseWriter, err error) {
	var outstanding *wholesale.OutstandingBalance
	if errors.As(err, &outstanding) {
		balance := outstanding.Balance.String()
		if outstanding.BusinessID < 1 || balance == "" {
			failure(w, 503, "service_unavailable")
			return
		}
		respond(w, 400, businessRefusalDTO{Error: "outstanding_balance",
			BusinessID: outstanding.BusinessID, Balance: balance})
		return
	}
	switch {
	case errors.Is(err, wholesale.ErrInvalid):
		failure(w, 400, "invalid_request")
	case errors.Is(err, wholesale.ErrForbidden):
		failure(w, 403, "forbidden")
	case errors.Is(err, wholesale.ErrNotFound):
		failure(w, 404, "not_found")
	case errors.Is(err, wholesale.ErrConflict):
		failure(w, 409, "conflict")
	default:
		failure(w, 503, "service_unavailable")
	}
}

// businessAdmin is the surface gate: the session identity resolved by the same reader the
// rest of the warehouse surface uses, admitted here by the store's warehouse administrator
// decision before any method, payload or body work. Authorization therefore precedes
// everything else, and a refused caller never reaches a statement or the mutation guard.
func (a *API) businessAdmin(w http.ResponseWriter, r *http.Request, store Businesses) (auth.Identity, bool) {
	actor, ok := a.inventoryIdentity(w, r)
	if !ok {
		return auth.Identity{}, false
	}
	if err := store.Authorize(r.Context(), actor); err != nil {
		businessFailure(w, err)
		return auth.Identity{}, false
	}
	return actor, true
}

// businessIdentity is the strict reader of this contract: decimal digits only, no sign, no
// padding and no fraction. The identity column is a bigint, so no other bound applies.
func businessIdentity(raw string) (int64, error) {
	id, err := canonicalAdjustmentInteger(raw, math.MaxInt64)
	if err != nil {
		return 0, wholesale.ErrInvalid
	}
	return id, nil
}

// businessesCollection lists one page of the book or creates one business. The guards run
// in the other warehouse contracts' order: authority, method, framing, then the same-origin
// and CSRF guard, then the canonical document.
func (a *API) businessesCollection(store Businesses) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		actor, ok := a.businessAdmin(w, r, store)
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
			query, err := businessQuery(r.URL.RawQuery)
			if err != nil {
				businessFailure(w, err)
				return
			}
			page, err := store.List(r.Context(), actor, query)
			if err != nil {
				businessFailure(w, err)
				return
			}
			record, err := businessPageRecord(page)
			if err != nil {
				businessFailure(w, err)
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
		in, err := decodeBusinessCreate(r)
		if err != nil {
			businessFailure(w, err)
			return
		}
		business, err := store.Create(r.Context(), actor, in)
		if err != nil {
			businessFailure(w, err)
			return
		}
		record, err := businessRecord(business)
		if err != nil {
			businessFailure(w, err)
			return
		}
		respond(w, 201, record)
	}
}

// businessItem edits one business. An edit carries only the fields it states, because the
// record has one whole editable document and a field the operator did not open is not a
// field the operator decided.
func (a *API) businessItem(store Businesses) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		actor, ok := a.businessAdmin(w, r, store)
		if !ok {
			return
		}
		if r.URL.RawQuery != "" || r.URL.ForceQuery {
			failure(w, 400, "invalid_request")
			return
		}
		if r.Method != http.MethodPatch {
			w.Header().Set("Allow", "PATCH")
			failure(w, 405, "method_not_allowed")
			return
		}
		id, err := businessIdentity(r.PathValue("id"))
		if err != nil {
			businessFailure(w, err)
			return
		}
		if !a.GuardMutation(w, r) {
			return
		}
		in, err := decodeBusinessEdit(r)
		if err != nil {
			businessFailure(w, err)
			return
		}
		business, err := store.Edit(r.Context(), actor, id, in)
		if err != nil {
			businessFailure(w, err)
			return
		}
		record, err := businessRecord(business)
		if err != nil {
			businessFailure(w, err)
			return
		}
		respond(w, 200, record)
	}
}

// businessRetirement retires one business. It states no body: the record, the moment and
// the account are the database's, and the only decision the caller makes is that this
// business leaves the active list. There is no delete route of this contract, and the
// answer is the retired record, so the client reads the fact it just wrote.
func (a *API) businessRetirement(store Businesses) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		actor, ok := a.businessAdmin(w, r, store)
		if !ok {
			return
		}
		if r.URL.RawQuery != "" || r.URL.ForceQuery {
			failure(w, 400, "invalid_request")
			return
		}
		if r.Method != http.MethodPost {
			w.Header().Set("Allow", "POST")
			failure(w, 405, "method_not_allowed")
			return
		}
		id, err := businessIdentity(r.PathValue("id"))
		if err != nil {
			businessFailure(w, err)
			return
		}
		if !a.GuardMutation(w, r) {
			return
		}
		business, err := store.Retire(r.Context(), actor, id)
		if err != nil {
			businessFailure(w, err)
			return
		}
		record, err := businessRecord(business)
		if err != nil {
			businessFailure(w, err)
			return
		}
		respond(w, 200, record)
	}
}

// businessQuery reads the frozen list query: the literal search, the page and the page
// size, each exactly once. Order is irrelevant; duplicates, empty values, unknown keys and
// encoding aliases are rejections, never defaults. The numeric parameters stay canonical
// on their raw spelling.
func businessQuery(raw string) (wholesale.BusinessQuery, error) {
	query := wholesale.BusinessQuery{Page: 1, PageSize: wholesale.DefaultPageSize}
	values, err := stockAdjustmentQueryValues(raw)
	if err != nil {
		return query, wholesale.ErrInvalid
	}
	for key, value := range values {
		switch key {
		case "search":
			// The bound is the number of characters, which is the bound the shipped client
			// applies: an accented character is two bytes.
			if utf8.RuneCountInString(value.decoded) > wholesale.MaxSearch {
				return query, wholesale.ErrInvalid
			}
			query.Search = value.decoded
		case "page":
			n, err := canonicalAdjustmentInteger(value.raw, wholesale.MaxPage)
			if err != nil {
				return query, wholesale.ErrInvalid
			}
			query.Page = int(n)
		case "page_size":
			n, err := canonicalAdjustmentInteger(value.raw, businessMaxPageSize)
			if err != nil {
				return query, wholesale.ErrInvalid
			}
			query.PageSize = int(n)
		default:
			return query, wholesale.ErrInvalid
		}
	}
	if !wholesale.ValidQuery(query) {
		return query, wholesale.ErrInvalid
	}
	return query, nil
}

// decodeBusinessFields reads the admitted key set of one business document: exact names,
// string values, presence and duplicate keys (including escaped-equivalent keys) are
// enforced at the object level, and the terminal EOF rejects trailing input. Every value is
// a JSON string; a number, a boolean, a null, an object or an array is never an alias for
// text, and the record is never nested.
func decodeBusinessFields(r *http.Request) (map[string]string, error) {
	body, err := priceBody(r, businessBodyLimit)
	if err != nil {
		return nil, wholesale.ErrInvalid
	}
	d := json.NewDecoder(bytes.NewReader(body))
	d.UseNumber()
	if !transferDelimiter(d, '{') {
		return nil, wholesale.ErrInvalid
	}
	fields := make(map[string]string, 4)
	for d.More() {
		key, err := transferString(d)
		if err != nil {
			return nil, wholesale.ErrInvalid
		}
		if _, seen := fields[key]; seen {
			return nil, wholesale.ErrInvalid
		}
		value, err := transferString(d)
		if err != nil {
			return nil, wholesale.ErrInvalid
		}
		switch key {
		case "name", "phone", "document", "address":
			fields[key] = value
		default:
			return nil, wholesale.ErrInvalid
		}
	}
	if !transferDelimiter(d, '}') {
		return nil, wholesale.ErrInvalid
	}
	if _, err := d.Token(); err != io.EOF {
		return nil, wholesale.ErrInvalid
	}
	return fields, nil
}

// decodeBusinessCreate reads the creation document: the name is mandatory and the three
// optional fields default to their absence. Nothing below derives authority from JSON, and
// the record is revalidated by the store with the authenticated identity.
func decodeBusinessCreate(r *http.Request) (wholesale.CreateInput, error) {
	fields, err := decodeBusinessFields(r)
	if err != nil {
		return wholesale.CreateInput{}, err
	}
	name, ok := fields["name"]
	if !ok {
		return wholesale.CreateInput{}, wholesale.ErrInvalid
	}
	return wholesale.CreateInput{Name: name, Phone: fields["phone"],
		Document: fields["document"], Address: fields["address"]}, nil
}

// decodeBusinessEdit reads the edit document: at least one of the four fields, and only the
// fields it states. An absent field is untouched, never a silent clear.
func decodeBusinessEdit(r *http.Request) (wholesale.EditInput, error) {
	fields, err := decodeBusinessFields(r)
	if err != nil {
		return wholesale.EditInput{}, err
	}
	if len(fields) == 0 {
		return wholesale.EditInput{}, wholesale.ErrInvalid
	}
	in := wholesale.EditInput{}
	if value, ok := fields["name"]; ok {
		in.Name = &value
	}
	if value, ok := fields["phone"]; ok {
		in.Phone = &value
	}
	if value, ok := fields["document"]; ok {
		in.Document = &value
	}
	if value, ok := fields["address"]; ok {
		in.Address = &value
	}
	return in, nil
}

// businessDTO is one record of the book: the allocated identity, the four fields the
// operator maintains, the retirement fact and the balance the database's own view reports.
// The balance is canonical money text and the retirement marker is either a null or an
// RFC3339 instant in UTC.
type businessDTO struct {
	ID        int64   `json:"id"`
	Name      string  `json:"name"`
	Phone     string  `json:"phone"`
	Document  string  `json:"document"`
	Address   string  `json:"address"`
	Retired   bool    `json:"retired"`
	RetiredAt *string `json:"retired_at"`
	Balance   string  `json:"balance"`
}

// businessPageDTO is the frozen list response: one page of the book and the total the
// filter answers.
type businessPageDTO struct {
	Businesses      []businessDTO `json:"businesses"`
	Page            int           `json:"page"`
	PageSize        int           `json:"page_size"`
	TotalBusinesses int64         `json:"total_businesses"`
}

// businessRefusalDTO is the retirement refusal: the balance the business still owes, so the
// client can state exactly what must be settled before the record leaves the active list.
type businessRefusalDTO struct {
	Error      string `json:"error"`
	BusinessID int64  `json:"business_id"`
	Balance    string `json:"balance"`
}

// businessRecord validates the persisted business once more before echoing it. The fields
// are already the trimmed text the columns hold, the balance is the view's canonical money
// and a retirement fact always carries its moment.
func businessRecord(business wholesale.Business) (businessDTO, error) {
	unavailable := func() (businessDTO, error) { return businessDTO{}, wholesale.ErrUnavailable }
	if business.ID < 1 {
		return unavailable()
	}
	name, err := wholesale.CanonicalName(business.Name)
	if err != nil || name != business.Name {
		return unavailable()
	}
	phone, err := wholesale.CanonicalPhone(business.Phone)
	if err != nil || phone != business.Phone {
		return unavailable()
	}
	document, err := wholesale.CanonicalDocument(business.Document)
	if err != nil || document != business.Document {
		return unavailable()
	}
	address, err := wholesale.CanonicalAddress(business.Address)
	if err != nil || address != business.Address {
		return unavailable()
	}
	money, err := wholesale.ParseMoney(string(business.Balance))
	if err != nil || string(money) != string(business.Balance) {
		return unavailable()
	}
	if business.Retired != !business.RetiredAt.IsZero() {
		return unavailable()
	}
	record := businessDTO{ID: business.ID, Name: name, Phone: phone, Document: document,
		Address: address, Retired: business.Retired, Balance: string(money)}
	if business.Retired {
		// The moment is published in UTC, like every other instant of the product.
		at := business.RetiredAt.UTC().Format(time.RFC3339)
		record.RetiredAt = &at
	}
	return record, nil
}

// businessPageRecord validates one page of the book before echoing it: the page window, the
// total, the contract's order and every row, so a payload can never contradict itself.
func businessPageRecord(page wholesale.BusinessPage) (businessPageDTO, error) {
	unavailable := func() (businessPageDTO, error) { return businessPageDTO{}, wholesale.ErrUnavailable }
	if !wholesale.ValidPage(page.Page, page.PageSize) || page.Total < 0 ||
		len(page.Businesses) > page.PageSize ||
		// A page beyond the last one is legitimately empty; a page with rows must still fit
		// inside the reported total.
		(len(page.Businesses) > 0 &&
			int64(page.Page-1)*int64(page.PageSize)+int64(len(page.Businesses)) > page.Total) {
		return unavailable()
	}
	rows := make([]businessDTO, 0, len(page.Businesses))
	seen := make(map[int64]bool, len(page.Businesses))
	retired := false
	for _, business := range page.Businesses {
		if seen[business.ID] {
			return unavailable()
		}
		seen[business.ID] = true
		// The contract's order: the active businesses first and the retired ones last.
		if retired && !business.Retired {
			return unavailable()
		}
		retired = retired || business.Retired
		record, err := businessRecord(business)
		if err != nil {
			return unavailable()
		}
		rows = append(rows, record)
	}
	return businessPageDTO{Businesses: rows, Page: page.Page, PageSize: page.PageSize,
		TotalBusinesses: page.Total}, nil
}
