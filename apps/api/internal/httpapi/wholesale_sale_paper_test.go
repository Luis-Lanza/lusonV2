package httpapi

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strconv"
	"strings"
	"testing"

	"luson/api/internal/auth"
	"luson/api/internal/wholesale"
)

// wholesaleSalePaperPath is the printable Carta of one sale: a literal suffix of the {id}
// pattern, so the document id is still one segment (S15).
const wholesaleSalePaperPath = "/sale.pdf"

// salePaperTextOp captures the literal strings of the text-showing operators of the downloaded
// page: the words the paper actually draws.
var salePaperTextOp = regexp.MustCompile(`\(([^()]*)\)\s*Tj`)

// salePaperDrawn is the drawn text of a downloaded sheet in one line, decoded from the code
// page of the core font.
func salePaperDrawn(data []byte) string {
	var b strings.Builder
	for _, match := range salePaperTextOp.FindAllSubmatch(data, -1) {
		for _, c := range match[1] {
			b.WriteRune(rune(c))
		}
		b.WriteByte(' ')
	}
	return strings.Join(strings.Fields(b.String()), " ")
}

// TestWholesaleSalePaperFilename pins the stable download name of the paper (S9): the
// warehouse's own number, ASCII only, so two documents never share a file name and a client
// saves the document it is looking at.
func TestWholesaleSalePaperFilename(t *testing.T) {
	for _, test := range []struct{ number, want string }{
		{"VM-1-000001", "venta-mayorista-VM-1-000001.pdf"},
		{"VM-1-000123", "venta-mayorista-VM-1-000123.pdf"},
		{"VM-12-000999", "venta-mayorista-VM-12-000999.pdf"},
	} {
		name, ok := wholesaleSalePaperFilename(test.number)
		if !ok || name != test.want {
			t.Fatalf("%q must name the file %q, got %q %v", test.number, name, name, ok)
		}
	}
	// A number that is not the warehouse's own series cannot name a file: a branch sale, a
	// quote, a path, an empty value and an oversized value all fail closed.
	for _, number := range []string{"", " ", "2-000001", "PF-2-000012", "VM-1-00001",
		"VM-1-000001/../x", "../VM-1-000001", "VM-1-000001\n", "venta-mayorista"} {
		if name, ok := wholesaleSalePaperFilename(number); ok {
			t.Fatalf("%q must not name a file, got %q", number, name)
		}
	}
}

// brokenPaperStore is the real store with its paper reader replaced: the document it hands the
// renderer is one the paper refuses, so the route answers service_unavailable instead of half
// a sheet. Everything else is the real store, so the session and the document are the ones a
// caller really has.
type brokenPaperStore struct{ *wholesale.Store }

func (s brokenPaperStore) ReadSalePaper(ctx context.Context, actor auth.Identity,
	id int64) (wholesale.SalePaper, error) {
	document, err := s.Store.ReadSalePaper(ctx, actor, id)
	if err != nil {
		return wholesale.SalePaper{}, err
	}
	// The warehouse that issues the paper is unreadable, which is a document no renderer can
	// print: the sheet either says who issues it or it is not printed at all (S15).
	document.Issuer = " "
	return document, nil
}

// TestWholesaleSalePaperOverPostgreSQL proves the paper on the admitted fixture: the warehouse
// downloads the Carta sheet of an issued sale with the values the database persisted, the
// stable file name and the headers a download needs; the same sheet of a cancelled sale states
// the cancellation and its motive; an unknown sale is not found; a branch is refused; and a
// renderer that refuses the document answers service_unavailable.
func TestWholesaleSalePaperOverPostgreSQL(t *testing.T) {
	f := wholesaleSalesFixture(t)
	f.pricedBattery(t, 1, "84000.00")
	f.pricedBattery(t, 2, "98000.00")
	norte := f.created(t, "Ferretería San Jorge", "3 344 1120", "1842905011",
		"Av. Grigotá 780 · Santa Cruz")
	w := f.serve(t, f.request(1, http.MethodPost, wholesaleSaleRoutePath,
		saleIssueBody(norte, "90000.00",
			`[{"variant_id":1,"quantity":6},{"variant_id":2,"quantity":2}]`)))
	saleDetail(t, w, http.StatusCreated)
	// The account that registered the sale is named on the paper, as the certificate names it:
	// the warehouse's own account carries the display name of the installation (S15).
	if _, err := f.p.Exec(f.ctx, `UPDATE auth_accounts SET display_name='Almacén' WHERE id=1`); err != nil {
		t.Fatalf("the paper fixture could not name the warehouse account: %v", err)
	}
	path := wholesaleSaleRoutePath + "/1" + wholesaleSalePaperPath

	// The download is the whole paper: a PDF named after the number the database allocated.
	w = f.serve(t, f.request(1, http.MethodGet, path, ""))
	if w.Code != http.StatusOK {
		t.Fatalf("the warehouse downloads the paper of its sale: %d %s", w.Code, w.Body.String())
	}
	for header, want := range map[string]string{
		"Content-Type":           "application/pdf",
		"Content-Disposition":    `attachment; filename="venta-mayorista-VM-1-000001.pdf"`,
		"Content-Length":         strconv.Itoa(w.Body.Len()),
		"Cache-Control":          "no-store",
		"X-Content-Type-Options": "nosniff",
	} {
		if got := w.Header().Get(header); got != want {
			t.Fatalf("%s = %q, want %q", header, got, want)
		}
	}
	pdf := w.Body.Bytes()
	if !bytes.HasPrefix(pdf, []byte("%PDF-")) {
		t.Fatalf("the paper is not a PDF: %q", string(pdf[:min(16, len(pdf))]))
	}
	text := salePaperDrawn(pdf)
	for _, want := range []string{
		"Luson",
		"Almacén",              // the issuer, from locations.name of the sale's own location (S15)
		"Venta mayorista",      //
		"VM-1-000001",          // the series number, in large type
		"Emitida",              //
		"Usuario: ",            // the account that registered it
		"Ferretería San Jorge", // the business of the registry
		"1842905011",           //
		"3 344 1120",           //
		"Av. Grigotá 780 · Santa Cruz",
		"Bs 84.000,00",        // the frozen wholesale unit price of the line
		"Bs 504.000,00",       // its subtotal, six pieces of it
		"35 Ah · Polaridad L", // the two variants of one model, told apart by its polarity
		"35 Ah · Polaridad R", //
		"Bs 168.000,00",       // the subtotal of the two pieces of the other variant
		"Total de la venta",
		"Bs 672.000,00", // the money of the whole document
		"Cobrado",
		"Bs 90.000,00", // what the business paid on the spot
		"Saldo a cuenta",
		"Bs 582.000,00", // what is left, `Bs` formatted (S16)
		"Este documento no es una factura fiscal ni un comprobante de venta.",
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("the downloaded paper does not draw %q:\n%s", want, text)
		}
	}
	// The paper is a document of quantities: it never names a serial or a warranty (S13), and the
	// box that stated the sale carries no warranty left the sheet, so none of its wording is
	// drawn either.
	for _, absent := range []string{"serial", "warranty", "Serie", "Garantía:", "Sin garantía",
		"sin garantía", "números de serie"} {
		if strings.Contains(text, absent) {
			t.Fatalf("the downloaded paper carries %q:\n%s", absent, text)
		}
	}

	// A cancelled sale keeps its paper, and the sheet states the cancellation and its motive.
	w = f.serve(t, f.request(1, http.MethodPost, wholesaleSaleRoutePath+"/1/cancellation",
		`{"motive":"el negocio devolvió la mercadería"}`))
	saleDetail(t, w, http.StatusOK)
	w = f.serve(t, f.request(1, http.MethodGet, path, ""))
	if w.Code != http.StatusOK {
		t.Fatalf("a cancelled sale keeps its paper: %d %s", w.Code, w.Body.String())
	}
	cancelled := salePaperDrawn(w.Body.Bytes())
	for _, want := range []string{"Venta cancelada", "el negocio devolvió la mercadería"} {
		if !strings.Contains(cancelled, want) {
			t.Fatalf("the cancelled paper does not draw %q:\n%s", want, cancelled)
		}
	}
	// A cancelled sheet states no warranty wording either.
	for _, absent := range []string{"Sin garantía", "sin garantía", "números de serie"} {
		if strings.Contains(cancelled, absent) {
			t.Fatalf("the cancelled paper carries %q:\n%s", absent, cancelled)
		}
	}

	// An unknown document is not found, an ambiguous identity is an invalid request and the
	// route admits one method with no query string.
	f.rejectedSale(t, f.request(1, http.MethodGet, wholesaleSaleRoutePath+"/99"+wholesaleSalePaperPath, ""),
		404, "not_found")
	f.rejectedSale(t, f.request(1, http.MethodGet, wholesaleSaleRoutePath+"/01"+wholesaleSalePaperPath, ""),
		400, "invalid_request")
	f.rejectedSale(t, f.request(1, http.MethodGet, path+"?page=1", ""), 400, "invalid_request")
	w = f.serve(t, f.request(1, http.MethodPost, path, ""))
	expectTransferError(t, w, 405, "method_not_allowed")
	if got := w.Header().Get("Allow"); got != "GET" {
		t.Fatalf("the paper route must advertise GET, got %q", got)
	}

	// The routes the paper sits beside keep answering exactly what they answered before it was
	// mounted: the document still reads as the JSON detail and the two actions keep their own
	// method, so the new suffix shadows nothing.
	w = f.serve(t, f.request(1, http.MethodGet, wholesaleSaleRoutePath+"/1", ""))
	detail := saleDetail(t, w, http.StatusOK)
	if saleMoneyIn(t, detail["balance"]) != "582000.00" ||
		string(detail["cancelled_at"]) == "null" {
		t.Fatalf("the detail of a cancelled sale changed: %s", w.Body.String())
	}
	w = f.serve(t, f.request(1, http.MethodGet, wholesaleSaleRoutePath+"/1/collections", ""))
	expectTransferError(t, w, 405, "method_not_allowed")
	if got := w.Header().Get("Allow"); got != "POST" {
		t.Fatalf("the collection route must keep advertising POST, got %q", got)
	}

	// A branch account is refused on the route with the same refusal the rest of the warehouse
	// surface gives it, and no session is unauthenticated (S17).
	f.rejectedSale(t, f.request(2, http.MethodGet, path, ""), 403, "forbidden")
	f.rejectedSale(t, f.request(0, http.MethodGet, path, ""), 401, "unauthenticated")

	// A renderer that refuses the document is service_unavailable: the paper is the whole
	// document or nothing, so no half sheet and no empty 200 are served (S15).
	service, err := auth.New(f.p, nil)
	if err != nil {
		t.Fatalf("the paper fixture could not mount a second service: %v", err)
	}
	broken, err := NewWithWholesaleSales(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}), service, f.cfg, brokenPaperStore{Store: wholesale.New(f.p)})
	if err != nil {
		t.Fatalf("the broken renderer could not be mounted: %v", err)
	}
	recorder := httptest.NewRecorder()
	broken.ServeHTTP(recorder, f.request(1, http.MethodGet, path, ""))
	expectTransferError(t, recorder, 503, "service_unavailable")
}
