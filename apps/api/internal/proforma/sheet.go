package proforma

import (
	"strconv"

	"github.com/go-pdf/fpdf"

	"luson/api/internal/paper"
)

// The palette of the sheet is the palette of the paper (S3): the red of the models for what
// closes the table and the document, the muted grey of the screens for a label or a note.
const (
	redR, redG, redB     = paper.RedR, paper.RedG, paper.RedB
	mutedRed, mutedGreen = paper.MutedR, paper.MutedG
	mutedBlue            = paper.MutedB
	stampFill            = 0xF5 // the tint of the stamp band and of the client block
	stampRule            = 0xD9 // and its hairline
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

// columns is the table of the sheet, measured for the usable band of the Carta page (S1): the
// widths add up to paper.ContentWidthMM exactly, so the heading band of S3 never ends short of,
// or past, the table it heads.
var columns = []paper.Column{
	{WidthMM: 12, Title: "Cant.", Align: "R"},
	{WidthMM: 54, Title: "Producto", Align: "L"},
	{WidthMM: 41.1, Title: "Detalle", Align: "L"},
	{WidthMM: 29, Title: "Precio unit.", Align: "R"},
	{WidthMM: 29, Title: "Subtotal", Align: "R"},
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
	// factsHeight is the height of the row of facts under the stamp band, and clientHeight the
	// height of the client block under it.
	factsHeight  = 12.0
	clientHeight = 13.0
	factGap      = 3.0
	// userLineHeight is the height of the line that names the account that issued the quote (S8).
	userLineHeight = 4.5
	// totalBlockHeight is the height reserved for the closing block -- its gap and its red row
	// -- so it is never split by a page break.
	totalBlockHeight = 3.0 + paper.TotalsRowMM

	noteFontSize   = 7.0
	noteLineHeight = 3.8
	// signatureGap separates the notes from the two signature lines, whose label sits 1mm
	// under its rule and is 4mm tall.
	signatureGap         = 9.0
	signatureLabelHeight = 5.0
)

// factWidth is the width of one box of the facts row and of one field of the client block:
// the usable band split in three, with a gap between the boxes.
const factWidth = (contentWidth - 2*factGap) / 3

// brandWidth is the width the brand block of the header may use: the sheet minus the logo and
// the space that separates the two.
const brandWidth = contentWidth - paper.LogoWidthMM - 4

// branchLine is the small print under the brand: the branch that quotes, and the name of that
// branch is all this system stores of one (S9).
func branchLine(doc Document) string {
	return paper.Sanitize(doc.BranchName)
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
		pdf.SetXY(x+2.5, y+5)
		pdf.CellFormat(factWidth-4, 4.5, fit(fact[1], factWidth-5), "", 0, "L", false, 0, "")
	}
	pdf.SetTextColor(0, 0, 0)
	pdf.SetY(y + factsHeight)
}

// drawClient prints the client block of S6: nombre, teléfono and documento. A value the
// client did not give is drawn as nothing at all, never as a zero.
func drawClient(pdf *fpdf.Fpdf, text func(string) string, fit func(string, float64) string, customer Customer) {
	y := pdf.GetY() + 3
	pdf.SetFillColor(stampFill, stampFill, stampFill)
	pdf.SetDrawColor(stampRule, stampRule, stampRule)
	pdf.SetLineWidth(0.3)
	pdf.Rect(marginLeft, y, contentWidth, clientHeight, "DF")
	pdf.SetLineWidth(0.2)
	pdf.SetTextColor(redR, redG, redB)
	pdf.SetFont("Arial", "B", 8.5)
	pdf.SetXY(marginLeft+2.5, y+1.8)
	pdf.CellFormat(contentWidth-5, 3.4, text("Cliente"), "", 0, "L", false, 0, "")

	fields := [3][2]string{
		{"Nombre", paper.Sanitize(customer.Name)},
		{"Teléfono", paper.Sanitize(customer.Phone)},
		{"Documento", paper.Sanitize(customer.Document)},
	}
	for i, field := range fields {
		if field[1] == "" {
			continue
		}
		x := marginLeft + 2.5 + float64(i)*(factWidth+factGap)
		width := factWidth - 5
		pdf.SetTextColor(mutedRed, mutedGreen, mutedBlue)
		pdf.SetFont("Arial", "", 6.5)
		pdf.SetXY(x, y+5.8)
		pdf.CellFormat(width, 3, text(field[0]), "", 0, "L", false, 0, "")
		pdf.SetTextColor(0, 0, 0)
		pdf.SetFont("Arial", "B", 9)
		pdf.SetXY(x, y+8.6)
		pdf.CellFormat(width, 4, fit(field[1], width), "", 0, "L", false, 0, "")
	}
	pdf.SetTextColor(0, 0, 0)
	pdf.SetY(y + clientHeight)
}

// userField joins the label of the issuing user and its value, with the copy of the certificate and
// the acta: one drawn string, so a person's name is never split across two cells. An account that no
// longer exists names nobody, so the line is omitted entirely: never "No registrado", never an
// invented name.
func userField(user string) string {
	value := paper.Sanitize(user)
	if value == "" {
		return ""
	}
	return "Usuario: " + value
}

// drawUser prints the account that issued the quote (S8) under the client it was issued to, on the
// line the reference model puts beside the client's name. It is a fact of the header, drawn in the
// body type of the field values and without a frame of its own: the paper states it, it does not
// open a second block for it.
//
// An account that no longer exists names nobody: the line is not drawn at all -- no label, no empty
// cell, no placeholder -- and the table below keeps its place because nothing was reserved for a
// line the document does not carry.
func drawUser(pdf *fpdf.Fpdf, text func(string) string, fit func(string, float64) string, doc Document) {
	field := userField(doc.UserName)
	if field == "" {
		return
	}
	y := pdf.GetY() + 1.6
	pdf.SetTextColor(0, 0, 0)
	pdf.SetFont("Arial", "", 9)
	pdf.SetXY(marginLeft+2.5, y)
	pdf.CellFormat(contentWidth-5, 4, fit(field, contentWidth-5), "", 0, "L", false, 0, "")
	pdf.SetY(y + userLineHeight)
}

// drawRow prints one quoted line in one block: the quantity, the product with its kind under
// it, the detail, the frozen unit price and the frozen subtotal, right-aligned. The row is
// closed with its own rule, so a row is never split across pages.
func drawRow(pdf *fpdf.Fpdf, text func(string) string, fit func(string, float64) string, shaded bool, line Line, unitPrice, subtotal string) {
	y := pdf.GetY()
	// The alternating rows of S3: the fill marks the reading line of the table.
	if shaded {
		paper.RowFill(pdf, marginLeft, y, contentWidth, tableRowHeight)
	}
	quantityWidth := columns[0].WidthMM
	productX := marginLeft + quantityWidth
	detailX := productX + columns[1].WidthMM
	priceX := detailX + columns[2].WidthMM
	subtotalX := priceX + columns[3].WidthMM
	// The product name and its kind share the row: the name sits on the first line and the
	// kind under it in the small type of a label.
	kindHeight := 2.4
	lineTop := (tableRowHeight - (3.4 + kindHeight)) / 2

	pdf.SetTextColor(0, 0, 0)
	pdf.SetFont("Arial", "", 8)
	pdf.SetXY(marginLeft, y+1.1)
	pdf.CellFormat(quantityWidth, 3.4, strconv.Itoa(line.Quantity), "", 0, "R", false, 0, "")

	pdf.SetFont("Arial", "B", 8)
	pdf.SetXY(productX, y+lineTop)
	pdf.CellFormat(columns[1].WidthMM-1, 3.4, fit(line.ProductName, columns[1].WidthMM-2), "", 0, "L", false, 0, "")
	pdf.SetTextColor(mutedRed, mutedGreen, mutedBlue)
	pdf.SetFont("Arial", "", 5.8)
	pdf.SetXY(productX, y+lineTop+3.4)
	pdf.CellFormat(columns[1].WidthMM-1, kindHeight, fit(string(line.Kind), columns[1].WidthMM-2), "", 0, "L", false, 0, "")

	pdf.SetTextColor(0, 0, 0)
	pdf.SetFont("Arial", "", 8)
	pdf.SetXY(detailX, y+1.1)
	pdf.CellFormat(columns[2].WidthMM-2, 3.4, fit(line.Detail, columns[2].WidthMM-3), "", 0, "L", false, 0, "")

	pdf.SetXY(priceX, y+1.1)
	pdf.CellFormat(columns[3].WidthMM-1, 3.4, fit(unitPrice, columns[3].WidthMM-1), "", 0, "R", false, 0, "")

	pdf.SetFont("Arial", "B", 8)
	pdf.SetXY(subtotalX, y+1.1)
	pdf.CellFormat(columns[4].WidthMM, 3.4, fit(subtotal, columns[4].WidthMM-1), "", 0, "R", false, 0, "")

	pdf.SetDrawColor(0xE4, 0xE4, 0xE4)
	pdf.SetLineWidth(0.2)
	pdf.Line(marginLeft, y+tableRowHeight, marginLeft+contentWidth, y+tableRowHeight)
	pdf.SetY(y + tableRowHeight)
}

// drawTotal prints the quoted total: the only closing figure of the paper. Nothing was
// charged, so there is no payment block at all -- not a heading, not a method, not an amount
// received: this quotation registers no charge.
func drawTotal(pdf *fpdf.Fpdf, text func(string) string, fit func(string, float64) string, total string) {
	pdf.SetY(pdf.GetY() + 3)
	labelWidth := paper.TotalsWidthMM * 0.45
	amountWidth := paper.TotalsWidthMM - labelWidth
	pdf.SetFont("Arial", "B", 8)
	paper.Totals(pdf, []paper.Row{{
		Label:    text("Total cotizado"),
		Amount:   fit(total, amountWidth-2),
		Emphasis: true,
	}})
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
