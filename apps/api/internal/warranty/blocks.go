package warranty

import (
	"github.com/go-pdf/fpdf"

	"luson/api/internal/paper"
)

// The three fixed copy blocks of the certificate (S6). They are legal copy of the product, drawn
// verbatim from the paper model: the nine-cause legend in its two columns of four causes and five,
// the twelve-row monthly control table and the note that closes the sheet. Nothing here is
// generated, measured from data or corrected: a cause, a heading and the note are the words the
// model states, accents and spellings included, which is why "bateria" stays without its accent in
// two of the causes.
//
// The three blocks are one unit of the sheet: the legend, its control table and the note are never
// split by a page break and never repeated, so they open a fresh page together when they do not fit
// under the total.

const (
	// legendHeading heads the two columns of causes.
	legendHeading = "ESTA GARANTÍA SERÁ NULA POR:"
	// controlHeading heads the monthly control table, and controlRows is the number of empty rows
	// a full year of maintenance needs.
	controlHeading = "CONTROL MENSUAL DE MANTENIMIENTOS"
	controlRows    = 12
	// footerNote closes the sheet.
	footerNote = "NOTA: El mantenimiento o reclamo, se atenderá únicamente con este certificado"
)

// legendCauses is the copy of the legend in the two columns of the model: four causes on the left
// and five on the right. The copy is frozen as the model states it, so a typo of the model is kept
// instead of being corrected here.
var legendCauses = [2][]string{
	{
		"Fallas en el sistema eléctrico del vehículo",
		"Sobre carga del alternador, mayor a 14.5V",
		"Falta de carga del alternador, menor a 13.5V",
		"Instalar una batería de menor capacidad al que exige el fabricante del vehículo",
	},
	{
		"Falta de mantenimiento de la batería",
		"Dejar el vehículo parado por meses provocando la sulfatación",
		"Mala instalación de la bateria",
		"Daños físicos o manipulación indebida",
		"Realizar mantenimiento en otros talleres de bateria",
	},
}

// controlColumns is the grid of the maintenance control sheet: its widths add up to the usable band
// of the Carta page exactly, like the sale table above it, and every row of the grid is empty
// because a person fills it by hand after the paper is printed.
var controlColumns = []paper.Column{
	{WidthMM: 18, Title: "Fecha", Align: "L"},
	{WidthMM: 26, Title: "Alternador", Align: "L"},
	{WidthMM: 22, Title: "Arranque", Align: "L"},
	{WidthMM: 22, Title: "Densidad", Align: "L"},
	{WidthMM: 47.1, Title: "Observaciones", Align: "L"},
	{WidthMM: 30, Title: "Sello / Firma", Align: "C"},
}

// The geometry of the three blocks. The legend is set in the small italic of a note, wrapped by the
// renderer so no cause of the model is ever clipped, and the control grid is ruled by its own
// drawn lines, not by cell borders: no fill of the palette is painted here, because S3 gives the
// red of the sheet to the heading of the sold table and to the row the document closes on, and to
// those two only.
const (
	causeFontSize     = 7.0
	causeLineHeight   = 3.4
	legendTitleHeight = 4.6
	// blockGap separates one block from the one before it.
	blockGap = 4.0
	// controlTitleHeight is the line the control heading is drawn on, and controlRowHeight the
	// height of one empty row of its grid.
	controlTitleHeight = 5.0
	controlRowHeight   = 6.0
	// noteLineHeight is the height of the closing note.
	noteLineHeight = 4.0
)

// legendLines is the number of lines the taller column of the legend occupies once its causes are
// wrapped to the width of a column: the two columns are drawn side by side, so the block is as tall
// as the longest of them.
func legendLines(pdf *fpdf.Fpdf, text func(string) string) int {
	width := contentWidth/2 - 1
	pdf.SetFont("Arial", "I", causeFontSize)
	lines := 0
	for _, column := range legendCauses {
		count := 0
		for _, cause := range column {
			count += len(pdf.SplitLines([]byte(text(cause)), width))
		}
		if count > lines {
			lines = count
		}
	}
	return lines
}

// closingHeight is the height the three blocks occupy from the first gap to the last line of the
// note, measured at the current font of the sheet. It is reserved before anything is written, so
// the blocks are never split by a page break and never left half drawn at the foot of a sheet.
func closingHeight(pdf *fpdf.Fpdf, text func(string) string) float64 {
	height := blockGap + legendTitleHeight + float64(legendLines(pdf, text))*causeLineHeight
	height += blockGap + controlTitleHeight + paper.HeadHeightMM + controlRows*controlRowHeight
	height += blockGap + noteLineHeight
	return height
}

// drawClosingBlocks draws the legend, the control table and the note from the current position: the
// three blocks of S6, in the order the model states them. The caller has already reserved
// closingHeight, so this function never crosses a page break.
func drawClosingBlocks(pdf *fpdf.Fpdf, text func(string) string) {
	pdf.SetTextColor(0, 0, 0)

	// The legend: its heading over the two columns, then the causes of the model side by side. Each
	// column flows down from the same top line at its own left edge, and a cause that does not fit
	// the width of its column is wrapped there instead of clipped: the copy of the model is legal
	// text, so no word of it is ever dropped.
	pdf.SetY(pdf.GetY() + blockGap)
	pdf.SetFont("Arial", "B", 8)
	pdf.CellFormat(contentWidth, legendTitleHeight, text(legendHeading), "", 1, "C", false, 0, "")
	top := pdf.GetY()
	pdf.SetFont("Arial", "I", causeFontSize)
	width := contentWidth/2 - 1
	for i, causes := range legendCauses {
		x := marginLeft + float64(i)*contentWidth/2
		y := top
		for _, cause := range causes {
			for _, line := range pdf.SplitLines([]byte(text(cause)), width) {
				pdf.SetXY(x, y)
				pdf.CellFormat(width, causeLineHeight, string(line), "", 1, "L", false, 0, "")
				y += causeLineHeight
			}
		}
	}
	pdf.SetXY(marginLeft, top+float64(legendLines(pdf, text))*causeLineHeight)

	// The control table: its heading, the six titles of the model and twelve empty ruled rows for
	// the twelve months a year of maintenance has. The grid is ruled with its own lines instead of
	// cell borders, so every row of the sheet is one line across the usable band and a hand can
	// write on it: the palette of S3 gives the red of the sheet to the sold table and to the total.
	pdf.SetY(pdf.GetY() + blockGap)
	pdf.SetFont("Arial", "B", 8)
	pdf.CellFormat(contentWidth, controlTitleHeight, text(controlHeading), "", 1, "C", false, 0, "")
	gridTop := pdf.GetY()
	headBottom := gridTop + paper.HeadHeightMM
	gridBottom := headBottom + controlRows*controlRowHeight

	pdf.SetDrawColor(0, 0, 0)
	pdf.SetLineWidth(0.2)
	// The top of the grid heads it, then the twelve rows, then the line that closes the last one.
	pdf.Line(marginLeft, gridTop, marginLeft+contentWidth, gridTop)
	for row := 0; row <= controlRows; row++ {
		y := headBottom + float64(row)*controlRowHeight
		pdf.Line(marginLeft, y, marginLeft+contentWidth, y)
	}
	x := marginLeft
	for _, column := range controlColumns {
		pdf.Line(x, gridTop, x, gridBottom)
		x += column.WidthMM
	}
	pdf.Line(x, gridTop, x, gridBottom)

	pdf.SetXY(marginLeft, gridTop)
	for i, column := range translatedColumnsOf(text, controlColumns) {
		pdf.CellFormat(column.WidthMM, paper.HeadHeightMM, column.Title, "",
			lastCell(i, controlColumns), column.Align, false, 0, "")
	}
	pdf.SetXY(marginLeft, gridBottom)

	// The note that closes the certificate.
	pdf.SetY(pdf.GetY() + blockGap)
	pdf.SetFont("Arial", "I", 8)
	pdf.CellFormat(contentWidth, noteLineHeight, text(footerNote), "", 1, "C", false, 0, "")
}
