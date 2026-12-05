package main

// The runtime image is scratch: no shell, curl or wget exists there, so the
// container probe is this binary asking its own listener the health question.
// It exits 0 only on the healthy document and 1 on every other answer.

import (
	"bytes"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"time"

	"luson/api/internal/config"
)

const (
	healthProbePath = "/api/health"
	// healthProbeTimeout stays above the server's own ping bound, so a hung
	// database is reported as unavailable instead of as a silent probe timeout.
	healthProbeTimeout = 3 * time.Second
)

// healthcheck asks the local listener for its health document. Configuration is
// derived from the same variables the server reads, never from a new knob.
func healthcheck() error {
	cfg, err := config.ParseAuth(config.Profile(os.Getenv("LUSON_PROFILE")), os.Getenv("LUSON_ORIGIN"), os.Getenv("LUSON_LISTEN"), os.Getenv("LUSON_TLS_CERT"), os.Getenv("LUSON_TLS_KEY"))
	if err != nil {
		return err
	}
	target, err := probeTarget(cfg)
	if err != nil {
		return err
	}
	client, err := probeClient(cfg)
	if err != nil {
		return err
	}
	return probe(client, target)
}

// probeTarget is the loopback address of the configured listener. An unspecified
// host (0.0.0.0 or ::) is reached through 127.0.0.1: a probe is a local client,
// not a second published listener.
func probeTarget(cfg config.Auth) (string, error) {
	host, port, err := net.SplitHostPort(cfg.Listen)
	if err != nil || host == "" {
		return "", errors.New("health probe target unavailable")
	}
	if ip := net.ParseIP(host); ip != nil && ip.IsUnspecified() {
		host = "127.0.0.1"
	}
	scheme := "http"
	if cfg.Secure {
		scheme = "https"
	}
	return scheme + "://" + net.JoinHostPort(host, port) + healthProbePath, nil
}

// probeClient accepts exactly the certificate this process was configured to
// serve. The scratch image carries no CA bundle, so the probe pins the configured
// file instead of trusting a missing platform pool.
func probeClient(cfg config.Auth) (*http.Client, error) {
	client := &http.Client{Timeout: healthProbeTimeout}
	if !cfg.Secure {
		return client, nil
	}
	served, err := healthCertificate(cfg.TLSCert)
	if err != nil {
		return nil, err
	}
	client.Transport = &http.Transport{TLSClientConfig: &tls.Config{
		MinVersion:         tls.VersionTLS12,
		InsecureSkipVerify: true, // Replaced by the exact-certificate check below.
		VerifyPeerCertificate: func(raw [][]byte, _ [][]*x509.Certificate) error {
			if len(raw) == 0 || !bytes.Equal(raw[0], served) {
				return errors.New("health probe certificate mismatch")
			}
			return nil
		},
	}}
	return client, nil
}

// healthCertificate is the DER of the leaf this deployment serves, read fresh
// from the configured file so a rotation is observed by the next probe.
func healthCertificate(path string) ([]byte, error) {
	refused := errors.New("health probe certificate unavailable")
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, refused
	}
	block, _ := pem.Decode(data)
	if block == nil || block.Type != "CERTIFICATE" {
		return nil, refused
	}
	certificate, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		return nil, refused
	}
	return certificate.Raw, nil
}

// probe accepts the fixed healthy document and nothing else; failures never
// repeat the target, the certificate or a transport diagnostic.
func probe(client *http.Client, target string) error {
	response, err := client.Get(target)
	if err != nil {
		return errors.New("health probe unavailable")
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return errors.New("health probe unhealthy")
	}
	var document struct {
		Status string `json:"status"`
	}
	if json.NewDecoder(io.LimitReader(response.Body, 1024)).Decode(&document) != nil || document.Status != "ok" {
		return errors.New("health probe unhealthy")
	}
	return nil
}
