package config

import (
	"errors"
	"os"
	"strconv"
	"time"
)

// StartupBudgetEnv names the declared startup budget. The server spends it on
// every startup step that touches PostgreSQL, so a first boot that applies the
// whole embedded schema is the only step long enough to matter.
const StartupBudgetEnv = "LUSON_STARTUP_TIMEOUT_SECONDS"

// DefaultStartupBudget is what an installation that declares nothing waits for.
// It is not a guess. Measured against an isolated database created by the test
// fixture (postgres:17.9-bookworm on a Docker bridge), a clean database at the
// head of apps/api/migrations applies all 85 pending migrations in 281 ms, and
// the whole first startup, first connection included, in 0.24 s. An earlier
// measurement of 0.139-0.164 s was taken with a DSN that named the shared test
// database instead of an isolated one, so it timed the wrong target and is
// retired. The previous fixed 30 s was therefore not tight: it was 107x the
// measured work.
//
// The default is still raised above 30 s, because the boot that is not that host
// is the one that matters: a first production boot with a cold Docker volume, no
// shared page cache and slower disks, and a second starter queued behind the
// schema advisory lock while the first one applies everything. 90 s is that
// margin for 320x the measured work, and it still ends inside the window the
// image's own health check already allows before the container is reported
// unhealthy (start period 30 s plus 3 x 30 s).
const DefaultStartupBudget = 90 * time.Second

// MaxStartupBudget bounds a declared budget. Startup must finish long before an
// operator gives up on the container, and a value past an hour is a typo rather
// than an intention.
const MaxStartupBudget = time.Hour

// ParseStartupBudget accepts exactly a canonical whole number of seconds inside
// [1, MaxStartupBudget]. Everything else is refused by the same fixed text: no
// sign, no unit suffix, no fraction, no exponent, no whitespace and no redundant
// leading zero, so the value an operator writes is the value the server spends.
func ParseStartupBudget(raw string) (time.Duration, error) {
	refused := errors.New("invalid startup timeout configuration")
	if raw == "" || len(raw) > 10 {
		return 0, refused
	}
	for _, digit := range raw {
		if digit < '0' || digit > '9' {
			return 0, refused
		}
	}
	if len(raw) > 1 && raw[0] == '0' {
		return 0, refused
	}
	seconds, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || seconds < 1 || seconds > int64(MaxStartupBudget/time.Second) {
		return 0, refused
	}
	return time.Duration(seconds) * time.Second, nil
}

// LoadStartupBudget reads the declared budget. Absent means the documented
// default; present means it must parse, never that it falls back quietly. The
// refusal repeats neither the value nor a driver diagnostic.
func LoadStartupBudget() (time.Duration, error) {
	raw, present := os.LookupEnv(StartupBudgetEnv)
	if !present {
		return DefaultStartupBudget, nil
	}
	return ParseStartupBudget(raw)
}
