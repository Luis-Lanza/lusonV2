package config

import (
	"os"
	"testing"
	"time"
)

// The startup budget is a declarable, bounded whole number of seconds: accepted
// shapes first, then every shape that must be refused by name instead of being
// discovered after the database has already been touched.
func TestParseStartupBudget(t *testing.T) {
	for _, c := range []struct {
		name  string
		raw   string
		want  time.Duration
		valid bool
	}{
		{"minimum", "1", time.Second, true},
		{"smallest useful", "10", 10 * time.Second, true},
		{"typical", "90", 90 * time.Second, true},
		{"maximum", "3600", time.Hour, true},
		{"empty", "", 0, false},
		{"zero", "0", 0, false},
		{"negative", "-5", 0, false},
		{"explicit sign", "+5", 0, false},
		{"fraction", "1.5", 0, false},
		{"unit suffix", "90s", 0, false},
		{"leading space", " 90", 0, false},
		{"trailing space", "90 ", 0, false},
		{"leading zero", "090", 0, false},
		{"exponent", "1e2", 0, false},
		{"hexadecimal", "0x10", 0, false},
		{"word", "ninety", 0, false},
		{"trailing newline", "90\n", 0, false},
		{"above maximum", "3601", 0, false},
		{"oversize", "99999999999999999999", 0, false},
	} {
		t.Run(c.name, func(t *testing.T) {
			got, err := ParseStartupBudget(c.raw)
			if c.valid {
				if err != nil || got != c.want {
					t.Fatalf("accepted shape %q: %v (%v)", c.raw, got, err)
				}
				return
			}
			if err == nil || err.Error() != "invalid startup timeout configuration" {
				t.Fatalf("shape %q must be refused by its fixed sanitized name: %v", c.raw, err)
			}
		})
	}
}

// An absent variable takes the documented default; a present one is never
// guessed at, and the refusal carries neither the value nor the variable name.
func TestLoadStartupBudget(t *testing.T) {
	clearBudget := func(t *testing.T) {
		t.Helper()
		old, present := os.LookupEnv(StartupBudgetEnv)
		t.Cleanup(func() {
			if present {
				_ = os.Setenv(StartupBudgetEnv, old)
				return
			}
			_ = os.Unsetenv(StartupBudgetEnv)
		})
		_ = os.Unsetenv(StartupBudgetEnv)
	}
	for _, c := range []struct {
		name   string
		value  string
		set    bool
		want   time.Duration
		refuse bool
	}{
		{"absent takes the default", "", false, DefaultStartupBudget, false},
		{"declared", "120", true, 120 * time.Second, false},
		{"declared minimum", "1", true, time.Second, false},
		{"empty is not a number", "", true, 0, true},
		{"zero is not positive", "0", true, 0, true},
		{"out of range", "86400", true, 0, true},
		{"malformed", "half a minute", true, 0, true},
	} {
		t.Run(c.name, func(t *testing.T) {
			clearBudget(t)
			if c.set {
				t.Setenv(StartupBudgetEnv, c.value)
			}
			got, err := LoadStartupBudget()
			if c.refuse {
				if err == nil || err.Error() != "invalid startup timeout configuration" {
					t.Fatalf("must refuse with the fixed sanitized error: %v", err)
				}
				return
			}
			if err != nil || got != c.want {
				t.Fatalf("declared budget %q: %v (%v)", c.value, got, err)
			}
		})
	}
}

// The documented default is what an installation that declares nothing actually
// waits for, so the number the document states and the number the code uses are
// one constant, and it stays a whole number of seconds above zero.
func TestStartupBudgetDefaultIsDocumented(t *testing.T) {
	if DefaultStartupBudget <= 0 || DefaultStartupBudget%time.Second != 0 {
		t.Fatalf("default budget must be a positive whole number of seconds: %v", DefaultStartupBudget)
	}
	if DefaultStartupBudget > MaxStartupBudget {
		t.Fatalf("default budget exceeds the accepted range: %v", DefaultStartupBudget)
	}
}
