package wholesale_test

import (
	"bytes"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// reserveAddress returns an address nothing listens on. Binding port 0 and closing the
// listener is the exact state of the fixture while its postmaster is not up yet: the
// address exists, the connection is refused.
func reserveAddress(t *testing.T) string {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("the pinning fixture could not reserve an address: %v", err)
	}
	address := listener.Addr().String()
	listener.Close()
	return address
}

// standIn is what a stand-in postmaster recorded while the probe talked to it.
type standIn struct {
	connections  atomic.Int64
	wrongRequest atomic.Bool
}

// serveHandshake runs a stand-in postmaster on a free address that answers every connection
// with answer, or holds it open and answers nothing when silent is set. It returns the
// address it serves on and the func that stops it.
func serveHandshake(t *testing.T, answer byte, silent bool) (string, *standIn, func()) {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("the pinning fixture could not listen: %v", err)
	}
	record := &standIn{}
	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			go answerOnce(conn, answer, silent, record)
		}
	}()
	return listener.Addr().String(), record, func() {
		listener.Close()
		<-done
	}
}

// answerOnce answers one probe the way a postmaster that is processing connections does.
func answerOnce(conn net.Conn, answer byte, silent bool, record *standIn) {
	defer conn.Close()
	record.connections.Add(1)
	request := make([]byte, len(sslRequest))
	if _, err := io.ReadFull(conn, request); err != nil {
		return
	}
	if !bytes.Equal(request, sslRequest) {
		record.wrongRequest.Store(true)
		return
	}
	if silent {
		time.Sleep(fixtureConfirmGap)
		return
	}
	_, _ = conn.Write([]byte{answer})
}

// TestFixtureProbeRejectsWhatIsNotPostgres pins the readiness signal the package waits for:
// a closed port, a port that accepts and never answers and an answer that is not the
// PostgreSQL handshake are all "not ready", and only a postmaster that answers the
// SSLRequest is. It pins the request itself too, so the probe keeps speaking the protocol
// instead of something a listener on 5432 might accept by accident.
func TestFixtureProbeRejectsWhatIsNotPostgres(t *testing.T) {
	closed := reserveAddress(t)
	if err := probePostgres(closed); err == nil {
		t.Fatalf("%s must not be ready: nothing listens there", closed)
	}

	for name, test := range map[string]struct {
		answer  byte
		silent  bool
		wantErr bool
	}{
		"answers_the_handshake": {answer: 'S'},
		"refuses_ssl":           {answer: 'N'},
		"error_response":        {answer: 'E', wantErr: true},
		"accepts_and_is_silent": {silent: true, wantErr: true},
	} {
		t.Run(name, func(t *testing.T) {
			address, record, stop := serveHandshake(t, test.answer, test.silent)
			defer stop()
			err := probePostgres(address)
			if test.wantErr && err == nil {
				t.Fatalf("the probe accepted %q as a serving postmaster", test.answer)
			}
			if !test.wantErr && err != nil {
				t.Fatalf("the probe refused a serving postmaster: %v", err)
			}
			if record.wrongRequest.Load() {
				t.Fatalf("the probe did not send the eight-byte SSLRequest")
			}
		})
	}
}

// TestFixtureWaitWaitsForAServerThatServesLate is the defect itself: the fixture can publish
// itself ready while nothing listens on 5432 yet. The wait must not answer with a connection
// into that closed port; it must return only once the server serves, and it must report that
// it had to wait.
func TestFixtureWaitWaitsForAServerThatServesLate(t *testing.T) {
	address := reserveAddress(t)
	const delay = 150 * time.Millisecond
	record := &standIn{}
	started := make(chan error, 1)
	go func() {
		time.Sleep(delay)
		listener, err := net.Listen("tcp", address)
		if err != nil {
			started <- err
			return
		}
		started <- nil
		defer listener.Close()
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			go answerOnce(conn, 'N', false, record)
		}
	}()

	waited, refused, err := awaitServing(address, 5*time.Second)
	if err != nil {
		t.Fatalf("the wait failed on a server that started serving: %v", err)
	}
	if err := <-started; err != nil {
		t.Fatalf("the pinning server could not listen: %v", err)
	}
	if waited < delay {
		t.Fatalf("the wait returned after %s, before the server existed (%s): it connected into a closed port",
			waited, delay)
	}
	if refused == 0 {
		t.Fatalf("the wait reported no refusal, so it never exercised the window it exists for")
	}
	if record.connections.Load() == 0 {
		t.Fatalf("the wait returned without the server ever answering a probe")
	}
	if record.wrongRequest.Load() {
		t.Fatalf("the wait did not send the eight-byte SSLRequest")
	}
}

// TestFixtureWaitFailsWhenTheFixtureNeverServes bounds the wait: a fixture that never serves
// is reported with the address and the refusal it observed instead of blocking the suite or
// being admitted.
func TestFixtureWaitFailsWhenTheFixtureNeverServes(t *testing.T) {
	address := reserveAddress(t)
	budget := 150 * time.Millisecond
	start := time.Now()
	waited, _, err := awaitServing(address, budget)
	elapsed := time.Since(start)
	if err == nil {
		t.Fatalf("the wait admitted %s, where nothing listens", address)
	}
	if elapsed < budget || waited < budget {
		t.Fatalf("the wait gave up after %s, before its %s budget: %v", elapsed, budget, err)
	}
	if !strings.Contains(err.Error(), address) {
		t.Fatalf("the error does not name the address it waited for: %v", err)
	}
	if !strings.Contains(err.Error(), "connection refused") {
		t.Fatalf("the error does not carry the refusal it observed: %v", err)
	}
}

// TestFixtureWaitDoesNotDelayAServingFixture keeps the wait free for the ordinary run: a
// fixture that already serves is admitted after a single probe, without the confirming pause
// the waited path needs.
func TestFixtureWaitDoesNotDelayAServingFixture(t *testing.T) {
	address, record, stop := serveHandshake(t, 'S', false)
	defer stop()
	waited, refused, err := awaitServing(address, 5*time.Second)
	if err != nil {
		t.Fatalf("the wait refused a serving postmaster: %v", err)
	}
	if refused != 0 {
		t.Fatalf("a serving postmaster was refused %d times before it answered", refused)
	}
	if waited > fixtureConfirmGap/2 {
		t.Fatalf("the wait cost %s on a server that already serves; it must be one probe", waited)
	}
	if got := record.connections.Load(); got != 1 {
		t.Fatalf("the wait opened %d probes on a serving fixture, expected exactly one", got)
	}
}

// TestFixtureAddressReadsTheAdmittedManifest pins both ends of the wait's input: without a
// manifest it is inert, which is the package's local outcome (the database tests fail closed
// at testpg.Open), and with one it waits on the address that manifest names.
func TestFixtureAddressReadsTheAdmittedManifest(t *testing.T) {
	t.Setenv(fixtureManifestEnv, "")
	if address, ok := fixtureAddress(t); ok {
		t.Fatalf("without a manifest the wait is inert, got address %q", address)
	}

	path := filepath.Join(t.TempDir(), "manifest.json")
	if err := os.WriteFile(path, []byte(`{"container":{"ip":"172.20.0.7","port":5432}}`), 0o600); err != nil {
		t.Fatalf("the pinning manifest could not be written: %v", err)
	}
	t.Setenv(fixtureManifestEnv, path)
	address, ok := fixtureAddress(t)
	if !ok {
		t.Fatalf("the wait ignored an admitted manifest")
	}
	if address != "172.20.0.7:5432" {
		t.Fatalf("the wait reads %q, expected the address of the manifest", address)
	}
}
