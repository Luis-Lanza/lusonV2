package proformas_test

import (
	"errors"
	"strings"
	"testing"

	"luson/api/internal/proformas"
)

// quote is the smallest admitted document of this domain: one client, one branch, one
// line. Every rule below is stated as a change of exactly this document, so a refusal
// always names the one thing that changed.
func quote() proformas.CreateInput {
	return proformas.CreateInput{
		QuotedBranchLocationID: 2,
		ValidDays:              15,
		Customer:               proformas.Customer{Name: "Ana Pérez", Phone: "70012345", Document: "CI-123"},
		Lines: []proformas.LineInput{
			{CatalogEntryID: 1, Quantity: 2, UnitPriceCents: 200_000},
			{CatalogEntryID: 3, Quantity: 1, UnitPriceCents: 150_000},
		},
	}
}

// TestValidateCanonicalDocument pins the canonical document: money stays in integer
// cents, the subtotal of a line and the total of the document are derived here and never
// supplied by a client, the client's text is trimmed, and the lines keep the order the
// operator selected them in, numbered from one.
func TestValidateCanonicalDocument(t *testing.T) {
	input := quote()
	input.Customer = proformas.Customer{Name: "  Ana Pérez  ", Phone: " 70012345 ", Document: " CI-123 "}

	payload, err := proformas.Validate(input)
	if err != nil {
		t.Fatalf("the canonical quote must be admitted: %v", err)
	}
	if payload.QuotedBranchLocationID != 2 || payload.ValidDays != 15 {
		t.Fatalf("the quoted branch and the validity must survive: %d/%d",
			payload.QuotedBranchLocationID, payload.ValidDays)
	}
	if payload.Customer.Name != "Ana Pérez" || payload.Customer.Phone != "70012345" ||
		payload.Customer.Document != "CI-123" {
		t.Fatalf("the client must be trimmed: %#v", payload.Customer)
	}
	if len(payload.Lines) != 2 {
		t.Fatalf("both lines must survive: %d", len(payload.Lines))
	}
	for i, want := range []struct {
		ordinal, entry, quantity, unit, subtotal int64
	}{{1, 1, 2, 200_000, 400_000}, {2, 3, 1, 150_000, 150_000}} {
		line := payload.Lines[i]
		if int64(line.Ordinal) != want.ordinal || line.CatalogEntryID != want.entry ||
			line.Quantity != want.quantity || line.UnitPriceCents != want.unit ||
			line.SubtotalCents != want.subtotal {
			t.Fatalf("line %d must be %+v, got %+v", i, want, line)
		}
	}
	if payload.TotalCents != 550_000 {
		t.Fatalf("the total must be the money of the lines in cents: %d", payload.TotalCents)
	}
	// The caller's slice is never modified: the payload is a copy.
	if input.Lines[0].Quantity != 2 {
		t.Fatal("the canonical document must not rewrite the caller's lines")
	}
}

// TestValidateDefaultsTheValidity pins S9: a quote always expires, and the absent value is
// the fifteen days this domain defaults to instead of a document without an expiry.
func TestValidateDefaultsTheValidity(t *testing.T) {
	input := quote()
	input.ValidDays = 0
	payload, err := proformas.Validate(input)
	if err != nil {
		t.Fatalf("a quote without a stated validity must be admitted: %v", err)
	}
	if payload.ValidDays != proformas.DefaultValidDays {
		t.Fatalf("the absent validity must be %d days, got %d", proformas.DefaultValidDays, payload.ValidDays)
	}
	// The stated validity is kept as stated.
	input.ValidDays = 30
	if payload, err = proformas.Validate(input); err != nil || payload.ValidDays != 30 {
		t.Fatalf("a stated validity must be kept: %v/%d", err, payload.ValidDays)
	}
}

// TestValidateRefusesShape proves every bound of the document is judged before any
// database work: an empty document, an impossible line count, a repeated entry, an
// impossible quantity or price, money that does not fit the contract, a blank or
// unbounded client, a validity outside one to 365 days, and the warehouse as the quoted
// branch.
func TestValidateRefusesShape(t *testing.T) {
	manyLines := func(count int) []proformas.LineInput {
		lines := make([]proformas.LineInput, count)
		for i := range lines {
			lines[i] = proformas.LineInput{CatalogEntryID: int64(i + 1), Quantity: 1, UnitPriceCents: 1_000}
		}
		return lines
	}
	cases := map[string]struct {
		mutate func(*proformas.CreateInput)
		want   error
	}{
		"no_lines":         {func(in *proformas.CreateInput) { in.Lines = nil }, proformas.ErrInvalid},
		"too_many_lines":   {func(in *proformas.CreateInput) { in.Lines = manyLines(proformas.MaxLines + 1) }, proformas.ErrInvalid},
		"repeated_entry":   {func(in *proformas.CreateInput) { in.Lines[1].CatalogEntryID = in.Lines[0].CatalogEntryID }, proformas.ErrInvalid},
		"unknown_entry":    {func(in *proformas.CreateInput) { in.Lines[0].CatalogEntryID = 0 }, proformas.ErrInvalid},
		"quantity_zero":    {func(in *proformas.CreateInput) { in.Lines[0].Quantity = 0 }, proformas.ErrInvalid},
		"quantity_above":   {func(in *proformas.CreateInput) { in.Lines[0].Quantity = proformas.MaxQuantity + 1 }, proformas.ErrInvalid},
		"unit_price_zero":  {func(in *proformas.CreateInput) { in.Lines[0].UnitPriceCents = 0 }, proformas.ErrInvalid},
		"unit_price_above": {func(in *proformas.CreateInput) { in.Lines[0].UnitPriceCents = proformas.MaxCents + 1 }, proformas.ErrInvalid},
		"line_overflow": {func(in *proformas.CreateInput) {
			in.Lines = []proformas.LineInput{{CatalogEntryID: 1, Quantity: proformas.MaxQuantity, UnitPriceCents: proformas.MaxCents}}
		}, proformas.ErrInvalid},
		"total_overflow": {func(in *proformas.CreateInput) {
			in.Lines = []proformas.LineInput{{CatalogEntryID: 1, Quantity: 1, UnitPriceCents: proformas.MaxCents}, {CatalogEntryID: 2, Quantity: 1, UnitPriceCents: 1}}
		}, proformas.ErrInvalid},
		"blank_name": {func(in *proformas.CreateInput) { in.Customer.Name = "   " }, proformas.ErrInvalid},
		"long_name":  {func(in *proformas.CreateInput) { in.Customer.Name = strings.Repeat("a", proformas.MaxCustomerName+1) }, proformas.ErrInvalid},
		"long_phone": {func(in *proformas.CreateInput) { in.Customer.Phone = strings.Repeat("7", proformas.MaxCustomerPhone+1) }, proformas.ErrInvalid},
		"long_document": {func(in *proformas.CreateInput) {
			in.Customer.Document = strings.Repeat("1", proformas.MaxCustomerDocument+1)
		}, proformas.ErrInvalid},
		"negative_days":    {func(in *proformas.CreateInput) { in.ValidDays = -1 }, proformas.ErrValidity},
		"days_above":       {func(in *proformas.CreateInput) { in.ValidDays = proformas.MaxValidDays + 1 }, proformas.ErrValidity},
		"warehouse_quoted": {func(in *proformas.CreateInput) { in.QuotedBranchLocationID = 1 }, proformas.ErrWarehouseQuoted},
		"quoted_out_range": {func(in *proformas.CreateInput) { in.QuotedBranchLocationID = 40_000 }, proformas.ErrInvalid},
		"quoted_negative":  {func(in *proformas.CreateInput) { in.QuotedBranchLocationID = -2 }, proformas.ErrInvalid},
	}
	for name, tc := range cases {
		input := quote()
		tc.mutate(&input)
		if _, err := proformas.Validate(input); !errors.Is(err, tc.want) {
			t.Errorf("%s must be refused with %v, got %v", name, tc.want, err)
		}
	}
}

// TestValidateAcceptsTheWholeBounds proves the bounds are inclusive where the contract
// says so: one line, the maximum number of lines, the maximum quantity and the biggest
// money the contract holds are all admitted.
func TestValidateAcceptsTheWholeBounds(t *testing.T) {
	lines := make([]proformas.LineInput, proformas.MaxLines)
	for i := range lines {
		lines[i] = proformas.LineInput{CatalogEntryID: int64(i + 1), Quantity: 1, UnitPriceCents: 1}
	}
	for name, input := range map[string]proformas.CreateInput{
		"one_line":  {ValidDays: proformas.MinValidDays, Customer: proformas.Customer{Name: "A"}, Lines: lines[:1]},
		"max_lines": {ValidDays: proformas.MaxValidDays, Customer: proformas.Customer{Name: "A"}, Lines: lines},
		"max_line":  {Customer: proformas.Customer{Name: "A"}, Lines: []proformas.LineInput{{CatalogEntryID: 1, Quantity: proformas.MaxQuantity, UnitPriceCents: proformas.MaxCents / proformas.MaxQuantity}}},
	} {
		if _, err := proformas.Validate(input); err != nil {
			t.Errorf("%s must be admitted at its bound: %v", name, err)
		}
	}
}

// TestValidateVoid pins the annulment: the motive is mandatory and bounded, the note is
// optional and bounded, and both are trimmed.
func TestValidateVoid(t *testing.T) {
	admitted, err := proformas.ValidateVoid(proformas.VoidInput{Motive: "  Error de digitación ", Note: "  cliente se arrepintió "})
	if err != nil {
		t.Fatalf("the canonical annulment must be admitted: %v", err)
	}
	if admitted.Motive != "Error de digitación" || admitted.Note != "cliente se arrepintió" {
		t.Fatalf("the annulment must be trimmed: %#v", admitted)
	}
	for name, input := range map[string]proformas.VoidInput{
		"blank_motive":      {Motive: "   "},
		"long_motive":       {Motive: strings.Repeat("m", proformas.MaxVoidMotive+1)},
		"long_note":         {Motive: "Error", Note: strings.Repeat("n", proformas.MaxVoidNote+1)},
		"control_character": {Motive: "Error\x00"},
	} {
		if _, err := proformas.ValidateVoid(input); !errors.Is(err, proformas.ErrInvalid) {
			t.Errorf("%s must be refused as invalid, got %v", name, err)
		}
	}
	// The note is optional.
	if _, err := proformas.ValidateVoid(proformas.VoidInput{Motive: "Error"}); err != nil {
		t.Fatalf("an annulment without a note must be admitted: %v", err)
	}
}

// TestLineTotal pins the integer-cent multiplication of this domain: exact, bounded and
// refused outside the money of the contract.
func TestLineTotal(t *testing.T) {
	for _, tc := range []struct {
		unit, quantity, want int64
		ok                   bool
	}{
		{200_000, 3, 600_000, true},
		{1, 1, 1, true},
		{proformas.MaxCents, 1, proformas.MaxCents, true},
		{proformas.MaxCents, 2, 0, false},
		{proformas.MaxCents/proformas.MaxQuantity + 1, proformas.MaxQuantity, 0, false},
		{0, 1, 0, false},
		{1, 0, 0, false},
		{1, proformas.MaxQuantity + 1, 0, false},
	} {
		got, err := proformas.LineTotal(tc.unit, tc.quantity)
		if tc.ok && (err != nil || got != tc.want) {
			t.Errorf("LineTotal(%d,%d) must be %d, got %d/%v", tc.unit, tc.quantity, tc.want, got, err)
		}
		if !tc.ok && !errors.Is(err, proformas.ErrInvalid) {
			t.Errorf("LineTotal(%d,%d) must be refused, got %d/%v", tc.unit, tc.quantity, got, err)
		}
	}
}

// TestValidPageAndListQuery pins the frozen read contract: the three admitted page sizes,
// the two recorded states and a quoted branch that is never the warehouse.
func TestValidPageAndListQuery(t *testing.T) {
	for _, size := range []int{10, 25, 50} {
		if !proformas.ValidPage(1, size) {
			t.Errorf("page size %d must be admitted", size)
		}
	}
	for _, tc := range [][2]int{{0, 10}, {1, 20}, {1, 100}, {proformas.MaxPage + 1, 25}} {
		if proformas.ValidPage(tc[0], tc[1]) {
			t.Errorf("page %d/%d must be refused", tc[0], tc[1])
		}
	}
	valid := proformas.ListQuery{Page: 1, PageSize: 25}
	if !proformas.ValidListQuery(valid) {
		t.Fatal("the empty filter must be admitted")
	}
	for _, q := range []proformas.ListQuery{
		{Page: 1, PageSize: 25, Status: "cancelled"},
		{Page: 1, PageSize: 25, Status: "mixed"},
		{Page: 1, PageSize: 25, QuotedBranchLocationID: 1},
		{Page: 1, PageSize: 25, QuotedBranchLocationID: -1},
		{Page: 1, PageSize: 25, QuotedBranchLocationID: 40_000},
		{Page: 1, PageSize: 25, Search: strings.Repeat("s", maxSearchForTest+1)},
		{Page: 1, PageSize: 20},
	} {
		if proformas.ValidListQuery(q) {
			t.Errorf("the filter %#v must be refused", q)
		}
	}
	for _, q := range []proformas.ListQuery{
		{Page: 2, PageSize: 50, Status: "issued"},
		{Page: 1, PageSize: 10, Status: "voided", QuotedBranchLocationID: 3},
	} {
		if !proformas.ValidListQuery(q) {
			t.Errorf("the filter %#v must be admitted", q)
		}
	}
}

// maxSearchForTest is the search bound the contract publishes through a quoted filter.
const maxSearchForTest = 128
