package warranty_test

import (
	"bytes"
	"fmt"
	"strings"
	"testing"

	"luson/api/internal/paper"
	"luson/api/internal/warranty"
)

// This file pins S6 on the three fixed copy blocks the certificate gains after its total: the
// nine-cause legend (four left, five right), the twelve-row monthly control table and the footer
// note. They are legal copy of the product, so the words are asserted literal, accent by accent,
// and each block is drawn once and only once -- a page break never repeats them.

// The copy of the three blocks, exactly as the model states it: the heading of the legend, its nine
// causes in the two columns of the paper (four left, five right), the heading of the control table
// with its six column titles, and the note that closes the sheet. The accent of "bateria" is
// missing in the model and the document copies the model, so it is missing here too.
var (
	legendHeading = "ESTA GARANTÍA SERÁ NULA POR:"
	legendLeft    = []string{
		"Fallas en el sistema eléctrico del vehículo",
		"Sobre carga del alternador, mayor a 14.5V",
		"Falta de carga del alternador, menor a 13.5V",
		"Instalar una batería de menor capacidad al que exige el fabricante del vehículo",
	}
	legendRight = []string{
		"Falta de mantenimiento de la batería",
		"Dejar el vehículo parado por meses provocando la sulfatación",
		"Mala instalación de la bateria",
		"Daños físicos o manipulación indebida",
		"Realizar mantenimiento en otros talleres de bateria",
	}
	controlHeading = "CONTROL MENSUAL DE MANTENIMIENTOS"
	controlTitles  = []string{"Fecha", "Alternador", "Arranque", "Densidad", "Observaciones", "Sello / Firma"}
	footerNote     = "NOTA: El mantenimiento o reclamo, se atenderá únicamente con este certificado"
)

// The three blocks as the sheet draws them: the copy of the model in the code page of the core font.
// The certificate is drawn through the cp1252 translator, so the bytes of the content stream are the
// single-byte form of every accent, and the UTF-8 copy above is the source they come from.
var (
	drawnLegendHeading   = "ESTA GARANTÍA SERÁ NULA POR:"
	drawnControlHeading  = "CONTROL MENSUAL DE MANTENIMIENTOS"
	drawnFooterNote      = "NOTA: El mantenimiento o reclamo, se atenderá únicamente con este certificado"
	drawnLegendFirstLeft = "Fallas en el sistema eléctrico del vehículo"
)

// TestRenderPrintsTheLegend pins the legend: its heading and its nine causes, in the two columns of
// the paper, each one drawn once.
func TestRenderPrintsTheLegend(t *testing.T) {
	data := renderOK(t, smallDocument())

	if !bytes.Contains(data, []byte(cp1252(drawnLegendHeading))) {
		t.Fatalf("the certificate does not print the legend heading %q", legendHeading)
	}
	for _, cause := range append(append([]string{}, legendLeft...), legendRight...) {
		// The cause is drawn as words: a column never clips the copy of the model, so the longest
		// one is wrapped by the renderer and every word of it reaches the sheet, accented words
		// included, in the single-byte form the core font draws.
		for _, word := range strings.Fields(cause) {
			if !bytes.Contains(data, []byte(cp1252(word))) {
				t.Fatalf("the legend lost the word %q of the cause %q", word, cause)
			}
		}
	}
	// The legend is drawn once, and its two columns are told apart by where they start.
	if got := bytes.Count(data, []byte(cp1252(drawnLegendHeading))); got != 1 {
		t.Fatalf("the legend heading rendered %d times, want exactly one", got)
	}
	stream := sheetContent(t, data)
	left := sheetTextPositions(t, stream, legendLeft[0])
	right := sheetTextPositions(t, stream, legendRight[0])
	if len(left) != 1 || len(right) != 1 {
		t.Fatalf("the two columns of the legend are drawn %d and %d times", len(left), len(right))
	}
	if right[0] <= left[0] {
		t.Fatalf("the second column of the legend starts at %.2f pt, not right of the first at %.2f",
			right[0], left[0])
	}
}

// TestRenderPrintsTheTwelveRowControlTable pins the control table: its heading, its six column
// titles and exactly twelve empty rows -- a ruled grid with no text inside it.
func TestRenderPrintsTheTwelveRowControlTable(t *testing.T) {
	data := renderOK(t, smallDocument())
	stream := sheetContent(t, data)

	if got := bytes.Count(data, []byte(cp1252(drawnControlHeading))); got != 1 {
		t.Fatalf("the control heading rendered %d times, want exactly one", got)
	}
	for _, title := range controlTitles {
		if !strings.Contains(stream, fmt.Sprintf("(%s)Tj", title)) {
			t.Fatalf("the control table does not head the column %q", title)
		}
	}

	// Every row of the grid is ruled across the usable band, so the rules of the control table are the
	// horizontals drawn between its own heading and the note that follows it: one over the titles,
	// one under them and one that closes each of the twelve empty rows.
	rows := controlRowsOf(t, stream)
	if len(rows) != 12 {
		t.Fatalf("the control table drew %d empty rows, want the twelve months of the model", len(rows))
	}

	// The rows are empty: no string is drawn inside them, so the sheet is a grid a hand fills in
	// instead of a table the system filled.
	grid := stream[strings.Index(stream, "("+drawnControlHeading+")Tj"):strings.Index(stream, "("+drawnFooterNote+")Tj")]
	grid = strings.ReplaceAll(grid, "("+drawnControlHeading+")Tj", "")
	for _, title := range controlTitles {
		grid = strings.ReplaceAll(grid, fmt.Sprintf("(%s)Tj", title), "")
	}
	if drawn := betweenBrackets(grid); len(drawn) != 0 {
		t.Fatalf("the control table drew %d strings of its own: %v", len(drawn), drawn)
	}
}

// controlBand returns the left and right edge of the control table in points, read from the rule
// that closes its heading: the grid spans the usable band.
func controlBand(t *testing.T, stream string) (float64, float64, bool) {
	t.Helper()
	for _, line := range strings.Split(stream, "\n") {
		if !strings.Contains(line, " l S ") {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) < 6 {
			continue
		}
		x1, x2 := sheetNumber(t, fields[0]), sheetNumber(t, fields[3])
		if x2-x1 > 400 {
			return x1, x2, true
		}
	}
	return 0, 0, false
}

// betweenBrackets returns the literal strings a content stream draws, which is the text a reader of
// the PDF actually sees.
func betweenBrackets(stream string) []string {
	var drawn []string
	for {
		open := strings.Index(stream, "(")
		if open < 0 {
			return drawn
		}
		close := strings.Index(stream[open:], ")Tj")
		if close < 0 {
			return drawn
		}
		drawn = append(drawn, stream[open+1:open+close])
		stream = stream[open+close+3:]
	}
}

// TestRenderPrintsTheFooterNote pins the note that closes the certificate: the copy of the model,
// verbatim, drawn once and last.
func TestRenderPrintsTheFooterNote(t *testing.T) {
	data := renderOK(t, smallDocument())
	if !bytes.Contains(data, []byte(cp1252(drawnFooterNote))) {
		t.Fatalf("the certificate does not print the closing note %q", footerNote)
	}
	if got := bytes.Count(data, []byte(cp1252(drawnFooterNote))); got != 1 {
		t.Fatalf("the closing note rendered %d times, want exactly one", got)
	}
}

// TestRenderPrintsTheClosingBlocksAfterTheTotal pins the order of the closing copy of S6: the
// legend, the control table and the note follow the payments block and the total, which is what the
// model does and what a person reading the paper expects.
func TestRenderPrintsTheClosingBlocksAfterTheTotal(t *testing.T) {
	data := renderOK(t, smallDocument())
	totalAt := bytes.Index(data, []byte("Total: Bs 85.000,00"))
	legendAt := bytes.Index(data, []byte(cp1252(drawnLegendHeading)))
	controlAt := bytes.Index(data, []byte(cp1252(drawnControlHeading)))
	noteAt := bytes.Index(data, []byte(cp1252(drawnFooterNote)))
	if totalAt < 0 || legendAt < 0 || controlAt < 0 || noteAt < 0 {
		t.Fatalf("the document lost a block: total %d, legend %d, control %d, note %d",
			totalAt, legendAt, controlAt, noteAt)
	}
	if legendAt < totalAt {
		t.Fatal("the legend is printed before the total")
	}
	if !(legendAt < controlAt && controlAt < noteAt) {
		t.Fatalf("the closing copy is out of order: legend %d, control %d, note %d",
			legendAt, controlAt, noteAt)
	}
}

// TestRenderDrawsTheClosingBlocksOnce pins that the three fixed blocks are furniture of the
// document and not of the page: a long sale paginates them once, on the sheet they fit on, and a
// page break never repeats the legal copy.
func TestRenderDrawsTheClosingBlocksOnce(t *testing.T) {
	doc := linesDocument(190)

	data := renderOK(t, doc)
	pages := pageCount(data)
	if pages < 6 {
		t.Fatalf("190 lines rendered on %d page(s), want at least the six pages of the Carta sheet", pages)
	}
	for _, once := range []string{drawnLegendHeading, drawnControlHeading, drawnFooterNote, drawnLegendFirstLeft} {
		if got := bytes.Count(data, []byte(cp1252(once))); got != 1 {
			t.Fatalf("%q rendered %d times on %d page(s), want exactly one", once, got, pages)
		}
	}
}

// TestRenderStartsTheClosingBlocksOnAFreshPageAsAWhole pins the layout rule of S6: when the three
// blocks do not fit under the total they open a fresh page together, and the legend, its control
// table and the note are never split by a page break.
func TestRenderStartsTheClosingBlocksOnAFreshPageAsAWhole(t *testing.T) {
	// S6's closing copy is about 74 mm tall -- the legend, the twelve-row grid and the note -- so it no
	// longer fits under a total that already sits low on the sheet. The measured boundary on the Carta
	// sheet is 54 rows, where the copy still closes the page, and 55, where the payments and the total
	// fit but the copy does not and the three blocks open the third page as one.
	doc := linesDocument(closingPageFixtureLines)

	data := renderOK(t, doc)
	pages := pageCount(data)
	totalAt := bytes.Index(data, []byte("Total: Bs 85.000,00"))
	legendAt := bytes.Index(data, []byte(cp1252(drawnLegendHeading)))
	if totalAt < 0 || legendAt < 0 {
		t.Fatalf("the document lost the total (%d) or the legend (%d)", totalAt, legendAt)
	}
	if legendAt < totalAt {
		t.Fatal("the legend is printed before the total")
	}
	// The blocks open a page: the document header of that page sits between the total and the
	// legend.
	if !bytes.Contains(data[totalAt:legendAt], []byte("Sucursal Centro")) {
		t.Fatal("the closing copy did not open a fresh page although it did not fit under the total")
	}
	// Nothing of the page furniture is drawn inside the closing copy, so it was not split: neither the
	// header of a page nor the heading of the sold table, whose red band would be redrawn by a break.
	between := data[legendAt:]
	for _, split := range []string{"Sucursal Centro", "Polaridad"} {
		if bytes.Contains(between, []byte(split)) {
			t.Fatalf("the closing copy was split by a page break: found %q inside it", split)
		}
	}
	if pages != 3 {
		t.Fatalf("the fixture rendered on %d page(s), want the three of the reservation", pages)
	}
	// The row that turns the page leaves the copy on a sheet of its own: the same fixture one row
	// shorter keeps the copy under the total, so the fixture is the row past the boundary.
	short := linesDocument(closingPageFixtureLines - 1)
	data = renderOK(t, short)
	if got := pageCount(data); got != 2 {
		t.Fatalf("%d rows rendered on %d page(s), want the two where the copy still fits",
			closingPageFixtureLines-1, got)
	}
	if at := bytes.Index(data, []byte(cp1252(drawnLegendHeading))); at < 0 {
		t.Fatal("the shorter fixture lost the closing copy")
	} else if bytes.Contains(data[at:], []byte("Sucursal Centro")) {
		t.Fatal("the shorter fixture moved the closing copy to a page of its own although it fits")
	}
}

// TestRenderKeepsTheClosingBlocksOnTheLastPage pins the other side of the layout rule: a sale whose
// last page has room keeps the closing copy on it, so a short certificate stays one sheet and a
// long one does not waste a page.
func TestRenderKeepsTheClosingBlocksOnTheLastPage(t *testing.T) {
	data := renderOK(t, smallDocument())
	if got := pageCount(data); got != 1 {
		t.Fatalf("a one-unit sale rendered on %d page(s), want the one Carta sheet", got)
	}
	totalAt := bytes.Index(data, []byte("Total: Bs 85.000,00"))
	legendAt := bytes.Index(data, []byte(cp1252(drawnLegendHeading)))
	if totalAt < 0 || legendAt < 0 || legendAt < totalAt {
		t.Fatal("a one-unit sale does not carry the closing copy under its total")
	}
}

// TestRenderSurvivesTheClosingCopyAccents pins that the copy of the model crosses the cp1252
// translation intact: every accented word of the three blocks is drawn in its single-byte form, and
// none of them reaches the sheet as UTF-8, which the core font would draw as rubbish.
func TestRenderSurvivesTheClosingCopyAccents(t *testing.T) {
	data := renderOK(t, smallDocument())
	for _, want := range [][]byte{
		[]byte("GARANT\xcdA SER\xc1 NULA POR:"),
		[]byte("el\xe9ctrico"),
		[]byte("veh\xedculo"),
		[]byte("bater\xeda"),
		[]byte("sulfataci\xf3n"),
		[]byte("instalaci\xf3n"),
		[]byte("f\xedsicos"),
		[]byte("manipulaci\xf3n"),
		[]byte("atender\xe1 \xfanicamente"),
		[]byte("certificado"),
	} {
		if !bytes.Contains(data, want) {
			t.Fatalf("the closing copy does not draw %q", want)
		}
	}
	for _, utf8 := range [][]byte{
		[]byte("Garantía"), []byte("eléctrico"), []byte("batería"), []byte("vehículo"),
	} {
		if bytes.Contains(data, utf8) {
			t.Fatalf("the copy reached the sheet as UTF-8 instead of cp1252: %q", utf8)
		}
	}
}

var _ = warranty.Money("")

// closingPageFixtureLines is the first number of sold units whose page leaves no room for the closing
// copy, measured on the Carta sheet: 54 units still close on the page of their total and 55 need a
// third sheet for the legend, the control table and the note.
const closingPageFixtureLines = 55

// cp1252 returns the bytes a text reaches the content stream as: the core font of the certificate is
// drawn through the cp1252 translator, so an accented word of the copy is one byte per character and
// not the two of its UTF-8 form. A rune outside the code page is written as itself, so the assertion
// fails loudly instead of searching for a byte that could never be drawn.
func cp1252(value string) string {
	var b strings.Builder
	for _, r := range value {
		switch {
		case r < 0x80:
			b.WriteByte(byte(r))
		case r >= 0xa0 && r <= 0xff:
			b.WriteByte(byte(r))
		default:
			encoded, ok := cp1252Encode[r]
			if !ok {
				b.WriteRune(r)
				continue
			}
			b.WriteByte(encoded)
		}
	}
	return b.String()
}

// cp1252Encode is the 0x80..0x9f block of cp1252 in reverse: the rune of the code page and the byte
// that draws it. The rest of the code page is Latin-1 and needs no table.
var cp1252Encode = map[rune]byte{
	'€': 0x80, '‚': 0x82, 'ƒ': 0x83, '„': 0x84, '…': 0x85, '†': 0x86, '‡': 0x87,
	'ˆ': 0x88, '‰': 0x89, 'Š': 0x8a, '‹': 0x8b, 'Œ': 0x8c, 'Ž': 0x8e,
	'‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97,
	'˜': 0x98, '™': 0x99, 'š': 0x9a, '›': 0x9b, 'œ': 0x9c, 'ž': 0x9e, 'Ÿ': 0x9f,
}

// controlRowsOf returns the twelve empty rows of the control table as the sheet draws them, so a test
// counts the rows it sees instead of assuming the number the renderer holds.
func controlRowsOf(t *testing.T, stream string) []string {
	t.Helper()
	grid := stream[strings.Index(stream, "("+drawnControlHeading+")Tj"):strings.Index(stream, "("+drawnFooterNote+")Tj")]
	usable := paper.ContentWidthMM * 72 / 25.4
	var rows []string
	for _, line := range strings.Split(grid, "\n") {
		fields := strings.Fields(line)
		if len(fields) != 7 || fields[2] != "m" || fields[5] != "l" {
			continue
		}
		if sheetNumber(t, fields[3])-sheetNumber(t, fields[0]) < usable-0.05 {
			continue
		}
		rows = append(rows, line)
	}
	// The rule over the titles and the one under them are not rows: the twelve rows come after them.
	if len(rows) < 2 {
		return nil
	}
	return rows[2:]
}
