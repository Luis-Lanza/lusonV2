package httpapi

import (
	"context"
	"errors"
	"math"
	"net/http"
	"regexp"
	"strconv"

	"luson/api/internal/auth"
	"luson/api/internal/transferact"
	"luson/api/internal/transfers"
)

// This file serves the dispatch act (acta de despacho) of one transfer: the Carta paper the origin
// branch prints when the merchandise leaves and the destination signs by hand in the real world
// (S2, S3). It is the fourth document of the house and carries the same guards as the proforma,
// the warranty and the loan receipt: one method, the session identity, no query string, the same
// not-found rule for a segment that is not a transfer id and for a transfer the caller may not
// see, and a service_unavailable when the paper cannot be drawn.
//
// The act exists from the dispatch onward and not before (S1), so a transfer in pending, approved,
// rejected or cancelled has no acta and answers exactly what an unknown transfer answers: the
// refusal never tells a caller that the transfer exists. The document itself is composed from
// persisted data only (internal/transferact) and is read through the same store call the detail
// route uses, so the paper and the screen can never disagree about what a transfer contains.
//
// The audience is the load-bearing rule (S5): exactly three accounts download the paper -- the
// origin branch, the destination branch and the warehouse, which audits every dispatch without a
// limit of time or of attempts. Any other branch gets the not-found answer of a transfer that does
// not exist; the route never answers forbidden for a transfer, because a 403 would confirm it.

const (
	// transferActPath is the printable act of one transfer, a literal suffix of the {id} pattern
	// so the transfer id is still one segment, exactly like the sheet of a quote.
	transferActPath = "/dispatch-act.pdf"
	// transferActMaxReference is the bound of the reference a download may be named after.
	transferActMaxReference = 32
	// transferActWarehouse is the account the product treats as the Almacén: location 1. It audits
	// every dispatch, including one between two other branches, where it is neither side.
	transferActWarehouse = 1
)

// transferActReferencePattern is the frozen reference of a transfer, written by the store as
// TR-<id> with at least the three digits it zero pads to. Nothing else can name a file.
var transferActReferencePattern = regexp.MustCompile(`^TR-[0-9]{3,19}$`)

// transferActFilename is the stable download name of one act: the reference the transfer already
// has, ASCII only, exactly as the design artboard names it (acta-TR-418.pdf). A reference that is
// not the frozen format cannot name a file, so it fails closed.
func transferActFilename(reference string) (string, bool) {
	if reference == "" || len(reference) > transferActMaxReference || !transferActReferencePattern.MatchString(reference) {
		return "", false
	}
	return "acta-" + reference + ".pdf", true
}

// transferAct serves the dispatch act of one transfer as a download. It carries the guards of the
// transfer read -- the method, the session identity, no query string, the same rules for a segment
// that is not a transfer id and for a transfer the caller may not see -- and answers the paper
// itself with the stable file name and the headers a download needs. A transfer that never left
// its origin has no acta (S1) and is the same not_found as an unknown one; a render failure is
// service_unavailable, because the paper is either the whole document or nothing.
func (a *API) transferAct(store *transfers.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !method(w, r, http.MethodGet) {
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
		id, err := canonicalTransferInteger(r.PathValue("id"), math.MaxInt64)
		if err != nil {
			// A segment that is not a transfer id is a document that does not exist, exactly as the
			// quote and the warranty answer it.
			failure(w, 404, "not_found")
			return
		}
		record, err := transferActRecord(r.Context(), store, actor, id)
		if err != nil {
			if errors.Is(err, transfers.ErrNotFound) {
				// A foreign transfer and a missing one are the same answer, never a 403 (S5).
				failure(w, 404, "not_found")
				return
			}
			transferFailure(w, err)
			return
		}
		document, err := transferact.From(record)
		if err != nil {
			if errors.Is(err, transferact.ErrNotDispatched) {
				// Nothing was dispatched, so there is no paper to print (S1).
				failure(w, 404, "not_found")
				return
			}
			failure(w, 503, "service_unavailable")
			return
		}
		filename, ok := transferActFilename(document.Reference)
		if !ok {
			failure(w, 503, "service_unavailable")
			return
		}
		pdf, err := transferact.Render(document)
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

// transferActRecord reads the transfer the act is printed from, with the audience of S5: the two
// branches of the transfer read it as participants, exactly as the detail route reads it, and the
// warehouse reads every dispatch to audit it. A branch that is neither side of the transfer and
// that is not the warehouse keeps the store's own not_found, so the acta and the detail agree on
// who may reach a transfer and the paper never reveals one the caller cannot see.
//
// The order is the guarantee: the participant read of Get is always the first and the only read a
// branch account can reach. The unscoped read of DocumentRecord answers only the warehouse, only
// after Get refused the id as not found, so a branch that is not a party of the transfer can never
// turn that read into a paper -- it keeps the same not_found as a transfer that does not exist.
func transferActRecord(ctx context.Context, store *transfers.Store, actor auth.Identity, id int64) (transfers.Request, error) {
	record, err := store.Get(ctx, actor, id)
	if err == nil || !errors.Is(err, transfers.ErrNotFound) || actor.Location.ID != transferActWarehouse {
		return record, err
	}
	// The warehouse audits a dispatch between two other branches, where it is neither the origin nor
	// the destination, so it reads the transfer through the purpose-built read of the act. That read
	// decides no audience of its own: this handler does, and every rule of the record -- lifecycle,
	// lines, activity -- is the same one the detail route enforces.
	return store.DocumentRecord(ctx, id)
}
