// This file is the paper of one warehouse scrap/used-battery sale (CH-…): the Carta sheet the
// warehouse hands over when it sells scrap by weight and used batteries by unit, and the sheet of
// its negative counter-document. It follows the shared `internal/paper` vocabulary of the other
// printable documents and the wholesale sale paper: the same Carta page, 72 pt margin, logo,
// palette, heading band, alternating rows and closing block. This package only decides what the
// sheet says.
//
// The sheet prints the number the database allocated, the buyer and its contact, the issuing
// warehouse and account, the issue moment, every line of both kinds (scrap: material, kg with
// three decimals, price per kg and amount; used: model, units, price per unit and amount), the
// total, and whether the document is corrected or is a negative counter-document. Money and
// weights use the product's Argentine presentation (`$ 1.234`, `12,500 kg`), computed on integer
// cents and thousandths, never on binary floats.
//
// Compression stays disabled so a rendered sheet is greppable and structurally testable, as in
// the wholesale paper.

package chatarra

import (
	"bytes"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/go-pdf/fpdf"

	"luson/api/internal/paper"
)

// ErrInvalidPaper rejects a document whose stored values cannot be printed faithfully.
var ErrInvalidPaper = errors.New("invalid chatarra sale paper")

// SalePaper is the whole document the sheet prints: the persisted sale or counter-document,
// the buyer's contact, the issuing warehouse (`locations.name`), the issuing account display
// name and the numbers of the sale and counter-document they point at.
type SalePaper struct {
	Sale                Sale
	BuyerContact        string
	Issuer              string
	IssuedByDisplayName string
	ReversesSaleNumber  string
	CorrectedByNumber   string
}

const (
	chatPaperPageHeightMM = paper.HeightMM
	chatPaperMarginLeft   = paper.MarginMM
	chatPaperMarginRight  = paper.MarginMM
	chatPaperMarginTop    = 39.0
	chatPaperMarginBottom = 16.0
	chatPaperContentWidth = paper.ContentWidthMM

	chatPaperLineHeight = 4.6
	chatPaperRowHeight  = 5.4

	chatPaperNoteFontSize   = 7.5
	chatPaperNoteLineHeight = 3.6

	chatPaperDateTimeLayout = "02/01/2006 · 15:04"

	chatPaperFactsHeight  = 12.0
	chatPaperFactGap      = 3.0
	chatPaperBuyerHeight  = 14.2
	chatPaperUserLineH    = 4.5
	chatPaperTotalsGap    = 3.0
	chatPaperBlockGap     = 4.0
	chatPaperSignatureGap = 9.0
	chatPaperSignatureH   = 5.0
	chatPaperMaxModel     = 40
)

const chatPaperFactWidth = (chatPaperContentWidth - 2*chatPaperFactGap) / 3
const chatPaperBrandWidth = chatPaperContentWidth - paper.LogoWidthMM - 4

const (
	chatPaperNotInvoiceLegend = "Este documento no es una factura fiscal ni un comprobante de venta."
	chatPaperStampNote        = "Sin caja ni asiento contable. Documento interno del almacén."
	chatPaperTagline          = "Venta de chatarra y usadas"
	chatPaperCorrectedNote    = "La venta conserva su número y sus líneas: el contradocumento negativo restauró el saldo del almacén."
	chatPaperCounterNote      = "Niega las líneas de la venta original y restaura el saldo del almacén. Se emite una sola vez por venta."
	chatPaperLiveNote         = "La venta descuenta stock del almacén y no genera caja ni asiento contable."
)

var chatPaperSignatureLabels = [2]string{"Entregado por", "Recibí conforme"}

var (
	chatPaperNumberPattern         = regexp.MustCompile(`^CH-[0-9]{6}$`)
	chatPaperCounterNumberPattern  = regexp.MustCompile(`^CH-[0-9]{6}-C$`)
	chatPaperScrapColumns          = []paper.Column{
		{WidthMM: 50, Title: "Material", Align: "L"},
		{WidthMM: 34, Title: "Kg", Align: "R"},
		{WidthMM: 40, Title: "Precio por kg", Align: "R"},
		{WidthMM: 41.1, Title: "Importe", Align: "R"},
	}
	chatPaperUsedColumns = []paper.Column{
		{WidthMM: 60, Title: "Modelo", Align: "L"},
		{WidthMM: 25, Title: "Unidades", Align: "R"},
		{WidthMM: 42, Title: "Precio por unidad", Align: "R"},
		{WidthMM: 38.1, Title: "Importe", Align: "R"},
	}
)

// RenderSalePaper draws the Carta sheet of one CH sale or counter-document.
func RenderSalePaper(doc SalePaper) ([]byte, error) {
	if err := doc.validate(); err != nil {
		return nil, err
	}
	sale := doc.Sale
	counter := sale.ReversesSaleID != nil
	corrected := sale.CorrectedBy != nil

	scrapAmounts := make([]string, len(sale.ScrapLines))
	scrapWeights := make([]string, len(sale.ScrapLines))
	scrapPrices := make([]string, len(sale.ScrapLines))
	for i, line := range sale.ScrapLines {
		kg, err := chatPaperKg(line.Kg)
		if err != nil {
			return nil, err
		}
		price, err := chatPaperMoney(line.PricePerKg)
		if err != nil {
			return nil, err
		}
		amount, err := chatPaperMoney(line.Amount)
		if err != nil {
			return nil, err
		}
		scrapWeights[i], scrapPrices[i], scrapAmounts[i] = kg, price, amount
	}
	usedAmounts := make([]string, len(sale.UsedLines))
	usedPrices := make([]string, len(sale.UsedLines))
	usedUnits := make([]string, len(sale.UsedLines))
	for i, line := range sale.UsedLines {
		usedUnits[i] = chatPaperUnits(line.Units)
		price, err := chatPaperMoney(line.PricePerUnit)
		if err != nil {
			return nil, err
		}
		amount, err := chatPaperMoney(line.Amount)
		if err != nil {
			return nil, err
		}
		usedPrices[i], usedAmounts[i] = price, amount
	}
	total, err := chatPaperMoney(sale.Total)
	if err != nil {
		return nil, err
	}

	pdf := paper.Sheet()
	pdf.SetCompression(false)
	translate := pdf.UnicodeTranslatorFromDescriptor("")
	if err := pdf.Error(); err != nil {
		return nil, fmt.Errorf("chatarra: code page: %w", err)
	}
	text := func(value string) string { return translate(paper.Sanitize(value)) }
	fit := func(value string, width float64) string { return paper.FitText(pdf, text, value, width) }
	if err := paper.RegisterLogo(pdf); err != nil {
		return nil, fmt.Errorf("chatarra: %w", err)
	}

	pdf.SetMargins(chatPaperMarginLeft, chatPaperMarginTop, chatPaperMarginRight)
	pdf.SetAutoPageBreak(true, chatPaperMarginBottom)
	pdf.SetTitle(text("Venta de chatarra "+sale.Number), false)
	pdf.SetAuthor("Luson", false)
	pdf.SetCreator("Luson", false)
	pdf.SetCreationDate(sale.IssuedAt)
	pdf.SetModificationDate(sale.IssuedAt)
	pdf.SetCatalogSort(true)
	pdf.AliasNbPages("{nb}")

	pdf.SetHeaderFunc(func() {
		paper.DrawLogo(pdf, 8)
		pdf.SetTextColor(paper.RedR, paper.RedG, paper.RedB)
		pdf.SetFont("Arial", "B", 15)
		pdf.SetXY(chatPaperMarginLeft, 8)
		pdf.CellFormat(chatPaperBrandWidth, 6, text("Luson"), "", 0, "L", false, 0, "")
		pdf.SetTextColor(paper.MutedR, paper.MutedG, paper.MutedB)
		pdf.SetFont("Arial", "", 7.2)
		pdf.SetXY(chatPaperMarginLeft, 14.2)
		pdf.CellFormat(chatPaperBrandWidth, 3.6,
			fit(doc.Issuer+" · "+chatPaperTagline, chatPaperBrandWidth-1), "", 0, "L", false, 0, "")
		pdf.SetFont("Arial", "B", 8.5)
		pdf.SetXY(chatPaperMarginLeft, 19)
		pdf.CellFormat(32, 4.5, text("Venta de chatarra"), "", 0, "L", false, 0, "")
		pdf.SetTextColor(paper.RedR, paper.RedG, paper.RedB)
		pdf.SetFont("Arial", "B", 14)
		pdf.CellFormat(chatPaperBrandWidth-32, 4.5, fit(sale.Number, chatPaperBrandWidth-32), "", 0, "L", false, 0, "")

		pdf.SetDrawColor(paper.RedR, paper.RedG, paper.RedB)
		pdf.SetLineWidth(0.5)
		pdf.Line(chatPaperMarginLeft, 26, chatPaperMarginLeft+chatPaperContentWidth, 26)
		pdf.SetLineWidth(0.2)

		pdf.SetFillColor(paper.RowR, paper.RowG, paper.RowB)
		pdf.SetDrawColor(paper.MutedR, paper.MutedG, paper.MutedB)
		pdf.SetLineWidth(0.3)
		pdf.Rect(chatPaperMarginLeft, 27.5, chatPaperContentWidth, 9.5, "DF")
		pdf.SetLineWidth(0.2)
		pdf.SetTextColor(paper.RedR, paper.RedG, paper.RedB)
		pdf.SetFont("Arial", "B", 8.5)
		pdf.SetXY(chatPaperMarginLeft+2.5, 28.8)
		pdf.CellFormat(32, 3.8, text("Venta de chatarra"), "", 0, "L", false, 0, "")
		pdf.CellFormat(chatPaperContentWidth-35, 3.8,
			fit(chatPaperNotInvoiceLegend, chatPaperContentWidth-35), "", 0, "L", false, 0, "")
		pdf.SetFont("Arial", "", 7.2)
		pdf.SetXY(chatPaperMarginLeft+2.5, 32.4)
		pdf.CellFormat(chatPaperContentWidth-5, 3.8,
			fit(chatPaperStampNote, chatPaperContentWidth-5), "", 0, "L", false, 0, "")
		pdf.SetTextColor(0, 0, 0)
	})

	pdf.SetFooterFunc(func() {
		pdf.SetY(-14)
		pdf.SetTextColor(paper.MutedR, paper.MutedG, paper.MutedB)
		pdf.SetFont("Arial", "I", 8)
		state := ""
		if counter {
			state = " · NEGATIVA"
		} else if corrected {
			state = " · CORREGIDA"
		}
		pdf.CellFormat(chatPaperContentWidth, 5,
			fit("Venta de chatarra "+sale.Number+state, chatPaperContentWidth-40), "", 0, "L", false, 0, "")
		pdf.CellFormat(0, 5, text(fmt.Sprintf("Página %d de {nb}", pdf.PageNo())), "", 0, "R", false, 0, "")
		pdf.SetTextColor(0, 0, 0)
	})

	drawHead := func(cols []paper.Column) {
		pdf.SetFont("Arial", "B", 7.2)
		translated := make([]paper.Column, len(cols))
		copy(translated, cols)
		for i := range translated {
			translated[i].Title = text(translated[i].Title)
		}
		paper.TableHead(pdf, translated)
	}
	boxed := func(x, y, width, height float64) {
		pdf.SetDrawColor(paper.MutedR, paper.MutedG, paper.MutedB)
		pdf.SetLineWidth(0.2)
		pdf.Rect(x, y, width, height, "D")
	}
	newPage := func() {
		pdf.AddPage()
		pdf.SetY(chatPaperMarginTop)
	}

	pdf.AddPage()
	pdf.SetY(chatPaperMarginTop)

	state := "Vigente"
	if counter {
		state = "Negativo"
	} else if corrected {
		state = "Corregida"
	}
	facts := [3][2]string{
		{"Emite", doc.Issuer},
		{"Emitida", sale.IssuedAt.Format(chatPaperDateTimeLayout)},
		{"Estado", state},
	}
	factsY := pdf.GetY()
	for i, fact := range facts {
		x := chatPaperMarginLeft + float64(i)*(chatPaperFactWidth+chatPaperFactGap)
		boxed(x, factsY, chatPaperFactWidth, chatPaperFactsHeight)
		pdf.SetTextColor(paper.MutedR, paper.MutedG, paper.MutedB)
		pdf.SetFont("Arial", "", 6.5)
		pdf.SetXY(x+2.5, factsY+1.8)
		pdf.CellFormat(chatPaperFactWidth-4, 3, text(fact[0]), "", 0, "L", false, 0, "")
		if i == 2 && (counter || corrected) {
			pdf.SetTextColor(paper.RedR, paper.RedG, paper.RedB)
		} else {
			pdf.SetTextColor(0, 0, 0)
		}
		pdf.SetFont("Arial", "B", 9)
		pdf.SetXY(x+2.5, factsY+5)
		pdf.CellFormat(chatPaperFactWidth-4, 4.5, fit(fact[1], chatPaperFactWidth-5), "", 0, "L", false, 0, "")
	}
	pdf.SetTextColor(0, 0, 0)
	pdf.SetY(factsY + chatPaperFactsHeight)

	if counter || corrected {
		title := "Venta corregida"
		right := "Corregida por " + doc.CorrectedByNumber
		motive := ""
		note := chatPaperCorrectedNote
		if counter {
			title = "Contradocumento negativo"
			right = "Corrige la venta " + doc.ReversesSaleNumber
			motive = "Motivo: " + sale.Motive
			note = chatPaperCounterNote
		}
		pdf.SetFont("Arial", "", chatPaperNoteFontSize)
		height := 5.4
		if motive != "" {
			height += float64(chatPaperLines(pdf, text(motive), chatPaperContentWidth-5)) * chatPaperNoteLineHeight
		}
		height += 1.5 + float64(chatPaperLines(pdf, text(note), chatPaperContentWidth-5))*chatPaperNoteLineHeight + 3.0
		y := pdf.GetY() + chatPaperFactGap
		pdf.SetDrawColor(paper.RedR, paper.RedG, paper.RedB)
		pdf.SetLineWidth(0.4)
		pdf.Rect(chatPaperMarginLeft, y, chatPaperContentWidth, height, "D")
		pdf.SetLineWidth(0.2)
		pdf.SetTextColor(paper.RedR, paper.RedG, paper.RedB)
		pdf.SetFont("Arial", "B", 8.5)
		pdf.SetXY(chatPaperMarginLeft+2.5, y+1.8)
		pdf.CellFormat(70, 3.6, text(title), "", 0, "L", false, 0, "")
		pdf.SetTextColor(paper.MutedR, paper.MutedG, paper.MutedB)
		pdf.SetFont("Arial", "", 7)
		pdf.CellFormat(chatPaperContentWidth-75, 3.6, fit(right, chatPaperContentWidth-75), "", 0, "R", false, 0, "")
		pdf.SetTextColor(0, 0, 0)
		pdf.SetFont("Arial", "", chatPaperNoteFontSize)
		cursor := y + 5.6
		if motive != "" {
			pdf.SetXY(chatPaperMarginLeft+2.5, cursor)
			pdf.MultiCell(chatPaperContentWidth-5, chatPaperNoteLineHeight, text(motive), "", "L", false)
			cursor = pdf.GetY()
		}
		pdf.SetTextColor(paper.RedR, paper.RedG, paper.RedB)
		pdf.SetXY(chatPaperMarginLeft+2.5, cursor)
		pdf.MultiCell(chatPaperContentWidth-5, chatPaperNoteLineHeight, text(note), "", "L", false)
		pdf.SetTextColor(0, 0, 0)
		pdf.SetY(y + height)
	}

	// The buyer block: name and contact, omitting the contact when the record has none.
	buyerY := pdf.GetY() + chatPaperFactGap
	pdf.SetFillColor(paper.RowR, paper.RowG, paper.RowB)
	pdf.SetDrawColor(paper.MutedR, paper.MutedG, paper.MutedB)
	pdf.SetLineWidth(0.3)
	pdf.Rect(chatPaperMarginLeft, buyerY, chatPaperContentWidth, chatPaperBuyerHeight, "DF")
	pdf.SetLineWidth(0.2)
	pdf.SetTextColor(paper.RedR, paper.RedG, paper.RedB)
	pdf.SetFont("Arial", "B", 8.5)
	pdf.SetXY(chatPaperMarginLeft+2.5, buyerY+1.8)
	pdf.CellFormat(chatPaperContentWidth-5, 3.4, text("Comprador"), "", 0, "L", false, 0, "")
	contact := paper.Sanitize(doc.BuyerContact)
	nameWidth := chatPaperContentWidth - 5
	contactWidth := 0.0
	if contact != "" {
		contactWidth = 60
		nameWidth -= contactWidth + chatPaperFactGap
	}
	pdf.SetTextColor(paper.MutedR, paper.MutedG, paper.MutedB)
	pdf.SetFont("Arial", "", 6.5)
	pdf.SetXY(chatPaperMarginLeft+2.5, buyerY+6.2)
	pdf.CellFormat(nameWidth, 3, text("Nombre"), "", 0, "L", false, 0, "")
	pdf.SetTextColor(0, 0, 0)
	pdf.SetFont("Arial", "B", 9)
	pdf.SetXY(chatPaperMarginLeft+2.5, buyerY+9.2)
	pdf.CellFormat(nameWidth, 4, fit(sale.BuyerName, nameWidth), "", 0, "L", false, 0, "")
	if contact != "" {
		x := chatPaperMarginLeft + 2.5 + nameWidth + chatPaperFactGap
		pdf.SetTextColor(paper.MutedR, paper.MutedG, paper.MutedB)
		pdf.SetFont("Arial", "", 6.5)
		pdf.SetXY(x, buyerY+6.2)
		pdf.CellFormat(contactWidth, 3, text("Contacto"), "", 0, "L", false, 0, "")
		pdf.SetTextColor(0, 0, 0)
		pdf.SetFont("Arial", "B", 9)
		pdf.SetXY(x, buyerY+9.2)
		pdf.CellFormat(contactWidth, 4, fit(contact, contactWidth), "", 0, "L", false, 0, "")
	}
	pdf.SetTextColor(0, 0, 0)
	pdf.SetY(buyerY + chatPaperBuyerHeight)

	if user := chatPaperUserField(doc.IssuedByDisplayName); user != "" {
		y := pdf.GetY() + 1.6
		pdf.SetFont("Arial", "", 9)
		pdf.SetXY(chatPaperMarginLeft+2.5, y)
		pdf.CellFormat(chatPaperContentWidth-5, 4, fit(user, chatPaperContentWidth-5), "", 0, "L", false, 0, "")
		pdf.SetY(y + chatPaperUserLineH)
	}

	drawRows := func(cols []paper.Column, values func(int) [4]string, count int, caption string,
		kind string) {
		if count == 0 {
			return
		}
		if pdf.GetY()+chatPaperLineHeight+paper.HeadHeightMM+chatPaperRowHeight >
			chatPaperPageHeightMM-chatPaperMarginBottom {
			newPage()
		} else {
			pdf.SetY(pdf.GetY() + 2)
		}
		pdf.SetX(chatPaperMarginLeft)
		pdf.SetFont("Arial", "B", 8)
		pdf.SetTextColor(paper.MutedR, paper.MutedG, paper.MutedB)
		pdf.CellFormat(chatPaperContentWidth, chatPaperLineHeight,
			fit(caption, chatPaperContentWidth), "", 1, "L", false, 0, "")
		pdf.SetTextColor(0, 0, 0)
		drawHead(cols)
		for i := 0; i < count; i++ {
			if pdf.GetY()+chatPaperRowHeight > chatPaperPageHeightMM-chatPaperMarginBottom {
				newPage()
				drawHead(cols)
			}
			y := pdf.GetY()
			if i%2 == 0 {
				paper.RowFill(pdf, chatPaperMarginLeft, y, chatPaperContentWidth, chatPaperRowHeight)
			}
			cells := values(i)
			x := chatPaperMarginLeft
			pdf.SetTextColor(0, 0, 0)
			for column, col := range cols {
				width := col.WidthMM - 1
				if column == 0 {
					pdf.SetFont("Arial", "B", 8)
				} else {
					pdf.SetFont("Arial", "", 8)
				}
				pdf.SetXY(x, y+1.1)
				pdf.CellFormat(col.WidthMM, 3.4, fit(cells[column], width), "", 0, col.Align, false, 0, "")
				x += col.WidthMM
			}
			pdf.SetDrawColor(paper.MutedR, paper.MutedG, paper.MutedB)
			pdf.SetLineWidth(0.1)
			pdf.Line(chatPaperMarginLeft, y+chatPaperRowHeight,
				chatPaperMarginLeft+chatPaperContentWidth, y+chatPaperRowHeight)
			pdf.SetLineWidth(0.2)
			pdf.SetY(y + chatPaperRowHeight)
		}
		_ = kind
	}

	drawRows(chatPaperScrapColumns, func(i int) [4]string {
		line := sale.ScrapLines[i]
		return [4]string{line.Material, scrapWeights[i], scrapPrices[i], scrapAmounts[i]}
	}, len(sale.ScrapLines),
		"Chatarra vendida por kilogramo · "+chatPaperCount(int64(len(sale.ScrapLines)), "línea", "líneas"),
		"scrap")

	drawRows(chatPaperUsedColumns, func(i int) [4]string {
		line := sale.UsedLines[i]
		return [4]string{line.Model, usedUnits[i], usedPrices[i], usedAmounts[i]}
	}, len(sale.UsedLines),
		"Baterías usadas vendidas por unidad · "+chatPaperCount(int64(len(sale.UsedLines)), "línea", "líneas"),
		"used")

	note := chatPaperLiveNote
	if counter {
		note = chatPaperCounterNote
	} else if corrected {
		note = chatPaperCorrectedNote
	}
	pdf.SetFont("Arial", "", chatPaperNoteFontSize)
	closingHeight := chatPaperTotalsGap + paper.TotalsRowMM + chatPaperBlockGap +
		float64(chatPaperLines(pdf, text(note), chatPaperContentWidth))*chatPaperNoteLineHeight +
		chatPaperSignatureGap + chatPaperSignatureH
	if pdf.GetY()+closingHeight > chatPaperPageHeightMM-chatPaperMarginBottom {
		pdf.AddPage()
		pdf.SetY(chatPaperMarginTop)
	}
	pdf.SetY(pdf.GetY() + chatPaperTotalsGap)
	amountWidth := paper.TotalsWidthMM - paper.TotalsWidthMM*0.45
	label := "Total de la venta"
	if counter {
		label = "Total del contradocumento"
	}
	pdf.SetFont("Arial", "B", 8)
	paper.Totals(pdf, []paper.Row{{Label: text(label), Amount: fit(total, amountWidth-2), Emphasis: true}})

	pdf.SetY(pdf.GetY() + chatPaperBlockGap)
	pdf.SetTextColor(paper.MutedR, paper.MutedG, paper.MutedB)
	pdf.SetFont("Arial", "", chatPaperNoteFontSize)
	pdf.SetX(chatPaperMarginLeft)
	pdf.MultiCell(chatPaperContentWidth, chatPaperNoteLineHeight, text(note), "", "L", false)

	signatureY := pdf.GetY() + chatPaperSignatureGap
	signatureWidth := (chatPaperContentWidth - 24) / 2
	for i, tag := range chatPaperSignatureLabels {
		x := chatPaperMarginLeft + float64(i)*(signatureWidth+24)
		pdf.SetDrawColor(paper.MutedR, paper.MutedG, paper.MutedB)
		pdf.SetLineWidth(0.2)
		pdf.Line(x, signatureY, x+signatureWidth, signatureY)
		pdf.SetTextColor(paper.MutedR, paper.MutedG, paper.MutedB)
		pdf.SetFont("Arial", "", 7.5)
		pdf.SetXY(x, signatureY+1)
		pdf.CellFormat(signatureWidth, 4, text(tag), "", 0, "C", false, 0, "")
	}
	pdf.SetTextColor(0, 0, 0)

	var buf bytes.Buffer
	if err := pdf.Output(&buf); err != nil {
		return nil, fmt.Errorf("chatarra: write paper: %w", err)
	}
	return buf.Bytes(), nil
}

func chatPaperUserField(user string) string {
	value := paper.Sanitize(user)
	if value == "" {
		return ""
	}
	return "Usuario: " + value
}

func chatPaperCount(value int64, singular, plural string) string {
	if value == 1 {
		return "1 " + singular
	}
	return strconv.FormatInt(value, 10) + " " + plural
}

func chatPaperLines(pdf *fpdf.Fpdf, value string, width float64) int {
	if value == "" {
		return 1
	}
	return len(pdf.SplitLines([]byte(value), width))
}

func chatPaperGroups(digits string) string {
	var b strings.Builder
	b.Grow(len(digits) + len(digits)/3)
	for i := 0; i < len(digits); i++ {
		if i > 0 && (len(digits)-i)%3 == 0 {
			b.WriteByte('.')
		}
		b.WriteByte(digits[i])
	}
	return b.String()
}

// chatPaperMoney renders canonical signed money like the app: `$ 1.234` when there are no cents
// and `$ 1.234,56` otherwise, with a leading ASCII minus for a negative amount.
func chatPaperMoney(amount string) (string, error) {
	cents, ok := centsOf(amount)
	if !ok {
		return "", chatPaperInvalid("monto canónico inválido %q", amount)
	}
	negative := cents < 0
	if negative {
		cents = -cents
	}
	body := chatPaperGroups(strconv.FormatInt(cents/100, 10))
	if cents%100 != 0 {
		body += fmt.Sprintf(",%02d", cents%100)
	}
	if negative {
		return "-$ " + body, nil
	}
	return "$ " + body, nil
}

// chatPaperKg renders canonical signed kilograms with three decimals, Argentine separators and
// the `kg` unit: `12,500 kg`; negative counter-document lines read `-12,500 kg`.
func chatPaperKg(weight string) (string, error) {
	milli, ok := milliOf(weight)
	if !ok || milli == 0 {
		return "", chatPaperInvalid("peso canónico inválido %q", weight)
	}
	negative := milli < 0
	if negative {
		milli = -milli
	}
	body := chatPaperGroups(strconv.FormatInt(milli/1000, 10)) + "," +
		fmt.Sprintf("%03d", milli%1000) + " kg"
	if negative {
		return "-" + body, nil
	}
	return body, nil
}

// chatPaperUnits renders whole signed units with grouped thousands and the `u.` suffix.
func chatPaperUnits(units int64) string {
	negative := units < 0
	if negative {
		units = -units
	}
	body := chatPaperGroups(strconv.FormatInt(units, 10)) + " u."
	if negative {
		return "-" + body
	}
	return body
}

func chatPaperPrintable(value string, minimum, maximum int) (string, bool) {
	if !utf8.ValidString(value) {
		return "", false
	}
	text := strings.TrimSpace(value)
	for _, r := range text {
		switch {
		case r == '\t' || r == '\n' || r == '\r' || r == '\u00a0':
		case r < 0x20 || r == 0x7f:
			return "", false
		}
	}
	length := utf8.RuneCountInString(text)
	return text, length >= minimum && length <= maximum
}

func chatPaperInvalid(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrInvalidPaper, fmt.Sprintf(format, args...))
}

func (doc SalePaper) validate() error {
	sale := doc.Sale
	if sale.ID < 1 {
		return chatPaperInvalid("venta sin identidad")
	}
	if _, ok := chatPaperPrintable(doc.Issuer, 1, maxName); !ok {
		return chatPaperInvalid("almacén que emite vacío o ilegible")
	}
	if _, ok := chatPaperPrintable(doc.IssuedByDisplayName, 0, maxName); !ok {
		return chatPaperInvalid("usuario emisor ilegible")
	}
	if _, ok := chatPaperPrintable(doc.BuyerContact, 0, maxContact); !ok {
		return chatPaperInvalid("contacto del comprador ilegible")
	}
	if sale.BuyerID < 1 {
		return chatPaperInvalid("comprador sin identidad")
	}
	if _, ok := chatPaperPrintable(sale.BuyerName, 1, maxName); !ok {
		return chatPaperInvalid("comprador sin nombre")
	}
	if sale.IssuedAt.IsZero() {
		return chatPaperInvalid("fecha de emisión vacía")
	}
	if sale.IssuedByAccountID < 1 {
		return chatPaperInvalid("venta sin cuenta emisora")
	}
	counter := sale.ReversesSaleID != nil
	if counter {
		if !chatPaperCounterNumberPattern.MatchString(sale.Number) {
			return chatPaperInvalid("contradocumento con número %q", sale.Number)
		}
		if *sale.ReversesSaleID < 1 {
			return chatPaperInvalid("contradocumento sin venta original")
		}
		if !chatPaperNumberPattern.MatchString(doc.ReversesSaleNumber) {
			return chatPaperInvalid("contradocumento sin número de venta original")
		}
		if sale.CorrectedBy != nil {
			return chatPaperInvalid("un contradocumento no se corrige")
		}
		if doc.CorrectedByNumber != "" {
			return chatPaperInvalid("contradocumento con corrección")
		}
		motive, ok := CanonicalMotive(sale.Motive)
		if !ok || motive != sale.Motive {
			return chatPaperInvalid("contradocumento sin motivo canónico")
		}
	} else {
		if !chatPaperNumberPattern.MatchString(sale.Number) {
			return chatPaperInvalid("número %q fuera de la serie del almacén", sale.Number)
		}
		if sale.Motive != "" {
			return chatPaperInvalid("venta original con motivo")
		}
		if doc.ReversesSaleNumber != "" {
			return chatPaperInvalid("venta original con número de original")
		}
		if sale.CorrectedBy != nil {
			if *sale.CorrectedBy < 1 || !chatPaperCounterNumberPattern.MatchString(doc.CorrectedByNumber) {
				return chatPaperInvalid("venta corregida sin contradocumento")
			}
		} else if doc.CorrectedByNumber != "" {
			return chatPaperInvalid("venta no corregida con contradocumento")
		}
	}
	if len(sale.ScrapLines)+len(sale.UsedLines) < 1 {
		return chatPaperInvalid("documento sin líneas")
	}
	if len(sale.ScrapLines) > MaxSaleLines || len(sale.UsedLines) > MaxSaleLines {
		return chatPaperInvalid("demasiadas líneas")
	}
	var totalCents int64
	seenMaterials := make(map[int64]bool, len(sale.ScrapLines))
	for i, line := range sale.ScrapLines {
		if line.MaterialID < 1 || line.MaterialID > maxMaterialID || seenMaterials[line.MaterialID] {
			return chatPaperInvalid("línea %d: material inválido", i+1)
		}
		seenMaterials[line.MaterialID] = true
		if _, ok := chatPaperPrintable(line.Material, 1, maxName); !ok {
			return chatPaperInvalid("línea %d: material sin nombre", i+1)
		}
		milli, ok := milliOf(line.Kg)
		if !ok || milli == 0 || (counter && milli > 0) || (!counter && milli < 0) {
			return chatPaperInvalid("línea %d: kg inválido %q", i+1, line.Kg)
		}
		if _, ok := ParseMoney(line.PricePerKg); !ok {
			return chatPaperInvalid("línea %d: precio por kg inválido %q", i+1, line.PricePerKg)
		}
		want, ok := scrapAmount(line.Kg, line.PricePerKg)
		if !ok || want != line.Amount {
			return chatPaperInvalid("línea %d: importe %q no es %s × %s", i+1, line.Amount, line.Kg, line.PricePerKg)
		}
		cents, ok := centsOf(line.Amount)
		if !ok || (counter && cents > 0) || (!counter && cents < 0) {
			return chatPaperInvalid("línea %d: importe con signo inválido", i+1)
		}
		totalCents += cents
	}
	seenModels := make(map[string]bool, len(sale.UsedLines))
	for i, line := range sale.UsedLines {
		if line.Model == "" || seenModels[line.Model] {
			return chatPaperInvalid("línea %d: modelo inválido", i+1)
		}
		seenModels[line.Model] = true
		if _, ok := chatPaperPrintable(line.Model, 1, chatPaperMaxModel); !ok {
			return chatPaperInvalid("línea %d: modelo ilegible", i+1)
		}
		if line.Units == 0 || line.Units > MaxQuantity || line.Units < -MaxQuantity ||
			(counter && line.Units > 0) || (!counter && line.Units < 0) {
			return chatPaperInvalid("línea %d: unidades inválidas", i+1)
		}
		if _, ok := ParseMoney(line.PricePerUnit); !ok {
			return chatPaperInvalid("línea %d: precio por unidad inválido %q", i+1, line.PricePerUnit)
		}
		want, ok := usedAmount(line.Units, line.PricePerUnit)
		if !ok || want != line.Amount {
			return chatPaperInvalid("línea %d: importe %q no es %d × %s", i+1, line.Amount, line.Units, line.PricePerUnit)
		}
		cents, ok := centsOf(line.Amount)
		if !ok || (counter && cents > 0) || (!counter && cents < 0) {
			return chatPaperInvalid("línea %d: importe con signo inválido", i+1)
		}
		totalCents += cents
	}
	total, ok := centsOf(sale.Total)
	if !ok || total != totalCents || (counter && total >= 0) || (!counter && total <= 0) {
		return chatPaperInvalid("el total %q no es la suma de sus líneas con el signo del documento", sale.Total)
	}
	return nil
}
