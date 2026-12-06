package proforma

import (
	"strconv"
	"strings"

	"github.com/go-pdf/fpdf"
)

// The palette of the sheet, restated from design/system.md so the paper is the same
// document as the screens: wine for what the branch signs, muted gray for the labels.
const (
	wineRed   = 0x7A
	wineGreen = 0x1F
	wineBlue  = 0x3D

	mutedRed   = 0x6B
	mutedGreen = 0x62
	mutedBlue  = 0x67
)

// stampReservation is the second line of the stamp band: a quote holds nothing (S4).
const stampReservation = "No reserva mercadería: la disponibilidad se confirma al momento de la venta."

// footerNotes is the copy of the paper, frozen here because it is the product's promise and
// not the printer's invention: the prices are frozen at issue and a new quote is needed
// after the expiry (S7, S9), the goods are not reserved (S4), and this is not a fiscal
// invoice (S12).
var footerNotes = []string{
	"Los precios de cada línea son los de la sucursal al momento de emitir y quedaron congelados en este documento. Pasada la fecha de validez hay que pedir una cotización nueva: la lista de precios puede haber cambiado.",
	"La mercadería no está reservada. La disponibilidad se confirma al momento de la venta.",
	"Este documento no es una factura fiscal ni un comprobante de venta.",
}

// signatureLabels are the two lines the paper is signed on.
var signatureLabels = [2]string{"Firma del vendedor", "Conformidad del cliente"}

// column is one table column of the sheet: the frozen width, its heading and the alignment
// of its cells. The widths add up to contentWidth exactly.
type column struct {
	width float64
	title string
	align string
}

var columns = []column{
	{width: 14, title: "Cant.", align: "R"},
	{width: 56, title: "Producto", align: "L"},
	{width: 46, title: "Detalle", align: "L"},
	{width: 35, title: "Precio unit.", align: "R"},
	{width: 35, title: "Subtotal", align: "R"},
}

const (
	// factsHeight is the height of the row of facts under the stamp band, and clientHeight the
	// height of the client block under it.
	factsHeight  = 13.0
	clientHeight = 15.0
	factWidth    = 60.0
	factGap      = 3.0
	// totalRowHeight is the height reserved for the quoted total -- its gap, its rule and its
	// label and amount -- so it is never split by a page break.
	totalRowHeight = 12.0

	noteFontSize   = 7.0
	noteLineHeight = 3.8
	// signatureGap separates the notes from the two signature lines, whose label sits 1mm
	// under its rule and is 4mm tall.
	signatureGap         = 9.0
	signatureLabelHeight = 5.0
)

// branchLine is the small print under the brand: the branch, where it is and how to call it,
// each part only when the document carries it.
func branchLine(doc Document) string {
	parts := make([]string, 0, 3)
	for _, part := range []string{doc.BranchName, doc.BranchAddress, doc.BranchPhone} {
		if value := sanitize(part); value != "" {
			parts = append(parts, value)
		}
	}
	return strings.Join(parts, " · ")
}

// drawFacts prints the three facts a client reads first: the branch that quotes, when the
// quote was issued (date and time) and until when it is valid. The expiry is drawn in the
// colour of the document because it is the load-bearing fact of a quote (S9).
func drawFacts(pdf *fpdf.Fpdf, text func(string) string, fit func(string, float64) string, doc Document) {
	y := pdf.GetY()
	facts := [3][2]string{
		{"Sucursal", doc.BranchName},
		{"Emitida", doc.IssuedAt.Format(dateTimeLayout)},
		{"Válida hasta", doc.ValidUntil.Format(dateLayout)},
	}
	for i, fact := range facts {
		x := marginLeft + float64(i)*(factWidth+factGap)
		pdf.SetDrawColor(0xDE, 0xD7, 0xDA)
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
		pdf.SetXY(x+2.5, y+5.6)
		pdf.CellFormat(factWidth-4, 4.5, fit(fact[1], factWidth-5), "", 0, "L", false, 0, "")
	}
	pdf.SetTextColor(0, 0, 0)
	pdf.SetY(y + factsHeight)
}

// drawClient prints the client block of S6: nombre, teléfono and documento. A value the
// client did not give is drawn as nothing at all, never as a zero.
func drawClient(pdf *fpdf.Fpdf, text func(string) string, fit func(string, float64) string, customer Customer) {
	y := pdf.GetY() + 3
	pdf.SetFillColor(0xF5, 0xE8, 0xED)
	pdf.SetDrawColor(0xD9, 0xB3, 0xC1)
	pdf.SetLineWidth(0.3)
	pdf.Rect(marginLeft, y, contentWidth, clientHeight, "DF")
	pdf.SetLineWidth(0.2)
	pdf.SetTextColor(wineRed, wineGreen, wineBlue)
	pdf.SetFont("Arial", "B", 8.5)
	pdf.SetXY(marginLeft+2.5, y+2.2)
	pdf.CellFormat(contentWidth-5, 3.6, text("Cliente"), "", 0, "L", false, 0, "")

	fields := [3][2]string{
		{"Nombre", sanitize(customer.Name)},
		{"Teléfono", sanitize(customer.Phone)},
		{"Documento", sanitize(customer.Document)},
	}
	for i, field := range fields {
		if field[1] == "" {
			continue
		}
		x := marginLeft + 2.5 + float64(i)*(factWidth+factGap)
		width := factWidth - 5
		pdf.SetTextColor(mutedRed, mutedGreen, mutedBlue)
		pdf.SetFont("Arial", "", 6.5)
		pdf.SetXY(x, y+6.8)
		pdf.CellFormat(width, 3, text(field[0]), "", 0, "L", false, 0, "")
		pdf.SetTextColor(0, 0, 0)
		pdf.SetFont("Arial", "B", 9)
		pdf.SetXY(x, y+9.8)
		pdf.CellFormat(width, 4, fit(field[1], width), "", 0, "L", false, 0, "")
	}
	pdf.SetTextColor(0, 0, 0)
	pdf.SetY(y + clientHeight)
}

// drawRow prints one quoted line in one block: the quantity, the product with its kind under
// it, the detail, the frozen unit price and the frozen subtotal, right-aligned. The row is
// closed with its own rule, so a row is never split across pages.
func drawRow(pdf *fpdf.Fpdf, text func(string) string, fit func(string, float64) string, line Line, unitPrice, subtotal string) {
	y := pdf.GetY()
	quantityWidth := columns[0].width
	productX := marginLeft + quantityWidth
	detailX := productX + columns[1].width
	priceX := detailX + columns[2].width
	subtotalX := priceX + columns[3].width

	pdf.SetTextColor(0, 0, 0)
	pdf.SetFont("Arial", "", 8)
	pdf.SetXY(marginLeft, y+1.4)
	pdf.CellFormat(quantityWidth, 3.6, strconv.Itoa(line.Quantity), "", 0, "R", false, 0, "")

	pdf.SetFont("Arial", "B", 8)
	pdf.SetXY(productX+1, y+0.2)
	pdf.CellFormat(columns[1].width-2, 3.6, fit(line.ProductName, columns[1].width-3), "", 0, "L", false, 0, "")
	pdf.SetTextColor(mutedRed, mutedGreen, mutedBlue)
	pdf.SetFont("Arial", "", 6)
	pdf.SetXY(productX+1, y+2.5)
	pdf.CellFormat(columns[1].width-2, 2.4, fit(string(line.Kind), columns[1].width-3), "", 0, "L", false, 0, "")

	pdf.SetTextColor(0, 0, 0)
	pdf.SetFont("Arial", "", 8)
	pdf.SetXY(detailX, y+1.4)
	pdf.CellFormat(columns[2].width-2, 3.6, fit(line.Detail, columns[2].width-3), "", 0, "L", false, 0, "")

	pdf.SetXY(priceX, y+1.4)
	pdf.CellFormat(columns[3].width-1, 3.6, fit(unitPrice, columns[3].width-1), "", 0, "R", false, 0, "")

	pdf.SetFont("Arial", "B", 8)
	pdf.SetXY(subtotalX, y+1.4)
	pdf.CellFormat(columns[4].width, 3.6, fit(subtotal, columns[4].width-1), "", 0, "R", false, 0, "")

	pdf.SetDrawColor(0xDE, 0xD7, 0xDA)
	pdf.SetLineWidth(0.2)
	pdf.Line(marginLeft, y+tableRowHeight, marginLeft+contentWidth, y+tableRowHeight)
	pdf.SetY(y + tableRowHeight)
}

// drawTotal prints the quoted total: the only closing figure of the paper. Nothing was
// charged, so there is no payment block at all -- not a heading, not a method, not an amount
// received: this quotation registers no charge.
func drawTotal(pdf *fpdf.Fpdf, text func(string) string, fit func(string, float64) string, total string) {
	y := pdf.GetY() + 3
	settleX := marginLeft + contentWidth*0.42
	settleWidth := contentWidth - (settleX - marginLeft)
	pdf.SetDrawColor(0xDE, 0xD7, 0xDA)
	pdf.SetLineWidth(0.2)
	pdf.Line(settleX, y, marginLeft+contentWidth, y)

	pdf.SetY(y + 1.5)
	pdf.SetX(settleX)
	pdf.SetTextColor(mutedRed, mutedGreen, mutedBlue)
	pdf.SetFont("Arial", "B", 8)
	pdf.CellFormat(settleWidth*0.45, 7, text("Total cotizado"), "", 0, "L", false, 0, "")
	pdf.SetTextColor(wineRed, wineGreen, wineBlue)
	pdf.SetFont("Arial", "B", 14)
	pdf.CellFormat(settleWidth*0.55, 7, fit(total, settleWidth*0.55-1), "", 1, "R", false, 0, "")
	pdf.SetTextColor(0, 0, 0)
	pdf.SetY(y + totalRowHeight)
}

// footerHeight measures the notes and the two signatures at the current font, so the block
// can be pinned to the bottom of the page without ever being split.
func footerHeight(pdf *fpdf.Fpdf, text func(string) string) float64 {
	height := 0.0
	for _, note := range footerNotes {
		height += float64(len(pdf.SplitLines([]byte(text(note)), contentWidth))) * noteLineHeight
	}
	// The two rules and their labels, with the gap that separates them from the notes.
	return height + signatureGap + signatureLabelHeight
}

// drawFooter prints the notes of what the document promises and the two signature lines:
// the seller states the quote and the client agrees to it, and neither of them signs a sale.
func drawFooter(pdf *fpdf.Fpdf, text func(string) string, y float64) {
	pdf.SetY(y)
	pdf.SetTextColor(mutedRed, mutedGreen, mutedBlue)
	pdf.SetFont("Arial", "", noteFontSize)
	for _, note := range footerNotes {
		pdf.MultiCell(contentWidth, noteLineHeight, text(note), "", "L", false)
	}

	signatureY := pdf.GetY() + signatureGap
	signatureWidth := (contentWidth - 24) / 2
	for i, label := range signatureLabels {
		x := marginLeft + float64(i)*(signatureWidth+24)
		pdf.SetDrawColor(mutedRed, mutedGreen, mutedBlue)
		pdf.SetLineWidth(0.2)
		pdf.Line(x, signatureY, x+signatureWidth, signatureY)
		pdf.SetTextColor(mutedRed, mutedGreen, mutedBlue)
		pdf.SetFont("Arial", "", 7.5)
		pdf.SetXY(x, signatureY+1)
		pdf.CellFormat(signatureWidth, 4, text(label), "", 0, "C", false, 0, "")
	}
	pdf.SetTextColor(0, 0, 0)
}
