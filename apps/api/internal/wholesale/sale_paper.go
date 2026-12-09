// This file is the paper of a wholesale sale (S15): the one Carta sheet the warehouse hands
// over when it sells batteries to a business of its registry.
//
// It is a printable presentation of a document that was already persisted, exactly like the
// quote, the dispatch act, the warranty and the loan receipt: every text and every amount
// arrives from the stored sale and is drawn unchanged, so printing never recalculates a
// quantity, a price, a subtotal or a balance. Money crosses the package boundary as the
// canonical decimal string of the database ("96000.00") and leaves it in the product's
// presentation format, `Bs 1.234,56` (S16), computed on integer cents.
//
// The document is a paper of quantities (S13): a line prints how many batteries were sold and
// what they cost, never one row per piece, never a serial number and never a warranty. It
// states what it is not, in the words the product already uses -- `Este documento no es una
// factura fiscal ni un comprobante de venta.` -- and what the sale does not carry --
// `Venta sin garantía y sin números de serie: solo cantidades.`. A cancelled sale still prints
// (S14) and states its cancellation, its moment and its motive, so a cancelled paper never
// reads as a live sale.
//
// The sheet is the shared paper of the other five documents and not a second one: the Carta
// page and its 72 pt margin, the palette, the heading band, the alternating rows and the
// closing block all come from `internal/paper`. This package decides only what the sales paper
// says; it adds no colour, no page and no geometry of its own.
//
// Compression is deliberately disabled (SetCompression(false)): a sales paper is a page or
// three and an uncompressed page stays greppable and structurally testable, which is what the
// tests of this file assert on.

package wholesale

import (
	"bytes"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/go-pdf/fpdf"

	"luson/api/internal/paper"
)

// ErrInvalidPaper rejects a sale whose stored values cannot be printed faithfully. It is the
// only error RenderSalePaper returns for a document: library and transport failures are
// reported wrapped with their own context.
var ErrInvalidPaper = errors.New("invalid wholesale sale paper")

// SalePaper is the whole document the sheet prints: the sale as the database reads it and the
// name of the warehouse that issues it (`locations.name` of the sale's own location). The sale
// carries the number the database allocated, the business of the registry, its frozen lines,
// the money the database derives and the cancellation fact when it has one.
type SalePaper struct {
	Sale   Sale
	Issuer string
}

// The geometry of the sheet comes from the shared paper (S15), so this document is the same
// Carta sheet as the other five. marginTop leaves room for the header and the stamp band, which
// the fpdf header function draws on every page.
const (
	paperPageHeightMM = paper.HeightMM
	paperMarginLeft   = paper.MarginMM
	paperMarginRight  = paper.MarginMM
	paperMarginTop    = 39.0
	paperMarginBottom = 16.0
	paperContentWidth = paper.ContentWidthMM

	paperLineHeight = 4.6
	// paperRowHeight is the height of one sold row: the battery's name and, under it, its kind.
	// A row is written in one block, so it is never split across pages.
	paperRowHeight = 5.4
	// paperNoteFontSize and paperNoteLineHeight are the small type of a legend and a note.
	paperNoteFontSize   = 7.5
	paperNoteLineHeight = 3.6

	paperDateTimeLayout = "02/01/2006 · 15:04"

	// paperFactsHeight is the height of the row of facts under the stamp band, paperFactGap the
	// space between two boxes of it and paperClientHeight the height of the business block.
	paperFactsHeight  = 12.0
	paperFactGap      = 3.0
	paperClientHeight = 14.2
	// paperUserLineHeight is the height of the line that names the account that registered the
	// sale (S15).
	paperUserLineHeight = 4.5
	// paperTotalsGap separates the last row from the closing block and paperBlockGap separates
	// two blocks of the closing part of the sheet.
	paperTotalsGap = 3.0
	paperBlockGap  = 4.0
	// paperSignatureGap separates the notes from the two signature lines, whose label sits 1 mm
	// under its rule and is 4 mm tall.
	paperSignatureGap         = 9.0
	paperSignatureLabelHeight = 5.0
)

// paperFactWidth is the width of one box of the facts row: the usable band split in three, with
// a gap between the boxes.
const paperFactWidth = (paperContentWidth - 2*paperFactGap) / 3

// paperBrandWidth is the width the brand block of the header may use: the sheet minus the logo
// and the space that separates the two.
const paperBrandWidth = paperContentWidth - paper.LogoWidthMM - 4

// The copy of the paper, frozen here because it is the product's promise and not the printer's
// invention. The two legends are the ones S15 pins literally; the notes state the debt rule of
// S11, that the merchandise leaves the warehouse's shelf and no branch's (S12) and that the
// number is the door to the balance and to the collections (S9).
const (
	paperNotInvoiceLegend = "Este documento no es una factura fiscal ni un comprobante de venta."
	paperNoWarrantyLegend = "Venta sin garantía y sin números de serie: solo cantidades."
	paperBalanceNote      = "El saldo no tiene vencimiento: se registra un cobro por vez, con su fecha y su forma de pago, en la cuenta del negocio."
	paperStockNote        = "La mercadería sale del stock del almacén y no del stock de ninguna sucursal: esta venta no entra en la caja ni en las métricas de una sucursal."
	paperNumberNote       = "El número de esta venta la identifica en el almacén: con él se consulta el saldo y se registran los cobros. Una venta cancelada conserva su número y su motivo."
	paperTagline          = "Venta al por mayor a negocios"
	paperNoWarrantyTitle  = "Sin garantía"
	// paperCancelledBalanceNote states the consequence of the cancellation in the product's voice:
	// the pending debt is cancelled with the document, so the paper never states a debt the
	// system no longer holds (S14).
	paperCancelledBalanceNote = "El saldo pendiente quedó anulado con la cancelación."
)

// paperSignatureLabels are the two lines the paper is signed on: the warehouse delivers and the
// business acknowledges what it received.
var paperSignatureLabels = [2]string{"Entregado por", "Recibí conforme"}

// paperColumns is the table of the sheet, measured for the usable band of the Carta page: the
// widths add up to paper.ContentWidthMM exactly, so the heading band never ends short of, or
// past, the table it heads.
var paperColumns = []paper.Column{
	{WidthMM: 12, Title: "Cant.", Align: "R"},
	{WidthMM: 54, Title: "Batería", Align: "L"},
	{WidthMM: 41.1, Title: "Detalle", Align: "L"},
	{WidthMM: 29, Title: "Precio unit.", Align: "R"},
	{WidthMM: 29, Title: "Subtotal", Align: "R"},
}

// paperBusinessFields is the business block of the sheet: the record of the registry in the
// four fields it keeps, with the board's proportions of the usable band. The order is the one
// the registry states.
var paperBusinessFields = [4]struct {
	Title    string
	Fraction float64
}{{"Nombre", 1.3}, {"Documento", 0.9}, {"Teléfono", 1}, {"Dirección", 1.4}}

// RenderSalePaper draws the Carta sheet of one wholesale sale and returns the PDF bytes: the
// business of the registry, the batteries sold by the piece, the total, what was collected and
// what is left, the warehouse's own series and the two legends of the product. A cancelled
// document prints its cancellation and its motive (S14).
func RenderSalePaper(doc SalePaper) ([]byte, error) {
	if err := doc.validate(); err != nil {
		return nil, err
	}
	units := make([]string, len(doc.Sale.Lines))
	subtotals := make([]string, len(doc.Sale.Lines))
	for i, line := range doc.Sale.Lines {
		unit, err := salePaperMoney(line.UnitPrice)
		if err != nil {
			return nil, err
		}
		subtotal, err := salePaperMoney(line.Subtotal)
		if err != nil {
			return nil, err
		}
		units[i], subtotals[i] = unit, subtotal
	}
	figures := make([]string, 3)
	for i, amount := range []Money{doc.Sale.Total, doc.Sale.Collected, doc.Sale.Balance} {
		text, err := salePaperMoney(amount)
		if err != nil {
			return nil, err
		}
		figures[i] = text
	}
	cancelled := doc.Sale.Status == SaleCancelled
	if cancelled {
		// S14: the cancellation leaves this sale's pending debt at zero, so the sheet prints the
		// zero the system holds instead of the balance of the issued document. What was collected
		// is never hidden, and the cancellation block says why the balance is zero.
		zero, err := salePaperMoney("0.00")
		if err != nil {
			return nil, err
		}
		figures[2] = zero
	}

	pdf := paper.Sheet()
	// Uncompressed on purpose: see the file comment.
	pdf.SetCompression(false)
	translate := pdf.UnicodeTranslatorFromDescriptor("") // "" is cp1252, the core-font code page
	if err := pdf.Error(); err != nil {
		return nil, fmt.Errorf("wholesale: code page: %w", err)
	}
	// Every drawn text goes through sanitize first (control characters would corrupt the
	// content stream) and through the cp1252 translator second.
	text := func(value string) string { return translate(paper.Sanitize(value)) }
	fit := func(value string, width float64) string { return paper.FitText(pdf, text, value, width) }

	// The real logo, embedded top right, in place of the wine square of the mockup.
	if err := paper.RegisterLogo(pdf); err != nil {
		return nil, fmt.Errorf("wholesale: %w", err)
	}

	pdf.SetMargins(paperMarginLeft, paperMarginTop, paperMarginRight)
	pdf.SetAutoPageBreak(true, paperMarginBottom)
	pdf.SetTitle(text("Venta mayorista "+doc.Sale.Number), false)
	pdf.SetAuthor("Luson", false)
	pdf.SetCreator("Luson", false)
	// The dates of the PDF come from the document, so identical input renders identical bytes.
	pdf.SetCreationDate(doc.Sale.IssuedAt)
	pdf.SetModificationDate(doc.Sale.IssuedAt)
	// fpdf walks its font and resource catalogs as Go maps, whose iteration order is
	// randomized. Sorting them keeps the bytes of two equal documents identical.
	pdf.SetCatalogSort(true)
	pdf.AliasNbPages("{nb}")

	// The header and the stamp band are drawn on every page, so a loose sheet always says which
	// document it belongs to, which warehouse issued it and that it is not a fiscal invoice.
	pdf.SetHeaderFunc(func() {
		paper.DrawLogo(pdf, 8)

		pdf.SetTextColor(paper.RedR, paper.RedG, paper.RedB)
		pdf.SetFont("Arial", "B", 15)
		pdf.SetXY(paperMarginLeft, 8)
		pdf.CellFormat(paperBrandWidth, 6, text("Luson"), "", 0, "L", false, 0, "")
		pdf.SetTextColor(paper.MutedR, paper.MutedG, paper.MutedB)
		pdf.SetFont("Arial", "", 7.2)
		pdf.SetXY(paperMarginLeft, 14.2)
		pdf.CellFormat(paperBrandWidth, 3.6,
			fit(doc.Issuer+" · "+paperTagline, paperBrandWidth-1), "", 0, "L", false, 0, "")

		// The document names itself and carries the number the warehouse allocated in large
		// type: a wholesale number is never styled like a sale's or a quote's (S9).
		pdf.SetFont("Arial", "B", 8.5)
		pdf.SetXY(paperMarginLeft, 19)
		pdf.CellFormat(32, 4.5, text("Venta mayorista"), "", 0, "L", false, 0, "")
		pdf.SetTextColor(paper.RedR, paper.RedG, paper.RedB)
		pdf.SetFont("Arial", "B", 14)
		pdf.CellFormat(paperBrandWidth-32, 4.5, fit(doc.Sale.Number, paperBrandWidth-32), "", 0, "L", false, 0, "")

		pdf.SetDrawColor(paper.RedR, paper.RedG, paper.RedB)
		pdf.SetLineWidth(0.5)
		pdf.Line(paperMarginLeft, 26, paperMarginLeft+paperContentWidth, 26)
		pdf.SetLineWidth(0.2)

		// The stamp band: the one line of the paper that must be impossible to miss.
		pdf.SetFillColor(paper.RowR, paper.RowG, paper.RowB)
		pdf.SetDrawColor(paper.MutedR, paper.MutedG, paper.MutedB)
		pdf.SetLineWidth(0.3)
		pdf.Rect(paperMarginLeft, 27.5, paperContentWidth, 9.5, "DF")
		pdf.SetLineWidth(0.2)
		pdf.SetTextColor(paper.RedR, paper.RedG, paper.RedB)
		pdf.SetFont("Arial", "B", 8.5)
		pdf.SetXY(paperMarginLeft+2.5, 28.8)
		pdf.CellFormat(32, 3.8, text("Venta mayorista"), "", 0, "L", false, 0, "")
		pdf.CellFormat(paperContentWidth-35, 3.8, fit(paperNotInvoiceLegend, paperContentWidth-35),
			"", 0, "L", false, 0, "")
		pdf.SetFont("Arial", "", 7.2)
		pdf.SetXY(paperMarginLeft+2.5, 32.4)
		pdf.CellFormat(paperContentWidth-5, 3.8, fit(paperBalanceNote, paperContentWidth-5), "", 0, "L", false, 0, "")
		pdf.SetTextColor(0, 0, 0)
	})

	pdf.SetFooterFunc(func() {
		pdf.SetY(-14)
		pdf.SetTextColor(paper.MutedR, paper.MutedG, paper.MutedB)
		pdf.SetFont("Arial", "I", 8)
		state := ""
		if cancelled {
			// A loose page of a cancelled document says so, on every page (S14).
			state = " · CANCELADA"
		}
		pdf.CellFormat(paperContentWidth, 5,
			fit("Venta mayorista "+doc.Sale.Number+state, paperContentWidth-40), "", 0, "L", false, 0, "")
		pdf.CellFormat(0, 5, text(fmt.Sprintf("Página %d de {nb}", pdf.PageNo())), "", 0, "R", false, 0, "")
		pdf.SetTextColor(0, 0, 0)
	})

	drawTableHead := func() {
		pdf.SetFont("Arial", "B", 7.2)
		translated := make([]paper.Column, len(paperColumns))
		copy(translated, paperColumns)
		for i := range translated {
			translated[i].Title = text(translated[i].Title)
		}
		paper.TableHead(pdf, translated)
	}

	// newPage starts one page: the header function already drew the header and the stamp band,
	// and the table heading is redrawn so the rows of every page stay readable.
	newPage := func() {
		pdf.AddPage()
		pdf.SetY(paperMarginTop)
		drawTableHead()
	}

	// boxed draws the hairline frame of a fact of the paper.
	boxed := func(x, y, width, height float64) {
		pdf.SetDrawColor(paper.MutedR, paper.MutedG, paper.MutedB)
		pdf.SetLineWidth(0.2)
		pdf.Rect(x, y, width, height, "D")
	}

	pdf.AddPage()
	pdf.SetY(paperMarginTop)

	// The facts a business reads first: the warehouse that issues the paper, the moment the sale
	// was issued and whether it is still a live document.
	state := "Vigente"
	if cancelled {
		state = "Cancelada"
	}
	facts := [3][2]string{
		{"Emite", doc.Issuer},
		{"Emitida", doc.Sale.IssuedAt.Format(paperDateTimeLayout)},
		{"Estado", state},
	}
	factsY := pdf.GetY()
	for i, fact := range facts {
		x := paperMarginLeft + float64(i)*(paperFactWidth+paperFactGap)
		boxed(x, factsY, paperFactWidth, paperFactsHeight)
		pdf.SetTextColor(paper.MutedR, paper.MutedG, paper.MutedB)
		pdf.SetFont("Arial", "", 6.5)
		pdf.SetXY(x+2.5, factsY+1.8)
		pdf.CellFormat(paperFactWidth-4, 3, text(fact[0]), "", 0, "L", false, 0, "")
		if i == 2 && cancelled {
			pdf.SetTextColor(paper.RedR, paper.RedG, paper.RedB)
		} else {
			pdf.SetTextColor(0, 0, 0)
		}
		pdf.SetFont("Arial", "B", 9)
		pdf.SetXY(x+2.5, factsY+5)
		pdf.CellFormat(paperFactWidth-4, 4.5, fit(fact[1], paperFactWidth-5), "", 0, "L", false, 0, "")
	}
	pdf.SetTextColor(0, 0, 0)
	pdf.SetY(factsY + paperFactsHeight)

	// The cancellation is a fact of the document and never a hidden one: its own block states
	// the motive, the moment and the cancelled balance, so a cancelled paper is never read as a
	// live sale and never states a debt the system no longer holds (S14).
	if cancelled {
		motive := "Motivo: " + doc.Sale.CancellationMotive
		pdf.SetFont("Arial", "", paperNoteFontSize)
		motiveLines := paperLines(pdf, text(motive), paperContentWidth-5)
		noteLines := paperLines(pdf, text(paperCancelledBalanceNote), paperContentWidth-5)
		height := 5.4 + float64(motiveLines)*paperNoteLineHeight + 1.5 +
			float64(noteLines)*paperNoteLineHeight + 3.0
		y := pdf.GetY() + paperFactGap
		pdf.SetDrawColor(paper.RedR, paper.RedG, paper.RedB)
		pdf.SetLineWidth(0.4)
		pdf.Rect(paperMarginLeft, y, paperContentWidth, height, "D")
		pdf.SetLineWidth(0.2)
		pdf.SetTextColor(paper.RedR, paper.RedG, paper.RedB)
		pdf.SetFont("Arial", "B", 8.5)
		pdf.SetXY(paperMarginLeft+2.5, y+1.8)
		pdf.CellFormat(60, 3.6, text("Venta cancelada"), "", 0, "L", false, 0, "")
		if doc.Sale.CancelledAt != nil {
			pdf.SetTextColor(paper.MutedR, paper.MutedG, paper.MutedB)
			pdf.SetFont("Arial", "", 7)
			pdf.CellFormat(paperContentWidth-65, 3.6,
				text("cancelada el "+doc.Sale.CancelledAt.Format(paperDateTimeLayout)), "", 0, "R", false, 0, "")
		}
		pdf.SetTextColor(0, 0, 0)
		pdf.SetFont("Arial", "", paperNoteFontSize)
		pdf.SetXY(paperMarginLeft+2.5, y+5.6)
		pdf.MultiCell(paperContentWidth-5, paperNoteLineHeight, text(motive), "", "L", false)
		// The consequence of the cancellation, in the voice of the product: the debt of this
		// document left the business's account with it.
		pdf.SetTextColor(paper.RedR, paper.RedG, paper.RedB)
		pdf.SetX(paperMarginLeft + 2.5)
		pdf.MultiCell(paperContentWidth-5, paperNoteLineHeight, text(paperCancelledBalanceNote),
			"", "L", false)
		pdf.SetTextColor(0, 0, 0)
		pdf.SetY(y + height)
	}

	// The business block: the record of the registry the sale names, in its four fields. A field
	// the record did not state is drawn as nothing at all, never as a zero and never as a label
	// with an empty value.
	clientY := pdf.GetY() + paperFactGap
	pdf.SetFillColor(paper.RowR, paper.RowG, paper.RowB)
	pdf.SetDrawColor(paper.MutedR, paper.MutedG, paper.MutedB)
	pdf.SetLineWidth(0.3)
	pdf.Rect(paperMarginLeft, clientY, paperContentWidth, paperClientHeight, "DF")
	pdf.SetLineWidth(0.2)
	pdf.SetTextColor(paper.RedR, paper.RedG, paper.RedB)
	pdf.SetFont("Arial", "B", 8.5)
	pdf.SetXY(paperMarginLeft+2.5, clientY+1.8)
	pdf.CellFormat(paperContentWidth-5, 3.4, text("Negocio"), "", 0, "L", false, 0, "")
	values := [4]string{doc.Sale.Business.Name, doc.Sale.Business.Document,
		doc.Sale.Business.Phone, doc.Sale.Business.Address}
	fieldWidth := paperFieldWidths()
	x := paperMarginLeft + 2.5
	for i, field := range paperBusinessFields {
		width := fieldWidth[i]
		if values[i] == "" {
			x += width + paperFactGap
			continue
		}
		pdf.SetTextColor(paper.MutedR, paper.MutedG, paper.MutedB)
		pdf.SetFont("Arial", "", 6.5)
		pdf.SetXY(x, clientY+6.2)
		pdf.CellFormat(width, 3, text(field.Title), "", 0, "L", false, 0, "")
		pdf.SetTextColor(0, 0, 0)
		pdf.SetFont("Arial", "B", 9)
		pdf.SetXY(x, clientY+9.2)
		pdf.CellFormat(width, 4, fit(values[i], width), "", 0, "L", false, 0, "")
		x += width + paperFactGap
	}
	pdf.SetTextColor(0, 0, 0)
	pdf.SetY(clientY + paperClientHeight)

	// The account that registered the sale, on its own line under the business it was issued to,
	// exactly as the certificate and the quote print it. An account that no longer names anybody
	// is a line the paper does not draw.
	if user := paperUserField(doc.Sale.IssuedByDisplayName); user != "" {
		y := pdf.GetY() + 1.6
		pdf.SetFont("Arial", "", 9)
		pdf.SetXY(paperMarginLeft+2.5, y)
		pdf.CellFormat(paperContentWidth-5, 4, fit(user, paperContentWidth-5), "", 0, "L", false, 0, "")
		pdf.SetY(y + paperUserLineHeight)
	}

	// The table of the document: the caption states what was sold, and the columns are the
	// shared heading band of the paper.
	pdf.SetY(pdf.GetY() + 2)
	pdf.SetX(paperMarginLeft)
	pdf.SetFont("Arial", "B", 8)
	pdf.SetTextColor(paper.MutedR, paper.MutedG, paper.MutedB)
	pdf.CellFormat(paperContentWidth, paperLineHeight, fit(paperCaption(doc.Sale.Lines), paperContentWidth),
		"", 1, "L", false, 0, "")
	pdf.SetTextColor(0, 0, 0)
	drawTableHead()

	for i, line := range doc.Sale.Lines {
		if pdf.GetY()+paperRowHeight > paperPageHeightMM-paperMarginBottom {
			newPage()
		}
		// The alternating rows of the shared palette, starting with the first one, as the
		// model's table does.
		if i%2 == 0 {
			paper.RowFill(pdf, paperMarginLeft, pdf.GetY(), paperContentWidth, paperRowHeight)
		}
		drawSaleRow(pdf, text, fit, line, units[i], subtotals[i])
	}

	// The closing part of the sheet -- the figures, the notes, the legend and the two signature
	// lines -- is measured before anything is written there, so it is never split by a page break
	// and the paper never ends on a bare figure.
	if pdf.GetY()+paperClosingHeight(pdf, text) > paperPageHeightMM-paperMarginBottom {
		// The block moves to a page of its own, without the heading band: no row of the table
		// lives there, and an empty band would read as a table that lost its lines.
		pdf.AddPage()
		pdf.SetY(paperMarginTop)
	}
	pdf.SetY(pdf.GetY() + paperTotalsGap)
	amountWidth := paper.TotalsWidthMM - paper.TotalsWidthMM*0.45
	pdf.SetFont("Arial", "B", 8)
	paper.Totals(pdf, []paper.Row{
		{Label: text("Total de la venta"), Amount: fit(figures[0], amountWidth-2)},
		{Label: text("Cobrado"), Amount: fit(figures[1], amountWidth-2)},
		{Label: text("Saldo a cuenta"), Amount: fit(figures[2], amountWidth-2), Emphasis: true},
	})

	// The debt rule of the product under the figures: the balance has no due date (S11).
	pdf.SetY(pdf.GetY() + paperBlockGap)
	pdf.SetTextColor(paper.MutedR, paper.MutedG, paper.MutedB)
	pdf.SetFont("Arial", "", paperNoteFontSize)
	pdf.SetX(paperMarginLeft)
	pdf.MultiCell(paperContentWidth, paperNoteLineHeight, text(paperBalanceNote), "", "L", false)

	// The legend block: what this sale does not carry (S13) and where the merchandise leaves from
	// (S12), framed in the red of the document so it is read and not skimmed.
	legendY := pdf.GetY() + paperBlockGap
	legendHeight := paperLegendHeight(pdf, text)
	pdf.SetDrawColor(paper.RedR, paper.RedG, paper.RedB)
	pdf.SetLineWidth(0.4)
	pdf.Rect(paperMarginLeft, legendY, paperContentWidth, legendHeight, "D")
	pdf.SetLineWidth(0.2)
	pdf.SetTextColor(paper.RedR, paper.RedG, paper.RedB)
	pdf.SetFont("Arial", "B", 8.5)
	pdf.SetXY(paperMarginLeft+2.5, legendY+1.8)
	pdf.CellFormat(paperContentWidth-5, 3.6, text(paperNoWarrantyTitle), "", 0, "L", false, 0, "")
	pdf.SetTextColor(0, 0, 0)
	pdf.SetFont("Arial", "B", paperNoteFontSize)
	pdf.SetXY(paperMarginLeft+2.5, legendY+5.4)
	pdf.MultiCell(paperContentWidth-5, paperNoteLineHeight, text(paperNoWarrantyLegend), "", "L", false)
	pdf.SetFont("Arial", "", paperNoteFontSize)
	pdf.SetX(paperMarginLeft + 2.5)
	pdf.MultiCell(paperContentWidth-5, paperNoteLineHeight, text(paperStockNote), "", "L", false)
	pdf.SetY(legendY + legendHeight)

	// The number is the door to the balance and to the collections of this sale (S9).
	pdf.SetY(pdf.GetY() + paperBlockGap)
	pdf.SetX(paperMarginLeft)
	pdf.MultiCell(paperContentWidth, paperNoteLineHeight, text(paperNumberNote), "", "L", false)

	// The two signature lines: the warehouse delivers and the business acknowledges it received.
	signatureY := pdf.GetY() + paperSignatureGap
	signatureWidth := (paperContentWidth - 24) / 2
	for i, label := range paperSignatureLabels {
		x := paperMarginLeft + float64(i)*(signatureWidth+24)
		pdf.SetDrawColor(paper.MutedR, paper.MutedG, paper.MutedB)
		pdf.SetLineWidth(0.2)
		pdf.Line(x, signatureY, x+signatureWidth, signatureY)
		pdf.SetTextColor(paper.MutedR, paper.MutedG, paper.MutedB)
		pdf.SetFont("Arial", "", 7.5)
		pdf.SetXY(x, signatureY+1)
		pdf.CellFormat(signatureWidth, 4, text(label), "", 0, "C", false, 0, "")
	}
	pdf.SetTextColor(0, 0, 0)

	var buf bytes.Buffer
	if err := pdf.Output(&buf); err != nil {
		return nil, fmt.Errorf("wholesale: write paper: %w", err)
	}
	return buf.Bytes(), nil
}

// drawSaleRow prints one sold battery in one row: the quantity, the battery by brand and model
// with its kind under it, its detail, the frozen unit price and the frozen subtotal,
// right-aligned. A row is a quantity of a battery, never one record per piece (S13).
func drawSaleRow(pdf *fpdf.Fpdf, text func(string) string, fit func(string, float64) string,
	line SaleLine, unitPrice, subtotal string) {
	y := pdf.GetY()
	quantityWidth := paperColumns[0].WidthMM
	productX := paperMarginLeft + quantityWidth
	detailX := productX + paperColumns[1].WidthMM
	priceX := detailX + paperColumns[2].WidthMM
	subtotalX := priceX + paperColumns[3].WidthMM
	kindHeight := 2.4
	top := (paperRowHeight - (3.4 + kindHeight)) / 2

	pdf.SetTextColor(0, 0, 0)
	pdf.SetFont("Arial", "", 8)
	pdf.SetXY(paperMarginLeft, y+1.1)
	pdf.CellFormat(quantityWidth, 3.4, strconv.FormatInt(line.Quantity, 10), "", 0, "R", false, 0, "")

	pdf.SetFont("Arial", "B", 8)
	pdf.SetXY(productX, y+top)
	pdf.CellFormat(paperColumns[1].WidthMM-1, 3.4, fit(paperBatteryName(line), paperColumns[1].WidthMM-2),
		"", 0, "L", false, 0, "")
	pdf.SetTextColor(paper.MutedR, paper.MutedG, paper.MutedB)
	pdf.SetFont("Arial", "", 5.8)
	pdf.SetXY(productX, y+top+3.4)
	pdf.CellFormat(paperColumns[1].WidthMM-1, kindHeight, text("Batería"), "", 0, "L", false, 0, "")

	pdf.SetTextColor(0, 0, 0)
	pdf.SetFont("Arial", "", 8)
	pdf.SetXY(detailX, y+1.1)
	pdf.CellFormat(paperColumns[2].WidthMM-2, 3.4, fit(paperBatteryDetail(line), paperColumns[2].WidthMM-3),
		"", 0, "L", false, 0, "")

	pdf.SetXY(priceX, y+1.1)
	pdf.CellFormat(paperColumns[3].WidthMM-1, 3.4, fit(unitPrice, paperColumns[3].WidthMM-1), "", 0, "R", false, 0, "")

	pdf.SetFont("Arial", "B", 8)
	pdf.SetXY(subtotalX, y+1.1)
	pdf.CellFormat(paperColumns[4].WidthMM, 3.4, fit(subtotal, paperColumns[4].WidthMM-1), "", 0, "R", false, 0, "")

	// A hairline closes the row, drawn in the muted grey of the paper: the alternating fill
	// already marks the reading line, so the rule only separates one row from the next.
	pdf.SetDrawColor(paper.MutedR, paper.MutedG, paper.MutedB)
	pdf.SetLineWidth(0.1)
	pdf.Line(paperMarginLeft, y+paperRowHeight, paperMarginLeft+paperContentWidth, y+paperRowHeight)
	pdf.SetLineWidth(0.2)
	pdf.SetY(y + paperRowHeight)
}

// paperUserField joins the label of the registering account and its value in one drawn string,
// with the copy the certificate and the quote print: the account is a fact of the paper and the
// name it carries is never split across two cells.
func paperUserField(user string) string {
	value := paper.Sanitize(user)
	if value == "" {
		return ""
	}
	return "Usuario: " + value
}

// paperBatteryName is how the paper names one sold battery: the brand and the model of the
// catalogue entry, exactly as the counter names it.
func paperBatteryName(line SaleLine) string {
	return strings.TrimSpace(paper.Sanitize(line.Brand) + " " + paper.Sanitize(line.Model))
}

// paperBatteryDetail is the small print of the row: the capacity of the battery and its
// polarity, which is what tells two variants of one model apart.
func paperBatteryDetail(line SaleLine) string {
	return paper.Sanitize(string(line.Capacity)) + " Ah · Polaridad " + paper.Sanitize(line.Polarity)
}

// paperCaption states the table of the document: what was sold, in how many lines and in how
// many batteries, because a line is a quantity and the paper never lists one row per piece
// (S13).
func paperCaption(lines []SaleLine) string {
	pieces := int64(0)
	for _, line := range lines {
		pieces += line.Quantity
	}
	return "Baterías vendidas al por mayor · " + paperQuantity(int64(len(lines)), "línea", "líneas") +
		" · " + paperQuantity(pieces, "batería", "baterías")
}

// paperQuantity renders one count with the word it counts, singular for one and plural
// otherwise.
func paperQuantity(value int64, singular, plural string) string {
	if value == 1 {
		return "1 " + singular
	}
	return strconv.FormatInt(value, 10) + " " + plural
}

// paperFieldWidths is the width of each field of the business block: the inner band of the
// block split by the board's proportions, with a gap between two fields.
func paperFieldWidths() [4]float64 {
	sum := 0.0
	for _, field := range paperBusinessFields {
		sum += field.Fraction
	}
	inner := paperContentWidth - 5 - float64(len(paperBusinessFields)-1)*paperFactGap
	widths := [4]float64{}
	for i, field := range paperBusinessFields {
		widths[i] = inner * field.Fraction / sum
	}
	return widths
}

// paperLines counts the lines a text takes at the given width and the current font, so a block
// is measured before it is drawn.
func paperLines(pdf *fpdf.Fpdf, value string, width float64) int {
	if value == "" {
		return 1
	}
	return len(pdf.SplitLines([]byte(value), width))
}

// paperLegendHeight measures the framed legend block at the font it is drawn with.
func paperLegendHeight(pdf *fpdf.Fpdf, text func(string) string) float64 {
	pdf.SetFont("Arial", "", paperNoteFontSize)
	lines := paperLines(pdf, text(paperNoWarrantyLegend), paperContentWidth-5) +
		paperLines(pdf, text(paperStockNote), paperContentWidth-5)
	// The heading of the block, its two paragraphs and its own padding.
	return 5.4 + float64(lines)*paperNoteLineHeight + 2.4
}

// paperClosingHeight measures the closing part of the sheet -- the figures, the notes, the legend
// and the two signatures -- so it can be reserved before anything is written there.
func paperClosingHeight(pdf *fpdf.Fpdf, text func(string) string) float64 {
	pdf.SetFont("Arial", "", paperNoteFontSize)
	height := paperTotalsGap + 3*paper.TotalsRowMM
	height += paperBlockGap + float64(paperLines(pdf, text(paperBalanceNote), paperContentWidth))*paperNoteLineHeight
	height += paperBlockGap + paperLegendHeight(pdf, text)
	height += paperBlockGap + float64(paperLines(pdf, text(paperNumberNote), paperContentWidth))*paperNoteLineHeight
	return height + paperSignatureGap + paperSignatureLabelHeight
}

// salePaperMoney renders one canonical amount the way the product prints money on paper:
// `Bs 1.234,56` (S16). It works on the integer cents of the amount, so no binary float ever
// touches a printed figure, and a value that is not canonical money is refused instead of
// approximated.
func salePaperMoney(amount Money) (string, error) {
	cents, ok := centsOfMoney(amount)
	if !ok {
		return "", paperInvalid("monto canónico inválido %q", string(amount))
	}
	whole := strconv.FormatInt(cents/100, 10)
	var b strings.Builder
	b.Grow(len(whole) + len(whole)/3 + 5)
	for i := 0; i < len(whole); i++ {
		if i > 0 && (len(whole)-i)%3 == 0 {
			b.WriteByte('.')
		}
		b.WriteByte(whole[i])
	}
	fmt.Fprintf(&b, ",%02d", cents%100)
	return "Bs " + b.String(), nil
}

// validate rejects a sale whose stored values cannot be printed faithfully: a document without
// its number, the warehouse that issues it or the business it names, a line that is not a
// quantity of a battery with the money it was issued with, and a cancellation that is half
// written. It is the paper's own reader, so a renderer never draws half a document.
func (doc SalePaper) validate() error {
	sale := doc.Sale
	if sale.ID < 1 {
		return paperInvalid("venta sin identidad")
	}
	// The paper is named by the number the database allocates and by nothing else (S9), so a
	// number outside the warehouse's own series is refused instead of printed.
	if !saleNumberPattern.MatchString(sale.Number) {
		return paperInvalid("número %q fuera de la serie del almacén", sale.Number)
	}
	if _, ok := paperPrintable(doc.Issuer, 1, maxName); !ok {
		return paperInvalid("almacén que emite vacío o ilegible")
	}
	if sale.IssuedAt.IsZero() {
		return paperInvalid("fecha de emisión vacía")
	}
	if sale.IssuedByAccountID < 1 {
		return paperInvalid("venta sin cuenta emisora")
	}
	if _, ok := paperPrintable(sale.IssuedByDisplayName, 0, maxName); !ok {
		return paperInvalid("usuario emisor ilegible")
	}
	if _, ok := paperPrintable(sale.Business.Name, 1, maxName); !ok {
		return paperInvalid("negocio sin nombre")
	}
	for _, field := range []struct {
		value   string
		maximum int
		name    string
	}{{sale.Business.Phone, maxPhone, "teléfono del negocio"},
		{sale.Business.Document, maxDocument, "documento del negocio"},
		{sale.Business.Address, maxAddress, "dirección del negocio"}} {
		if _, ok := paperPrintable(field.value, 0, field.maximum); !ok {
			return paperInvalid("%s ilegible", field.name)
		}
	}
	switch sale.Status {
	case SaleIssued:
		if sale.CancelledAt != nil || sale.CancellationMotive != "" {
			return paperInvalid("venta vigente con una cancelación")
		}
	case SaleCancelled:
		if sale.CancelledAt == nil || sale.CancelledAt.IsZero() {
			return paperInvalid("venta cancelada sin su momento")
		}
		if motive, err := CanonicalMotive(sale.CancellationMotive); err != nil || motive != sale.CancellationMotive {
			return paperInvalid("venta cancelada sin motivo canónico")
		}
	default:
		return paperInvalid("estado %q desconocido", string(sale.Status))
	}
	if len(sale.Lines) < 1 || len(sale.Lines) > MaxLines {
		return paperInvalid("%d líneas, el documento imprime de 1 a %d", len(sale.Lines), MaxLines)
	}
	subtotals := int64(0)
	for i, line := range sale.Lines {
		if _, ok := paperPrintable(paperBatteryName(line), 1, maxName); !ok {
			return paperInvalid("línea %d: batería sin nombre", i+1)
		}
		if _, ok := paperPrintable(string(line.Capacity), 1, 32); !ok {
			return paperInvalid("línea %d: capacidad ilegible", i+1)
		}
		if polarity := paper.Sanitize(line.Polarity); polarity != "L" && polarity != "R" {
			return paperInvalid("línea %d: polaridad %q desconocida", i+1, line.Polarity)
		}
		if line.Quantity < 1 || line.Quantity > MaxLineQuantity {
			return paperInvalid("línea %d: cantidad %d fuera de rango", i+1, line.Quantity)
		}
		unit, ok := centsOfMoney(line.UnitPrice)
		if !ok || unit < 1 {
			return paperInvalid("línea %d: precio unitario inválido %q", i+1, string(line.UnitPrice))
		}
		if subtotal, err := LineTotal(line.UnitPrice, line.Quantity); err != nil || subtotal != line.Subtotal {
			return paperInvalid("línea %d: el subtotal %q no es %d × %q", i+1, string(line.Subtotal),
				line.Quantity, string(line.UnitPrice))
		}
		cents, _ := centsOfMoney(line.Subtotal)
		subtotals += cents
	}
	// The figures of the paper are the money of the document: the lines add up to the total, what
	// was collected is not more than the total and the balance is exactly what is left (S16).
	total, ok := centsOfMoney(sale.Total)
	if !ok || total != subtotals {
		return paperInvalid("el total %q no es la suma de sus líneas", string(sale.Total))
	}
	collected, ok := centsOfMoney(sale.Collected)
	if !ok || collected > total {
		return paperInvalid("lo cobrado %q no cabe en el total", string(sale.Collected))
	}
	if balance, ok := centsOfMoney(sale.Balance); !ok || balance != total-collected {
		return paperInvalid("el saldo %q no es el total menos lo cobrado", string(sale.Balance))
	}
	return nil
}

// paperPrintable admits a stored text the paper can print unchanged: valid UTF-8, free of a
// control character that would not print as a space, and inside the bound of its column.
func paperPrintable(value string, minimum, maximum int) (string, bool) {
	if !utf8.ValidString(value) {
		return "", false
	}
	text := strings.TrimSpace(value)
	for _, r := range text {
		switch {
		case r == '\t' || r == '\n' || r == '\r' || r == '\u00a0':
			// Sanitized to a space, which prints faithfully.
		case r < 0x20 || r == 0x7f:
			return "", false
		}
	}
	length := utf8.RuneCountInString(text)
	return text, length >= minimum && length <= maximum
}

func paperInvalid(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrInvalidPaper, fmt.Sprintf(format, args...))
}
