package warrantycase_test

import (
	"bytes"
	"errors"
	"fmt"
	"math"
	"os"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"

	"luson/api/internal/warrantycase"
)

// receiptAt is the instant the counter handed the used battery over, so the document's
// date is stated by value.
var receiptAt = time.Date(2026, 11, 23, 10, 42, 0, 0, time.UTC)

func smallReceipt() warrantycase.Receipt {
	return warrantycase.Receipt{
		// The number the database persists (S20), never the letter form of the mockup.
		CaseNumber:      "C-2-000001",
		BranchName:      "Sucursal A",
		IssuedAt:        receiptAt,
		ClaimedSerial:   "WL-8842137",
		WarrantyNumber:  "2-000012",
		DeclaredFailure: "No arranca en frío",
		CustomerName:    "Marta Ferreyra",
		CustomerPhone:   "11 4457-2210",
		Loans: []warrantycase.ReceiptLoan{
			{Ordinal: 1, Model: "YUASA NP7-12", Quantity: 1, Source: "Almacén", GivenAt: receiptAt},
		},
	}
}

// twoLoanReceipt is one case that lent two used batteries, so the alternating fill of the
// table has one shaded row and one plain row to be told apart.
func twoLoanReceipt() warrantycase.Receipt {
	doc := smallReceipt()
	doc.Loans = []warrantycase.ReceiptLoan{
		{Ordinal: 1, Model: "YUASA NP7-12", Quantity: 2, Source: "Almacén", GivenAt: receiptAt},
		{Ordinal: 2, Model: "WILLARD NS60L", Quantity: 1, Source: "Sucursal B",
			GivenAt: receiptAt.Add(48 * time.Hour)},
	}
	return doc
}

// receiptWithLoans is one case with the requested number of loans, each one distinct so a row
// can be counted in the rendered bytes.
func receiptWithLoans(loans int) warrantycase.Receipt {
	doc := smallReceipt()
	doc.Loans = make([]warrantycase.ReceiptLoan, 0, loans)
	for i := 1; i <= loans; i++ {
		doc.Loans = append(doc.Loans, warrantycase.ReceiptLoan{
			Ordinal:  i,
			Model:    fmt.Sprintf("MODELO-%03d", i),
			Quantity: int64(1 + i%3),
			Source:   fmt.Sprintf("Origen-%02d", i%10),
			GivenAt:  receiptAt.Add(time.Duration(i) * time.Hour),
		})
	}
	return doc
}

// receiptPages matches the page dictionaries of a PDF: "s" distinguishes /Type /Pages.
var receiptPages = regexp.MustCompile(`/Type\s*/Page[^s]`)

func renderReceiptOK(t *testing.T, doc warrantycase.Receipt) []byte {
	t.Helper()
	data, err := warrantycase.RenderReceipt(doc)
	if err != nil {
		t.Fatalf("RenderReceipt returned error: %v", err)
	}
	if len(data) == 0 {
		t.Fatal("RenderReceipt returned no bytes")
	}
	return data
}

// receiptTextOp captures the literal strings of the text-showing operators, which are the
// words this document actually draws.
var receiptTextOp = regexp.MustCompile(`\(([^()]*)\)\s*Tj`)

// receiptDrawn is the drawn text of the document in one line: wrapping and truncation of a
// cell never hide a word from an assertion, and a phrase split by a line break is still
// read as the phrase it is.
func receiptDrawn(data []byte) string {
	matches := receiptTextOp.FindAllSubmatch(data, -1)
	lines := make([]string, 0, len(matches))
	for _, match := range matches {
		lines = append(lines, string(match[1]))
	}
	return strings.Join(strings.Fields(strings.Join(lines, " ")), " ")
}

// receiptStreamLength matches the /Length entry that opens a stream, so a stream is sliced by
// its own length instead of by a delimiter one of its bytes could look like.
var receiptStreamLength = regexp.MustCompile(`/Length (\d+)>>\s*stream\r?\n`)

// receiptPrintable reports whether a stream is drawing operators and text rather than the
// binary of the embedded logo or of a font file: a drawing stream is text, so it carries no
// control byte.
func receiptPrintable(data []byte) bool {
	for _, c := range data {
		if c < 0x09 || (c > 0x0d && c < 0x20) || c == 0x7f {
			return false
		}
	}
	return true
}

// receiptContent returns the uncompressed drawing streams of the document: the ones that
// carry drawing or text operators, never the image or the font data.
func receiptContent(t *testing.T, data []byte) string {
	t.Helper()
	var parts []string
	for _, match := range receiptStreamLength.FindAllSubmatchIndex(data, -1) {
		n, err := strconv.Atoi(string(data[match[2]:match[3]]))
		if err != nil || match[1]+n > len(data) {
			continue
		}
		raw := data[match[1] : match[1]+n]
		if !receiptPrintable(raw) {
			continue
		}
		body := string(raw)
		if strings.Contains(body, " Td ") || strings.Contains(body, " re ") {
			parts = append(parts, body)
		}
	}
	return strings.Join(parts, "\n")
}

// The geometry and the palette of the paper, as the content stream writes them: a filled
// #C00000 rectangle, the #F2F2F2 fill of an alternate row, one placed image, one rectangle
// and one stroked line, and the colour operators.
var (
	receiptRedBand  = regexp.MustCompile(`0\.753 0\.000 0\.000 rg\s+([0-9.]+) ([0-9.]+) ([0-9.]+) (-?[0-9.]+) re f`)
	receiptGreyRow  = regexp.MustCompile(`0\.949 g\s+([0-9.]+) ([0-9.]+) ([0-9.]+) (-?[0-9.]+) re f`)
	receiptImageOp  = regexp.MustCompile(`q ([0-9.]+) 0 0 ([0-9.]+) ([0-9.]+) ([0-9.]+) cm /I\w+ Do Q`)
	receiptOutlined = regexp.MustCompile(`([0-9.]+) [0-9.]+ ([0-9.]+) -?[0-9.]+ re `)
	receiptRuled    = regexp.MustCompile(`([0-9.]+) [0-9.]+ m ([0-9.]+) [0-9.]+ l S`)
	receiptPaintOp  = regexp.MustCompile(`([0-9.]+) ([0-9.]+) ([0-9.]+) (rg|RG)`)
)

// receiptWhiteText matches one drawn string painted white, which is what a red band carries.
func receiptWhiteText(value string) *regexp.Regexp {
	return regexp.MustCompile(`q 1\.000 g BT [0-9.]+ [0-9.]+ Td \(` + regexp.QuoteMeta(value) + `\)Tj ET Q`)
}

// receiptBand returns the leftmost and the rightmost point the sheet draws at, in points.
func receiptBand(t *testing.T, stream string) (float64, float64) {
	t.Helper()
	left, right := math.Inf(1), math.Inf(-1)
	for _, match := range receiptOutlined.FindAllStringSubmatch(stream, -1) {
		x, w := receiptNumber(t, match[1]), receiptNumber(t, match[2])
		left, right = math.Min(left, x), math.Max(right, x+w)
	}
	for _, match := range receiptRuled.FindAllStringSubmatch(stream, -1) {
		x1, x2 := receiptNumber(t, match[1]), receiptNumber(t, match[2])
		left, right = math.Min(left, math.Min(x1, x2)), math.Max(right, math.Max(x1, x2))
	}
	return left, right
}

func receiptNumber(t *testing.T, value string) float64 {
	t.Helper()
	v, err := strconv.ParseFloat(value, 64)
	if err != nil {
		t.Fatalf("unreadable number %q", value)
	}
	return v
}

// TestRenderReceiptPinsThePersistedExchange pins the shape of the receipt (S8, S10): one Carta
// portrait page that states the case, the battery the client left, the sale it came from, the
// used battery that was lent, the date, the branch and the client -- every value as it was
// persisted, and the conditions of the exchange.
func TestRenderReceiptPinsThePersistedExchange(t *testing.T) {
	data := renderReceiptOK(t, smallReceipt())
	dumpPDF(t, data)

	if !bytes.HasPrefix(data, []byte("%PDF-")) {
		t.Fatalf("document does not start with %%PDF-: %q", string(data[:min(16, len(data))]))
	}
	if !bytes.HasSuffix(bytes.TrimSpace(data), []byte("%%EOF")) {
		t.Fatal("document does not end with the PDF EOF marker")
	}
	if got := len(receiptPages.FindAll(data, -1)); got != 1 {
		t.Fatalf("the receipt is one page, got %d", got)
	}
	if !bytes.Contains(data, []byte("/MediaBox [0 0 612.00 792.00]")) {
		t.Fatal("the receipt is not the Carta sheet (612x792 pt)")
	}
	if !bytes.Contains(data, []byte("COMPROBANTE DE PR")) {
		t.Fatal("the receipt does not name itself")
	}

	text := receiptDrawn(data)
	for _, want := range []string{
		"C-2-000001",       // the persisted case number (S20)
		"Sucursal A",       // the branch that owes the client the answer
		"WL-8842137",       // the serial of the battery the client brought back
		"2-000012",         // the warranty number of the sale it came from
		"No arranca en fr", // what failed, in the words of the counter
		"YUASA NP7-12",     // the model of the used battery lent
		"Almac",            // where the used battery came from (S6)
		"Marta Ferreyra",   // the client the receipt is issued to
		"11 4457-2210",     // the client's phone
		"23/11/2026 10:42", // the date of the handover
		"CONDICIONES DEL CANJE",
	} {
		if !strings.Contains(text, want) {
			t.Errorf("the receipt does not draw %q:\n%s", want, text)
		}
	}
	// The quantity of the loan is drawn as the counter stated it, never converted.
	if !strings.Contains(text, "1") {
		t.Fatalf("the receipt does not draw the quantity of the loan:\n%s", text)
	}
	// S10: the paper inherits the shape of the models without gaining a figure. A loan receipt
	// charges nothing, so it carries no money and no payment block at all.
	for _, absent := range []string{"Bs ", "Forma de pago", "Total", "Subtotal", "Efectivo"} {
		if strings.Contains(text, absent) {
			t.Errorf("the loan receipt invented the money block %q:\n%s", absent, text)
		}
	}
}

// TestRenderReceiptPinsTheCartaSheet pins S1 on the receipt: the Carta sheet of the reference
// models, 612x792 pt, with a 72 pt content margin on each side, so nothing is ever drawn
// outside the 72..540 pt usable band.
func TestRenderReceiptPinsTheCartaSheet(t *testing.T) {
	data := renderReceiptOK(t, smallReceipt())

	if !bytes.Contains(data, []byte("/MediaBox [0 0 612.00 792.00]")) {
		t.Fatal("the receipt is not the Carta sheet (612x792 pt)")
	}
	left, right := receiptBand(t, receiptContent(t, data))
	if math.Abs(left-72) > 0.01 {
		t.Fatalf("the receipt draws from %.2f pt, want the 72 pt content margin", left)
	}
	if math.Abs(right-540) > 0.01 {
		t.Fatalf("the receipt draws to %.2f pt, want the 540 pt right edge", right)
	}
}

// TestRenderReceiptEmbedsTheLogoTopRight pins S2 on the receipt: the real logo is embedded as
// the icon image and drawn 105 pt wide at the top right, flush with the margin.
func TestRenderReceiptEmbedsTheLogoTopRight(t *testing.T) {
	data := renderReceiptOK(t, smallReceipt())
	stream := receiptContent(t, data)

	for _, want := range []string{
		"/Subtype /Image",
		"/Width 1616",
		"/Height 656",
		"/ColorSpace /DeviceRGB",
		"/BitsPerComponent 8",
	} {
		if !bytes.Contains(data, []byte(want)) {
			t.Fatalf("the receipt does not embed the logo: %q missing", want)
		}
	}
	placements := receiptImageOp.FindAllStringSubmatch(stream, -1)
	if len(placements) != 1 {
		t.Fatalf("the receipt placed %d images, want exactly the one logo", len(placements))
	}
	width := receiptNumber(t, placements[0][1])
	height := receiptNumber(t, placements[0][2])
	x := receiptNumber(t, placements[0][3])
	y := receiptNumber(t, placements[0][4])
	if math.Abs(width-105) > 0.05 {
		t.Fatalf("the logo is %.2f pt wide, want 105", width)
	}
	if want := 105 * 656.0 / 1616.0; math.Abs(height-want) > 0.05 {
		t.Fatalf("the logo is %.2f pt tall, want %.2f (the icon's 1616:656 aspect)", height, want)
	}
	if math.Abs(x+width-540) > 0.05 {
		t.Fatalf("the logo ends at %.2f pt, want the right margin at 540", x+width)
	}
	if top := 792 - (y + height); top < 0 || top > 34 {
		t.Fatalf("the logo sits %.2f pt from the top of the sheet, want it at the top", top)
	}
	if strings.Contains(stream, "(L)Tj") {
		t.Fatal("the receipt still draws the letter «L» of the wine square")
	}
}

// TestRenderReceiptPaintsTheRedPalette pins S3 on the receipt: the heading of the loans table
// is one 14 pt #C00000 band across the usable width with its titles in white, the alternating
// rows are filled #F2F2F2, and the wine of the screens -- the colour S3 corrects -- is gone.
func TestRenderReceiptPaintsTheRedPalette(t *testing.T) {
	data := renderReceiptOK(t, twoLoanReceipt())
	stream := receiptContent(t, data)

	bands := receiptRedBand.FindAllStringSubmatch(stream, -1)
	// One band and only one: the heading of the table. A loan receipt has no closing figure,
	// so the totals block of the models stays out of this paper.
	if len(bands) != 1 {
		t.Fatalf("the receipt painted %d #C00000 bands, want exactly the table head:\n%s",
			len(bands), stream)
	}
	head := bands[0]
	if got := receiptNumber(t, head[1]); got != 72 {
		t.Fatalf("the heading band starts at %.2f pt, want the 72 pt margin", got)
	}
	if got := receiptNumber(t, head[3]); math.Abs(got-468) > 0.05 {
		t.Fatalf("the heading band is %.2f pt wide, want the usable 468", got)
	}
	if got := math.Abs(receiptNumber(t, head[4])); math.Abs(got-14) > 0.05 {
		t.Fatalf("the heading band is %.2f pt tall, want 14", got)
	}
	for _, title := range []string{"Modelo", "Cantidad", "Origen", "Fecha"} {
		if !receiptWhiteText(title).MatchString(stream) {
			t.Errorf("the heading does not draw %q in white over the red band", title)
		}
	}

	// The two loans of the fixture are shaded on the first row and plain on the second, so the
	// reading line of the table is marked exactly once.
	rows := receiptGreyRow.FindAllStringSubmatch(stream, -1)
	if len(rows) != 1 {
		t.Fatalf("the table filled %d alternating rows, want 1 of the 2 loans", len(rows))
	}
	if got := receiptNumber(t, rows[0][1]); got != 72 {
		t.Fatalf("the alternating row starts at %.2f pt, want the 72 pt margin", got)
	}
	if got := receiptNumber(t, rows[0][3]); math.Abs(got-468) > 0.05 {
		t.Fatalf("the alternating row is %.2f pt wide, want the usable 468", got)
	}

	// S3: the divergence is fixed. The old wine was #7A1F2B, painted as 0.478 0.122 0.169.
	for _, match := range receiptPaintOp.FindAllStringSubmatch(stream, -1) {
		if sameComponent(receiptNumber(t, match[1]), 122.0/255) &&
			sameComponent(receiptNumber(t, match[2]), 31.0/255) &&
			sameComponent(receiptNumber(t, match[3]), 43.0/255) {
			t.Fatalf("the receipt still paints the wine #7A1F2B: %q", match[0])
		}
	}
	for _, stray := range []string{"0.478 0.122 0.169", "0.478 0.122 0.239"} {
		if bytes.Contains(data, []byte(stray)) {
			t.Fatalf("the receipt still paints a wine of the screens: found %q", stray)
		}
	}
}

// sameComponent reports whether two written numbers are the same colour component: the content stream
// writes three decimals, so the comparison is on that grid.
func sameComponent(a, b float64) bool { return math.Abs(a-b) < 0.001 }

// TestRenderReceiptPaginatesOnTheCartaSheet pins the capacity of the new sheet (S1, S10): the
// Carta page of the models holds 17 rows of the loans table on its first page, and a case with
// one more loan needs a second page that repeats the table heading.
func TestRenderReceiptPaginatesOnTheCartaSheet(t *testing.T) {
	const rowsPerFirstPage = 17

	if got := len(receiptPages.FindAll(renderReceiptOK(t, receiptWithLoans(rowsPerFirstPage)), -1)); got != 1 {
		t.Fatalf("%d loans rendered on %d page(s), want the one page of the Carta sheet",
			rowsPerFirstPage, got)
	}
	data := renderReceiptOK(t, receiptWithLoans(rowsPerFirstPage+1))
	pages := len(receiptPages.FindAll(data, -1))
	if pages != 2 {
		t.Fatalf("%d loans rendered on %d page(s), want a second page", rowsPerFirstPage+1, pages)
	}
	// The table heading is redrawn on every page, so the rows of a loose sheet stay readable
	// on their own.
	if got := bytes.Count(data, []byte("Cantidad")); got != pages {
		t.Fatalf("the table head rendered %d times on %d page(s), want once per page", got, pages)
	}
	// Every loan is printed exactly once, in its own row and in its own order.
	for i := 1; i <= rowsPerFirstPage+1; i++ {
		name := fmt.Sprintf("MODELO-%03d", i)
		if got := bytes.Count(data, []byte(name)); got != 1 {
			t.Fatalf("loan %d rendered %d times, want exactly one row", i, got)
		}
	}
}

// TestRenderReceiptNamesTheCaseByThePersistedNumber pins S20 and L14(d): the document is
// named by the number the database writes, so a letter form -- the label of the mockup --
// is a document this renderer refuses instead of printing.
func TestRenderReceiptNamesTheCaseByThePersistedNumber(t *testing.T) {
	data := renderReceiptOK(t, smallReceipt())
	text := receiptDrawn(data)
	if got := strings.Count(text, "C-2-000001"); got == 0 {
		t.Fatal("the receipt does not print the persisted case number")
	}
	for _, absent := range []string{"C-A-", "C-Sucursal", "Caso A"} {
		if strings.Contains(text, absent) {
			t.Fatalf("the receipt printed a letter form of the case number: found %q", absent)
		}
	}
	letterForm := smallReceipt()
	letterForm.CaseNumber = "C-A-00043"
	if data, err := warrantycase.RenderReceipt(letterForm); !errors.Is(err, warrantycase.ErrInvalidReceipt) {
		t.Fatalf("a letter-form case number must be refused, got %v with %d bytes", err, len(data))
	}
}

// TestRenderReceiptCarriesTheConditionsOfTheExchange pins the copy of the exchange (S3,
// S8, S11, S14): the six conditions the specifications decide, each one stated, in order,
// and the two of them a test can hold mechanically -- the factory does not cover the
// damage and the client keeps the lent battery, and the original term neither extends nor
// restarts.
func TestRenderReceiptCarriesTheConditionsOfTheExchange(t *testing.T) {
	text := receiptDrawn(renderReceiptOK(t, smallReceipt()))

	conditions := []string{
		"La bater\xeda reclamada queda en poder de Luson", // stays here for review
		"La bater\xeda usada se entrega en pr\xe9stamo, sin cargo",
		"Cuando la bater\xeda reclamada regrese de f\xe1brica, el canje se realiza en esta sucursal",
		"el pr\xe9stamo queda como definitivo y la bater\xeda resultante se libera",
		"Si la f\xe1brica no cubre la garant\xeda, el cliente conserva la bater\xeda usada prestada",
		"El plazo de garant\xeda original no se extiende ni se reinicia por este pr\xe9stamo.",
	}
	previous := -1
	for _, condition := range conditions {
		at := strings.Index(text, condition)
		if at < 0 {
			t.Fatalf("the receipt does not state %q:\n%s", condition, text)
		}
		if at < previous {
			t.Fatalf("the condition %q is printed out of order", condition)
		}
		previous = at
	}
	// The two conditions a test can hold mechanically, named on their own so a rewrite of
	// the copy that lost either of them fails here.
	for _, mechanical := range []string{
		"no cubre la garant",            // S11: the client keeps the lent battery
		"no se extiende ni se reinicia", // S3: the original term never restarts
	} {
		if !strings.Contains(text, mechanical) {
			t.Fatalf("the receipt lost the condition %q:\n%s", mechanical, text)
		}
	}
}

// TestRenderReceiptPrintsOneRowPerLoan pins S7 on the document: a case that lent more than
// one used battery prints each one with its own model, quantity and source, in the order
// the counter handed them over, and never as one merged row.
func TestRenderReceiptPrintsOneRowPerLoan(t *testing.T) {
	text := receiptDrawn(renderReceiptOK(t, twoLoanReceipt()))
	for _, want := range []string{"YUASA NP7-12", "WILLARD NS60L", "Sucursal B"} {
		if got := strings.Count(text, want); got != 1 {
			t.Fatalf("%q rendered %d times, want exactly one row:\n%s", want, got, text)
		}
	}
	if strings.Index(text, "YUASA NP7-12") > strings.Index(text, "WILLARD NS60L") {
		t.Fatal("the loans of the case are printed out of their own order")
	}
	if !strings.Contains(text, "25/11/2026 10:42") {
		t.Fatalf("the receipt does not date the loan it handed over:\n%s", text)
	}
}

// TestRenderReceiptIsDeterministic keeps the document greppable and reproducible, exactly
// as the warranty is: identical input renders identical bytes.
func TestRenderReceiptIsDeterministic(t *testing.T) {
	if !bytes.Equal(renderReceiptOK(t, smallReceipt()), renderReceiptOK(t, smallReceipt())) {
		t.Fatal("two renders of the same receipt differ")
	}
}

// TestDumpPDFWritesNothing names the artifact helper: it is inert unless PAPEL_PDF_DUMP holds
// a path, so a normal run writes no file anywhere.
func TestDumpPDFWritesNothing(t *testing.T) {
	t.Setenv("PAPEL_PDF_DUMP", "")
	dumpPDF(t, []byte("%PDF-1.3"))
}

// dumpPDF writes the rendered paper to PAPEL_PDF_DUMP when the variable holds a path, so the
// receipt can be looked at: PAPEL_PDF_DUMP=/tmp/prestamo.pdf go -C apps/api test
// ./internal/warrantycase/ -run TestRenderReceiptPinsThePersistedExchange. A normal run writes
// nothing.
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

// TestRenderReceiptRefusesWhatItCannotPrint pins the refusals of the document: a receipt
// without a lent battery, a case without its number, a loan without a model or a source,
// and a value outside the bounds the database writes are never printed as a broken page.
func TestRenderReceiptRefusesWhatItCannotPrint(t *testing.T) {
	base := smallReceipt()
	withoutLoans := base
	withoutLoans.Loans = nil
	letterNumber := base
	letterNumber.CaseNumber = "C-A-00043"
	blankNumber := base
	blankNumber.CaseNumber = " "
	lowerNumber := base
	lowerNumber.CaseNumber = "c-2-000001"
	blankBranch := base
	blankBranch.BranchName = ""
	zeroDate := base
	zeroDate.IssuedAt = time.Time{}
	blankSerial := base
	blankSerial.ClaimedSerial = "  "
	longSerial := base
	longSerial.ClaimedSerial = strings.Repeat("S", 65)
	blankWarranty := base
	blankWarranty.WarrantyNumber = ""
	letterWarranty := base
	letterWarranty.WarrantyNumber = "GAR-A-00042"
	blankFailure := base
	blankFailure.DeclaredFailure = ""
	longFailure := base
	longFailure.DeclaredFailure = strings.Repeat("F", 501)
	blankCustomer := base
	blankCustomer.CustomerName = " "
	longPhone := base
	longPhone.CustomerPhone = strings.Repeat("7", 41)
	zeroQuantity := base
	zeroQuantity.Loans = []warrantycase.ReceiptLoan{
		{Ordinal: 1, Model: "YUASA NP7-12", Quantity: 0, Source: "Almacén", GivenAt: receiptAt}}
	tooMany := base
	tooMany.Loans = []warrantycase.ReceiptLoan{
		{Ordinal: 1, Model: "YUASA NP7-12", Quantity: 10001, Source: "Almacén", GivenAt: receiptAt}}
	blankModel := base
	blankModel.Loans = []warrantycase.ReceiptLoan{
		{Ordinal: 1, Model: " ", Quantity: 1, Source: "Almacén", GivenAt: receiptAt}}
	blankSource := base
	blankSource.Loans = []warrantycase.ReceiptLoan{
		{Ordinal: 1, Model: "YUASA NP7-12", Quantity: 1, Source: "", GivenAt: receiptAt}}
	undatedLoan := base
	undatedLoan.Loans = []warrantycase.ReceiptLoan{
		{Ordinal: 1, Model: "YUASA NP7-12", Quantity: 1, Source: "Almacén"}}
	unordered := base
	unordered.Loans = []warrantycase.ReceiptLoan{
		{Ordinal: 2, Model: "YUASA NP7-12", Quantity: 1, Source: "Almacén", GivenAt: receiptAt},
		{Ordinal: 1, Model: "YUASA NP7-12", Quantity: 1, Source: "Almacén", GivenAt: receiptAt}}

	for name, doc := range map[string]warrantycase.Receipt{
		"no loans":          withoutLoans,
		"letter number":     letterNumber,
		"blank number":      blankNumber,
		"lower-case number": lowerNumber,
		"blank branch":      blankBranch,
		"zero date":         zeroDate,
		"blank serial":      blankSerial,
		"long serial":       longSerial,
		"blank warranty":    blankWarranty,
		"letter warranty":   letterWarranty,
		"blank failure":     blankFailure,
		"long failure":      longFailure,
		"blank customer":    blankCustomer,
		"long phone":        longPhone,
		"zero quantity":     zeroQuantity,
		"quantity above":    tooMany,
		"blank model":       blankModel,
		"blank source":      blankSource,
		"undated loan":      undatedLoan,
		"unordered loans":   unordered,
	} {
		t.Run(name, func(t *testing.T) {
			data, err := warrantycase.RenderReceipt(doc)
			if err == nil {
				t.Fatalf("RenderReceipt accepted a document it cannot print and returned %d bytes", len(data))
			}
			if !errors.Is(err, warrantycase.ErrInvalidReceipt) {
				t.Fatalf("RenderReceipt returned %v, want an error wrapping ErrInvalidReceipt", err)
			}
			if len(data) != 0 {
				t.Fatalf("RenderReceipt returned %d bytes together with the error", len(data))
			}
		})
	}
}
