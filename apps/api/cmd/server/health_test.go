package main

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"luson/api/internal/config"
	"luson/api/internal/httpapi"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"testing"
	"time"
)

type pinger func(context.Context) error

func (p pinger) Ping(ctx context.Context) error { return p(ctx) }

func healthHandler(t *testing.T, database httpapi.Pinger) http.Handler {
	t.Helper()
	handler, err := httpapi.NewWithHealth(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.NotFound(w, r)
	}), database)
	if err != nil {
		t.Fatal("health composition failed")
	}
	return handler
}

func healthyPinger() httpapi.Pinger {
	return pinger(func(context.Context) error { return nil })
}

func unhealthyPinger() httpapi.Pinger {
	return pinger(func(context.Context) error { return context.DeadlineExceeded })
}

// probeMode runs the binary the way the image and the compose service do.
func probeMode(t *testing.T, origin, listen, cert, key string) error {
	t.Helper()
	parsed, err := url.Parse(origin)
	if err != nil {
		t.Fatalf("probe fixture origin: %v", err)
	}
	profile := config.Production
	if parsed.Scheme == "http" {
		profile = config.LocalTrial
	}
	t.Setenv("LUSON_PROFILE", string(profile))
	if _, err := config.ParseAuth(profile, origin, listen, cert, key); err != nil {
		t.Fatalf("probe fixture configuration refused: %v", err)
	}
	t.Setenv("LUSON_ORIGIN", origin)
	t.Setenv("LUSON_LISTEN", listen)
	t.Setenv("LUSON_TLS_CERT", cert)
	t.Setenv("LUSON_TLS_KEY", key)
	previous := os.Args
	os.Args = []string{"server", "healthcheck"}
	t.Cleanup(func() { os.Args = previous })
	return run()
}

func TestHealthProbeMode(t *testing.T) {
	for _, tc := range []struct {
		name     string
		database httpapi.Pinger
		status   int
		body     string
		wantErr  bool
	}{
		{"healthy", healthyPinger(), 200, `{"status":"ok"}`, false},
		{"unavailable", unhealthyPinger(), 503, `{"status":"unavailable"}`, true},
		{"other document", healthyPinger(), 200, `{"status":"degraded"}`, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer server.Close()
			addr := server.Listener.Addr().String()
			err := probeMode(t, "http://"+addr, addr, "", "")
			if (err != nil) != tc.wantErr {
				t.Fatalf("probe = %v, want error %t", err, tc.wantErr)
			}
			if err != nil && err.Error() != "health probe unhealthy" && err.Error() != "health probe unavailable" {
				t.Fatalf("probe error is not sanitized: %v", err)
			}
		})
	}
}

func TestHealthProbeListenerDown(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	addr := server.Listener.Addr().String()
	server.Close()
	if err := probeMode(t, "http://"+addr, addr, "", ""); err == nil {
		t.Fatal("probe claimed a healthy answer from a closed listener")
	}
}

func TestHealthProbeTarget(t *testing.T) {
	for _, tc := range []struct {
		cfg  config.Auth
		want string
	}{
		{config.Auth{Listen: "127.0.0.1:8443"}, "http://127.0.0.1:8443/api/health"},
		{config.Auth{Listen: "0.0.0.0:8443", Secure: true}, "https://127.0.0.1:8443/api/health"},
		{config.Auth{Listen: "[::]:8443"}, "http://127.0.0.1:8443/api/health"},
		{config.Auth{Listen: "[::1]:8443"}, "http://[::1]:8443/api/health"},
		{config.Auth{Listen: "localhost:8443"}, "http://localhost:8443/api/health"},
	} {
		target, err := probeTarget(tc.cfg)
		if err != nil || target != tc.want {
			t.Fatalf("probe target = %q, %v; want %q", target, err, tc.want)
		}
	}
}

func TestHealthProbeTLS(t *testing.T) {
	certPath, keyPath, pair := ownedCertificate(t)
	server := httptest.NewUnstartedServer(healthHandler(t, healthyPinger()))
	server.TLS = &tls.Config{MinVersion: tls.VersionTLS12, Certificates: []tls.Certificate{pair}}
	server.StartTLS()
	defer server.Close()
	addr := server.Listener.Addr().String()
	if err := probeMode(t, "https://"+addr, addr, certPath, keyPath); err != nil {
		t.Fatalf("trusted TLS probe = %v", err)
	}
	otherCert, otherKey, _ := ownedCertificate(t)
	if err := probeMode(t, "https://"+addr, addr, otherCert, otherKey); err == nil {
		t.Fatal("probe trusted a certificate the listener does not serve")
	}
}

// ownedCertificate writes an owned ephemeral certificate/key pair outside the
// worktree and returns both paths with the loaded pair.
func ownedCertificate(t *testing.T) (string, string, tls.Certificate) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal("ephemeral key generation failed")
	}
	now := time.Now()
	template := &x509.Certificate{
		SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "owned probe test"},
		NotBefore: now.Add(-time.Minute), NotAfter: now.Add(time.Hour),
		IPAddresses: []net.IP{net.ParseIP("127.0.0.1")},
		KeyUsage:    x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	if err != nil {
		t.Fatal("ephemeral certificate generation failed")
	}
	keyDER, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatal("ephemeral key encoding failed")
	}
	dir := t.TempDir()
	certPath, keyPath := filepath.Join(dir, "cert.pem"), filepath.Join(dir, "key.pem")
	certPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	keyPEM := pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: keyDER})
	for path, data := range map[string][]byte{certPath: certPEM, keyPath: keyPEM} {
		if os.WriteFile(path, data, 0600) != nil {
			t.Fatal("ephemeral TLS file write failed")
		}
	}
	pair, err := tls.LoadX509KeyPair(certPath, keyPath)
	if err != nil {
		t.Fatal("ephemeral TLS pair loading failed")
	}
	return certPath, keyPath, pair
}
