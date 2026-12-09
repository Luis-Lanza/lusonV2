package transferact_test

import (
	"bytes"
	"errors"
	"fmt"
	"math"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"luson/api/internal/paper"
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

// positioned matches every drawn text with the coordinates the content stream places it at, so
// the geometry of the sheet can be asserted and not only its words.
var positioned = regexp.MustCompile(`BT ([\d.-]+) ([\d.-]+) Td \(([^()]*)\)\s*Tj`)

// stroke matches one stroked horizontal rule of the sheet.
var stroke = regexp.MustCompile(`([\d.-]+) ([\d.-]+) m ([\d.-]+) ([\d.-]+) l S`)

// strokedBox matches one stroked rectangle of the sheet.
var strokedBox = regexp.MustCompile(`([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+) re S`)

// millimetres converts one PDF unit (1/72 inch) to the millimetre the layout speaks.
const millimetres = 25.4 / 72.0

// glyph is one drawn text with the millimetre coordinates it was drawn at, counted from the
// bottom-right origin of the PDF page.
type glyph struct {
	x    float64
	y    float64
	text string
}

// glyphs is every drawn text of the document with its position, in drawing order.
func glyphs(data []byte) []glyph {
	matches := positioned.FindAllSubmatch(data, -1)
	out := make([]glyph, 0, len(matches))
	for _, match := range matches {
		x, errX := strconv.ParseFloat(string(match[1]), 64)
		y, errY := strconv.ParseFloat(string(match[2]), 64)
		if errX != nil || errY != nil {
			continue
		}
		out = append(out, glyph{x: x * millimetres, y: y * millimetres, text: string(match[3])})
	}
	return out
}

// find returns the first glyph drawing value.
func find(t *testing.T, drawn []glyph, value string) glyph {
	t.Helper()
	for _, item := range drawn {
		if item.text == value {
			return item
		}
	}
	t.Fatalf("the sheet does not draw %q", value)
	return glyph{}
}

// nextRuleBelow is the first stroked rule under a glyph, which is the rule that closes its row.
func nextRuleBelow(t *testing.T, data []byte, y float64) float64 {
	t.Helper()
	best := -1.0
	for _, match := range stroke.FindAllSubmatch(data, -1) {
		top, errTop := strconv.ParseFloat(string(match[2]), 64)
		bottom, errBottom := strconv.ParseFloat(string(match[4]), 64)
		if errTop != nil || errBottom != nil || top != bottom {
			continue
		}
		rule := top * millimetres
		if rule < y && rule > best {
			best = rule
		}
	}
	if best < 0 {
		t.Fatal("the sheet draws no rule under the row")
	}
	return best
}

// rectangle is one stroked box of the sheet in millimetres, counted from the bottom of the page.
type rectangle struct {
	top    float64
	bottom float64
}

// boxes is every stroked box of the given width, in drawing order.
func boxes(data []byte, width float64) []rectangle {
	var found []rectangle
	for _, match := range strokedBox.FindAllSubmatch(data, -1) {
		y, errY := strconv.ParseFloat(string(match[2]), 64)
		w, errW := strconv.ParseFloat(string(match[3]), 64)
		h, errH := strconv.ParseFloat(string(match[4]), 64)
		if errY != nil || errW != nil || errH != nil || math.Abs(w*millimetres-width) > 0.5 {
			continue
		}
		top, bottom := y*millimetres, (y+h)*millimetres
		if bottom > top {
			top, bottom = bottom, top
		}
		found = append(found, rectangle{top: top, bottom: bottom})
	}
	return found
}

// findPrefix returns the first glyph whose text starts with value, which is how a wrapped line of
// the sheet is located.
func findPrefix(t *testing.T, drawn []glyph, value string) glyph {
	t.Helper()
	for _, item := range drawn {
		if strings.HasPrefix(item.text, value) {
			return item
		}
	}
	t.Fatalf("the sheet does not draw a line starting with %q", value)
	return glyph{}
}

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

// TestRenderPinsTheSheet pins the paper of S1, S5, S7, S8, S11, S14 and S16: one Carta portrait
// sheet that names itself an act, carries the transfer reference, states the business and the two
// branches, the Bolivian dispatch instant and the person who dispatched, lists what left with
// quantity, product and detail, closes with the two totals, and ends on the notes and the two
// handwritten signatures -- with no column for what the destination counts.
func TestRenderPinsTheSheet(t *testing.T) {
	data := renderOK(t, smallDocument())
	dumpPDF(t, data)

	if !bytes.HasPrefix(data, []byte("%PDF-")) {
		t.Fatalf("document does not start with %%PDF-: %q", string(data[:min(16, len(data))]))
	}
	if !bytes.HasSuffix(bytes.TrimSpace(data), []byte("%%EOF")) {
		t.Fatalf("document does not end with the PDF EOF marker: %q", tail(data, 24))
	}
	if got := pageCount(data); got != 1 {
		t.Fatalf("page count = %d, want 1", got)
	}
	if !bytes.Contains(data, []byte("/MediaBox [0 0 612.00 792.00]")) {
		t.Fatal("the sheet is not the Carta portrait page of S1 (612x792 pt)")
	}

	// The bytes carry the reference, the business and the evidence of the dispatch.
	for _, want := range []string{"TR-418", "Luson", "Marta Gim\xe9nez", "Sucursal A", "Sucursal B"} {
		if !bytes.Contains(data, []byte(want)) {
			t.Errorf("document does not contain %q", want)
		}
	}

	text := drawn(data)
	for _, want := range []string{
		"ACTA DE DESPACHO",                      // S5: the title of the act, not the model's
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

	// S5: the act keeps its own words on the model's sheet -- its title and its date label -- and
	// never borrows the model's, because a transfer is neither a delivery note nor a sale.
	for _, absent := range []string{"NOTA DE ENTREGA", "Nota de entrega", "Fecha de venta"} {
		if strings.Contains(text, absent) {
			t.Errorf("the sheet borrows the model's copy %q:\n%s", absent, text)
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

// TestRenderPinsTheCartaSheet pins S1 on the act: the Carta page of the reference models,
// 612x792 pt, with a 72 pt content margin on each side, so nothing is ever drawn outside the
// 72..540 pt usable band.
func TestRenderPinsTheCartaSheet(t *testing.T) {
	data := renderOK(t, smallDocument())
	stream := contentStream(t, data)

	if !bytes.Contains(data, []byte("/MediaBox [0 0 612.00 792.00]")) {
		t.Fatalf("the sheet is not Carta portrait (612x792 pt)")
	}
	left, right := band(t, stream)
	if math.Abs(left-72) > 0.01 {
		t.Fatalf("the sheet draws from %.2f pt, want the 72 pt content margin", left)
	}
	if math.Abs(right-540) > 0.01 {
		t.Fatalf("the sheet draws to %.2f pt, want the 540 pt right edge", right)
	}
}

// TestRenderEmbedsTheLogoTopRight pins S2: the real logo is embedded as the icon image and drawn
// 105 pt wide at the top right, in place of the wine square with the letter «L».
func TestRenderEmbedsTheLogoTopRight(t *testing.T) {
	data := renderOK(t, smallDocument())
	stream := contentStream(t, data)

	for _, want := range []string{
		"/Subtype /Image",
		"/Width 1616",
		"/Height 656",
		"/ColorSpace /DeviceRGB",
		"/BitsPerComponent 8",
	} {
		if !bytes.Contains(data, []byte(want)) {
			t.Fatalf("the sheet does not embed the logo: %q missing", want)
		}
	}
	placements := imageOp.FindAllStringSubmatch(stream, -1)
	if len(placements) != 1 {
		t.Fatalf("the sheet placed %d images, want exactly the one logo", len(placements))
	}
	width := parseNumber(t, placements[0][1])
	height := parseNumber(t, placements[0][2])
	x := parseNumber(t, placements[0][3])
	y := parseNumber(t, placements[0][4])
	if math.Abs(width-105) > 0.05 {
		t.Fatalf("the logo is %.2f pt wide, want 105", width)
	}
	if want := 105 * float64(paper.LogoHeightPx) / float64(paper.LogoWidthPx); math.Abs(height-want) > 0.05 {
		t.Fatalf("the logo is %.2f pt tall, want %.2f (the icon's 1616:656 aspect)", height, want)
	}
	if math.Abs(x+width-540) > 0.05 {
		t.Fatalf("the logo ends at %.2f pt, want the right margin at 540", x+width)
	}
	if top := 792 - (y + height); top < 0 || top > 34 {
		t.Fatalf("the logo sits %.2f pt from the top of the sheet, want it at the top", top)
	}
	if strings.Contains(stream, "(L)Tj") {
		t.Fatal("the sheet still draws the letter «L» of the wine square")
	}
}

// TestRenderPaintsTheRedPalette pins S3 on the act: the table heading is one 14 pt #C00000 band
// across the usable width with its titles in white, and the alternating rows are filled #F2F2F2.
// There is no red emphasis row in the closing block, because this paper moves no money and no
// figure of it is the one the document closes on.
func TestRenderPaintsTheRedPalette(t *testing.T) {
	data := renderOK(t, smallDocument())
	stream := contentStream(t, data)

	bands := redFill.FindAllStringSubmatch(stream, -1)
	if len(bands) != 1 {
		t.Fatalf("the sheet paints %d #C00000 bands, want only the table heading", len(bands))
	}
	head := bands[0]
	if got := parseNumber(t, head[1]); math.Abs(got-72) > 0.05 {
		t.Fatalf("the heading band starts at %.2f pt, want the 72 pt margin", got)
	}
	if got := parseNumber(t, head[3]); math.Abs(got-468) > 0.05 {
		t.Fatalf("the heading band is %.2f pt wide, want the usable 468", got)
	}
	if got := parseNumber(t, head[4]); math.Abs(got+14) > 0.05 {
		t.Fatalf("the heading band is %.2f pt tall, want the 14 pt of the models", -got)
	}
	for _, title := range []string{"Cant.", "Producto", "Detalle"} {
		if !whiteText(title).MatchString(stream) {
			t.Errorf("the heading does not draw %q in white over the red band", title)
		}
	}

	rows := greyFill.FindAllStringSubmatch(stream, -1)
	if len(rows) != 2 {
		t.Fatalf("the sheet filled %d alternating rows, want 2 of the 3 dispatched lines", len(rows))
	}
	for _, row := range rows {
		if got := parseNumber(t, row[1]); math.Abs(got-72) > 0.05 {
			t.Fatalf("an alternating row starts at %.2f pt, want the 72 pt margin", got)
		}
		if got := parseNumber(t, row[3]); math.Abs(got-468) > 0.05 {
			t.Fatalf("an alternating row is %.2f pt wide, want the usable 468", got)
		}
	}
}

// TestRenderClosesOnPlainTotalRows pins S5 on the closing block: the two figures of the act --
// how many lines and how many units -- are plain black on the paper, flush with the right margin,
// and never a red emphasis row: the model's red row says TOTAL A PAGAR, and a transfer moves no
// money.
func TestRenderClosesOnPlainTotalRows(t *testing.T) {
	data := renderOK(t, smallDocument())
	stream := contentStream(t, data)

	for _, want := range []string{"Líneas", "Total de unidades"} {
		if !strings.Contains(paperDrawn(data), want) {
			t.Fatalf("the closing block does not draw %q", want)
		}
		if whiteText(want).MatchString(stream) {
			t.Errorf("the closing row draws %q in white, so it is the red emphasis row of the models", want)
		}
	}
	// The total the model emphasises is money, and this paper has none.
	if strings.Contains(paperDrawn(data), "TOTAL A PAGAR") {
		t.Fatal("the sheet prints the model's money total")
	}
}

// TestRenderNamesTheDispatcherByUsername pins the paper of the same contract: a dispatch made by an
// account without a full name prints its username, never an empty gap, never "No registrado" and
// never a refusal.
func TestRenderNamesTheDispatcherByUsername(t *testing.T) {
	record := dispatchedRecord()
	record.Activity[2].Actor.DisplayName = ""
	record.Activity[2].Actor.Username = "marta"
	doc, err := transferact.From(record)
	if err != nil {
		t.Fatalf("From returned error for a dispatched transfer without a display name: %v", err)
	}
	data := renderOK(t, doc)
	text := drawn(data)

	if !strings.Contains(text, "Despachó marta") {
		t.Errorf("the sender line does not name the username:\n%s", text)
	}
	// The name is drawn: no blank sender, no placeholder.
	if strings.Contains(text, "Despachó ·") {
		t.Errorf("the sender line leaves the name empty:\n%s", text)
	}
	if strings.Contains(text, "No registrado") {
		t.Errorf("the sheet prints a placeholder instead of the person:\n%s", text)
	}
	if strings.Contains(text, "Marta Giménez") {
		t.Errorf("the sheet prints a display name the account does not have:\n%s", text)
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
		// The translated bytes of the drawing are checked too, so a word hidden from the
		// decoder is caught. The content stream is what the paper draws: the document also
		// carries the compressed logo, whose binary pixels are not words of the sheet.
		if strings.Contains(contentStream(t, data), absent) {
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

	// Measured on Carta: 23 rows fit under the facts of the first page and 27 under the header of
	// every later one, and the last page still holds its five remaining rows and its closing
	// block, so the longest act is eight sheets (23 + 6×27 + 5 = 190).
	const wantPages = 8
	pages := pageCount(data)
	if pages != wantPages {
		t.Fatalf("%d lines rendered on %d page(s), want %d", lines, pages, wantPages)
	}
	if !bytes.Contains(data, []byte("/Count 8")) {
		t.Fatal("the page tree does not declare the eight pages")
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

	// The counter counts every sheet: 1..8, each one stating the same total.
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

// TestRenderKeepsAShortActOnOnePage pins that pagination never invents a second sheet: on the
// narrower Carta band the eleven rows measured as the most that fit share one sheet with the
// closing block, and the twelfth row is the first that needs a second one.
func TestRenderKeepsAShortActOnOnePage(t *testing.T) {
	for _, lines := range []int{1, 8, 11} {
		data := renderOK(t, longDocument(lines))
		if got := pageCount(data); got != 1 {
			t.Errorf("%d lines rendered on %d page(s), want exactly one", lines, got)
		}
		if !bytes.Contains(data, []byte("P\xe1gina 1 de 1")) {
			t.Errorf("%d lines do not state Página 1 de 1", lines)
		}
	}
	if got := pageCount(renderOK(t, longDocument(12))); got != 2 {
		t.Errorf("12 lines rendered on %d page(s), want the two the measured boundary needs", got)
	}
}

// TestRenderGivesTheRowRoomForItsKind pins the row geometry: the product name and the kind under
// it are two separate lines with air between them, and the kind never sits on the rule that closes
// the row, which is what the artboard draws.
func TestRenderGivesTheRowRoomForItsKind(t *testing.T) {
	data := renderOK(t, smallDocument())
	sheet := glyphs(data)

	name := find(t, sheet, "ULTRACELL \xb7 U1R-550")
	kind := find(t, sheet, "Bater\xeda")
	if name.y <= kind.y {
		t.Fatalf("the kind is drawn above its product: name at %.2f, kind at %.2f", name.y, kind.y)
	}
	if got := name.y - kind.y; got < 2.6 {
		t.Errorf("the name and its kind are %.2fmm apart, want at least 2.6mm of air", got)
	}
	rule := nextRuleBelow(t, data, kind.y)
	if got := kind.y - rule; got < 1.6 {
		t.Errorf("the kind is %.2fmm above the rule that closes its row, want at least 1.6mm", got)
	}
	// The row is visibly taller than the rule that closes it.
	if got := rule; got >= name.y {
		t.Errorf("the row rule at %.2f is not under the product name at %.2f", got, name.y)
	}
}

// TestRenderTightensTheReferenceToItsComma pins the sender line: the reference and the comma that
// follows it are drawn with no gap between them, so the line reads "TR-418, Pedido de stock" and
// never "TR-418 , Pedido de stock".
func TestRenderTightensTheReferenceToItsComma(t *testing.T) {
	data := renderOK(t, smallDocument())
	sheet := glyphs(data)

	at := slices.IndexFunc(sheet, func(item glyph) bool {
		return item.text == "\xb7 Sucursal A \xb7 transferencia"
	})
	if at < 0 || at+2 >= len(sheet) {
		t.Fatalf("the sender line is missing from the sheet: %v", sheet[:min(len(sheet), 6)])
	}
	// The comma belongs to the run of the reference, so no space can ever land before it.
	reference, kind := sheet[at+1], sheet[at+2]
	if reference.text != "TR-418," || kind.text != "Pedido de stock" {
		t.Fatalf("the sender line reads %q %q, want the reference with its comma, then the kind",
			reference.text, kind.text)
	}
	for _, item := range sheet {
		if strings.HasPrefix(item.text, ",") {
			t.Fatalf("the comma is drawn on its own, so a gap precedes it: %q", item.text)
		}
	}
	// One space separates the comma from the kind, measured in the font it is drawn in.
	pdf := paper.Sheet()
	pdf.SetFont("Arial", "B", 9)
	width := pdf.GetStringWidth(reference.text)
	if gap := kind.x - (reference.x + width); gap < 0.5 || gap > 1.8 {
		t.Fatalf("the kind starts %.2fmm after the reference, want the width of one space", gap)
	}
	if !strings.Contains(drawn(data), "TR-418, Pedido de stock") {
		t.Fatalf("the drawn text does not read \"TR-418, Pedido de stock\": %s", drawn(data))
	}
}

// TestRenderFixesTheObservationsBox pins the closing layout: the box that is filled by hand has a
// fixed height on a page with room, so it never swallows half of the sheet, and the empty space
// lives between the box and the notes pinned at the foot.
func TestRenderFixesTheObservationsBox(t *testing.T) {
	for _, lines := range []int{1, 3, 8} {
		found := boxes(renderOK(t, longDocument(lines)), contentWidthMM)
		if len(found) != 1 {
			t.Fatalf("%d lines draw %d observation boxes, want exactly one", lines, len(found))
		}
		if height := found[0].top - found[0].bottom; height < 40 || height > 45 {
			t.Errorf("%d lines give the observations box %.1fmm, want 40 to 45mm", lines, height)
		}
	}
	// The notes and the two signatures are pinned at the foot, not right under the box: the empty
	// space of a short act lives between them.
	data := renderOK(t, smallDocument())
	box := boxes(data, contentWidthMM)[0]
	if height := box.top - box.bottom; height < 40 || height > 45 {
		t.Fatalf("the observations box measures %.1fmm, want 40 to 45mm", height)
	}
	note := findPrefix(t, glyphs(data), "Esta acta deja constancia")
	empty := box.bottom - note.y
	if empty < 20 {
		t.Fatalf("only %.1fmm separate the observations box from the notes, want the empty space of the sheet there", empty)
	}
}

// TestRenderMovesTheClosingBlockToItsOwnPage pins what an act too long for one page does: the rows
// fill the sheet, and when the closing block no longer fits it moves to a second page that lists no
// rows, so the table heading is never drawn over an empty table.
func TestRenderMovesTheClosingBlockToItsOwnPage(t *testing.T) {
	data := renderOK(t, longDocument(20))
	if got := pageCount(data); got != 2 {
		t.Fatalf("20 lines rendered on %d page(s), want two", got)
	}
	if got := bytes.Count(data, []byte("Detalle")); got != 1 {
		t.Fatalf("the table heading rendered %d times, want only on the page that lists rows", got)
	}
	if got := bytes.Count(data, []byte("Salida de mercader")); got != 2 {
		t.Fatalf("the stamp band rendered %d times on two pages", got)
	}
	if !bytes.Contains(data, []byte("P\xe1gina 2 de 2")) {
		t.Fatal("the closing page is not numbered")
	}
	last := bytes.LastIndex(data, []byte("PRODUCTO-020"))
	if bytes.Index(data, []byte("Total de unidades")) < last {
		t.Fatal("the closing block is drawn before the last line of the act")
	}
}

// streamBody matches the /Length entry that opens a stream, so a stream is sliced by its own
// length instead of by a delimiter one of its bytes could look like.
var streamBody = regexp.MustCompile(`/Length (\d+)>>\s*stream\r?\n`)

// contentStream returns the uncompressed drawing streams of the document: the ones that carry
// drawing or text operators, never the image or the font data.
func contentStream(t *testing.T, data []byte) string {
	t.Helper()
	var parts []string
	for _, match := range streamBody.FindAllSubmatchIndex(data, -1) {
		n, err := strconv.Atoi(string(data[match[2]:match[3]]))
		if err != nil || match[1]+n > len(data) {
			continue
		}
		body := string(data[match[1] : match[1]+n])
		if strings.Contains(body, " Td ") || strings.Contains(body, " re ") {
			parts = append(parts, body)
		}
	}
	return strings.Join(parts, "\n")
}

// imageOp matches one placed image: its size and its lower-left corner, in points.
var imageOp = regexp.MustCompile(`q ([0-9.]+) 0 0 ([0-9.]+) ([0-9.]+) ([0-9.]+) cm /I\w+ Do Q`)

// redFill matches one filled #C00000 rectangle of the content stream: fpdf paints it as
// 0.753 0 0 rg over its top-left corner and a negative height.
var redFill = regexp.MustCompile(`0\.753 0\.000 0\.000 rg\s+([0-9.]+) ([0-9.]+) ([0-9.]+) (-[0-9.]+) re f`)

// greyFill matches one filled #F2F2F2 rectangle of the content stream.
var greyFill = regexp.MustCompile(`0\.949 g\s+([0-9.]+) ([0-9.]+) ([0-9.]+) (-[0-9.]+) re f`)

// whiteText matches one drawn string painted white, which is what a red band carries.
func whiteText(value string) *regexp.Regexp {
	return regexp.MustCompile(`q 1\.000 g BT [0-9.]+ [0-9.]+ Td \(` + regexp.QuoteMeta(value) + `\)Tj ET Q`)
}

// outlined matches one rectangle of the content stream, and ruled one line, both with the
// operators that write their geometry.
var outlined = regexp.MustCompile(`([0-9.]+) [0-9.]+ ([0-9.]+) -?[0-9.]+ re `)

// ruled matches one stroked line of the content stream: its two end points.
var ruled = regexp.MustCompile(`([0-9.]+) [0-9.]+ m ([0-9.]+) [0-9.]+ l S`)

// band returns the leftmost and the rightmost point the sheet draws at, in points.
func band(t *testing.T, stream string) (float64, float64) {
	t.Helper()
	left, right := math.Inf(1), math.Inf(-1)
	for _, match := range outlined.FindAllStringSubmatch(stream, -1) {
		x, w := parseNumber(t, match[1]), parseNumber(t, match[2])
		left, right = math.Min(left, x), math.Max(right, x+w)
	}
	for _, match := range ruled.FindAllStringSubmatch(stream, -1) {
		x1, x2 := parseNumber(t, match[1]), parseNumber(t, match[2])
		left, right = math.Min(left, math.Min(x1, x2)), math.Max(right, math.Max(x1, x2))
	}
	return left, right
}

func parseNumber(t *testing.T, value string) float64 {
	t.Helper()
	v, err := strconv.ParseFloat(value, 64)
	if err != nil {
		t.Fatalf("unreadable number %q", value)
	}
	return v
}

// TestDumpPDFWritesNothing names the artifact helper: it is inert unless PAPEL_PDF_DUMP holds
// a path, so a normal run writes no file anywhere.
func TestDumpPDFWritesNothing(t *testing.T) {
	t.Setenv("PAPEL_PDF_DUMP", "")
	dumpPDF(t, []byte("%PDF-1.3"))
}

// dumpPDF writes the rendered sheet to PAPEL_PDF_DUMP when the variable holds a path, so the
// paper can be looked at: PAPEL_PDF_DUMP=/tmp/acta.pdf go -C apps/api test
// ./internal/transferact/ -run TestRenderPinsTheSheet. A normal run writes nothing.
func dumpPDF(t *testing.T, data []byte) {
	t.Helper()
	path := os.Getenv("PAPEL_PDF_DUMP")
	if path == "" {
		return
	}
	if err := os.WriteFile(path, data, 0o644); err != nil {
		t.Fatalf("PAPEL_PDF_DUMP: %v", err)
	}
	t.Logf("wrote %s (%d bytes)", path, len(data))
}

// contentWidthMM is the width of the text column of the sheet, restated so the test measures the
// same box the layout draws: the Carta band of 468 pt between the two 72 pt margins.
const contentWidthMM = 215.9 - 2*25.4

// Tail returns the last n bytes of the document, for failure messages.
func tail(data []byte, n int) string {
	if len(data) < n {
		return string(data)
	}
	return string(data[len(data)-n:])
}
