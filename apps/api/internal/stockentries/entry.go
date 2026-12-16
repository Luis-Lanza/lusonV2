// Package stockentries persists immutable warehouse stock ingress documents.
package stockentries

import (
	"errors"
	"math"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"luson/api/internal/auth"
	"luson/api/internal/catalog"
)

var (
	ErrInvalid           = errors.New("invalid stock entry")
	ErrForbidden         = errors.New("stock entry forbidden")
	ErrNotFound          = errors.New("stock entry not found")
	ErrDecisionConflict  = errors.New("stock entry decision conflict")
	ErrRetryConflict     = errors.New("stock entry retry conflict")
	ErrInsufficientStock = errors.New("insufficient stock entry")
	ErrUnavailable       = errors.New("stock entry store unavailable")
)

const (
	// Only the warehouse account (id 1) assigned to location 1 registers ingress.
	warehouseAccountID  = 1
	warehouseLocationID = 1
	maxLines            = 190
	maxQuantity         = 1_000_000
	maxNote             = 500
	maxReason           = 500
	maxSearch           = 128
)

const (
	// MaxPage and the admitted page sizes are the frozen read contract.
	MaxPage         = 1_000_000
	DefaultPageSize = 25
)

type Line struct {
	VariantID int64 `json:"variant_id"`
	Quantity  int64 `json:"quantity"`
}

// Supplier is the warehouse counterparty of one ingress document, as the
// document keeps it: the id it named and the name that supplier has. A
// historical document written before suppliers existed has no supplier at all,
// so it is never invented: the field is nil and the wire spells it null.
type Supplier struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
}

// CreateInput is one requested ingress document. SupplierID is required and
// positive for a new document, and it is part of the canonical payload: a replay
// under the same operation key with another supplier is a conflict.
type CreateInput struct {
	OperationKey string
	SupplierID   int64
	Note         string
	Lines        []Line
}

type EntryLine struct {
	VariantID int64 `json:"variant_id"`
	Quantity  int64 `json:"quantity"`
}

// Entry is the persisted document exactly as the frozen HTTP contract exposes
// it. Lines are always ordered by variant id.
type Entry struct {
	ID                 int64       `json:"id"`
	LocationID         int         `json:"location_id"`
	Note               string      `json:"note"`
	Supplier           *Supplier   `json:"supplier"`
	CreatedByAccountID int64       `json:"created_by_account_id"`
	CreatedAt          time.Time   `json:"created_at"`
	Lines              []EntryLine `json:"lines"`
	TotalUnits         int64       `json:"total_units"`
	// ReversesEntryID is the document this one counters, or nil for an ingress
	// document. It is never part of the wire shape: it only tells the boundary
	// which sign rule the derived lines must obey.
	ReversesEntryID *int64 `json:"-"`
}

// DetailLine is one persisted line of a document together with the variant
// identity of its own kind: a battery keeps its battery attributes and a product
// keeps its typed fields, so reading a product line never invents a brand.
// Quantity keeps the document's sign: negative for a counter-entry.
type DetailLine struct {
	catalog.Identity
	Quantity int64 `json:"quantity"`
}

// EntryDetail is one persisted document with its catalogue-resolved lines and its
// reversal cross-references: the full detail read, never a summary. The reversal
// target is the original document when this one is a counter-entry, and ReversedBy
// is the counter-entry that reverses this document, if any.
type EntryDetail struct {
	ID                 int64
	LocationID         int
	Note               string
	Supplier           *Supplier
	CreatedAt          time.Time
	CreatedByAccountID int64
	ReversesEntryID    *int64
	ReversedBy         *int64
	Reason             string
	Lines              []DetailLine
	TotalUnits         int64
}

// EntrySummary is one row of the read-only ingress history. The per-line detail
// stays out of this projection; only the line count and the exact unit total are
// exposed.
type EntrySummary struct {
	ID         int64
	Note       string
	Supplier   *Supplier
	CreatedAt  time.Time
	Lines      int
	TotalUnits int64
	// ReversesEntryID is the document this one counters, or nil for an ingress.
	ReversesEntryID *int64
	// ReversedBy is the counter-entry that reverses this document, or nil.
	ReversedBy *int64
}

// StatusFilter selects a document by its reversal cross-reference: `reversed`
// keeps the documents that have a counter-entry (`reversed_by` is non-null) and
// `active` keeps the ones that do not. A counter-entry itself has no `reversed_by`,
// so it belongs to active.
type StatusFilter string

const (
	StatusActive   StatusFilter = "active"
	StatusReversed StatusFilter = "reversed"
)

// ListQuery is the frozen history read with the additive optional filters. From
// and Until are a half-open instant range on the document's created_at: the
// handler composes typed Bolivia calendar days into that pair, and the store only
// accepts a valid range.
type ListQuery struct {
	Page       int
	PageSize   int
	SupplierID *int64
	From       *time.Time
	Until      *time.Time
	Status     StatusFilter
	Search     string
}

// CanonicalListQuery admits the whole history query and returns the canonical
// search text (trimmed) while validating every additive filter before any
// statement runs. Absent filters stay absent; every present value must be inside
// its contract bound. A whitespace-only search is refused rather than silently
// widened to the unfiltered history.
func CanonicalListQuery(q ListQuery) (ListQuery, error) {
	if !ValidPage(q.Page, q.PageSize) {
		return ListQuery{}, ErrInvalid
	}
	if q.SupplierID != nil && *q.SupplierID < 1 {
		return ListQuery{}, ErrInvalid
	}
	if q.From != nil && q.From.IsZero() {
		return ListQuery{}, ErrInvalid
	}
	if q.Until != nil && q.Until.IsZero() {
		return ListQuery{}, ErrInvalid
	}
	if q.From != nil && q.Until != nil && !q.From.Before(*q.Until) {
		return ListQuery{}, ErrInvalid
	}
	switch q.Status {
	case "", StatusActive, StatusReversed:
	default:
		return ListQuery{}, ErrInvalid
	}
	if !utf8.ValidString(q.Search) || strings.ContainsRune(q.Search, 0) {
		return ListQuery{}, ErrInvalid
	}
	trimmed := strings.TrimSpace(q.Search)
	if q.Search != "" && trimmed == "" {
		return ListQuery{}, ErrInvalid
	}
	if utf8.RuneCountInString(trimmed) > maxSearch {
		return ListQuery{}, ErrInvalid
	}
	q.Search = trimmed
	return q, nil
}

// EntryPage is one newest-first page of persisted documents plus the total.
type EntryPage struct {
	Page         int
	PageSize     int
	TotalEntries int64
	Entries      []EntrySummary
}

// ValidPage admits only the page and page size of the frozen read contract, so
// every other value is refused before the database is touched.
func ValidPage(page, pageSize int) bool {
	return page >= 1 && page <= MaxPage && (pageSize == 10 || pageSize == DefaultPageSize || pageSize == 50)
}

var operationKeyPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{16,128}$`)

// warehouseAdmin admits only the completed warehouse administrator identity.
func warehouseAdmin(actor auth.Identity) bool {
	return actor.AccountID == warehouseAccountID && actor.Location.ID == warehouseLocationID && !actor.MustChangePassword
}

// ValidOperationKey is the database regex, checked before any database work.
func ValidOperationKey(key string) bool { return operationKeyPattern.MatchString(key) }

// CanonicalReason admits the mandatory counter-entry reason and returns the exact
// text that is persisted and compared on a replay: valid UTF-8, no NUL, at most
// 500 characters, and never blank once trimmed.
func CanonicalReason(reason string) (string, bool) {
	if !utf8.ValidString(reason) || strings.ContainsRune(reason, 0) || utf8.RuneCountInString(reason) > maxReason {
		return "", false
	}
	trimmed := strings.TrimSpace(reason)
	if trimmed == "" {
		return "", false
	}
	return trimmed, true
}

// validNote matches the database bound in characters and refuses bytes that a
// JSON or SQL text column cannot represent faithfully.
func validNote(note string) bool {
	return utf8.ValidString(note) && !strings.ContainsRune(note, 0) && utf8.RuneCountInString(note) <= maxNote
}

// Validate returns the canonical payload used to persist and to detect a
// conflicting replay. Lines are copied and sorted by variant id; the caller's
// slice is never modified. Quantities are never summed blindly: an int64
// overflow is a rejection, not a wrapped total. A new document always names a
// supplier, so an absent or non-positive one is rejected before the database.
func Validate(input CreateInput) (CreateInput, error) {
	if !ValidOperationKey(input.OperationKey) || !validNote(input.Note) || input.SupplierID < 1 {
		return CreateInput{}, ErrInvalid
	}
	if len(input.Lines) < 1 || len(input.Lines) > maxLines {
		return CreateInput{}, ErrInvalid
	}
	seen := make(map[int64]bool, len(input.Lines))
	lines := make([]Line, 0, len(input.Lines))
	var total int64
	for _, line := range input.Lines {
		if line.VariantID < 1 || line.VariantID > math.MaxInt32 || line.Quantity < 1 ||
			line.Quantity > maxQuantity || seen[line.VariantID] {
			return CreateInput{}, ErrInvalid
		}
		if line.Quantity > math.MaxInt64-total {
			return CreateInput{}, ErrInvalid
		}
		seen[line.VariantID] = true
		total += line.Quantity
		lines = append(lines, line)
	}
	sort.Slice(lines, func(i, j int) bool { return lines[i].VariantID < lines[j].VariantID })
	return CreateInput{OperationKey: input.OperationKey, SupplierID: input.SupplierID, Note: input.Note, Lines: lines}, nil
}

// sameLines compares two variant-ordered line sets, never quantities across
// unrelated variants.
func sameLines(a []EntryLine, b []Line) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i].VariantID != b[i].VariantID || a[i].Quantity != b[i].Quantity {
			return false
		}
	}
	return true
}
