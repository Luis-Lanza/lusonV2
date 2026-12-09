// Package wholesale owns the warehouse's customer book: the businesses the warehouse
// sells to wholesale, each with a name, a phone, a document and an address, and each
// with the balance its own sales leave open.
//
// A business is created, edited and retired, and it is never deleted: the schema
// refuses a DELETE and a TRUNCATE, and this package offers no path to one. Retirement is
// the only way a business leaves the active list, it is a fact with who and when, and a
// retired business keeps its record readable forever. Retirement is refused while the
// business's balance is not zero, because retiring it would leave its debt with no door
// to be collected through; the refusal names the identity and the balance a client can
// act on.
//
// The balance is never recomputed here: it is read from the database's own view
// (business_balances), which sums the balance of the business's non-cancelled sales, so
// a screen and a refusal can never disagree. Money is a canonical decimal string with
// exactly two decimals and is never a binary float; the canonical zero is an amount of
// this vertical, because a settled account is a state.
//
// Only the warehouse administrator is admitted, through the same predicate the rest of
// the warehouse surface already applies, and the authority always comes from the session
// and never from the body.
package wholesale

import (
	"context"
	"errors"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/auth"
)

var (
	// ErrInvalid is a document, an identity or a filter this contract cannot admit.
	ErrInvalid = errors.New("invalid business")
	// ErrForbidden is an identity that is not the warehouse administrator.
	ErrForbidden = errors.New("business forbidden")
	// ErrNotFound is an unknown business, or an edit of a retired one.
	ErrNotFound = errors.New("business not found")
	// ErrConflict is an operating refusal: a retirement taken twice, or a state the
	// business no longer admits.
	ErrConflict = errors.New("business conflict")
	// ErrUnavailable is a store or a persisted record this domain cannot publish.
	ErrUnavailable = errors.New("business store unavailable")
)

// OutstandingBalance is the refusal of the retirement of a business that still owes
// money: the identity of the business and the balance the database's own view reports
// for it. The pair travels on the wire, so a client states exactly what it must settle
// before retiring the record. It is an invalid request of the same family as the other
// refusals of this contract, so every caller that already understands ErrInvalid keeps
// working.
type OutstandingBalance struct {
	BusinessID int64
	Balance    Money
}

func (e *OutstandingBalance) Error() string {
	return "business " + digits(e.BusinessID) + " cannot be retired: outstanding balance " +
		e.Balance.String()
}

// Unwrap keeps errors.Is(err, ErrInvalid) true for a refusal by balance.
func (e *OutstandingBalance) Unwrap() error { return ErrInvalid }

const (
	// Only the warehouse account (id 1) assigned to location 1 administers the book,
	// exactly like the rest of the warehouse surface.
	warehouseAccountID  = 1
	warehouseLocationID = 1
)

const (
	// The bounds are the columns' own, restated here so an inadmissible record never
	// reaches the database: the name is mandatory and 1..120 characters, the phone and
	// the document 0..40 and the address 0..200.
	maxName     = 120
	maxPhone    = 40
	maxDocument = 40
	maxAddress  = 200
)

// MaxPage, DefaultPageSize and MaxSearch are the frozen read bounds of this contract,
// checked before any statement.
const (
	MaxPage         = 1_000_000
	DefaultPageSize = 10
	MaxSearch       = 128
)

// The admitted page sizes of the frozen read contract.
const (
	pageSizeSmall  = 10
	pageSizeMedium = 25
	pageSizeLarge  = 50
)

// Money is a canonical amount with exactly two decimals, e.g. "0.00" or "96000.00". It
// is a decimal string end to end: the database column is numeric(12,2) and no binary
// float ever touches a balance. The canonical zero is admitted, because a settled
// account is a state of this vertical and not the absence of one.
type Money string

// moneyPattern admits at most ten integral digits, which is the whole range of
// numeric(12,2), and at most two decimals so an over-precision amount never reaches the
// database.
var moneyPattern = regexp.MustCompile(`^(0|[1-9][0-9]{0,9})(\.[0-9]{1,2})?$`)

// ParseMoney admits a non-negative amount and returns its canonical two-decimal form. A
// negative, signed, padded, fractional-beyond-two or non-numeric amount is rejected: the
// exact decimal text is the contract, not an approximation of it.
func ParseMoney(text string) (Money, error) {
	if !moneyPattern.MatchString(text) {
		return "", ErrInvalid
	}
	whole, fraction, _ := strings.Cut(text, ".")
	if fraction == "" {
		fraction = "00"
	}
	for len(fraction) < 2 {
		fraction += "0"
	}
	return Money(whole + "." + fraction), nil
}

// String renders the canonical amount. A value that is not already canonical two-decimal
// text renders as the empty string, which no record validator admits.
func (m Money) String() string {
	canonical, err := ParseMoney(string(m))
	if err != nil || canonical != m {
		return ""
	}
	return string(canonical)
}

// digits renders a non-negative integer without a float.
func digits(value int64) string {
	if value <= 0 {
		return "0"
	}
	var buffer [20]byte
	index := len(buffer)
	for value > 0 {
		index--
		buffer[index] = byte('0' + value%10)
		value /= 10
	}
	return string(buffer[index:])
}

// Business is one record of the book: the allocated identity, the four fields the
// operator maintains, the retirement fact and the balance the database's view reports.
// A retired business keeps every field it had and states when and by whom it left the
// active list; it is never deleted.
type Business struct {
	ID        int64
	Name      string
	Phone     string
	Document  string
	Address   string
	Retired   bool
	RetiredAt time.Time
	Balance   Money
}

// CreateInput is one business creation: the whole record. The name is mandatory and the
// other three fields are optional, an absent one being the empty value.
type CreateInput struct {
	Name     string
	Phone    string
	Document string
	Address  string
}

// EditInput is one replacement of the fields an edit states. A nil field is untouched,
// never cleared: an optional field is cleared by stating the empty value, exactly as it
// is created.
type EditInput struct {
	Name     *string
	Phone    *string
	Document *string
	Address  *string
}

// BusinessQuery is the read filter of the book: a literal search over the record's own
// text and the page of the frozen contract.
type BusinessQuery struct {
	Search   string
	Page     int
	PageSize int
}

// BusinessPage is one page of the book together with the total of businesses the filter
// answers, so a truncated read stays visible.
type BusinessPage struct {
	Businesses []Business
	Page       int
	PageSize   int
	Total      int64
}

// CanonicalName admits a business name and returns the trimmed form the column holds. A
// name that is invalid UTF-8, that carries a NUL, or that is empty or longer than 120
// characters after trimming is refused, so no untrimmed or over-long name ever reaches
// the database.
func CanonicalName(value string) (string, error) {
	return canonicalField(value, 1, maxName)
}

// CanonicalPhone admits the optional phone number and returns the trimmed form the
// column holds. The empty phone is the absence of one.
func CanonicalPhone(value string) (string, error) {
	return canonicalField(value, 0, maxPhone)
}

// CanonicalDocument admits the optional document and returns the trimmed form the column
// holds. The empty document is the absence of one.
func CanonicalDocument(value string) (string, error) {
	return canonicalField(value, 0, maxDocument)
}

// CanonicalAddress admits the optional address and returns the trimmed form the column
// holds. The empty address is the absence of one.
func CanonicalAddress(value string) (string, error) {
	return canonicalField(value, 0, maxAddress)
}

// canonicalField is the one reader of the four fields: the text is valid UTF-8 and free
// of a NUL, it is stored trimmed because the column refuses an untrimmed value, and its
// length is counted in characters like the column's own check.
func canonicalField(value string, minimum, maximum int) (string, error) {
	if !utf8.ValidString(value) || strings.ContainsRune(value, 0) {
		return "", ErrInvalid
	}
	text := strings.TrimSpace(value)
	if length := utf8.RuneCountInString(text); length < minimum || length > maximum {
		return "", ErrInvalid
	}
	return text, nil
}

// CanonicalCreate decides the whole creation: the mandatory name and the three optional
// fields, each in its own bound.
func CanonicalCreate(in CreateInput) (CreateInput, error) {
	name, err := CanonicalName(in.Name)
	if err != nil {
		return CreateInput{}, err
	}
	phone, err := CanonicalPhone(in.Phone)
	if err != nil {
		return CreateInput{}, err
	}
	document, err := CanonicalDocument(in.Document)
	if err != nil {
		return CreateInput{}, err
	}
	address, err := CanonicalAddress(in.Address)
	if err != nil {
		return CreateInput{}, err
	}
	return CreateInput{Name: name, Phone: phone, Document: document, Address: address}, nil
}

// CanonicalEdit decides the fields an edit states, and only those: an absent field is
// untouched and an edit that states nothing is refused, because it is not a document.
func CanonicalEdit(in EditInput) (EditInput, error) {
	if in.Name == nil && in.Phone == nil && in.Document == nil && in.Address == nil {
		return EditInput{}, ErrInvalid
	}
	var out EditInput
	if in.Name != nil {
		value, err := CanonicalName(*in.Name)
		if err != nil {
			return EditInput{}, err
		}
		out.Name = &value
	}
	if in.Phone != nil {
		value, err := CanonicalPhone(*in.Phone)
		if err != nil {
			return EditInput{}, err
		}
		out.Phone = &value
	}
	if in.Document != nil {
		value, err := CanonicalDocument(*in.Document)
		if err != nil {
			return EditInput{}, err
		}
		out.Document = &value
	}
	if in.Address != nil {
		value, err := CanonicalAddress(*in.Address)
		if err != nil {
			return EditInput{}, err
		}
		out.Address = &value
	}
	return out, nil
}

// ValidPage admits only the page and page size of the frozen read contract, so every
// other value is refused before the database is touched.
func ValidPage(page, pageSize int) bool {
	return page >= 1 && page <= MaxPage &&
		(pageSize == pageSizeSmall || pageSize == pageSizeMedium || pageSize == pageSizeLarge)
}

// ValidQuery admits the read filter: the frozen page, the three admitted page sizes and a
// search inside the database's own text bounds.
func ValidQuery(q BusinessQuery) bool {
	return ValidPage(q.Page, q.PageSize) && utf8.ValidString(q.Search) &&
		!strings.ContainsRune(q.Search, 0) && utf8.RuneCountInString(q.Search) <= MaxSearch
}

// WarehouseAdmin admits only the completed warehouse administrator identity: account 1
// assigned to location 1 with no pending password change. It is the predicate every other
// warehouse surface already applies, restated here exactly as those packages do.
func WarehouseAdmin(actor auth.Identity) bool {
	return actor.AccountID == warehouseAccountID && actor.Location.ID == warehouseLocationID &&
		!actor.MustChangePassword
}

// Store is the business book. It holds the pool and rechecks the warehouse administrator
// authority inside every operation, so a caller outside the HTTP surface cannot read or
// write the book either.
type Store struct {
	pool *pgxpool.Pool
}

func New(pool *pgxpool.Pool) *Store { return &Store{pool: pool} }

// Authorize applies the warehouse administrator gate and its provisioned-account
// binding, so the HTTP surface can refuse every other identity before any method, framing
// or body work.
func (s *Store) Authorize(ctx context.Context, actor auth.Identity) error {
	if ctx == nil || s == nil || s.pool == nil {
		return ErrUnavailable
	}
	if !WarehouseAdmin(actor) {
		return ErrForbidden
	}
	return checkAssignment(ctx, s.pool, actor)
}

type querier interface {
	QueryRow(context.Context, string, ...any) pgx.Row
	Query(context.Context, string, ...any) (pgx.Rows, error)
}

// checkAssignment reuses the provisioned-account binding of the rest of the warehouse
// surface: a positive location id alone is not evidence that this account is assigned to
// it.
func checkAssignment(ctx context.Context, q querier, actor auth.Identity) error {
	var provisioned bool
	if err := q.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM auth_accounts WHERE id=$1 AND location_id=$2)",
		int64(actor.AccountID), int64(actor.Location.ID)).Scan(&provisioned); err != nil {
		return fail(ctx)
	}
	if !provisioned {
		return ErrForbidden
	}
	return nil
}

// fail retains cancellation semantics but never driver/config/SQL details.
func fail(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	return ErrUnavailable
}

// pgError is the database's own decision, which is the only refusal this store trusts.
func pgError(err error) *pgconn.PgError {
	var pg *pgconn.PgError
	if errors.As(err, &pg) {
		return pg
	}
	return nil
}

// writeError publishes the database's own refusal of a creation or an edit. The guard
// codes of migration 089 are the record's own rules: LM011 (a business keeps its identity
// and its origin) and LM013 (retiring states nothing but the retirement) are documents
// this contract could not have produced, and LM012 (a retired business keeps its record)
// is a state the store answers before the statement runs.
func writeError(ctx context.Context, err error) error {
	if err == nil {
		return nil
	}
	if ctxErr := ctx.Err(); ctxErr != nil {
		return ctxErr
	}
	if pg := pgError(err); pg != nil {
		switch pg.Code {
		case "LM011", "LM013", "23503", "23514", "22001", "22003", "22P02":
			return ErrInvalid
		case "LM012":
			return ErrConflict
		}
	}
	return ErrUnavailable
}

// retirementError publishes the database's own refusal of a retirement: the balance guard
// of migration 089 (LM015) and the record guard (LM012) are the two rules a retirement
// can reach. Both are answered from the view before the statement runs, so a guard that
// fires here is a state the business row lock could not order and the conflict is the
// fail-closed answer.
func retirementError(ctx context.Context, err error) error {
	if err == nil {
		return nil
	}
	if ctxErr := ctx.Err(); ctxErr != nil {
		return ctxErr
	}
	if pg := pgError(err); pg != nil {
		switch pg.Code {
		case "LM012", "LM015":
			return ErrConflict
		case "23503", "23514", "22001", "22003", "22P02":
			return ErrInvalid
		}
	}
	return ErrUnavailable
}
