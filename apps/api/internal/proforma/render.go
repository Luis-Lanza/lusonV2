package proforma

import (
	"bytes"
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"

	"luson/api/internal/paper"
)

// Render draws one quote and returns the PDF bytes: the Carta sheet of S1, with the header
// and the stamp band repeated after every page break, the table heading redrawn on every
// page, and no row split across pages.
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

	pdf := paper.Sheet()
	// Uncompressed on purpose: see the package comment.
	pdf.SetCompression(false)
	translate := pdf.UnicodeTranslatorFromDescriptor("") // "" is cp1252, the core-font code page
	if err := pdf.Error(); err != nil {
		return nil, fmt.Errorf("proforma: code page: %w", err)
	}
	// Every drawn text goes through sanitize first (control characters would corrupt
	// the content stream) and through the cp1252 translator second.
	text := func(value string) string { return translate(paper.Sanitize(value)) }
	fit := func(value string, width float64) string { return paper.FitText(pdf, text, value, width) }

	// S2: the real logo, embedded top right, in place of the wine square with the letter «L».
	if err := paper.RegisterLogo(pdf); err != nil {
		return nil, fmt.Errorf("proforma: %w", err)
	}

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
		// S2: the logo of the brand, top right and flush with the margin, in place of the wine
		// square with the letter «L».
		paper.DrawLogo(pdf, 8)

		pdf.SetTextColor(redR, redG, redB)
		pdf.SetFont("Arial", "B", 15)
		pdf.SetXY(marginLeft, 8)
		pdf.CellFormat(brandWidth, 6, text("Luson"), "", 0, "L", false, 0, "")
		pdf.SetTextColor(mutedRed, mutedGreen, mutedBlue)
		pdf.SetFont("Arial", "", 7.2)
		pdf.SetXY(marginLeft, 14.2)
		pdf.CellFormat(brandWidth, 3.6, fit(branchLine(doc), brandWidth-1), "", 0, "L", false, 0, "")

		// The document names itself a quote and carries its own number in large type: a quote
		// number is never styled like a sale number (S13).
		pdf.SetTextColor(mutedRed, mutedGreen, mutedBlue)
		pdf.SetFont("Arial", "B", 8.5)
		pdf.SetXY(marginLeft, 19)
		pdf.CellFormat(24, 4.5, text("Cotización"), "", 0, "L", false, 0, "")
		pdf.SetTextColor(redR, redG, redB)
		pdf.SetFont("Arial", "B", 14)
		pdf.CellFormat(brandWidth-24, 4.5, fit(doc.Number, brandWidth-24), "", 0, "L", false, 0, "")

		pdf.SetDrawColor(redR, redG, redB)
		pdf.SetLineWidth(0.5)
		pdf.Line(marginLeft, 26, marginLeft+contentWidth, 26)
		pdf.SetLineWidth(0.2)

		// The stamp band: the one line of the paper that must be impossible to miss.
		pdf.SetFillColor(stampFill, stampFill, stampFill)
		pdf.SetDrawColor(stampRule, stampRule, stampRule)
		pdf.SetLineWidth(0.3)
		pdf.Rect(marginLeft, 27.5, contentWidth, 9.5, "DF")
		pdf.SetLineWidth(0.2)
		pdf.SetTextColor(redR, redG, redB)
		pdf.SetFont("Arial", "B", 8.5)
		pdf.SetXY(marginLeft+2.5, 28.8)
		pdf.CellFormat(24, 3.8, text("Cotización"), "", 0, "L", false, 0, "")
		pdf.CellFormat(contentWidth-27, 3.8, fit(stampLegend, contentWidth-27), "", 0, "L", false, 0, "")
		pdf.SetFont("Arial", "", 7.2)
		pdf.SetXY(marginLeft+26.5, 32.2)
		pdf.CellFormat(contentWidth-29, 3.8, fit(stampReservation, contentWidth-29), "", 0, "L", false, 0, "")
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
		pdf.SetFont("Arial", "B", 7.2)
		paper.TableHead(pdf, translatedColumns(text))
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
	// S8: the account that issued the quote, on the line under the client it was issued to.
	drawUser(pdf, text, fit, doc)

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
		// S3: the alternate rows of the table carry the pale fill of the paper, starting with
		// the first one, as the model's table does.
		drawRow(pdf, text, fit, i%2 == 0, line, unitPrices[i], subtotals[i])
	}

	// The quoted total follows the last row, and the notes and the two signatures are pinned
	// to the bottom of the last page, as the artboard draws them. Both are reserved before
	// anything is written there, so neither is split by a page break and the paper never ends
	// on a bare figure.
	pdf.SetFont("Arial", "", noteFontSize)
	footer := footerHeight(pdf, text)
	if pdf.GetY()+totalBlockHeight+footer+6 > pageHeightMM-marginBottom {
		newPage()
	}
	drawTotal(pdf, text, fit, total)
	footerY := pageHeightMM - marginBottom - footer
	if bottom := pdf.GetY() + 6; footerY < bottom {
		footerY = bottom
	}
	// The notes and the signatures were measured and reserved above, so the block is drawn
	// with pagination off: it ends exactly on the bottom margin and a cell of it can never
	// push itself onto a page of its own.
	pdf.SetAutoPageBreak(false, 0)
	drawFooter(pdf, text, footerY)
	pdf.SetAutoPageBreak(true, marginBottom)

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
