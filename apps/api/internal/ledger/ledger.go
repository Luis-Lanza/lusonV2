// Package ledger is the warehouse administrator's consolidated and read-only ledger: one chronological
// list of what happens in every branch, filtered by branch, by kind and by time (S1-S3, S6, S7).
//
// This file states the whole contract -- the facts a line publishes, the closed vocabularies of the
// filter and the errors the read answers -- and holds no SQL at all. The read itself is store.go's, and
// it is the only place that knows a table.
package ledger

import (
	"errors"
	"time"

	"luson/api/internal/auth"
)

// The filter's own vocabulary of kinds (S7). It is the closed list a query admits and the token each
// source publishes, and it never widens by itself: a new kind of activity arrives with its own source
// and its own token (T3-T7). The purchase fund is the last one to arrive: it is a book of its own,
// never a row of the drawer's ledger, so its money is published under a token of its own instead of
// being restated as cash the branch never held.
const (
	KindSale       = "sale"
	KindPurchase   = "purchase"
	KindTransfer   = "transfer"
	KindSettlement = "settlement"
	KindCash       = "cash"
	KindAdjustment = "adjustment"
	KindEntry      = "stock_entry"
	KindFund       = "fund"
)

// The two classes the one list mixes and keeps distinguishable at a glance (S4): a document has a code,
// a state and may be cancelled; an entry has no code and carries a signed amount. A cancelled document
// is published as a document whose state says cancelled and never as a negative entry.
const (
	ClassDocument = "document"
	ClassEntry    = "entry"
)

// The time filter's modes (S7): the three calendar windows and the explicit range. Today is the default
// of the endpoint, and every window is half-open -- the instant it starts belongs to it and the one it
// ends at does not.
const (
	WindowToday     = "today"
	WindowYesterday = "yesterday"
	WindowWeek      = "week"
	WindowRange     = "range"
)

// The refusals of the read. They are the domain's own decisions and never a driver's: the store maps
// every unexpected answer to ErrUnavailable so no SQL detail can leak through a response.
var (
	// ErrUnavailable is a store this server cannot read: a nil store, a cancelled context or a shape
	// the read did not write.
	ErrUnavailable = errors.New("ledger store unavailable")
	// ErrForbidden is an actor that is not the warehouse administrator.
	ErrForbidden = errors.New("ledger read forbidden")
	// ErrUnknownBranch is a branch filter naming a location that does not exist.
	ErrUnknownBranch = errors.New("ledger branch unknown")
	// ErrInvalid is a query the contract refuses.
	ErrInvalid = errors.New("invalid ledger query")
)

// The single administering identity of the installation: account 1 at the warehouse, with its password
// already changed. The read states it as its own constants and checks it itself instead of trusting the
// handler that called it, so the rule answers twice (S9) and a second caller cannot reach the ledger by
// forgetting the gate.
const (
	administratorAccountID  = 1
	administratorLocationID = 1
)

// isAdministrator admits only the completed warehouse administrator.
func isAdministrator(actor auth.Identity) bool {
	return actor.AccountID == administratorAccountID &&
		actor.Location.ID == administratorLocationID && !actor.MustChangePassword
}

// Money is a canonical decimal amount, signed the way the view reads it: two decimals, never a binary
// float. Its JSON form is the string itself ("-1250.00"), exactly like every other money of this
// installation.
type Money string

// Quantity is the signed whole number of units a stock entry moved, stated as canonical text for the
// same reason money is: a number is never a binary float on the wire, and a reader can never confuse it
// with a money amount because it carries the unit it is counted in (T7).
type Quantity string

// The unit a quantity of stock is counted in. There is one today -- the whole unit of a variant -- and
// it is a closed token and never a translated word, so the screen is what names it in the branch's own
// language.
const UnitUnit = "unit"

// Branch is one branch of the installation. The warehouse is location 1 and is never a branch.
type Branch struct {
	ID   int64
	Name string
}

// Line is one fact of the ledger: the six things S3 allows and nothing else. There are no product lines,
// no purchase items, no movement reason and no transfer lifecycle here -- those belong to the document
// the line opens, which this vertical does not re-implement (S5).
type Line struct {
	// ID is the opaque handle of the line, stable per kind: "cash-123". Ids of different tables collide,
	// so the kind's prefix is part of the handle and a client never reads it as a global identity.
	ID string
	// At is the instant the fact happened. Time is the only ordering of the list (S3).
	At time.Time
	// Branch is where it happened, with the name the location reads today.
	Branch Branch
	// Kind is the filter's own token of the line: one of the Kind* constants.
	Kind string
	// Class is ClassDocument or ClassEntry (S4).
	Class string
	// Concept is what a reader understands of the line without opening it: the kind's word plus the
	// row's own description.
	Concept string
	// Author is the person the fact is signed by, resolved from the account at read time and never
	// stored on the row: a renamed account reads as its current name.
	Author string
	// Amount is the signed effect of a money entry, nil on a document and nil on a quantity entry.
	Amount *Money
	// Quantity is the signed whole units a stock entry moved, nil on a money entry and on a document:
	// a quantity is never published in the money field (T7).
	Quantity *Quantity
	// Unit is the unit Quantity is counted in (UnitUnit today), nil exactly when Quantity is nil.
	Unit *string
	// Code is the document's code, nil on an entry.
	Code *string
	// State is the document's state, nil on an entry.
	State *string
}

// Query is the already-validated filter of one read. The handler judges what a client sent and the store
// judges it again, so a second caller cannot widen a filter by skipping the transport's checks.
type Query struct {
	// Branch is the branch asked for, or nil for every live branch. The warehouse (location 1) is not a
	// branch: naming it is ErrInvalid, and naming a location that does not exist is ErrUnknownBranch.
	Branch *int64
	// Kind is one of the Kind* constants, or empty (or "all") for every kind.
	Kind string
	// From and Until are the half-open bounds of the window: From belongs to it, Until does not.
	From  time.Time
	Until time.Time
	// Page is 1..1_000_000 and PageSize is one of 10, 25 or 50, the frozen page sizes of every history
	// of this installation.
	Page     int
	PageSize int
}

// Page is one page of the ledger plus the total of the WHOLE filtered set, which is what makes the total
// independent of the page: an empty page beyond the last one still states how many lines the filter
// matched.
type Page struct {
	Lines []Line
	Total int64
	Page  int
	// PageSize is the size the read applied, echoed so a client never has to remember what it asked.
	PageSize int
	// Branch is the branch the query named, resolved from the locations table -- a retired branch
	// included, because a retired branch keeps its history readable (S10). It is nil when the query
	// names every branch.
	Branch *Branch
}
