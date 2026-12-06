package proforma

import (
	"bytes"
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"

	"github.com/go-pdf/fpdf"
)

// Render draws one quote and returns the PDF bytes: the sheet of T3, A4 portrait, with the
// header and the stamp band repeated after every page break, the table heading redrawn on
// every page, and no row split across pages.
func Render(doc Document) ([]byte, error) {
	if err := doc.validate(); err != nil {
		return nil, err
	}

	unitPrices := make([]string, len(doc.Lines))
	subtotals := make([]string, len(doc.Lines))
	for i, line := range doc.Lines {
		unit, err := line.UnitPrice.Text()
		if err != nil {
			return nil, invalid("línea %d: precio unitario: %v", i+1, err)
		}
		unitPrices[i] = unit
		subtotal, err := line.Subtotal.Text()
		if err != nil {
			return nil, invalid("línea %d: subtotal: %v", i+1, err)
		}
		subtotals[i] = subtotal
	}
	total, err := doc.Total.Text()
	if err != nil {
		return nil, invalid("total: %v", err)
	}

	pdf := fpdf.New("P", "mm", "A4", "")
	// Uncompressed on purpose: see the package comment.
	pdf.SetCompression(false)
	translate := pdf.UnicodeTranslatorFromDescriptor("") // "" is cp1252, the core-font code page
	if err := pdf.Error(); err != nil {
		return nil, fmt.Errorf("proforma: code page: %w", err)
	}
	// Every drawn text goes through sanitize first (control characters would corrupt
	// the content stream) and through the cp1252 translator second.
	text := func(value string) string { return translate(sanitize(value)) }
	fit := func(value string, width float64) string { return fitText(pdf, text, value, width) }

	pdf.SetMargins(marginLeft, marginTop, marginRight)
	pdf.SetAutoPageBreak(true, marginBottom)
	pdf.SetTitle(text("Cotización "+doc.Number), false)
	pdf.SetAuthor("Luson", false)
	pdf.SetCreator("Luson", false)
	// The dates of the PDF come from the document, so identical input renders
	// identical bytes.
	pdf.SetCreationDate(doc.IssuedAt)
	pdf.SetModificationDate(doc.IssuedAt)
	// fpdf walks its font and resource catalogs as Go maps, whose iteration order is
	// randomized. Sorting them keeps the bytes of two equal documents identical.
	pdf.SetCatalogSort(true)
	pdf.AliasNbPages("{nb}")

	// The header and the stamp band are drawn on every page, so a loose sheet always says
	// which quote it belongs to and that it is a quote and not a receipt.
	pdf.SetHeaderFunc(func() {
		pdf.SetFillColor(wineRed, wineGreen, wineBlue)
		pdf.Rect(marginLeft, 11, 11, 11, "F")
		pdf.SetTextColor(255, 255, 255)
		pdf.SetFont("Arial", "B", 14)
		pdf.SetXY(marginLeft, 13.4)
		pdf.CellFormat(11, 6, text("L"), "", 0, "C", false, 0, "")

		pdf.SetTextColor(wineRed, wineGreen, wineBlue)
		pdf.SetFont("Arial", "B", 15)
		pdf.SetXY(marginLeft+13, 11.5)
		pdf.CellFormat(95, 6, text("Luson"), "", 0, "L", false, 0, "")
		pdf.SetTextColor(mutedRed, mutedGreen, mutedBlue)
		pdf.SetFont("Arial", "", 7.5)
		pdf.SetXY(marginLeft+13, 17.4)
		pdf.CellFormat(100, 4, fit(branchLine(doc), 99), "", 0, "L", false, 0, "")

		// On the right, the document names itself a quote and carries its own number in
		// large type: a quote number is never styled like a sale number.
		pdf.SetTextColor(mutedRed, mutedGreen, mutedBlue)
		pdf.SetFont("Arial", "B", 9)
		pdf.SetXY(marginLeft+contentWidth-78, 11.5)
		pdf.CellFormat(78, 4.5, text("Cotización"), "", 0, "R", false, 0, "")
		pdf.SetTextColor(wineRed, wineGreen, wineBlue)
		pdf.SetFont("Arial", "B", 15)
		pdf.SetXY(marginLeft+contentWidth-78, 16)
		pdf.CellFormat(78, 6.5, fit(doc.Number, 78), "", 0, "R", false, 0, "")

		pdf.SetDrawColor(wineRed, wineGreen, wineBlue)
		pdf.SetLineWidth(0.5)
		pdf.Line(marginLeft, 24.5, marginLeft+contentWidth, 24.5)
		pdf.SetLineWidth(0.2)

		// The stamp band: the one line of the paper that must be impossible to miss.
		pdf.SetFillColor(0xF5, 0xE8, 0xED)
		pdf.SetDrawColor(0xD9, 0xB3, 0xC1)
		pdf.SetLineWidth(0.3)
		pdf.Rect(marginLeft, 26, contentWidth, 11, "DF")
		pdf.SetLineWidth(0.2)
		pdf.SetTextColor(wineRed, wineGreen, wineBlue)
		pdf.SetFont("Arial", "B", 9)
		pdf.SetXY(marginLeft+2.5, 27.6)
		pdf.CellFormat(26, 3.8, text("Cotización"), "", 0, "L", false, 0, "")
		pdf.SetFont("Arial", "B", 8.5)
		pdf.SetXY(marginLeft+28.5, 27.6)
		pdf.CellFormat(contentWidth-31, 3.8, fit(stampLegend, contentWidth-31), "", 0, "L", false, 0, "")
		pdf.SetFont("Arial", "", 7.5)
		pdf.SetXY(marginLeft+28.5, 31.6)
		pdf.CellFormat(contentWidth-31, 3.8, fit(stampReservation, contentWidth-31), "", 0, "L", false, 0, "")
		pdf.SetTextColor(0, 0, 0)
	})

	pdf.SetFooterFunc(func() {
		pdf.SetY(-12)
		pdf.SetTextColor(mutedRed, mutedGreen, mutedBlue)
		pdf.SetFont("Arial", "I", 8)
		pdf.CellFormat(contentWidth, 5, fit("Cotización "+doc.Number+" · válida hasta "+doc.ValidUntil.Format(dateLayout), contentWidth-40), "", 0, "L", false, 0, "")
		pdf.CellFormat(0, 5, text(fmt.Sprintf("Página %d de {nb}", pdf.PageNo())), "", 0, "R", false, 0, "")
		pdf.SetTextColor(0, 0, 0)
	})

	drawTableHead := func() {
		pdf.SetFillColor(0xF2, 0xEC, 0xE6)
		pdf.SetFont("Arial", "B", 7.5)
		pdf.SetTextColor(mutedRed, mutedGreen, mutedBlue)
		pdf.SetX(marginLeft)
		for i, col := range columns {
			last := 0
			if i == len(columns)-1 {
				last = 1
			}
			pdf.CellFormat(col.width, tableHeadHeight, text(col.title), "", last, col.align, true, 0, "")
		}
		pdf.SetFillColor(255, 255, 255)
		pdf.SetTextColor(0, 0, 0)
	}

	// newPage starts one page: the header function already drew the header and the stamp
	// band, and the table heading is redrawn so the rows of every page stay readable.
	newPage := func() {
		pdf.AddPage()
		pdf.SetY(marginTop)
		drawTableHead()
	}

	pdf.AddPage()
	pdf.SetY(marginTop)
	drawFacts(pdf, text, fit, doc)
	drawClient(pdf, text, fit, doc.Customer)

	pdf.SetY(pdf.GetY() + 2)
	pdf.SetFont("Arial", "B", 8)
	pdf.SetTextColor(mutedRed, mutedGreen, mutedBlue)
	pdf.CellFormat(contentWidth, lineHeight, text("Productos cotizados"), "", 1, "L", false, 0, "")
	pdf.SetTextColor(0, 0, 0)
	drawTableHead()

	for i, line := range doc.Lines {
		if pdf.GetY()+tableRowHeight > pageHeightMM-marginBottom {
			newPage()
		}
		drawRow(pdf, text, fit, line, unitPrices[i], subtotals[i])
	}

	// The quoted total follows the last row, and the notes and the two signatures are pinned
	// to the bottom of the last page, as the artboard draws them. Both are reserved before
	// anything is written there, so neither is split by a page break and the paper never ends
	// on a bare figure.
	pdf.SetFont("Arial", "", noteFontSize)
	footer := footerHeight(pdf, text)
	if pdf.GetY()+totalRowHeight+footer+6 > pageHeightMM-marginBottom {
		newPage()
	}
	drawTotal(pdf, text, fit, total)
	footerY := pageHeightMM - marginBottom - footer
	if bottom := pdf.GetY() + 6; footerY < bottom {
		footerY = bottom
	}
	drawFooter(pdf, text, footerY)

	var buf bytes.Buffer
	if err := pdf.Output(&buf); err != nil {
		return nil, fmt.Errorf("proforma: write document: %w", err)
	}
	return buf.Bytes(), nil
}

// validate rejects a document whose stored values cannot be printed faithfully.
func (doc Document) validate() error {
	if strings.TrimSpace(doc.Number) == "" {
		return invalid("número de cotización vacío")
	}
	if strings.TrimSpace(doc.BranchName) == "" {
		return invalid("sucursal vacía")
	}
	if strings.TrimSpace(doc.Customer.Name) == "" {
		return invalid("nombre del cliente vacío")
	}
	if doc.IssuedAt.IsZero() {
		return invalid("fecha de emisión vacía")
	}
	// The expiry is the load-bearing fact of a quote (S9): a document that expires at or
	// before the instant it was issued is not a quote with a validity, it is a mistake.
	if !doc.ValidUntil.After(doc.IssuedAt) {
		return invalid("el vencimiento %s no es posterior a la emisión %s",
			doc.ValidUntil.Format(dateTimeLayout), doc.IssuedAt.Format(dateTimeLayout))
	}
	if len(doc.Lines) == 0 {
		return invalid("la cotización no tiene líneas")
	}
	if len(doc.Lines) > maxLines {
		return invalid("%d líneas, máximo %d", len(doc.Lines), maxLines)
	}
	if _, err := doc.Total.Text(); err != nil {
		return invalid("total: %v", err)
	}
	for i, line := range doc.Lines {
		if strings.TrimSpace(line.ProductName) == "" {
			return invalid("línea %d: producto vacío", i+1)
		}
		switch line.Kind {
		case BatteryLine, OtherLine:
		default:
			return invalid("línea %d: tipo de producto desconocido %q", i+1, string(line.Kind))
		}
		if line.Quantity < 1 {
			return invalid("línea %d: cantidad %d menor que 1", i+1, line.Quantity)
		}
		unit, err := parseCents(line.UnitPrice)
		if err != nil {
			return invalid("línea %d: precio unitario: %v", i+1, err)
		}
		if unit <= 0 {
			return invalid("línea %d: el precio unitario %q debe ser mayor que cero", i+1, string(line.UnitPrice))
		}
		subtotal, err := parseCents(line.Subtotal)
		if err != nil {
			return invalid("línea %d: subtotal: %v", i+1, err)
		}
		quantity := int64(line.Quantity)
		if unit > math.MaxInt64/quantity {
			return invalid("línea %d: el subtotal no cabe en un monto", i+1)
		}
		if subtotal != unit*quantity {
			return invalid("línea %d: el subtotal %q no es %d × %q", i+1, string(line.Subtotal),
				line.Quantity, string(line.UnitPrice))
		}
	}
	return nil
}

func invalid(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrInvalidDocument, fmt.Sprintf(format, args...))
}

// moneyPattern is the canonical amount of the database: at most ten integer digits
// and exactly two decimals, no sign, no separator, no exponent.
var moneyPattern = regexp.MustCompile(`^(0|[1-9][0-9]{0,9})\.[0-9]{2}$`)

// parseCents turns a canonical amount into integer cents. No float is involved at any
// point, so the rendered amount is exactly the stored amount.
func parseCents(amount Money) (int64, error) {
	canonical := string(amount)
	if !moneyPattern.MatchString(canonical) {
		return 0, fmt.Errorf("monto canónico inválido %q", canonical)
	}
	whole, err := strconv.ParseInt(canonical[:len(canonical)-3], 10, 64)
	if err != nil {
		return 0, fmt.Errorf("monto canónico inválido %q", canonical)
	}
	decimals, err := strconv.ParseInt(canonical[len(canonical)-2:], 10, 64)
	if err != nil {
		return 0, fmt.Errorf("monto canónico inválido %q", canonical)
	}
	return whole*100 + decimals, nil
}

// formatCents renders integer cents as "1.234,56".
func formatCents(cents int64) string {
	whole := cents / 100
	decimals := cents % 100
	digits := strconv.FormatInt(whole, 10)

	var b strings.Builder
	b.Grow(len(digits) + len(digits)/3 + 5)
	for i := 0; i < len(digits); i++ {
		if i > 0 && (len(digits)-i)%3 == 0 {
			b.WriteByte('.')
		}
		b.WriteByte(digits[i])
	}
	b.WriteByte(',')
	b.WriteByte(byte('0' + decimals/10))
	b.WriteByte(byte('0' + decimals%10))
	return b.String()
}

// sanitize removes the characters that would corrupt the PDF content stream: control
// characters are dropped and the whitespace controls become ordinary spaces. Invalid
// UTF-8 stays as the replacement rune and is translated to a plain glyph later.
func sanitize(value string) string {
	if value == "" {
		return ""
	}
	var b strings.Builder
	b.Grow(len(value))
	for _, r := range value {
		switch {
		case r == '\t' || r == '\n' || r == '\r' || r == '\u00a0':
			b.WriteByte(' ')
		case r < 0x20 || r == 0x7f:
			// Dropped: a raw control byte would break the document structure.
		default:
			b.WriteRune(r)
		}
	}
	return strings.TrimSpace(b.String())
}

// fitText truncates a value to the width of its cell, so a long product name or a long
// branch cannot spill over a neighbouring column. Widths are measured on the translated
// cp1252 bytes, which is what the core font actually draws.
func fitText(pdf *fpdf.Fpdf, text func(string) string, value string, width float64) string {
	if width <= 0 {
		return ""
	}
	runes := []rune(value)
	if pdf.GetStringWidth(text(value)) <= width {
		return text(value)
	}
	for len(runes) > 0 {
		runes = runes[:len(runes)-1]
		if pdf.GetStringWidth(text(string(runes))) <= width {
			return text(string(runes))
		}
	}
	return ""
}
