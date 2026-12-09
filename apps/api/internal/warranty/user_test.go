package warranty_test

import (
	"bytes"
	"testing"
	"time"
)

// This file pins S7 and S8 on the certificate: the issue instant is read and stated in Bolivia time
// (-04:00), so a sale whose stored UTC instant lands on another day still prints the day the
// counter sold it, and the issuing user is named by the display name of the account that created
// the sale, or not at all when that account no longer exists.

// TestRenderStatesTheIssueInstantInBoliviaTime pins S7: the header states the Bolivia calendar day
// and clock, never the UTC one.
func TestRenderStatesTheIssueInstantInBoliviaTime(t *testing.T) {
	// 2026-11-17T02:30Z is 2026-11-16 22:30 in Bolivia: the stored instant is already the next day.
	doc := smallDocument()
	doc.IssuedAt = time.Date(2026, 11, 17, 2, 30, 0, 0, time.UTC)

	data := renderOK(t, doc)
	if !bytes.Contains(data, []byte("Fecha y hora: 16/11/2026 22:30")) {
		t.Fatal("the header does not state the issue instant in Bolivia time")
	}
	for _, utc := range []string{"17/11/2026", "02:30"} {
		if bytes.Contains(data, []byte(utc)) {
			t.Fatalf("the header still states the UTC instant: found %q", utc)
		}
	}
	// The expiry follows the same calendar: twelve months from 16-11-2026 is 16-11-2027, and the
	// day the sale was made does not shift with it.
	if !bytes.Contains(data, []byte("16-11-2027")) {
		t.Fatal("the expiry does not follow the Bolivia day of the issue instant")
	}
}

// TestRenderNamesTheIssuingUser pins S8: the header block names the user the sale is issued by.
func TestRenderNamesTheIssuingUser(t *testing.T) {
	doc := smallDocument()
	doc.UserName = "Sebastián Velasquez"

	data := renderOK(t, doc)
	if !bytes.Contains(data, []byte("Usuario: Sebasti\xe1n Velasquez")) {
		t.Fatal("the certificate does not name the issuing user")
	}
	// The user is a header fact, drawn once on a one-page document and never a row of the table.
	if got := bytes.Count(data, []byte("Usuario:")); got != 1 {
		t.Fatalf("the user label rendered %d times, want exactly one", got)
	}
}

// TestRenderOmitsTheUserWhenTheAccountIsGone pins the other side of S8: an account record that no
// longer exists names nobody, so the line is not drawn at all. It is never "No registrado" and
// never an invented string, and the rest of the header stays as it was.
func TestRenderOmitsTheUserWhenTheAccountIsGone(t *testing.T) {
	doc := smallDocument()
	doc.UserName = ""

	data := renderOK(t, doc)
	if bytes.Contains(data, []byte("Usuario")) {
		t.Fatal("a sale whose account is gone must not draw the user line")
	}
	for _, invented := range []string{"No registrado", "Desconocido", "Sin usuario", "N/A"} {
		if bytes.Contains(data, []byte(invented)) {
			t.Fatalf("the certificate invented a user value: %q", invented)
		}
	}
	// The rest of the header block is untouched: the branch, the number and the date still print.
	for _, want := range []string{"Sucursal: Sucursal Centro", "Garant\xeda N\xb0 2-000007", "Fecha y hora:"} {
		if !bytes.Contains(data, []byte(want)) {
			t.Fatalf("a document without a user lost %q", want)
		}
	}
}

// TestRenderKeepsTheUserOnEveryPage pins that the user is header furniture like the branch and the
// warranty number: a loose sheet still says who issued the document.
func TestRenderKeepsTheUserOnEveryPage(t *testing.T) {
	doc := linesDocument(40)
	doc.UserName = "Sebastián Velasquez"

	data := renderOK(t, doc)
	pages := pageCount(data)
	if pages < 2 {
		t.Fatalf("the fixture rendered on %d page(s), want more than one", pages)
	}
	if got := bytes.Count(data, []byte("Usuario: Sebasti\xe1n Velasquez")); got != pages {
		t.Fatalf("the user rendered %d times on %d page(s), want once per page", got, pages)
	}
}
