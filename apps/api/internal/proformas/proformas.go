// Package proformas owns the quote document (cotización): a printed document that names
// the products a client asks about and the prices of one branch, and that moves nothing.
// It never decrements or reserves stock, never writes a price list, never opens a drawer
// and never touches cash, the fund ledger or a closing, so no reading that today means
// money can ever count a quote.
//
// Two authorities issue a quote, mirroring the rest of the installation: a branch clerk,
// whose own branch is both the origin of the document and the branch whose prices are
// quoted, and the warehouse administrator (account 1 at location 1), who never sells but
// does quote and therefore has to name an active quoted branch. The warehouse is never a
// quoted branch itself: it keeps no sale price, so it has nothing to quote. The origin of
// a document is the issuing location and it owns the document's numbering, which is its
// own series, formatted PF-<origin>-<six digits>, so a quote number can never be read as a
// sale number.
//
// Money is the house contract of this installation: the document stores total, unit_price,
// min_price and subtotal as numeric(12,2), exactly like sales and the price list, so a report
// that adds a quote to a sale adds the same kind of number and no second money dialect
// exists in the schema. This package keeps its own arithmetic in integer cents -- int64,
// guarded against overflow -- and converts to and from the canonical two-decimal text only
// at the store's boundary, exactly as the point of sale does it. The database resolves the
// quoted branch's stored minimum, derives the subtotal of every line and the total of the
// document again, and freezes the prices a quote was printed with, so a later change of the
// list can never reprice it.
//
// The database is the authority, never the client: it allocates the number under the
// origin's lock, derives the subtotal and the total again, resolves and freezes the floor
// from the quoted branch's price list, refuses a line under that floor or without a price
// there, refuses any update of a commercial column of an issued quote, admits exactly one
// transition (issued to voided) and refuses a deletion of the document or of its lines.
package proformas

import (
	"errors"
	"math"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"luson/api/internal/catalog"
	"luson/api/internal/pricing"
)

var (
	ErrInvalid     = errors.New("invalid proforma")
	ErrForbidden   = errors.New("proforma forbidden")
	ErrNotFound    = errors.New("proforma not found")
	ErrUnavailable = errors.New("proforma store unavailable")

	// The refusals of a quote state their own reason, one per refusal, so the boundary
	// publishes the exact answer an operator acts on instead of a guessed one.
	//
	// ErrIssuingLocation is LV101: the origin of a document is an active location.
	ErrIssuingLocation = errors.New("a proforma requires an active issuing location")
	// ErrOwnOrigin is LV102: only the account of the origin location issues.
	ErrOwnOrigin = errors.New("a proforma is issued only by the account of its own origin")
	// ErrWarehouseQuoted is LV103: the warehouse keeps no sale price, so it is never quoted.
	ErrWarehouseQuoted = errors.New("the warehouse is never the quoted branch")
	// ErrInactiveBranch is LV104: a retired branch has no prices to quote.
	ErrInactiveBranch = errors.New("the quoted branch is not active")
	// ErrNotPriced is LV113: the quoted branch holds no price for the entry.
	ErrNotPriced = errors.New("catalogue entry has no price in the quoted branch")
	// ErrBelowMinimum is LV114: the stated price is under the quoted branch's floor.
	ErrBelowMinimum = errors.New("proforma price is below the minimum of the quoted branch")
	// ErrAlreadyVoided is LV132: a quote is annulled once.
	ErrAlreadyVoided = errors.New("proforma was already voided")
	// ErrValidity is the life of a quote: one to 365 days, never a document without an
	// expiry, because the prices change.
	ErrValidity = errors.New("a proforma is valid for one to 365 days")
)

// NotPriced is the refusal of a line whose entry the quoted branch holds no price for. The
// entry is named, so the counter can point at the exact row it must drop.
type NotPriced struct{ CatalogEntryID int64 }

func (e *NotPriced) Error() string {
	return "catalogue entry " + itoa(e.CatalogEntryID) + " has no price in the quoted branch"
}

// Unwrap keeps errors.Is(err, ErrNotPriced) true.
func (e *NotPriced) Unwrap() error { return ErrNotPriced }

// BelowMinimum is the refusal of a line that states less than the quoted branch's stored
// minimum for that entry. MinPriceCents is the floor the database compared against, read back
// from the quoted branch's price list, so the boundary can name the amount the operator has to
// reach instead of only the entry; a refusal that could not read it keeps a zero floor and
// still names its own cause.
type BelowMinimum struct {
	CatalogEntryID int64
	MinPriceCents  int64
}

func (e *BelowMinimum) Error() string {
	return "catalogue entry " + itoa(e.CatalogEntryID) + " is priced below the minimum of the quoted branch"
}

// Unwrap keeps errors.Is(err, ErrBelowMinimum) true.
func (e *BelowMinimum) Unwrap() error { return ErrBelowMinimum }

const (
	// warehouseLocationID is the warehouse: it quotes, but it is never a quoted branch.
	warehouseLocationID = 1
	// MaxLines, MaxQuantity, MaxCustomerName, MaxCustomerPhone, MaxCustomerDocument,
	// MaxVoidMotive, MaxVoidNote, MaxPage and DefaultPageSize are the frozen bounds of
	// this contract, and the database checks say the same.
	MaxLines            = 190
	MaxQuantity         = 1_000_000
	MaxCustomerName     = 120
	MaxCustomerPhone    = 40
	MaxCustomerDocument = 40
	MaxVoidMotive       = 200
	MaxVoidNote         = 500
	MaxPage             = 1_000_000
	DefaultPageSize     = 25
	// CatalogMaxPageSize is the largest page the catalogue admits: 100 joins the published
	// 10/25/50 without widening the history's own page contract.
	CatalogMaxPageSize = 100
	// MinValidDays, MaxValidDays and DefaultValidDays are the life of a quote: a quote
	// without an expiry means nothing because the prices change, so it always has one.
	MinValidDays     = 1
	MaxValidDays     = 365
	DefaultValidDays = 15
	maxBranchID      = math.MaxInt16
	maxSearch        = 128
	// MaxCents is the whole range of numeric(12,2) -- the type every money column of this
	// schema holds -- expressed in integer cents, so a quote never states money the document
	// could not store.
	MaxCents = int64(999_999_999_999)
)

// Money is the price list's canonical amount: a decimal string with exactly two decimals,
// e.g. "85000.00". It is reused, not redefined, so a quote shares the one money contract of
// this installation and no binary float ever touches an amount.
type Money = pricing.Money

// centsOf reads a canonical amount as integer cents. A value that is not canonical
// two-decimal text is refused, so nothing is approximated.
func centsOf(amount Money) (int64, bool) {
	text := amount.String()
	if text == "" {
		return 0, false
	}
	whole, fraction, ok := strings.Cut(text, ".")
	if !ok || len(fraction) != 2 {
		return 0, false
	}
	var value int64
	for _, ch := range whole {
		if ch < '0' || ch > '9' {
			return 0, false
		}
		value = value*10 + int64(ch-'0')
	}
	for _, ch := range fraction {
		if ch < '0' || ch > '9' {
			return 0, false
		}
		value = value*10 + int64(ch-'0')
	}
	return value, true
}

// moneyFromCents renders integer cents as the canonical amount, refusing anything outside
// numeric(12,2). This is the only direction in which this package produces money text, and
// the store is the only caller: the domain itself never handles an amount as text.
func moneyFromCents(cents int64) (Money, error) {
	if cents < 1 || cents > MaxCents {
		return "", ErrInvalid
	}
	fraction := cents % 100
	text := strconv.FormatInt(cents/100, 10) + "." + string([]byte{byte('0' + fraction/10), byte('0' + fraction%10)})
	amount, err := pricing.ParseMoney(text)
	if err != nil || string(amount) != text {
		return "", ErrInvalid
	}
	return amount, nil
}

// Status is the state of a quote. A quote is born issued and moves at most once, to
// voided; an annulled quote stays visible as annulled and never disappears.
type Status string

const (
	StatusIssued Status = "issued"
	StatusVoided Status = "voided"
)

// Valid reports whether the status is one a persisted quote carries.
func (s Status) Valid() bool { return s == StatusIssued || s == StatusVoided }

// Customer is the client the quote is written for: the three data the printed paper
// names. The name is mandatory and the phone and the document are optional.
type Customer struct {
	Name     string `json:"name"`
	Phone    string `json:"phone"`
	Document string `json:"document"`
}

// LineInput is one line a client asks to quote: the catalogue entry (a battery or an
// other product, never a polarity, because the branch price belongs to the entry), the
// quantity and the price it wants to state. The minimum of the quoted branch and the
// subtotal are never supplied: the database resolves and derives them.
type LineInput struct {
	CatalogEntryID int64
	Quantity       int64
	UnitPriceCents int64
}

// CreateInput is one quote to issue. QuotedBranchLocationID is the branch whose prices
// are quoted: a branch clerk must leave it empty (its own branch is the answer) or name
// its own branch, and the warehouse administrator must name an active branch. ValidDays
// is the life of the quote, and its absence is the fifteen days the domain defaults to.
type CreateInput struct {
	QuotedBranchLocationID int64
	ValidDays              int
	Customer               Customer
	Lines                  []LineInput
}

// PayloadLine is one canonical line to persist: its position in the document, the entry,
// the quantity, the stated price and the subtotal derived from them in integer cents.
type PayloadLine struct {
	Ordinal        int
	CatalogEntryID int64
	Quantity       int64
	UnitPriceCents int64
	SubtotalCents  int64
}

// Payload is the canonical document used to persist and to answer: the quoted branch it
// names, the validity it was asked for, the canonical client, the lines numbered 1..n and
// the exact total those lines add up to.
type Payload struct {
	QuotedBranchLocationID int64
	ValidDays              int
	Customer               Customer
	Lines                  []PayloadLine
	TotalCents             int64
}

// Line is one persisted line: its position, the catalogue entry it quotes with the
// identity of that entry (a battery by its brand and model, a product by its own name and
// detail), the quantity, the charged price, the minimum frozen at issue and the derived
// subtotal, all in integer cents.
type Line struct {
	Ordinal        int
	CatalogEntryID int64
	Kind           catalog.Kind
	Name           string
	Detail         string
	Quantity       int64
	UnitPriceCents int64
	MinPriceCents  int64
	SubtotalCents  int64
}

// Proforma is one persisted quote document. Number and origin are the database's own
// allocation, and VoidedAt and VoidedByAccountID are the recorded annulment: a zero
// VoidedByAccountID with a nil VoidedAt is a live quote, never a missing datum.
type Proforma struct {
	ID                     int64
	Number                 string
	OriginLocationID       int64
	OriginName             string
	QuotedBranchLocationID int64
	QuotedBranchName       string
	IssuedAt               time.Time
	ValidDays              int
	ValidUntil             time.Time
	Customer               Customer
	TotalCents             int64
	Status                 Status
	VoidMotive             string
	VoidNote               string
	VoidedAt               *time.Time
	VoidedByAccountID      int64
	CreatedByAccountID     int64
	CreatedAt              time.Time
	Lines                  []Line
}

// Summary is one row of the readonly history: the document, the branch whose prices it
// quotes, its client, its money, its state and its annulment motive, with the number of
// lines it holds. A summary never unfolds the document.
type Summary struct {
	ID                     int64
	Number                 string
	OriginLocationID       int64
	OriginName             string
	QuotedBranchLocationID int64
	QuotedBranchName       string
	CustomerName           string
	TotalCents             int64
	Status                 Status
	VoidMotive             string
	IssuedAt               time.Time
	ValidUntil             time.Time
	Lines                  int
}

// ListQuery is the frozen history filter: an optional state, an optional quoted branch, a
// literal search over the number and the client, and one page. A branch clerk reads only
// its own documents, so a quoted branch it does not own is refused instead of silently
// ignored.
type ListQuery struct {
	Status                 string
	QuotedBranchLocationID int64
	Search                 string
	Page                   int
	PageSize               int
}

// Page is one newest-first page of the history plus the total.
type Page struct {
	Page      int
	PageSize  int
	Total     int64
	Proformas []Summary
}

// CatalogQuery is the frozen filter of the branch catalogue: a literal search over the
// identity of the entry, an optional kind (battery or other, empty for every kind), optional
// brand, capacity and polarity filters which are battery-only exactly like the point of sale,
// and one page. The branch is deliberately not part of it, because the actor decides which
// catalogue it reads -- a clerk reads its own and the warehouse names the branch it quotes --
// so a query can never widen the scope of a session.
type CatalogQuery struct {
	Search   string
	Kind     catalog.Kind
	Brand    string
	Capacity catalog.Decimal
	Polarity string
	Page     int
	PageSize int
}

// CatalogItem is one sellable entry of a branch as a quote reads it: the catalogue entry (a
// battery or an other product) with its identity, the branch's price pair and how much of it
// the branch has free right now. An entry the branch holds no price for is listed once with
// Priced false and no amounts at all, because the counter must show the row with its action
// disabled instead of hiding it, and it keeps its availability: an unpriced product still has
// stock.
//
// Available is the branch's own free quantity of the entry, summed over its variants, and it is
// informational only. A quote writes nothing, reserves nothing and blocks nothing, so a quote
// for an entry with nothing free today is legitimate and is never refused for it: the number
// tells the quoter what the shelf holds now, not what the paper holds for the client.
type CatalogItem struct {
	CatalogEntryID int64
	Kind           catalog.Kind
	Name           string
	Detail         string
	// Brand, Capacity and Polarities are the option fields the screen needs to offer the
	// catalogue filters: a battery carries its exact brand, canonical capacity decimal and the
	// sorted polarity codes its variants hold; an other product carries empty values.
	Brand               string
	Capacity            catalog.Decimal
	Polarities          []string
	Priced              bool
	SuggestedPriceCents int64
	MinPriceCents       int64
	Available           int64
}

// CatalogPage is one page of the branch catalogue plus the total the same filter counted, and
// the per-kind counters of the whole catalogue under the same search (ignoring kind and paging).
type CatalogPage struct {
	Page         int
	PageSize     int
	Total        int64
	BatteryCount int64
	OtherCount   int64
	Items        []CatalogItem
}

// VoidInput is one annulment: the motive is mandatory and the note is the operator's own
// explanation. Both are trimmed and bounded before they reach the document.
type VoidInput struct {
	Motive string
	Note   string
}

// Validate returns the canonical document used to persist and to answer. The client is
// trimmed and bounded, the validity is the stated one or the fifteen days this domain
// defaults to, the lines keep the order the operator selected them in and are numbered
// 1..n, the subtotal of every line and the total of the document are derived in integer
// cents with an overflow guard, and every value outside the frozen bounds is refused
// here, before any database work. The payload of a quote is stated in cents, which is the
// arithmetic of this package; the store renders it as the canonical amount of the document.
func Validate(input CreateInput) (Payload, error) {
	customer, ok := CanonicalCustomer(input.Customer)
	if !ok {
		return Payload{}, ErrInvalid
	}
	// A quote always expires: the absent value is the fifteen days of this contract.
	days := input.ValidDays
	if days == 0 {
		days = DefaultValidDays
	}
	if days < MinValidDays || days > MaxValidDays {
		return Payload{}, ErrValidity
	}
	quoted := input.QuotedBranchLocationID
	if quoted != 0 {
		// The warehouse keeps no sale price, so it is never the branch a quote prints.
		if quoted == warehouseLocationID {
			return Payload{}, ErrWarehouseQuoted
		}
		if quoted < 1 || quoted > maxBranchID {
			return Payload{}, ErrInvalid
		}
	}
	if len(input.Lines) < 1 || len(input.Lines) > MaxLines {
		return Payload{}, ErrInvalid
	}
	seen := make(map[int64]bool, len(input.Lines))
	lines := make([]PayloadLine, 0, len(input.Lines))
	var total int64
	for i, line := range input.Lines {
		// One entry is quoted once, an unknown identity is refused and the quantity and the
		// price stay inside the bounds of the contract.
		if line.CatalogEntryID < 1 || line.CatalogEntryID > math.MaxInt32 || seen[line.CatalogEntryID] {
			return Payload{}, ErrInvalid
		}
		seen[line.CatalogEntryID] = true
		if line.UnitPriceCents < 1 || line.UnitPriceCents > MaxCents ||
			line.Quantity < 1 || line.Quantity > MaxQuantity {
			return Payload{}, ErrInvalid
		}
		subtotal, err := LineTotal(line.UnitPriceCents, line.Quantity)
		if err != nil {
			return Payload{}, err
		}
		if total > MaxCents-subtotal {
			return Payload{}, ErrInvalid
		}
		total += subtotal
		lines = append(lines, PayloadLine{Ordinal: i + 1, CatalogEntryID: line.CatalogEntryID,
			Quantity: line.Quantity, UnitPriceCents: line.UnitPriceCents, SubtotalCents: subtotal})
	}
	return Payload{QuotedBranchLocationID: quoted, ValidDays: days, Customer: customer,
		Lines: lines, TotalCents: total}, nil
}

// CanonicalCustomer returns the client the printed paper carries: trimmed, with a
// mandatory name and two optional data. A value outside the database's own bounds is
// refused, so the store never writes a client the table would refuse.
func CanonicalCustomer(customer Customer) (Customer, bool) {
	name := strings.TrimSpace(customer.Name)
	phone := strings.TrimSpace(customer.Phone)
	document := strings.TrimSpace(customer.Document)
	if !boundedText(name, 1, MaxCustomerName) ||
		!boundedText(phone, 0, MaxCustomerPhone) ||
		!boundedText(document, 0, MaxCustomerDocument) {
		return Customer{}, false
	}
	return Customer{Name: name, Phone: phone, Document: document}, true
}

// ValidateVoid returns the canonical annulment: the motive trimmed, mandatory and bounded,
// and the note trimmed and bounded.
func ValidateVoid(input VoidInput) (VoidInput, error) {
	motive := strings.TrimSpace(input.Motive)
	note := strings.TrimSpace(input.Note)
	if !boundedText(motive, 1, MaxVoidMotive) || !boundedText(note, 0, MaxVoidNote) {
		return VoidInput{}, ErrInvalid
	}
	return VoidInput{Motive: motive, Note: note}, nil
}

// LineTotal is the exact subtotal of one line: integer cents times a whole quantity,
// multiplied with an overflow guard so no subtotal can leave the money of the contract. It
// answers cents, because that is the arithmetic of this package; the document stores the
// canonical amount the store renders from them.
func LineTotal(unitCents, quantity int64) (int64, error) {
	if unitCents < 1 || unitCents > MaxCents || quantity < 1 || quantity > MaxQuantity {
		return 0, ErrInvalid
	}
	// The bound is divided by the quantity instead of multiplied by it, so the guard can
	// never overflow itself.
	if unitCents > MaxCents/quantity {
		return 0, ErrInvalid
	}
	return unitCents * quantity, nil
}

// ValidPage admits only the page and page size of the frozen read contract, so every
// other value is refused before the database is touched.
func ValidPage(page, pageSize int) bool {
	return page >= 1 && page <= MaxPage &&
		(pageSize == 10 || pageSize == DefaultPageSize || pageSize == 50)
}

// ValidCatalogQuery admits the catalogue filter: one page of the frozen read contract (with 100
// beside the published 10/25/50), one of the two kinds when stated, a search and brand inside
// the bound of this domain, a catalogue decimal capacity and an L/R polarity, so nothing else
// becomes a SQL parameter.
func ValidCatalogQuery(q CatalogQuery) bool {
	if q.Page < 1 || q.Page > MaxPage {
		return false
	}
	if q.PageSize != 10 && q.PageSize != DefaultPageSize && q.PageSize != 50 &&
		q.PageSize != CatalogMaxPageSize {
		return false
	}
	if q.Kind != "" && q.Kind != catalog.BatteryKind && q.Kind != catalog.OtherKind {
		return false
	}
	if !boundedText(q.Search, 0, maxSearch) || !boundedText(q.Brand, 0, maxSearch) {
		return false
	}
	if q.Polarity != "" && q.Polarity != string(catalog.Left) && q.Polarity != string(catalog.Right) {
		return false
	}
	if q.Capacity != "" {
		if _, err := catalog.ParseDecimal(string(q.Capacity)); err != nil {
			return false
		}
	}
	return true
}

// ValidListQuery admits the history filter. An unknown state or an impossible quoted
// branch is refused here, so it never becomes a SQL parameter.
func ValidListQuery(q ListQuery) bool {
	if !ValidPage(q.Page, q.PageSize) || !boundedText(q.Search, 0, maxSearch) {
		return false
	}
	if q.Status != "" && !Status(q.Status).Valid() {
		return false
	}
	// The warehouse is never a quoted branch, so a filter that names it is refused instead
	// of answering an empty page.
	if q.QuotedBranchLocationID != 0 &&
		(q.QuotedBranchLocationID <= warehouseLocationID || q.QuotedBranchLocationID > maxBranchID) {
		return false
	}
	return true
}

// boundedText keeps a text inside the database's own character bounds.
func boundedText(text string, minimum, maximum int) bool {
	if !utf8.ValidString(text) || strings.ContainsRune(text, 0) {
		return false
	}
	length := utf8.RuneCountInString(text)
	return length >= minimum && length <= maximum
}

// proformaNumber renders the number the database allocates: PF-<origin>-<six digits>.
func proformaNumber(origin, sequence int64) string {
	if sequence < 1 || sequence > 999999 {
		return ""
	}
	digits := strconv.FormatInt(sequence, 10)
	return "PF-" + strconv.FormatInt(origin, 10) + "-" + strings.Repeat("0", 6-len(digits)) + digits
}

// itoa renders a non-negative integer without a float.
func itoa(value int64) string {
	if value < 0 {
		return "0"
	}
	return strconv.FormatInt(value, 10)
}
