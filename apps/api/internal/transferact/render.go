package transferact

import (
	"bytes"
	"fmt"
	"strings"

	"github.com/go-pdf/fpdf"
)

// Render draws one dispatch act and returns the PDF bytes: the paper of T3, A4 portrait, with the
// header and the stamp band repeated after every page break, the table heading redrawn on every
// page, "Página X de Y" on every sheet and no row split across pages (S11).
//
// The bytes are a function of the document alone (S13): compression is off, the catalog order is
// fixed, and the creation and modification dates are the dispatch instant instead of the clock.
func Render(doc Document) ([]byte, error) {
	if err := doc.validate(); err != nil {
		return nil, err
	}

	pdf := fpdf.New("P", "mm", "A4", "")
	// Uncompressed on purpose: an act is small and a readable content stream is what the tests of
	// this package assert on.
	pdf.SetCompression(false)
	translate := pdf.UnicodeTranslatorFromDescriptor("") // "" is cp1252, the core-font code page
	if err := pdf.Error(); err != nil {
		return nil, fmt.Errorf("transferact: code page: %w", err)
	}
	// Every drawn text goes through sanitize first (a raw control byte would break the content
	// stream) and through the cp1252 translator second.
	text := func(value string) string { return translate(sanitize(value)) }
	fit := func(value string, width float64) string { return fitText(pdf, text, value, width) }

	pdf.SetMargins(marginLeft, marginTop, marginRight)
	pdf.SetAutoPageBreak(true, marginBottom)
	pdf.SetTitle(text("Acta de despacho "+doc.Reference), false)
	pdf.SetAuthor(text(doc.BusinessName), false)
	pdf.SetCreator(text(doc.BusinessName), false)
	// The dates of the PDF come from the document, so identical input renders identical bytes.
	pdf.SetCreationDate(doc.DispatchedAt)
	pdf.SetModificationDate(doc.DispatchedAt)
	// fpdf walks its font and resource catalogs as Go maps, whose iteration order is randomized.
	// Sorting them keeps the bytes of two equal documents identical.
	pdf.SetCatalogSort(true)
	pdf.AliasNbPages("{nb}")

	// The header and the stamp band are drawn on every page, so a loose sheet always says which
	// transfer it belongs to and what it is.
	pdf.SetHeaderFunc(func() { drawHeader(pdf, text, fit, doc) })
	pdf.SetFooterFunc(func() { drawPageCounter(pdf, text, fit, doc) })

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

	// newPage starts one page: the header function already drew the header and the stamp band,
	// and the table heading is redrawn so the rows of every page stay readable.
	newPage := func() {
		pdf.AddPage()
		pdf.SetY(marginTop)
		drawTableHead()
	}

	pdf.AddPage()
	pdf.SetY(marginTop)
	drawFacts(pdf, text, fit, doc)
	drawDispatcher(pdf, text, fit, doc)

	pdf.SetY(pdf.GetY() + 2)
	pdf.SetFont("Arial", "B", 8)
	pdf.SetTextColor(mutedRed, mutedGreen, mutedBlue)
	pdf.CellFormat(contentWidth, lineHeight, text("Mercadería despachada"), "", 1, "L", false, 0, "")
	pdf.SetTextColor(0, 0, 0)
	drawTableHead()

	for _, line := range doc.Lines {
		if pdf.GetY()+tableRowHeight > pageHeightMM-marginBottom {
			newPage()
		}
		drawRow(pdf, text, fit, line)
	}

	// The closing blocks follow the last row: the two totals, the box that is filled by hand and
	// the notes with the two signatures. They are reserved before anything is written there, so
	// neither is split by a page break and the paper never ends on a bare figure.
	pdf.SetFont("Arial", "", noteFontSize)
	footer := footerHeight(pdf, text, doc)
	closing := 3 + totalBlockHeight + 4 + observationHeight + footer
	if pdf.GetY()+closing > pageHeightMM-marginBottom {
		// The closing block moves to a page that lists no rows, so the table heading is not drawn
		// over an empty table: the header and the stamp band still identify the sheet.
		pdf.AddPage()
		pdf.SetY(marginTop)
	}
	drawTotal(pdf, text, fit, doc)

	// The box that is filled by hand follows the totals at its fixed height, and the notes and the
	// two signatures are pinned to the foot of the sheet, so the empty space of a short act lives
	// between the box and them. The reservation above guarantees the box ends before the notes, so
	// neither block is split by a page break and the paper never ends on a bare figure.
	boxY := pdf.GetY() + 4
	drawObservations(pdf, text, boxY, observationHeight)
	drawFooter(pdf, text, doc, pageHeightMM-marginBottom-footer)

	var buf bytes.Buffer
	if err := pdf.Output(&buf); err != nil {
		return nil, fmt.Errorf("transferact: write document: %w", err)
	}
	return buf.Bytes(), nil
}

// validate rejects a document whose values cannot be printed faithfully. A dispatch act states
// what left and who dispatched it, so a blank fact is a refusal and never an empty field.
func (doc Document) validate() error {
	if strings.TrimSpace(doc.Reference) == "" {
		return invalid("referencia vacía")
	}
	if strings.TrimSpace(doc.BusinessName) == "" {
		return invalid("nombre del negocio vacío")
	}
	if strings.TrimSpace(doc.OriginName) == "" {
		return invalid("falta la sucursal que entrega")
	}
	if strings.TrimSpace(doc.DestinationName) == "" {
		return invalid("falta la sucursal que recibe")
	}
	if doc.DispatchedAt.IsZero() {
		return invalid("falta la hora del despacho")
	}
	// S3: the act is backed by who dispatched and from where, so it never prints a blank signer.
	if strings.TrimSpace(doc.DispatcherName) == "" || strings.TrimSpace(doc.DispatcherLocation) == "" {
		return invalidWith(ErrNoDispatcher, "el acta no tiene persona o sucursal que despachó")
	}
	switch doc.Kind {
	case RequestStockKind, SendToWarehouseKind, DirectShipmentKind:
	default:
		return invalid("tipo de transferencia desconocido %q", string(doc.Kind))
	}
	if len(doc.Lines) == 0 {
		return invalid("el acta no tiene líneas")
	}
	if len(doc.Lines) > MaxLines {
		return invalid("%d líneas, máximo %d", len(doc.Lines), MaxLines)
	}
	if doc.Totals.Lines != len(doc.Lines) {
		return invalid("el acta declara %d líneas y lista %d", doc.Totals.Lines, len(doc.Lines))
	}
	var units int64
	for i, line := range doc.Lines {
		if strings.TrimSpace(line.ProductName) == "" {
			return invalid("línea %d: producto vacío", i+1)
		}
		if line.Quantity < 1 {
			return invalid("línea %d: cantidad %d menor que 1", i+1, line.Quantity)
		}
		switch line.Kind {
		case BatteryLine, OtherLine:
		default:
			return invalid("línea %d: tipo de producto desconocido %q", i+1, string(line.Kind))
		}
		if line.Quantity > maxInt64-units {
			return invalid("línea %d: las unidades no caben en un total", i+1)
		}
		units += line.Quantity
	}
	if doc.Totals.Units != units {
		return invalid("el acta declara %d unidades y sus líneas suman %d", doc.Totals.Units, units)
	}
	return nil
}

// sanitize removes the characters that would corrupt the PDF content stream: control characters
// are dropped and the whitespace controls become ordinary spaces. Invalid UTF-8 stays as the
// replacement rune and is translated to a plain glyph later.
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

// fitText truncates a value to the width of its cell, so a long product name or a long branch
// cannot spill over a neighbouring column. Widths are measured on the translated cp1252 bytes,
// which is what the core font actually draws.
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
