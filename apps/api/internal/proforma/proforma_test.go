package proforma_test

import (
	"bytes"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"

	"luson/api/internal/proforma"
)

// issuedAt and validUntil are the persisted instants of one quote, so the dates of the
// document are stated by value and never read from the clock.
var (
	issuedAt   = time.Date(2026, 12, 6, 10, 4, 0, 0, time.UTC)
	validUntil = time.Date(2026, 12, 21, 10, 4, 0, 0, time.UTC)
)

// pagePattern matches the page dictionaries of a PDF document. The trailing "s"
// distinguishes /Type /Pages (the page tree root) from /Type /Page (one sheet).
var pagePattern = regexp.MustCompile(`/Type\s*/Page[^s]`)

// textOp captures the literal strings of the text-showing operators, which are the words
// this document actually draws. A phrase wrapped over two lines is still read as the phrase
// it is, because the drawn lines are joined with a space.
var textOp = regexp.MustCompile(`\(([^()]*)\)\s*Tj`)

func pageCount(data []byte) int {
	return len(pagePattern.FindAll(data, -1))
}

// drawn is the drawn text of the document in one line, decoded from the code page of the
// core font: wrapping and truncation of a cell never hide a word from an assertion, and a
// phrase wrapped over two lines is still read as the phrase it is. Every character these
// fixtures draw lives in the Latin-1 range of cp1252, where the byte is the code point.
func drawn(data []byte) string {
	matches := textOp.FindAllSubmatch(data, -1)
	var b strings.Builder
	for _, match := range matches {
		for _, c := range match[1] {
			b.WriteRune(rune(c))
		}
		b.WriteByte(' ')
	}
	return strings.Join(strings.Fields(b.String()), " ")
}

func renderOK(t *testing.T, doc proforma.Document) []byte {
	t.Helper()
	data, err := proforma.Render(doc)
	if err != nil {
		t.Fatalf("Render returned error: %v", err)
	}
	if len(data) == 0 {
		t.Fatal("Render returned no bytes")
	}
	return data
}

// smallDocument is one quote as the counter issues it: three lines, two batteries and one
// other product, with the amounts the artboard states.
func smallDocument() proforma.Document {
	return proforma.Document{
		Number:        "PF-2-000012",
		BranchName:    "Sucursal A",
		BranchAddress: "Av. Cristo Redentor 4520",
		BranchPhone:   "3 345 678",
		IssuedAt:      issuedAt,
		ValidUntil:    validUntil,
		Customer: proforma.Customer{
			Name:     "Marta Giménez",
			Phone:    "381 555 0198",
			Document: "27.884.310",
		},
		Lines: []proforma.Line{
			{
				Quantity:    2,
				ProductName: "CAR NS40ZL",
				Kind:        proforma.BatteryLine,
				Detail:      "35 Ah · L",
				UnitPrice:   "96000.00",
				Subtotal:    "192000.00",
			},
			{
				Quantity:    1,
				ProductName: "TOYO NS60L",
				Kind:        proforma.BatteryLine,
				Detail:      "45 Ah · L",
				UnitPrice:   "112000.00",
				Subtotal:    "112000.00",
			},
			{
				Quantity:    4,
				ProductName: "Agua acidulada",
				Kind:        proforma.OtherLine,
				Detail:      "Envase 1 L",
				UnitPrice:   "8000.00",
				Subtotal:    "32000.00",
			},
		},
		Total: "336000.00",
	}
}

// longDocument is one quote with the requested number of lines, each one distinct so a row
// can be counted in the rendered bytes.
func longDocument(lines int) proforma.Document {
	doc := smallDocument()
	doc.Lines = make([]proforma.Line, 0, lines)
	var total int64
	for i := 1; i <= lines; i++ {
		quantity := 1 + i%3
		unit := int64(1000 * (1 + i%7))
		doc.Lines = append(doc.Lines, proforma.Line{
			Quantity:    quantity,
			ProductName: fmt.Sprintf("PRODUCTO-%03d", i),
			Kind:        proforma.BatteryLine,
			Detail:      fmt.Sprintf("35 Ah · L-%02d", i%10),
			UnitPrice:   proforma.Money(canonical(unit)),
			Subtotal:    proforma.Money(canonical(unit * int64(quantity))),
		})
		total += unit * int64(quantity)
	}
	doc.Total = proforma.Money(canonical(total))
	return doc
}

// canonical renders integer cents as the canonical amount of the database ("85000.00").
func canonical(cents int64) string {
	return strconv.FormatInt(cents/100, 10) + "." + fmt.Sprintf("%02d", cents%100)
}

// TestRenderPinsTheSheet pins the paper of S2, S9 and S12: one A4 portrait page that names
// itself a quote, carries its own number in large type, states the branch and the two dates,
// names the client, lists every quoted line with the frozen amounts, closes with the quoted
// total and states in the paper that nothing was sold and nothing was reserved.
func TestRenderPinsTheSheet(t *testing.T) {
	data := renderOK(t, smallDocument())

	if !bytes.HasPrefix(data, []byte("%PDF-")) {
		t.Fatalf("document does not start with %%PDF-: %q", string(data[:min(16, len(data))]))
	}
	if !bytes.HasSuffix(bytes.TrimSpace(data), []byte("%%EOF")) {
		t.Fatalf("document does not end with the PDF EOF marker: %q", tail(data, 24))
	}
	if got := pageCount(data); got != 1 {
		t.Fatalf("page count = %d, want 1", got)
	}
	if !bytes.Contains(data, []byte("/MediaBox [0 0 595.28 841.89]")) {
		t.Fatal("the sheet is not A4 portrait")
	}

	// The bytes of a rendered quote carry the number, the client, the total and the legend
	// that says this is not a sale receipt.
	for _, want := range []string{
		"PF-2-000012",      // the quote number of S13, never a sale number
		"Marta Gim\xe9nez", // the client, in cp1252 as the core font draws it
		// (the raw bytes go through cp1252, the drawn text through the decoder below)
		"Bs 336.000,00",              // the quoted total in the canonical money text
		"No es comprobante de venta", // S12: the paper says it is not a sale receipt
		"ni factura fiscal",          // and not a fiscal invoice either
		"No reserva mercader",        // S4: nothing was reserved
	} {
		if !bytes.Contains(data, []byte(want)) {
			t.Errorf("document does not contain %q", want)
		}
	}

	text := drawn(data)
	for _, want := range []string{
		"Cotización",              // the document says what it is
		"PF-2-000012",             // the number, in large type
		"Sucursal A",              // the branch that quotes
		"Av. Cristo Redentor",     // where the branch is
		"3 345 678",               // and how to call it
		"06/12/2026 · 10:04",      // Emitida: date and time
		"21/12/2026",              // Válida hasta: the load-bearing fact of a quote
		"Cliente",                 // the client block
		"Marta Giménez",           // nombre
		"381 555 0198",            // teléfono
		"27.884.310",              // documento
		"Productos cotizados",     // the lines table
		"Cant.",                   // its first column
		"Producto",                //
		"Detalle",                 //
		"Precio unit.",            //
		"Subtotal",                //
		"CAR NS40ZL",              // a quoted battery
		"Batería",                 // its kind, in the words of the catalogue
		"35 Ah · L",               // its detail
		"Bs 96.000,00",            // its frozen unit price
		"Bs 192.000,00",           // its frozen subtotal
		"TOYO NS60L",              //
		"Agua acidulada",          // a quoted other product
		"Otro producto",           //
		"Envase 1 L",              //
		"Bs 8.000,00",             //
		"Bs 32.000,00",            //
		"Total cotizado",          // the only closing figure of the paper
		"Bs 336.000,00",           // and its amount
		"Firma del vendedor",      // the two signature lines of the paper
		"Conformidad del cliente", //
	} {
		if !strings.Contains(text, want) {
			t.Errorf("the sheet does not draw %q:\n%s", want, text)
		}
	}

	// The footer notes state what the paper promises: frozen prices, a new quote after the
	// expiry, goods that are not reserved and a document that is not a fiscal invoice.
	for _, note := range []string{
		"quedaron congelados en este documento",
		"pedir una cotización nueva",
		"La mercadería no está reservada",
		"no es una factura fiscal",
	} {
		if !strings.Contains(text, note) {
			t.Errorf("the sheet lost the footer note %q:\n%s", note, text)
		}
	}

	// The quote number is printed in its own series and never as a sale number.
	if bytes.Contains(data, []byte("Cotizaci\xf3n 2-000012")) {
		t.Fatal("the sheet prints the quote number as a sale number")
	}
}

// TestRenderCarriesNoPaymentWording pins what separates this paper from a warranty: nothing
// was charged, so the sheet never mentions a way to pay, a payment received or a warranty.
func TestRenderCarriesNoPaymentWording(t *testing.T) {
	data := renderOK(t, smallDocument())
	text := drawn(data)

	for _, absent := range []string{
		"Forma de pago",
		"Formas de pago",
		"Efectivo",
		"Transferencia",
		"Tarjeta",
		"Garantía",
		"Pagado",
		"Cobro",
	} {
		if strings.Contains(strings.ToLower(text), strings.ToLower(absent)) {
			t.Errorf("the sheet carries payment wording %q:\n%s", absent, text)
		}
		// The translated bytes are checked too, so a word hidden from the decoder is still
		// caught in the content stream.
		if bytes.Contains(data, []byte(cp(absent))) {
			t.Errorf("the rendered bytes carry payment wording %q", absent)
		}
	}
	// The single closing figure of the paper is the quoted total.
	if got := strings.Count(text, "Bs 336.000,00"); got != 1 {
		t.Fatalf("the quoted total is drawn %d times, want exactly one close:\n%s", got, text)
	}
}

// TestRenderPaginatesSixtyLines pins the pagination of S2: sixty lines need a second page,
// a row is never split across pages, the row order is preserved and the stamp that says
// this is a quote appears once on every page.
func TestRenderPaginatesSixtyLines(t *testing.T) {
	const lines = 60
	data := renderOK(t, longDocument(lines))

	pages := pageCount(data)
	if pages != 2 {
		t.Fatalf("60 lines rendered on %d page(s), want exactly two page objects", pages)
	}
	if !bytes.Contains(data, []byte("P\xe1gina 2 de 2")) {
		t.Fatal("the second page is not numbered")
	}
	for i := 1; i <= lines; i++ {
		name := fmt.Sprintf("PRODUCTO-%03d", i)
		if got := bytes.Count(data, []byte(name)); got != 1 {
			t.Fatalf("row %d rendered %d times, want exactly one", i, got)
		}
	}
	// The legend of the quote is impossible to miss on every page.
	if got := bytes.Count(data, []byte("No es comprobante de venta")); got != pages {
		t.Fatalf("the legend rendered %d times on %d page(s), want once per page", got, pages)
	}
	// The table head is redrawn on every page, so the rows of the second page stay readable.
	if got := bytes.Count(data, []byte("Precio unit.")); got != pages {
		t.Fatalf("the table head rendered %d times on %d page(s), want once per page", got, pages)
	}
	// The closing block appears once, after the last row.
	if got := bytes.Count(data, []byte("Total cotizado")); got != 1 {
		t.Fatalf("the closing block rendered %d times, want exactly one", got)
	}
	if bytes.Index(data, []byte("Total cotizado")) < bytes.LastIndex(data, []byte("PRODUCTO-060")) {
		t.Fatal("the closing block is drawn before the last line of the quote")
	}
}

// TestRenderMoneyText pins the canonical money text of L20: every amount is drawn as
// `Bs 1.234,56`, never as the raw canonical amount of the database.
func TestRenderMoneyText(t *testing.T) {
	for _, test := range []struct {
		cents    int64
		rendered string
	}{
		{cents: 1, rendered: "Bs 0,01"},
		{cents: 85000, rendered: "Bs 850,00"},
		{cents: 123456, rendered: "Bs 1.234,56"},
		{cents: 100000, rendered: "Bs 1.000,00"},
		{cents: 123456789, rendered: "Bs 1.234.567,89"},
		{cents: 123456789012, rendered: "Bs 1.234.567.890,12"},
	} {
		t.Run(canonical(test.cents), func(t *testing.T) {
			doc := smallDocument()
			doc.Lines[0].Quantity = 1
			doc.Lines[0].UnitPrice = proforma.Money(canonical(test.cents))
			doc.Lines[0].Subtotal = proforma.Money(canonical(test.cents))
			doc.Total = proforma.Money(canonical(test.cents))
			doc.Lines = doc.Lines[:1]

			data := renderOK(t, doc)
			if !bytes.Contains(data, []byte(test.rendered)) {
				t.Fatalf("document does not contain %q", test.rendered)
			}
			// The canonical amount is money, never presentation: it must not be drawn as
			// the closing string of a text operator.
			for _, leaked := range [][]byte{
				[]byte(canonical(test.cents) + ")"),
				[]byte("Total cotizado " + canonical(test.cents)),
			} {
				if bytes.Contains(data, leaked) {
					t.Fatalf("document still draws the raw canonical amount: found %q", leaked)
				}
			}
		})
	}
}

// TestRenderIsDeterministic keeps the sheet greppable and reproducible, exactly as the
// warranty is: identical input renders identical bytes, because the dates of the PDF come
// from the document and never from the clock.
func TestRenderIsDeterministic(t *testing.T) {
	first := renderOK(t, smallDocument())
	second := renderOK(t, smallDocument())
	if !bytes.Equal(first, second) {
		t.Fatalf("two renders of the same document differ (%d vs %d bytes)", len(first), len(second))
	}
}

// TestRenderLeavesEmptyCustomerFieldsEmpty keeps a quote with a client who gave only a name:
// a missing phone or document renders as nothing at all, never as a zero.
func TestRenderLeavesEmptyCustomerFieldsEmpty(t *testing.T) {
	doc := smallDocument()
	doc.Customer.Phone = ""
	doc.Customer.Document = ""
	text := drawn(renderOK(t, doc))
	if !strings.Contains(text, "Marta Giménez") {
		t.Fatalf("the sheet lost the client name:\n%s", text)
	}
	for _, absent := range []string{"Tel\xe9fono: ", "Documento: ", "Teléfono: ", "Documento: "} {
		if strings.Contains(text, absent) {
			t.Fatalf("the sheet drew an empty %q:\n%s", absent, text)
		}
	}
}

// cp folds a UTF-8 phrase to the cp1252 bytes the core font writes, so a raw-byte assertion
// can name a word with an accent. Every character these assertions use lives in the Latin-1
// range of the code page, where the byte is the code point.
func cp(value string) string {
	var b strings.Builder
	for _, r := range value {
		if r <= 0xff {
			b.WriteByte(byte(r))
			continue
		}
		b.WriteRune('?')
	}
	return b.String()
}

func tail(data []byte, n int) string {
	if len(data) <= n {
		return string(data)
	}
	return string(data[len(data)-n:])
}
