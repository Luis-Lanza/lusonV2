package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"luson/api/internal/auth"
	"luson/api/internal/catalog"
	"luson/api/internal/config"
	"luson/api/internal/wholesale"
)

const (
	// wholesaleSaleRoutePath is the wholesale sale of the warehouse's own vertical: the
	// document beside the business book it names, below the same prefix and never inside a
	// branch surface (S1).
	wholesaleSaleRoutePath = "/api/wholesale/sales"
	// wholesaleSaleCollectionsSuffix is the payments of one named sale: a collection names its
	// sale, so nobody has to invent an allocation across documents (S10).
	wholesaleSaleCollectionsSuffix = "/collections"
	// wholesaleSaleCancellationSuffix is the one transition of the document, stated as its own
	// path because cancelling is a decision and not an edit of the sale (S14).
	wholesaleSaleCancellationSuffix = "/cancellation"
	// wholesaleSalePaperSuffix is the printable Carta of one document: its own paper, beside the
	// sale it prints and named after the number the database allocated (S9, S15).
	wholesaleSalePaperSuffix = "/sale.pdf"
	// wholesaleSaleBodyLimit bounds the decode: the widest admitted document is a hundred
	// lines of two integers each.
	wholesaleSaleBodyLimit = 6 << 10
	// wholesaleCollectionBodyLimit bounds the one payment of a collection.
	wholesaleCollectionBodyLimit = 2 << 10
	// wholesaleCancellationBodyLimit bounds the motive of a cancellation.
	wholesaleCancellationBodyLimit = 2 << 10
	// wholesaleSaleMaxPageSize restates the store bound, so an inadmissible page never reaches
	// it.
	wholesaleSaleMaxPageSize = 50
)

// WholesaleSales is the wholesale sale this surface mounts: the warehouse administrator gate
// the rest of the warehouse surface applies, the issue, the history and the detail, the
// payments of one sale and its cancellation. The store implements it and rechecks the same
// gate inside every operation, so the surface never derives authority from the request alone.
type WholesaleSales interface {
	Authorize(ctx context.Context, actor auth.Identity) error
	Issue(ctx context.Context, actor auth.Identity, in wholesale.IssueInput) (wholesale.Sale, error)
	ListSales(ctx context.Context, actor auth.Identity, q wholesale.SaleQuery) (wholesale.SalePage, error)
	ReadSale(ctx context.Context, actor auth.Identity, id int64) (wholesale.Sale, error)
	ReadSalePaper(ctx context.Context, actor auth.Identity, id int64) (wholesale.SalePaper, error)
	Collect(ctx context.Context, actor auth.Identity, saleID int64, in wholesale.CollectInput) (wholesale.Collection, error)
	Cancel(ctx context.Context, actor auth.Identity, saleID int64, motive string) (wholesale.Sale, error)
}

// NewWithWholesaleSales mounts the wholesale sale on the handler the business book already
// composed. The composed constructor keeps every existing factory untouched: this one owns only
// its own prefix, every other request is forwarded unchanged, and the store is the final
// authority for every read and every write.
func NewWithWholesaleSales(base http.Handler, service *auth.Service, cfg config.Auth,
	store WholesaleSales) (http.Handler, error) {
	if base == nil || service == nil || store == nil {
		return nil, wholesale.ErrUnavailable
	}
	parsed, err := config.ParseAuth(config.LocalTrial, cfg.Origin, cfg.Listen, cfg.TLSCert, cfg.TLSKey)
	if err != nil || parsed != cfg {
		return nil, wholesale.ErrUnavailable
	}
	api := &API{service, cfg}
	routes := api.wholesaleSaleRoutes(store)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		// An ambiguous sale path is refused before the handler can set its response headers,
		// exactly like the business, price and sale routes.
		if !wholesaleSalePath(r) {
			failure(w, 404, "not_found")
			return
		}
		if wholesaleSaleRoute(r.URL.Path) {
			routes.ServeHTTP(w, r)
			return
		}
		base.ServeHTTP(w, r)
	}), nil
}

// wholesaleSaleRoute reports whether this path belongs to the wholesale sale contract.
func wholesaleSaleRoute(path string) bool {
	return path == wholesaleSaleRoutePath || strings.HasPrefix(path, wholesaleSaleRoutePath+"/")
}

// wholesaleSalePath refuses ambiguous sale paths: a doubled slash, a dot segment, a
// backslash, a NUL or an encoded alias is not_found, never a silent redirect to a different
// document. Every path outside the collection is admitted here and forwarded as is.
func wholesaleSalePath(r *http.Request) bool {
	p := r.URL.Path
	if !wholesaleSaleRoute(p) {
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

// wholesaleSaleRoutes registers the collection, the document and its two actions. Each literal
// suffix is registered beside the identity pattern, which is never more specific than it, so a
// document id is always one segment. Any other path below the collection is an unknown route
// answered as JSON, never a cleaned or redirected path.
func (a *API) wholesaleSaleRoutes(store WholesaleSales) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc(wholesaleSaleRoutePath, a.wholesaleSales(store))
	mux.HandleFunc(wholesaleSaleRoutePath+"/{id}", a.wholesaleSaleDetail(store))
	mux.HandleFunc(wholesaleSaleRoutePath+"/{id}"+wholesaleSaleCollectionsSuffix,
		a.wholesaleSaleCollections(store))
	mux.HandleFunc(wholesaleSaleRoutePath+"/{id}"+wholesaleSaleCancellationSuffix,
		a.wholesaleSaleCancellation(store))
	mux.HandleFunc(wholesaleSaleRoutePath+"/{id}"+wholesaleSalePaperSuffix,
		a.wholesaleSalePaper(store))
	mux.HandleFunc(wholesaleSaleRoutePath+"/", func(w http.ResponseWriter, r *http.Request) {
		failure(w, 404, "not_found")
	})
	return mux
}

// wholesaleSaleAdmin is the surface gate: the session identity resolved by the same reader the
// rest of the warehouse surface uses, admitted here by the store's warehouse administrator
// decision before any method, payload or body work. Authority therefore precedes everything
// else, and a branch never learns whether its request was otherwise well formed (S17).
func (a *API) wholesaleSaleAdmin(w http.ResponseWriter, r *http.Request,
	store WholesaleSales) (auth.Identity, bool) {
	actor, ok := a.inventoryIdentity(w, r)
	if !ok {
		return auth.Identity{}, false
	}
	if err := store.Authorize(r.Context(), actor); err != nil {
		wholesaleSaleFailure(w, err)
		return auth.Identity{}, false
	}
	return actor, true
}

// wholesaleSaleVariantRefusal answers a line refused by its battery: the cause the product
// already publishes and the variant the warehouse has to point at. A refusal that could not
// read the variant fails closed instead of publishing a meaningless zero.
func wholesaleSaleVariantRefusal(w http.ResponseWriter, code string, variantID int64) {
	if variantID < 1 || variantID > math.MaxInt32 {
		failure(w, 503, "service_unavailable")
		return
	}
	respond(w, 409, wholesaleSaleVariantRefusalDTO{Error: code, VariantID: variantID})
}

// wholesaleSaleFailure publishes the domain's own decision and nothing else. The causes the
// product already publishes keep their own payload -- `not_priced` for a battery without a
// wholesale amount (S4), `insufficient_stock` for a warehouse that cannot cover a line (S8) --
// and the refusals of this document name the row a client can act on.
func wholesaleSaleFailure(w http.ResponseWriter, err error) {
	var notPriced *wholesale.NotPriced
	var uncovered *wholesale.InsufficientStock
	var retired *wholesale.RetiredBusiness
	var overpaid *wholesale.Overpayment
	var collected *wholesale.SaleHasCollections
	var cancelled *wholesale.CancelledSale
	switch {
	case errors.As(err, &notPriced):
		wholesaleSaleVariantRefusal(w, "not_priced", notPriced.VariantID)
	case errors.As(err, &uncovered):
		wholesaleSaleVariantRefusal(w, "insufficient_stock", uncovered.VariantID)
	case errors.As(err, &retired):
		if retired.BusinessID < 1 {
			failure(w, 503, "service_unavailable")
			return
		}
		// The shape the branch price list gives a retired branch, named by its identity (S6).
		respond(w, 400, wholesaleBusinessRefusalDTO{Error: "retired_business",
			BusinessID: retired.BusinessID})
	case errors.As(err, &overpaid):
		balance := overpaid.Balance.String()
		if overpaid.SaleID < 1 || balance == "" {
			failure(w, 503, "service_unavailable")
			return
		}
		// The refusal states what is left, so the client can say how much it may still pay (S10).
		respond(w, 400, wholesaleBalanceRefusalDTO{Error: "exceeds_balance",
			SaleID: overpaid.SaleID, Balance: balance})
	case errors.As(err, &collected):
		if collected.SaleID < 1 {
			failure(w, 503, "service_unavailable")
			return
		}
		// The v1 limit of S14/L7, with its own cause and its reason in the document.
		respond(w, 409, wholesaleSaleRefusalDTO{Error: "sale_has_collections",
			SaleID: collected.SaleID})
	case errors.As(err, &cancelled):
		if cancelled.SaleID < 1 {
			failure(w, 503, "service_unavailable")
			return
		}
		respond(w, 409, wholesaleSaleRefusalDTO{Error: "sale_cancelled", SaleID: cancelled.SaleID})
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

// wholesaleSaleIdentity is the strict reader of a document's identity: decimal digits only, no
// sign, no padding and no fraction. The identity column is a bigint, so no other bound applies.
func wholesaleSaleIdentity(raw string) (int64, error) {
	id, err := canonicalAdjustmentInteger(raw, math.MaxInt64)
	if err != nil {
		return 0, wholesale.ErrInvalid
	}
	return id, nil
}

// wholesaleSales lists one page of the warehouse's history or issues one document. The guards
// run in the other warehouse contracts' order: authority, method, framing, then the same-origin
// and CSRF guard, then the canonical document.
func (a *API) wholesaleSales(store WholesaleSales) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		actor, ok := a.wholesaleSaleAdmin(w, r, store)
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
			query, err := wholesaleSaleQuery(r.URL.RawQuery)
			if err != nil {
				wholesaleSaleFailure(w, err)
				return
			}
			page, err := store.ListSales(r.Context(), actor, query)
			if err != nil {
				wholesaleSaleFailure(w, err)
				return
			}
			record, err := wholesaleSalePageRecord(page)
			if err != nil {
				wholesaleSaleFailure(w, err)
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
		in, err := decodeWholesaleSaleIssue(r)
		if err != nil {
			wholesaleSaleFailure(w, err)
			return
		}
		sale, err := store.Issue(r.Context(), actor, in)
		if err != nil {
			wholesaleSaleFailure(w, err)
			return
		}
		record, err := wholesaleSaleRecord(sale)
		if err != nil {
			wholesaleSaleFailure(w, err)
			return
		}
		respond(w, 201, record)
	}
}

// wholesaleSaleDetail reads one document: its business, its lines, its payments, the money the
// database derives, its number and its state (S9, S10, S14).
func (a *API) wholesaleSaleDetail(store WholesaleSales) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		actor, ok := a.wholesaleSaleAdmin(w, r, store)
		if !ok {
			return
		}
		if r.URL.RawQuery != "" || r.URL.ForceQuery {
			failure(w, 400, "invalid_request")
			return
		}
		if r.Method != http.MethodGet {
			w.Header().Set("Allow", "GET")
			failure(w, 405, "method_not_allowed")
			return
		}
		id, err := wholesaleSaleIdentity(r.PathValue("id"))
		if err != nil {
			wholesaleSaleFailure(w, err)
			return
		}
		sale, err := store.ReadSale(r.Context(), actor, id)
		if err != nil {
			wholesaleSaleFailure(w, err)
			return
		}
		record, err := wholesaleSaleRecord(sale)
		if err != nil {
			wholesaleSaleFailure(w, err)
			return
		}
		respond(w, 200, record)
	}
}

// wholesaleSaleCollections registers one payment against the sale the path names (S10). The
// body carries the amount and one method; the moment, the account and the balance are the
// database's.
func (a *API) wholesaleSaleCollections(store WholesaleSales) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		actor, ok := a.wholesaleSaleAdmin(w, r, store)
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
		id, err := wholesaleSaleIdentity(r.PathValue("id"))
		if err != nil {
			wholesaleSaleFailure(w, err)
			return
		}
		if !a.GuardMutation(w, r) {
			return
		}
		in, err := decodeWholesaleCollection(r)
		if err != nil {
			wholesaleSaleFailure(w, err)
			return
		}
		payment, err := store.Collect(r.Context(), actor, id, in)
		if err != nil {
			wholesaleSaleFailure(w, err)
			return
		}
		record, err := wholesalePaymentRecord(payment)
		if err != nil {
			wholesaleSaleFailure(w, err)
			return
		}
		respond(w, 201, record)
	}
}

// wholesaleSaleCancellation cancels one sale with its motive (S14). The stock comes back, the
// debt leaves the business's account and the document stays readable with its motive and its
// paper.
func (a *API) wholesaleSaleCancellation(store WholesaleSales) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		actor, ok := a.wholesaleSaleAdmin(w, r, store)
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
		id, err := wholesaleSaleIdentity(r.PathValue("id"))
		if err != nil {
			wholesaleSaleFailure(w, err)
			return
		}
		if !a.GuardMutation(w, r) {
			return
		}
		motive, err := decodeWholesaleCancellation(r)
		if err != nil {
			wholesaleSaleFailure(w, err)
			return
		}
		sale, err := store.Cancel(r.Context(), actor, id, motive)
		if err != nil {
			wholesaleSaleFailure(w, err)
			return
		}
		record, err := wholesaleSaleRecord(sale)
		if err != nil {
			wholesaleSaleFailure(w, err)
			return
		}
		respond(w, 200, record)
	}
}

// wholesaleSalePaperFilename is the stable download name of one paper (S9): the warehouse's own
// number, ASCII only, so two documents never share a file name and a client saves the document
// it is looking at. A number that is not that series cannot name a file, so it fails closed.
func wholesaleSalePaperFilename(number string) (string, bool) {
	if !wholesaleSaleNumberPattern.MatchString(number) {
		return "", false
	}
	return "venta-mayorista-" + number + ".pdf", true
}

// wholesaleSalePaper serves the rendered Carta of one wholesale sale as a download: the
// document's own paper, named after the number the database allocated (S9, S15). A cancelled
// sale keeps its paper (S14), and a render failure is service_unavailable, because the paper is
// either the whole document or nothing.
func (a *API) wholesaleSalePaper(store WholesaleSales) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		actor, ok := a.wholesaleSaleAdmin(w, r, store)
		if !ok {
			return
		}
		if r.URL.RawQuery != "" || r.URL.ForceQuery {
			failure(w, 400, "invalid_request")
			return
		}
		if r.Method != http.MethodGet {
			w.Header().Set("Allow", "GET")
			failure(w, 405, "method_not_allowed")
			return
		}
		id, err := wholesaleSaleIdentity(r.PathValue("id"))
		if err != nil {
			wholesaleSaleFailure(w, err)
			return
		}
		document, err := store.ReadSalePaper(r.Context(), actor, id)
		if err != nil {
			wholesaleSaleFailure(w, err)
			return
		}
		filename, ok := wholesaleSalePaperFilename(document.Sale.Number)
		if !ok {
			failure(w, 503, "service_unavailable")
			return
		}
		pdf, err := wholesale.RenderSalePaper(document)
		if err != nil {
			failure(w, 503, "service_unavailable")
			return
		}
		w.Header().Set("Content-Type", "application/pdf")
		w.Header().Set("Content-Disposition", `attachment; filename="`+filename+`"`)
		w.Header().Set("Content-Length", strconv.Itoa(len(pdf)))
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(pdf)
	}
}

// wholesaleSaleQuery reads the frozen history query: the optional business, the page and the
// page size, each exactly once. Order is irrelevant; duplicates, empty values, unknown keys and
// encoding aliases are rejections, never defaults. The numeric parameters stay canonical on
// their raw spelling.
func wholesaleSaleQuery(raw string) (wholesale.SaleQuery, error) {
	query := wholesale.SaleQuery{Page: 1, PageSize: wholesale.DefaultPageSize}
	values, err := stockAdjustmentQueryValues(raw)
	if err != nil {
		return query, wholesale.ErrInvalid
	}
	for key, value := range values {
		switch key {
		case "business_id":
			// A stated business is one record of the registry: the canonical zero is not a
			// filter and not the whole history, it is a business this contract does not have.
			id, err := canonicalAdjustmentInteger(value.raw, math.MaxInt64)
			if err != nil || id < 1 {
				return query, wholesale.ErrInvalid
			}
			query.BusinessID = id
		case "page":
			n, err := canonicalAdjustmentInteger(value.raw, wholesale.MaxPage)
			if err != nil {
				return query, wholesale.ErrInvalid
			}
			query.Page = int(n)
		case "page_size":
			n, err := canonicalAdjustmentInteger(value.raw, wholesaleSaleMaxPageSize)
			if err != nil {
				return query, wholesale.ErrInvalid
			}
			query.PageSize = int(n)
		default:
			return query, wholesale.ErrInvalid
		}
	}
	if !wholesale.ValidSaleQuery(query) {
		return query, wholesale.ErrInvalid
	}
	return query, nil
}

// wholesaleMoney reads one amount: canonical decimal text, never a JSON number, because a
// number where an amount belongs is an approximation this contract does not accept (S16).
func wholesaleMoney(d *json.Decoder) (wholesale.Money, error) {
	text, err := transferString(d)
	if err != nil {
		return "", wholesale.ErrInvalid
	}
	return wholesale.ParseMoney(text)
}

// decodeWholesaleSaleIssue reads the whole document of a sale: a business, what was collected
// on the spot and the lines of a battery by the piece. Every other key is a refusal, and that
// is what makes S3 a rule: the sale has no price field, so `unit_price`, `price`, `min_price`,
// `suggested_price`, `subtotal` and `total` are invalid requests instead of edits.
func decodeWholesaleSaleIssue(r *http.Request) (wholesale.IssueInput, error) {
	var in wholesale.IssueInput
	body, err := priceBody(r, wholesaleSaleBodyLimit)
	if err != nil {
		return in, wholesale.ErrInvalid
	}
	d := json.NewDecoder(bytes.NewReader(body))
	d.UseNumber()
	if !transferDelimiter(d, '{') {
		return in, wholesale.ErrInvalid
	}
	seen := map[string]bool{}
	for d.More() {
		key, err := transferString(d)
		if err != nil || seen[key] {
			return wholesale.IssueInput{}, wholesale.ErrInvalid
		}
		seen[key] = true
		switch key {
		case "business_id":
			in.BusinessID, err = branchPriceNumber(d, math.MaxInt64)
		case "collected_at_issue":
			in.CollectedAtIssue, err = wholesaleMoney(d)
		case "lines":
			in.Lines, err = wholesaleSaleLines(d)
		default:
			return wholesale.IssueInput{}, wholesale.ErrInvalid
		}
		if err != nil {
			return wholesale.IssueInput{}, wholesale.ErrInvalid
		}
	}
	// The three parts are mandatory and nothing else is part of the document.
	if !seen["business_id"] || !seen["collected_at_issue"] || !seen["lines"] ||
		len(seen) != 3 || !transferDelimiter(d, '}') {
		return wholesale.IssueInput{}, wholesale.ErrInvalid
	}
	if _, err := d.Token(); err != io.EOF {
		return wholesale.IssueInput{}, wholesale.ErrInvalid
	}
	return in, nil
}

// wholesaleSaleLines reads the lines of one document: at least one and at most the document's
// own bound.
func wholesaleSaleLines(d *json.Decoder) ([]wholesale.SaleLineInput, error) {
	if !transferDelimiter(d, '[') {
		return nil, wholesale.ErrInvalid
	}
	lines := make([]wholesale.SaleLineInput, 0, 4)
	for d.More() {
		if len(lines) >= wholesale.MaxLines {
			return nil, wholesale.ErrInvalid
		}
		line, err := wholesaleSaleLine(d)
		if err != nil {
			return nil, wholesale.ErrInvalid
		}
		lines = append(lines, line)
	}
	if len(lines) == 0 || !transferDelimiter(d, ']') {
		return nil, wholesale.ErrInvalid
	}
	return lines, nil
}

// wholesaleSaleLine reads one line of a document: exactly the battery and how many of it. The
// money of the line is never stated by the caller (S3).
func wholesaleSaleLine(d *json.Decoder) (wholesale.SaleLineInput, error) {
	var line wholesale.SaleLineInput
	if !transferDelimiter(d, '{') {
		return line, wholesale.ErrInvalid
	}
	seen := map[string]bool{}
	for d.More() {
		key, err := transferString(d)
		if err != nil || seen[key] {
			return wholesale.SaleLineInput{}, wholesale.ErrInvalid
		}
		seen[key] = true
		switch key {
		case "variant_id":
			line.VariantID, err = branchPriceNumber(d, math.MaxInt32)
		case "quantity":
			line.Quantity, err = branchPriceNumber(d, wholesale.MaxLineQuantity)
		default:
			return wholesale.SaleLineInput{}, wholesale.ErrInvalid
		}
		if err != nil {
			return wholesale.SaleLineInput{}, wholesale.ErrInvalid
		}
	}
	if !seen["variant_id"] || !seen["quantity"] || len(seen) != 2 ||
		!transferDelimiter(d, '}') {
		return wholesale.SaleLineInput{}, wholesale.ErrInvalid
	}
	return line, nil
}

// decodeWholesaleCollection reads one payment: the amount and one method, and nothing else.
// The account, the moment and the sale's balance are never part of the body.
func decodeWholesaleCollection(r *http.Request) (wholesale.CollectInput, error) {
	var in wholesale.CollectInput
	body, err := priceBody(r, wholesaleCollectionBodyLimit)
	if err != nil {
		return in, wholesale.ErrInvalid
	}
	d := json.NewDecoder(bytes.NewReader(body))
	d.UseNumber()
	if !transferDelimiter(d, '{') {
		return in, wholesale.ErrInvalid
	}
	seen := map[string]bool{}
	for d.More() {
		key, err := transferString(d)
		if err != nil || seen[key] {
			return wholesale.CollectInput{}, wholesale.ErrInvalid
		}
		seen[key] = true
		switch key {
		case "amount":
			in.Amount, err = wholesaleMoney(d)
		case "method":
			in.Method, err = transferString(d)
		default:
			return wholesale.CollectInput{}, wholesale.ErrInvalid
		}
		if err != nil {
			return wholesale.CollectInput{}, wholesale.ErrInvalid
		}
	}
	if !seen["amount"] || !seen["method"] || len(seen) != 2 || !transferDelimiter(d, '}') {
		return wholesale.CollectInput{}, wholesale.ErrInvalid
	}
	if _, err := d.Token(); err != io.EOF {
		return wholesale.CollectInput{}, wholesale.ErrInvalid
	}
	return in, nil
}

// decodeWholesaleCancellation reads the one field of a cancellation: its motive (S14).
func decodeWholesaleCancellation(r *http.Request) (string, error) {
	body, err := priceBody(r, wholesaleCancellationBodyLimit)
	if err != nil {
		return "", wholesale.ErrInvalid
	}
	d := json.NewDecoder(bytes.NewReader(body))
	d.UseNumber()
	if !transferDelimiter(d, '{') {
		return "", wholesale.ErrInvalid
	}
	seen := map[string]bool{}
	var motive string
	for d.More() {
		key, err := transferString(d)
		if err != nil || seen[key] {
			return "", wholesale.ErrInvalid
		}
		seen[key] = true
		switch key {
		case "motive":
			motive, err = transferString(d)
		default:
			return "", wholesale.ErrInvalid
		}
		if err != nil {
			return "", wholesale.ErrInvalid
		}
	}
	if !seen["motive"] || len(seen) != 1 || !transferDelimiter(d, '}') {
		return "", wholesale.ErrInvalid
	}
	if _, err := d.Token(); err != io.EOF {
		return "", wholesale.ErrInvalid
	}
	return motive, nil
}

// The refusals of this document: each one states its cause and the row a client can act on, in
// the shape the rest of the warehouse surface already publishes.
type wholesaleSaleVariantRefusalDTO struct {
	Error     string `json:"error"`
	VariantID int64  `json:"variant_id"`
}

type wholesaleBusinessRefusalDTO struct {
	Error      string `json:"error"`
	BusinessID int64  `json:"business_id"`
}

type wholesaleBalanceRefusalDTO struct {
	Error   string `json:"error"`
	SaleID  int64  `json:"sale_id"`
	Balance string `json:"balance"`
}

type wholesaleSaleRefusalDTO struct {
	Error  string `json:"error"`
	SaleID int64  `json:"sale_id"`
}

// wholesaleSaleIssuerDTO is the account that issued the document: the warehouse's own, with the
// name the account carries (S17).
type wholesaleSaleIssuerDTO struct {
	AccountID   int64  `json:"account_id"`
	DisplayName string `json:"display_name"`
}

// wholesaleSaleLineDTO is one line: the battery, the quantity and the money the line was issued
// with, frozen (S3, S13). It carries no serial and no warranty, because a wholesale line is a
// quantity and never one record per piece.
type wholesaleSaleLineDTO struct {
	VariantID      int64  `json:"variant_id"`
	CatalogEntryID int64  `json:"catalog_entry_id"`
	Brand          string `json:"brand"`
	Model          string `json:"model"`
	Capacity       string `json:"capacity_ah"`
	Polarity       string `json:"polarity"`
	Quantity       int64  `json:"quantity"`
	UnitPrice      string `json:"unit_price"`
	Subtotal       string `json:"subtotal"`
}

// wholesalePaymentDTO is one payment of the document (S10).
type wholesalePaymentDTO struct {
	ID                    int64  `json:"id"`
	SaleID                int64  `json:"sale_id"`
	Amount                string `json:"amount"`
	Method                string `json:"method"`
	CollectedAt           string `json:"collected_at"`
	RegisteredByAccountID int64  `json:"registered_by_account_id"`
}

// wholesaleSaleDTO is the whole document: the number the database allocated, the business of
// the registry with its record and its balance, the money the database derives, the issue and
// cancellation facts, the lines and the payments.
type wholesaleSaleDTO struct {
	ID                 int64                  `json:"id"`
	Number             string                 `json:"number"`
	Business           businessDTO            `json:"business"`
	Status             string                 `json:"status"`
	Total              string                 `json:"total"`
	CollectedAtIssue   string                 `json:"collected_at_issue"`
	Collected          string                 `json:"collected"`
	Balance            string                 `json:"balance"`
	IssuedAt           string                 `json:"issued_at"`
	IssuedBy           wholesaleSaleIssuerDTO `json:"issued_by"`
	CancelledAt        *string                `json:"cancelled_at"`
	CancellationMotive string                 `json:"cancellation_motive"`
	Lines              []wholesaleSaleLineDTO `json:"lines"`
	Collections        []wholesalePaymentDTO  `json:"collections"`
}

// wholesaleSaleSummaryDTO is one row of the history: the document's identity, its business, its
// money and its state, with its motive when it was cancelled (S14).
type wholesaleSaleSummaryDTO struct {
	ID                 int64   `json:"id"`
	Number             string  `json:"number"`
	BusinessID         int64   `json:"business_id"`
	BusinessName       string  `json:"business_name"`
	Status             string  `json:"status"`
	Total              string  `json:"total"`
	Collected          string  `json:"collected"`
	Balance            string  `json:"balance"`
	IssuedAt           string  `json:"issued_at"`
	CancelledAt        *string `json:"cancelled_at"`
	CancellationMotive string  `json:"cancellation_motive"`
}

// wholesaleSalePageDTO is the frozen history response: one page of documents and the total the
// filter answers.
type wholesaleSalePageDTO struct {
	Sales    []wholesaleSaleSummaryDTO `json:"sales"`
	Page     int                       `json:"page"`
	PageSize int                       `json:"page_size"`
	Total    int64                     `json:"total"`
}

// saleNumberPattern restates the warehouse's own series, so a number this contract could not
// have allocated is never published (S9).
var wholesaleSaleNumberPattern = regexp.MustCompile(`^VM-[1-9][0-9]{0,4}-[0-9]{6}$`)

// wholesaleSaleRecord validates the persisted document once more before echoing it: every
// amount is canonical money, the number is the warehouse's own series, the status is one of the
// two states, the cancellation is a fact with its motive or no fact at all, every line is a
// battery with its frozen money and every payment is one of the three methods.
func wholesaleSaleRecord(sale wholesale.Sale) (wholesaleSaleDTO, error) {
	unavailable := func() (wholesaleSaleDTO, error) { return wholesaleSaleDTO{}, wholesale.ErrUnavailable }
	if sale.ID < 1 || !wholesaleSaleNumberPattern.MatchString(sale.Number) ||
		sale.IssuedByAccountID < 1 || sale.IssuedAt.IsZero() {
		return unavailable()
	}
	status, ok := wholesaleSaleStatus(sale.Status)
	if !ok {
		return unavailable()
	}
	money := make([]string, 0, 4)
	for _, amount := range []wholesale.Money{sale.Total, sale.CollectedAtIssue, sale.Collected,
		sale.Balance} {
		text, ok := wholesaleSaleMoney(amount)
		if !ok {
			return unavailable()
		}
		money = append(money, text)
	}
	business, err := businessRecord(sale.Business)
	if err != nil {
		return unavailable()
	}
	cancelledAt, motive, ok := wholesaleSaleCancellation(sale.Status, sale.CancelledAt,
		sale.CancellationMotive)
	if !ok {
		return unavailable()
	}
	if len(sale.Lines) == 0 {
		return unavailable()
	}
	lines := make([]wholesaleSaleLineDTO, 0, len(sale.Lines))
	for _, line := range sale.Lines {
		record, ok := wholesaleSaleLineRecord(line)
		if !ok {
			return unavailable()
		}
		lines = append(lines, record)
	}
	payments := make([]wholesalePaymentDTO, 0, len(sale.Collections))
	for _, payment := range sale.Collections {
		record, err := wholesalePaymentRecord(payment)
		if err != nil {
			return unavailable()
		}
		payments = append(payments, record)
	}
	return wholesaleSaleDTO{
		ID:               sale.ID,
		Number:           sale.Number,
		Business:         business,
		Status:           status,
		Total:            money[0],
		CollectedAtIssue: money[1],
		Collected:        money[2],
		Balance:          money[3],
		IssuedAt:         sale.IssuedAt.UTC().Format(time.RFC3339),
		// The document is issued by the warehouse's account and the name it carries (S17).
		IssuedBy:           wholesaleSaleIssuerDTO{AccountID: sale.IssuedByAccountID, DisplayName: sale.IssuedByDisplayName},
		CancelledAt:        cancelledAt,
		CancellationMotive: motive,
		Lines:              lines,
		Collections:        payments,
	}, nil
}

// wholesaleSaleLineRecord validates one line: a battery by the piece, with the money it was
// issued with, which is its own product to the cent (S3, S13, S16).
func wholesaleSaleLineRecord(line wholesale.SaleLine) (wholesaleSaleLineDTO, bool) {
	if line.VariantID < 1 || line.CatalogEntryID < 1 || line.Brand == "" || line.Model == "" ||
		line.Polarity == "" || line.Quantity < 1 || line.Quantity > wholesale.MaxLineQuantity {
		return wholesaleSaleLineDTO{}, false
	}
	capacity, err := catalog.ParseDecimal(string(line.Capacity))
	if err != nil {
		return wholesaleSaleLineDTO{}, false
	}
	unit, ok := wholesaleSaleMoney(line.UnitPrice)
	if !ok || unit == "0.00" {
		return wholesaleSaleLineDTO{}, false
	}
	subtotal, ok := wholesaleSaleMoney(line.Subtotal)
	if !ok || subtotal == "0.00" {
		return wholesaleSaleLineDTO{}, false
	}
	if derived, err := wholesale.LineTotal(line.UnitPrice, line.Quantity); err != nil ||
		string(derived) != subtotal {
		return wholesaleSaleLineDTO{}, false
	}
	return wholesaleSaleLineDTO{VariantID: line.VariantID, CatalogEntryID: line.CatalogEntryID,
		Brand: line.Brand, Model: line.Model, Capacity: string(capacity), Polarity: line.Polarity,
		Quantity: line.Quantity, UnitPrice: unit, Subtotal: subtotal}, true
}

// wholesalePaymentRecord validates one payment of a document (S10).
func wholesalePaymentRecord(payment wholesale.Collection) (wholesalePaymentDTO, error) {
	amount, ok := wholesaleSaleMoney(payment.Amount)
	if payment.ID < 1 || payment.SaleID < 1 || !ok || amount == "0.00" ||
		!wholesale.ValidMethod(payment.Method) || payment.RegisteredByAccountID < 1 ||
		payment.CollectedAt.IsZero() {
		return wholesalePaymentDTO{}, wholesale.ErrUnavailable
	}
	return wholesalePaymentDTO{ID: payment.ID, SaleID: payment.SaleID, Amount: amount,
		Method: payment.Method, CollectedAt: payment.CollectedAt.UTC().Format(time.RFC3339),
		RegisteredByAccountID: payment.RegisteredByAccountID}, nil
}

// wholesaleSalePageRecord validates one page of the history before echoing it: the page window,
// the total, the contract's order and every row.
func wholesaleSalePageRecord(page wholesale.SalePage) (wholesaleSalePageDTO, error) {
	unavailable := func() (wholesaleSalePageDTO, error) {
		return wholesaleSalePageDTO{}, wholesale.ErrUnavailable
	}
	if !wholesale.ValidPage(page.Page, page.PageSize) || page.Total < 0 ||
		len(page.Sales) > page.PageSize ||
		(len(page.Sales) > 0 &&
			int64(page.Page-1)*int64(page.PageSize)+int64(len(page.Sales)) > page.Total) {
		return unavailable()
	}
	rows := make([]wholesaleSaleSummaryDTO, 0, len(page.Sales))
	seen := make(map[int64]bool, len(page.Sales))
	var previous time.Time
	for index, summary := range page.Sales {
		if seen[summary.ID] {
			return unavailable()
		}
		seen[summary.ID] = true
		// The contract's order: newest first.
		if index > 0 && summary.IssuedAt.After(previous) {
			return unavailable()
		}
		previous = summary.IssuedAt
		record, ok := wholesaleSaleSummaryRecord(summary)
		if !ok {
			return unavailable()
		}
		rows = append(rows, record)
	}
	return wholesaleSalePageDTO{Sales: rows, Page: page.Page, PageSize: page.PageSize,
		Total: page.Total}, nil
}

// wholesaleSaleSummaryRecord validates one row of the history.
func wholesaleSaleSummaryRecord(summary wholesale.SaleSummary) (wholesaleSaleSummaryDTO, bool) {
	if summary.ID < 1 || !wholesaleSaleNumberPattern.MatchString(summary.Number) ||
		summary.BusinessID < 1 || summary.BusinessName == "" || summary.IssuedAt.IsZero() {
		return wholesaleSaleSummaryDTO{}, false
	}
	status, ok := wholesaleSaleStatus(summary.Status)
	if !ok {
		return wholesaleSaleSummaryDTO{}, false
	}
	money := make([]string, 0, 3)
	for _, amount := range []wholesale.Money{summary.Total, summary.Collected, summary.Balance} {
		text, ok := wholesaleSaleMoney(amount)
		if !ok {
			return wholesaleSaleSummaryDTO{}, false
		}
		money = append(money, text)
	}
	cancelledAt, motive, ok := wholesaleSaleCancellation(summary.Status, summary.CancelledAt,
		summary.CancellationMotive)
	if !ok {
		return wholesaleSaleSummaryDTO{}, false
	}
	return wholesaleSaleSummaryDTO{ID: summary.ID, Number: summary.Number,
		BusinessID: summary.BusinessID, BusinessName: summary.BusinessName, Status: status,
		Total: money[0], Collected: money[1], Balance: money[2],
		IssuedAt: summary.IssuedAt.UTC().Format(time.RFC3339), CancelledAt: cancelledAt,
		CancellationMotive: motive}, true
}

// wholesaleSaleStatus admits the two states of the document and nothing else.
func wholesaleSaleStatus(status wholesale.SaleStatus) (string, bool) {
	switch status {
	case wholesale.SaleIssued, wholesale.SaleCancelled:
		return string(status), true
	}
	return "", false
}

// wholesaleSaleCancellation reads the cancellation fact of a document: a live sale carries no
// cancellation at all and a cancelled one carries both its moment and its motive, so
// "cancelled" is never a half-written state (S14).
func wholesaleSaleCancellation(status wholesale.SaleStatus, cancelledAt *time.Time,
	motive string) (*string, string, bool) {
	cancelled := status == wholesale.SaleCancelled
	if cancelled != (cancelledAt != nil) || cancelled != (motive != "") {
		return nil, "", false
	}
	if !cancelled {
		return nil, "", true
	}
	canonical, err := wholesale.CanonicalMotive(motive)
	if err != nil || canonical != motive || cancelledAt.IsZero() {
		return nil, "", false
	}
	at := cancelledAt.UTC().Format(time.RFC3339)
	return &at, motive, true
}

// wholesaleSaleMoney admits only the canonical two-decimal text of this contract.
func wholesaleSaleMoney(amount wholesale.Money) (string, bool) {
	money, err := wholesale.ParseMoney(string(amount))
	if err != nil || string(money) != string(amount) {
		return "", false
	}
	return string(money), true
}
