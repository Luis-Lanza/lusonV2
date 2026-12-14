# Local entry points. Database-backed Go tests need the ephemeral audited
# PostgreSQL fixture; see apps/api/docs/testing.md and scripts/README.md.
#
# The `go-postgresql` job in .github/workflows/verify.yml runs this same target
# on every pull request and every push to master, as a real uid-1000 identity:
# the admission pins uid 1000 and /home/luis/.local/share, so the job creates
# that identity instead of relaxing apps/api/internal/testpg.
TEST_PG := ./scripts/test-pg-fixture.sh
# The suite is heavy and the CI runner is a two-core box: one package
# (internal/httpapi) measures about 8.5 minutes here and crossed Go's default
# 10-minute test timeout on the runner, panicking mid-package. A panic skips every
# t.Cleanup, so that package's databases stayed behind and the audits of realtime and
# transfers tripped afterwards -- one root cause, three red packages. This timeout is
# a harness limit, not an assertion: raising it reports a slow package as slow
# instead of as a crash, and the debt of making that package fast is recorded in
# odd/tasks/produccion.md (T9).
GO_TEST := go -C apps/api test -count=1 -timeout 25m
# The one package that must not share the fixture with the parallel suite.
ADMISSION := luson/api/internal/testpg

.PHONY: test-pg test-pg-pkg test-web-file test-pg-seam test-backup test-pg-up test-pg-down test-pg-status image-check

# One command: fixture up, whole Go suite, fixture down even on failure. The
# test cache is disabled: the fixture is external state, not a build input.
#
# Two `go test` invocations inside that one fixture cycle, on purpose.
# TestR01AdmissionPostgres ends by polling the fixture catalog until every
# isolated database is gone (postgres_test.go:429-443: 150 attempts, 100ms
# apart). `go test ./...` runs package binaries concurrently and every package
# calling testpg.Open holds its own `luson_test_<32 hex>` for the length of a
# test, so under load the catalog can stay busy for the whole 15 seconds and
# the admission fails a suite that is actually healthy. The assertion is not
# relaxed: the admission runs in its own invocation, where "no other package is
# creating databases at the same time" is a property of the command instead of
# a scheduling coincidence, and every other package still runs concurrently in
# the second one.
#
# Both invocations live inside a single `run`, so this is still one fixture
# cycle and the fixture is still torn down on any outcome. `sh -e` stops at the
# first failing command, so a failure in either invocation fails the target.
test-pg:
	$(TEST_PG) run -- sh -euc 'pkgs=$$(go -C apps/api list ./... | grep -vx $(ADMISSION)) && test -n "$$pkgs" && $(GO_TEST) ./internal/testpg && $(GO_TEST) $$pkgs'

# Focused development loop: one Go package, not the whole suite, but still inside
# its own fixture cycle, so a working loop needs no hand-started PostgreSQL. It
# deliberately leaves `-count=1` off, so a rerun that changed nothing is answered
# from the Go test cache instead of from the database, and asks for `-p 1`, so
# one package at a time does not saturate the machine. `make test-pg` stays the
# pre-commit gate: the whole suite with the cache disabled.
test-pg-pkg:
	@test -n "$(PKG)" || { echo "usage: make test-pg-pkg PKG=./internal/inventory" >&2; exit 2; }
	$(TEST_PG) run -- go -C apps/api test -p 1 $(PKG)

# The frontend half of the same loop: one Vitest file (or a space-separated
# list), for the seconds between save and answer. `make test-web-file FILE=`
# with nothing in it refuses instead of falling through to the full suite, and
# this target is not the gate either: the whole Vitest suite, the R05 suites,
# typecheck and build stay the pre-commit and CI checks.
test-web-file:
	@test -n "$(FILE)" || { echo "usage: make test-web-file FILE=src/useInventory.test.ts" >&2; exit 2; }
	npm --prefix apps/web test -- --run $(FILE)

test-pg-up:
	$(TEST_PG) up

test-pg-down:
	$(TEST_PG) down

test-pg-status:
	$(TEST_PG) status

# The opt-in Go to TypeScript capture, one fixture cycle of its own: the export is
# one test's stdout, not the suite's, so it is not folded into `test-pg`. See
# README.md, "Opt-in Go to TypeScript seam check": the Go half writes the public
# GET bodies of an authenticated transfer to stdout and the frontend spec reads
# them through LUSON_UNIFIED_SEAM_STDOUT.
#
# The file is written outside the worktree on purpose: the capture is a test
# artifact, not a build input, and nothing the repository ships contains it. The
# default lands in TMPDIR so that the CI job's uid-1000 identity can write it and
# the runner user can read it afterwards. A failed run deletes the file instead
# of leaving a partial capture behind, so a stale or truncated export can never be
# read as one that passed.
SEAM_CAPTURE ?= $(or $(TMPDIR),/tmp)/luson-unified-seam.out

test-pg-seam:
	@LUSON_UNIFIED_SEAM_EXPORT=1 $(TEST_PG) run -- sh -euc '$(GO_TEST) ./internal/httpapi -run "^TestURHTTPCodecSeam$$" -v' >$(SEAM_CAPTURE) 2>&1 || { echo "the capture is the only record of that run:"; cat $(SEAM_CAPTURE); rm -f $(SEAM_CAPTURE); exit 1; }
	@grep -q '^LUSON_UNIFIED_SEAM=' $(SEAM_CAPTURE) || { echo "$(SEAM_CAPTURE) carries no LUSON_UNIFIED_SEAM= line, so the export skipped and the capture cannot be consumed: removing it"; rm -f $(SEAM_CAPTURE); exit 1; }
	@echo "capture: $(SEAM_CAPTURE)"

# The backup and restore round trip, one fixture cycle of its own. It proves the
# documented operator commands instead of asserting they exist: a real installation is
# dumped, restored into a fresh empty database with identical row counts and an
# identical installation digest, accepted by `migrate check` and signed in to through
# the running server; and then a truncated dump, a corrupted dump, a wrong SHA-256, a
# missing terminal and a confirmation that does not name the database are each
# refused, with the target unchanged, plus a restore that fails after the data was
# copied rolling back. See README.md, "Backup and restore", and
# scripts/README.md, "backup-database.sh".
#
# It builds the importer, `migrate` and the server from this commit, so it needs `go`
# as well as the fixture's own requirements, plus `curl`, `openssl` and the `script` /
# `setsid` pair from util-linux for the terminal confirmation. It is not part of the
# `go-postgresql` CI job: `make test-pg` is what CI runs, and this is an operator-side
# check run on demand. Nothing is written inside the worktree: the dumps, the
# throwaway certificate and the generated password live in one `mktemp -d` directory
# outside it that is removed on every exit path, and the fixture tears its own
# container down behind the run.
test-backup:
	$(TEST_PG) run -- ./scripts/backup-restore-roundtrip.sh

# The delivery check: build the runtime image and resolve compose.yaml. Until
# this target existed, verify.yml built Go, ran the suites and built the web
# bundle but never the image, so a Dockerfile that did not compile merged green
# (T6 measured exactly that: the web stage was missing the e2e typecheck inputs
# and .dockerignore excluded a file the API stage needs).
#
# Two checks, both of them real. `config --quiet` proves the file the operator
# runs interpolates and validates as written; it demands its variables with
# `:?`, so they are supplied here as placeholders. Placeholder *paths* get real
# stub files (mode 600, under $(TMPDIR), removed on every exit path) rather than
# names that do not exist: whether `config` reads those files is a Compose
# version detail, and this check must report a broken compose file, not a
# Compose build that tightened secret validation. The stubs are empty on
# purpose -- `config` never parses a secret, and nothing here starts a
# container.
#
# `docker compose build app` rather than a bare `docker build`: compose is the
# file the operator runs, so the build arguments, context, target and image tag
# are the ones the deployment actually uses instead of a second copy of them
# here. It builds the final (scratch) stage, so a broken earlier stage fails.
# The build cache is content-addressed per instruction, so an edit to the
# Dockerfile, .dockerignore or any copied file always invalidates it; CI runners
# start cold, which is where the false green used to live.
#
# The build does not prove behaviour: it starts no container, reads no health
# endpoint, applies no migration. Those are T1, T2 and T6 evidence, not this.
IMAGE_CHECK_TMP ?= $(or $(TMPDIR),/tmp)

image-check:
	@set -eu; \
	tmp=$$(mktemp -d "$(IMAGE_CHECK_TMP)/luson-image-check.XXXXXX"); \
	trap 'rm -rf "$$tmp"' EXIT HUP INT TERM; \
	umask 077; \
	for stub in database_password database_url tls_cert tls_key; do : >"$$tmp/$$stub"; done; \
	compose_env() { \
		LUSON_PROFILE=production \
		LUSON_ORIGIN=https://luson.invalid \
		LUSON_HTTPS_PORT=8443 \
		LUSON_DB_PASSWORD_FILE="$$tmp/database_password" \
		LUSON_DATABASE_URL_FILE="$$tmp/database_url" \
		LUSON_TLS_CERT_FILE="$$tmp/tls_cert" \
		LUSON_TLS_KEY_FILE="$$tmp/tls_key" \
		docker compose "$$@"; \
	}; \
	compose_env config --quiet; \
	echo 'compose.yaml resolves with placeholder configuration'; \
	compose_env build app; \
	echo 'the runtime image builds'
