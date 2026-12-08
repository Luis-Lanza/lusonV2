package transferact_test

// The claims the dispatch acta makes on paper (odd/tasks/acta-de-despacho.md). Every test here
// renders the real sheet and reads the words it draws, never the source that draws them, so a change
// of layout cannot quietly change what the signed paper promises.

import (
	"bytes"
	"regexp"
	"strings"
	"testing"
	"time"

	"luson/api/internal/catalog"
	"luson/api/internal/transferact"
	"luson/api/internal/transfers"
)

var paperTextOp = regexp.MustCompile(`\(([^()]*)\)\s*Tj`)

// paperDrawn is every literal string the content stream shows, joined: the paper's own words.
func paperDrawn(data []byte) string {
	parts := make([]string, 0, 64)
	for _, match := range paperTextOp.FindAllSubmatch(data, -1) {
		var one strings.Builder
		for _, c := range match[1] {
			one.WriteRune(rune(c)) // the core fonts are drawn in cp1252
		}
		parts = append(parts, one.String())
	}
	return strings.Join(strings.Fields(strings.Join(parts, " ")), " ")
}

// paperRecord is a dispatched transfer of stock from Sucursal A to the warehouse, with two lines of
// different catalogue kinds and a dispatcher whose account has no display name.
func paperRecord(status string) transfers.Request {
	decided := time.Date(2026, 3, 1, 10, 0, 0, 0, time.UTC)
	dispatched := time.Date(2026, 3, 1, 23, 30, 0, 0, time.UTC) // 19:30 in Bolivia
	r := transfers.Request{
		ID: 418, Reference: "TR-418", Kind: transfers.SendToWarehouse, Status: status,
		Origin:      transfers.Location{ID: 2, Name: "Sucursal A"},
		Destination: transfers.Location{ID: 1, Name: "Almacén"},
		CreatedAt:   decided.Add(-time.Hour), DecidedAt: &decided,
		Items: []transfers.Item{
			transfers.NewItem(catalog.BatteryIdentity(2, "Bosch", "S4", "60", "Derecha"), 3),
			transfers.NewItem(catalog.Identity{VariantID: 7, Kind: catalog.OtherKind, Name: "Cable 10 mm", Detail: "contenido: 1 L"}, 12),
		},
		Activity: []transfers.Activity{{
			Category: "transfer", Action: "dispatch",
			Actor:      transfers.PersonalActor{AccountID: "2", Username: "bot_sucursal_a", DisplayName: ""},
			LocationID: 2, LocationName: "Sucursal A", RecordedAt: dispatched,
		}},
	}
	if status == "in_transit" || status == "received" {
		origin := 2
		r.DispatchLocationID, r.DispatchedAt = &origin, &dispatched
	}
	return r
}

// paperWords renders the paper of one status and returns the words it draws.
func paperWords(t *testing.T, status string) string {
	t.Helper()
	doc, err := transferact.From(paperRecord(status))
	if err != nil {
		t.Fatalf("From(%s): %v", status, err)
	}
	pdf, err := transferact.Render(doc)
	if err != nil || !bytes.HasPrefix(pdf, []byte("%PDF-")) {
		t.Fatalf("Render(%s): %v", status, err)
	}
	return paperDrawn(pdf)
}

// S3: the paper captures nothing, stores nothing and records no signer.
func TestPaperCapturesNoSignature(t *testing.T) {
	text := strings.ToLower(paperWords(t, "in_transit"))
	for _, claim := range []string{"firma digital", "firmado por", "signature", "firmó"} {
		if strings.Contains(text, claim) {
			t.Errorf("S3: the paper claims %q", claim)
		}
	}
	// The two lines are for a hand: they announce where to sign and nothing is pre-filled.
	for _, want := range []string{"entregado por", "recibido conforme", "aclaración · carnet · hora"} {
		if !strings.Contains(text, want) {
			t.Errorf("S3: the paper does not offer %q", want)
		}
	}
}

// S4: the table is what left and carries no received column.
func TestPaperHasNoReceivedColumn(t *testing.T) {
	text := paperWords(t, "in_transit")
	if !strings.Contains(text, "Cant. Producto Detalle") {
		t.Errorf("S4: the table headings are not Cant./Producto/Detalle: %s", text)
	}
	for _, banned := range []string{"Recibido (u)", "Cantidad recibida", "Recibido Cant", "Diferencia", "Faltante"} {
		if strings.Contains(text, banned) {
			t.Errorf("S4: the paper carries %q", banned)
		}
	}
	for _, match := range regexp.MustCompile(`Recibido( conforme)?`).FindAllString(text, -1) {
		if match != "Recibido conforme" {
			t.Errorf("S4: unexpected received text %q", match)
		}
	}
}

// S9, S14, S16: no money, no serial, no invented contact data, and both legends of what it is not.
func TestPaperSaysOnlyWhatItCanProve(t *testing.T) {
	text := paperWords(t, "in_transit")
	for _, banned := range []string{`\bBs\b`, `\bBOB\b`, `\bUSD\b`, `(?i)precio`, `(?i)costo`, `(?i)subtotal`, `(?i)importe`, `(?i)monto`} {
		if regexp.MustCompile(banned).MatchString(text) {
			t.Errorf("S9: the paper mentions money (%s): %s", banned, text)
		}
	}
	for _, banned := range []string{`(?i)\bserie\b`, `(?i)\bserial\b`, `(?i)IMEI`} {
		if regexp.MustCompile(banned).MatchString(text) {
			t.Errorf("S9: the paper mentions a serial (%s)", banned)
		}
	}
	for _, banned := range []string{`(?i)direcci[oó]n`, `(?i)tel[eé]fono`, `\+\d{7,}`, `(?i)\bcalle\b`, `(?i)\bav\.`} {
		if regexp.MustCompile(banned).MatchString(text) {
			t.Errorf("S16: the paper invents contact data (%s)", banned)
		}
	}
	for _, want := range []string{
		"No es comprobante de venta ni factura fiscal",
		"Este documento no es un comprobante de venta ni una factura fiscal, y no reserva nada",
	} {
		if !strings.Contains(text, want) {
			t.Errorf("S14: missing legend %q", want)
		}
	}
}

// S7, S8, S12: the reference the transfer already has, the business and the two branch names, and
// the dispatch instant read in Bolivia.
func TestPaperHeaderAndInstant(t *testing.T) {
	text := paperWords(t, "in_transit")
	for _, want := range []string{"TR-418", "Luson", "Sucursal A", "Almacén", "01/03/2026 · 19:30", "Hora de Bolivia"} {
		if !strings.Contains(text, want) {
			t.Errorf("S7/S8/S12: the paper does not draw %q: %s", want, text)
		}
	}
	if strings.Contains(text, "23:30") {
		t.Error("S12: the paper prints the UTC instant")
	}
	for _, banned := range []string{"Acta Nº", "Acta N°", "Correlativo", "Nro."} {
		if strings.Contains(text, banned) {
			t.Errorf("S7: the paper numbers itself (%q)", banned)
		}
	}
}

// S13, S10: the same dispatch renders the same bytes, and a received transfer prints the same paper.
func TestPaperIsDeterministicAndFrozen(t *testing.T) {
	render := func(status string) []byte {
		doc, err := transferact.From(paperRecord(status))
		if err != nil {
			t.Fatalf("From(%s): %v", status, err)
		}
		pdf, err := transferact.Render(doc)
		if err != nil {
			t.Fatalf("Render(%s): %v", status, err)
		}
		return pdf
	}
	first, second := render("in_transit"), render("in_transit")
	if !bytes.Equal(first, second) {
		t.Fatalf("S13: the same document rendered %d and %d bytes", len(first), len(second))
	}
	if received := render("received"); !bytes.Equal(first, received) {
		t.Fatal("S10: a received transfer prints a different paper")
	}
}

// S1: the paper exists from the dispatch and not before.
func TestPaperDoesNotExistBeforeDispatch(t *testing.T) {
	for _, status := range []string{"pending", "approved", "rejected", "cancelled"} {
		if doc, err := transferact.From(paperRecord(status)); err == nil {
			t.Errorf("S1: %s produced the paper of %s", status, doc.Reference)
		}
	}
	for _, status := range []string{"in_transit", "received"} {
		if _, err := transferact.From(paperRecord(status)); err != nil {
			t.Errorf("S1: %s has no paper: %v", status, err)
		}
	}
}

// S6: the paper names the dispatcher by username when the account has no display name, and never
// prints a blank line.
func TestPaperNamesTheDispatcher(t *testing.T) {
	if text := paperWords(t, "in_transit"); !strings.Contains(text, "Despachó bot_sucursal_a · Sucursal A") {
		t.Errorf("S6: the dispatcher is not the username of a nameless account: %s", text)
	}
	named := paperRecord("in_transit")
	named.Activity[0].Actor.DisplayName = "Ana Pérez"
	doc, err := transferact.From(named)
	if err != nil || doc.DispatcherName != "Ana Pérez" {
		t.Errorf("S6: the display name is not preferred: %q %v", doc.DispatcherName, err)
	}
	nameless := paperRecord("in_transit")
	nameless.Activity[0].Actor.Username = ""
	if _, err := transferact.From(nameless); err == nil {
		t.Error("S6: a dispatch with no person at all printed a paper")
	}
}
