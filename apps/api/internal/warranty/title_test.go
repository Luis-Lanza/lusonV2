package warranty_test

import (
	"math"
	"regexp"
	"strings"
	"testing"

	"luson/api/internal/paper"
)

// This file pins the title and the header of the certificate (S6): the paper of the models titles
// itself "CERTIFICADO DE GARANTÍA", not the bare "GARANTÍA" of the A4 sheet it replaces, it states
// the expiry in the per-row Vence cell instead of a single Vencimiento line of the header, and the
// longer title still fits the header band beside the logo without wrapping.
//
// The bare word is not forbidden everywhere: the footer still says "Garantía <number>", the legend
// says "ESTA GARANTÍA SERÁ NULA POR:" and a unit sold without warranty says "Sin garantía". What the
// header must not draw any more is the bare title itself, so that is what is asserted.

const (
	// certificateTitle is the title of S6, word for word.
	certificateTitle = "CERTIFICADO DE GARANTÍA"
	// formerTitle is the title of the A4 sheet this Carta certificate replaces.
	formerTitle = "GARANTÍA"
)

// titleDrawing matches the title the way the header draws it: the size of the font the page states
// for it, the fill of the paper it is painted with and the point it is placed at. The title is drawn
// in a cell of its own right after the header sets that font, so fpdf states the size in a Tf
// operator of its own and the layout below measures the string that was actually drawn instead of
// one the test assumes.
func titleDrawing(title string) *regexp.Regexp {
	return regexp.MustCompile(`BT /F\w+ ([0-9.]+) Tf ET\s*q [0-9.]+ [0-9.]+ [0-9.]+ rg ` +
		`BT ([0-9.]+) ([0-9.]+) Td \(` + regexp.QuoteMeta(title) + `\)Tj ET Q`)
}

// titleAdvancePT is the advance width in points of one drawn string, measured on the metrics of the
// sheet itself: the core font the certificate draws its title with (Arial Bold) at the size the page
// states for it. The width a test asserts is therefore a measurement, not an estimate.
func titleAdvancePT(t *testing.T, value string, size float64) float64 {
	t.Helper()
	pdf := paper.Sheet()
	translate := pdf.UnicodeTranslatorFromDescriptor("")
	pdf.SetFont("Arial", "B", size)
	if err := pdf.Error(); err != nil {
		t.Fatalf("measure the drawn title: %v", err)
	}
	return pdf.GetStringWidth(translate(value)) * 72 / 25.4
}

// TestRenderDrawsTheCertificateTitle pins S6 on the header: the certificate titles itself
// "CERTIFICADO DE GARANTÍA", it no longer draws the bare title of the sheet it replaces, and the
// longer title fits the header band beside the logo on every page.
func TestRenderDrawsTheCertificateTitle(t *testing.T) {
	data := renderOK(t, smallDocument())
	stream := sheetContent(t, data)
	dumpPDF(t, data)

	// The title of the model, drawn once as one string: a title that wrapped would reach the sheet as
	// two strings and the full one would not be there at all.
	if got := strings.Count(stream, "("+certificateTitle+")Tj"); got != 1 {
		t.Fatalf("the certificate draws the title %q %d times, want exactly once", certificateTitle, got)
	}
	// The bare title of the sheet this paper replaces is gone. Only the bare title is forbidden: the
	// word stays where the copy of the model states it.
	for _, drawn := range betweenBrackets(stream) {
		if drawn == formerTitle {
			t.Fatalf("the certificate still draws the bare title %q", formerTitle)
		}
	}
	for _, want := range []string{"Garantía 2-000007", "ESTA GARANTÍA SERÁ NULA POR:"} {
		if !strings.Contains(stream, "("+want+")Tj") {
			t.Fatalf("the certificate lost the drawn string %q", want)
		}
	}

	// S6: the header states no Vencimiento line, because the term is per unit. The expiry is the
	// Vence cell of the row, and it is drawn there.
	if strings.Contains(stream, "Vencimiento") {
		t.Fatal("the header still states a single Vencimiento line")
	}
	for _, want := range []string{"Vence", "Plazo", "04-11-2027"} {
		if !strings.Contains(stream, "("+want+")Tj") {
			t.Fatalf("the certificate does not draw the per-row expiry %q", want)
		}
	}

	// The layout: the title is drawn in the red of the paper from the content margin, it ends before
	// the logo that heads the same row, and it ends inside the 72..540 pt usable band.
	title := titleDrawing(certificateTitle).FindStringSubmatch(stream)
	if title == nil {
		t.Fatalf("the header does not draw the title %q in the red of the paper", certificateTitle)
	}
	size := sheetNumber(t, title[1])
	x := sheetNumber(t, title[2])
	width := titleAdvancePT(t, certificateTitle, size)
	logoLeft := (paper.MarginMM + paper.ContentWidthMM - paper.LogoWidthMM) * 72 / 25.4
	if x < 72 {
		t.Fatalf("the title starts at %.2f pt, left of the 72 pt content margin", x)
	}
	if end := x + width; end > 540 {
		t.Fatalf("the title ends at %.2f pt, past the 540 pt right edge of the band", end)
	}
	if end := x + width; end > logoLeft {
		t.Fatalf("the title ends at %.2f pt and collides with the logo that starts at %.2f pt",
			end, logoLeft)
	}
	// The measured geometry, pinned so a change of the title, of its size or of the band is noticed
	// instead of silently drawn: Arial Bold 15 pt draws "CERTIFICADO DE GARANTÍA" 210.83 pt wide, the
	// cell places it at 74.83 pt (the 72 pt margin plus the 1 mm cell margin), so it ends at 285.66 pt
	// -- 149.31 pt of air before the logo starts at 434.97 pt, and inside the header band that runs
	// from the margin to 423.71 pt (124.06 mm: the sheet minus the logo and its 4 mm of air).
	const (
		titleStartPT = 74.83
		titleEndPT   = 285.66
	)
	if math.Abs(x-titleStartPT) > 0.05 {
		t.Fatalf("the title starts at %.2f pt, want the measured %.2f", x, titleStartPT)
	}
	if math.Abs(x+width-titleEndPT) > 0.1 {
		t.Fatalf("the title ends at %.2f pt, want the measured %.2f: re-measure the layout",
			x+width, titleEndPT)
	}
}

// TestRenderDrawsTheCertificateTitleOnEveryPage pins that the title is header furniture, like the
// branch and the warranty number: a loose sheet of a long sale still says what it is, and the title
// fits beside the logo on every one of them, not only on the first sheet.
func TestRenderDrawsTheCertificateTitleOnEveryPage(t *testing.T) {
	pages := sheetPages(t, renderOK(t, linesDocument(40)))
	if len(pages) < 2 {
		t.Fatalf("the fixture rendered on %d page(s), want more than one", len(pages))
	}
	drawing := titleDrawing(certificateTitle)
	logoLeft := (paper.MarginMM + paper.ContentWidthMM - paper.LogoWidthMM) * 72 / 25.4
	for i, page := range pages {
		matches := drawing.FindAllStringSubmatch(page, -1)
		if len(matches) != 1 {
			t.Fatalf("page %d draws the title %d times, want exactly one", i+1, len(matches))
		}
		size := sheetNumber(t, matches[0][1])
		x := sheetNumber(t, matches[0][2])
		if end := x + titleAdvancePT(t, certificateTitle, size); end > logoLeft {
			t.Fatalf("page %d draws the title up to %.2f pt, colliding with the logo that starts at %.2f pt",
				i+1, end, logoLeft)
		}
	}
}
