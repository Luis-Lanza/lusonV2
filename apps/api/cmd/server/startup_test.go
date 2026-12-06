package main

import (
	"context"
	"errors"
	"net"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/auth/testpg"
	"luson/api/internal/config"
)

// The startup budget is spent by these two steps and by nothing else, so a
// working database that refuses an installation must never be reported as a
// timeout.
func TestStartupErrorNamesOnlyAnExhaustedBudget(t *testing.T) {
	live := context.Background()
	exhausted, cancel := context.WithTimeout(live, time.Nanosecond)
	defer cancel()
	<-exhausted.Done()
	for _, c := range []struct {
		name    string
		ctx     context.Context
		stage   string
		err     string
		want    string
		timeout bool
	}{
		{"live budget keeps the caller's error", live, stageConnect, "database unavailable", "database unavailable", false},
		{"live budget keeps an initialize refusal", live, stageInitialize, "database initialization refused", "database initialization refused", false},
		{"exhausted budget in connect", exhausted, stageConnect, "database unavailable", "startup timeout exhausted: connect stage did not finish within 1s", true},
		{"exhausted budget in initialize", exhausted, stageInitialize, "database initialization refused", "startup timeout exhausted: initialize stage did not finish within 1s", true},
	} {
		t.Run(c.name, func(t *testing.T) {
			err := startupError(c.ctx, c.stage, time.Second, errors.New(c.err))
			if err == nil || err.Error() != c.want {
				t.Fatalf("startup failure text: %v", err)
			}
			if got := errors.Is(err, errStartupBudgetExhausted); got != c.timeout {
				t.Fatalf("named exhaustion predicate: %v", got)
			}
			// The stage is the whole diagnosis, and nothing else may travel with it:
			// no driver text, no DSN, no key material, no bare deadline.
			if matched, _ := regexp.MatchString(`(?i)(postgres://|password|panic|failed to connect to user|deadline exceeded)`, err.Error()); matched {
				t.Fatalf("startup failure leaked a driver diagnostic: %v", err)
			}
		})
	}
}

func TestStartupBudgetRefusedBeforeDatabase(t *testing.T) {
	for _, c := range []struct{ name, value string }{
		{"malformed", "ninety"},
		{"zero", "0"},
		{"out of range", "86400"},
	} {
		t.Run(c.name, func(t *testing.T) {
			previous := os.Args
			os.Args = []string{"server"}
			defer func() { os.Args = previous }()
			// A database that cannot be reached and TLS files that cannot be loaded:
			// only a refused budget reached before either of them gets its own name.
			t.Setenv("LUSON_DATABASE_URL", "postgres://test:"+testpg.Random(t)+"@127.0.0.1:1/test?sslmode=disable")
			t.Setenv("LUSON_PROFILE", "production")
			t.Setenv("LUSON_ORIGIN", "https://example.test")
			t.Setenv("LUSON_LISTEN", "127.0.0.1:8443")
			t.Setenv("LUSON_TLS_CERT", "missing-test-certificate")
			t.Setenv("LUSON_TLS_KEY", "missing-test-key")
			t.Setenv("LUSON_STARTUP_TIMEOUT_SECONDS", c.value)
			err := run()
			if err == nil || err.Error() != "invalid startup timeout configuration" {
				t.Fatalf("a refused budget must fail first and by name: %v", err)
			}
		})
	}
}

// A startup against a clean database finishes its migrations inside the declared
// default budget. This is the measurement the default rests on, taken on the real
// fixture and through the real entry point, not on a mock.
func TestStartupMigratesCleanDatabaseWithinDefaultBudget(t *testing.T) {
	_, dsn := ownedDatabase(t)
	ctx, cancel := context.WithTimeout(context.Background(), config.DefaultStartupBudget)
	defer cancel()
	started := time.Now()
	migrated := startOwned(t, ctx, dsn, config.LocalTrial, config.DefaultStartupBudget)
	if err := ctx.Err(); err != nil {
		t.Fatalf("clean startup consumed the whole default budget: %v", err)
	}
	// The number this reports is what the documented default is justified by, so
	// it is printed with the migration count that was actually applied.
	t.Logf("clean database, %s migrations applied on the fixture host: %s of a %s default", migrationsApplied(t, migrated), time.Since(started), config.DefaultStartupBudget)
}

// A budget too small to fit the schema fails by name and by stage, and it is a
// spent budget rather than a driver's connect diagnostic.
func TestStartupBudgetTooSmallFailsByName(t *testing.T) {
	pool, dsn := ownedDatabase(t)
	ctx, cancel := context.WithTimeout(context.Background(), time.Nanosecond)
	defer cancel()
	<-ctx.Done()
	_, err := startDatabase(ctx, dsn, config.LocalTrial, time.Nanosecond)
	if err == nil || !errors.Is(err, errStartupBudgetExhausted) {
		t.Fatalf("an exhausted budget must be named, not wrapped: %v", err)
	}
	if want := "startup timeout exhausted: connect stage did not finish within 1ns"; err.Error() != want {
		t.Fatalf("named failure text: %v", err)
	}
	// Nothing may have been applied by a startup that never got a connection.
	if n := migrationsApplied(t, pool); n != "0" {
		t.Fatalf("an exhausted budget applied %s migrations", n)
	}
}

// A database already at head starts without reapplying or rewriting anything: the
// tracking rows keep their exact versions, names, checksums and timestamps.
func TestStartupAtHeadReappliesNothing(t *testing.T) {
	_, dsn := ownedDatabase(t)
	first, firstDone := context.WithTimeout(context.Background(), config.DefaultStartupBudget)
	defer firstDone()
	migrated := startOwned(t, first, dsn, config.LocalTrial, config.DefaultStartupBudget)
	ctx, stop := context.WithTimeout(context.Background(), config.DefaultStartupBudget)
	defer stop()
	before := schemaTracking(t, ctx, migrated)
	if before == "[]" {
		t.Fatal("first startup applied no migrations to compare")
	}
	second := time.Now()
	again := startOwned(t, ctx, dsn, config.LocalTrial, config.DefaultStartupBudget)
	if after := schemaTracking(t, ctx, again); after != before {
		t.Fatalf("startup at head rewrote schema_migrations: %s then %s", before, after)
	}
	t.Logf("startup against a database at head: %s, tracking unchanged", time.Since(second))
}

// ownedDatabase is the empty database of this test plus the DSN the server itself
// would be configured with. Its cleanup is registered first, so it runs after the
// pools a startup opened have been closed.
func ownedDatabase(t *testing.T) (*pgxpool.Pool, string) {
	t.Helper()
	pool := testpg.Open(t)
	cc := pool.Config().ConnConfig
	// The isolation target is never the shared fixture database: a startup that points
	// there migrates it, and every other package's audit then sees a schema that this
	// test wrote.
	if cc.Database == "luson_test" {
		t.Fatal("the startup target must not be the shared fixture database")
	}
	// `Config().ConnString()` would name the ADMIN database: pgx keeps the string it
	// parsed while testpg repoints the parsed config. The DSN is rebuilt from the fields
	// the pool really uses, and the transport is the fixture's choice, not this test's.
	target := url.URL{
		Scheme: "postgres",
		User:   url.UserPassword(cc.User, cc.Password),
		Host:   net.JoinHostPort(cc.Host, strconv.FormatUint(uint64(cc.Port), 10)),
		Path:   "/" + cc.Database,
	}
	if original, err := url.Parse(pool.Config().ConnString()); err == nil && original.RawQuery != "" {
		target.RawQuery = original.RawQuery
	}
	return pool, target.String()
}

// startOwned runs the real startup entry point and closes what it opened before
// the database it points at is dropped.
func startOwned(t *testing.T, ctx context.Context, dsn string, profile config.Profile, budget time.Duration) *pgxpool.Pool {
	t.Helper()
	migrated, err := startDatabase(ctx, dsn, profile, budget)
	if err != nil {
		t.Fatalf("startup inside the declared budget: %v", err)
	}
	t.Cleanup(migrated.Close)
	return migrated
}

// schemaTracking is the whole applied set as one comparable value: versions,
// names, checksums and application timestamps.
func schemaTracking(t *testing.T, ctx context.Context, pool *pgxpool.Pool) string {
	t.Helper()
	var snapshot string
	query := `SELECT coalesce(jsonb_agg(to_jsonb(m) ORDER BY m.version)::text, '[]') FROM schema_migrations m`
	if err := pool.QueryRow(ctx, query).Scan(&snapshot); err != nil {
		t.Fatal("schema tracking unreadable")
	}
	return snapshot
}

// migrationsApplied is the applied count as text, so a refused startup can assert
// that it wrote nothing at all.
func migrationsApplied(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	var count int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM schema_migrations`).Scan(&count); err != nil {
		return "0" // No tracking table at all is zero applied migrations.
	}
	return strconv.Itoa(count)
}
