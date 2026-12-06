package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// A parser-only fixture, never a provisioned DSN or an operational credential.
const testURL = "postgres://generated:fixture-only@localhost/trial?sslmode=disable"

func cleanEnv(t *testing.T) {
	t.Helper()
	for _, key := range []string{"LUSON_DATABASE_URL", "LUSON_DATABASE_URL_FILE", "LUSON_PROFILE", "LUSON_ADMIN_USERNAME", "LUSON_ADMIN_PASSWORD_FILE", "LUSON_APP_UID", "LUSON_APP_GID"} {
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
	t.Setenv("LUSON_PROFILE", "production")
}

func privatePassword(t *testing.T, content string, mode os.FileMode) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "admin-password")
	if err := os.WriteFile(path, []byte(content), mode); err != nil {
		t.Fatal(err)
	}
	return path
}

// TestExecute pins the two exits the documented procedure reports: a refusal of usage or
// configuration before anything is attempted, and a refusal of the installation itself.
// Every message is fixed text: a driver diagnostic, a path or a value is never echoed.
func TestExecute(t *testing.T) {
	for _, c := range []struct {
		name    string
		args    []string
		env     map[string]string
		code    int
		message string
	}{
		{"arguments are refused", []string{"extra"}, nil, 2, "usage: importer"},
		{"database configuration is required", nil, nil, 2, "invalid database configuration"},
		{
			name:    "administrator configuration is required",
			env:     map[string]string{"LUSON_DATABASE_URL": testURL},
			code:    2,
			message: "invalid administrator configuration",
		},
		{
			name: "a readable password file is required",
			env: map[string]string{
				"LUSON_DATABASE_URL":        testURL,
				"LUSON_ADMIN_USERNAME":      "administrador",
				"LUSON_ADMIN_PASSWORD_FILE": privatePassword(t, "generated-fixture-password", 0644),
			},
			code:    2,
			message: "invalid administrator configuration",
		},
		{
			name: "an unreachable database refuses without a driver diagnostic",
			env: map[string]string{
				"LUSON_DATABASE_URL":        "postgres://generated:fixture-only@127.0.0.1:1/trial?sslmode=disable",
				"LUSON_ADMIN_USERNAME":      "administrador",
				"LUSON_ADMIN_PASSWORD_FILE": privatePassword(t, "generated-fixture-password", 0600),
			},
			code:    1,
			message: "schema application failed",
		},
	} {
		t.Run(c.name, func(t *testing.T) {
			cleanEnv(t)
			for key, value := range c.env {
				t.Setenv(key, value)
			}
			var stdout, stderr bytes.Buffer
			if code := execute(c.args, &stdout, &stderr); code != c.code {
				t.Fatalf("exit %d, want %d: %s", code, c.code, stderr.String())
			}
			if !strings.Contains(stderr.String(), c.message) {
				t.Fatalf("%q does not state %q", stderr.String(), c.message)
			}
			if stdout.Len() != 0 {
				t.Fatalf("a refusal wrote to stdout: %q", stdout.String())
			}
			// A driver diagnostic or a private path reaching the operator is the defect
			// this assertion exists to catch.
			for _, leaked := range []string{"127.0.0.1", "postgres://", "fixture-only", t.TempDir(), "generated"} {
				if strings.Contains(stderr.String(), leaked) {
					t.Fatalf("the refusal echoes %q: %s", leaked, stderr.String())
				}
			}
		})
	}
}
