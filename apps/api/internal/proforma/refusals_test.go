package proforma_test

import (
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"luson/api/internal/proforma"
)

// refused asserts that the renderer refuses one document instead of printing a broken
// sheet: the error is the sentinel of the package and no bytes come back with it.
func refused(t *testing.T, doc proforma.Document) {
	t.Helper()
	data, err := proforma.Render(doc)
	if err == nil {
		t.Fatalf("Render accepted a document it cannot print and returned %d bytes", len(data))
	}
	if !errors.Is(err, proforma.ErrInvalidDocument) {
		t.Fatalf("Render returned %v, want an error wrapping ErrInvalidDocument", err)
	}
	if len(data) != 0 {
		t.Fatalf("Render returned %d bytes together with the error", len(data))
	}
}

// Refusal 1: a quote without lines states nothing, so it is refused.
func TestRenderRefusesZeroLines(t *testing.T) {
	doc := smallDocument()
	doc.Lines = nil
	refused(t, doc)

	empty := smallDocument()
	empty.Lines = []proforma.Line{}
	refused(t, empty)
}

// Refusal 2: a quote of more than 190 lines is refused rather than truncated or printed
// without its closing block; 190 lines still render.
func TestRenderRefusesMoreThan190Lines(t *testing.T) {
	doc := smallDocument()
	doc.Lines = longDocument(191).Lines
	doc.Total = longDocument(191).Total
	refused(t, doc)

	accepted := longDocument(190)
	data := renderOK(t, accepted)
	text := drawn(data)
	for i := 1; i <= 190; i++ {
		if !strings.Contains(text, fmt.Sprintf("PRODUCTO-%03d", i)) {
			t.Fatalf("a quote of 190 lines lost the row %d", i)
		}
	}
}

// Refusal 3: the number names the document, so an empty or blank one is refused (S13).
func TestRenderRefusesEmptyNumber(t *testing.T) {
	for _, number := range []string{"", " ", "   "} {
		doc := smallDocument()
		doc.Number = number
		refused(t, doc)
	}
}

// Refusal 4: the branch that quotes is part of the paper, so a blank one is refused.
func TestRenderRefusesBlankBranchName(t *testing.T) {
	for _, branch := range []string{"", " ", "\t"} {
		doc := smallDocument()
		doc.BranchName = branch
		refused(t, doc)
	}
}

// Refusal 5: a quote is issued to a named client (S6), so a blank name is refused.
func TestRenderRefusesBlankCustomerName(t *testing.T) {
	for _, name := range []string{"", " ", "\n"} {
		doc := smallDocument()
		doc.Customer.Name = name
		refused(t, doc)
	}
}

// Refusal 6: there is no quantity below one in a quote.
func TestRenderRefusesQuantityBelowOne(t *testing.T) {
	for _, quantity := range []int{0, -1, -100} {
		doc := smallDocument()
		doc.Lines = []proforma.Line{doc.Lines[0]}
		doc.Lines[0].Quantity = quantity
		doc.Total = doc.Lines[0].Subtotal
		refused(t, doc)
	}
}

// Refusal 7: a quoted price is positive, because zero is not a quote.
func TestRenderRefusesNonPositivePrice(t *testing.T) {
	doc := smallDocument()
	doc.Lines = []proforma.Line{doc.Lines[0]}
	doc.Lines[0].Quantity = 1
	doc.Lines[0].UnitPrice = "0.00"
	doc.Lines[0].Subtotal = "0.00"
	doc.Total = "0.00"
	refused(t, doc)
}

// Refusal 8: a subtotal that is not price times quantity is a broken amount, so it is
// refused instead of printed beside its own lines.
func TestRenderRefusesSubtotalThatDoesNotMatch(t *testing.T) {
	doc := smallDocument()
	doc.Lines = []proforma.Line{doc.Lines[0]}
	doc.Lines[0].Quantity = 3
	doc.Lines[0].UnitPrice = "96000.00"
	doc.Lines[0].Subtotal = "288000.01"
	doc.Total = "288000.01"
	refused(t, doc)

	// The canonical amounts the document accepts: a subtotal that is exactly the product of
	// the price and the quantity.
	doc.Lines[0].Subtotal = "288000.00"
	doc.Total = "288000.00"
	if _, err := proforma.Render(doc); err != nil {
		t.Fatalf("Render refused a correct subtotal: %v", err)
	}
}

// Refusal 9: the expiry is the load-bearing fact of a quote, so a document that expires
// before -- or at -- the instant it was issued is refused (S9).
func TestRenderRefusesExpiryNotAfterIssue(t *testing.T) {
	sameInstant := smallDocument()
	sameInstant.ValidUntil = issuedAt
	refused(t, sameInstant)

	before := smallDocument()
	before.ValidUntil = issuedAt.Add(-time.Hour)
	refused(t, before)

	withoutDate := smallDocument()
	withoutDate.ValidUntil = time.Time{}
	refused(t, withoutDate)
}

// TestRenderRefusesWhatItCannotPrintFaithfully covers the values the paper cannot state
// without lying about the persisted document: no issue instant, a product without a name, a
// kind that is not one of the two words of the catalogue, and money outside the canonical
// form of the database.
func TestRenderRefusesWhatItCannotPrintFaithfully(t *testing.T) {
	undated := smallDocument()
	undated.IssuedAt = time.Time{}
	refused(t, undated)

	unnamed := smallDocument()
	unnamed.Lines = []proforma.Line{smallDocument().Lines[0]}
	unnamed.Lines[0].ProductName = " "
	refused(t, unnamed)

	unknownKind := smallDocument()
	unknownKind.Lines = []proforma.Line{smallDocument().Lines[0]}
	unknownKind.Lines[0].Kind = proforma.LineKind("battery")
	refused(t, unknownKind)

	unformattedPrice := smallDocument()
	unformattedPrice.Lines = []proforma.Line{smallDocument().Lines[0]}
	unformattedPrice.Lines[0].UnitPrice = "96.000,00"
	refused(t, unformattedPrice)

	unformattedTotal := smallDocument()
	unformattedTotal.Total = "336000"
	refused(t, unformattedTotal)
}
