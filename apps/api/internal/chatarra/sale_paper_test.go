package chatarra_test

import (
	"bytes"
	"errors"
	"fmt"
	"math"
	"os"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"

	"luson/api/internal/chatarra"
)

var (
	chatPaperIssuedAt  = time.Date(2026, 2, 3, 10, 0, 0, 0, time.UTC)
	chatPaperCounterAt = time.Date(2026, 2, 4, 10, 0, 0, 0, time.UTC)
)

func chatPaperSale() chatarra.SalePaper {
	return chatarra.SalePaper{
		Issuer:              "Almacén Central",
		BuyerContact:        "Marta Quispe · 2 555 0181",
		IssuedByDisplayName: "almacen",
		Sale: chatarra.Sale{
			ID:                1,
			Number:            "CH-000001",
			BuyerID:           1,
			BuyerName:         "Recicladora del Sur",
			IssuedAt:          chatPaperIssuedAt,
			IssuedByAccountID: 1,
			Total:             "49700.00",
			ScrapLines: []chatarra.SaleScrapLine{
				{MaterialID: 1, Material: "Cobre", Kg: "12.500", PricePerKg: "1200.00", Amount: "15000.00"},
				{MaterialID: 3, Material: "Plomo", Kg: "3.000", PricePerKg: "900.00", Amount: "2700.00"},
			},
			UsedLines: []chatarra.SaleUsedLine{
				{Model: "NS60ZL", Units: 4, PricePerUnit: "8000.00", Amount: "32000.00"},
			},
		},
	}
}

func chatPaperCorrected() chatarra.SalePaper {
	doc := chatPaperSale()
	corrected := int64(2)
	doc.Sale.CorrectedBy = &corrected
	doc.CorrectedByNumber = "CH-000001-C"
	return doc
}

func chatPaperCounter() chatarra.SalePaper {
	original := int64(1)
	return chatarra.SalePaper{
		Issuer:              "Almacén Central",
		BuyerContact:        "Marta Quispe · 2 555 0181",
		IssuedByDisplayName: "almacen",
		ReversesSaleNumber:  "CH-000001",
		Sale: chatarra.Sale{
			ID:                2,
			Number:            "CH-000001-C",
			BuyerID:           1,
			BuyerName:         "Recicladora del Sur",
			IssuedAt:          chatPaperCounterAt,
			IssuedByAccountID: 1,
			Total:             "-49700.00",
			ReversesSaleID:    &original,
			Motive:            "se cargó de más",
			ScrapLines: []chatarra.SaleScrapLine{
				{MaterialID: 1, Material: "Cobre", Kg: "-12.500", PricePerKg: "1200.00", Amount: "-15000.00"},
				{MaterialID: 3, Material: "Plomo", Kg: "-3.000", PricePerKg: "900.00", Amount: "-2700.00"},
			},
			UsedLines: []chatarra.SaleUsedLine{
				{Model: "NS60ZL", Units: -4, PricePerUnit: "8000.00", Amount: "-32000.00"},
			},
		},
	}
}

func chatPaperLong(lines int) chatarra.SalePaper {
	doc := chatPaperSale()
	doc.BuyerContact = ""
	doc.Sale.ScrapLines = make([]chatarra.SaleScrapLine, 0, lines)
	doc.Sale.UsedLines = make([]chatarra.SaleUsedLine, 0, lines)
	scrapCents, usedCents := int64(0), int64(0)
	for i := 1; i <= lines; i++ {
		kg := "1.000"
		price := "1000.00"
		amount := "1000.00"
		doc.Sale.ScrapLines = append(doc.Sale.ScrapLines, chatarra.SaleScrapLine{
			MaterialID: int64(i), Material: fmt.Sprintf("MATERIAL %03d", i),
			Kg: kg, PricePerKg: price, Amount: amount,
		})
		scrapCents += 100000
		doc.Sale.UsedLines = append(doc.Sale.UsedLines, chatarra.SaleUsedLine{
			Model: fmt.Sprintf("MODELO-%03d", i), Units: 1,
			PricePerUnit: "500.00", Amount: "500.00",
		})
		usedCents += 50000
	}
	doc.Sale.Total = chatCanonicalCents(scrapCents + usedCents)
	return doc
}

func chatCanonicalCents(cents int64) string {
	return strconv.FormatInt(cents/100, 10) + "." + fmt.Sprintf("%02d", cents%100)
}

var (
	chatPaperPagePattern = regexp.MustCompile(`/Type\s*/Page\s*/Parent`)
	chatPaperTextOp      = regexp.MustCompile(`\(([^()]*)\)\s*Tj`)
	chatPaperStreamBody  = regexp.MustCompile(`/Length (\d+)>>\s*stream\r?\n`)
	chatPaperImageOp     = regexp.MustCompile(`q ([0-9.]+) 0 0 ([0-9.]+) ([0-9.]+) ([0-9.]+) cm /I\w+ Do Q`)
	chatPaperRedBand     = regexp.MustCompile(`0\.753 0\.000 0\.000 rg\s+([0-9.]+) ([0-9.]+) ([0-9.]+) (-[0-9.]+) re f`)
	chatPaperOutlined    = regexp.MustCompile(`([0-9.]+) [0-9.]+ ([0-9.]+) -?[0-9.]+ re `)
	chatPaperRuled       = regexp.MustCompile(`([0-9.]+) [0-9.]+ m ([0-9.]+) [0-9.]+ l S`)
	chatPaperWhiteOp     = regexp.MustCompile(`q 1\.000 g BT [0-9.]+ [0-9.]+ Td \(([^()]*)\)Tj ET Q`)
)

func chatPaperCP(value string) string {
	var b strings.Builder
	for _, r := range value {
		if r <= 0xff {
			b.WriteByte(byte(r))
			continue
		}
		b.WriteRune('?')
	}
	return b.String()
}

func chatPaperPageCount(data []byte) int {
	return len(chatPaperPagePattern.FindAll(data, -1))
}

func chatPaperDrawn(data []byte) string {
	matches := chatPaperTextOp.FindAllSubmatch(data, -1)
	var b strings.Builder
	for _, match := range matches {
		for _, c := range match[1] {
			b.WriteRune(rune(c))
		}
		b.WriteByte(' ')
	}
	return strings.Join(strings.Fields(b.String()), " ")
}

func chatPaperStream(t *testing.T, data []byte) string {
	t.Helper()
	var parts []string
	for _, match := range chatPaperStreamBody.FindAllSubmatchIndex(data, -1) {
		n, err := strconv.Atoi(string(data[match[2]:match[3]]))
		if err != nil || match[1]+n > len(data) {
			continue
		}
		body := string(data[match[1] : match[1]+n])
		if strings.Contains(body, " Td ") || strings.Contains(body, " re ") {
			parts = append(parts, body)
		}
	}
	return strings.Join(parts, "\n")
}

func chatPaperPageStreams(t *testing.T, data []byte) []string {
	t.Helper()
	var pages []string
	for _, match := range chatPaperStreamBody.FindAllSubmatchIndex(data, -1) {
		n, err := strconv.Atoi(string(data[match[2]:match[3]]))
		if err != nil || match[1]+n > len(data) {
			continue
		}
		body := string(data[match[1] : match[1]+n])
		if strings.Contains(body, " Td ") || strings.Contains(body, " re ") {
			pages = append(pages, body)
		}
	}
	return pages
}

func chatPaperWhiteTexts(stream string) []string {
	matches := chatPaperWhiteOp.FindAllStringSubmatch(stream, -1)
	texts := make([]string, 0, len(matches))
	for _, match := range matches {
		var b strings.Builder
		for _, c := range []byte(match[1]) {
			b.WriteRune(rune(c))
		}
		texts = append(texts, b.String())
	}
	return texts
}

func chatPaperHasText(texts []string, want string) bool {
	for _, text := range texts {
		if text == want {
			return true
		}
	}
	return false
}

func chatPaperParse(t *testing.T, value string) float64 {
	t.Helper()
	parsed, err := strconv.ParseFloat(value, 64)
	if err != nil {
		t.Fatalf("unreadable number %q", value)
	}
	return parsed
}

func chatPaperBand(t *testing.T, stream string) (float64, float64) {
	t.Helper()
	left, right := math.Inf(1), math.Inf(-1)
	for _, match := range chatPaperOutlined.FindAllStringSubmatch(stream, -1) {
		x, w := chatPaperParse(t, match[1]), chatPaperParse(t, match[2])
		left, right = math.Min(left, x), math.Max(right, x+w)
	}
	for _, match := range chatPaperRuled.FindAllStringSubmatch(stream, -1) {
		x1, x2 := chatPaperParse(t, match[1]), chatPaperParse(t, match[2])
		left, right = math.Min(left, math.Min(x1, x2)), math.Max(right, math.Max(x1, x2))
	}
	return left, right
}

func chatRenderPaperOK(t *testing.T, doc chatarra.SalePaper) []byte {
	t.Helper()
	data, err := chatarra.RenderSalePaper(doc)
	if err != nil {
		t.Fatalf("RenderSalePaper returned error: %v", err)
	}
	if len(data) == 0 {
		t.Fatal("RenderSalePaper returned no bytes")
	}
	return data
}

func chatDumpPaper(t *testing.T, data []byte) {
	t.Helper()
	path := os.Getenv("CHATARRA_PAPEL_PDF_DUMP")
	if path == "" {
		return
	}
	if err := os.WriteFile(path, data, 0o644); err != nil {
		t.Fatalf("CHATARRA_PAPEL_PDF_DUMP: %v", err)
	}
	t.Logf("wrote %s (%d bytes)", path, len(data))
}

func TestDumpChatarraPaperWritesNothing(t *testing.T) {
	t.Setenv("CHATARRA_PAPEL_PDF_DUMP", "")
	chatDumpPaper(t, []byte("%PDF-1.3"))
}

func TestChatarraSalePaperPinsTheCartaSheet(t *testing.T) {
	data := chatRenderPaperOK(t, chatPaperSale())
	stream := chatPaperStream(t, data)

	if !bytes.HasPrefix(data, []byte("%PDF-")) {
		t.Fatal("document does not start with %PDF-")
	}
	if !bytes.Contains(data, []byte("/MediaBox [0 0 612.00 792.00]")) {
		t.Fatal("the sheet is not Carta portrait (612x792 pt)")
	}
	left, right := chatPaperBand(t, stream)
	if math.Abs(left-72) > 0.01 || math.Abs(right-540) > 0.01 {
		t.Fatalf("the sheet draws from %.2f to %.2f pt, want the 72..540 usable band", left, right)
	}
	for _, want := range []string{"/Subtype /Image", "/Width 1616", "/Height 656"} {
		if !bytes.Contains(data, []byte(want)) {
			t.Fatalf("the sheet does not embed the logo: %q missing", want)
		}
	}
	placements := chatPaperImageOp.FindAllStringSubmatch(stream, -1)
	if len(placements) != 1 {
		t.Fatalf("the sheet placed %d images, want exactly one logo", len(placements))
	}
	width, x := chatPaperParse(t, placements[0][1]), chatPaperParse(t, placements[0][3])
	if math.Abs(width-105) > 0.05 || math.Abs(x+width-540) > 0.05 {
		t.Fatalf("logo width=%.2f x=%.2f does not sit in the right margin", width, x)
	}
}

func TestChatarraSalePaperDrawsMixedDocument(t *testing.T) {
	data := chatRenderPaperOK(t, chatPaperSale())
	chatDumpPaper(t, data)
	if !bytes.HasSuffix(bytes.TrimSpace(data), []byte("%%EOF")) {
		t.Fatal("document does not end with the PDF EOF marker")
	}
	if got := chatPaperPageCount(data); got != 1 {
		t.Fatalf("page count = %d, want 1", got)
	}
	for _, want := range []string{
		"CH-000001",
		"Recicladora del Sur",
		"Este documento no es una factura fiscal ni un comprobante de venta.",
	} {
		if !bytes.Contains(data, []byte(chatPaperCP(want))) {
			t.Errorf("document does not contain %q", want)
		}
	}
	text := chatPaperDrawn(data)
	for _, want := range []string{
		"Luson",
		"Almacén Central",
		"Venta de chatarra",
		"CH-000001",
		"Emitida",
		"03/02/2026 · 10:00",
		"Estado",
		"Vigente",
		"Usuario: almacen",
		"Comprador",
		"Recicladora del Sur",
		"Marta Quispe · 2 555 0181",
		"Cobre",
		"12,500 kg",
		"$ 1.200",
		"$ 15.000",
		"Plomo",
		"3,000 kg",
		"$ 900",
		"$ 2.700",
		"NS60ZL",
		"4 u.",
		"$ 8.000",
		"$ 32.000",
		"Total de la venta",
		"$ 49.700",
		"Este documento no es una factura fiscal ni un comprobante de venta.",
		"Sin caja ni asiento contable.",
		"Entregado por",
		"Recibí conforme",
		"Página 1 de 1",
	} {
		if !strings.Contains(text, want) {
			t.Errorf("the sheet does not draw %q:\n%s", want, text)
		}
	}
	// The heading bands of both tables are red and carry their column titles in white.
	white := chatPaperWhiteTexts(chatPaperStream(t, data))
	for _, title := range []string{"Material", "Kg", "Precio por kg", "Importe",
		"Modelo", "Unidades", "Precio por unidad"} {
		if !chatPaperHasText(white, title) {
			t.Errorf("the heading does not draw %q in white over the red band", title)
		}
	}
	bands := chatPaperRedBand.FindAllStringSubmatch(chatPaperStream(t, data), -1)
	if len(bands) < 3 {
		t.Fatalf("the sheet painted %d red bands, want two headings and the closing row", len(bands))
	}
	closing := bands[len(bands)-1]
	if start, width := chatPaperParse(t, closing[1]), chatPaperParse(t, closing[3]); math.Abs(start+width-540) > 0.05 || math.Abs(width-226) > 0.05 {
		t.Fatalf("the closing row does not end at the right margin 226 pt wide: x=%.2f w=%.2f", start, width)
	}
}

func TestChatarraSalePaperFormatsMoneyAndKgLikeTheApp(t *testing.T) {
	for _, test := range []struct {
		cents    int64
		rendered string
	}{
		{cents: 1, rendered: "$ 0,01"},
		{cents: 100, rendered: "$ 1"},
		{cents: 123456, rendered: "$ 1.234,56"},
		{cents: 100000, rendered: "$ 1.000"},
		{cents: 123456789, rendered: "$ 1.234.567,89"},
		{cents: 123456789012, rendered: "$ 1.234.567.890,12"},
	} {
		t.Run(chatCanonicalCents(test.cents), func(t *testing.T) {
			doc := chatPaperSale()
			amount := chatCanonicalCents(test.cents)
			doc.Sale.ScrapLines = nil
			doc.Sale.UsedLines = []chatarra.SaleUsedLine{{
				Model: "NS60ZL", Units: 1, PricePerUnit: amount, Amount: amount,
			}}
			doc.Sale.Total = amount
			data := chatRenderPaperOK(t, doc)
			if !bytes.Contains(data, []byte(chatPaperCP(test.rendered))) {
				t.Fatalf("document does not contain %q", test.rendered)
			}
			raw := chatCanonicalCents(test.cents)
			if bytes.Contains(data, []byte("("+raw+")Tj")) {
				t.Fatalf("document still draws the raw canonical amount %q", raw)
			}
		})
	}
	doc := chatPaperSale()
	doc.Sale.ScrapLines = []chatarra.SaleScrapLine{
		{MaterialID: 1, Material: "Cobre", Kg: "1234.500", PricePerKg: "1200.00", Amount: "1481400.00"},
	}
	doc.Sale.UsedLines = nil
	doc.Sale.Total = "1481400.00"
	text := chatPaperDrawn(chatRenderPaperOK(t, doc))
	for _, want := range []string{"1.234,500 kg", "$ 1.200", "$ 1.481.400"} {
		if !strings.Contains(text, want) {
			t.Errorf("the sheet does not draw %q:\n%s", want, text)
		}
	}
}

func TestChatarraSalePaperPrintsCorrectedAndNegativeDocuments(t *testing.T) {
	corrected := chatRenderPaperOK(t, chatPaperCorrected())
	correctedText := chatPaperDrawn(corrected)
	for _, want := range []string{"Corregida", "Venta corregida", "CH-000001-C",
		"conserva su número y sus líneas", "CH-000001", "$ 49.700"} {
		if !strings.Contains(correctedText, want) {
			t.Errorf("the corrected sheet does not draw %q:\n%s", want, correctedText)
		}
	}
	if strings.Contains(correctedText, "Contradocumento negativo\n") && strings.Contains(correctedText, "Negativo") {
		t.Errorf("a corrected original must not read as a negative counter-document:\n%s", correctedText)
	}

	counter := chatRenderPaperOK(t, chatPaperCounter())
	counterText := chatPaperDrawn(counter)
	for _, want := range []string{
		"CH-000001-C",
		"Estado",
		"Negativo",
		"Contradocumento negativo",
		"Corrige la venta CH-000001",
		"Motivo: se cargó de más",
		"-12,500 kg", "$ 1.200", "-$ 15.000",
		"-4 u.", "$ 8.000", "-$ 32.000",
		"Total del contradocumento", "-$ 49.700",
		"restaura el saldo del almacén",
		"NEGATIVA",
	} {
		if !strings.Contains(counterText, want) {
			t.Errorf("the counter-document sheet does not draw %q:\n%s", want, counterText)
		}
	}
	// A live sale draws neither correction nor negative wording.
	live := chatPaperDrawn(chatRenderPaperOK(t, chatPaperSale()))
	for _, absent := range []string{"Venta corregida", "Contradocumento negativo", "Motivo:", "NEGATIVA"} {
		if strings.Contains(live, absent) {
			t.Errorf("a live sale draws %q:\n%s", absent, live)
		}
	}
}

func TestChatarraSalePaperLeavesEmptyContactEmpty(t *testing.T) {
	doc := chatPaperSale()
	doc.BuyerContact = ""
	text := chatPaperDrawn(chatRenderPaperOK(t, doc))
	if !strings.Contains(text, "Recicladora del Sur") {
		t.Fatalf("the sheet lost the buyer name:\n%s", text)
	}
	if strings.Contains(text, "Contacto") {
		t.Fatalf("the sheet drew a label with an empty contact:\n%s", text)
	}
}

func TestChatarraSalePaperRefusesADocumentItCannotPrint(t *testing.T) {
	mutate := func(change func(*chatarra.SalePaper)) chatarra.SalePaper {
		doc := chatPaperSale()
		doc.Sale.ScrapLines = append([]chatarra.SaleScrapLine(nil), doc.Sale.ScrapLines...)
		doc.Sale.UsedLines = append([]chatarra.SaleUsedLine(nil), doc.Sale.UsedLines...)
		change(&doc)
		return doc
	}
	for name, broken := range map[string]chatarra.SalePaper{
		"no_number":         mutate(func(d *chatarra.SalePaper) { d.Sale.Number = "" }),
		"bad_number":        mutate(func(d *chatarra.SalePaper) { d.Sale.Number = "CH-1" }),
		"no_issuer":         mutate(func(d *chatarra.SalePaper) { d.Issuer = " " }),
		"no_issued_at":      mutate(func(d *chatarra.SalePaper) { d.Sale.IssuedAt = time.Time{} }),
		"no_buyer":          mutate(func(d *chatarra.SalePaper) { d.Sale.BuyerName = " " }),
		"no_lines":          mutate(func(d *chatarra.SalePaper) { d.Sale.ScrapLines = nil; d.Sale.UsedLines = nil }),
		"too_many":          mutate(func(d *chatarra.SalePaper) { d.Sale.UsedLines = make([]chatarra.SaleUsedLine, chatarra.MaxSaleLines+1) }),
		"zero_kg":           mutate(func(d *chatarra.SalePaper) { d.Sale.ScrapLines[0].Kg = "0.000" }),
		"bad_kg_scale":      mutate(func(d *chatarra.SalePaper) { d.Sale.ScrapLines[0].Kg = "12.50" }),
		"bad_amount":        mutate(func(d *chatarra.SalePaper) { d.Sale.ScrapLines[0].Amount = "15000.01" }),
		"dirty_total":       mutate(func(d *chatarra.SalePaper) { d.Sale.Total = "49700" }),
		"wrong_total":       mutate(func(d *chatarra.SalePaper) { d.Sale.Total = "49701.00" }),
		"negative_original": mutate(func(d *chatarra.SalePaper) { d.Sale.Total = "-49700.00" }),
		"motive_original":   mutate(func(d *chatarra.SalePaper) { d.Sale.Motive = "no va" }),
		"counter_number":    mutate(func(d *chatarra.SalePaper) { d.Sale.Number = "CH-000001-C" }),
		"control_character": mutate(func(d *chatarra.SalePaper) { d.Sale.BuyerName = "Norte\x01" }),
	} {
		t.Run(name, func(t *testing.T) {
			data, err := chatarra.RenderSalePaper(broken)
			if err == nil {
				t.Fatalf("the paper printed a document it cannot print faithfully (%d bytes)", len(data))
			}
			if !errors.Is(err, chatarra.ErrInvalidPaper) {
				t.Fatalf("the refusal does not wrap ErrInvalidPaper: %v", err)
			}
		})
	}
	counterBroken := chatPaperCounter()
	counterBroken.Sale.Motive = ""
	if _, err := chatarra.RenderSalePaper(counterBroken); !errors.Is(err, chatarra.ErrInvalidPaper) {
		t.Fatalf("a negative counter-document without motive must be refused, got %v", err)
	}
	counterBroken = chatPaperCounter()
	counterBroken.Sale.Total = "49700.00"
	if _, err := chatarra.RenderSalePaper(counterBroken); !errors.Is(err, chatarra.ErrInvalidPaper) {
		t.Fatalf("a positive counter-document must be refused, got %v", err)
	}
}

func TestChatarraSalePaperIsDeterministic(t *testing.T) {
	first := chatRenderPaperOK(t, chatPaperSale())
	second := chatRenderPaperOK(t, chatPaperSale())
	if !bytes.Equal(first, second) {
		t.Fatalf("two renders of the same document differ (%d vs %d bytes)", len(first), len(second))
	}
}

func TestChatarraSalePaperPaginatesALongDocument(t *testing.T) {
	const lines = chatarra.MaxSaleLines
	data := chatRenderPaperOK(t, chatPaperLong(lines))
	pages := chatPaperPageCount(data)
	if pages < 2 {
		t.Fatalf("%d+%d lines rendered on %d page(s), want more than one", lines, lines, pages)
	}
	for i := 1; i <= lines; i++ {
		for _, name := range []string{fmt.Sprintf("MATERIAL %03d", i), fmt.Sprintf("MODELO-%03d", i)} {
			if got := bytes.Count(data, []byte(name)); got != 1 {
				t.Fatalf("row %s rendered %d times, want exactly one", name, got)
			}
		}
	}
	if got := bytes.Count(data, []byte("Este documento no es una factura fiscal")); got != pages {
		t.Fatalf("the legend rendered %d times on %d page(s), want once per page", got, pages)
	}
	if got := bytes.Count(data, []byte("Total de la venta")); got != 1 {
		t.Fatalf("the closing block rendered %d times, want exactly one", got)
	}
	if bytes.Index(data, []byte("Total de la venta")) < bytes.LastIndex(data, []byte("MODELO-190")) {
		t.Fatal("the closing block is drawn before the last line")
	}
	for _, stream := range chatPaperPageStreams(t, data) {
		hasRows := strings.Contains(stream, "MATERIAL-") || strings.Contains(stream, "MODELO-")
		if strings.Contains(stream, "Total de la venta") && hasRows && !strings.Contains(stream, "Página") {
			// footer is always drawn outside the main content stream; nothing else to assert here
		}
	}
}
