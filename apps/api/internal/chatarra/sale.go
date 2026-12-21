package chatarra

import (
	"errors"
	"math"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// ErrRetryConflict is the reuse of one operation key with a different payload.
var ErrRetryConflict = errors.New("scrap sale retry conflict")

// ErrAlreadyCorrected is the refusal of a second counter-document of one sale, or of
// correcting a counter-document.
var ErrAlreadyCorrected = errors.New("scrap sale already corrected")

// InsufficientStock is the refusal of a sale line that exceeds the warehouse balance: the
// key is the material of scrap or the model of used batteries, and the numbers are the
// available balance and the requested quantity. The HTTP boundary publishes the key as
// insufficient_stock (S3, S11).
type InsufficientStock struct {
	Kind       string
	MaterialID int64
	Model      string
	Available  string
	Requested  string
}

func (e *InsufficientStock) Error() string {
	if e.Kind == "used" {
		return "the used sale of " + e.Model + " exceeds the warehouse balance " + e.Available
	}
	return "the scrap sale of material " + strconv.FormatInt(e.MaterialID, 10) +
		" exceeds the warehouse balance " + e.Available
}

const (
	// MaxSaleLines and MaxQuantity are the document bounds the schema checks say the same.
	MaxSaleLines        = 190
	MaxQuantity         = 1_000_000
	DefaultListPageSize = 25
	MaxMotive           = 500
	maxMaterialID       = math.MaxInt16
	maxCents            = int64(999_999_999_999)
	maxMilli            = int64(999_999_999_999)
)

var (
	moneyPattern        = regexp.MustCompile(`^(0|[1-9][0-9]{0,9})\.[0-9]{2}$`)
	moneyText           = regexp.MustCompile(`^-?(0|[1-9][0-9]{0,9})\.[0-9]{2}$`)
	weightPattern       = regexp.MustCompile(`^(0|[1-9][0-9]{0,8})(\.[0-9]{1,3})?$`)
	weightText          = regexp.MustCompile(`^-?(0|[1-9][0-9]{0,8})\.[0-9]{3}$`)
	modelPattern        = regexp.MustCompile(`^[A-Z0-9][A-Z0-9 .,_/-]{0,39}$`)
	operationKeyPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{16,128}$`)
)

// SaleScrapInput is one scrap line the client states: material, kilograms and price per kg.
type SaleScrapInput struct {
	MaterialID int64
	Kg         string
	PricePerKg string
}

// SaleUsedInput is one used line the client states: model, whole units and price per unit.
type SaleUsedInput struct {
	Model        string
	Units        int64
	PricePerUnit string
}

// SaleInput is one sale document creation: one buyer of the registry and one or more
// lines of either kind, under the idempotency key of the document.
type SaleInput struct {
	OperationKey string
	BuyerID      int64
	ScrapLines   []SaleScrapInput
	UsedLines    []SaleUsedInput
}

// SaleScrapLine is one persisted scrap line with the material name resolved for the read.
type SaleScrapLine struct {
	MaterialID int64
	Material   string
	Kg         string
	PricePerKg string
	Amount     string
}

// SaleUsedLine is one persisted used line: model, whole units, price and exact amount.
type SaleUsedLine struct {
	Model        string
	Units        int64
	PricePerUnit string
	Amount       string
}

// Sale is one persisted CH document: a sale or its negative counter-document. CorrectedBy
// is the counter-document that corrected this sale, if any.
type Sale struct {
	ID                int64
	Number            string
	BuyerID           int64
	BuyerName         string
	IssuedAt          time.Time
	IssuedByAccountID int64
	Total             string
	ReversesSaleID    *int64
	CorrectedBy       *int64
	Motive            string
	ScrapLines        []SaleScrapLine
	UsedLines         []SaleUsedLine
}

// SaleSummary is one row of the sales history, newest first.
type SaleSummary struct {
	ID             int64
	Number         string
	BuyerID        int64
	BuyerName      string
	IssuedAt       time.Time
	Total          string
	ReversesSaleID *int64
	CorrectedBy    *int64
}

// SaleQuery is one page request of the sales history.
type SaleQuery struct {
	Page     int
	PageSize int
}

// SalePage is one page of the sales history plus the total documents.
type SalePage struct {
	Page       int
	PageSize   int
	TotalSales int64
	Sales      []SaleSummary
}

// BalanceQuery is one page request of the balances read: a literal search over used model
// codes and the frozen page.
type BalanceQuery struct {
	Search   string
	Page     int
	PageSize int
}

// ScrapBalance is the warehouse scrap balance of one material: closed settlement
// deliveries, net sold and their difference.
type ScrapBalance struct {
	MaterialID int64
	Material   string
	Delivered  string
	Sold       string
	Available  string
}

// UsedBalance is the warehouse real used balance of one model with the five published
// terms, the sold term of this vertical and the available sum.
type UsedBalance struct {
	Model          string
	Delivered      string
	FactoryReturns string
	LoansReturned  string
	LoansGiven     string
	Sold           string
	Available      string
}

// BalancePage is the balances read: the four materials, one page of used models and the
// total used models matching the filter.
type BalancePage struct {
	Scrap     []ScrapBalance
	Used      []UsedBalance
	Page      int
	PageSize  int
	TotalUsed int64
}

// IngresoQuery is one page request of the closed-settlement ingresos history.
type IngresoQuery struct {
	Search   string
	Page     int
	PageSize int
}

// IngresoScrap is one scrap line of a closed settlement delivery.
type IngresoScrap struct {
	MaterialID int64
	Material   string
	Kg         string
}

// IngresoUsed is one used line of a closed settlement delivery, in whole units.
type IngresoUsed struct {
	Model string
	Units int64
}

// Ingreso is one closed settlement's material delivery: branch, closing, cut date and both
// line kinds.
type Ingreso struct {
	ClosingID        int64
	BranchLocationID int
	BranchName       string
	CutAt            time.Time
	ClosedAt         *time.Time
	Scrap            []IngresoScrap
	Used             []IngresoUsed
}

// IngresoPage is one page of the ingresos history plus the total matching settlements.
type IngresoPage struct {
	Page          int
	PageSize      int
	TotalIngresos int64
	Ingresos      []Ingreso
}

// canonicalSale is the canonical document used to persist and to compare on replay.
type canonicalSale struct {
	OperationKey string
	BuyerID      int64
	Total        string
	ScrapLines   []SaleScrapInput
	UsedLines    []SaleUsedInput
}

// ValidOperationKey reports whether an idempotency key has the database's own shape.
func ValidOperationKey(key string) bool { return operationKeyPattern.MatchString(key) }

// CanonicalSaleModel trims and upper-cases the battery model and refuses a value outside
// the key used_battery_stock() uses.
func CanonicalSaleModel(code string) (string, bool) {
	canonical := strings.ToUpper(strings.TrimSpace(code))
	if !modelPattern.MatchString(canonical) {
		return "", false
	}
	return canonical, true
}

// CanonicalMotive admits the mandatory motive of a counter-document: valid UTF-8, no NUL,
// trimmed to 1..500 characters.
func CanonicalMotive(text string) (string, bool) {
	if !utf8.ValidString(text) || strings.ContainsRune(text, 0) {
		return "", false
	}
	trimmed := strings.TrimSpace(text)
	if length := utf8.RuneCountInString(trimmed); length < 1 || length > MaxMotive {
		return "", false
	}
	return trimmed, true
}

// ParseMoney admits canonical two-decimal text above zero.
func ParseMoney(text string) (string, bool) {
	if !moneyPattern.MatchString(text) {
		return "", false
	}
	cents, ok := centsOf(text)
	if !ok || cents < 1 {
		return "", false
	}
	return text, true
}

// ParseWeight admits a positive weight and answers its canonical three-decimal form.
func ParseWeight(text string) (string, bool) {
	if !weightPattern.MatchString(text) {
		return "", false
	}
	whole, fraction, _ := strings.Cut(text, ".")
	for len(fraction) < 3 {
		fraction += "0"
	}
	canonical := whole + "." + fraction
	milli, ok := milliOf(canonical)
	if !ok || milli < 1 {
		return "", false
	}
	return canonical, true
}

func scaledOf(text string, scale int, negative bool) (int64, bool) {
	whole, fraction, ok := strings.Cut(text, ".")
	if !ok || len(fraction) != scale || len(whole) < 1 || len(whole) > 10 {
		return 0, false
	}
	var value int64
	for _, ch := range whole + fraction {
		if ch < '0' || ch > '9' {
			return 0, false
		}
		value = value*10 + int64(ch-'0')
	}
	if negative {
		value = -value
	}
	return value, true
}

func centsOf(text string) (int64, bool) {
	if !moneyText.MatchString(text) {
		return 0, false
	}
	return scaledOf(strings.TrimPrefix(text, "-"), 2, strings.HasPrefix(text, "-"))
}

func milliOf(text string) (int64, bool) {
	if !weightText.MatchString(text) {
		return 0, false
	}
	return scaledOf(strings.TrimPrefix(text, "-"), 3, strings.HasPrefix(text, "-"))
}

func moneyOfCents(cents int64) (string, bool) {
	if cents > maxCents || cents < -maxCents {
		return "", false
	}
	if cents == 0 {
		return "0.00", true
	}
	negative := cents < 0
	if negative {
		cents = -cents
	}
	text := strconv.FormatInt(cents/100, 10) + "." +
		string([]byte{byte('0' + (cents%100)/10), byte('0' + cents%10)})
	if negative {
		text = "-" + text
	}
	return text, true
}

func usedAmount(units int64, price string) (string, bool) {
	cents, ok := centsOf(price)
	if !ok || cents < 1 {
		return "", false
	}
	magnitude := units
	if magnitude < 0 {
		magnitude = -magnitude
	}
	if magnitude < 1 || magnitude > MaxQuantity {
		return "", false
	}
	if cents > maxCents/magnitude {
		return "", false
	}
	total := cents * magnitude
	if units < 0 {
		total = -total
	}
	return moneyOfCents(total)
}

func scrapAmount(kg, price string) (string, bool) {
	milli, ok := milliOf(kg)
	if !ok || milli == 0 {
		return "", false
	}
	cents, ok := centsOf(price)
	if !ok || cents < 1 {
		return "", false
	}
	magnitude := milli
	if magnitude < 0 {
		magnitude = -magnitude
	}
	if magnitude > maxMilli || cents > (maxCents*1000)/magnitude {
		return "", false
	}
	rounded := (magnitude*cents + 500) / 1000
	if milli < 0 {
		rounded = -rounded
	}
	return moneyOfCents(rounded)
}

// ValidateSale canonicalizes one sale document, derives its amounts and its exact total,
// and refuses duplicates or a document without lines before any database work.
func ValidateSale(in SaleInput) (canonicalSale, error) {
	if !ValidOperationKey(in.OperationKey) || in.BuyerID < 1 ||
		len(in.UsedLines) > MaxSaleLines || len(in.ScrapLines) > MaxSaleLines ||
		len(in.UsedLines)+len(in.ScrapLines) < 1 {
		return canonicalSale{}, ErrInvalid
	}
	var total int64
	used := make([]SaleUsedInput, 0, len(in.UsedLines))
	models := make(map[string]bool, len(in.UsedLines))
	for _, line := range in.UsedLines {
		model, ok := CanonicalSaleModel(line.Model)
		if !ok || models[model] || line.Units < 1 || line.Units > MaxQuantity {
			return canonicalSale{}, ErrInvalid
		}
		price, ok := ParseMoney(line.PricePerUnit)
		if !ok {
			return canonicalSale{}, ErrInvalid
		}
		amount, ok := usedAmount(line.Units, price)
		if !ok {
			return canonicalSale{}, ErrInvalid
		}
		cents, ok := centsOf(amount)
		if !ok || total > maxCents-cents {
			return canonicalSale{}, ErrInvalid
		}
		total += cents
		models[model] = true
		used = append(used, SaleUsedInput{Model: model, Units: line.Units, PricePerUnit: price})
	}
	scrap := make([]SaleScrapInput, 0, len(in.ScrapLines))
	materials := make(map[int64]bool, len(in.ScrapLines))
	for _, line := range in.ScrapLines {
		if line.MaterialID < 1 || line.MaterialID > maxMaterialID || materials[line.MaterialID] {
			return canonicalSale{}, ErrInvalid
		}
		kg, ok := ParseWeight(line.Kg)
		if !ok {
			return canonicalSale{}, ErrInvalid
		}
		price, ok := ParseMoney(line.PricePerKg)
		if !ok {
			return canonicalSale{}, ErrInvalid
		}
		amount, ok := scrapAmount(kg, price)
		if !ok {
			return canonicalSale{}, ErrInvalid
		}
		cents, ok := centsOf(amount)
		if !ok || total > maxCents-cents {
			return canonicalSale{}, ErrInvalid
		}
		total += cents
		materials[line.MaterialID] = true
		scrap = append(scrap, SaleScrapInput{MaterialID: line.MaterialID, Kg: kg, PricePerKg: price})
	}
	sort.Slice(used, func(i, j int) bool { return used[i].Model < used[j].Model })
	sort.Slice(scrap, func(i, j int) bool { return scrap[i].MaterialID < scrap[j].MaterialID })
	totalText, ok := moneyOfCents(total)
	if !ok || total < 1 {
		return canonicalSale{}, ErrInvalid
	}
	return canonicalSale{OperationKey: in.OperationKey, BuyerID: in.BuyerID, Total: totalText,
		ScrapLines: scrap, UsedLines: used}, nil
}

// ValidListQuery admits the frozen page of the new reads: 10, 25 or 50 and a search inside
// the database's text bounds.
func ValidListQuery(search string, page, pageSize int) bool {
	return ValidPage(page, pageSize) && utf8.ValidString(search) &&
		!strings.ContainsRune(search, 0) && utf8.RuneCountInString(search) <= MaxSearch
}
