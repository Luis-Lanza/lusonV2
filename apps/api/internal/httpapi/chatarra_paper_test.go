package httpapi

import (
	"net/http"
	"strconv"
	"strings"
	"testing"
)

func chatarraPaperSale(t *testing.T, f *chatarraHTTPFixture, buyer int64, key string) int64 {
	t.Helper()
	body := `{"operation_key":` + quote(key) + `,"buyer_id":` + strconv.FormatInt(buyer, 10) +
		`,"scrap_lines":[{"material_id":1,"kg":"12.500","price_per_kg":"1200.00"},` +
		`{"material_id":3,"kg":"3.000","price_per_kg":"900.00"}],` +
		`"used_lines":[{"model":"NS60ZL","units":4,"price_per_unit":"8000.00"}]}`
	w := f.serve(t, f.request(1, http.MethodPost, "/api/chatarra/sales", body))
	record := chatarraObject(t, w, 201)
	return chatarraID(t, record)
}

// TestChatarraSalePaper proves the printable paper route of a CH sale and its negative
// counter-document: warehouse-admin gated, PDF download with its own ASCII file name,
// the whole document and its negative correction, and the same strict failures as the
// wholesale paper route (S6, S8).
func TestChatarraSalePaper(t *testing.T) {
	f := chatarraHTTPFixtureNew(t)
	f.closing(t, "closed", map[string]string{"NS60ZL": "6"},
		map[int]string{1: "15.000", 3: "5.000"})
	buyer := f.buyer(t, "Recicladora del Sur")
	saleID := chatarraPaperSale(t, f, buyer, "http-chatarra-paper-0001")
	salePath := "/api/chatarra/sales/" + strconv.FormatInt(saleID, 10) + "/paper"

	w := f.serve(t, f.request(1, http.MethodGet, salePath, ""))
	if w.Code != http.StatusOK {
		t.Fatalf("GET paper answered %d %s", w.Code, w.Body.String())
	}
	if got := w.Header().Get("Content-Type"); got != "application/pdf" {
		t.Fatalf("paper Content-Type = %q", got)
	}
	if got := w.Header().Get("Content-Disposition"); got != `attachment; filename="venta-chatarra-CH-000001.pdf"` {
		t.Fatalf("paper Content-Disposition = %q", got)
	}
	if got := w.Header().Get("Content-Length"); got != strconv.Itoa(w.Body.Len()) {
		t.Fatalf("paper Content-Length = %q, body = %d bytes", got, w.Body.Len())
	}
	pdf := w.Body.Bytes()
	if !strings.HasPrefix(string(pdf), "%PDF-") {
		t.Fatalf("paper is not a PDF: %q", string(pdf[:min(len(pdf), 16)]))
	}
	for _, want := range []string{
		"CH-000001", "Recicladora del Sur", "Marta Quispe",
		"12,500 kg", "$ 1.200", "$ 15.000", "NS60ZL", "4 u.", "$ 8.000", "$ 32.000",
		"$ 49.700", "Este documento no es una factura fiscal ni un comprobante de venta.",
	} {
		if !strings.Contains(string(pdf), want) {
			t.Errorf("paper does not contain %q", want)
		}
	}

	// The negative counter-document keeps its own number and file name.
	w = f.serve(t, f.request(1, http.MethodPost, "/api/chatarra/sales/"+
		strconv.FormatInt(saleID, 10)+"/corrections",
		`{"operation_key":"http-chatarra-paper-corr-0001","motive":"se cargó de más"}`))
	corr := chatarraObject(t, w, 201)
	corrID := chatarraID(t, corr)
	corrPath := "/api/chatarra/sales/" + strconv.FormatInt(corrID, 10) + "/paper"
	w = f.serve(t, f.request(1, http.MethodGet, corrPath, ""))
	if w.Code != http.StatusOK {
		t.Fatalf("GET counter paper answered %d %s", w.Code, w.Body.String())
	}
	if got := w.Header().Get("Content-Disposition"); got != `attachment; filename="venta-chatarra-CH-000001-C.pdf"` {
		t.Fatalf("counter paper Content-Disposition = %q", got)
	}
	if !strings.Contains(w.Body.String(), "CH-000001-C") ||
		!strings.Contains(w.Body.String(), "Contradocumento negativo") ||
		!strings.Contains(w.Body.String(), "Motivo: se carg\xf3 de m\xe1s") ||
		!strings.Contains(w.Body.String(), "-$ 49.700") {
		t.Fatalf("counter paper lost its negative correction: %s", w.Body.String())
	}

	// A route that carries no query string refuses one, and only GET is served.
	for name, r := range map[string]*http.Request{
		"query":        f.request(1, http.MethodGet, salePath+"?x=1", ""),
		"bare_query":   f.request(1, http.MethodGet, salePath+"?", ""),
		"method":       f.request(1, http.MethodPost, salePath, ""),
		"noncanonical": f.request(1, http.MethodGet, "/api/chatarra/sales/01/paper", ""),
		"unknown":      f.request(1, http.MethodGet, "/api/chatarra/sales/9999/paper", ""),
		"ambiguous":    f.request(1, http.MethodGet, "/api/chatarra/sales/"+strconv.FormatInt(saleID, 10)+"//paper", ""),
		"old_suffix":   f.request(1, http.MethodGet, "/api/chatarra/sales/"+strconv.FormatInt(saleID, 10)+"/sale.pdf", ""),
	} {
		switch name {
		case "method":
			w = f.serve(t, r)
			expectTransferError(t, w, 405, "method_not_allowed")
			if got := w.Header().Get("Allow"); got != "GET" {
				t.Fatalf("paper Allow = %q, want GET", got)
			}
		case "query", "bare_query", "noncanonical":
			f.rejected(t, r, 400, "invalid_request")
		case "unknown", "ambiguous", "old_suffix":
			f.rejected(t, r, 404, "not_found")
		}
	}

	// Authority precedes everything, and an unauthenticated caller reads nothing.
	w = f.serve(t, f.request(2, http.MethodGet, salePath, ""))
	expectTransferError(t, w, 403, "forbidden")
	w = f.serve(t, f.request(2, http.MethodPost, salePath, ""))
	expectTransferError(t, w, 403, "forbidden")
	w = f.serve(t, f.request(0, http.MethodGet, salePath, ""))
	expectTransferError(t, w, 401, "unauthenticated")

}
