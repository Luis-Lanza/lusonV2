package chatarra_test

import (
	"errors"
	"strings"
	"testing"

	"luson/api/internal/chatarra"
)

func TestBuyerCanonicalFields(t *testing.T) {
	name, err := chatarra.CanonicalName("  Recicladora del Sur  ")
	if err != nil || name != "Recicladora del Sur" {
		t.Fatalf("name = %q, %v", name, err)
	}
	for label, value := range map[string]string{
		"empty":       "",
		"blank":       "   ",
		"long":        strings.Repeat("x", 121),
		"nul":         "Comprador\x00",
		"invalid_8":   string([]byte{0xff}),
		"tab_only":    "\t\n",
		"long_accent": strings.Repeat("é", 121),
	} {
		if _, err := chatarra.CanonicalName(value); !errors.Is(err, chatarra.ErrInvalid) {
			t.Fatalf("%s name must be invalid", label)
		}
	}
	accented := strings.Repeat("é", 120)
	if got, err := chatarra.CanonicalName("  " + accented + "  "); err != nil || got != accented {
		t.Fatalf("120 accented characters must be admitted: %q, %v", got, err)
	}

	contact, err := chatarra.CanonicalContact("  Marta Quispe · 2 555 0181  ")
	if err != nil || contact != "Marta Quispe · 2 555 0181" {
		t.Fatalf("contact = %q, %v", contact, err)
	}
	if got, err := chatarra.CanonicalContact(""); err != nil || got != "" {
		t.Fatalf("an empty contact must be admitted: %q, %v", got, err)
	}
	if got, err := chatarra.CanonicalContact("   "); err != nil || got != "" {
		t.Fatalf("a blank contact trims to empty: %q, %v", got, err)
	}
	if got, err := chatarra.CanonicalContact(strings.Repeat("x", 200)); err != nil || len(got) != 200 {
		t.Fatalf("200-character contact must be admitted: %d, %v", len(got), err)
	}
	for label, value := range map[string]string{
		"long":      strings.Repeat("x", 201),
		"nul":       "Marta\x00",
		"invalid_8": string([]byte{0xff}),
	} {
		if _, err := chatarra.CanonicalContact(value); !errors.Is(err, chatarra.ErrInvalid) {
			t.Fatalf("%s contact must be invalid", label)
		}
	}

	create, err := chatarra.CanonicalCreate(chatarra.CreateInput{
		Name: "  Recicladora del Sur ", Contact: "  Marta  ",
	})
	if err != nil || create.Name != "Recicladora del Sur" || create.Contact != "Marta" {
		t.Fatalf("create = %+v, %v", create, err)
	}
	create, err = chatarra.CanonicalCreate(chatarra.CreateInput{Name: "Sin Contacto"})
	if err != nil || create.Contact != "" {
		t.Fatalf("absent contact must be the empty text: %+v, %v", create, err)
	}
	if _, err := chatarra.CanonicalCreate(chatarra.CreateInput{Name: "  "}); !errors.Is(err, chatarra.ErrInvalid) {
		t.Fatal("a blank name must be refused on create")
	}

	edit, err := chatarra.CanonicalEdit(chatarra.EditInput{Name: "  Metales del Sur ", Contact: ""})
	if err != nil || edit.Name != "Metales del Sur" || edit.Contact != "" {
		t.Fatalf("edit = %+v, %v", edit, err)
	}
	if _, err := chatarra.CanonicalEdit(chatarra.EditInput{Name: ""}); !errors.Is(err, chatarra.ErrInvalid) {
		t.Fatal("an empty name must be refused on edit")
	}
	if _, err := chatarra.CanonicalEdit(chatarra.EditInput{
		Name: "Metales", Contact: strings.Repeat("x", 201),
	}); !errors.Is(err, chatarra.ErrInvalid) {
		t.Fatal("an over-long contact must be refused on edit")
	}
}

func TestBuyerValidQuery(t *testing.T) {
	if !chatarra.ValidPage(1, chatarra.DefaultPageSize) ||
		!chatarra.ValidPage(chatarra.MaxPage, 50) ||
		!chatarra.ValidPage(2, 25) {
		t.Fatal("the admitted pages must be valid")
	}
	for _, tc := range []struct{ page, size int }{
		{0, 10}, {-1, 10}, {1, 0}, {1, 15}, {1, 100}, {chatarra.MaxPage + 1, 10},
	} {
		if chatarra.ValidPage(tc.page, tc.size) {
			t.Fatalf("page %d size %d must be invalid", tc.page, tc.size)
		}
	}
	valid := chatarra.BuyerQuery{Search: strings.Repeat("a", chatarra.MaxSearch), Page: 1, PageSize: 10}
	if !chatarra.ValidQuery(valid) {
		t.Fatal("a search at the bound must be valid")
	}
	for label, query := range map[string]chatarra.BuyerQuery{
		"long_search":  {Search: strings.Repeat("a", 129), Page: 1, PageSize: 10},
		"nul_search":   {Search: "a\x00b", Page: 1, PageSize: 10},
		"invalid_utf8": {Search: string([]byte{0xff}), Page: 1, PageSize: 10},
		"bad_page":     {Page: 0, PageSize: 10},
		"bad_size":     {Page: 1, PageSize: 15},
	} {
		if chatarra.ValidQuery(query) {
			t.Fatalf("%s query must be invalid", label)
		}
	}
}
