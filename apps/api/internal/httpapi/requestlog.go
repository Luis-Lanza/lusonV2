package httpapi

import (
	"fmt"
	"io"
	"net/http"
	"time"
)

// RequestLog writes one line when a request arrives and one when it ends, and nothing the request
// carried: the method, the path without its query, the status the handler answered and the time it
// took. It exists because an end-to-end run that fails leaves no trace on the server otherwise -- a
// request that never ended shows its arrival and no end, and a slow one shows a duration nobody has to
// guess from a test timeout.
//
// It writes to whatever it is given and is wired only when asked: a server that is not being diagnosed
// answers exactly as it did before.
func RequestLog(out io.Writer, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		started := time.Now()
		// The escaped path, and nothing else. A query string is what the caller carried -- a token can live
		// there -- and a log that records what a request carried is a log that records the credentials of
		// the counter. The escaped form is also what keeps one request to one line: a path with an encoded
		// break in it decodes into a real break, and printing that raw would let a caller write lines the
		// server never wrote.
		path := r.URL.EscapedPath()
		fmt.Fprintf(out, "%s %s start\n", r.Method, path)
		tracked := &loggedResponse{ResponseWriter: w}
		defer func() {
			status := tracked.status
			if status == 0 {
				// A handler that wrote nothing answered 200: the server's own default, stated here so the
				// line never hides an answer behind a zero.
				status = http.StatusOK
			}
			fmt.Fprintf(out, "%s %s %d %s\n", r.Method, path, status, time.Since(started).Round(time.Microsecond))
		}()
		next.ServeHTTP(tracked, r)
	})
}

// loggedResponse remembers the status the handler answered and otherwise stays out of the way.
type loggedResponse struct {
	http.ResponseWriter
	status int
}

func (w *loggedResponse) WriteHeader(code int) {
	if w.status == 0 {
		w.status = code
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w *loggedResponse) Write(body []byte) (int, error) {
	if w.status == 0 {
		w.status = http.StatusOK
	}
	return w.ResponseWriter.Write(body)
}

// Unwrap lets http.ResponseController reach the writer underneath, and Flush keeps a streaming answer
// streaming: wrapping a screen that is live must not turn it into a buffered one.
func (w *loggedResponse) Unwrap() http.ResponseWriter { return w.ResponseWriter }

func (w *loggedResponse) Flush() {
	if flusher, ok := w.ResponseWriter.(http.Flusher); ok {
		flusher.Flush()
	}
}
