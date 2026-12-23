package wholesale_test

import (
	"errors"
	"strings"
	"testing"

	"luson/api/internal/wholesale"
)

// TestSaleIssueDocument pins the document a wholesale sale is issued with (S1, S3, S6,
// S10, S13): the header names a registered business and states what was collected on the
// spot, and every line is a variant with a quantity. There is no price field anywhere in
// the input, because the price of a line is the catalogue's (S3): the shape of the input is
// the rule, so a compiled sale can never carry one.
func TestSaleIssueDocument(t *testing.T) {
	canonical, err := wholesale.CanonicalIssue(wholesale.IssueInput{
		BusinessID:       3,
		CollectedAtIssue: "0",
		Lines: []wholesale.SaleLineInput{
			{VariantID: 2, Quantity: 3},
			{VariantID: 1, Quantity: 1},
		},
	})
	if err != nil {
		t.Fatalf("a complete document must be admitted: %v", err)
	}
	if canonical.BusinessID != 3 || canonical.CollectedAtIssue != "0.00" ||
		len(canonical.Lines) != 2 || canonical.Lines[0].VariantID != 2 ||
		canonical.Lines[0].Quantity != 3 || canonical.Lines[1].VariantID != 1 {
		t.Fatalf("the canonical document does not match the contract: %+v", canonical)
	}
	// The amount collected on the spot may be the canonical zero, and a whole amount is
	// canonicalized to its two decimals.
	for text, want := range map[string]string{"0": "0.00", "0.00": "0.00", "10000": "10000.00",
		"10000.5": "10000.50"} {
		got, err := wholesale.CanonicalIssue(wholesale.IssueInput{BusinessID: 1,
			CollectedAtIssue: wholesale.Money(text),
			Lines:            []wholesale.SaleLineInput{{VariantID: 1, Quantity: 1}}})
		if err != nil || string(got.CollectedAtIssue) != want {
			t.Fatalf("collected %q must canonicalize to %q, got %q (%v)", text, want,
				got.CollectedAtIssue, err)
		}
	}
	// The bounds of the schema restated before the database has to: the business is a
	// record, the document carries 1..100 lines of a battery by the piece, and a battery
	// is counted in whole units.
	tooManyLines := make([]wholesale.SaleLineInput, wholesale.MaxLines+1)
	for i := range tooManyLines {
		tooManyLines[i] = wholesale.SaleLineInput{VariantID: int64(i + 1), Quantity: 1}
	}
	valid := []wholesale.SaleLineInput{{VariantID: 1, Quantity: 1}}
	for name, in := range map[string]wholesale.IssueInput{
		"no_business":       {CollectedAtIssue: "0.00", Lines: valid},
		"negative_business": {BusinessID: -1, CollectedAtIssue: "0.00", Lines: valid},
		"no_lines":          {BusinessID: 1, CollectedAtIssue: "0.00"},
		"empty_lines":       {BusinessID: 1, CollectedAtIssue: "0.00", Lines: []wholesale.SaleLineInput{}},
		"too_many_lines":    {BusinessID: 1, CollectedAtIssue: "0.00", Lines: tooManyLines},
		"zero_variant": {BusinessID: 1, CollectedAtIssue: "0.00",
			Lines: []wholesale.SaleLineInput{{VariantID: 0, Quantity: 1}}},
		"negative_variant": {BusinessID: 1, CollectedAtIssue: "0.00",
			Lines: []wholesale.SaleLineInput{{VariantID: -1, Quantity: 1}}},
		"variant_beyond_integer": {BusinessID: 1, CollectedAtIssue: "0.00",
			Lines: []wholesale.SaleLineInput{{VariantID: 2147483648, Quantity: 1}}},
		"zero_quantity": {BusinessID: 1, CollectedAtIssue: "0.00",
			Lines: []wholesale.SaleLineInput{{VariantID: 1, Quantity: 0}}},
		"negative_quantity": {BusinessID: 1, CollectedAtIssue: "0.00",
			Lines: []wholesale.SaleLineInput{{VariantID: 1, Quantity: -2}}},
		"quantity_beyond_bound": {BusinessID: 1, CollectedAtIssue: "0.00",
			Lines: []wholesale.SaleLineInput{{VariantID: 1, Quantity: wholesale.MaxLineQuantity + 1}}},
		"duplicate_variant": {BusinessID: 1, CollectedAtIssue: "0.00",
			Lines: []wholesale.SaleLineInput{{VariantID: 1, Quantity: 1}, {VariantID: 1, Quantity: 2}}},
		"collected_negative":   {BusinessID: 1, CollectedAtIssue: "-1.00", Lines: valid},
		"collected_precision":  {BusinessID: 1, CollectedAtIssue: "0.001", Lines: valid},
		"collected_not_money":  {BusinessID: 1, CollectedAtIssue: "1e3", Lines: valid},
		"collected_empty":      {BusinessID: 1, CollectedAtIssue: "", Lines: valid},
		"collected_padded":     {BusinessID: 1, CollectedAtIssue: "01.00", Lines: valid},
		"collected_over_range": {BusinessID: 1, CollectedAtIssue: "10000000000.00", Lines: valid},
	} {
		if _, err := wholesale.CanonicalIssue(in); !errors.Is(err, wholesale.ErrInvalid) {
			t.Fatalf("%s must be an invalid document", name)
		}
	}
}

// TestSaleLineTotal pins the money of a line (S16): the stored amount times a whole
// quantity, multiplied in integer cents so no binary float ever touches the document, and
// refused outside numeric(12,2) instead of rounding.
func TestSaleLineTotal(t *testing.T) {
	for _, tc := range []struct {
		unit     wholesale.Money
		quantity int64
		want     wholesale.Money
	}{
		{"5000.00", 1, "5000.00"},
		{"5000.00", 3, "15000.00"},
		{"1234.55", 3, "3703.65"},
		{"0.01", 3, "0.03"},
		{"0.10", 10, "1.00"},
		{"9999999999.99", 1, "9999999999.99"},
	} {
		got, err := wholesale.LineTotal(tc.unit, tc.quantity)
		if err != nil || got != tc.want {
			t.Fatalf("%s x %d must be %s, got %s (%v)", tc.unit, tc.quantity, tc.want, got, err)
		}
	}
	for name, tc := range map[string]struct {
		unit     wholesale.Money
		quantity int64
	}{
		"zero_quantity":     {"5000.00", 0},
		"negative_quantity": {"5000.00", -1},
		"quantity_bound":    {"0.01", wholesale.MaxLineQuantity + 1},
		"zero_price":        {"0.00", 1},
		"not_canonical":     {"5000", 1},
		"empty_price":       {"", 1},
		"overflow":          {"9999999999.99", 2},
	} {
		if _, err := wholesale.LineTotal(tc.unit, tc.quantity); !errors.Is(err, wholesale.ErrInvalid) {
			t.Fatalf("%s must not be money of this contract", name)
		}
	}
}

// TestSaleCollectionVocabulary pins a collection (S10): one payment, of an amount greater
// than zero, with one of the two methods the product names. A collection is one payment,
// so `mixed` is not one of them and the retired card method is refused.
func TestSaleCollectionVocabulary(t *testing.T) {
	for _, method := range []string{"cash", "transfer"} {
		if !wholesale.ValidMethod(method) {
			t.Fatalf("%s is a method of the product", method)
		}
	}
	for _, method := range []string{"card", "mixed", "CASH", "voucher", "", " cash", "other"} {
		if wholesale.ValidMethod(method) {
			t.Fatalf("%s is not a collection method", method)
		}
	}
	canonical, err := wholesale.CanonicalCollect(wholesale.CollectInput{Amount: "500", Method: "cash"})
	if err != nil || canonical.Amount != "500.00" || canonical.Method != "cash" {
		t.Fatalf("a complete collection must be admitted: %+v (%v)", canonical, err)
	}
	for name, in := range map[string]wholesale.CollectInput{
		"zero_amount":      {Amount: "0.00", Method: "cash"},
		"negative_amount":  {Amount: "-1.00", Method: "cash"},
		"empty_amount":     {Amount: "", Method: "cash"},
		"precision":        {Amount: "500.001", Method: "cash"},
		"padded":           {Amount: "0500.00", Method: "cash"},
		"over_range":       {Amount: "10000000000.00", Method: "cash"},
		"card":             {Amount: "500.00", Method: "card"},
		"mixed":            {Amount: "500.00", Method: "mixed"},
		"unknown_method":   {Amount: "500.00", Method: "voucher"},
		"empty_method":     {Amount: "500.00", Method: ""},
		"padded_method":    {Amount: "500.00", Method: " cash"},
		"uppercase_method": {Amount: "500.00", Method: "CASH"},
	} {
		if _, err := wholesale.CanonicalCollect(in); !errors.Is(err, wholesale.ErrInvalid) {
			t.Fatalf("%s must be an invalid collection", name)
		}
	}
}

// TestSaleMotiveAndQuery pins the cancellation's motive and the read filter (S14): the
// motive is the bound a quote is voided with, stored trimmed, and the history is one page
// of the frozen contract optionally narrowed to one business.
func TestSaleMotiveAndQuery(t *testing.T) {
	if got, err := wholesale.CanonicalMotive("  error de carga  "); err != nil || got != "error de carga" {
		t.Fatalf("a motive must be stored trimmed, got %q (%v)", got, err)
	}
	if got, err := wholesale.CanonicalMotive(strings.Repeat("a", wholesale.MaxMotive)); err != nil ||
		got != strings.Repeat("a", wholesale.MaxMotive) {
		t.Fatalf("a motive of the bound must be admitted: %v", err)
	}
	for name, motive := range map[string]string{
		"empty":      "",
		"blank":      "   ",
		"too_long":   strings.Repeat("a", wholesale.MaxMotive+1),
		"nul":        "error\x00",
		"invalid_ut": "error-\xff",
	} {
		if _, err := wholesale.CanonicalMotive(motive); !errors.Is(err, wholesale.ErrInvalid) {
			t.Fatalf("%s must not be a motive", name)
		}
	}
	for _, q := range []wholesale.SaleQuery{
		{Page: 1, PageSize: 10},
		{BusinessID: 7, Page: 2, PageSize: 25},
		{Page: 1, PageSize: 50},
	} {
		if !wholesale.ValidSaleQuery(q) {
			t.Fatalf("%+v must be a valid read", q)
		}
	}
	for name, q := range map[string]wholesale.SaleQuery{
		"page_zero":      {Page: 0, PageSize: 10},
		"page_bound":     {Page: 1000001, PageSize: 10},
		"size":           {Page: 1, PageSize: 15},
		"never_business": {BusinessID: -1, Page: 1, PageSize: 10},
	} {
		if wholesale.ValidSaleQuery(q) {
			t.Fatalf("%s must be refused before the first statement", name)
		}
	}
}
