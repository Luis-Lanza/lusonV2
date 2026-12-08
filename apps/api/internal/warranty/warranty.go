// Package warranty renders the warranty of one branch sale as a PDF document.
//
// The warranty is a printable presentation of a sale that was already persisted:
// every amount and every text field arrives from the stored document and is rendered
// unchanged, so printing never recalculates a price, a subtotal or a total. Money
// crosses the package boundary as the canonical decimal string of the database
// ("85000.00", two decimals, no symbol) and leaves it in the presentation format
// chosen for the product ("Bs 85.000,00"): symbol, a space, thousands separated by a
// dot and decimals separated by a comma. Formatting works on integer cents, so no
// binary float ever touches an amount.
//
// A sale states its promise per physical battery, so the table has one row per unit with
// the serial number the seller read and the term stated for it, or "Sin garantía" when the
// client took that battery without warranty. The row amount is the amount the unit
// contributes to the sale, so the rows add up to the stored total.
//
// The package owns its own input types on purpose: it does not import the sale store,
// the HTTP layer or the price list, so the document can be rendered from any source
// that can fill Document. A sale may be paid with more than one method, so the payment
// arrives as the persisted amounts, one per method, and the renderer prints them
// without ever adding them up: the total is the stored total of the document. Customer
// text is sanitized (control characters are removed) and translated to cp1252, so
// accents render with the core font and arbitrary text cannot break the PDF structure.
//
// Compression is deliberately disabled (SetCompression(false)): a warranty is small
// (a 190-line sale stays under a few hundred kilobytes) and an uncompressed document
// stays greppable and structurally testable, which is what the tests of this package
// assert on.
//
// The paper itself is the shared paper of the four printable documents (S1-S3): the Carta
// sheet of the reference models with its 72 pt content margin, the real logo top right in
// place of the wine square, and the red palette of the models for the table heading and the
// row the document closes on. This certificate is that skin and nothing else: it prints the
// same words, in the same order, as the A4 sheet it replaces.
package warranty

import (
	"bytes"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"

	"luson/api/internal/paper"
)

// ErrInvalidDocument rejects a document that cannot be rendered faithfully. It is the
// only error Render returns: transport and library failures are reported wrapped with
// their own context.
var ErrInvalidDocument = errors.New("invalid warranty document")

// Money is a canonical amount with exactly two decimals, e.g. "85000.00". It is the
// representation the database stores (numeric(12,2)) and the HTTP contract speaks; it
// is never a float and never carries a currency symbol or a thousands separator.
type Money string

// Customer is the buyer of the sale. Any value may be empty: a sale of products alone names
// nobody and prints "Consumidor final" where the name would go, and an empty phone or
// document renders as an empty value, never as a zero.
type Customer struct {
	Name     string
	Phone    string
	Document string
}

// LineKind is the catalogue kind of the sold line a row belongs to. A battery row prints the
// battery columns of the document, word for word; a product row prints its own identity, the
// name and the detail, and leaves the warranty term empty, because a product carries no
// promise per piece. The values are the catalogue's own.
type LineKind string

const (
	BatteryLine LineKind = "battery"
	ProductLine LineKind = "other"
)

// Line is one printed row of the sale. A battery row is one physical battery: the catalogue
// identity of its variant, the serial number the seller read at the counter and the term
// stated for that battery, or no term at all. A product row is one sold piece of an other
// product: its own name and detail instead of the battery columns, no serial and no term.
// Subtotal is the amount this row contributes to the sale, frozen on the line and printed as
// it was stored, so the rows add up to the document total.
type Line struct {
	Kind           LineKind
	Name           string
	Detail         string
	Brand          string
	Model          string
	Capacity       string
	Polarity       string
	SerialNumber   string
	WarrantyMonths *int
	Subtotal       Money
}

// Document is one warranty: the persisted sale header, its lines and the payments that
// make up its total. Total is the stored document total, not a sum computed here.
// IssuedAt is rendered in its own location (date and time), so the caller passes the
// sale timestamp already expressed in the time zone the document must show.
type Document struct {
	WarrantyNumber string
	IssuedAt       time.Time
	BranchName     string
	Customer       Customer
	Lines          []Line
	Total          Money
	Payments       []Payment
}

// Payment is one amount of the sale paid with one method, as it was stored. Method is
// the persisted code ("cash", "card", "transfer" or "qr") and Amount is the canonical
// amount paid with it; a sale paid with two methods carries two payments. Methods are never
// repeated, so the same money is never printed twice.
type Payment struct {
	Method string
	Amount Money
}

const (
	// The page of S1 and the geometry of the sheet come from the shared paper, so the certificate
	// is the same Carta sheet as the other three documents.
	pageHeightMM = paper.HeightMM
	marginLeft   = paper.MarginMM
	marginRight  = paper.MarginMM
	// marginTop leaves room for the document header, which is drawn on every page by
	// the fpdf header function.
	marginTop    = 40.0
	marginBottom = 18.0
	contentWidth = paper.ContentWidthMM

	lineHeight = 5.5
	// tableRowHeight is the height of one sold row. The heading of the table is the 14 pt red
	// band of the paper (S3), so it takes neither a height nor a fill of its own.
	tableRowHeight = 5.0
	// paymentAmountWidth is the right-aligned column of the amounts of the payments
	// block, wide enough for the largest amount the database can hold.
	paymentAmountWidth = 45.0
	// totalGap separates the last payment row from the red row the document closes on.
	totalGap = 1.0
	// brandWidth is the width the header of the document may use: the sheet minus the logo and
	// the space that separates the two.
	brandWidth = contentWidth - paper.LogoWidthMM - 4

	dateLayout = "02/01/2006 15:04"

	// The warranty number is allocated by the database as "<branch>-<sequence>".
	maxWarrantyNumberLen = 32
	// The serial the seller read is bounded by the same rule the sale applies.
	maxSerialLength   = 64
	minWarrantyMonths = 1
	maxWarrantyMonths = 120
	// maxPayments is the number of admitted payment methods: cash, card, transfer and QR.
	// A sale carries at most one amount per method.
	maxPayments = 4
)

// columns is the table of the sheet, measured for the usable band of the Carta page (S1): the
// widths add up to paper.ContentWidthMM exactly, so the heading band of S3 never ends short of,
// or past, the table it heads. A row is one physical battery, so the table shows its serial and
// the term stated for it beside its amount. The term column is wide enough for the longest
// label, "Sin garantía", and Subtotal for the widest amount the database can hold
// (numeric(12,2), printed as "Bs 9.999.999.999,99").
var columns = []paper.Column{
	{WidthMM: 24, Title: "Marca", Align: "L"},
	{WidthMM: 30, Title: "Modelo", Align: "L"},
	{WidthMM: 17, Title: "Capacidad", Align: "C"},
	{WidthMM: 16, Title: "Polaridad", Align: "C"},
	{WidthMM: 24, Title: "Serie", Align: "L"},
	{WidthMM: 25.1, Title: "Plazo", Align: "C"},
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

// moneyPattern is the canonical amount of the database: at most ten integer digits
// and exactly two decimals, no sign, no separator, no exponent.
var moneyPattern = regexp.MustCompile(`^(0|[1-9][0-9]{0,9})\.[0-9]{2}$`)

var paymentLabels = map[string]string{
	"cash":     "Efectivo",
	"card":     "Tarjeta",
	"transfer": "Transferencia",
	"qr":       "QR",
}

// Render draws the warranty of one sale and returns the PDF bytes: the Carta sheet of the
// reference models (S1), with the logo of the brand top right (S2) and the red palette of the
// models on the table heading and on the row it closes on (S3). The header of the document and
// the heading of the table are repeated after every page break, and no unit of the sale is
// dropped or reordered: one row per physical battery, with its serial and its term or the
// absence of one.
func Render(doc Document) ([]byte, error) {
	if err := doc.validate(); err != nil {
		return nil, err
	}

	subtotals := make([]string, len(doc.Lines))
	for i, line := range doc.Lines {
		formatted, err := formatMoney(line.Subtotal)
		if err != nil {
			return nil, invalid("línea %d: subtotal: %v", i+1, err)
		}
		subtotals[i] = formatted
	}
	total, err := formatMoney(doc.Total)
	if err != nil {
		return nil, invalid("total: %v", err)
	}
	paymentAmounts := make([]string, len(doc.Payments))
	for i, payment := range doc.Payments {
		formatted, err := formatMoney(payment.Amount)
		if err != nil {
			return nil, invalid("pago %d: monto: %v", i+1, err)
		}
		paymentAmounts[i] = formatted
	}

	pdf := paper.Sheet()
	// Uncompressed on purpose: see the package comment.
	pdf.SetCompression(false)
	translate := pdf.UnicodeTranslatorFromDescriptor("") // "" is cp1252, the core-font code page
	if err := pdf.Error(); err != nil {
		return nil, fmt.Errorf("warranty: code page: %w", err)
	}
	// Every drawn text goes through sanitize first (control characters would corrupt
	// the content stream) and through the cp1252 translator second.
	text := func(value string) string { return translate(paper.Sanitize(value)) }
	fit := func(value string, width float64) string { return paper.FitText(pdf, text, value, width) }

	// S2: the real logo, embedded top right. This paper drew no logo at all before, so the
	// brand arrives with the paper of the models.
	if err := paper.RegisterLogo(pdf); err != nil {
		return nil, fmt.Errorf("warranty: %w", err)
	}

	pdf.SetMargins(marginLeft, marginTop, marginRight)
	pdf.SetAutoPageBreak(true, marginBottom)
	pdf.SetTitle(text("Garantía "+doc.WarrantyNumber), false)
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

	pdf.SetHeaderFunc(func() {
		// S2: the logo of the brand, top right and flush with the margin.
		paper.DrawLogo(pdf, 8)

		pdf.SetXY(marginLeft, 12)
		pdf.SetTextColor(paper.RedR, paper.RedG, paper.RedB)
		pdf.SetFont("Arial", "B", 15)
		pdf.CellFormat(brandWidth, 9, text("GARANTÍA"), "", 1, "L", false, 0, "")
		pdf.SetTextColor(0, 0, 0)
		pdf.SetFont("Arial", "", 10)
		pdf.CellFormat(contentWidth, lineHeight, fit("Sucursal: "+doc.BranchName, contentWidth), "", 1, "L", false, 0, "")
		pdf.CellFormat(contentWidth, lineHeight, fit("Garantía N° "+doc.WarrantyNumber, contentWidth), "", 1, "L", false, 0, "")
		pdf.CellFormat(contentWidth, lineHeight, text("Fecha y hora: "+doc.IssuedAt.Format(dateLayout)), "", 1, "L", false, 0, "")
		pdf.SetDrawColor(paper.RedR, paper.RedG, paper.RedB)
		pdf.SetLineWidth(0.4)
		rule := pdf.GetY() + 1
		pdf.Line(marginLeft, rule, marginLeft+contentWidth, rule)
		pdf.SetDrawColor(0, 0, 0)
		pdf.SetLineWidth(0.2)
	})

	pdf.SetFooterFunc(func() {
		pdf.SetY(-14)
		pdf.SetTextColor(paper.MutedR, paper.MutedG, paper.MutedB)
		pdf.SetFont("Arial", "I", 8)
		pdf.CellFormat(contentWidth, 5, text("Garantía "+doc.WarrantyNumber), "", 0, "L", false, 0, "")
		pdf.CellFormat(0, 5, text(fmt.Sprintf("Página %d de {nb}", pdf.PageNo())), "", 0, "R", false, 0, "")
		pdf.SetTextColor(0, 0, 0)
	})

	// drawTableHead draws the heading of the table: the red band of the paper (S3), with its
	// titles in white and its seven columns adding up to the usable band (S1).
	drawTableHead := func() {
		pdf.SetFont("Arial", "B", 8)
		paper.TableHead(pdf, translatedColumns(text))
	}
	// drawProductRow prints one sold piece of an other product in the same grid: it has no
	// battery column at all, so the cells that hold the battery identity hold its own name and
	// detail, and the warranty term is drawn empty because the sale never promised one.
	drawProductRow := func(shaded bool, name, detail, amount string) {
		y := pdf.GetY()
		if shaded {
			paper.RowFill(pdf, marginLeft, y, contentWidth, tableRowHeight)
		}
		nameWidth := columns[0].WidthMM + columns[1].WidthMM
		detailWidth := columns[2].WidthMM + columns[3].WidthMM + columns[4].WidthMM
		pdf.SetX(marginLeft)
		pdf.CellFormat(nameWidth, tableRowHeight, fit(name, nameWidth-2), "B", 0, "L", false, 0, "")
		pdf.CellFormat(detailWidth, tableRowHeight, fit(detail, detailWidth-2), "B", 0, "L", false, 0, "")
		pdf.CellFormat(columns[5].WidthMM, tableRowHeight, "", "B", 0, "C", false, 0, "")
		pdf.CellFormat(columns[6].WidthMM, tableRowHeight, amount, "B", 1, "R", false, 0, "")
	}

	// newPage starts one page: the header function already ran, the table heading is
	// redrawn so the rows of every page stay readable on their own.
	newPage := func() {
		pdf.AddPage()
		pdf.SetY(marginTop)
		drawTableHead()
	}

	pdf.AddPage()
	pdf.SetY(marginTop)

	pdf.SetFont("Arial", "", 10)
	name := doc.Customer.Name
	if strings.TrimSpace(name) == "" {
		name = "Consumidor final"
	}
	for _, row := range []string{
		customerField("Cliente: ", name),
		customerField("Teléfono: ", doc.Customer.Phone),
		customerField("Documento: ", doc.Customer.Document),
	} {
		pdf.CellFormat(contentWidth, lineHeight, fit(row, contentWidth), "", 1, "L", false, 0, "")
	}
	pdf.SetY(pdf.GetY() + 2)
	drawTableHead()

	for i, line := range doc.Lines {
		if pdf.GetY()+tableRowHeight > pageHeightMM-marginBottom {
			newPage()
		}
		pdf.SetFont("Arial", "", 8)
		// S3: the alternate rows of the table carry the pale fill of the paper, starting with
		// the first one, as the model's table does.
		shaded := i%2 == 0
		if line.Kind == ProductLine {
			drawProductRow(shaded, line.Name, line.Detail, subtotals[i])
			continue
		}
		y := pdf.GetY()
		if shaded {
			paper.RowFill(pdf, marginLeft, y, contentWidth, tableRowHeight)
		}
		pdf.SetX(marginLeft)
		cells := []string{
			line.Brand,
			line.Model,
			line.Capacity,
			line.Polarity,
			line.SerialNumber,
			lineTerm(line.WarrantyMonths),
			subtotals[i],
		}
		for c, col := range columns {
			last := 0
			if c == len(columns)-1 {
				last = 1
			}
			pdf.CellFormat(col.WidthMM, tableRowHeight, fit(cells[c], col.WidthMM-2), "B", last,
				col.Align, false, 0, "")
		}
	}

	// The payments block and the total are one unit: how the sale was paid is never
	// separated from the total by a page break, and no payment row is ever lost. The total is
	// the one figure the certificate closes on, drawn on the red row of the paper (S3).
	paymentsHeight := 2 + lineHeight + float64(len(doc.Payments))*lineHeight + totalGap + paper.TotalsRowMM
	if pdf.GetY()+paymentsHeight > pageHeightMM-marginBottom {
		newPage()
	}
	pdf.SetY(pdf.GetY() + 2)
	pdf.SetFont("Arial", "B", 10)
	pdf.CellFormat(contentWidth, lineHeight, text("Formas de pago"), "", 1, "L", false, 0, "")
	pdf.SetFont("Arial", "", 10)
	for i, payment := range doc.Payments {
		pdf.SetX(marginLeft)
		pdf.CellFormat(contentWidth-paymentAmountWidth, lineHeight, fit(paymentLabel(payment.Method), contentWidth-paymentAmountWidth-2), "", 0, "L", false, 0, "")
		pdf.CellFormat(paymentAmountWidth, lineHeight, paymentAmounts[i], "", 1, "R", false, 0, "")
	}
	// The single line of the certificate, word for word as it always read, now on the red row
	// of the paper: the label keeps the total in one drawn string.
	pdf.SetY(pdf.GetY() + totalGap)
	pdf.SetFont("Arial", "B", 9)
	paper.Totals(pdf, []paper.Row{{
		Label:    fit("Total: "+total, paper.TotalsWidthMM-2),
		Emphasis: true,
	}})

	var buf bytes.Buffer
	if err := pdf.Output(&buf); err != nil {
		return nil, fmt.Errorf("warranty: write document: %w", err)
	}
	return buf.Bytes(), nil
}

// validate rejects a document whose stored values cannot be rendered faithfully.
func (doc Document) validate() error {
	if number := strings.TrimSpace(doc.WarrantyNumber); number == "" || len(number) > maxWarrantyNumberLen {
		return invalid("número de garantía vacío o demasiado largo")
	}
	if strings.TrimSpace(doc.BranchName) == "" {
		return invalid("sucursal vacía")
	}
	if doc.IssuedAt.IsZero() {
		return invalid("fecha de emisión vacía")
	}
	if err := doc.validatePayments(); err != nil {
		return err
	}
	if len(doc.Lines) == 0 {
		return invalid("la garantía no tiene líneas")
	}
	if _, err := parseCents(doc.Total); err != nil {
		return invalid("total: %v", err)
	}
	for i, line := range doc.Lines {
		if _, err := parseCents(line.Subtotal); err != nil {
			return invalid("unidad %d: subtotal: %v", i+1, err)
		}
		switch line.Kind {
		case "", BatteryLine:
			// The serial identifies the battery the client left with, so a row without one
			// cannot be printed: the document would not say which battery it covers.
			serial := strings.TrimSpace(line.SerialNumber)
			if serial == "" || len([]rune(serial)) > maxSerialLength {
				return invalid("unidad %d: número de serie vacío o demasiado largo", i+1)
			}
			// There is no zero months: a unit without warranty carries no term at all and is
			// printed as such, so a term outside 1..120 is a document this renderer refuses.
			if line.WarrantyMonths != nil &&
				(*line.WarrantyMonths < minWarrantyMonths || *line.WarrantyMonths > maxWarrantyMonths) {
				return invalid("unidad %d: plazo %d fuera de rango", i+1, *line.WarrantyMonths)
			}
		case ProductLine:
			// A product row states its own identity and nothing of the battery: it is counted,
			// so it has no serial and no term, and a row that invented either would print a
			// promise the sale never made.
			if strings.TrimSpace(line.Name) == "" || strings.TrimSpace(line.Detail) == "" {
				return invalid("producto %d: nombre o detalle vacío", i+1)
			}
			if line.SerialNumber != "" {
				return invalid("producto %d: un producto no lleva número de serie", i+1)
			}
			if line.WarrantyMonths != nil {
				return invalid("producto %d: un producto no declara plazo", i+1)
			}
		default:
			return invalid("unidad %d: tipo de línea desconocido %q", i+1, line.Kind)
		}
	}
	return nil
}

// validatePayments rejects a payment list that cannot be rendered faithfully: a sale
// always has at least one payment, each method appears once, and every amount is a
// canonical amount greater than zero. The sum of the payments is deliberately not
// checked here: the base enforces it, and the renderer prints, it does not audit.
func (doc Document) validatePayments() error {
	if len(doc.Payments) == 0 {
		return invalid("la garantía no tiene formas de pago")
	}
	if len(doc.Payments) > maxPayments {
		return invalid("%d formas de pago, máximo %d", len(doc.Payments), maxPayments)
	}
	seen := make(map[string]struct{}, len(doc.Payments))
	for i, payment := range doc.Payments {
		method := strings.TrimSpace(payment.Method)
		if method == "" {
			return invalid("pago %d: forma de pago vacía", i+1)
		}
		if _, repeated := seen[method]; repeated {
			return invalid("pago %d: forma de pago %q repetida", i+1, method)
		}
		seen[method] = struct{}{}
		cents, err := parseCents(payment.Amount)
		if err != nil {
			return invalid("pago %d: monto: %v", i+1, err)
		}
		if cents <= 0 {
			return invalid("pago %d: el monto %q debe ser mayor que cero", i+1, string(payment.Amount))
		}
	}
	return nil
}

func invalid(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrInvalidDocument, fmt.Sprintf(format, args...))
}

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

// formatMoney renders one canonical amount in the presentation format of the product,
// e.g. "85000.00" becomes "Bs 85.000,00".
func formatMoney(amount Money) (string, error) {
	cents, err := parseCents(amount)
	if err != nil {
		return "", err
	}
	return "Bs " + formatCents(cents), nil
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

// lineTerm names the term of one unit the way the counter promises it: the stated months or
// the explicit absence of warranty. There is no zero months to print.
func lineTerm(months *int) string {
	if months == nil {
		return "Sin garantía"
	}
	return strconv.Itoa(*months) + " meses"
}

// customerField joins a label and its value. An empty value leaves the label alone, so
// a missing phone or document renders as nothing at all instead of a zero.
func customerField(label, value string) string {
	value = paper.Sanitize(value)
	if value == "" {
		return strings.TrimRight(label, " ")
	}
	return label + value
}

// paymentLabel turns the persisted payment method into a readable label. An unknown
// code is rendered as persisted instead of being dropped or replaced.
func paymentLabel(method string) string {
	code := strings.TrimSpace(method)
	if label, ok := paymentLabels[code]; ok {
		return label
	}
	return code
}
