package config

import (
	"errors"
	"strings"
	"testing"
)

func TestConfig(t *testing.T) {
	for _, p := range []string{"production", "local-trial"} {
		c, err := Parse("postgres://test:private@127.0.0.1/test?sslmode=disable", p)
		if err != nil || string(c.Profile) != p {
			t.Fatalf("profile %s: %v", p, err)
		}
	}
	for _, v := range [][2]string{{"", "production"}, {"postgres://test:private@localhost/test", ""}, {"postgres://test:private@localhost/test", "demo"}, {"https://test:private@localhost/test", "production"}, {"private", "production"}, {"postgres://test:private@localhost", "production"}} {
		_, err := Parse(v[0], v[1])
		if err == nil {
			t.Fatal("accepted invalid configuration")
		}
		if strings.Contains(err.Error(), "private") {
			t.Fatal("leaked secret")
		}
	}
}

// transportModes are the connection URLs of the S5 table: the modes pgx accepts
// when they are stated, and the shapes that state nothing at all.
var (
	statedModes = []string{
		"postgres://test:s3cr3t-fixture@db.internal:5432/luson?sslmode=disable",
		"postgres://test:s3cr3t-fixture@db.internal:5432/luson?sslmode=allow",
		"postgres://test:s3cr3t-fixture@db.internal:5432/luson?sslmode=prefer",
		"postgres://test:s3cr3t-fixture@db.internal:5432/luson?sslmode=require",
		"postgres://test:s3cr3t-fixture@db.internal:5432/luson?sslmode=verify-ca",
		"postgres://test:s3cr3t-fixture@db.internal:5432/luson?sslmode=verify-full",
		"postgres://test:s3cr3t-fixture@db.internal:5432/luson?application_name=luson&sslmode=require",
		"postgres://test:s3cr3t-fixture@db.internal:5432/luson?sslmode=require&application_name=luson",
	}
	unstatedModes = []struct{ name, raw string }{
		{"no query", "postgres://test:s3cr3t-fixture@db.internal:5432/luson"},
		{"another parameter only", "postgres://test:s3cr3t-fixture@db.internal:5432/luson?application_name=luson"},
		// pgx rewrites an empty value to its silent `prefer` default, so an empty
		// value states no mode at all.
		{"empty value", "postgres://test:s3cr3t-fixture@db.internal:5432/luson?sslmode="},
		{"value-less key", "postgres://test:s3cr3t-fixture@db.internal:5432/luson?sslmode"},
		// pgx reads the exact key `sslmode`; a differently cased key is a runtime
		// parameter it ignores, so the effective mode stays the silent default.
		{"differently cased key", "postgres://test:s3cr3t-fixture@db.internal:5432/luson?SSLMode=disable"},
	}
)

// The production profile refuses a URL that does not state its transport mode,
// and names what is missing. It does not demand TLS: a container talking to the
// database of its own private network may honestly state that it uses none.
func TestProductionRequiresStatedTransportMode(t *testing.T) {
	for _, raw := range statedModes {
		t.Run("accepted "+raw[strings.Index(raw, "?"):], func(t *testing.T) {
			cfg, err := Parse(raw, string(Production))
			if err != nil || cfg.DatabaseURL != raw {
				t.Fatalf("a stated transport mode must be accepted: %v", err)
			}
		})
	}
	for _, c := range unstatedModes {
		t.Run("refused "+c.name, func(t *testing.T) {
			_, err := Parse(c.raw, string(Production))
			if !errors.Is(err, ErrMissingSSLMode) {
				t.Fatalf("an unstated transport mode must be refused by name: %v", err)
			}
			if !strings.Contains(err.Error(), "sslmode") {
				t.Fatalf("the refusal must name what is missing: %v", err)
			}
			if strings.Contains(err.Error(), "s3cr3t-fixture") || strings.Contains(err.Error(), "db.internal") {
				t.Fatalf("the refusal leaks the URL: %v", err)
			}
		})
	}
}

// The local trial is unchanged: the same URLs that were accepted before are still
// accepted, because that profile exists for a local database and tightening it
// would break the documented development path.
func TestLocalTrialKeepsEveryAcceptedURL(t *testing.T) {
	for _, raw := range statedModes {
		if _, err := Parse(raw, string(LocalTrial)); err != nil {
			t.Fatalf("local trial refused a stated mode: %v", err)
		}
	}
	for _, c := range unstatedModes {
		t.Run("accepted "+c.name, func(t *testing.T) {
			cfg, err := Parse(c.raw, string(LocalTrial))
			if err != nil || cfg.DatabaseURL != c.raw {
				t.Fatalf("the local trial keeps accepting this URL: %v", err)
			}
		})
	}
}
