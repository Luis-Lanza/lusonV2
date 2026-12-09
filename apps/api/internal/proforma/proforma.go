// Package proforma renders one quote (proforma/cotización) as a printed Carta sheet.
//
// The quote is a printable presentation of a document that was already persisted: every
// text and every amount arrives from the stored document and is drawn unchanged, so
// printing never recalculates a price, a subtotal or a total. Money crosses the package
// boundary as the canonical decimal string of the database ("85000.00", two decimals, no
// symbol) and leaves it in the presentation format chosen for the product ("Bs 85.000,00"):
// symbol, a space, thousands separated by a dot and decimals separated by a comma.
// Formatting works on integer cents, so no binary float ever touches an amount.
//
// The paper states what it is because a quote is easily mistaken for a sale: the header
// names it a quote with its own number series, and a stamp band under the header repeats on
// every page that this is a quotation, not a sale receipt and not a fiscal invoice, and that
// it reserves no stock. The expiry is printed as a fact of its own, because a quote without
// a visible expiry means nothing once the price list changes. Nothing was charged, so the
// sheet has no payment block at all: its only closing figure is the quoted total, and the
// footer states that the prices are frozen, that a new quote is needed after the expiry and
// that the goods are not reserved.
//
// The package owns its own input types on purpose: it imports neither the domain store nor
// the HTTP layer, so the document can be rendered from any source that can fill Document.
// Text is sanitized (control characters are removed) and translated to cp1252, so accents
// render with the core font and arbitrary text cannot break the PDF structure.
//
// Compression is deliberately disabled (SetCompression(false)): a quote is small (190 lines
// stay under a few hundred kilobytes) and an uncompressed document stays greppable and
// structurally testable, which is what the tests of this package assert on.
package proforma

import (
	"errors"
	"time"

	"luson/api/internal/paper"
)

// ErrInvalidDocument rejects a document that cannot be rendered faithfully. It is the only
// error Render returns: transport and library failures are reported wrapped with their own
// context.
var ErrInvalidDocument = errors.New("invalid quote document")

// Money is a canonical amount with exactly two decimals, e.g. "85000.00". It is the
// representation the database stores (numeric(12,2)) and the HTTP contract speaks; it is
// never a float and never carries a currency symbol or a thousands separator.
type Money string

// Text is the presentation text of the amount, e.g. "Bs 85.000,00". It fails on a value
// that is not a canonical amount, so a broken amount is never drawn.
func (m Money) Text() (string, error) {
	cents, err := parseCents(m)
	if err != nil {
		return "", err
	}
	return "Bs " + formatCents(cents), nil
}

// Customer is the client the quote is issued to (S6). Phone and Document may be empty: a
// client who gave only a name prints an empty value, never a zero.
type Customer struct {
	Name     string
	Phone    string
	Document string
}

// LineKind is the kind of the quoted product, in the words the paper prints under the
// product name (S10). Both a battery and any other sellable product are quoted, and the
// kind is the only difference the paper shows.
type LineKind string

const (
	// BatteryLine is a quoted battery.
	BatteryLine LineKind = "Batería"
	// OtherLine is any other quoted product of the branch.
	OtherLine LineKind = "Otro producto"
)

// Line is one quoted row: how many units, the product as the catalogue names it, its kind,
// its detail ("35 Ah · L", "Envase 1 L") and the amounts frozen when the quote was issued.
// UnitPrice and Subtotal are the persisted amounts, printed as they were stored, so the
// rows add up to the document total.
type Line struct {
	Quantity    int
	ProductName string
	Kind        LineKind
	Detail      string
	UnitPrice   Money
	Subtotal    Money
}

// Document is one quote: the header the branch issued, its frozen lines and the quoted
// total. Number is the quote number of the branch series ("PF-2-000012"), which is never a
// sale number (S13). IssuedAt and ValidUntil are rendered in their own location (date, and
// date and time), so the caller passes them already expressed in the time zone the document
// must show. Total is the stored total of the document, not a sum computed here.
//
// BranchName is the branch that quotes and the only data a branch has: this system stores no
// address and no phone of one (S9). UserName is the display name of the account that issued
// the quote, or empty when that account no longer exists: an absent user is a line the paper
// does not draw, never an invented name.
type Document struct {
	Number     string
	BranchName string
	UserName   string
	IssuedAt   time.Time
	ValidUntil time.Time
	Customer   Customer
	Lines      []Line
	Total      Money
}

const (
	// The page of S1 and the geometry of the sheet come from the shared paper, so the quote is
	// the same Carta sheet as the other three documents.
	pageHeightMM = paper.HeightMM
	marginLeft   = paper.MarginMM
	marginRight  = paper.MarginMM
	// marginTop leaves room for the header and the stamp band, which are drawn on every page
	// by the fpdf header function, and starts the body of the first page below them.
	marginTop    = 39.0
	marginBottom = 16.0
	contentWidth = paper.ContentWidthMM

	lineHeight = 4.6
	// tableRowHeight is the height of one quoted row: the product name and, under it, the
	// kind. A row is written in one block, so it is never split across pages.
	tableRowHeight = 5.4

	// maxLines is the number of rows one quote admits. Beyond it the sheet would need more
	// pages than a quote is worth; the document is refused instead of truncated.
	maxLines = 190

	dateTimeLayout = "02/01/2006 · 15:04"
	dateLayout     = "02/01/2006"
)

// stampLegend says what the paper is, in the words of S12, on every page.
const stampLegend = "No es comprobante de venta ni factura fiscal"
