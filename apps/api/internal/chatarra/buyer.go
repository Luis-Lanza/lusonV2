// Package chatarra owns the warehouse's scrap vertical: the registry of scrap buyers
// (compradores de chatarra) the warehouse sells to, and later the scrap sale and balance
// documents that name them. A buyer is a record with a mandatory name and an optional
// contact, created and edited by the warehouse administrator and never deleted: a sale
// keeps naming the buyer it was issued to even after its contact changes.
//
// Only the warehouse administrator is admitted, through the same predicate the rest of
// the warehouse surface already applies, and the authority always comes from the session
// and never from the request body.
package chatarra

import (
	"context"
	"errors"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/auth"
)

var (
	// ErrInvalid is a document, an identity or a filter this contract cannot admit.
	ErrInvalid = errors.New("invalid scrap buyer")
	// ErrForbidden is an identity that is not the warehouse administrator.
	ErrForbidden = errors.New("scrap buyer forbidden")
	// ErrNotFound is an unknown buyer.
	ErrNotFound = errors.New("scrap buyer not found")
	// ErrConflict is an operating refusal this contract cannot admit in its current state.
	ErrConflict = errors.New("scrap buyer conflict")
	// ErrUnavailable is a store or a persisted record this domain cannot publish.
	ErrUnavailable = errors.New("scrap buyer store unavailable")
)

const (
	// Only the warehouse account (id 1) assigned to location 1 administers the registry,
	// exactly like the rest of the warehouse surface.
	warehouseAccountID  = 1
	warehouseLocationID = 1
)

const (
	// minName, maxName and maxContact are the columns' own bounds restated here so an
	// inadmissible record never reaches the database. The name is mandatory and 1..120
	// characters after trimming; the contact is optional and 0..200 characters after
	// trimming.
	minName    = 1
	maxName    = 120
	maxContact = 200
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

// Buyer is one record of the registry: the allocated identity, the mandatory name and the
// optional contact the sale prints.
type Buyer struct {
	ID      int64
	Name    string
	Contact string
}

// CreateInput is one buyer creation: the whole editable document. The name is mandatory
// and the contact is optional, an absent one being the empty value.
type CreateInput struct {
	Name    string
	Contact string
}

// EditInput is one replacement of the buyer document. The name and the contact are the
// whole editable document; PUT replaces both, and an absent contact is the empty value.
type EditInput struct {
	Name    string
	Contact string
}

// BuyerQuery is the read filter of the registry: a literal search over the record's own
// text and the page of the frozen contract.
type BuyerQuery struct {
	Search   string
	Page     int
	PageSize int
}

// BuyerPage is one page of the registry together with the total of buyers the filter
// answers, so a truncated read stays visible.
type BuyerPage struct {
	Buyers   []Buyer
	Page     int
	PageSize int
	Total    int64
}

// CanonicalName admits a buyer name and returns the trimmed form the column holds. A name
// that is invalid UTF-8, that carries a NUL, or that is empty or longer than 120
// characters after trimming is refused, so no untrimmed or over-long name ever reaches
// the database.
func CanonicalName(value string) (string, error) {
	return canonicalField(value, minName, maxName)
}

// CanonicalContact admits the optional contact and returns the trimmed form the column
// holds. The empty contact is the absence of one.
func CanonicalContact(value string) (string, error) {
	return canonicalField(value, 0, maxContact)
}

// canonicalField is the one reader of the buyer fields: the text is valid UTF-8 and free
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

// CanonicalCreate decides the whole creation: the mandatory name and the optional contact.
func CanonicalCreate(in CreateInput) (CreateInput, error) {
	name, err := CanonicalName(in.Name)
	if err != nil {
		return CreateInput{}, err
	}
	contact, err := CanonicalContact(in.Contact)
	if err != nil {
		return CreateInput{}, err
	}
	return CreateInput{Name: name, Contact: contact}, nil
}

// CanonicalEdit decides the whole replacement: the mandatory name and the optional
// contact.
func CanonicalEdit(in EditInput) (EditInput, error) {
	name, err := CanonicalName(in.Name)
	if err != nil {
		return EditInput{}, err
	}
	contact, err := CanonicalContact(in.Contact)
	if err != nil {
		return EditInput{}, err
	}
	return EditInput{Name: name, Contact: contact}, nil
}

// ValidPage admits only the page and page size of the frozen read contract, so every
// other value is refused before the database is touched.
func ValidPage(page, pageSize int) bool {
	return page >= 1 && page <= MaxPage &&
		(pageSize == pageSizeSmall || pageSize == pageSizeMedium || pageSize == pageSizeLarge)
}

// ValidQuery admits the read filter: the frozen page, the three admitted page sizes and a
// search inside the database's own text bounds.
func ValidQuery(q BuyerQuery) bool {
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

// Store is the buyer registry. It holds the pool and rechecks the warehouse administrator
// authority inside every operation, so a caller outside the HTTP surface cannot read or
// write the registry either.
type Store struct {
	pool *pgxpool.Pool
}

func New(pool *pgxpool.Pool) *Store { return &Store{pool: pool} }

// Authorize applies the warehouse administrator gate and its provisioned-account binding,
// so the HTTP surface can refuse every other identity before any method, framing or body
// work.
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
// codes of migration 095 are the record's own rules (LX060 identity/origin, LX061 warehouse
// administrator admission), and the ordinary constraint codes are invalid documents.
func writeError(ctx context.Context, err error) error {
	if err == nil {
		return nil
	}
	if ctxErr := ctx.Err(); ctxErr != nil {
		return ctxErr
	}
	if pg := pgError(err); pg != nil {
		switch pg.Code {
		case "LX060", "23503", "23514", "22001", "22003", "22P02":
			return ErrInvalid
		case "LX061":
			return ErrForbidden
		case "LX062":
			return ErrConflict
		}
	}
	return ErrUnavailable
}
