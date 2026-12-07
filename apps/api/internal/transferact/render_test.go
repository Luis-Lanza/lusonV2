package transferact_test

import (
	"bytes"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"luson/api/internal/transferact"
)

// pagePattern matches the page dictionaries of a PDF document. The trailing "s"
// distinguishes /Type /Pages (the page tree root) from /Type /Page (one sheet).
var pagePattern = regexp.MustCompile(`/Type\s*/Page[^s]`)

// textOp captures the literal strings of the text-showing operators, which are the words the
// paper actually draws.
var textOp = regexp.MustCompile(`\(([^()]*)\)\s*Tj`)

// pageLabel matches the page counter of the footer, read from the decoded drawn text.
var pageLabel = regexp.MustCompile(`Página (\d+) de (\d+)`)

func pageCount(data []byte) int { return len(pagePattern.FindAll(data, -1)) }

// drawn is the drawn text of the document in one line, decoded from the code page of the
// core font: wrapping and truncation of a cell never hide a word from an assertion.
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

// streams is the drawn text of the document in the order it was written, one entry per text
// operator, so the cells of one row can be proven to be emitted together.
func streams(data []byte) []string {
	matches := textOp.FindAllSubmatch(data, -1)
	out := make([]string, 0, len(matches))
	for _, match := range matches {
		out = append(out, string(match[1]))
	}
	return out
}

func renderOK(t *testing.T, doc transferact.Document) []byte {
	t.Helper()
	data, err := transferact.Render(doc)
	if err != nil {
		t.Fatalf("Render returned error: %v", err)
	}
	if len(data) == 0 {
		t.Fatal("Render returned no bytes")
	}
	return data
}

// smallDocument is one act as it leaves the origin: three lines, two batteries and one other
// product, with the identity and the quantities the artboard states.
func smallDocument() transferact.Document {
	return transferact.Document{
		Reference:          "TR-418",
		BusinessName:       transferact.BusinessName,
		OriginName:         "Sucursal A",
		DestinationName:    "Sucursal B",
		DispatchedAt:       time.Date(2026, 12, 6, 10, 4, 0, 0, bolivia),
		DispatcherName:     "Marta Giménez",
		DispatcherLocation: "Sucursal A",
		Kind:               transferact.RequestStockKind,
		Lines: []transferact.Line{
			{ProductName: "ULTRACELL · U1R-550", Detail: "100 Ah · L", Kind: transferact.BatteryLine, Quantity: 12},
			{ProductName: "TOYO · NS60L", Detail: "45 Ah · L", Kind: transferact.BatteryLine, Quantity: 8},
			{ProductName: "Agua acidulada", Detail: "Envase: 1 L", Kind: transferact.OtherLine, Quantity: 6},
		},
		Totals: transferact.Totals{Lines: 3, Units: 26},
	}
}

// longDocument is one act with the requested number of rows, each one distinct so a row can be
// counted in the rendered bytes.
func longDocument(lines int) transferact.Document {
	doc := smallDocument()
	doc.Lines = make([]transferact.Line, 0, lines)
	var units int64
	for i := 1; i <= lines; i++ {
		quantity := int64(1 + i%3)
		doc.Lines = append(doc.Lines, transferact.Line{
			ProductName: fmt.Sprintf("PRODUCTO-%03d", i),
			Detail:      fmt.Sprintf("35 Ah · L-%02d", i%10),
			Kind:        transferact.BatteryLine,
			Quantity:    quantity,
		})
		units += quantity
	}
	doc.Totals = transferact.Totals{Lines: lines, Units: units}
	return doc
}

// TestRenderPinsTheSheet pins the paper of S2, S3, S4, S7, S8, S11, S14 and S16: one A4
// portrait sheet that names itself an act, carries the transfer reference, states the business
// and the two branches, the Bolivian dispatch instant and the person who dispatched, lists what
// left with quantity, product and detail, closes with the two totals, and ends on the notes and
// the two handwritten signatures -- with no column for what the destination counts.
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

	// The bytes carry the reference, the business and the evidence of the dispatch.
	for _, want := range []string{"TR-418", "Luson", "Marta Gim\xe9nez", "Sucursal A", "Sucursal B"} {
		if !bytes.Contains(data, []byte(want)) {
			t.Errorf("document does not contain %q", want)
		}
	}

	text := drawn(data)
	for _, want := range []string{
		"Acta de despacho",                      // the paper says what it is
		"TR-418",                                // S7: the reference the transfer already has
		"Luson",                                 // S8: the business
		"Entrega",                               // the branch that delivers
		"Sucursal A",                            //
		"Origen del despacho",                   //
		"Recibe",                                // the branch that receives
		"Sucursal B",                            //
		"Destino de la mercadería",              //
		"Despachada",                            //
		"06/12/2026 · 10:04",                    // S12: the Bolivian instant of the dispatch
		"Hora de Bolivia",                       //
		"Despachó",                              // S3: who dispatched, from where and what kind
		"Marta Giménez",                         //
		"Pedido de stock",                       //
		"Mercadería despachada",                 // the table
		"Cant.",                                 //
		"Producto",                              //
		"Detalle",                               //
		"ULTRACELL · U1R-550",                   // a battery, by brand and model
		"100 Ah · L",                            // and its capacity and polarity
		"Batería",                               // its kind
		"Agua acidulada",                        // an other product
		"Envase: 1 L",                           // and its fields
		"Otro producto",                         //
		"Líneas",                                // the two totals
		"3",                                     //
		"Total de unidades",                     //
		"26",                                    //
		"Observaciones",                         // the box that is filled by hand
		"Entregado por",                         // the two handwritten signatures
		"Recibido conforme",                     //
		"Aclaración · Carnet · Hora",            // what each signature line holds
		"Salida de mercadería entre sucursales", // the stamp band
	} {
		if !strings.Contains(text, want) {
			t.Errorf("the sheet does not draw %q:\n%s", want, text)
		}
	}

	// S14: the paper says what it is and what it is not.
	for _, note := range []string{
		"no cobra nada",
		"no descuenta stock",
		"no es un comprobante de venta ni una factura fiscal",
		"entre sucursales del mismo negocio",
		"La firma de quien recibe no libera al destino de registrar en el sistema",
	} {
		if !strings.Contains(text, note) {
			t.Errorf("the sheet lost the note %q:\n%s", note, text)
		}
	}

	// S4: the paper says what left. The destination counts in the system, never on the sheet.
	if got := strings.Count(text, "Recibido conforme"); got != 1 {
		t.Fatalf("the receiving signature is drawn %d times, want exactly one", got)
	}
	for _, absent := range []string{"Contado", "Faltante", "Sobrante", "Diferencia", "Recibido por"} {
		if strings.Contains(text, absent) {
			t.Errorf("the sheet names the destination count %q:\n%s", absent, text)
		}
	}
}

// TestRenderCarriesNoMoneyOrSerials pins S9 and S16 on the paper: no amount, no currency
// symbol, no serial number, no address and no phone, because the system has none of them for a
// transfer.
func TestRenderCarriesNoMoneyOrSerials(t *testing.T) {
	data := renderOK(t, smallDocument())
	text := drawn(data)

	for _, absent := range []string{"Bs", "$", "€", "Precio", "Subtotal", "Costo", "Importe",
		"Serial", "Serie", "Dirección", "Teléfono", "Av."} {
		if strings.Contains(text, absent) {
			t.Errorf("the sheet carries %q:\n%s", absent, text)
		}
		// The translated bytes are checked too, so a word hidden from the decoder is caught.
		if bytes.Contains(data, []byte(absent)) {
			t.Errorf("the rendered bytes carry %q", absent)
		}
	}
}

// TestRenderIsDeterministic pins S13: the same dispatch renders the same bytes twice, so a
// reprint years later returns exactly the same document.
func TestRenderIsDeterministic(t *testing.T) {
	first := renderOK(t, smallDocument())
	second := renderOK(t, smallDocument())
	if !bytes.Equal(first, second) {
		t.Fatalf("two renders of the same act differ: %d and %d bytes", len(first), len(second))
	}
	long := renderOK(t, longDocument(120))
	if !bytes.Equal(long, renderOK(t, longDocument(120))) {
		t.Fatal("two renders of the same long act differ")
	}
}

// TestRenderRefusesWhatItCannotPrint pins that the paper fails closed instead of printing a
// sheet with a blank fact.
func TestRenderRefusesWhatItCannotPrint(t *testing.T) {
	for name, mutate := range map[string]func(*transferact.Document){
		"no reference":     func(d *transferact.Document) { d.Reference = " " },
		"no business":      func(d *transferact.Document) { d.BusinessName = "" },
		"no origin":        func(d *transferact.Document) { d.OriginName = "" },
		"no destination":   func(d *transferact.Document) { d.DestinationName = "" },
		"no dispatch time": func(d *transferact.Document) { d.DispatchedAt = time.Time{} },
		"no dispatcher":    func(d *transferact.Document) { d.DispatcherName = " " },
		"no branch":        func(d *transferact.Document) { d.DispatcherLocation = "" },
		"no kind":          func(d *transferact.Document) { d.Kind = "" },
		"unknown kind":     func(d *transferact.Document) { d.Kind = "regalo" },
		"no lines":         func(d *transferact.Document) { d.Lines = nil },
		"blank product":    func(d *transferact.Document) { d.Lines[0].ProductName = "" },
		"zero quantity":    func(d *transferact.Document) { d.Lines[0].Quantity = 0 },
		"unknown product":  func(d *transferact.Document) { d.Lines[0].Kind = "cualquiera" },
		"wrong line count": func(d *transferact.Document) { d.Totals.Lines = 4 },
		"wrong units":      func(d *transferact.Document) { d.Totals.Units = 25 },
		"too many lines": func(d *transferact.Document) {
			*d = longDocument(transferact.MaxLines + 1)
		},
	} {
		doc := smallDocument()
		mutate(&doc)
		data, err := transferact.Render(doc)
		if err == nil {
			t.Errorf("Render accepted a document with %s and returned %d bytes", name, len(data))
			continue
		}
		if !errors.Is(err, transferact.ErrInvalidAct) {
			t.Errorf("Render(%s) = %v, want an error wrapping ErrInvalidAct", name, err)
		}
		if len(data) != 0 {
			t.Errorf("Render(%s) returned %d bytes together with the error", name, len(data))
		}
	}
}

// TestRenderPaginatesTheLongestAct pins S11 on the act of 190 lines: it paginates, the table
// heading and the title repeat on every page, no row is split across a page break and the
// counter reads "Página X de Y" on every sheet.
func TestRenderPaginatesTheLongestAct(t *testing.T) {
	const lines = 190
	data := renderOK(t, longDocument(lines))

	// 33 rows fit under the facts of the first page and 38 under the header of every later one,
	// and the last page still holds its closing block, so the longest act is six sheets.
	const wantPages = 6
	pages := pageCount(data)
	if pages != wantPages {
		t.Fatalf("%d lines rendered on %d page(s), want %d", lines, pages, wantPages)
	}
	if !bytes.Contains(data, []byte("/Count 6")) {
		t.Fatal("the page tree does not declare the six pages")
	}

	// Every row is drawn exactly once and in order: a row split by a page break would lose or
	// duplicate a cell.
	last := -1
	for i := 1; i <= lines; i++ {
		name := fmt.Sprintf("PRODUCTO-%03d", i)
		if got := bytes.Count(data, []byte(name)); got != 1 {
			t.Fatalf("row %d rendered %d times, want exactly one", i, got)
		}
		at := bytes.Index(data, []byte(name))
		if at < last {
			t.Fatalf("row %d is drawn before the row that precedes it", i)
		}
		last = at
	}
	// Each row's kind is drawn with it, so no break moved half a row to the next sheet.
	if got := bytes.Count(data, []byte("Bater\xeda")); got != lines {
		t.Fatalf("the row kind rendered %d times for %d rows", got, lines)
	}
	// The four cells of a row are written one after the other, so a page break can never fall
	// inside a row: quantity, product, kind and detail are adjacent in the content stream.
	written := streams(data)
	for i := 1; i <= lines; i++ {
		name := fmt.Sprintf("PRODUCTO-%03d", i)
		at := slices.Index(written, name)
		if at < 0 {
			t.Fatalf("row %d is missing from the content stream", i)
		}
		if at == 0 || at+2 >= len(written) {
			t.Fatalf("row %d is written at the edge of the stream", i)
		}
		quantity := strconv.Itoa(1 + i%3)
		detail := fmt.Sprintf("35 Ah \xb7 L-%02d", i%10)
		if written[at-1] != quantity || written[at+1] != "Bater\xeda" || written[at+2] != detail {
			t.Fatalf("row %d is split across the stream: %q", i, written[at-1:at+3])
		}
	}

	// The table heading and the stamp band repeat on every page, so a loose sheet says what
	// it lists.
	if got := bytes.Count(data, []byte("Detalle")); got != pages {
		t.Fatalf("the table heading rendered %d times on %d page(s)", got, pages)
	}
	if got := bytes.Count(data, []byte("Salida de mercader")); got != pages {
		t.Fatalf("the stamp band rendered %d times on %d page(s)", got, pages)
	}
	// The two totals close the act once, after the last row.
	if got := bytes.Count(data, []byte("Total de unidades")); got != 1 {
		t.Fatalf("the closing block rendered %d times, want exactly one", got)
	}
	if bytes.Index(data, []byte("Total de unidades")) < last {
		t.Fatal("the closing block is drawn before the last line of the act")
	}

	// The counter counts every sheet: 1..6, each one stating the same total.
	labels := pageLabel.FindAllStringSubmatch(drawn(data), -1)
	if len(labels) != pages {
		t.Fatalf("the page counter rendered %d times on %d page(s)", len(labels), pages)
	}
	for i, label := range labels {
		want := strconv.Itoa(i + 1)
		if label[1] != want || label[2] != strconv.Itoa(pages) {
			t.Fatalf("page label %d reads %q of %q, want %q of %d", i+1, label[1], label[2], want, pages)
		}
	}
}

// TestRenderKeepsAShortActOnOnePage pins that pagination never invents a second sheet: an act of
// twenty rows and its closing block still fit on one A4 sheet.
func TestRenderKeepsAShortActOnOnePage(t *testing.T) {
	for _, lines := range []int{1, 10, 20} {
		data := renderOK(t, longDocument(lines))
		if got := pageCount(data); got != 1 {
			t.Errorf("%d lines rendered on %d page(s), want exactly one", lines, got)
		}
		if !bytes.Contains(data, []byte("P\xe1gina 1 de 1")) {
			t.Errorf("%d lines do not state Página 1 de 1", lines)
		}
	}
}

// tail returns the last n bytes of the document, for failure messages.
func tail(data []byte, n int) string {
	if len(data) < n {
		return string(data)
	}
	return string(data[len(data)-n:])
}
