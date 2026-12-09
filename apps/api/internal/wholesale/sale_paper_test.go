package wholesale_test

import (
	"bytes"
	"fmt"
	"math"
	"os"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"

	"luson/api/internal/catalog"
	"luson/api/internal/wholesale"
)

// The two instants of the fixture are stated by value, so no assertion of the paper reads the
// clock.
var (
	paperIssuedAt    = time.Date(2026, 12, 6, 11, 20, 0, 0, time.UTC)
	paperCancelledAt = time.Date(2026, 12, 7, 9, 5, 0, 0, time.UTC)
)

// paperSale is one issued wholesale sale of the artboard: three batteries by the piece, a
// thousand-and-more total, what the business paid on the spot and what is left.
func paperSale() wholesale.SalePaper {
	return wholesale.SalePaper{
		// The issuer is the warehouse the sale belongs to, read from locations.name (S15).
		Issuer: "Almacén Central",
		Sale: wholesale.Sale{
			ID:     15,
			Number: "VM-1-000015",
			Status: wholesale.SaleIssued,
			Business: wholesale.Business{ID: 4, Name: "Ferretería San Jorge", Phone: "3 344 1120",
				Document: "1842905011", Address: "Av. Grigotá 780 · Santa Cruz",
				Balance: "752000.00"},
			Total:             "1652000.00",
			CollectedAtIssue:  "900000.00",
			Collected:         "900000.00",
			Balance:           "752000.00",
			IssuedAt:          paperIssuedAt,
			IssuedByAccountID: 1, IssuedByDisplayName: "almacen",
			Lines: []wholesale.SaleLine{
				{VariantID: 18, CatalogEntryID: 9, Brand: "CAR", Model: "NS40ZL",
					Capacity: catalog.Decimal("35"), Polarity: "L", Quantity: 6,
					UnitPrice: "84000.00", Subtotal: "504000.00"},
				{VariantID: 19, CatalogEntryID: 10, Brand: "TOYO", Model: "NS60L",
					Capacity: catalog.Decimal("45"), Polarity: "L", Quantity: 8,
					UnitPrice: "98000.00", Subtotal: "784000.00"},
				{VariantID: 20, CatalogEntryID: 11, Brand: "BOSCH", Model: "S4 75D23L",
					Capacity: catalog.Decimal("65"), Polarity: "R", Quantity: 2,
					UnitPrice: "182000.00", Subtotal: "364000.00"},
			},
			Collections: []wholesale.Collection{},
		},
	}
}

// cancelledPaperSale is the same document cancelled once with its motive, so a cancelled paper
// can be read beside a live one (S14).
func cancelledPaperSale() wholesale.SalePaper {
	doc := paperSale()
	at := paperCancelledAt
	doc.Sale.Status = wholesale.SaleCancelled
	doc.Sale.CancelledAt = &at
	doc.Sale.CancellationMotive = "el negocio devolvió la mercadería"
	return doc
}

// longPaperSale is one document with the requested number of lines, each battery distinct so a
// row can be counted in the rendered bytes.
func longPaperSale(lines int) wholesale.SalePaper {
	doc := paperSale()
	doc.Sale.Lines = make([]wholesale.SaleLine, 0, lines)
	total := int64(0)
	for i := 1; i <= lines; i++ {
		quantity := int64(1 + i%4)
		unit := int64(1000 * (1 + i%9))
		doc.Sale.Lines = append(doc.Sale.Lines, wholesale.SaleLine{
			VariantID: int64(i), CatalogEntryID: int64(i), Brand: "MARCA",
			Model: fmt.Sprintf("MODELO-%03d", i), Capacity: catalog.Decimal("35"),
			Polarity: "L", Quantity: quantity,
			UnitPrice: wholesale.Money(canonicalCents(unit)),
			Subtotal:  wholesale.Money(canonicalCents(unit * quantity)),
		})
		total += unit * quantity
	}
	doc.Sale.Total = wholesale.Money(canonicalCents(total))
	doc.Sale.CollectedAtIssue = "0.00"
	doc.Sale.Collected = "0.00"
	doc.Sale.Balance = doc.Sale.Total
	return doc
}

// canonicalCents renders integer cents as the canonical amount of the database ("85000.00").
func canonicalCents(cents int64) string {
	return strconv.FormatInt(cents/100, 10) + "." + fmt.Sprintf("%02d", cents%100)
}

// paperPagePattern matches the page dictionaries of a PDF document: fpdf opens one with
// /Type /Page and points it at the page tree.
var paperPagePattern = regexp.MustCompile(`/Type\s*/Page\s*/Parent`)

// paperTextOp captures the literal strings of the text-showing operators: the words this
// document actually draws.
var paperTextOp = regexp.MustCompile(`\(([^()]*)\)\s*Tj`)

// paperStreamBody matches the /Length entry that opens a stream, so a stream is sliced by its
// own length instead of by a delimiter one of its bytes could look like.
var paperStreamBody = regexp.MustCompile(`/Length (\d+)>>\s*stream\r?\n`)

// paperImageOp matches one placed image: its size and its lower-left corner, in points.
var paperImageOp = regexp.MustCompile(`q ([0-9.]+) 0 0 ([0-9.]+) ([0-9.]+) ([0-9.]+) cm /I\w+ Do Q`)

// paperRedBand matches one filled #C00000 rectangle of the content stream: fpdf paints it as
// 0.753 0 0 rg over its top-left corner and a negative height.
var paperRedBand = regexp.MustCompile(`0\.753 0\.000 0\.000 rg\s+([0-9.]+) ([0-9.]+) ([0-9.]+) (-[0-9.]+) re f`)

// paperGreyRow matches one filled #F2F2F2 rectangle of the content stream: the stamp band, the
// business block and the alternating rows of the table are drawn with the pale fill of the
// paper.
var paperGreyRow = regexp.MustCompile(`0\.949 g\s+([0-9.]+) ([0-9.]+) ([0-9.]+) (-[0-9.]+) re f`)

// paperOutlined matches one rectangle of the content stream, and paperRuled one line, both
// with the operators that write their geometry.
var (
	paperOutlined = regexp.MustCompile(`([0-9.]+) [0-9.]+ ([0-9.]+) -?[0-9.]+ re `)
	paperRuled    = regexp.MustCompile(`([0-9.]+) [0-9.]+ m ([0-9.]+) [0-9.]+ l S`)
)

// paperCP folds a UTF-8 phrase to the cp1252 bytes the core font writes, so a raw-byte
// assertion can name a word with an accent. Every character these assertions use lives in the
// Latin-1 range of the code page, where the byte is the code point.
func paperCP(value string) string {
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

func paperPageCount(data []byte) int {
	return len(paperPagePattern.FindAll(data, -1))
}

// paperDrawn is the drawn text of the document in one line, decoded from the code page of the
// core font, so wrapping and truncation never hide a word from an assertion.
func paperDrawn(data []byte) string {
	matches := paperTextOp.FindAllSubmatch(data, -1)
	var b strings.Builder
	for _, match := range matches {
		for _, c := range match[1] {
			b.WriteRune(rune(c))
		}
		b.WriteByte(' ')
	}
	return strings.Join(strings.Fields(b.String()), " ")
}

// paperWarrantyWording is the copy the wholesale sheet no longer draws. The box of S15 that
// carried it -- its title, its legend and its line about the warehouse's stock -- was removed
// from the paper at the product's request, so the absence is pinned here instead of merely left
// untested: a later change may not bring the wording back silently.
var paperWarrantyWording = []string{"Sin garantía", "sin garantía", "números de serie"}

// paperAssertNoWarrantyWording fails when a rendered sheet still draws the wording of the
// removed box, on the drawn text and on the raw bytes of the document.
func paperAssertNoWarrantyWording(t *testing.T, sheet []byte) {
	t.Helper()
	text := paperDrawn(sheet)
	for _, absent := range paperWarrantyWording {
		if strings.Contains(text, absent) {
			t.Fatalf("the sheet still draws %q:\n%s", absent, text)
		}
		// The raw bytes too, in the code page of the core font, so an escaped or wrapped drawn
		// string never hides the wording from the assertion.
		if bytes.Contains(sheet, []byte(paperCP(absent))) {
			t.Fatalf("the sheet still carries the bytes of %q", absent)
		}
	}
}

// paperStream returns the uncompressed drawing streams of the document: the ones that carry
// drawing or text operators, never the image or the font data.
func paperStream(t *testing.T, data []byte) string {
	t.Helper()
	var parts []string
	for _, match := range paperStreamBody.FindAllSubmatchIndex(data, -1) {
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

// paperPageStreams returns the drawing streams of the document in page order: fpdf writes one
// content object per page, so the streams of paperStream are the pages of the sheet, and a page
// can be read on its own.
func paperPageStreams(t *testing.T, data []byte) []string {
	t.Helper()
	var pages []string
	for _, match := range paperStreamBody.FindAllSubmatchIndex(data, -1) {
		n, err := strconv.Atoi(string(data[match[2]:match[3]]))
		if err != nil || match[1]+n > len(data) {
			continue
		}
		body := string(data[match[1] : match[1]+n])
		if strings.Contains(body, " Td ") || strings.Contains(body, " re ") {
			pages = append(pages, body)
		}
	}
	return pages
}

// paperWhiteOp matches one drawn string painted white, which is what a red band carries.
var paperWhiteOp = regexp.MustCompile(`q 1\.000 g BT [0-9.]+ [0-9.]+ Td \(([^()]*)\)Tj ET Q`)

// paperWhiteTexts is the drawn text painted white, decoded from the code page of the core
// font: the titles of the heading band and the two strings of the closing row.
func paperWhiteTexts(stream string) []string {
	matches := paperWhiteOp.FindAllStringSubmatch(stream, -1)
	texts := make([]string, 0, len(matches))
	for _, match := range matches {
		var b strings.Builder
		for _, c := range []byte(match[1]) {
			b.WriteRune(rune(c))
		}
		texts = append(texts, b.String())
	}
	return texts
}

// paperHasText reports whether one of the drawn strings is exactly the given text.
func paperHasText(texts []string, want string) bool {
	for _, text := range texts {
		if text == want {
			return true
		}
	}
	return false
}

// paperParse reads one number of the content stream.
func paperParse(t *testing.T, value string) float64 {
	t.Helper()
	parsed, err := strconv.ParseFloat(value, 64)
	if err != nil {
		t.Fatalf("unreadable number %q", value)
	}
	return parsed
}

// paperBand returns the leftmost and the rightmost point the sheet draws at, in points.
func paperBand(t *testing.T, stream string) (float64, float64) {
	t.Helper()
	left, right := math.Inf(1), math.Inf(-1)
	for _, match := range paperOutlined.FindAllStringSubmatch(stream, -1) {
		x, w := paperParse(t, match[1]), paperParse(t, match[2])
		left, right = math.Min(left, x), math.Max(right, x+w)
	}
	for _, match := range paperRuled.FindAllStringSubmatch(stream, -1) {
		x1, x2 := paperParse(t, match[1]), paperParse(t, match[2])
		left, right = math.Min(left, math.Min(x1, x2)), math.Max(right, math.Max(x1, x2))
	}
	return left, right
}

func renderPaperOK(t *testing.T, doc wholesale.SalePaper) []byte {
	t.Helper()
	data, err := wholesale.RenderSalePaper(doc)
	if err != nil {
		t.Fatalf("RenderSalePaper returned error: %v", err)
	}
	if len(data) == 0 {
		t.Fatal("RenderSalePaper returned no bytes")
	}
	return data
}

// dumpPaper writes the rendered sheet to PAPEL_PDF_DUMP when the variable holds a path, so the
// paper can be looked at: PAPEL_PDF_DUMP=/tmp/venta-mayorista.pdf go -C apps/api test
// ./internal/wholesale/ -run TestSalePaperDrawsTheWholeDocument. A normal run writes nothing.
func dumpPaper(t *testing.T, data []byte) {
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

// TestDumpPaperWritesNothing names the artifact helper: it is inert unless PAPEL_PDF_DUMP holds
// a path, so a normal run writes no file anywhere.
func TestDumpPaperWritesNothing(t *testing.T) {
	t.Setenv("PAPEL_PDF_DUMP", "")
	dumpPaper(t, []byte("%PDF-1.3"))
}

// TestSalePaperPinsTheCartaSheet pins S15 on the shared paper: the Carta sheet of the
// reference models, 612x792 pt, with a 72 pt content margin on each side, the real logo top
// right and nothing drawn outside the 72..540 pt usable band.
func TestSalePaperPinsTheCartaSheet(t *testing.T) {
	data := renderPaperOK(t, paperSale())
	stream := paperStream(t, data)

	if !bytes.HasPrefix(data, []byte("%PDF-")) {
		t.Fatalf("document does not start with %%PDF-")
	}
	if !bytes.Contains(data, []byte("/MediaBox [0 0 612.00 792.00]")) {
		t.Fatal("the sheet is not Carta portrait (612x792 pt)")
	}
	left, right := paperBand(t, stream)
	if math.Abs(left-72) > 0.01 {
		t.Fatalf("the sheet draws from %.2f pt, want the 72 pt content margin", left)
	}
	if math.Abs(right-540) > 0.01 {
		t.Fatalf("the sheet draws to %.2f pt, want the 540 pt right edge", right)
	}
	for _, want := range []string{"/Subtype /Image", "/Width 1616", "/Height 656"} {
		if !bytes.Contains(data, []byte(want)) {
			t.Fatalf("the sheet does not embed the logo: %q missing", want)
		}
	}
	placements := paperImageOp.FindAllStringSubmatch(stream, -1)
	if len(placements) != 1 {
		t.Fatalf("the sheet placed %d images, want exactly the one logo", len(placements))
	}
	width := paperParse(t, placements[0][1])
	x := paperParse(t, placements[0][3])
	if math.Abs(width-105) > 0.05 {
		t.Fatalf("the logo is %.2f pt wide, want 105", width)
	}
	if math.Abs(x+width-540) > 0.05 {
		t.Fatalf("the logo ends at %.2f pt, want the right margin at 540", x+width)
	}
}

// TestSalePaperPaintsTheRedPalette pins S15 on the shared palette: the table heading is one
// 14 pt #C00000 band across the usable width with its titles in white, the alternating rows
// carry the pale fill of the paper, and the closing block is 226 pt wide, flush with the right
// margin, closed by a red row whose two strings are drawn in white.
func TestSalePaperPaintsTheRedPalette(t *testing.T) {
	data := renderPaperOK(t, paperSale())
	stream := paperStream(t, data)

	bands := paperRedBand.FindAllStringSubmatch(stream, -1)
	if len(bands) == 0 {
		t.Fatalf("the sheet paints no #C00000 band at all:\n%s", stream)
	}
	head := bands[0]
	if got := paperParse(t, head[1]); got != 72 {
		t.Fatalf("the heading band starts at %.2f pt, want the 72 pt margin", got)
	}
	if got := paperParse(t, head[3]); math.Abs(got-468) > 0.05 {
		t.Fatalf("the heading band is %.2f pt wide, want the usable 468", got)
	}
	if got := math.Abs(paperParse(t, head[4])); math.Abs(got-14) > 0.05 {
		t.Fatalf("the heading band is %.2f pt tall, want 14", got)
	}
	white := paperWhiteTexts(stream)
	for _, title := range []string{"Cant.", "Batería", "Detalle", "Precio unit.", "Subtotal"} {
		if !paperHasText(white, title) {
			t.Errorf("the heading does not draw %q in white over the red band", title)
		}
	}

	// The alternating rows of the model's table carry the pale fill of the paper, starting with
	// the first one: 2 of the 3 sold lines.
	rows := paperGreyRow.FindAllStringSubmatch(stream, -1)
	if len(rows) != 2 {
		t.Fatalf("the sheet filled %d alternating rows, want 2 of the 3 sold lines", len(rows))
	}
	for _, row := range rows {
		if got := paperParse(t, row[1]); got != 72 {
			t.Fatalf("an alternating row starts at %.2f pt, want the 72 pt margin", got)
		}
		if got := paperParse(t, row[3]); math.Abs(got-468) > 0.05 {
			t.Fatalf("an alternating row is %.2f pt wide, want the usable 468", got)
		}
	}
	// The stamp band and the business block are filled with the same pale fill and framed in the
	// muted grey of the paper, so the sheet never invents a colour of its own.
	if got := bytes.Count(data, []byte("0.949 g")); got != 4 {
		t.Fatalf("the sheet painted %d pale fills, want the stamp, the business block and 2 rows", got)
	}

	if len(bands) < 2 {
		t.Fatal("the sheet paints no red closing row")
	}
	closing := bands[len(bands)-1]
	if got := paperParse(t, closing[3]); math.Abs(got-226) > 0.05 {
		t.Fatalf("the closing row is %.2f pt wide, want 226", got)
	}
	if start, width := paperParse(t, closing[1]), paperParse(t, closing[3]); math.Abs(start+width-540) > 0.05 {
		t.Fatalf("the closing row ends at %.2f pt, want the right margin at 540", start+width)
	}
	for _, want := range []string{"Saldo a cuenta", "Bs 752.000,00"} {
		if !paperHasText(white, want) {
			t.Errorf("the closing row does not draw %q in white", want)
		}
	}
}

// TestSalePaperDrawsTheWholeDocument pins S15, S9 and S16 on the sheet: the business's record,
// the number the database allocated, the issue moment, the issuer and the account, every line
// with its quantity, its unit price and its subtotal, the total, what was collected, what is
// left, the stamp that says the sheet is not a fiscal invoice, and no warranty wording at all.
func TestSalePaperDrawsTheWholeDocument(t *testing.T) {
	data := renderPaperOK(t, paperSale())
	dumpPaper(t, data)

	if !bytes.HasSuffix(bytes.TrimSpace(data), []byte("%%EOF")) {
		t.Fatal("document does not end with the PDF EOF marker")
	}
	if got := paperPageCount(data); got != 1 {
		t.Fatalf("page count = %d, want 1", got)
	}
	// The raw bytes carry the number, the business and the one stamp the product pins: the sheet
	// is not a fiscal invoice. The warranty box is gone, and its wording with it.
	for _, want := range []string{
		"VM-1-000015",
		"Ferreter\xeda San Jorge",
		"Este documento no es una factura fiscal ni un comprobante de venta.",
	} {
		if !bytes.Contains(data, []byte(want)) {
			t.Errorf("document does not contain %q", want)
		}
	}

	text := paperDrawn(data)
	for _, want := range []string{
		"Luson",                        // the brand of the paper
		"Almacén Central",              // the issuer: the warehouse of the sale (S15)
		"Venta mayorista",              // the document says what it is
		"VM-1-000015",                  // its own series, in large type (S9)
		"Emitida",                      // the issue moment
		"06/12/2026 · 11:20",           //
		"Estado",                       //
		"Vigente",                      // a live sale is not cancelled
		"Usuario: almacen",             // the account that registered it, as the other papers print it
		"Negocio",                      // the business block
		"Ferretería San Jorge",         // nombre
		"1842905011",                   // documento
		"3 344 1120",                   // teléfono
		"Av. Grigotá 780 · Santa Cruz", // dirección
		"Baterías vendidas al por mayor · 3 líneas · 16 baterías", // the caption of the table
		"Cant.",                         // its columns
		"Batería",                       //
		"Detalle",                       //
		"Precio unit.",                  //
		"Subtotal",                      //
		"CAR NS40ZL",                    // a sold battery, by brand and model
		"35 Ah · Polaridad L",           // its detail
		"Bs 84.000,00",                  // its frozen unit price
		"Bs 504.000,00",                 // its frozen subtotal
		"TOYO NS60L",                    //
		"45 Ah · Polaridad L",           //
		"Bs 98.000,00",                  //
		"Bs 784.000,00",                 //
		"BOSCH S4 75D23L",               //
		"65 Ah · Polaridad R",           //
		"Bs 182.000,00",                 //
		"Bs 364.000,00",                 //
		"Total de la venta",             // the figures of the document
		"Bs 1.652.000,00",               //
		"Cobrado",                       // what was collected (S10)
		"Bs 900.000,00",                 //
		"Saldo a cuenta",                // what is left (S10)
		"Bs 752.000,00",                 //
		"El saldo no tiene vencimiento", // S11: no due date
		"Este documento no es una factura fiscal ni un comprobante de venta.", // S15, literally
		"Entregado por",   // the two signature lines
		"Recibí conforme", //
		"Página 1 de 1",   // the footer of the paper
	} {
		if !strings.Contains(text, want) {
			t.Errorf("the sheet does not draw %q:\n%s", want, text)
		}
	}
	// The box that stated the sale carries no warranty left the sheet: none of its wording is
	// drawn, nor carried in the raw bytes of the document.
	paperAssertNoWarrantyWording(t, data)
	// One row per line, and the quantity of each one drawn once: a sheet that carried a serial
	// per piece would draw one record for every battery sold (S13).
	for _, quantity := range []string{"6", "8", "2"} {
		if got := bytes.Count(data, []byte("("+quantity+")Tj")); got != 1 {
			t.Errorf("the quantity %s is drawn %d times, want the one row of its line", quantity, got)
		}
	}
	if rows := paperGreyRow.FindAllStringSubmatch(paperStream(t, data), -1); len(rows) != 2 {
		t.Fatalf("the table drew %d alternating rows, want 2 of the 3 sold lines", len(rows))
	}
}

// TestSalePaperPrintsMoneyLikeTheProduct pins S16 on the paper: every amount is drawn as
// `Bs 1.234,56`, and the canonical amount of the database is never a drawn string.
func TestSalePaperPrintsMoneyLikeTheProduct(t *testing.T) {
	for _, test := range []struct {
		cents    int64
		rendered string
	}{
		{cents: 1, rendered: "Bs 0,01"},
		{cents: 100, rendered: "Bs 1,00"},
		{cents: 123456, rendered: "Bs 1.234,56"},
		{cents: 100000, rendered: "Bs 1.000,00"},
		{cents: 123456789, rendered: "Bs 1.234.567,89"},
		{cents: 123456789012, rendered: "Bs 1.234.567.890,12"},
	} {
		t.Run(canonicalCents(test.cents), func(t *testing.T) {
			doc := paperSale()
			amount := wholesale.Money(canonicalCents(test.cents))
			doc.Sale.Lines = []wholesale.SaleLine{{
				VariantID: 18, CatalogEntryID: 9, Brand: "CAR", Model: "NS40ZL",
				Capacity: catalog.Decimal("35"), Polarity: "L", Quantity: 1,
				UnitPrice: amount, Subtotal: amount,
			}}
			doc.Sale.Total = amount
			doc.Sale.CollectedAtIssue = "0.00"
			doc.Sale.Collected = "0.00"
			doc.Sale.Balance = amount

			data := renderPaperOK(t, doc)
			if !bytes.Contains(data, []byte(test.rendered)) {
				t.Fatalf("document does not contain %q", test.rendered)
			}
			// The canonical amount is money, never presentation: it must not be drawn.
			if bytes.Contains(data, []byte("("+canonicalCents(test.cents)+")Tj")) {
				t.Fatalf("document still draws the raw canonical amount %q", canonicalCents(test.cents))
			}
		})
	}
}

// TestSalePaperPrintsACancelledSale pins S14 on the paper: a cancelled sale still prints, and
// the sheet says it is cancelled with its motive, so a cancelled paper never reads as a live
// sale.
func TestSalePaperPrintsACancelledSale(t *testing.T) {
	data := renderPaperOK(t, cancelledPaperSale())
	dumpPaper(t, data)
	text := paperDrawn(data)

	for _, want := range []string{
		"Cancelada",                         // the state of the document
		"Venta cancelada",                   // and its own block, impossible to miss
		"el negocio devolvió la mercadería", // the motive the cancellation states
	} {
		if !strings.Contains(text, want) {
			t.Errorf("the cancelled sheet does not draw %q:\n%s", want, text)
		}
	}
	// The cancellation carries its own moment, so the paper states when it was cancelled.
	if !strings.Contains(text, "07/12/2026 · 09:05") {
		t.Errorf("the cancelled sheet does not draw the cancellation moment:\n%s", text)
	}
	// A cancelled document keeps its number, its lines and its money: it is not erased.
	for _, want := range []string{"VM-1-000015", "CAR NS40ZL", "Bs 1.652.000,00"} {
		if !bytes.Contains(data, []byte(want)) {
			t.Errorf("the cancelled sheet lost %q", want)
		}
	}
	// S14: the cancellation leaves that sale's pending debt at zero, so the paper states no debt
	// the system no longer holds. What was collected is never hidden, and the block says why the
	// balance is zero.
	if !strings.Contains(text, "El saldo pendiente quedó anulado con la cancelación.") {
		t.Errorf("the cancelled sheet does not state that the balance was cancelled:\n%s", text)
	}
	for _, want := range []string{"Bs 1.652.000,00", "Bs 900.000,00", "Bs 0,00"} {
		if !strings.Contains(text, want) {
			t.Errorf("the cancelled sheet does not draw %q:\n%s", want, text)
		}
	}
	// The debt the persisted document still carries is drawn nowhere on a cancelled sheet: the
	// closing block prints the zero the system holds, not the balance of the issued document.
	if strings.Contains(text, "Bs 752.000,00") {
		t.Errorf("the cancelled sheet still prints the debt of the issued document:\n%s", text)
	}
	// The footer repeats the state on every page, so a loose sheet is never read as a live sale.
	if !strings.Contains(text, "CANCELADA") {
		t.Errorf("the footer of a cancelled paper does not state it:\n%s", text)
	}

	// A cancelled sheet carries no warranty wording either: the removed box is not redrawn for a
	// cancelled document.
	paperAssertNoWarrantyWording(t, data)

	// A live sale draws none of the cancellation.
	liveData := renderPaperOK(t, paperSale())
	live := paperDrawn(liveData)
	for _, absent := range []string{"Venta cancelada", "Cancelada", "CANCELADA", "Motivo:"} {
		if strings.Contains(live, absent) {
			t.Errorf("a live sale draws the cancellation wording %q:\n%s", absent, live)
		}
	}
	paperAssertNoWarrantyWording(t, liveData)
}

// TestSalePaperCarriesNoSerialOrWarranty pins S13 on the paper: the sheet carries quantities
// and never a serial number, a warranty term or a per-piece record. No legend of the sheet is
// exempt any more: the box that said the sale carries no warranty left the paper, so the sheet
// states no warranty wording at all.
func TestSalePaperCarriesNoSerialOrWarranty(t *testing.T) {
	data := renderPaperOK(t, paperSale())
	text := paperDrawn(data)
	for _, absent := range []string{"serie", "serial", "garantía", "garantia", "certificado",
		"warranty", "número de garantía", "S/N", "unidad"} {
		if strings.Contains(strings.ToLower(text), strings.ToLower(absent)) {
			t.Errorf("the sheet carries the warranty or serial wording %q:\n%s", absent, text)
		}
	}
	// Not a serial is drawn as one: the sheet never carries a column or a label per piece.
	for _, column := range []string{"Serie", "N° de serie", "Serial", "Garantía:"} {
		if bytes.Contains(data, []byte(column)) {
			t.Errorf("the sheet carries the per-piece label %q", column)
		}
	}
	paperAssertNoWarrantyWording(t, data)
}

// TestSalePaperRefusesADocumentItCannotPrint is the renderer's fail-closed reader: a document
// whose stored values cannot be printed faithfully is refused instead of drawn half.
func TestSalePaperRefusesADocumentItCannotPrint(t *testing.T) {
	mutate := func(change func(*wholesale.SalePaper)) wholesale.SalePaper {
		doc := paperSale()
		doc.Sale.Lines = append([]wholesale.SaleLine(nil), doc.Sale.Lines...)
		change(&doc)
		return doc
	}
	for name, broken := range map[string]wholesale.SalePaper{
		"no_number":      mutate(func(d *wholesale.SalePaper) { d.Sale.Number = "" }),
		"letter_number":  mutate(func(d *wholesale.SalePaper) { d.Sale.Number = "VM-A-000015" }),
		"branch_number":  mutate(func(d *wholesale.SalePaper) { d.Sale.Number = "2-000001" }),
		"no_issuer":      mutate(func(d *wholesale.SalePaper) { d.Issuer = "  " }),
		"no_issued_at":   mutate(func(d *wholesale.SalePaper) { d.Sale.IssuedAt = time.Time{} }),
		"no_business":    mutate(func(d *wholesale.SalePaper) { d.Sale.Business.Name = " " }),
		"no_lines":       mutate(func(d *wholesale.SalePaper) { d.Sale.Lines = nil }),
		"too_many_lines": mutate(func(d *wholesale.SalePaper) { d.Sale.Lines = make([]wholesale.SaleLine, wholesale.MaxLines+1) }),
		"zero_quantity":  mutate(func(d *wholesale.SalePaper) { d.Sale.Lines[0].Quantity = 0 }),
		"dirty_money":    mutate(func(d *wholesale.SalePaper) { d.Sale.Total = "1652000" }),
		"float_money":    mutate(func(d *wholesale.SalePaper) { d.Sale.Balance = "752000.5" }),
		"unknown_status": mutate(func(d *wholesale.SalePaper) { d.Sale.Status = "draft" }),
		"cancel_without_motive": mutate(func(d *wholesale.SalePaper) {
			d.Sale.Status = wholesale.SaleCancelled
			at := paperCancelledAt
			d.Sale.CancelledAt = &at
		}),
		"motive_without_cancel": mutate(func(d *wholesale.SalePaper) {
			d.Sale.CancellationMotive = "error de carga"
		}),
		"control_character": mutate(func(d *wholesale.SalePaper) { d.Sale.Business.Name = "Norte\x01" }),
	} {
		t.Run(name, func(t *testing.T) {
			data, err := wholesale.RenderSalePaper(broken)
			if err == nil {
				t.Fatalf("the paper printed a document it cannot print faithfully (%d bytes)", len(data))
			}
			if !strings.Contains(err.Error(), "wholesale") && !strings.Contains(err.Error(), "papel") {
				t.Fatalf("the refusal does not name its cause: %v", err)
			}
		})
	}
}

// TestSalePaperLeavesEmptyBusinessFieldsEmpty keeps a business that stated only its name: an
// absent phone, document or address is drawn as nothing at all, never as a zero and never as a
// label with an empty value.
func TestSalePaperLeavesEmptyBusinessFieldsEmpty(t *testing.T) {
	doc := paperSale()
	doc.Sale.Business.Phone = ""
	doc.Sale.Business.Document = ""
	doc.Sale.Business.Address = ""
	text := paperDrawn(renderPaperOK(t, doc))
	if !strings.Contains(text, "Ferretería San Jorge") {
		t.Fatalf("the sheet lost the business name:\n%s", text)
	}
	for _, absent := range []string{"Teléfono", "Documento", "Dirección"} {
		if strings.Contains(text, absent) {
			t.Fatalf("the sheet drew an empty %q:\n%s", absent, text)
		}
	}
}

// TestSalePaperIsDeterministic keeps the sheet reproducible: identical input renders identical
// bytes, because the dates of the PDF come from the document and never from the clock.
func TestSalePaperIsDeterministic(t *testing.T) {
	first := renderPaperOK(t, paperSale())
	second := renderPaperOK(t, paperSale())
	if !bytes.Equal(first, second) {
		t.Fatalf("two renders of the same document differ (%d vs %d bytes)", len(first), len(second))
	}
}

// TestSalePaperPaginatesALongDocument pins the pagination of the widest document the contract
// admits: every line is drawn once, the heading band and the stamp band are redrawn on every
// page, and the figures of the document close it only once.
func TestSalePaperPaginatesALongDocument(t *testing.T) {
	const lines = wholesale.MaxLines
	data := renderPaperOK(t, longPaperSale(lines))

	pages := paperPageCount(data)
	if pages < 2 {
		t.Fatalf("%d lines rendered on %d page(s), want more than one", lines, pages)
	}
	for i := 1; i <= lines; i++ {
		name := fmt.Sprintf("MODELO-%03d", i)
		if got := bytes.Count(data, []byte(name)); got != 1 {
			t.Fatalf("row %d rendered %d times, want exactly one", i, got)
		}
	}
	// The heading band is redrawn on every page that carries rows and on no other: a page that
	// carried only the closing block has no band, because an empty band would read as a table that
	// lost its lines. Each page is read on its own, so the rule holds wherever the closing block
	// lands -- the paper of one document is not pinned to a page count.
	pageStreams := paperPageStreams(t, data)
	if len(pageStreams) != pages {
		t.Fatalf("the document has %d page streams for %d page(s)", len(pageStreams), pages)
	}
	rowsPages, closingPage := 0, -1
	for i, stream := range pageStreams {
		hasRows := strings.Contains(stream, "MODELO-")
		if hasRows {
			rowsPages++
		}
		if hasHead := strings.Contains(stream, "Precio unit."); hasHead != hasRows {
			t.Fatalf("page %d draws rows=%v with its heading band=%v, want them together",
				i+1, hasRows, hasHead)
		}
		if strings.Contains(stream, "Total de la venta") {
			if closingPage >= 0 {
				t.Fatalf("the closing block is drawn on pages %d and %d", closingPage+1, i+1)
			}
			closingPage = i
		}
	}
	if got := bytes.Count(data, []byte("Precio unit.")); got != rowsPages {
		t.Fatalf("the table head rendered %d times on %d page(s) of rows", got, rowsPages)
	}
	// The removed warranty box is not replaced by a page of its own: with the widest document the
	// contract admits the closing part still fits under the last rows, so the sheet ends on a page
	// that carries both -- nothing is left floating on a page of its own.
	if closingPage != len(pageStreams)-1 || !strings.Contains(pageStreams[closingPage], "MODELO-") {
		t.Fatalf("the closing block is alone on page %d of %d, want it under the last rows",
			closingPage+1, len(pageStreams))
	}
	if got := bytes.Count(data, []byte("Este documento no es una factura fiscal")); got != pages {
		t.Fatalf("the legend rendered %d times on %d page(s), want once per page", got, pages)
	}
	if got := bytes.Count(data, []byte("Total de la venta")); got != 1 {
		t.Fatalf("the closing block rendered %d times, want exactly one", got)
	}
	if bytes.Index(data, []byte("Total de la venta")) < bytes.LastIndex(data, []byte("MODELO-100")) {
		t.Fatal("the closing block is drawn before the last line of the document")
	}
	if !bytes.Contains(data, []byte(paperCP(fmt.Sprintf("Página %d de %d", pages, pages)))) {
		t.Fatal("the last page is not numbered")
	}
}
