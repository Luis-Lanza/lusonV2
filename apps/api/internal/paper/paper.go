// Package paper is the shared geometry and drawing of the four printable documents of the
// product: the quote, the dispatch act, the warranty certificate and the loan receipt.
//
// It owns the paper itself and nothing else: the page of the reference models (Carta, 612×792
// pt, with a 72 pt content margin), the palette of that paper, the band that heads a table,
// the fill of the alternating rows, the block that closes a document on its total, the logo,
// and the two text helpers every renderer needs. It carries no business rule and no field of
// any document: each renderer decides what it says, this package decides only where and in
// which colour it is said.
//
// A renderer starts its page with Sheet() and reaches every measurement through the constants
// below, so no sheet can drift to another page size or another margin on its own.
package paper

import (
	_ "embed"
	"fmt"
	"strings"

	"github.com/go-pdf/fpdf"
)

// The page of the reference models (S1): Carta, 612×792 pt, with a 72 pt content margin on
// each side. The millimetre constants are the page in millimetres, so the page box and every
// drawn coordinate come from the same numbers.
const (
	// WidthMM is the width of the sheet: 215.9 mm, the 612 pt of Carta.
	WidthMM = 215.9
	// HeightMM is the height of the sheet: 279.4 mm, the 792 pt of Carta.
	HeightMM = 279.4
	// MarginMM is the content margin: 25.4 mm, the 72 pt of the models.
	MarginMM = 25.4
	// ContentWidthMM is the usable band between the two margins, 165.1 mm (468 pt). It is the
	// width every table, band and closing block is measured against.
	ContentWidthMM = WidthMM - 2*MarginMM
)

// The palette of the paper (S3): the red of the models for what closes a table and a document,
// the grey of the alternating rows and black for the body text. White is the text of a red
// band.
const (
	// RedR, RedG, RedB are #C00000, the band and the closing row of the models.
	RedR, RedG, RedB = 0xC0, 0x00, 0x00
	// RowR, RowG, RowB are #F2F2F2, the fill of an alternate table row.
	RowR, RowG, RowB = 0xF2, 0xF2, 0xF2
	// WhiteR, WhiteG, WhiteB are the text of a band: the paper never darkens a title.
	WhiteR, WhiteG, WhiteB = 0xFF, 0xFF, 0xFF
	// MutedR, MutedG, MutedB are the grey of a label and a note, restated from the screens.
	MutedR, MutedG, MutedB = 0x6B, 0x62, 0x67
)

// The table of the models (S3): a heading band of 14 pt in the red of the sheet, and the
// block that closes a document, 226 pt wide and flush with the right margin.
const (
	// HeadHeightMM is the height of the heading band: 4.94 mm, the 14 pt of the models.
	HeadHeightMM = 14 * 25.4 / 72
	// TotalsWidthMM is the width of the closing block: 79.7 mm, the 226 pt of the models.
	TotalsWidthMM = 226 * 25.4 / 72
	// TotalsRowMM is the height of one row of the closing block.
	TotalsRowMM = 5.4
)

// The logo (S2). The icon ships inside the binary: the Docker build copies only the Go trees,
// so the reference folder is not there at runtime.
const (
	// LogoName is the resource name the logo is registered under.
	LogoName = "logo.png"
	// LogoWidthPx and LogoHeightPx are the pixel size of the icon, in its own aspect.
	LogoWidthPx  = 1616
	LogoHeightPx = 656
	// LogoWidthMM is the width the logo is drawn at: 37.04 mm, the 105 pt of the models.
	LogoWidthMM = 105 * 25.4 / 72
	// LogoHeightMM follows from the icon's aspect, so the mark is never stretched.
	LogoHeightMM = LogoWidthMM * LogoHeightPx / LogoWidthPx
)

// logo is the embedded icon of the brand.
//
//go:embed logo.png
var logo []byte

// Sheet returns a page of Carta the way every paper of the product is drawn: portrait, in
// millimetres, with the 72 pt content margin of the models already set. It leaves compression
// on and the code page of the core font unregistered, so a renderer decides its own bytes.
func Sheet() *fpdf.Fpdf {
	pdf := fpdf.NewCustom(&fpdf.InitType{
		OrientationStr: "P",
		UnitStr:        "mm",
		Size:           fpdf.SizeType{Wd: WidthMM, Ht: HeightMM},
	})
	pdf.SetMargins(MarginMM, MarginMM, MarginMM)
	return pdf
}

// RegisterLogo embeds the icon in the document under LogoName. It must be called before the
// pages that draw it; drawing without it is a library error, never a blank space.
func RegisterLogo(pdf *fpdf.Fpdf) error {
	if pdf.GetImageInfo(LogoName) != nil {
		return nil
	}
	pdf.RegisterImageOptionsReader(LogoName, fpdf.ImageOptions{ImageType: "png"}, strings.NewReader(string(logo)))
	if err := pdf.Error(); err != nil {
		return fmt.Errorf("paper: logo: %w", err)
	}
	info := pdf.GetImageInfo(LogoName)
	if info == nil {
		return fmt.Errorf("paper: logo: the icon was not registered")
	}
	return nil
}

// DrawLogo places the icon at the top right of the sheet, flush with the right margin: the
// brand is where the models put it. y is the top edge of the logo box, in millimetres.
func DrawLogo(pdf *fpdf.Fpdf, y float64) {
	pdf.ImageOptions(LogoName, MarginMM+ContentWidthMM-LogoWidthMM, y, LogoWidthMM, LogoHeightMM,
		false, fpdf.ImageOptions{ImageType: "png"}, 0, "")
}

// Column is one column of a paper table: its width, its heading and the alignment of its
// cells. The widths of one table add up to ContentWidthMM exactly, so the band never ends
// short of, or past, the usable band.
type Column struct {
	WidthMM float64
	Title   string
	Align   string
}

// TableHead draws the heading band of a table at the current position: one rectangle filled
// with the red of the sheet, the 14 pt of the models tall, with its titles in white. It leaves
// the position under the band, ready for the first row.
func TableHead(pdf *fpdf.Fpdf, cols []Column) {
	x, y := pdf.GetX(), pdf.GetY()
	pdf.SetFillColor(RedR, RedG, RedB)
	pdf.Rect(x, y, width(cols), HeadHeightMM, "F")
	pdf.SetTextColor(WhiteR, WhiteG, WhiteB)
	pdf.SetXY(x, y)
	for i, col := range cols {
		last := 0
		if i == len(cols)-1 {
			last = 1
		}
		pdf.CellFormat(col.WidthMM, HeadHeightMM, col.Title, "", last, align(col.Align), false, 0, "")
	}
	pdf.SetFillColor(0, 0, 0)
	pdf.SetTextColor(0, 0, 0)
	pdf.SetXY(x, y+HeadHeightMM)
}

// RowFill paints the alternate fill of a table row before its cells are drawn. The caller
// decides which rows are shaded: the paper only says how they look.
func RowFill(pdf *fpdf.Fpdf, x, y, widthMM, heightMM float64) {
	pdf.SetFillColor(RowR, RowG, RowB)
	pdf.Rect(x, y, widthMM, heightMM, "F")
	pdf.SetFillColor(0, 0, 0)
}

// Totals closes a document with its figures: the rows of the block stacked from the current
// position, TotalsWidthMM wide and flush with the right margin, each one a label on the left
// and its amount on the right. The emphasised rows -- the figure the document closes on -- are
// filled with the red of the sheet and drawn in white; the others are plain black on the
// sheet. It leaves the position under the block.
func Totals(pdf *fpdf.Fpdf, rows []Row) {
	left := MarginMM + ContentWidthMM - TotalsWidthMM
	labelWidth := TotalsWidthMM * 0.45
	amountWidth := TotalsWidthMM - labelWidth
	y := pdf.GetY()
	for _, row := range rows {
		if row.Emphasis {
			pdf.SetFillColor(RedR, RedG, RedB)
			pdf.Rect(left, y, TotalsWidthMM, TotalsRowMM, "F")
			pdf.SetTextColor(WhiteR, WhiteG, WhiteB)
		} else {
			pdf.SetTextColor(0, 0, 0)
		}
		pdf.SetXY(left, y)
		pdf.CellFormat(labelWidth, TotalsRowMM, row.Label, "", 0, "L", false, 0, "")
		pdf.CellFormat(amountWidth, TotalsRowMM, row.Amount, "", 1, "R", false, 0, "")
		y += TotalsRowMM
	}
	pdf.SetFillColor(0, 0, 0)
	pdf.SetTextColor(0, 0, 0)
	pdf.SetXY(left, y)
}

// Row is one line of the closing block of a document: its label, its amount and whether it is
// the figure the document closes on.
type Row struct {
	Label    string
	Amount   string
	Emphasis bool
}

// Sanitize removes the characters that would corrupt a PDF content stream: control characters
// are dropped and the whitespace controls become ordinary spaces.
func Sanitize(value string) string {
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

// FitText truncates a value to the width of its cell, so a long product name or a long branch
// cannot spill over a neighbouring column. Widths are measured on the translated code page
// bytes, which is what the core font actually draws.
func FitText(pdf *fpdf.Fpdf, text func(string) string, value string, widthMM float64) string {
	if widthMM <= 0 {
		return ""
	}
	runes := []rune(value)
	if pdf.GetStringWidth(text(value)) <= widthMM {
		return text(value)
	}
	for len(runes) > 0 {
		runes = runes[:len(runes)-1]
		if pdf.GetStringWidth(text(string(runes))) <= widthMM {
			return text(string(runes))
		}
	}
	return ""
}

// width is the sum of the columns of one table: the band is as wide as the table it heads.
func width(cols []Column) float64 {
	total := 0.0
	for _, col := range cols {
		total += col.WidthMM
	}
	return total
}

// align keeps the alignment of a column inside what fpdf understands.
func align(value string) string {
	switch strings.ToUpper(value) {
	case "L", "R", "C":
		return strings.ToUpper(value)
	default:
		return "L"
	}
}
