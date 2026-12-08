package proforma_test

import (
	"bytes"
	"regexp"
	"strings"
	"testing"
)

// TestRenderNamesTheIssuingUser pins S8 on the quote: the header block names the user the
// document is issued by, beside the branch and the two dates.
func TestRenderNamesTheIssuingUser(t *testing.T) {
	doc := smallDocument()
	doc.UserName = "Sebastián Velasquez"

	data := renderOK(t, doc)
	dumpPDF(t, data)
	if !bytes.Contains(data, []byte("Usuario: Sebasti\xe1n Velasquez")) {
		t.Fatal("the quote does not name the issuing user")
	}
	if got := bytes.Count(data, []byte("Usuario:")); got != 1 {
		t.Fatalf("the user label rendered %d times, want exactly one", got)
	}
	if !strings.Contains(drawn(data), "Usuario: Sebastián Velasquez") {
		t.Fatalf("the drawn text of the sheet lost the user:\n%s", drawn(data))
	}
}

// TestRenderOmitsTheUserWhenTheAccountIsGone pins the absence that is not a placeholder: an
// account that no longer exists names nobody, so the line is not drawn at all.
func TestRenderOmitsTheUserWhenTheAccountIsGone(t *testing.T) {
	doc := smallDocument()
	doc.UserName = ""

	data := renderOK(t, doc)
	if bytes.Contains(data, []byte("Usuario")) {
		t.Fatal("a quote whose account is gone must not draw the user line")
	}
	for _, invented := range []string{"No registrado", "Desconocido", "Sin usuario", "N/A"} {
		if bytes.Contains(data, []byte(invented)) {
			t.Fatalf("the quote invented a user value: %q", invented)
		}
	}
	// The rest of the header stays as it was: the branch, the number and the two dates print.
	text := drawn(data)
	for _, want := range []string{"Sucursal A", "PF-2-000012", "06/12/2026 · 10:04", "21/12/2026"} {
		if !strings.Contains(text, want) {
			t.Fatalf("a document without a user lost %q:\n%s", want, text)
		}
	}
}

// drawnAfter returns the drawn string of the text operator that follows the first drawing of
// anchor in the uncompressed content stream: the line the paper writes right after it.
func drawnAfter(t *testing.T, stream, anchor string) string {
	t.Helper()
	at := strings.Index(stream, "("+anchor+")Tj")
	if at < 0 {
		t.Fatalf("the stream never draws %q", anchor)
	}
	match := regexp.MustCompile(`\(([^()]*)\)Tj`).FindStringSubmatch(stream[at+len(anchor)+4:])
	if match == nil {
		t.Fatalf("the stream draws nothing after %q", anchor)
	}
	return match[1]
}

// TestRenderPrintsTheBranchNameAlone pins S9: the small print under the brand is the branch
// name and nothing else, because a branch has a name and no address or phone in this system.
func TestRenderPrintsTheBranchNameAlone(t *testing.T) {
	stream := contentStream(t, renderOK(t, smallDocument()))
	if got := drawnAfter(t, stream, "Luson"); got != "Sucursal A" {
		t.Fatalf("the line under the brand is %q, want the branch name alone", got)
	}
}
