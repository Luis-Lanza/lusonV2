package warranty_test

import (
	"bytes"
	"regexp"
	"testing"
	"time"

	"luson/api/internal/warranty"
)

// This file pins S6 on the two columns the certificate gains: CODIGO, which carries the code of the
// unit the row is about, and Vence, which carries the expiry derived per unit as the issue instant
// plus the months stated for that battery. There is no single header expiry, because the term is per
// unit (migration 031), so a unit sold without warranty and a product row print the cell empty
// instead of inventing a date.
//
// The data has one identifier per unit -- the serial the seller read -- so the table carries one
// code column: it is headed CODIGO, the model's own heading, and it is the column that used to be
// headed Serie. Printing the serial twice under two headings would say the same thing twice.

// dashDate matches one date drawn in the shape of the Vence column (16-11-2027).
var dashDate = regexp.MustCompile(`[0-9]{2}-[0-9]{2}-[0-9]{4}`)

// bolivia is the zone the certificate reads and states its dates in (S7).
var bolivia = time.FixedZone("America/La_Paz", -4*60*60)

// TestExpiryAddsCalendarMonthsAndClampsToTheEndOfTheMonth pins the derivation itself: calendar
// months in the calendar of the instant, clamped so a term stated on the last day of a month never
// slides into the next one.
func TestExpiryAddsCalendarMonthsAndClampsToTheEndOfTheMonth(t *testing.T) {
	for _, test := range []struct {
		name   string
		issued time.Time
		months int
		want   time.Time
	}{
		{
			name:   "the model's own date",
			issued: time.Date(2026, 11, 16, 16, 15, 0, 0, bolivia),
			months: 12,
			want:   time.Date(2027, 11, 16, 16, 15, 0, 0, bolivia),
		},
		{
			name:   "31 January plus one month is the last day of February",
			issued: time.Date(2026, 1, 31, 10, 0, 0, 0, bolivia),
			months: 1,
			want:   time.Date(2026, 2, 28, 10, 0, 0, 0, bolivia),
		},
		{
			name:   "31 January plus one month in a leap year is 29 February",
			issued: time.Date(2024, 1, 31, 10, 0, 0, 0, bolivia),
			months: 1,
			want:   time.Date(2024, 2, 29, 10, 0, 0, 0, bolivia),
		},
		{
			name:   "29 February plus twelve months is 28 February",
			issued: time.Date(2024, 2, 29, 8, 30, 0, 0, bolivia),
			months: 12,
			want:   time.Date(2025, 2, 28, 8, 30, 0, 0, bolivia),
		},
		{
			name:   "31 March plus one month is 30 April",
			issued: time.Date(2026, 3, 31, 0, 0, 0, 0, bolivia),
			months: 1,
			want:   time.Date(2026, 4, 30, 0, 0, 0, 0, bolivia),
		},
		{
			name:   "31 August plus six months crosses the year and clamps",
			issued: time.Date(2026, 8, 31, 12, 0, 0, 0, bolivia),
			months: 6,
			want:   time.Date(2027, 2, 28, 12, 0, 0, 0, bolivia),
		},
		{
			name:   "31 December plus two months clamps",
			issued: time.Date(2026, 12, 31, 23, 59, 0, 0, bolivia),
			months: 2,
			want:   time.Date(2027, 2, 28, 23, 59, 0, 0, bolivia),
		},
		{
			name:   "the longest admitted term",
			issued: time.Date(2026, 11, 16, 16, 15, 0, 0, bolivia),
			months: 120,
			want:   time.Date(2036, 11, 16, 16, 15, 0, 0, bolivia),
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			got := warranty.Expiry(test.issued, test.months)
			if !got.Equal(test.want) {
				t.Fatalf("Expiry(%s, %d) = %s, want %s", test.issued.Format(time.RFC3339),
					test.months, got.Format(time.RFC3339), test.want.Format(time.RFC3339))
			}
			// The derivation stays in the zone and the clock of the instant it was given, so the
			// day a Bolivian paper states cannot shift.
			if _, offset := got.Zone(); offset != -4*60*60 {
				t.Fatalf("Expiry(%s, %d) states the offset %d, want the -04:00 of Bolivia",
					test.issued.Format(time.RFC3339), test.months, offset)
			}
			if got.Hour() != test.want.Hour() || got.Minute() != test.want.Minute() {
				t.Fatalf("Expiry(%s, %d) moved the clock to %s", test.issued.Format(time.RFC3339),
					test.months, got.Format(time.RFC3339))
			}
		})
	}
}

// TestRenderDerivesTheExpiryPerUnit pins the two new cells on the paper: the CODIGO cell of a
// battery row carries the serial of that unit, and the Vence cell carries the expiry derived from
// that unit's own term, so one sale of three units states three different dates.
func TestRenderDerivesTheExpiryPerUnit(t *testing.T) {
	doc := smallDocument()
	doc.Lines = []warranty.Line{
		{Brand: "YUASA", Model: "YTX7A-BS", Capacity: "12.0", Polarity: "L",
			SerialNumber: "SERIE-0001", WarrantyMonths: months(12), Subtotal: "30000.00"},
		{Brand: "TOYO", Model: "NS60L", Capacity: "45.0", Polarity: "R",
			SerialNumber: "SERIE-0002", WarrantyMonths: months(6), Subtotal: "30000.00"},
		{Brand: "WILLARD", Model: "NS40ZL", Capacity: "35.0", Polarity: "L",
			SerialNumber: "SERIE-0003", WarrantyMonths: months(2), Subtotal: "25000.00"},
	}
	doc.Total = "85000.00"
	doc.Payments = []warranty.Payment{{Method: "cash", Amount: "85000.00"}}

	data := renderOK(t, doc)
	stream := sheetContent(t, data)
	edges := sheetColumnEdges(t, stream)
	if len(edges) != 9 {
		t.Fatalf("the row rule was written as %d edges, want the nine boundaries of eight columns", len(edges))
	}
	// The issue instant is 04/11/2026, so each unit states its own promise in its own row: the code
	// in the CODIGO cell, the expiry in the Vence cell of that same row and the term beside it.
	for _, unit := range []struct {
		code, expiry, term string
	}{
		{code: "SERIE-0001", expiry: "04-11-2027", term: "12 meses"},
		{code: "SERIE-0002", expiry: "04-05-2027", term: "6 meses"},
		{code: "SERIE-0003", expiry: "04-01-2027", term: "2 meses"},
	} {
		expiry := sheetTextPositions(t, stream, unit.expiry)
		if len(expiry) != 1 {
			t.Fatalf("the expiry %q of %s rendered %d times, want exactly one cell",
				unit.expiry, unit.code, len(expiry))
		}
		if expiry[0] < edges[5] || expiry[0] > edges[6] {
			t.Fatalf("the expiry %q is drawn at %.2f pt, outside the Vence column", unit.expiry, expiry[0])
		}
		code := sheetTextPositions(t, stream, unit.code)
		term := sheetTextPositions(t, stream, unit.term)
		if len(code) != 1 || len(term) != 1 {
			t.Fatalf("the code %q or its term %q is not drawn once", unit.code, unit.term)
		}
	}
}

// TestRenderClampsTheExpiryOnThePaper pins the clamp end to end: a unit sold on the last day of a
// month states the last day of the month its term ends in, never the third of the next one.
func TestRenderClampsTheExpiryOnThePaper(t *testing.T) {
	for _, test := range []struct {
		issued time.Time
		want   string
	}{
		{issued: time.Date(2026, 1, 31, 10, 0, 0, 0, time.UTC), want: "28-02-2026"},
		{issued: time.Date(2024, 1, 31, 10, 0, 0, 0, time.UTC), want: "29-02-2024"},
	} {
		doc := smallDocument()
		doc.IssuedAt = test.issued
		doc.Lines[0].WarrantyMonths = months(1)

		data := renderOK(t, doc)
		if !bytes.Contains(data, []byte(test.want)) {
			t.Fatalf("a unit sold on %s does not state the expiry %q",
				test.issued.Format("02/01/2006"), test.want)
		}
		if bytes.Contains(data, []byte("03-03-")) {
			t.Fatalf("a unit sold on %s rolled over into March", test.issued.Format("02/01/2006"))
		}
	}
}

// TestRenderLeavesTheExpiryEmptyWithoutATerm pins the two absences of S6: a battery sold with no
// warranty states no expiry, and a catalogue product row is not a promise at all, so neither
// prints a date. The absence is an empty cell, never a zero and never a borrowed date.
func TestRenderLeavesTheExpiryEmptyWithoutATerm(t *testing.T) {
	withoutWarranty := smallDocument()
	withoutWarranty.Lines = []warranty.Line{
		{Brand: "YUASA", Model: "YTX7A-BS", Capacity: "12.0", Polarity: "L",
			SerialNumber: "SIN-0001", Subtotal: "85000.00"},
	}
	data := renderOK(t, withoutWarranty)
	if got := bytes.Count(data, []byte("Sin garant\xeda")); got != 1 {
		t.Fatalf("the unit without warranty must still be named once, got %d", got)
	}
	if dates := dashDate.FindAllString(sheetContent(t, data), -1); len(dates) != 0 {
		t.Fatalf("a unit without warranty printed an expiry: %v", dates)
	}

	product := smallDocument()
	product.Lines = []warranty.Line{{
		Kind:     warranty.ProductLine,
		Name:     "Agua acidulada",
		Detail:   "volumen en L: 5 L",
		Subtotal: "85000.00",
	}}
	data = renderOK(t, product)
	if dates := dashDate.FindAllString(sheetContent(t, data), -1); len(dates) != 0 {
		t.Fatalf("a product row printed an expiry: %v", dates)
	}
	if bytes.Contains(data, []byte("Sin garant\xeda")) {
		t.Fatal("a product row must not be named as sold without warranty")
	}
}

// TestRenderPlacesTheNewCellsAfterTheCode pins the order and the geometry of the code and expiry
// columns: CODIGO comes right after the battery identity and Vence right after it, and each cell is
// drawn inside the column it heads.
func TestRenderPlacesTheNewCellsAfterTheCode(t *testing.T) {
	data := renderOK(t, smallDocument())
	stream := sheetContent(t, data)

	// The order of the columns is read from the red band that heads them, not from the point a title
	// happens to be drawn at: a centred title sits inside its column, so its x is not the left edge.
	titles := []string{"Marca", "Modelo", "Capacidad", "Polaridad", "CODIGO", "Vence", "Plazo", "Subtotal"}
	previous := 0.0
	for _, title := range titles {
		match := sheetTextPosition(title).FindStringSubmatch(stream)
		if match == nil {
			t.Fatalf("the heading band does not draw %q", title)
		}
		x := sheetNumber(t, match[1])
		if x <= previous {
			t.Fatalf("%q is drawn at %.2f pt, before the column of the title before it", title, x)
		}
		previous = x
	}
	// The columns of a row are its contiguous rules: the code and expiry cells are the fifth and sixth
	// segment of the bottom rule of the row, which is where a cell starts and ends.
	edges := sheetColumnEdges(t, stream)
	if len(edges) != len(titles)+1 {
		t.Fatalf("the row rule was written as %d edges, want one per column boundary", len(edges))
	}

	code := sheetTextPositions(t, stream, "YTX-0001")
	if len(code) != 1 {
		t.Fatalf("the unit's code is drawn %d times, want exactly one cell", len(code))
	}
	if code[0] < edges[4] || code[0] > edges[5] {
		t.Fatalf("the code cell is drawn at %.2f pt, outside the CODIGO column (%.2f..%.2f)",
			code[0], edges[4], edges[5])
	}

	expiry := sheetTextPositions(t, stream, "04-11-2027")
	if len(expiry) != 1 {
		t.Fatalf("the expiry is drawn %d times, want exactly one cell", len(expiry))
	}
	if expiry[0] < edges[5] || expiry[0] > edges[6] {
		t.Fatalf("the Vence cell is drawn at %.2f pt, outside its column (%.2f..%.2f)",
			expiry[0], edges[5], edges[6])
	}
}

// sheetTextPositions returns the x coordinate of every draw of one literal string, in the order the
// content stream writes them.
func sheetTextPositions(t *testing.T, stream, value string) []float64 {
	t.Helper()
	var positions []float64
	for _, match := range sheetTextPosition(value).FindAllStringSubmatch(stream, -1) {
		positions = append(positions, sheetNumber(t, match[1]))
	}
	return positions
}

// assertDrawnInOrder pins that the strings are drawn and in the order given: a row of the table is
// written cell by cell, so the order of the stream is the order of the columns.
func assertDrawnInOrder(t *testing.T, data []byte, wants ...string) {
	t.Helper()
	previous := -1
	for _, want := range wants {
		at := bytes.Index(data, []byte(want))
		if at < 0 {
			t.Fatalf("the document does not draw %q", want)
		}
		if at < previous {
			t.Fatalf("%q is drawn before the cell that precedes it in its row", want)
		}
		previous = at
	}
}

// sheetColumnEdges returns the boundaries of the columns of the sold table, read off the bottom rule
// of its first battery row: the rule is written as one segment per column, so the boundary of each
// column is where the previous segment ends. Only the first row is read, because the rows of the
// sale repeat the same grid.
func sheetColumnEdges(t *testing.T, stream string) []float64 {
	t.Helper()
	var edges []float64
	for _, match := range sheetRuled.FindAllStringSubmatch(stream, -1) {
		from, to := sheetNumber(t, match[1]), sheetNumber(t, match[2])
		if to-from <= 0 || to-from >= 300 {
			continue
		}
		if len(edges) > 0 && from != edges[len(edges)-1] {
			// A new row starts before the previous one is complete, so the first grid read is the
			// whole of what this helper returns.
			if from <= edges[0] {
				return edges
			}
		}
		if len(edges) == 0 {
			edges = append(edges, from)
		}
		edges = append(edges, to)
	}
	return edges
}
