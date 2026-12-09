package wholesale_test

import (
	"errors"
	"strings"
	"testing"

	"luson/api/internal/wholesale"
)

// TestBusinessParseMoney pins the money of this contract: the balance is the
// database's own numeric(12,2), so the canonical zero is an amount here even though a
// price never is.
func TestBusinessParseMoney(t *testing.T) {
	for text, want := range map[string]string{
		"0":            "0.00",
		"0.00":         "0.00",
		"1":            "1.00",
		"10000":        "10000.00",
		"10000.5":      "10000.50",
		"10000.05":     "10000.05",
		"9999999999":   "9999999999.00",
		"9999999999.9": "9999999999.90",
	} {
		got, err := wholesale.ParseMoney(text)
		if err != nil || string(got) != want || got.String() != want {
			t.Fatalf("%q must canonicalize to %q, got %q (%v)", text, want, got, err)
		}
	}
	for _, text := range []string{"", "-1", "-0.01", ".5", "1.", "1.234", "01", "1,5", "1e3",
		" 1.00", "1.00 ", "10000000000", "NaN", "null"} {
		if _, err := wholesale.ParseMoney(text); !errors.Is(err, wholesale.ErrInvalid) {
			t.Fatalf("%q must not be an amount of this contract", text)
		}
	}
	// A value that is not already canonical renders as the empty string, which no
	// record validator admits.
	if wholesale.Money("1").String() != "" || wholesale.Money("0").String() != "" {
		t.Fatal("an uncanonical amount must render empty")
	}
}

// TestBusinessCanonicalFields pins the bounds the schema enforces, refused before the
// database has to: the name is mandatory and 1..120 characters, the phone and the
// document 1..40 (empty allowed) and the address 1..200 (empty allowed), each stored
// trimmed because the columns refuse an untrimmed value.
func TestBusinessCanonicalFields(t *testing.T) {
	for value, want := range map[string]string{
		"Distribuidora Norte":     "Distribuidora Norte",
		"  Distribuidora Norte  ": "Distribuidora Norte",
		"a":                       "a",
		strings.Repeat("a", 120):  strings.Repeat("a", 120),
		"Ñandú Ñu":                "Ñandú Ñu",
	} {
		got, err := wholesale.CanonicalName(value)
		if err != nil || got != want {
			t.Fatalf("name %q must canonicalize to %q, got %q (%v)", value, want, got, err)
		}
	}
	for name, value := range map[string]string{
		"empty":       "",
		"blank":       "   ",
		"too_long":    strings.Repeat("a", 121),
		"nul":         "Distribuidora\x00Norte",
		"invalid_utf": "Distribuidora-\xff",
	} {
		if _, err := wholesale.CanonicalName(value); !errors.Is(err, wholesale.ErrInvalid) {
			t.Fatalf("%s must not be a name of this contract", name)
		}
	}
	// The three optional fields are optional as values: the empty string is their
	// absence, and each bound matches its own column.
	fields := map[string]struct {
		canonical func(string) (string, error)
		bound     int
	}{
		"phone":    {wholesale.CanonicalPhone, 40},
		"document": {wholesale.CanonicalDocument, 40},
		"address":  {wholesale.CanonicalAddress, 200},
	}
	for name, field := range fields {
		if got, err := field.canonical(""); err != nil || got != "" {
			t.Fatalf("the absent %s must be the empty text: %q %v", name, got, err)
		}
		if got, err := field.canonical("  " + strings.Repeat("9", field.bound) + "  "); err != nil ||
			got != strings.Repeat("9", field.bound) {
			t.Fatalf("a %s of %d characters must be admitted and trimmed: %q %v", name, field.bound, got, err)
		}
		if _, err := field.canonical(strings.Repeat("9", field.bound+1)); !errors.Is(err, wholesale.ErrInvalid) {
			t.Fatalf("a %s of %d characters must be refused", name, field.bound+1)
		}
		if _, err := field.canonical("a\x00b"); !errors.Is(err, wholesale.ErrInvalid) {
			t.Fatalf("a %s with a NUL must be refused", name)
		}
		if _, err := field.canonical("a-\xff"); !errors.Is(err, wholesale.ErrInvalid) {
			t.Fatalf("a %s that is not UTF-8 must be refused", name)
		}
	}
}

// TestBusinessCanonicalCreateAndEdit pins the two documents of the registry: the
// creation states the whole record, and the edit states only what it changes, so an
// absent field is untouched and never a silent clear.
func TestBusinessCanonicalCreateAndEdit(t *testing.T) {
	create, err := wholesale.CanonicalCreate(wholesale.CreateInput{
		Name: "  Distribuidora Norte  ", Phone: " 555-1234 ", Document: " J-1 ", Address: " Av. 1 ",
	})
	if err != nil {
		t.Fatalf("a valid creation must be admitted: %v", err)
	}
	if create.Name != "Distribuidora Norte" || create.Phone != "555-1234" ||
		create.Document != "J-1" || create.Address != "Av. 1" {
		t.Fatalf("the creation must carry the trimmed record: %+v", create)
	}
	// The optional fields are optional in the document as well: an absent one is empty.
	minimal, err := wholesale.CanonicalCreate(wholesale.CreateInput{Name: "Solo Nombre"})
	if err != nil || minimal.Name != "Solo Nombre" || minimal.Phone != "" ||
		minimal.Document != "" || minimal.Address != "" {
		t.Fatalf("a creation with a name alone must be admitted: %+v %v", minimal, err)
	}
	for name, in := range map[string]wholesale.CreateInput{
		"missing_name": {Phone: "555-1234"},
		"empty_name":   {Name: ""},
		"blank_name":   {Name: "   "},
		"long_name":    {Name: strings.Repeat("a", 121)},
		"long_phone":   {Name: "Norte", Phone: strings.Repeat("5", 41)},
		"long_doc":     {Name: "Norte", Document: strings.Repeat("5", 41)},
		"long_address": {Name: "Norte", Address: strings.Repeat("5", 201)},
	} {
		if _, err := wholesale.CanonicalCreate(in); !errors.Is(err, wholesale.ErrInvalid) {
			t.Fatalf("%s must be refused", name)
		}
	}
	text := func(value string) *string { return &value }
	edit, err := wholesale.CanonicalEdit(wholesale.EditInput{Phone: text(" 555-9999 ")})
	if err != nil || edit.Phone == nil || *edit.Phone != "555-9999" || edit.Name != nil ||
		edit.Document != nil || edit.Address != nil {
		t.Fatalf("an edit states only the fields it changes: %+v %v", edit, err)
	}
	if _, err := wholesale.CanonicalEdit(wholesale.EditInput{}); !errors.Is(err, wholesale.ErrInvalid) {
		t.Fatal("an edit that states nothing must be refused")
	}
	if _, err := wholesale.CanonicalEdit(wholesale.EditInput{Name: text("")}); !errors.Is(err, wholesale.ErrInvalid) {
		t.Fatal("an edit that clears the mandatory name must be refused")
	}
	// An optional field can be cleared on purpose, because an empty value is its absence.
	cleared, err := wholesale.CanonicalEdit(wholesale.EditInput{Phone: text(""), Address: text("  ")})
	if err != nil || cleared.Phone == nil || *cleared.Phone != "" || cleared.Address == nil ||
		*cleared.Address != "" {
		t.Fatalf("an optional field must be clearable: %+v %v", cleared, err)
	}
}

// TestBusinessValidQuery pins the frozen read filter before any statement: the page,
// one of the three admitted page sizes, and a search inside the database's own text
// bounds.
func TestBusinessValidQuery(t *testing.T) {
	for name, q := range map[string]wholesale.BusinessQuery{
		"defaults":    {Page: 1, PageSize: 10},
		"all":         {Search: "norte", Page: 2, PageSize: 25},
		"fifty":       {Page: 3, PageSize: 50},
		"max_search":  {Search: strings.Repeat("a", wholesale.MaxSearch), Page: 1, PageSize: 10},
		"accented":    {Search: "Ñandú", Page: 1, PageSize: 10},
		"last_page":   {Page: wholesale.MaxPage, PageSize: 10},
		"with_filter": {Search: "J-123", Page: 1, PageSize: 50},
	} {
		if !wholesale.ValidQuery(q) {
			t.Fatalf("%s must be an admissible read", name)
		}
	}
	for name, q := range map[string]wholesale.BusinessQuery{
		"page_zero":      {Page: 0, PageSize: 10},
		"page_bound":     {Page: wholesale.MaxPage + 1, PageSize: 10},
		"size_small":     {Page: 1, PageSize: 5},
		"size_fifteen":   {Page: 1, PageSize: 15},
		"size_bound":     {Page: 1, PageSize: 51},
		"long_search":    {Search: strings.Repeat("a", wholesale.MaxSearch+1), Page: 1, PageSize: 10},
		"nul_search":     {Search: "a\x00b", Page: 1, PageSize: 10},
		"invalid_search": {Search: "a\xffb", Page: 1, PageSize: 10},
	} {
		if wholesale.ValidQuery(q) {
			t.Fatalf("%s must not be an admissible read", name)
		}
	}
	// The page predicate is the one the other lists of the product use.
	if !wholesale.ValidPage(1, 10) || !wholesale.ValidPage(2, 25) || !wholesale.ValidPage(3, 50) {
		t.Fatal("the admitted page sizes changed")
	}
	for _, pair := range [][2]int{{0, 10}, {1, 0}, {1, 15}, {wholesale.MaxPage + 1, 10}} {
		if wholesale.ValidPage(pair[0], pair[1]) {
			t.Fatalf("page %d/%d must be refused", pair[0], pair[1])
		}
	}
}
