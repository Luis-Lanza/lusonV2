package paper_test

import (
	"bytes"
	"math"
	"regexp"
	"strconv"
	"strings"
	"testing"

	"github.com/go-pdf/fpdf"

	"luson/api/internal/paper"
)

// pageHeightPT is the height of the Carta page in points: every vertical coordinate of the
// content stream is measured from the bottom of the sheet, so it is the reference a test
// converts to.
const pageHeightPT = 792.0

// The palette of S3, as the parts per 255 the content stream paints it with.
var (
	red     = rgb{r: 192, g: 0, b: 0}
	white   = rgb{r: 255, g: 255, b: 255}
	rowGrey = rgb{r: 242, g: 242, b: 242}
	black   = rgb{r: 0, g: 0, b: 0}
)

type rgb struct {
	r, g, b int
}

// rect is one rectangle of the content stream, in points, with its top edge measured from the
// top of the sheet and the colour in effect when it was written.
type rect struct {
	fill       rgb
	x, y, w, h float64
}

// glyph is one drawn string, in points, with its baseline measured from the top of the sheet
// and the colour it is painted in.
type glyph struct {
	paint rgb
	text  string
	x, y  float64
}

func mm(v float64) float64 {
	return v * 72 / 25.4
}

// render draws one page through the shared paper and returns the bytes of the document.
func render(t *testing.T, body func(pdf *fpdf.Fpdf)) []byte {
	t.Helper()
	pdf := paper.Sheet()
	// Uncompressed on purpose: these assertions read the content stream.
	pdf.SetCompression(false)
	body(pdf)
	var buf bytes.Buffer
	if err := pdf.Output(&buf); err != nil {
		t.Fatalf("Output: %v", err)
	}
	return buf.Bytes()
}

// streamLength matches the /Length entry that opens a stream, so a stream is sliced by its own
// length instead of by a delimiter one of its bytes could look like.
var streamLength = regexp.MustCompile(`/Length (\d+)>>\s*stream\r?\n`)

// content returns the drawing streams of the document: the uncompressed streams that carry
// drawing or text operators, never the image or font data, which is binary.
func content(t *testing.T, data []byte) string {
	t.Helper()
	var parts []string
	for _, match := range streamLength.FindAllSubmatchIndex(data, -1) {
		n, err := strconv.Atoi(string(data[match[2]:match[3]]))
		if err != nil || match[1]+n > len(data) {
			continue
		}
		raw := data[match[1] : match[1]+n]
		if !printable(raw) {
			continue
		}
		body := string(raw)
		if strings.Contains(body, " Td ") || strings.Contains(body, " re ") || strings.Contains(body, " Do Q") {
			parts = append(parts, body)
		}
	}
	return strings.Join(parts, "\n")
}

// printable reports whether a stream is drawing operators and text rather than the binary of an
// image or a font file: a drawing stream is text, so it carries no control byte. The bytes of the
// cp1252 code page above 0x7f are an accented letter, never binary.
func printable(data []byte) bool {
	for _, c := range data {
		if c < 0x09 || (c > 0x0d && c < 0x20) || c == 0x7f {
			return false
		}
	}
	return true
}

// tokenize splits a content stream into operators and operands. A literal string is one token
// even when it carries spaces or parentheses, which is what makes the drawn words readable.
func tokenize(stream string) []string {
	var out []string
	for i := 0; i < len(stream); {
		switch stream[i] {
		case ' ', '\n', '\r', '\t':
			i++
			continue
		}
		start := i
		for i < len(stream) && !strings.ContainsRune(" \n\r\t", rune(stream[i])) {
			if stream[i] != '(' {
				i++
				continue
			}
			for i++; i < len(stream) && stream[i] != ')'; i++ {
				if stream[i] == '\\' {
					i++
				}
			}
			i++ // the closing parenthesis
		}
		out = append(out, stream[start:i])
	}
	return out
}

// unescape reads the body of a literal string back: the escape sequences fpdf writes are the
// parentheses and the backslash itself.
func unescape(literal string) string {
	var b strings.Builder
	for i := 0; i < len(literal); i++ {
		if literal[i] == '\\' && i+1 < len(literal) {
			i++
		}
		b.WriteByte(literal[i])
	}
	return b.String()
}

// shapes reads the rectangles and the painted strings of one content stream. The paint of a
// string is the colour of the last colour operator in its graphics state, which is the colour
// the glyph is drawn in: fpdf wraps a text colour in "q … Q" only when it differs from the
// fill colour, so the last colour seen is always the painted one.
func shapes(t *testing.T, stream string) ([]rect, []glyph) {
	t.Helper()
	var (
		rects   []rect
		glyphs  []glyph
		nums    []float64
		stack   []rgb
		paint   = black
		textX   float64
		textY   float64
		textPos bool
	)
	comp := func(v float64) int { return int(math.Round(v * 255)) }
	for _, tok := range tokenize(stream) {
		if v, err := strconv.ParseFloat(tok, 64); err == nil {
			nums = append(nums, v)
			continue
		}
		switch {
		case tok == "q":
			stack = append(stack, paint)
		case tok == "Q":
			if n := len(stack); n > 0 {
				paint, stack = stack[n-1], stack[:n-1]
			}
		case tok == "rg" && len(nums) >= 3:
			paint = rgb{comp(nums[len(nums)-3]), comp(nums[len(nums)-2]), comp(nums[len(nums)-1])}
		case tok == "g" && len(nums) >= 1:
			grey := comp(nums[len(nums)-1])
			paint = rgb{r: grey, g: grey, b: grey}
		case tok == "re" && len(nums) >= 4:
			// A rectangle is written as its top-left corner and a negative height.
			rects = append(rects, rect{
				fill: paint,
				x:    nums[len(nums)-4],
				y:    pageHeightPT - nums[len(nums)-3],
				w:    nums[len(nums)-2],
				h:    math.Abs(nums[len(nums)-1]),
			})
		case tok == "Td" && len(nums) >= 2:
			textX, textY, textPos = nums[len(nums)-2], nums[len(nums)-1], true
		case strings.HasPrefix(tok, "(") && strings.HasSuffix(tok, ")Tj"):
			if !textPos {
				t.Fatalf("a string without a position: %q", tok)
			}
			glyphs = append(glyphs, glyph{
				paint: paint,
				text:  unescape(tok[1 : len(tok)-3]),
				x:     textX,
				y:     pageHeightPT - textY,
			})
			textPos = false
		}
		nums = nums[:0]
	}
	return rects, glyphs
}

// findGlyph returns the drawn strings that carry the given text.
func findGlyph(glyphs []glyph, text string) []glyph {
	var found []glyph
	for _, g := range glyphs {
		if g.text == text {
			found = append(found, g)
		}
	}
	return found
}

// findRects returns the rectangles painted with the given fill.
func findRects(rects []rect, fill rgb) []rect {
	var found []rect
	for _, r := range rects {
		if r.fill == fill {
			found = append(found, r)
		}
	}
	return found
}

// TestSheetIsCarta pins the page of S1: the Carta page box of the reference models, 612×792
// pt, with a 72 pt content margin on each side and the usable band that follows from them.
func TestSheetIsCarta(t *testing.T) {
	data := render(t, func(pdf *fpdf.Fpdf) { pdf.AddPage() })
	if !bytes.Contains(data, []byte("/MediaBox [0 0 612.00 792.00]")) {
		t.Fatalf("the sheet is not Carta portrait (612×792 pt)")
	}
	for _, test := range []struct {
		name string
		got  float64
		want float64
	}{
		{"width", mm(paper.WidthMM), 612},
		{"height", mm(paper.HeightMM), 792},
		{"left margin", mm(paper.MarginMM), 72},
		{"usable width", mm(paper.ContentWidthMM), 468},
		{"right edge", mm(paper.MarginMM + paper.ContentWidthMM), 540},
	} {
		if math.Abs(test.got-test.want) > 0.01 {
			t.Fatalf("%s = %.2f pt, want %.2f", test.name, test.got, test.want)
		}
	}
	// The constants are the whole arithmetic of the sheet: the margins are the two sides of
	// the usable band, so no column can be measured against a different width.
	if paper.MarginMM+paper.ContentWidthMM+paper.MarginMM != paper.WidthMM {
		t.Fatalf("the margins and the usable band do not add up to the page: %v + %v + %v != %v",
			paper.MarginMM, paper.ContentWidthMM, paper.MarginMM, paper.WidthMM)
	}
}

// TestTableHeadPaintsTheRedBand pins the table heading of S3: a 14 pt band filled #C00000 that
// spans the usable width, with its titles drawn in white inside it.
func TestTableHeadPaintsTheRedBand(t *testing.T) {
	data := render(t, func(pdf *fpdf.Fpdf) {
		pdf.AddPage()
		pdf.SetFont("Arial", "B", 7.5)
		paper.TableHead(pdf, []paper.Column{
			{WidthMM: 20, Title: "Cant.", Align: "R"},
			{WidthMM: paper.ContentWidthMM - 20, Title: "Producto", Align: "L"},
		})
	})
	rects, glyphs := shapes(t, content(t, data))

	bands := findRects(rects, red)
	if len(bands) != 1 {
		t.Fatalf("the heading painted %d red bands, want exactly one: %+v", len(bands), bands)
	}
	band := bands[0]
	if math.Abs(band.h-14) > 0.05 {
		t.Fatalf("the band is %.2f pt tall, want 14", band.h)
	}
	if math.Abs(band.w-mm(paper.ContentWidthMM)) > 0.05 {
		t.Fatalf("the band is %.2f pt wide, want the usable %.2f", band.w, mm(paper.ContentWidthMM))
	}
	if math.Abs(band.x-72) > 0.05 {
		t.Fatalf("the band starts at %.2f pt, want the 72 pt margin", band.x)
	}
	for _, title := range []string{"Cant.", "Producto"} {
		found := findGlyph(glyphs, title)
		if len(found) != 1 {
			t.Fatalf("the heading drew %q %d times, want once", title, len(found))
		}
		if found[0].paint != white {
			t.Fatalf("the heading drew %q in %+v, want white", title, found[0].paint)
		}
		if found[0].y < band.y || found[0].y > band.y+band.h {
			t.Fatalf("the heading drew %q at y=%.2f, outside the band %.2f..%.2f",
				title, found[0].y, band.y, band.y+band.h)
		}
	}
}

// TestRowFillPaintsTheAlternateRows pins the alternate row fill of S3: #F2F2F2 across the
// whole width of the table.
func TestRowFillPaintsTheAlternateRows(t *testing.T) {
	data := render(t, func(pdf *fpdf.Fpdf) {
		pdf.AddPage()
		paper.RowFill(pdf, paper.MarginMM, 40, paper.ContentWidthMM, 5)
	})
	rects, _ := shapes(t, content(t, data))
	fills := findRects(rects, rowGrey)
	if len(fills) != 1 {
		t.Fatalf("the row fill painted %d rectangles, want exactly one: %+v", len(fills), fills)
	}
	if math.Abs(fills[0].x-72) > 0.05 || math.Abs(fills[0].w-mm(paper.ContentWidthMM)) > 0.05 {
		t.Fatalf("the row fill is %.2f..%.2f pt, want the usable band 72..%.2f",
			fills[0].x, fills[0].x+fills[0].w, mm(paper.MarginMM+paper.ContentWidthMM))
	}
	if math.Abs(fills[0].h-mm(5)) > 0.05 {
		t.Fatalf("the row fill is %.2f pt tall, want %.2f", fills[0].h, mm(5))
	}
}

// TestTotalsClosesOnTheRedRow pins the closing block of S3: rows stacked from the current
// position, 226 pt wide and flush with the right margin, each one a label and its amount, and
// only the emphasised -- the figure the document closes on -- filled #C00000 with its two
// strings drawn in white.
func TestTotalsClosesOnTheRedRow(t *testing.T) {
	data := render(t, func(pdf *fpdf.Fpdf) {
		pdf.AddPage()
		pdf.SetFont("Arial", "B", 8)
		paper.Totals(pdf, []paper.Row{
			{Label: "Total de baterías", Amount: "Bs 304.000,00"},
			{Label: "Total cotizado", Amount: "Bs 336.000,00", Emphasis: true},
		})
	})
	rects, glyphs := shapes(t, content(t, data))

	rows := findRects(rects, red)
	if len(rows) != 1 {
		t.Fatalf("the closing block painted %d red rows, want exactly one: %+v", len(rows), rows)
	}
	row := rows[0]
	if math.Abs(row.w-226) > 0.05 {
		t.Fatalf("the closing block is %.2f pt wide, want 226", row.w)
	}
	if math.Abs(row.x+row.w-540) > 0.05 {
		t.Fatalf("the closing block ends at %.2f pt, want the right margin at 540", row.x+row.w)
	}
	// The row the document does not close on is plain black on the sheet: the red belongs to
	// the figure that closes it.
	for _, plain := range []string{"Total de baterías", "Bs 304.000,00"} {
		found := findGlyph(glyphs, plain)
		if len(found) != 1 {
			t.Fatalf("the closing block drew %q %d times, want once", plain, len(found))
		}
		if found[0].paint != black {
			t.Fatalf("the closing block drew the plain row %q in %+v, want black", plain, found[0].paint)
		}
		if found[0].y >= row.y {
			t.Fatalf("the plain row %q is drawn at y=%.2f, not above the red row at %.2f",
				plain, found[0].y, row.y)
		}
	}
	for _, want := range []string{"Total cotizado", "Bs 336.000,00"} {
		found := findGlyph(glyphs, want)
		if len(found) != 1 {
			t.Fatalf("the closing block drew %q %d times, want once", want, len(found))
		}
		if found[0].paint != white {
			t.Fatalf("the closing block drew %q in %+v, want white", want, found[0].paint)
		}
		if found[0].y < row.y || found[0].y > row.y+row.h {
			t.Fatalf("the closing block drew %q at y=%.2f, outside the row %.2f..%.2f",
				want, found[0].y, row.y, row.y+row.h)
		}
	}
}

// imageOp matches one placed image: its size and its lower-left corner, in points.
var imageOp = regexp.MustCompile(`q ([0-9.]+) 0 0 ([0-9.]+) ([0-9.]+) ([0-9.]+) cm /I\w+ Do Q`)

// TestLogoIsEmbeddedAndDrawnTopRight pins the logo of S2: the embedded icon is registered as
// its real 1616×656 image, drawn 105 pt wide with that aspect, flush with the right margin and
// at the top of the sheet.
func TestLogoIsEmbeddedAndDrawnTopRight(t *testing.T) {
	pdf := paper.Sheet()
	pdf.SetCompression(false)
	if err := paper.RegisterLogo(pdf); err != nil {
		t.Fatalf("RegisterLogo: %v", err)
	}
	pdf.AddPage()
	paper.DrawLogo(pdf, 10)
	var buf bytes.Buffer
	if err := pdf.Output(&buf); err != nil {
		t.Fatalf("Output: %v", err)
	}
	data := buf.Bytes()

	if paper.LogoWidthPx != 1616 || paper.LogoHeightPx != 656 {
		t.Fatalf("the logo box is %dx%d, want the icon's 1616x656",
			paper.LogoWidthPx, paper.LogoHeightPx)
	}
	for _, want := range []string{
		"/Subtype /Image",
		"/Width 1616",
		"/Height 656",
		"/ColorSpace /DeviceRGB",
		"/BitsPerComponent 8",
	} {
		if !bytes.Contains(data, []byte(want)) {
			t.Fatalf("the logo is not embedded as the icon image: %q missing", want)
		}
	}

	stream := content(t, data)
	placements := imageOp.FindAllStringSubmatch(stream, -1)
	if len(placements) != 1 {
		t.Fatalf("the sheet placed %d images, want exactly the one logo", len(placements))
	}
	width := parse(t, placements[0][1])
	height := parse(t, placements[0][2])
	x := parse(t, placements[0][3])
	y := parse(t, placements[0][4])
	if math.Abs(width-105) > 0.05 {
		t.Fatalf("the logo is %.2f pt wide, want 105", width)
	}
	if want := 105 * float64(paper.LogoHeightPx) / float64(paper.LogoWidthPx); math.Abs(height-want) > 0.05 {
		t.Fatalf("the logo is %.2f pt tall, want %.2f (the icon's 1616:656 aspect)", height, want)
	}
	if math.Abs(x+width-540) > 0.05 {
		t.Fatalf("the logo ends at %.2f pt, want the right margin at 540", x+width)
	}
	if top := pageHeightPT - (y + height); top < 0 || top > mm(30) {
		t.Fatalf("the logo sits %.2f pt from the top of the sheet, want it at the top", top)
	}
}

// TestSanitizeAndFit keep the two text helpers of the shared paper: no control character ever
// reaches the content stream and no string spills over the width of its cell.
func TestSanitizeAndFit(t *testing.T) {
	for _, test := range []struct{ value, want string }{
		{"  Marta\tGiménez\n ", "Marta Giménez"},
		{"a\x00b\x7fc", "abc"},
		{"", ""},
	} {
		if got := paper.Sanitize(test.value); got != test.want {
			t.Fatalf("Sanitize(%q) = %q, want %q", test.value, got, test.want)
		}
	}

	pdf := paper.Sheet()
	pdf.SetFont("Arial", "", 8)
	text := func(value string) string { return value }
	long := "N70 70AH CAR BATTERY TRUCK EDITION"
	fitted := paper.FitText(pdf, text, long, 20)
	if width := pdf.GetStringWidth(fitted); width > 20 {
		t.Fatalf("FitText returned %q, which measures %.2f mm over a 20 mm cell", fitted, width)
	}
	if !strings.HasPrefix(long, fitted) {
		t.Fatalf("FitText returned %q, which is not the head of %q", fitted, long)
	}
	if got := paper.FitText(pdf, text, "corto", 20); got != "corto" {
		t.Fatalf("FitText shortened a value that already fits: %q", got)
	}
	if got := paper.FitText(pdf, text, "corto", 0); got != "" {
		t.Fatalf("FitText in a zero-width cell = %q, want the empty string", got)
	}
}

func parse(t *testing.T, value string) float64 {
	t.Helper()
	v, err := strconv.ParseFloat(value, 64)
	if err != nil {
		t.Fatalf("unreadable number %q", value)
	}
	return v
}
