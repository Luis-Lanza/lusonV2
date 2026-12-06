package config

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// A parser-only fixture, never a provisioned account or operational secret.
const testURL = "postgres://generated:fixture-only@localhost/trial"

func cleanEnv(t *testing.T) {
	t.Helper()
	for _, key := range []string{"LUSON_DATABASE_URL", "LUSON_DATABASE_URL_FILE", "LUSON_PROFILE", "LUSON_APP_UID", "LUSON_APP_GID", "LUSON_ADMIN_USERNAME", "LUSON_ADMIN_PASSWORD_FILE"} {
		old, present := os.LookupEnv(key)
		t.Cleanup(func() {
			if present {
				_ = os.Setenv(key, old)
			} else {
				_ = os.Unsetenv(key)
			}
		})
		_ = os.Unsetenv(key)
	}
	t.Setenv("LUSON_PROFILE", "local-trial")
}

func privateURL(t *testing.T, content string, mode os.FileMode) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "database-url")
	if err := os.WriteFile(path, []byte(content), mode); err != nil {
		t.Fatal(err)
	}
	return path
}

// A generated password, never an operational credential.
const testPassword = "generated-fixture-password"

func privatePassword(t *testing.T, content string, mode os.FileMode) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "admin-password")
	if err := os.WriteFile(path, []byte(content), mode); err != nil {
		t.Fatal(err)
	}
	return path
}

// The first administrator's password is read through the same private machinery as
// the DSN: a file, never an environment value.
func TestLoadAdmin(t *testing.T) {
	for _, c := range []struct{ name, content string }{
		{"no terminal newline", testPassword},
		{"one terminal newline", testPassword + "\n"},
		{"interior spaces", "correct horse battery"},
	} {
		t.Run(c.name, func(t *testing.T) {
			cleanEnv(t)
			t.Setenv("LUSON_ADMIN_USERNAME", "administrador")
			t.Setenv("LUSON_ADMIN_PASSWORD_FILE", privatePassword(t, c.content, 0600))
			admin, err := LoadAdmin()
			if err != nil || admin.Username != "administrador" || admin.Password != strings.TrimSuffix(c.content, "\n") {
				t.Fatalf("private administrator secret: %v", err)
			}
		})
	}
}

func TestLoadAdminRefusalsSanitized(t *testing.T) {
	for _, scenario := range []string{
		"missing-username", "empty-username", "padded-username", "missing-file-variable",
		"empty-file-variable", "missing-file", "permissions", "oversize", "symlink",
		"directory", "empty-file", "two-newlines", "carriage", "nul", "padding",
	} {
		t.Run(scenario, func(t *testing.T) {
			cleanEnv(t)
			path := privatePassword(t, testPassword, 0600)
			t.Setenv("LUSON_ADMIN_USERNAME", "administrador")
			t.Setenv("LUSON_ADMIN_PASSWORD_FILE", path)
			switch scenario {
			case "missing-username":
				_ = os.Unsetenv("LUSON_ADMIN_USERNAME")
			case "empty-username":
				t.Setenv("LUSON_ADMIN_USERNAME", "")
			case "padded-username":
				t.Setenv("LUSON_ADMIN_USERNAME", " administrador")
			case "missing-file-variable":
				_ = os.Unsetenv("LUSON_ADMIN_PASSWORD_FILE")
			case "empty-file-variable":
				t.Setenv("LUSON_ADMIN_PASSWORD_FILE", "")
			case "missing-file":
				t.Setenv("LUSON_ADMIN_PASSWORD_FILE", path+"-absent")
			case "permissions":
				if err := os.Chmod(path, 0640); err != nil {
					t.Fatal(err)
				}
			case "oversize":
				t.Setenv("LUSON_ADMIN_PASSWORD_FILE", privatePassword(t, strings.Repeat("x", 4097), 0600))
			case "symlink":
				link := path + "-link"
				if err := os.Symlink(path, link); err != nil {
					t.Fatal(err)
				}
				t.Setenv("LUSON_ADMIN_PASSWORD_FILE", link)
			case "directory":
				t.Setenv("LUSON_ADMIN_PASSWORD_FILE", filepath.Dir(path))
			case "empty-file":
				t.Setenv("LUSON_ADMIN_PASSWORD_FILE", privatePassword(t, "", 0600))
			case "two-newlines":
				t.Setenv("LUSON_ADMIN_PASSWORD_FILE", privatePassword(t, testPassword+"\n\n", 0600))
			case "carriage":
				t.Setenv("LUSON_ADMIN_PASSWORD_FILE", privatePassword(t, testPassword+"\r\n", 0600))
			case "nul":
				t.Setenv("LUSON_ADMIN_PASSWORD_FILE", privatePassword(t, testPassword+"\x00", 0600))
			case "padding":
				t.Setenv("LUSON_ADMIN_PASSWORD_FILE", privatePassword(t, testPassword+" ", 0600))
			}
			_, err := LoadAdmin()
			if err == nil || err.Error() != "invalid administrator configuration" {
				t.Fatal("must reject with fixed sanitized error")
			}
		})
	}
}

func TestLoadEnvironment(t *testing.T) {
	cleanEnv(t)
	t.Setenv("LUSON_DATABASE_URL", testURL)
	cfg, err := LoadEnv()
	if err != nil || cfg.DatabaseURL != testURL || cfg.Profile != LocalTrial {
		t.Fatalf("generated environment compatibility: %v", err)
	}
}

func TestLoadPrivateFile(t *testing.T) {
	for _, ending := range []string{"", "\n"} {
		t.Run("ending"+string(rune(len(ending)+'0')), func(t *testing.T) {
			cleanEnv(t)
			t.Setenv("LUSON_DATABASE_URL_FILE", privateURL(t, testURL+ending, 0600))
			cfg, err := LoadEnv()
			if err != nil || cfg.DatabaseURL != testURL {
				t.Fatalf("private file: %v", err)
			}
		})
	}
}

func TestLoadRefusalsSanitized(t *testing.T) {
	for _, scenario := range []string{
		"missing", "both", "both-empty", "empty-env", "empty-file", "missing-file",
		"permissions", "oversize", "symlink", "directory", "newline", "carriage", "nul",
		"whitespace", "bad-profile", "bad-url", "bad-pg-query", "zero-uid", "mismatched-gid",
	} {
		t.Run(scenario, func(t *testing.T) {
			cleanEnv(t)
			path := privateURL(t, testURL, 0600)
			t.Setenv("LUSON_DATABASE_URL_FILE", path)
			switch scenario {
			case "missing":
				_ = os.Unsetenv("LUSON_DATABASE_URL_FILE")
			case "both":
				t.Setenv("LUSON_DATABASE_URL", testURL)
			case "both-empty":
				t.Setenv("LUSON_DATABASE_URL", "")
				t.Setenv("LUSON_DATABASE_URL_FILE", "")
			case "empty-env":
				_ = os.Unsetenv("LUSON_DATABASE_URL_FILE")
				t.Setenv("LUSON_DATABASE_URL", "")
			case "empty-file":
				t.Setenv("LUSON_DATABASE_URL_FILE", privateURL(t, "", 0600))
			case "missing-file":
				t.Setenv("LUSON_DATABASE_URL_FILE", path+"-absent")
			case "permissions":
				if err := os.Chmod(path, 0640); err != nil {
					t.Fatal(err)
				}
			case "oversize":
				t.Setenv("LUSON_DATABASE_URL_FILE", privateURL(t, testURL+"?application_name="+strings.Repeat("x", 4097-len(testURL+"?application_name=")), 0600))
			case "symlink":
				link := path + "-link"
				if err := os.Symlink(path, link); err != nil {
					t.Fatal(err)
				}
				t.Setenv("LUSON_DATABASE_URL_FILE", link)
			case "directory":
				t.Setenv("LUSON_DATABASE_URL_FILE", filepath.Dir(path))
			case "newline":
				t.Setenv("LUSON_DATABASE_URL_FILE", privateURL(t, testURL+"\n\n", 0600))
			case "carriage":
				t.Setenv("LUSON_DATABASE_URL_FILE", privateURL(t, testURL+"\r\n", 0600))
			case "nul":
				t.Setenv("LUSON_DATABASE_URL_FILE", privateURL(t, testURL+"\x00", 0600))
			case "whitespace":
				t.Setenv("LUSON_DATABASE_URL_FILE", privateURL(t, " "+testURL, 0600))
			case "bad-profile":
				t.Setenv("LUSON_PROFILE", "private-invalid-profile")
			case "bad-url":
				t.Setenv("LUSON_DATABASE_URL_FILE", privateURL(t, "postgres://sensitive%ZZ@localhost/db", 0600))
			case "bad-pg-query":
				t.Setenv("LUSON_DATABASE_URL_FILE", privateURL(t, testURL+"?connect_timeout=sensitive", 0600))
			case "zero-uid":
				t.Setenv("LUSON_APP_UID", "0")
			case "mismatched-gid":
				t.Setenv("LUSON_APP_GID", "4294967295")
			}
			_, err := LoadEnv()
			if err == nil || err.Error() != "invalid database configuration" {
				t.Fatal("must reject with fixed sanitized error")
			}
		})
	}
}

func TestLoadSizeBoundaries(t *testing.T) {
	prefix := testURL + "?application_name="
	for _, c := range []struct {
		name     string
		size     int
		ending   string
		accepted bool
	}{
		{"exact-raw-limit", 4096, "", true},
		{"exact-file-limit-with-lf", 4095, "\n", true},
		{"oversized-with-lf", 4096, "\n", false},
		{"oversized-raw", 4097, "", false},
	} {
		t.Run(c.name, func(t *testing.T) {
			cleanEnv(t)
			raw := prefix + strings.Repeat("x", c.size-len(prefix))
			t.Setenv("LUSON_DATABASE_URL_FILE", privateURL(t, raw+c.ending, 0600))
			cfg, err := LoadEnv()
			if c.accepted {
				if err != nil || cfg.DatabaseURL != raw {
					t.Fatal("exact boundary must retain raw URL")
				}
			} else if err == nil || err.Error() != "invalid database configuration" {
				t.Fatal("oversized valid URL must fail with fixed error")
			}
		})
	}
}

func TestLoadOwnerPolicy(t *testing.T) {
	// Test the same predicate used on fstat without privileged chown or a skip.
	if !privateOwner(uint32(os.Getuid())) || privateOwner(uint32(os.Getuid()+1)) {
		t.Fatal("only current UID is permitted")
	}
}

// The production profile is refused at load time, by name, when the URL states no
// transport mode: the refusal is the one error this package does not flatten into
// its fixed sanitized text, because it has to tell an operator what to add.
func TestLoadProductionTransportMode(t *testing.T) {
	t.Run("unstated is refused by name", func(t *testing.T) {
		cleanEnv(t)
		t.Setenv("LUSON_PROFILE", "production")
		t.Setenv("LUSON_DATABASE_URL", testURL)
		cfg, err := LoadEnv()
		if !errors.Is(err, ErrMissingSSLMode) {
			t.Fatalf("unstated transport mode must be named: %v", err)
		}
		if err.Error() != ErrMissingSSLMode.Error() {
			t.Fatalf("the named refusal travels unwrapped: %v", err)
		}
		if cfg != (Config{}) {
			t.Fatal("a refused configuration carries no settings")
		}
		for _, leaked := range []string{"localhost", "postgres://", "fixture-only", "generated"} {
			if strings.Contains(err.Error(), leaked) {
				t.Fatalf("the refusal echoes %q: %s", leaked, err)
			}
		}
	})
	t.Run("stated is accepted", func(t *testing.T) {
		cleanEnv(t)
		t.Setenv("LUSON_PROFILE", "production")
		raw := testURL + "?sslmode=disable"
		t.Setenv("LUSON_DATABASE_URL_FILE", privateURL(t, raw+"\n", 0600))
		cfg, err := LoadEnv()
		if err != nil || cfg.DatabaseURL != raw || cfg.Profile != Production {
			t.Fatalf("a stated transport mode is accepted: %v", err)
		}
	})
	// Every other refusal keeps the fixed sanitized text: naming one field must not
	// turn the loader into a reporter of the rest.
	t.Run("other refusals stay sanitized", func(t *testing.T) {
		cleanEnv(t)
		t.Setenv("LUSON_PROFILE", "production")
		t.Setenv("LUSON_DATABASE_URL_FILE", privateURL(t, testURL+"?sslmode=disable&connect_timeout=sensitive", 0600))
		_, err := LoadEnv()
		if err == nil || err.Error() != "invalid database configuration" {
			t.Fatalf("a driver-level refusal keeps its fixed text: %v", err)
		}
	})
}
