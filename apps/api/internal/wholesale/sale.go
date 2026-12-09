package wholesale

import (
	"errors"
	"math"
	"sort"
	"strconv"
	"time"

	"luson/api/internal/catalog"
)

// The wholesale sale is the warehouse's own document (S1): it is issued to a record of the
// business book, its lines are quantities of a battery, and its money is the catalogue's
// wholesale amount copied at issue and frozen. It is never a branch sale, it carries no
// serial number and no warranty (S13), and neither it nor its collections touch a branch's
// cash, closing, fund, metrics or ledger (S12).
//
// The sale has no price field (S3): the request states a business, a quantity per line and
// what was collected on the spot, and nothing else. The price comes from wholesale_prices at
// insert and a later catalogue change never rewrites an issued document.
//
// Debt never blocks a sale and never falls due (S11): there is no credit limit, no due date,
// no ageing and no refusal for owing. A sale is refused only for a battery without a
// wholesale price (S4) or for the warehouse's stock (S8).
var (
	// ErrNotPriced is a battery that is not sellable wholesale because the warehouse set no
	// wholesale amount for it (S4). It is never sold at zero nor at a branch's price.
	ErrNotPriced = errors.New("the battery has no wholesale price")
	// ErrInsufficientStock is a line the warehouse cannot cover: the shelf would fall below
	// zero or below what it already reserved (S8). It is the cause the schema raises as LM045
	// and the product already publishes as insufficient_stock.
	ErrInsufficientStock = errors.New("the warehouse cannot cover the sale")
	// ErrSaleHasCollections is the cancellation refused by the v1 limit of S14/L7: the money
	// would have to leave a till this vertical does not have.
	ErrSaleHasCollections = errors.New("the sale has collections registered")
	// ErrSaleCancelled is a payment refused because the sale it names is cancelled: a
	// cancelled sale is no longer debt.
	ErrSaleCancelled = errors.New("the sale is cancelled")
)

// NotPriced is the refusal of a line whose battery carries no wholesale amount (S4). It
// names the variant, so the warehouse can point at the row it must price instead of guessing.
type NotPriced struct{ VariantID int64 }

func (e *NotPriced) Error() string {
	return "variant " + digits(e.VariantID) + " has no wholesale price"
}

// Unwrap keeps errors.Is(err, ErrNotPriced) true.
func (e *NotPriced) Unwrap() error { return ErrNotPriced }

// InsufficientStock is the refusal of a line the warehouse cannot cover (S8). It names the
// variant exactly as a branch sale names the one it cannot sell.
type InsufficientStock struct{ VariantID int64 }

func (e *InsufficientStock) Error() string {
	return "variant " + digits(e.VariantID) + " is not covered by the stock of the warehouse"
}

// Unwrap keeps errors.Is(err, ErrInsufficientStock) true.
func (e *InsufficientStock) Unwrap() error { return ErrInsufficientStock }

// RetiredBusiness is the refusal of a sale made to a business that left the registry (S6).
// It names the business, exactly as the branch price list names a retired branch.
type RetiredBusiness struct{ BusinessID int64 }

func (e *RetiredBusiness) Error() string {
	return "business " + digits(e.BusinessID) + " is retired"
}

// Unwrap keeps errors.Is(err, ErrInvalid) true: the client can act on it by choosing another
// business, and nothing is written.
func (e *RetiredBusiness) Unwrap() error { return ErrInvalid }

// Overpayment is a payment above the outstanding balance of the sale it names (S10). It
// carries the balance the database's own view reports, so the client states exactly what is
// left instead of only learning that the amount does not fit.
type Overpayment struct {
	SaleID  int64
	Balance Money
}

func (e *Overpayment) Error() string {
	return "sale " + digits(e.SaleID) + " only owes " + e.Balance.String()
}

// Unwrap keeps errors.Is(err, ErrInvalid) true.
func (e *Overpayment) Unwrap() error { return ErrInvalid }

// SaleHasCollections is the cancellation refused because the sale already has payments
// registered (S14, L7): refunding them needs a till this vertical does not have.
type SaleHasCollections struct{ SaleID int64 }

func (e *SaleHasCollections) Error() string {
	return "sale " + digits(e.SaleID) + " has collections registered"
}

// Unwrap keeps errors.Is(err, ErrSaleHasCollections) true.
func (e *SaleHasCollections) Unwrap() error { return ErrSaleHasCollections }

// CancelledSale is a payment refused because the sale it names was cancelled (S14): the
// document left the business's books and its debt is cancelled, so it is not collectable.
type CancelledSale struct{ SaleID int64 }

func (e *CancelledSale) Error() string {
	return "sale " + digits(e.SaleID) + " is cancelled"
}

// Unwrap keeps errors.Is(err, ErrSaleCancelled) true.
func (e *CancelledSale) Unwrap() error { return ErrSaleCancelled }

const (
	// MaxLines bounds one document: the widest sheet a warehouse clerk builds and prints.
	MaxLines = 100
	// MaxLineQuantity is the schema's own bound of one line's quantity.
	MaxLineQuantity = 1_000_000
	// MaxMotive is the bound of a cancellation's motive, the one a quote is voided with.
	MaxMotive = 200
	// maxCents is the whole range of numeric(12,2) in integer cents: the money never
	// approximates and never leaves the column's own type (S16).
	maxCents = int64(999_999_999_999)
)

// The three methods a collection states. A collection is one payment, so the vocabulary has
// no `mixed`: a settlement of several methods is the point of sale's, never a collection's.
const (
	MethodCash     = "cash"
	MethodCard     = "card"
	MethodTransfer = "transfer"
)

// ValidMethod admits the three methods of the product and nothing else.
func ValidMethod(method string) bool {
	switch method {
	case MethodCash, MethodCard, MethodTransfer:
		return true
	}
	return false
}

// SaleStatus is the state of the document. A sale is born issued and moves at most once, to
// cancelled, so a cancelled document is never a half-written one.
type SaleStatus string

const (
	SaleIssued    SaleStatus = "issued"
	SaleCancelled SaleStatus = "cancelled"
)

// SaleLineInput is one line of a sale being issued: a battery and how many of it. There is
// no price here on purpose (S3): the amount of the line is the catalogue's.
type SaleLineInput struct {
	VariantID int64
	Quantity  int64
}

// IssueInput is the whole document a caller states to issue a sale: the business of the
// registry, what was collected on the spot -- possibly the canonical zero -- and its lines.
type IssueInput struct {
	BusinessID       int64
	CollectedAtIssue Money
	Lines            []SaleLineInput
}

// CollectInput is one payment against one named sale: an amount and one method.
type CollectInput struct {
	Amount Money
	Method string
}

// SaleQuery is the read filter of the history: the frozen page and, optionally, one business.
// A zero business is every business.
type SaleQuery struct {
	BusinessID int64
	Page       int
	PageSize   int
}

// SaleLine is one persisted line: the battery the sale sold, the quantity and the money the
// line was issued with, frozen forever (S3).
type SaleLine struct {
	VariantID      int64
	CatalogEntryID int64
	Brand          string
	Model          string
	Capacity       catalog.Decimal
	Polarity       string
	Quantity       int64
	UnitPrice      Money
	Subtotal       Money
}

// Collection is one persisted payment against one sale. Its moment is the database's clock.
type Collection struct {
	ID                    int64
	SaleID                int64
	Amount                Money
	Method                string
	CollectedAt           time.Time
	RegisteredByAccountID int64
}

// Sale is the document: the number the database allocated, the business of the registry, the
// money the database derives (total, collected, balance), the issue fact, the cancellation
// fact when it has one, and the lines and payments of the detail.
type Sale struct {
	ID                  int64
	Number              string
	Business            Business
	Status              SaleStatus
	Total               Money
	CollectedAtIssue    Money
	Collected           Money
	Balance             Money
	IssuedAt            time.Time
	IssuedByAccountID   int64
	IssuedByDisplayName string
	CancelledAt         *time.Time
	CancellationMotive  string
	Lines               []SaleLine
	Collections         []Collection
}

// SaleSummary is one row of the history: the document's identity, its business, its money and
// its state, so a list states the account without carrying every line of every sale.
type SaleSummary struct {
	ID                 int64
	Number             string
	BusinessID         int64
	BusinessName       string
	Status             SaleStatus
	Total              Money
	Collected          Money
	Balance            Money
	IssuedAt           time.Time
	CancelledAt        *time.Time
	CancellationMotive string
}

// SalePage is one page of the history together with the total the filter answers.
type SalePage struct {
	Sales    []SaleSummary
	Page     int
	PageSize int
	Total    int64
}

// centsOfMoney reads canonical money as integer cents. A value that is not canonical
// two-decimal text is refused, so nothing is approximated.
func centsOfMoney(amount Money) (int64, bool) {
	text := amount.String()
	if text == "" {
		return 0, false
	}
	var value int64
	digitsSeen := 0
	fraction := false
	for index, ch := range text {
		switch {
		case ch == '.' && !fraction && index > 0:
			fraction = true
		case ch >= '0' && ch <= '9':
			if fraction {
				digitsSeen++
			}
			value = value*10 + int64(ch-'0')
		default:
			return 0, false
		}
	}
	if !fraction || digitsSeen != 2 {
		return 0, false
	}
	return value, true
}

// moneyOfCents renders integer cents as the canonical amount, refusing anything outside
// numeric(12,2). A line of a wholesale sale is money, so zero is refused: a battery is never
// sold at zero (S4).
func moneyOfCents(cents int64) (Money, error) {
	if cents < 1 || cents > maxCents {
		return "", ErrInvalid
	}
	fraction := cents % 100
	text := strconv.FormatInt(cents/100, 10) + "." +
		string([]byte{byte('0' + fraction/10), byte('0' + fraction%10)})
	amount, err := ParseMoney(text)
	if err != nil || string(amount) != text {
		return "", ErrInvalid
	}
	return amount, nil
}

// LineTotal is the exact subtotal of one line (S16): the frozen amount times a whole
// quantity, multiplied in integer cents so no binary float ever touches the money, and
// refused outside numeric(12,2) instead of rounding.
func LineTotal(unit Money, quantity int64) (Money, error) {
	if quantity < 1 || quantity > MaxLineQuantity {
		return "", ErrInvalid
	}
	cents, ok := centsOfMoney(unit)
	if !ok || cents > maxCents/quantity {
		return "", ErrInvalid
	}
	return moneyOfCents(cents * quantity)
}

// CanonicalIssue decides the whole document: the business is a record of the registry, the
// amount collected on the spot is canonical money -- the canonical zero included, because a
// sale may be owed in full (S10) -- and there is at least one line of a battery by the piece,
// each variant exactly once, each quantity whole and inside the column's bound (S13). There
// is no price to decide, so there is no price to validate (S3).
func CanonicalIssue(in IssueInput) (IssueInput, error) {
	if in.BusinessID < 1 {
		return IssueInput{}, ErrInvalid
	}
	collected, err := ParseMoney(string(in.CollectedAtIssue))
	if err != nil {
		return IssueInput{}, err
	}
	if len(in.Lines) < 1 || len(in.Lines) > MaxLines {
		return IssueInput{}, ErrInvalid
	}
	seen := make(map[int64]bool, len(in.Lines))
	lines := make([]SaleLineInput, 0, len(in.Lines))
	for _, line := range in.Lines {
		if line.VariantID < 1 || line.VariantID > math.MaxInt32 ||
			line.Quantity < 1 || line.Quantity > MaxLineQuantity {
			return IssueInput{}, ErrInvalid
		}
		if seen[line.VariantID] {
			return IssueInput{}, ErrInvalid
		}
		seen[line.VariantID] = true
		lines = append(lines, SaleLineInput{VariantID: line.VariantID, Quantity: line.Quantity})
	}
	return IssueInput{BusinessID: in.BusinessID, CollectedAtIssue: collected, Lines: lines}, nil
}

// CanonicalMotive admits the mandatory motive of a cancellation and returns the exact text
// that is persisted: trimmed, inside the bound a quote is voided with, real UTF-8 and never
// blank (S14).
func CanonicalMotive(motive string) (string, error) {
	return canonicalField(motive, 1, MaxMotive)
}

// CanonicalCollect decides one payment: an amount greater than zero, canonical to the cent,
// and one of the three methods the product names. `mixed` is not a collection (S10).
func CanonicalCollect(in CollectInput) (CollectInput, error) {
	amount, err := ParseMoney(string(in.Amount))
	if err != nil {
		return CollectInput{}, err
	}
	if amount == "0.00" {
		return CollectInput{}, ErrInvalid
	}
	if !ValidMethod(in.Method) {
		return CollectInput{}, ErrInvalid
	}
	return CollectInput{Amount: amount, Method: in.Method}, nil
}

// ValidSaleQuery admits the history's own filter: the frozen page, one of the three admitted
// page sizes and an optional business that is a positive identity when it is stated.
func ValidSaleQuery(q SaleQuery) bool {
	return q.BusinessID >= 0 && ValidPage(q.Page, q.PageSize)
}

// orderedLines is the document's lines in ascending variant order, which is the order the
// store writes them and the order the cancellation gives the stock back: two documents of the
// same warehouse therefore take the balance rows in the same order and never deadlock.
func orderedLines(lines []SaleLineInput) []SaleLineInput {
	ordered := append([]SaleLineInput(nil), lines...)
	sort.Slice(ordered, func(i, j int) bool { return ordered[i].VariantID < ordered[j].VariantID })
	return ordered
}
