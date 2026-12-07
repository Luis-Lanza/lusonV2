package transferact

import (
	"fmt"
	"strconv"

	"github.com/go-pdf/fpdf"
)

// The palette of the sheet, restated from design/system.md so the paper is the same document as
// the screens: wine for what the branches sign and for the closing figure, muted gray for the
// labels, and a light rule between rows.
const (
	wineRed   = 0x7A
	wineGreen = 0x1F
	wineBlue  = 0x3D

	mutedRed   = 0x6B
	mutedGreen = 0x62
	mutedBlue  = 0x67

	ruleRed   = 0xDE
	ruleGreen = 0xD7
	ruleBlue  = 0xDA
)

const (
	pageWidthMM  = 210.0
	pageHeightMM = 297.0
	marginLeft   = 12.0
	marginRight  = 12.0
	// marginTop leaves room for the header and the stamp band, which are drawn on every page by
	// the fpdf header function, and starts the body of the first page below them.
	marginTop    = 42.0
	marginBottom = 16.0
	contentWidth = pageWidthMM - marginLeft - marginRight

	lineHeight = 4.6
	// tableRowHeight is the height of one dispatched row: the product name and, under it, its
	// kind, with air above the rule that closes the row. A row is written in one block, so it is
	// never split across pages.
	tableRowHeight  = 8.5
	tableHeadHeight = 6.0

	dateTimeLayout = "02/01/2006 · 15:04"
)

// The copy of the paper. It is frozen here because it is the product's promise and not the
// printer's invention: the act states what left the origin (S4), that it is not a sales receipt
// and not a fiscal invoice, that it charges and reserves nothing, and that it records a movement
// between branches of the same business (S14).
const (
	stampLegend       = "Salida de mercadería entre sucursales"
	stampNote         = "No es comprobante de venta ni factura fiscal: deja constancia de lo que salió del origen."
	observationTitle  = "Observaciones"
	observationNote   = "Se escribe a mano al despachar y al recibir: bultos abiertos, golpes visibles, faltantes. Lo que se registre después en el sistema no cambia este papel."
	signatureDetail   = "Aclaración · Carnet · Hora"
	dispatchVerbLabel = "Despachó"
)

// footerNotes are the closing notes of the act, in the words of S14 and S3.
var footerNotes = [3]string{
	"Esta acta deja constancia de la mercadería que salió de %s con destino a %s. No registra ninguna venta, no cobra nada y no descuenta stock: el stock se movió en el sistema al confirmar el despacho.",
	"La mercadería se entrega contada y revisada. La firma de quien recibe no libera al destino de registrar en el sistema lo que efectivamente llegue.",
	"Este documento no es un comprobante de venta ni una factura fiscal, y no reserva nada: deja constancia de una salida de mercadería entre sucursales del mismo negocio.",
}

// signatureLabels are the two lines the paper is signed on, by hand, in the real world (S3).
var signatureLabels = [2]string{"Entregado por", "Recibido conforme"}

// column is one table column of the sheet: the frozen width, its heading and the alignment of its
// cells. The widths add up to contentWidth exactly.
type column struct {
	width float64
	title string
	align string
}

var columns = []column{
	{width: 16, title: "Cant.", align: "R"},
	{width: 85, title: "Producto", align: "L"},
	{width: 85, title: "Detalle", align: "L"},
}

const (
	// factsHeight is the height of the three fact boxes under the stamp band.
	factsHeight = 14.0
	factWidth   = 60.0
	factGap     = 3.0
	// senderHeight is the height of the line that names who dispatched.
	senderHeight = 7.0
	// totalBlockHeight is the height reserved for the two closing totals, and observationHeight the
	// fixed height of the box that is filled by hand -- a writing box, not a page filler. Both are
	// reserved before they are drawn, so neither is split by a page break.
	totalBlockHeight  = 13.5
	observationHeight = 42.0

	noteFontSize   = 7.0
	noteLineHeight = 3.8
	// signatureGap separates the notes from the two signature lines, whose label sits under its
	// rule and carries the small line for the aclaración, the carnet and the hora.
	signatureGap         = 9.0
	signatureLabelHeight = 9.0
)

// drawHeader draws the top of every page: the business, the branch that dispatched, the name of
// the document, its reference in a box, and the stamp band that says what the paper is.
func drawHeader(pdf *fpdf.Fpdf, text func(string) string, fit func(string, float64) string, doc Document) {
	pdf.SetFillColor(wineRed, wineGreen, wineBlue)
	pdf.Rect(marginLeft, 11, 11, 11, "F")
	pdf.SetTextColor(255, 255, 255)
	pdf.SetFont("Arial", "B", 14)
	pdf.SetXY(marginLeft, 13.4)
	pdf.CellFormat(11, 6, text("L"), "", 0, "C", false, 0, "")

	pdf.SetTextColor(wineRed, wineGreen, wineBlue)
	pdf.SetFont("Arial", "B", 15)
	pdf.SetXY(marginLeft+13, 11.5)
	pdf.CellFormat(85, 6, text(doc.BusinessName), "", 0, "L", false, 0, "")
	pdf.SetTextColor(mutedRed, mutedGreen, mutedBlue)
	pdf.SetFont("Arial", "", 7.5)
	pdf.SetXY(marginLeft+13, 17.4)
	pdf.CellFormat(95, 4, fit(doc.OriginName+" · acta de despacho", 94), "", 0, "L", false, 0, "")

	// On the right, the document names itself and carries the reference the transfer already has
	// (S7): it takes no numbering of its own.
	pdf.SetTextColor(mutedRed, mutedGreen, mutedBlue)
	pdf.SetFont("Arial", "B", 9)
	pdf.SetXY(marginLeft+contentWidth-78, 11.5)
	pdf.CellFormat(78, 4.5, text("ACTA DE DESPACHO"), "", 0, "R", false, 0, "")
	boxWidth := 34.0
	boxX := marginLeft + contentWidth - boxWidth
	pdf.SetDrawColor(ruleRed, ruleGreen, ruleBlue)
	pdf.SetLineWidth(0.2)
	pdf.Rect(boxX, 16.4, boxWidth, 7, "D")
	pdf.SetTextColor(wineRed, wineGreen, wineBlue)
	pdf.SetFont("Arial", "B", 12)
	pdf.SetXY(boxX, 17.6)
	pdf.CellFormat(boxWidth, 4.8, fit(doc.Reference, boxWidth-2), "", 0, "C", false, 0, "")

	pdf.SetDrawColor(wineRed, wineGreen, wineBlue)
	pdf.SetLineWidth(0.5)
	pdf.Line(marginLeft, 25.4, marginLeft+contentWidth, 25.4)
	pdf.SetLineWidth(0.2)

	// The stamp band: the one line of the paper that must be impossible to miss.
	pdf.SetFillColor(0xF5, 0xE8, 0xED)
	pdf.SetDrawColor(0xD9, 0xB3, 0xC1)
	pdf.SetLineWidth(0.3)
	pdf.Rect(marginLeft, 27, contentWidth, 11, "DF")
	pdf.SetLineWidth(0.2)
	pdf.SetTextColor(wineRed, wineGreen, wineBlue)
	pdf.SetFont("Arial", "B", 9)
	title := text("Acta de despacho")
	// The label cell is measured instead of guessed, so the legend never collides with it.
	titleWidth := pdf.GetStringWidth(title) + 4
	pdf.SetXY(marginLeft+2.5, 28.6)
	pdf.CellFormat(titleWidth, 3.8, title, "", 0, "L", false, 0, "")
	legendWidth := contentWidth - 5 - titleWidth
	pdf.SetFont("Arial", "B", 8.5)
	pdf.SetXY(marginLeft+2.5+titleWidth, 28.6)
	pdf.CellFormat(legendWidth, 3.8, fit(stampLegend, legendWidth-1), "", 0, "L", false, 0, "")
	pdf.SetFont("Arial", "", 7.5)
	pdf.SetXY(marginLeft+2.5+titleWidth, 32.6)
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
// that receives and the Bolivian instant of the dispatch (S12). The branches print their name and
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
		pdf.SetDrawColor(ruleRed, ruleGreen, ruleBlue)
		pdf.SetLineWidth(0.2)
		pdf.Rect(x, y, factWidth, factsHeight, "D")
		pdf.SetTextColor(mutedRed, mutedGreen, mutedBlue)
		pdf.SetFont("Arial", "", 6.5)
		pdf.SetXY(x+2.5, y+2.2)
		pdf.CellFormat(factWidth-4, 3, text(fact[0]), "", 0, "L", false, 0, "")
		if i == 2 {
			pdf.SetTextColor(wineRed, wineGreen, wineBlue)
		} else {
			pdf.SetTextColor(0, 0, 0)
		}
		pdf.SetFont("Arial", "B", 9.5)
		pdf.SetXY(x+2.5, y+5.8)
		pdf.CellFormat(factWidth-4, 4.5, fit(fact[1], factWidth-5), "", 0, "L", false, 0, "")
		pdf.SetTextColor(mutedRed, mutedGreen, mutedBlue)
		pdf.SetFont("Arial", "", 6)
		pdf.SetXY(x+2.5, y+10.4)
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
	pdf.SetDrawColor(ruleRed, ruleGreen, ruleBlue)
	pdf.SetLineWidth(0.2)
	pdf.Line(marginLeft, y, marginLeft+contentWidth, y)
	pdf.Line(marginLeft, y+senderHeight, marginLeft+contentWidth, y+senderHeight)

	drawSegments(pdf, text, marginLeft+2, y+1.2, contentWidth-4, []segment{
		{value: dispatchVerbLabel, gap: 1.4, size: 7.5, red: mutedRed, green: mutedGreen, blue: mutedBlue},
		{value: doc.DispatcherName, gap: 1.1, bold: true, size: 9},
		{value: "· " + doc.DispatcherLocation + " · transferencia", gap: 1.4, size: 7.5,
			red: mutedRed, green: mutedGreen, blue: mutedBlue},
		{value: doc.Reference + ",", gap: 1.3, bold: true, size: 9, red: wineRed, green: wineGreen, blue: wineBlue},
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
			pdf.CellFormat(remaining, 4.6, fitText(pdf, text, seg.value, remaining), "", 0, "L", false, 0, "")
			return
		}
		pdf.SetXY(x, y)
		pdf.CellFormat(width+seg.gap, 4.6, text(seg.value), "", 0, "L", false, 0, "")
		x += width + seg.gap
	}
}

// drawRow prints one dispatched row in one block: the quantity, the product with its kind under it
// and the detail. The row is closed with its own rule, so a row is never split across pages.
func drawRow(pdf *fpdf.Fpdf, text func(string) string, fit func(string, float64) string, line Line) {
	y := pdf.GetY()
	productX := marginLeft + columns[0].width
	detailX := productX + columns[1].width

	pdf.SetTextColor(0, 0, 0)
	pdf.SetFont("Arial", "", 8)
	pdf.SetXY(marginLeft, y+1)
	pdf.CellFormat(columns[0].width, 3.8, strconv.FormatInt(line.Quantity, 10), "", 0, "R", false, 0, "")

	// The name and its kind are two lines with air between them, and the kind keeps a margin above
	// the rule that closes the row, so neither line ever touches the separator.
	pdf.SetFont("Arial", "B", 8)
	pdf.SetXY(productX+1, y+1)
	pdf.CellFormat(columns[1].width-2, 3.8, fit(line.ProductName, columns[1].width-3), "", 0, "L", false, 0, "")
	pdf.SetTextColor(mutedRed, mutedGreen, mutedBlue)
	pdf.SetFont("Arial", "", 6)
	pdf.SetXY(productX+1, y+4.6)
	pdf.CellFormat(columns[1].width-2, 3.2, fit(string(line.Kind), columns[1].width-3), "", 0, "L", false, 0, "")

	pdf.SetTextColor(0, 0, 0)
	pdf.SetFont("Arial", "", 8)
	pdf.SetXY(detailX, y+1)
	pdf.CellFormat(columns[2].width-1, 3.8, fit(line.Detail, columns[2].width-2), "", 0, "L", false, 0, "")

	pdf.SetDrawColor(ruleRed, ruleGreen, ruleBlue)
	pdf.SetLineWidth(0.2)
	pdf.Line(marginLeft, y+tableRowHeight, marginLeft+contentWidth, y+tableRowHeight)
	pdf.SetY(y + tableRowHeight)
}

// drawTotal prints the two totals of the act: how many lines and how many units left. There is no
// amount to close with, because a transfer moves no money (S9).
func drawTotal(pdf *fpdf.Fpdf, text func(string) string, fit func(string, float64) string, doc Document) {
	y := pdf.GetY() + 3
	settleX := marginLeft + contentWidth*0.45
	settleWidth := marginLeft + contentWidth - settleX
	pdf.SetDrawColor(ruleRed, ruleGreen, ruleBlue)
	pdf.SetLineWidth(0.2)
	pdf.Line(settleX, y, marginLeft+contentWidth, y)

	pdf.SetXY(settleX, y+1.5)
	pdf.SetTextColor(mutedRed, mutedGreen, mutedBlue)
	pdf.SetFont("Arial", "B", 8)
	pdf.CellFormat(settleWidth*0.5, 4.5, text("Líneas"), "", 0, "L", false, 0, "")
	pdf.SetTextColor(0, 0, 0)
	pdf.CellFormat(settleWidth*0.5, 4.5, text(strconv.Itoa(doc.Totals.Lines)), "", 0, "R", false, 0, "")

	pdf.SetDrawColor(ruleRed, ruleGreen, ruleBlue)
	pdf.Line(settleX, y+6.4, marginLeft+contentWidth, y+6.4)
	pdf.SetXY(settleX, y+7)
	pdf.SetTextColor(mutedRed, mutedGreen, mutedBlue)
	pdf.SetFont("Arial", "B", 8)
	pdf.CellFormat(settleWidth*0.45, 6.5, text("Total de unidades"), "", 0, "L", false, 0, "")
	pdf.SetTextColor(wineRed, wineGreen, wineBlue)
	pdf.SetFont("Arial", "B", 14)
	pdf.CellFormat(settleWidth*0.55, 6.5, fit(strconv.FormatInt(doc.Totals.Units, 10), settleWidth*0.55-1),
		"", 0, "R", false, 0, "")
	pdf.SetTextColor(0, 0, 0)
	pdf.SetY(y + totalBlockHeight)
}

// drawObservations prints the box that is filled by hand at the dispatch and at the receipt. It
// grows to fill the sheet, as the artboard draws it. It is paper only: nothing written there
// returns to the system, and nothing the system records later changes this sheet (S10).
func drawObservations(pdf *fpdf.Fpdf, text func(string) string, y, height float64) {
	pdf.SetDrawColor(ruleRed, ruleGreen, ruleBlue)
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
