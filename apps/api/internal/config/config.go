// Package config validates explicit database and initialization settings.
package config

import (
	"errors"
	"net/url"
)

type Profile string

const (
	Production Profile = "production"
	LocalTrial Profile = "local-trial"
)

type Config struct {
	DatabaseURL string
	Profile     Profile
}

// ErrMissingSSLMode is the named refusal of a production database URL that does
// not state its transport mode. It names the missing parameter and the one honest
// non-TLS answer, because the rule is "no silent default", not "TLS or nothing":
// a container connecting to the database of its own private network may state
// sslmode=disable and mean it.
var ErrMissingSSLMode = errors.New("a production database URL must state sslmode (for example sslmode=disable for a database on the same private network without TLS)")

// Parse validates the shape of the URL and, in the production profile, requires it
// to state the transport mode it will actually use. A production deployment that
// inherits a mode nobody chose is the defect this refusal exists for: the driver
// defaults to `prefer`, which quietly falls back to plaintext.
func Parse(rawURL, profile string) (Config, error) {
	if profile != string(Production) && profile != string(LocalTrial) {
		return Config{}, errors.New("profile must be production or local-trial")
	}
	u, err := url.Parse(rawURL)
	if err != nil || (u.Scheme != "postgres" && u.Scheme != "postgresql") || u.Hostname() == "" || u.Path == "" || u.Path == "/" || u.Fragment != "" {
		return Config{}, errors.New("a valid PostgreSQL database URL is required")
	}
	// The local trial exists for a local database: tightening it would break the
	// documented development path without making anything safer.
	if Profile(profile) == Production && !statesSSLMode(u) {
		return Config{}, ErrMissingSSLMode
	}
	return Config{rawURL, Profile(profile)}, nil
}

// statesSSLMode reports whether the URL states the mode the driver will use. The
// parameter is the exact key `sslmode`, because that is the key pgx reads from the
// URL query: a differently cased key is handed to the server as a runtime
// parameter and leaves the effective mode at the same silent default. An empty
// value is not a stated mode either: pgx rewrites it to `prefer`.
func statesSSLMode(u *url.URL) bool {
	for key, values := range u.Query() {
		if key == "sslmode" {
			return len(values) > 0 && values[0] != ""
		}
	}
	return false
}
