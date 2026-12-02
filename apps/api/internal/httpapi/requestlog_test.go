package httpapi

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// S1 · one line when a request arrives and one when it ends, with the method, the path without its
// query, the status the handler answered and how long it took. The point of the instrument is a failing
// end-to-end run that leaves a trace on the server: an interrupted request shows its start and no end,
// and a slow one shows a duration nobody has to guess.
func TestRequestLogRecordsOneLinePerRequestWithoutItsSecrets(t *testing.T) {
	var out strings.Builder
	inside := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusCreated)
		_, _ = w.Write([]byte("ok"))
	})
	handler := RequestLog(&out, inside)

	request := httptest.NewRequest(http.MethodPost, "/api/warranty-cases/7/advance?token=query-secret", strings.NewReader("motivo=Sale+al+Almac%C3%A9n&password=body-secret"))
	request.Header.Set("X-CSRF-Token", "header-secret")
	request.Header.Set("Cookie", "session=cookie-secret")
	handler.ServeHTTP(httptest.NewRecorder(), request)

	logged := out.String()
	lines := strings.Split(strings.TrimRight(logged, "\n"), "\n")
	if len(lines) != 2 {
		t.Fatalf("expected two lines for one request, got %d: %q", len(lines), logged)
	}

	// The arrival: the method and the path, and nothing the request carried.
	if !strings.Contains(lines[0], "POST") || !strings.Contains(lines[0], "/api/warranty-cases/7/advance") {
		t.Fatalf("arrival line does not name the request: %q", lines[0])
	}
	// The end: the status the handler wrote and a duration.
	if !strings.Contains(lines[1], "201") {
		t.Fatalf("end line does not carry the status: %q", lines[1])
	}
	if !strings.Contains(lines[1], "ms") && !strings.Contains(lines[1], "µs") {
		t.Fatalf("end line does not carry a duration: %q", lines[1])
	}

	// Neither the query, nor a header, nor a body: a log that records what a request carried is a log
	// that records the credentials of everyone who used the counter.
	for _, secret := range []string{"query-secret", "body-secret", "header-secret", "cookie-secret", "?"} {
		if strings.Contains(logged, secret) {
			t.Fatalf("the log records %q, which the request carried:\n%s", secret, logged)
		}
	}
}

// S1 · a status is the handler's answer and not a default: a request that writes nothing used 200, and
// one that writes a code keeps it.
func TestRequestLogKeepsTheStatusTheHandlerAnswered(t *testing.T) {
	for _, status := range []int{http.StatusOK, http.StatusNoContent, http.StatusTeapot, http.StatusInternalServerError} {
		var out strings.Builder
		handler := RequestLog(&out, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if status != http.StatusOK {
				w.WriteHeader(status)
				return
			}
			_, _ = w.Write([]byte("ok"))
		}))
		handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/api/cash", nil))
		if want := http.StatusText(status); want != "" && !strings.Contains(out.String(), itoa(status)) {
			t.Fatalf("status %d missing from the log: %q", status, out.String())
		}
	}
}

// itoa keeps the assertion readable without pulling a formatter into a test that only compares digits.
func itoa(value int) string {
	if value == 0 {
		return "0"
	}
	digits := make([]byte, 0, 3)
	for value > 0 {
		digits = append([]byte{byte('0' + value%10)}, digits...)
		value /= 10
	}
	return string(digits)
}

// S1 · one request, one line. A path is what a caller wrote: an encoded break in it decodes into a real
// break in r.URL.Path, and a log that prints it raw lets a client write lines the server never wrote.
func TestRequestLogKeepsOneLineWhenThePathCarriesABreak(t *testing.T) {
	var out strings.Builder
	handler := RequestLog(&out, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/api/x%0AFAKE%20200%200s", nil))
	lines := strings.Split(strings.TrimRight(out.String(), "\n"), "\n")
	if len(lines) != 2 {
		t.Fatalf("one request produced %d lines: %q", len(lines), out.String())
	}
}
