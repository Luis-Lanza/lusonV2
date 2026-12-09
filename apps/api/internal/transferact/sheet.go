package transferact

import (
	"fmt"
	"strconv"

	"github.com/go-pdf/fpdf"

	"luson/api/internal/paper"
)

// The palette of the sheet is the palette of the paper (S3): the red of the models heads the
// table and marks what matters, the pale grey fills an alternate row, black is the body and the
// muted grey is a label or a note. The wine of the screens is gone with the model's sheet.
const (
	redR, redG, redB                = paper.RedR, paper.RedG, paper.RedB
	mutedRed, mutedGreen, mutedBlue = paper.MutedR, paper.MutedG, paper.MutedB
	stampFill                       = 0xF5 // the tint of the stamp band and of a fact box
	stampRule                       = 0xD9 // its hairline
	rowRule                         = 0xE4 // the rule that closes one table row
)

const (
	// The page of S1 and the geometry of the sheet come from the shared paper, so the act is the
	// same Carta sheet as the other three documents.
	pageHeightMM = paper.HeightMM
	marginLeft   = paper.MarginMM
	marginRight  = paper.MarginMM
	// marginTop leaves room for the header and the stamp band, which are drawn on every page by
	// the fpdf header function, and starts the body of the first page below them.
	marginTop    = 40.0
	marginBottom = 16.0
	contentWidth = paper.ContentWidthMM

	lineHeight = 4.6
	// tableRowHeight is the height of one dispatched row: the product name and, under it, its
	// kind, with air above the rule that closes the row. A row is written in one block, so it is
	// never split across pages.
	tableRowHeight = 8.0

	dateTimeLayout = "02/01/2006 · 15:04"
)

// The copy of the paper. It is frozen here because it is the product's promise and not the
// printer's invention: the act states what left the origin (S5), that it is not a sales receipt
// and not a fiscal invoice, that it charges and reserves nothing, and that it records a movement
// between branches of the same business.
const (
	stampLegend       = "Salida de mercadería entre sucursales"
	stampNote         = "No es comprobante de venta ni factura fiscal: deja constancia de lo que salió del origen."
	observationTitle  = "Observaciones"
	observationNote   = "Se escribe a mano al despachar y al recibir: bultos abiertos, golpes visibles, faltantes. Lo que se registre después en el sistema no cambia este papel."
	signatureDetail   = "Aclaración · Carnet · Hora"
	dispatchVerbLabel = "Despachó"
	tableLabel        = "Mercadería despachada"
	documentTitle     = "ACTA DE DESPACHO"
	// totalsLines and totalsUnits are the two closing rows of the act. There is no red emphasis
	// row: the model's closes on TOTAL A PAGAR, and this paper moves no money (S5).
	totalsLines = "Líneas"
	totalsUnits = "Total de unidades"
)

// footerNotes are the closing notes of the act.
var footerNotes = [3]string{
	"Esta acta deja constancia de la mercadería que salió de %s con destino a %s. No registra ninguna venta, no cobra nada y no descuenta stock: el stock se movió en el sistema al confirmar el despacho.",
	"La mercadería se entrega contada y revisada. La firma de quien recibe no libera al destino de registrar en el sistema lo que efectivamente llegue.",
	"Este documento no es un comprobante de venta ni una factura fiscal, y no reserva nada: deja constancia de una salida de mercadería entre sucursales del mismo negocio.",
}

// signatureLabels are the two lines the paper is signed on, by hand, in the real world (S3).
var signatureLabels = [2]string{"Entregado por", "Recibido conforme"}

// columns is the table of the sheet, measured for the usable band of the Carta page (S1): the
// widths add up to paper.ContentWidthMM exactly, so the heading band of S3 never ends short of,
// or past, the table it heads.
var columns = []paper.Column{
	{WidthMM: 14, Title: "Cant.", Align: "R"},
	{WidthMM: 76.1, Title: "Producto", Align: "L"},
	{WidthMM: 75, Title: "Detalle", Align: "L"},
}

// translatedColumns is the table of the sheet with its headings in the code page of the core
// font, so a heading with an accent is drawn the same way every other word of the paper is.
func translatedColumns(text func(string) string) []paper.Column {
	translated := make([]paper.Column, len(columns))
	copy(translated, columns)
	for i := range translated {
		translated[i].Title = text(translated[i].Title)
	}
	return translated
}

const (
	// factsHeight is the height of the three fact boxes under the stamp band, and factGap the
	// space between two of them.
	factsHeight = 12.0
	factGap     = 3.0
	// senderHeight is the height of the line that names who dispatched.
	senderHeight = 7.0
	// totalBlockHeight is the height reserved for the two closing totals, and observationHeight
	// the fixed height of the box that is filled by hand -- a writing box, not a page filler.
	// Both are reserved before they are drawn, so neither is split by a page break.
	totalRows         = 2
	totalBlockHeight  = totalRows * paper.TotalsRowMM
	observationHeight = 42.0

	noteFontSize   = 7.0
	noteLineHeight = 3.8
	// signatureGap separates the notes from the two signature lines, whose label sits under its
	// rule and carries the small line for the aclaración, the carnet and the hora.
	signatureGap         = 9.0
	signatureLabelHeight = 9.0

	// referenceBoxWidth is the box that holds the reference the transfer already has (S7).
	referenceBoxWidth = 34.0
	referenceBoxGap   = 3.0
	titleWidth        = 38.0
)

// factWidth is the width of one box of the facts row: the usable band split in three, with a gap
// between the boxes.
const factWidth = (contentWidth - 2*factGap) / 3

// brandWidth is the width the brand block of the header may use: the sheet minus the logo and
// the space that separates the two.
const brandWidth = contentWidth - paper.LogoWidthMM - 4

// branchLine is the small print under the brand: the branch that dispatched, and what the paper
// is. The system stores no address and no phone of a branch, so nothing else can be said (S16).
func branchLine(doc Document) string {
	return doc.OriginName + " · acta de despacho"
}

// drawHeader draws the top of every page: the business, the branch that dispatched, the name of
// the document, the reference the transfer already has in its own box, and the stamp band that
// says what the paper is. The real logo of S2 sits top right, in place of the wine square with
// the letter «L».
func drawHeader(pdf *fpdf.Fpdf, text func(string) string, fit func(string, float64) string, doc Document) {
	paper.DrawLogo(pdf, 9)

	pdf.SetTextColor(redR, redG, redB)
	pdf.SetFont("Arial", "B", 15)
	pdf.SetXY(marginLeft, 9)
	pdf.CellFormat(brandWidth, 6, text(doc.BusinessName), "", 0, "L", false, 0, "")
	pdf.SetTextColor(mutedRed, mutedGreen, mutedBlue)
	pdf.SetFont("Arial", "", 7.2)
	pdf.SetXY(marginLeft, 15.4)
	pdf.CellFormat(brandWidth, 3.6, fit(branchLine(doc), brandWidth-1), "", 0, "L", false, 0, "")

	// The document names itself and carries the reference the transfer already has (S7): it takes
	// no numbering of its own.
	pdf.SetTextColor(redR, redG, redB)
	pdf.SetFont("Arial", "B", 9)
	pdf.SetXY(marginLeft, 19.6)
	pdf.CellFormat(titleWidth, 4.5, text(documentTitle), "", 0, "L", false, 0, "")

	boxX := marginLeft + titleWidth + referenceBoxGap
	pdf.SetDrawColor(stampRule, stampRule, stampRule)
	pdf.SetLineWidth(0.2)
	pdf.Rect(boxX, 19.2, referenceBoxWidth, 7, "D")
	pdf.SetFont("Arial", "B", 11)
	pdf.SetXY(boxX, 20.4)
	pdf.CellFormat(referenceBoxWidth, 4.8, fit(doc.Reference, referenceBoxWidth-2), "", 0, "C", false, 0, "")

	pdf.SetDrawColor(redR, redG, redB)
	pdf.SetLineWidth(0.5)
	pdf.Line(marginLeft, 27, marginLeft+contentWidth, 27)
	pdf.SetLineWidth(0.2)

	// The stamp band: the one line of the paper that must be impossible to miss.
	pdf.SetFillColor(stampFill, stampFill, stampFill)
	pdf.SetDrawColor(stampRule, stampRule, stampRule)
	pdf.SetLineWidth(0.3)
	pdf.Rect(marginLeft, 28.4, contentWidth, 9.5, "DF")
	pdf.SetLineWidth(0.2)
	pdf.SetTextColor(redR, redG, redB)
	pdf.SetFont("Arial", "B", 8.5)
	label := text("Acta de despacho")
	// The label cell is measured instead of guessed, so the legend never collides with it.
	labelWidth := pdf.GetStringWidth(label) + 3
	pdf.SetXY(marginLeft+2.5, 29.7)
	pdf.CellFormat(labelWidth, 3.8, label, "", 0, "L", false, 0, "")
	legendWidth := contentWidth - 5 - labelWidth
	pdf.SetXY(marginLeft+2.5+labelWidth, 29.7)
	pdf.CellFormat(legendWidth, 3.8, fit(stampLegend, legendWidth-1), "", 0, "L", false, 0, "")
	pdf.SetFont("Arial", "", 7.2)
	pdf.SetXY(marginLeft+2.5+labelWidth, 33.1)
	pdf.CellFormat(legendWidth, 3.8, fit(stampNote, legendWidth-1), "", 0, "L", false, 0, "")
	pdf.SetTextColor(0, 0, 0)
}

// pageCounter keeps every loose sheet identifiable at its foot: the document, the two branches and
// the Bolivian instant of the dispatch, so a page separated from the rest still says what it
// documents.
func pageCounter(doc Document) string {
	return "Acta de despacho " + doc.Reference + " · " + doc.OriginName + " a " + doc.DestinationName +
		" · " + doc.DispatchedAt.Format(dateTimeLayout)
}

// drawPageCounter prints the document name on the left and "Página X de Y" on the right.
func drawPageCounter(pdf *fpdf.Fpdf, text func(string) string, fit func(string, float64) string, doc Document) {
	pdf.SetY(-12)
	pdf.SetTextColor(mutedRed, mutedGreen, mutedBlue)
	pdf.SetFont("Arial", "I", 8)
	pdf.CellFormat(contentWidth, 5, fit(pageCounter(doc), contentWidth-40), "", 0, "L", false, 0, "")
	pdf.CellFormat(0, 5, text(fmt.Sprintf("Página %d de {nb}", pdf.PageNo())), "", 0, "R", false, 0, "")
	pdf.SetTextColor(0, 0, 0)
}

// drawFacts prints the three facts a reader looks for first: the branch that delivers, the branch
// that receives and the Bolivian instant of the dispatch. The branches print their name and
// nothing else, because a name is all the system stores (S16).
func drawFacts(pdf *fpdf.Fpdf, text func(string) string, fit func(string, float64) string, doc Document) {
	y := pdf.GetY()
	facts := [3][3]string{
		{"Entrega", doc.OriginName, "Origen del despacho"},
		{"Recibe", doc.DestinationName, "Destino de la mercadería"},
		{"Despachada", doc.DispatchedAt.Format(dateTimeLayout), "Hora de Bolivia"},
	}
	for i, fact := range facts {
		x := marginLeft + float64(i)*(factWidth+factGap)
		pdf.SetDrawColor(stampRule, stampRule, stampRule)
		pdf.SetLineWidth(0.2)
		pdf.Rect(x, y, factWidth, factsHeight, "D")
		pdf.SetTextColor(mutedRed, mutedGreen, mutedBlue)
		pdf.SetFont("Arial", "", 6.5)
		pdf.SetXY(x+2.5, y+1.8)
		pdf.CellFormat(factWidth-4, 3, text(fact[0]), "", 0, "L", false, 0, "")
		if i == 2 {
			pdf.SetTextColor(redR, redG, redB)
		} else {
			pdf.SetTextColor(0, 0, 0)
		}
		pdf.SetFont("Arial", "B", 9)
		pdf.SetXY(x+2.5, y+4.7)
		pdf.CellFormat(factWidth-4, 4, fit(fact[1], factWidth-5), "", 0, "L", false, 0, "")
		pdf.SetTextColor(mutedRed, mutedGreen, mutedBlue)
		pdf.SetFont("Arial", "", 6)
		pdf.SetXY(x+2.5, y+8.7)
		pdf.CellFormat(factWidth-4, 3, fit(fact[2], factWidth-5), "", 0, "L", false, 0, "")
	}
	pdf.SetTextColor(0, 0, 0)
	pdf.SetY(y + factsHeight)
}

// segment is one run of the sender line: the emphasis changes within the line, so the line is
// composed of runs instead of one flat string. The gap after a run is explicit because sanitize
// trims the edge spaces of every drawn text.
type segment struct {
	value string
	gap   float64
	bold  bool
	size  float64
	red   int
	green int
	blue  int
}

// drawDispatcher prints who dispatched, from which branch and which kind of transfer this is.
// These are the facts that back the act (S3): the paper never claims a signature, only the record
// of the dispatch.
func drawDispatcher(pdf *fpdf.Fpdf, text func(string) string, fit func(string, float64) string, doc Document) {
	y := pdf.GetY() + 2
	pdf.SetDrawColor(stampRule, stampRule, stampRule)
	pdf.SetLineWidth(0.2)
	pdf.Line(marginLeft, y, marginLeft+contentWidth, y)
	pdf.Line(marginLeft, y+senderHeight, marginLeft+contentWidth, y+senderHeight)

	drawSegments(pdf, text, marginLeft+2, y+1.2, contentWidth-4, []segment{
		{value: dispatchVerbLabel, gap: 1.4, size: 7.5, red: mutedRed, green: mutedGreen, blue: mutedBlue},
		{value: doc.DispatcherName, gap: 1.1, bold: true, size: 9},
		{value: "· " + doc.DispatcherLocation + " · transferencia", gap: 1.4, size: 7.5,
			red: mutedRed, green: mutedGreen, blue: mutedBlue},
		{value: doc.Reference + ",", gap: 1.3, bold: true, size: 9, red: redR, green: redG, blue: redB},
		{value: string(doc.Kind), size: 7.5, red: mutedRed, green: mutedGreen, blue: mutedBlue},
	})
	pdf.SetTextColor(0, 0, 0)
	pdf.SetY(y + senderHeight)
}

// drawSegments writes the runs of one line from the same baseline, truncating the last run that
// does not fit so the line never spills over the margin.
func drawSegments(pdf *fpdf.Fpdf, text func(string) string, x, y, available float64, segments []segment) {
	limit := x + available
	for _, seg := range segments {
		remaining := limit - x
		if remaining <= 0 {
			return
		}
		style := ""
		if seg.bold {
			style = "B"
		}
		pdf.SetFont("Arial", style, seg.size)
		pdf.SetTextColor(seg.red, seg.green, seg.blue)
		width := pdf.GetStringWidth(text(seg.value))
		if width > remaining {
			pdf.SetXY(x, y)
			pdf.CellFormat(remaining, 4.6, paper.FitText(pdf, text, seg.value, remaining), "", 0, "L", false, 0, "")
			return
		}
		pdf.SetXY(x, y)
		pdf.CellFormat(width+seg.gap, 4.6, text(seg.value), "", 0, "L", false, 0, "")
		x += width + seg.gap
	}
}

// drawRow prints one dispatched row in one block: the quantity, the product with its kind under it
// and the detail. The alternating rows carry the pale fill of the paper (S3) and the row is closed
// with its own rule, so a row is never split across pages.
func drawRow(pdf *fpdf.Fpdf, text func(string) string, fit func(string, float64) string, shaded bool, line Line) {
	y := pdf.GetY()
	if shaded {
		paper.RowFill(pdf, marginLeft, y, contentWidth, tableRowHeight)
	}
	productX := marginLeft + columns[0].WidthMM
	detailX := productX + columns[1].WidthMM

	pdf.SetTextColor(0, 0, 0)
	pdf.SetFont("Arial", "", 8)
	pdf.SetXY(marginLeft, y+0.9)
	pdf.CellFormat(columns[0].WidthMM, 3.5, strconv.FormatInt(line.Quantity, 10), "", 0, "R", false, 0, "")

	// The name and its kind are two lines with air between them, and the kind keeps a margin above
	// the rule that closes the row, so neither line ever touches the separator.
	pdf.SetFont("Arial", "B", 8)
	pdf.SetXY(productX+1, y+0.9)
	pdf.CellFormat(columns[1].WidthMM-2, 3.5, fit(line.ProductName, columns[1].WidthMM-3), "", 0, "L", false, 0, "")
	pdf.SetTextColor(mutedRed, mutedGreen, mutedBlue)
	pdf.SetFont("Arial", "", 6)
	pdf.SetXY(productX+1, y+4.2)
	pdf.CellFormat(columns[1].WidthMM-2, 2.6, fit(string(line.Kind), columns[1].WidthMM-3), "", 0, "L", false, 0, "")

	pdf.SetTextColor(0, 0, 0)
	pdf.SetFont("Arial", "", 8)
	pdf.SetXY(detailX, y+0.9)
	pdf.CellFormat(columns[2].WidthMM-1, 3.5, fit(line.Detail, columns[2].WidthMM-2), "", 0, "L", false, 0, "")

	pdf.SetDrawColor(rowRule, rowRule, rowRule)
	pdf.SetLineWidth(0.2)
	pdf.Line(marginLeft, y+tableRowHeight, marginLeft+contentWidth, y+tableRowHeight)
	pdf.SetY(y + tableRowHeight)
}

// drawTotal prints the two totals of the act: how many lines and how many units left. There is no
// amount to close with, because a transfer moves no money (S5), and so the closing block has plain
// rows only: no red emphasis row, since none of these figures is money.
func drawTotal(pdf *fpdf.Fpdf, text func(string) string, fit func(string, float64) string, doc Document) {
	pdf.SetY(pdf.GetY() + 3)
	amountWidth := paper.TotalsWidthMM - paper.TotalsWidthMM*0.45
	pdf.SetFont("Arial", "B", 8)
	paper.Totals(pdf, []paper.Row{
		{Label: text(totalsLines), Amount: text(strconv.Itoa(doc.Totals.Lines))},
		{Label: text(totalsUnits), Amount: fit(strconv.FormatInt(doc.Totals.Units, 10), amountWidth-2)},
	})
}

// drawObservations prints the box that is filled by hand at the dispatch and at the receipt. It
// has a fixed height, so it is a writing box and not a page filler. It is paper only: nothing
// written there returns to the system, and nothing the system records later changes this sheet.
func drawObservations(pdf *fpdf.Fpdf, text func(string) string, y, height float64) {
	pdf.SetDrawColor(stampRule, stampRule, stampRule)
	pdf.SetLineWidth(0.2)
	pdf.Rect(marginLeft, y, contentWidth, height, "D")
	pdf.SetTextColor(mutedRed, mutedGreen, mutedBlue)
	pdf.SetFont("Arial", "B", 7)
	pdf.SetXY(marginLeft+2.5, y+2.2)
	pdf.CellFormat(contentWidth-5, 3.6, text(observationTitle), "", 0, "L", false, 0, "")
	pdf.SetFont("Arial", "", 7)
	pdf.SetXY(marginLeft+2.5, y+6.6)
	pdf.MultiCell(contentWidth-5, noteLineHeight, text(observationNote), "", "L", false)
	pdf.SetTextColor(0, 0, 0)
	pdf.SetY(y + height)
}

// notesOf is the closing copy of one act: the first note says the dispatch in the words of the
// document, so the two branch names are the ones printed in the header.
func notesOf(doc Document) []string {
	return []string{
		fmt.Sprintf(footerNotes[0], doc.OriginName, doc.DestinationName),
		footerNotes[1],
		footerNotes[2],
	}
}

// footerHeight measures the notes and the two signatures at the current font, so the block can be
// pinned to the bottom of the page without ever being split.
func footerHeight(pdf *fpdf.Fpdf, text func(string) string, doc Document) float64 {
	height := 0.0
	for _, note := range notesOf(doc) {
		height += float64(len(pdf.SplitLines([]byte(text(note)), contentWidth))) * noteLineHeight
	}
	return height + signatureGap + signatureLabelHeight
}

// drawFooter prints the notes of what the paper is and is not, and the two signature lines: the
// branch that delivers and the branch that receives sign by hand, in the real world (S2, S3).
func drawFooter(pdf *fpdf.Fpdf, text func(string) string, doc Document, y float64) {
	pdf.SetY(y)
	pdf.SetTextColor(mutedRed, mutedGreen, mutedBlue)
	pdf.SetFont("Arial", "", noteFontSize)
	for _, note := range notesOf(doc) {
		pdf.MultiCell(contentWidth, noteLineHeight, text(note), "", "L", false)
	}

	signatureY := pdf.GetY() + signatureGap
	signatureWidth := (contentWidth - 24) / 2
	for i, label := range signatureLabels {
		x := marginLeft + float64(i)*(signatureWidth+24)
		pdf.SetDrawColor(mutedRed, mutedGreen, mutedBlue)
		pdf.SetLineWidth(0.2)
		pdf.Line(x, signatureY, x+signatureWidth, signatureY)
		pdf.SetTextColor(0, 0, 0)
		pdf.SetFont("Arial", "B", 7.5)
		pdf.SetXY(x, signatureY+1)
		pdf.CellFormat(signatureWidth, 3.6, text(label), "", 0, "L", false, 0, "")
		pdf.SetTextColor(mutedRed, mutedGreen, mutedBlue)
		pdf.SetFont("Arial", "", 6.5)
		pdf.SetXY(x, signatureY+4.6)
		pdf.CellFormat(signatureWidth, 3.4, text(signatureDetail), "", 0, "L", false, 0, "")
	}
	pdf.SetTextColor(0, 0, 0)
}
