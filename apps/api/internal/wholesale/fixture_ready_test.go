package wholesale_test

import (
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"strconv"
	"testing"
	"time"
)

// This file makes the package wait for the shared PostgreSQL fixture to actually serve
// before it admits it.
//
// The defect it closes: the fixture is announced ready as soon as `pg_isready` succeeds
// *inside* the container, and that check speaks over the unix socket. The postgres image
// starts a temporary server for its init scripts with `listen_addresses=”` — unix socket
// only — then shuts it down and starts the real postmaster, which is the one that listens
// on 5432. Measured on this host, port 5432 is refused for 2.0-3.9 s from container start,
// and a health check was observed reporting `accepting connections` while the real
// postmaster had not logged `listening on IPv4 address "0.0.0.0"` yet. When that happens
// `up` writes the manifest and returns with nothing listening on 5432, and every database
// test that connects into the remaining window gets, verbatim:
//
//	failed to connect to `user=luson_test database=luson_test`: 172.20.0.2:5432 (172.20.0.2):
//	dial error: dial tcp 172.20.0.2:5432: connect: connection refused
//
// The connection never reaches PostgreSQL, so the server logs nothing and the cause is
// invisible; testpg.Open connects exactly once and reports it without the error. A refused
// dial is therefore not a database failure and must never be reported as one: the package
// waits for the server to serve first.
//
// Nothing here manages Docker, reads a credential or relaxes the admission: it waits for
// the very address the admission then verifies, and the admission still fails closed on
// everything else.
const (
	// fixtureManifestEnv is the manifest the shared fixture publishes and testpg admits,
	// stated here so this wait reads the document the admission reads.
	fixtureManifestEnv = "LUSON_TEST_PG_MANIFEST"

	// fixtureServingBudget bounds the wait. The window this closes is under a second on a
	// warm host and was measured at 3.9 s from container start, so a fixture that does not
	// serve in this budget is not a slow fixture, it is a broken one, and the wait says so
	// with the last refusal it saw.
	fixtureServingBudget = 15 * time.Second
	// fixturePollGap is the pause between two refused probes.
	fixturePollGap = 20 * time.Millisecond
	// fixtureConfirmGap is the space between the two probes that must both be answered once
	// the wait had to wait, so a server that accepts and then goes away is not mistaken for
	// a serving fixture. It is only paid on the waited path.
	fixtureConfirmGap = 100 * time.Millisecond
	// fixtureDialTimeout and fixtureReadTimeout bound one probe.
	fixtureDialTimeout = 250 * time.Millisecond
	fixtureReadTimeout = 750 * time.Millisecond
)

// sslRequest is the eight-byte PostgreSQL SSLRequest: length 8 and code 80877103. A
// postmaster that is processing connections answers it with one byte ('S' or 'N') before
// any authentication happens, which is what makes it a readiness probe that needs no
// credential and leaves no session behind.
var sslRequest = []byte{0, 0, 0, 8, 0x04, 0xd2, 0x16, 0x2f}

// waitFixtureServing blocks until the admitted fixture answers the PostgreSQL protocol on
// its own address, so no test of this package races the container's second start. It is
// inert without a manifest, which is the local outcome the package already has: the database
// tests then fail closed at testpg.Open.
func waitFixtureServing(t *testing.T) {
	t.Helper()
	address, ok := fixtureAddress(t)
	if !ok {
		return
	}
	waited, refused, err := awaitServing(address, fixtureServingBudget)
	if err != nil {
		t.Fatalf("%v", err)
	}
	if refused > 0 {
		// Only a run that really had to wait says so: the fixture published itself ready
		// while nothing listened on 5432 yet, and this wait is what kept the package from
		// connecting into that window.
		t.Logf("waited %s (%d refused probes) for the fixture to serve PostgreSQL at %s",
			waited.Round(time.Millisecond), refused, address)
	}
}

// fixtureAddress reads the address of the fixture the admission will verify. The second
// result is false when no manifest is set, which is the package's local no-fixture case.
func fixtureAddress(t *testing.T) (string, bool) {
	t.Helper()
	path := os.Getenv(fixtureManifestEnv)
	if path == "" {
		return "", false
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("the fixture manifest is unreadable: %v", err)
	}
	var manifest struct {
		Container struct {
			IP   string `json:"ip"`
			Port int    `json:"port"`
		} `json:"container"`
	}
	if err := json.Unmarshal(data, &manifest); err != nil {
		t.Fatalf("the fixture manifest is not the admitted document: %v", err)
	}
	if manifest.Container.IP == "" || manifest.Container.Port <= 0 {
		t.Fatalf("the fixture manifest names no server address")
	}
	return net.JoinHostPort(manifest.Container.IP, strconv.Itoa(manifest.Container.Port)), true
}

// awaitServing probes address until it serves PostgreSQL or budget expires. It returns how
// long it waited, how many probes were refused, and an error naming the address and the last
// refusal when the server never served.
func awaitServing(address string, budget time.Duration) (time.Duration, int, error) {
	start := time.Now()
	refused := 0
	var last error
	for time.Since(start) < budget {
		err := probePostgres(address)
		switch {
		case err == nil && refused == 0:
			// A server that served the first probe is the ordinary run: nothing to confirm.
			return time.Since(start), 0, nil
		case err == nil:
			// The wait had to wait, so it confirms: a postmaster that accepted and then went
			// away again is not a serving fixture.
			time.Sleep(fixtureConfirmGap)
			if confirmed := probePostgres(address); confirmed == nil {
				return time.Since(start), refused, nil
			} else {
				last = confirmed
				refused++
			}
		default:
			last = err
			refused++
		}
		time.Sleep(fixturePollGap)
	}
	if last == nil {
		return time.Since(start), refused, fmt.Errorf("the fixture at %s did not answer within %s", address, budget)
	}
	return time.Since(start), refused,
		fmt.Errorf("the fixture did not serve PostgreSQL at %s within %s: %w", address, budget, last)
}

// probePostgres reports whether the server at address is serving: it opens one connection,
// sends the SSLRequest and requires the one-byte answer a postmaster that is processing
// connections sends before authentication. A refusal, a timeout or an ErrorResponse (the
// "starting up" answer) is not serving.
func probePostgres(address string) error {
	conn, err := net.DialTimeout("tcp", address, fixtureDialTimeout)
	if err != nil {
		return err
	}
	defer conn.Close()
	if err := conn.SetDeadline(time.Now().Add(fixtureReadTimeout)); err != nil {
		return err
	}
	if _, err := conn.Write(sslRequest); err != nil {
		return err
	}
	answer := make([]byte, 1)
	if _, err := io.ReadFull(conn, answer); err != nil {
		return err
	}
	if answer[0] != 'S' && answer[0] != 'N' {
		return fmt.Errorf("the server answered the SSLRequest with %q", answer)
	}
	return nil
}
