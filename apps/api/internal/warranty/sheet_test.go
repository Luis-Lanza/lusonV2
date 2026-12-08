package warranty_test

import (
	"bytes"
	"fmt"
	"math"
	"os"
	"regexp"
	"strconv"
	"strings"
	"testing"

	"luson/api/internal/paper"
	"luson/api/internal/warranty"
)

// This file pins the paper of the certificate (S1-S3): the Carta sheet of the reference models,
// the real logo top right in place of the wine square, the red heading band and the alternating
// rows of the palette. It says nothing about what the document says: the words of the
// certificate are pinned by warranty_test.go, and T3a does not touch them.

// sheetStreamLength matches the /Length entry that opens a stream, so a stream is sliced by its
// own length instead of by a delimiter one of its bytes could look like.
var sheetStreamLength = regexp.MustCompile(`/Length (\d+)>>\s*stream\r?\n`)

// sheetPrintable reports whether a stream is drawing operators and text rather than the binary
// of the embedded logo or of a font file: a drawing stream is text, so it carries no control byte.
func sheetPrintable(data []byte) bool {
	for _, c := range data {
		if c < 0x09 || (c > 0x0d && c < 0x20) || c == 0x7f {
			return false
		}
	}
	return true
}

// sheetContent returns the uncompressed drawing streams of the document: the ones that carry
// drawing or text operators, never the image or the font data.
func sheetContent(t *testing.T, data []byte) string {
	t.Helper()
	var parts []string
	for _, match := range sheetStreamLength.FindAllSubmatchIndex(data, -1) {
		n, err := strconv.Atoi(string(data[match[2]:match[3]]))
		if err != nil || match[1]+n > len(data) {
			continue
		}
		raw := data[match[1] : match[1]+n]
		if !sheetPrintable(raw) {
			continue
		}
		// The stream is decoded one rune per byte, which is the code page the core font draws: the
		// accent of a drawn word is then the rune of the same name, so the copy of the model can be
		// asserted as the text it is instead of as its cp1252 bytes.
		body := codePage(raw)
		if strings.Contains(body, " Td ") || strings.Contains(body, " re ") {
			parts = append(parts, body)
		}
	}
	return strings.Join(parts, "\n")
}

// codePage reads a content stream as one rune per drawn byte, which is the code page of the core
// font: cp1252. A drawn accent is then the rune the copy is written with, so a test asserts the text
// of the paper and not the bytes of its encoding.
func codePage(raw []byte) string {
	runes := make([]rune, 0, len(raw))
	for _, b := range raw {
		switch {
		case b < 0x80:
			runes = append(runes, rune(b))
		case b < 0xa0:
			// The 32 bytes cp1252 places outside Latin-1.
			runes = append(runes, cp1252Special[b-0x80])
		default:
			// From 0xa0 up, cp1252 is Latin-1: the byte is the rune.
			runes = append(runes, rune(b))
		}
	}
	return string(runes)
}

// cp1252Special is the 0x80..0x9f block of cp1252. The five bytes the encoding leaves undeclared
// keep the rune of their own value, so no drawn byte is ever dropped from the stream a test reads.
var cp1252Special = [32]rune{
	0x20AC, 0x81, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021,
	0x02C6, 0x2030, 0x0160, 0x2039, 0x0152, 0x8D, 0x017D, 0x8F,
	0x90, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014,
	0x02DC, 0x2122, 0x0161, 0x203A, 0x0153, 0x9D, 0x017E, 0x0178,
}

// The geometry and the palette of the paper as the content stream writes them: a filled #C00000
// rectangle, the #F2F2F2 fill of an alternate row, one placed image, one rectangle and one
// stroked line.
var (
	sheetRedBand  = regexp.MustCompile(`0\.753 0\.000 0\.000 rg\s+([0-9.]+) ([0-9.]+) ([0-9.]+) (-?[0-9.]+) re f`)
	sheetGreyRow  = regexp.MustCompile(`0\.949 g\s+([0-9.]+) ([0-9.]+) ([0-9.]+) (-?[0-9.]+) re f`)
	sheetImageOp  = regexp.MustCompile(`q ([0-9.]+) 0 0 ([0-9.]+) ([0-9.]+) ([0-9.]+) cm /I\w+ Do Q`)
	sheetOutlined = regexp.MustCompile(`([0-9.]+) [0-9.]+ ([0-9.]+) -?[0-9.]+ re `)
	sheetRuled    = regexp.MustCompile(`([0-9.]+) [0-9.]+ m ([0-9.]+) [0-9.]+ l S`)
	sheetPaintOp  = regexp.MustCompile(`([0-9.]+) ([0-9.]+) ([0-9.]+) (rg|RG)`)
)

// sheetWhiteText matches one drawn string painted white, which is what a red band carries.
func sheetWhiteText(value string) *regexp.Regexp {
	return regexp.MustCompile(`q 1\.000 g BT [0-9.]+ [0-9.]+ Td \(` + regexp.QuoteMeta(value) + `\)Tj ET Q`)
}

// sheetTextPosition matches one drawn string together with the point it is drawn at, so the
// place of a heading inside its column can be read off the stream.
func sheetTextPosition(value string) *regexp.Regexp {
	return regexp.MustCompile(`BT ([0-9.]+) ([0-9.]+) Td \(` + regexp.QuoteMeta(value) + `\)Tj ET`)
}

// sheetNumber reads one number of the content stream.
func sheetNumber(t *testing.T, value string) float64 {
	t.Helper()
	v, err := strconv.ParseFloat(value, 64)
	if err != nil {
		t.Fatalf("unreadable number %q", value)
	}
	return v
}

// sheetBand returns the leftmost and the rightmost point the sheet draws at, in points.
func sheetBand(t *testing.T, stream string) (float64, float64) {
	t.Helper()
	left, right := math.Inf(1), math.Inf(-1)
	for _, match := range sheetOutlined.FindAllStringSubmatch(stream, -1) {
		x, w := sheetNumber(t, match[1]), sheetNumber(t, match[2])
		left, right = math.Min(left, x), math.Max(right, x+w)
	}
	for _, match := range sheetRuled.FindAllStringSubmatch(stream, -1) {
		x1, x2 := sheetNumber(t, match[1]), sheetNumber(t, match[2])
		left, right = math.Min(left, math.Min(x1, x2)), math.Max(right, math.Max(x1, x2))
	}
	return left, right
}

// sheetColumnTitles is the table of the certificate in the order of its columns: the headings of T3a
// with the two the certificate gains (S6) between the battery identity and the term. It is stated
// once here, so the palette, the geometry and the width sum all read the same table.
var sheetColumnTitles = []string{"Marca", "Modelo", "Capacidad", "Polaridad", "CODIGO", "Vence", "Plazo", "Subtotal"}

// stripedDocument is a sale of three batteries, so the alternating fill of the table has two
// shaded rows and one plain row to be told apart.
func stripedDocument() warranty.Document {
	doc := smallDocument()
	doc.Lines = []warranty.Line{
		{Brand: "YUASA", Model: "YTX7A-BS", Capacity: "12.0", Polarity: "L",
			SerialNumber: "SERIE-A", WarrantyMonths: months(12), Subtotal: "30000.00"},
		{Brand: "TOYO", Model: "NS60L", Capacity: "45.0", Polarity: "R",
			SerialNumber: "SERIE-B", WarrantyMonths: months(6), Subtotal: "30000.00"},
		{Brand: "WILLARD", Model: "NS40ZL", Capacity: "35.0", Polarity: "L",
			SerialNumber: "SERIE-C", WarrantyMonths: months(9), Subtotal: "25000.00"},
	}
	doc.Total = "85000.00"
	doc.Payments = []warranty.Payment{{Method: "cash", Amount: "85000.00"}}
	return doc
}

// TestRenderPinsTheCartaSheet pins S1 on the certificate: the Carta page of the reference
// models, 612x792 pt, with a 72 pt content margin on each side, so nothing is ever drawn
// outside the 72..540 pt usable band.
func TestRenderPinsTheCartaSheet(t *testing.T) {
	data := renderOK(t, stripedDocument())
	dumpPDF(t, data)

	if !bytes.Contains(data, []byte("/MediaBox [0 0 612.00 792.00]")) {
		t.Fatalf("the sheet is not Carta portrait (612x792 pt)")
	}
	left, right := sheetBand(t, sheetContent(t, data))
	if math.Abs(left-72) > 0.01 {
		t.Fatalf("the sheet draws from %.2f pt, want the 72 pt content margin", left)
	}
	if math.Abs(right-540) > 0.01 {
		t.Fatalf("the sheet draws to %.2f pt, want the 540 pt right edge", right)
	}
}

// TestRenderEmbedsTheLogoTopRight pins S2 on the certificate: the paper drew no logo at all, so
// the real icon is embedded and drawn 105 pt wide at the top right, flush with the margin.
func TestRenderEmbedsTheLogoTopRight(t *testing.T) {
	data := renderOK(t, smallDocument())
	stream := sheetContent(t, data)

	for _, want := range []string{
		"/Subtype /Image",
		"/Width 1616",
		"/Height 656",
		"/ColorSpace /DeviceRGB",
		"/BitsPerComponent 8",
	} {
		if !bytes.Contains(data, []byte(want)) {
			t.Fatalf("the certificate does not embed the logo: %q missing", want)
		}
	}
	placements := sheetImageOp.FindAllStringSubmatch(stream, -1)
	if len(placements) != 1 {
		t.Fatalf("the sheet placed %d images, want exactly the one logo", len(placements))
	}
	width := sheetNumber(t, placements[0][1])
	height := sheetNumber(t, placements[0][2])
	x := sheetNumber(t, placements[0][3])
	y := sheetNumber(t, placements[0][4])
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
	// This paper drew no wine square before, so there is no letter of a square to be gone: the
	// only «L» of the sheet is the polarity of the sold battery, and it is drawn once.
	if got := strings.Count(stream, "(L)Tj"); got != 1 {
		t.Fatalf("the sheet draws the letter «L» %d times, want only the polarity of the unit", got)
	}
}

// TestRenderPaintsTheRedPalette pins S3 on the certificate: the table heading is one 14 pt
// #C00000 band across the usable width with its titles in white, and the alternating rows are
// filled #F2F2F2. The total closes on the red band of the paper, and its single line still reads
// "Total: Bs …": this paper closes on one figure, not on the block of the models.
func TestRenderPaintsTheRedPalette(t *testing.T) {
	data := renderOK(t, stripedDocument())
	stream := sheetContent(t, data)

	bands := sheetRedBand.FindAllStringSubmatch(stream, -1)
	// The heading band and the closing row of the total, and nothing else.
	if len(bands) != 2 {
		t.Fatalf("the sheet painted %d #C00000 bands, want the table head and the total:\n%s",
			len(bands), stream)
	}
	head := bands[0]
	if got := sheetNumber(t, head[1]); math.Abs(got-72) > 0.05 {
		t.Fatalf("the heading band starts at %.2f pt, want the 72 pt margin", got)
	}
	if got := sheetNumber(t, head[3]); math.Abs(got-468) > 0.05 {
		t.Fatalf("the heading band is %.2f pt wide, want the usable 468", got)
	}
	if got := math.Abs(sheetNumber(t, head[4])); math.Abs(got-14) > 0.05 {
		t.Fatalf("the heading band is %.2f pt tall, want the 14 pt of the models", got)
	}
	for _, title := range sheetColumnTitles {
		if !sheetWhiteText(title).MatchString(stream) {
			t.Errorf("the heading does not draw %q in white over the red band", title)
		}
	}

	// The three lines of the fixture are shaded on the first and the third row, so the reading
	// line of the table is marked exactly twice.
	rows := sheetGreyRow.FindAllStringSubmatch(stream, -1)
	if len(rows) != 2 {
		t.Fatalf("the sheet filled %d alternating rows, want 2 of the 3 sold lines", len(rows))
	}
	for _, row := range rows {
		if got := sheetNumber(t, row[1]); math.Abs(got-72) > 0.05 {
			t.Fatalf("an alternating row starts at %.2f pt, want the 72 pt margin", got)
		}
		if got := sheetNumber(t, row[3]); math.Abs(got-468) > 0.05 {
			t.Fatalf("an alternating row is %.2f pt wide, want the usable 468", got)
		}
	}

	// The total closes the document on the last red band of the sheet, flush with the right
	// margin, and its one line is drawn in white.
	closing := bands[len(bands)-1]
	if start, width := sheetNumber(t, closing[1]), sheetNumber(t, closing[3]); math.Abs(start+width-540) > 0.05 {
		t.Fatalf("the closing row ends at %.2f pt, want the right margin at 540", start+width)
	}
	if !sheetWhiteText("Total: Bs 85.000,00").MatchString(stream) {
		t.Error("the closing row does not draw the stored total in white")
	}

	// S3: the divergence is fixed. The old wine was #7A1F2B and #7A1F3D.
	for _, stray := range []string{"0.478 0.122 0.169", "0.478 0.122 0.239"} {
		if bytes.Contains(data, []byte(stray)) {
			t.Fatalf("the certificate still paints a wine of the screens: found %q", stray)
		}
	}
	for _, match := range sheetPaintOp.FindAllStringSubmatch(stream, -1) {
		r, g, b := sheetNumber(t, match[1]), sheetNumber(t, match[2]), sheetNumber(t, match[3])
		if math.Abs(r-122.0/255) < 0.001 && math.Abs(g-31.0/255) < 0.001 {
			t.Fatalf("the certificate still paints the wine of the screens: %q", match[0])
		}
		if math.Abs(r-122.0/255) < 0.001 && math.Abs(b-61.0/255) < 0.001 {
			t.Fatalf("the certificate still paints the wine of the screens: %q", match[0])
		}
	}
}

// TestRenderColumnsFillTheUsableBand pins the geometry of the table: the eight columns are
// measured for the usable band of the Carta page, so their widths add up to
// paper.ContentWidthMM exactly and the heading band never ends short of, or past, the table it
// heads. The bottom rule of one battery row writes the eight widths as eight consecutive
// segments, which is where the sum is read: it starts at the 72 pt margin and ends at the 540 pt
// right edge with no gap and no overlap.
func TestRenderColumnsFillTheUsableBand(t *testing.T) {
	data := renderOK(t, smallDocument())
	stream := sheetContent(t, data)

	usable := paper.ContentWidthMM * 72 / 25.4
	if math.Abs(usable-468) > 0.05 {
		t.Fatalf("the usable band is %.2f pt, want the 468 pt of the models", usable)
	}

	// The certificate closes with the control table of S6, which is a ruled grid of its own, so the
	// segments of the sold table are read above the legend that opens the closing copy.
	sale := stream
	// The marker is an ASCII tail of the legend heading: the stream carries the heading in the code
	// page of the core font, so the accented copy of the source is not the bytes that were drawn.
	if at := strings.Index(stream, "NULA POR:)Tj"); at >= 0 {
		sale = stream[:at]
	}
	// The bottom rule of one cell never spans the whole band, so the segments of the row are told
	// apart from the rule that closes the header.
	type segment struct{ from, to float64 }
	var segments []segment
	for _, match := range sheetRuled.FindAllStringSubmatch(sale, -1) {
		from, to := sheetNumber(t, match[1]), sheetNumber(t, match[2])
		if to-from <= 0 || to-from >= 300 {
			continue
		}
		segments = append(segments, segment{from: from, to: to})
	}
	if len(segments) != len(sheetColumnTitles) {
		t.Fatalf("the row rule was written as %d segments, want one per column of the table", len(segments))
	}
	// The segments are contiguous: each one starts where the previous one ended.
	previous := 0.0
	for i, seg := range segments {
		if i == 0 {
			if math.Abs(seg.from-72) > 0.05 {
				t.Fatalf("the table starts at %.2f pt, want the 72 pt content margin", seg.from)
			}
		} else if math.Abs(seg.from-previous) > 0.05 {
			t.Fatalf("column %d starts at %.2f pt, want it where column %d ended (%.2f)",
				i+1, seg.from, i, previous)
		}
		if seg.to <= seg.from {
			t.Fatalf("column %d is %.2f pt wide, want a positive width", i+1, seg.to-seg.from)
		}
		previous = seg.to
	}
	if math.Abs(previous-540) > 0.05 {
		t.Fatalf("the eight columns end at %.2f pt, want the 540 pt right edge: their widths must "+
			"add up to the usable band exactly", previous)
	}

	// Every heading is drawn inside the band, in the order of the columns.
	for _, title := range sheetColumnTitles {
		match := sheetTextPosition(title).FindStringSubmatch(sale)
		if match == nil {
			t.Fatalf("the heading does not draw %q", title)
		}
		x := sheetNumber(t, match[1])
		if x < 72 || x > 540 {
			t.Fatalf("the heading %q is drawn at %.2f pt, outside the 72..540 pt band", title, x)
		}
	}
}

// TestRenderPaginatesOnTheCartaSheet pins the two capacities of the Carta sheet, each measured on this
// geometry and each stated with its own arithmetic, so a change of the geometry that silently moves
// one of them fails.
//
// The ROW capacity of a page is unaffected by the closing copy of S6: the per-row fit (warranty.go,
// the loop over doc.Lines) knows only the row height and the bottom margin, and never reserves the
// blocks. The first page starts its table at 63.44 mm -- marginTop 40 + three customer lines of 5.5 +
// the 2 mm gap + the 4.94 mm band of the table head -- and a page ends at 261.40 mm, so it holds
// (261.40-63.44)/5.0 = 39 rows, and every later page, which starts at 40 mm under its own header,
// holds (261.40-44.94)/5.0 = 43.
//
// The ONE-SHEET capacity is what the closing copy changed. A whole certificate on one sheet also needs
// the payments block (2 + 5.5 + 5.5 + 1 + 5.4 = 19.40 mm for one cash payment) and the three fixed
// blocks (4 + 4.6 + 5*3.4 + 4 + 5 + 4.94 + 12*6 + 4 + 4 = 119.54 mm, five lines of legend being the
// taller column at half the usable band), so 11 rows fit (63.44 + 55 + 19.40 + 119.54 = 257.38) and 12
// do not (262.38 > 261.40): the twelfth row keeps the sheet and the copy opens the second one.
//
// Measured on 2026-12-08 with a probe over 10..200 rows on this geometry, which is the same statement
// the assertions below make: `go -C apps/api test ./internal/warranty/ -run TestRenderPaginatesOnTheCartaSheet`.
func TestRenderPaginatesOnTheCartaSheet(t *testing.T) {
	// A whole certificate of one cash payment that stays on one sheet, and the first count that needs
	// a second one for its closing copy.
	const oneSheetRows = 11

	if got := pageCount(renderOK(t, linesDocument(oneSheetRows))); got != 1 {
		t.Fatalf("%d rows rendered on %d page(s), want the one page of a whole certificate",
			oneSheetRows, got)
	}
	data := renderOK(t, linesDocument(oneSheetRows+1))
	pages := pageCount(data)
	if pages != 2 {
		t.Fatalf("%d rows rendered on %d page(s), want the second sheet its closing copy opens",
			oneSheetRows+1, pages)
	}
	// The heading of the table is redrawn on every page that lists a row, so the rows of a loose sheet
	// stay readable on their own. The page that carries the closing copy lists no row and heads no
	// table, so it is not one of them.
	if rows, heads := sheetRowPages(t, data), sheetHeadPages(t, data); !sameCount(rows, heads) {
		t.Fatalf("the table head was drawn on %d page(s) and rows on %d: every page that lists a row "+
			"must head its table", heads, rows)
	}
	for i := 1; i <= oneSheetRows+1; i++ {
		model := fmt.Sprintf("MODELO-%03d", i)
		if got := bytes.Count(data, []byte(model)); got != 1 {
			t.Fatalf("row %d rendered %d times, want exactly one", i, got)
		}
	}

	// The row capacity of a page, which the closing copy does not touch: the first page of a long sale
	// holds 39 rows and the next one 43, so a 190-line sale is five sheets of rows and a sixth for the
	// copy.
	long := renderOK(t, linesDocument(190))
	if got := pageCount(long); got != 6 {
		t.Fatalf("190 rows rendered on %d page(s), want five of rows and one for the copy", got)
	}
	counts := sheetRowCounts(t, long)
	if len(counts) < 6 || counts[0] != 39 || counts[1] != 43 || counts[5] != 0 {
		t.Fatalf("the rows per page are %v, want 39 on the first sheet, 43 on the next and none on "+
			"the sheet of the closing copy", counts)
	}
}

// linesDocument is one sale of the requested number of units, each one distinct so a row can be
// counted in the rendered bytes, sold with a single cash payment.
func linesDocument(lines int) warranty.Document {
	doc := smallDocument()
	doc.Lines = make([]warranty.Line, 0, lines)
	for i := 1; i <= lines; i++ {
		doc.Lines = append(doc.Lines, warranty.Line{
			Brand:          fmt.Sprintf("MARCA-%03d", i),
			Model:          fmt.Sprintf("MODELO-%03d", i),
			Capacity:       "75.0",
			Polarity:       "R",
			SerialNumber:   fmt.Sprintf("SERIE-%03d", i),
			WarrantyMonths: months(12),
			Subtotal:       "1234.56",
		})
	}
	return doc
}

// TestDumpPDFWritesNothing names the artifact helper: it is inert unless PAPEL_PDF_DUMP holds a
// path, so a normal run writes no file anywhere.
func TestDumpPDFWritesNothing(t *testing.T) {
	t.Setenv("PAPEL_PDF_DUMP", "")
	dumpPDF(t, []byte("%PDF-1.3"))
}

// dumpPDF writes the rendered certificate to PAPEL_PDF_DUMP when the variable holds a path, so
// the paper can be looked at: PAPEL_PDF_DUMP=/tmp/garantia.pdf go -C apps/api test
// ./internal/warranty/ -run TestRenderPinsTheCartaSheet. A normal run writes nothing.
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

// sheetPages splits the rendered document into its content streams, one per page, in the order the
// sheets are drawn: the streams that carry drawing operators, never the image or the font data.
func sheetPages(t *testing.T, data []byte) []string {
	t.Helper()
	var pages []string
	for _, match := range sheetStreamLength.FindAllSubmatchIndex(data, -1) {
		n, err := strconv.Atoi(string(data[match[2]:match[3]]))
		if err != nil || match[1]+n > len(data) {
			continue
		}
		raw := data[match[1] : match[1]+n]
		if !sheetPrintable(raw) {
			continue
		}
		body := codePage(raw)
		if strings.Contains(body, " Td ") || strings.Contains(body, " re ") {
			pages = append(pages, body)
		}
	}
	return pages
}

// sheetRowPages is the number of pages of the document that list a row of the sold table.
func sheetRowPages(t *testing.T, data []byte) int {
	t.Helper()
	count := 0
	for _, page := range sheetPages(t, data) {
		if strings.Contains(page, "(MODELO-") {
			count++
		}
	}
	return count
}

// sheetHeadPages is the number of pages that draw the heading band of the sold table.
func sheetHeadPages(t *testing.T, data []byte) int {
	t.Helper()
	count := 0
	for _, page := range sheetPages(t, data) {
		if strings.Contains(page, "(Polaridad)Tj") {
			count++
		}
	}
	return count
}

// sameCount reports whether two counts agree.
func sameCount(left, right int) bool { return left == right }

// sheetRowCounts returns the number of sold rows drawn on each page of the document, in order.
func sheetRowCounts(t *testing.T, data []byte) []int {
	t.Helper()
	var counts []int
	for _, page := range sheetPages(t, data) {
		count := 0
		for {
			at := strings.Index(page, "(MODELO-")
			if at < 0 {
				break
			}
			count++
			page = page[at+len("(MODELO-"):]
		}
		counts = append(counts, count)
	}
	return counts
}
