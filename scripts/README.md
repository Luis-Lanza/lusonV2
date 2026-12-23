# Local scripts

## `test-pg-fixture.sh`

An ephemeral, audited PostgreSQL fixture for the database-backed Go tests in
`apps/api`. The admission contract lives in
`apps/api/internal/testpg/postgres.go`: it fails closed unless the manifest,
the private DSN file and live `docker inspect` output agree. `testpg` never
creates or destroys Docker objects, so this script owns the whole lifecycle.

```sh
./scripts/test-pg-fixture.sh up                 # print the manifest path
./scripts/test-pg-fixture.sh status             # what is left on this host
./scripts/test-pg-fixture.sh down               # remove everything
./scripts/test-pg-fixture.sh run -- go test ./...   # up, run, always down
```

From the repository root, `make test-pg` runs the whole Go suite this way. It
is one fixture cycle split into two `go test` invocations inside that cycle:
`./internal/testpg` alone, then every other package concurrently. The admission
in `internal/testpg` polls the shared catalog for a quiet moment, so it cannot
share a fixture with packages creating their own databases at the same time.
See `apps/api/docs/testing.md` for the test-side rules.

### What `up` does

1. Generates an 8-hex `run_id` and creates the private directory
   `$HOME/.local/share/luson-transfer-tests-<run_id>/` with mode `0700`.
2. Creates `pgdata/` inside it and hands it to uid/gid 999 with mode `0700`,
   using a throwaway container that shares only that bind mount. PostgreSQL in
   the official image runs as uid 999 and the admission pins that owner.
3. Writes a random admin password to `pg-password` (`0600`, owner 1000).
4. Creates an internal bridge network named
   `luson-transfer-tests-<run_id>-net` with the fixed label set. No port is
   published anywhere.
5. Starts `luson-transfer-tests-<run_id>-pg` from `postgres:17.9-bookworm` on
   that network only, with `pgdata` bound `rw`/`rprivate` and the password file
   bound read-only from the private directory.
6. Waits for the container health check, `pg_isready -h 127.0.0.1 -p 5432`. The
   probe goes over TCP to the container's own loopback, deliberately not over its
   unix socket: the image answers on the socket from a temporary, socket-only
   server it runs for the init scripts, before the real postmaster binds 5432, so
   a socket probe would announce a fixture that nothing can connect to yet. A
   container Docker marks `unhealthy` fails the command immediately, with the last
   health-check output, instead of burning the 120 second budget; a container that
   stops or never reports health fails at once too.
7. Reads the real network and container back with `docker inspect` and writes
   `manifest.json` (`0600`) with the real network id, container id, image id,
   IPAM, labels, mount and address. `admin-dsn` (`0600`, owner 1000) holds the
   `postgres://` URL for the admin database and role.
8. Re-checks every fact the admission validates before it prints the manifest
   path. On any failure it removes the partial container, network and
   directory, so a failed `up` leaves nothing behind — and if that cleanup
   itself fails, it says what remains, names the `run_id` and exits non-zero
   instead of only reporting the original error.

`up` refuses to start while another fixture exists, so two runs can never share
or orphan objects: finish with `down` first. That refusal is not a racy check:
`up`, `down` and `run` hold an advisory lock on
`$HOME/.local/share/luson-transfer-tests.lock` for the whole creating or
removing step, so a second concurrent invocation fails fast instead of inventing
a second run id. The lock lives in the kernel, so a crashed or killed invocation
never leaves it stuck.

`up` prints only the manifest path on standard output; diagnostics go to
standard error:

```sh
export LUSON_TEST_PG_MANIFEST=$(./scripts/test-pg-fixture.sh up)
```

### What `down` does

`down` removes the container, the network, the private directory and the
manifest for every fixture run it finds, including a run whose `up` crashed
before writing a manifest: objects are addressed by the names derived from the
validated run id, or by the full fixed label set.

Removal targets are exact. An object is removed only when its generated name is
exactly `luson-transfer-tests-<run_id>-pg` / `-net` for a validated `run_id`, or
when it carries all five fixture labels. A Docker object whose name merely
*contains* the fixture prefix is never touched.

`down` takes the same advisory lock, so it cannot run while another `run` holds
the fixture, and it never reaches another run's objects.

Every removal step is checked. If Docker refuses to remove a container or a
network, or a private path cannot be deleted, `down` retries it in the leftover
pass and then re-checks the end state: it names whatever is still present and
exits non-zero, and it never reports a leftover that is gone. A failed removal
step whose object the retry pass did remove is a clean teardown, not a failure.

On a clean host `down` is a safe no-op: the state root `$HOME/.local/share` is
created by whichever command takes the lock first, so `up`, `down` and `run` all
work on a host where no fixture ever ran.

### What `run` does

`run -- <command>` brings the fixture up, unsets every inherited `PG*`
variable, exports `LUSON_TEST_PG_MANIFEST` and executes the command. It tears
the fixture down afterwards even when the command fails or is interrupted, and
returns the command's exit status.

A teardown failure is never swallowed: `run` names the leftovers and exits
non-zero even when the command itself succeeded, so `make test-pg` cannot report
success while the fixture container, network or private directory is still
there. An interrupted `run` is torn down as well, including a signal that
arrives while the fixture is still being created and no manifest path exists yet.

The command `run` executes never inherits the lock descriptor. A wrapper killed
while the command keeps running therefore leaves no surviving process holding
the advisory lock, and the next `up`, `down` or `run` is not blocked by it.

### In GitHub Actions

`.github/workflows/verify.yml` runs this fixture in the `go-postgresql` job on
every pull request and every push to `master`, so a pull request that breaks a
migration fails CI. The job runs `make test-pg`, the same command as above.

The admission hardcodes two facts that a hosted runner does not provide: uid
1000, and the private root under the literal `/home/luis/.local/share`. The
runner user is uid 1001, and `apps/api/internal/testpg` is never relaxed. The
job therefore:

1. creates a real uid-1000 account whose home is `/home/luis` (reusing one only
   if its home already matches that path, and failing with an `::error::`
   otherwise), adds it to the `docker` group, and proves `id -u` is 1000 and
   `docker info` works for it before running anything;
2. gives it its own copy of the checkout under `/home/luis/work`, because the
   checkout belongs to the runner user and the runner's home permissions are
   not something the workflow controls — the copy is re-owned, no fixture path
   ever is;
3. pulls `postgres:17.9-bookworm`, because this script never pulls.

`run` then does the whole cycle once, with the Makefile's `-count=1`, as two
`go test` invocations (the admission package alone, then the rest of the suite
concurrently), and a final `if: always()` step runs `down`. That step also runs
after a failure or a cancellation, and it exits non-zero when a container,
network or private directory survived, so a green job cannot hide a leftover
fixture. The job has an explicit `timeout-minutes: 25` cap instead of the
six-hour default.

### Requirements and safety

- Docker reachable by the current user, without `sudo`. The script never calls
  `sudo`.
- `jq`, `od`, `stat`, `dd` (coreutils) and `flock` (util-linux).
- The image `postgres:17.9-bookworm` must be present locally; the script never
  pulls anything. The GitHub Actions job pulls it in a step of its own.
- Everything else is created fresh and removed again: no volume, no published
  port, no persistent service.
- The development database (`luson-dev-db`) and its volume are never touched.
  The fixture uses its own container, network, private directory and password.
- The script never modifies `apps/api/internal/testpg`, product code, migrations
  or the web app.

### Files it creates

| Path | Mode / owner | Purpose |
| --- | --- | --- |
| `$HOME/.local/share/luson-transfer-tests-<run_id>/` | `0700`, 1000 | private root |
| `.../pgdata/` | `0700`, 999 | PostgreSQL data bind source |
| `.../pg-password` | `0600`, 1000 | random admin password |
| `.../admin-dsn` | `0600`, 1000 | admin connection URL |
| `.../manifest.json` | `0600`, 1000 | versioned fixture manifest |
| `$HOME/.local/share/luson-transfer-tests.lock` | `0600` | advisory lock (`flock`) |

Nothing is written inside the repository. The lock file holds the pid of the
current holder as a single fixed-width line that is rewritten without truncating
the file and blanked while the lock is still held, so a concurrent invocation
that is refused always names the live holder instead of reading an empty file,
and releasing never erases a pid written by the next holder. The lock itself is
kernel state, so it cannot go stale and a killed invocation never blocks the
next one.

## `backup-database.sh` and `restore-database.sh`

The documented backup and restore of a deployment database, and the answer to the
precondition every deployment document used to state without providing it. The
procedure an operator reads is
[the deployment guide](../docs/local-deployment.md#backup-and-restore); these are
the two commands it runs.

```sh
scripts/backup-database.sh --output ~/luson-backups
scripts/restore-database.sh --input ~/luson-backups/luson-<UTC time>.dump --sha256 <digest>
```

| Command | What it does |
| --- | --- |
| `backup-database.sh` | `pg_dump --format=custom` of one database of the running deployment, written to an existing directory the operator names, as `<database>-<UTC timestamp>.dump`, mode `0600`, never replacing an existing file, read back as a complete archive before it is kept, and its SHA-256 printed. Standard output is the path; everything else is on standard error. |
| `restore-database.sh` | `pg_restore --clean --if-exists --single-transaction --exit-on-error` of such a file into an existing database. **Destructive**: it replaces the data of the target. It refuses a file that is not a complete custom-format archive, refuses a file whose SHA-256 does not match `--sha256` when that is given, and refuses to run unless the operator types the target database's name at the terminal. Standard output is empty; the refusals and the summary are on standard error. |

Both connect through the PostgreSQL client tools **inside the container that already
holds the connection** — the `db` service of `compose.yaml` by default, or the
container an active test-fixture manifest names with `--manifest` — so no DSN,
password or role reaches a command line, an environment variable of the caller's
shell, a log line or the terminal. `--manifest` exists for
`backup-restore-roundtrip.sh`; an operator does not use it.

`backup-database.sh --output` must name a directory that exists and is outside this
repository: the file holds the whole business dataset in clear text, and a dump inside
a build context is one `git add` away from being committed. Neither command deletes
anything; retention is the operator's policy, stated in the deployment guide.

Defaults and environment:

* compose mode reads `POSTGRES_USER` and `POSTGRES_DB` from the live `db` container and
  requires that service to be running; it needs the same exported configuration the
  deployment uses, because `docker compose` interpolates `compose.yaml` before it does
  anything;
* `--database <name>` targets another database of the same container (the tests use
  it); a restore refuses a database that does not exist, because it replaces one and
  never creates one;
* the restore additionally refuses to run while the `app` service of the same compose
  project is up (`docker compose stop app` first).

## Reset and seed through `cmd/importer`

The repeatable reset-and-seed route is not a separate script: it is the `--reset`
mode of the already shipped importer binary, so the production image needs no second
build and no new entry point. The documented procedure, exact production Compose and
local commands, backup precondition and every refusal are in
[first installation](../docs/first-installation.md#reset-and-seed--destructive).

In short: take a backup with `scripts/backup-database.sh`, stop `app`, then run the
importer with `--reset --confirm <database>` where `<database>` is the exact database
name in the DSN path (`luson` for Compose, `luson_local` for the local database). It
wipes schema `public` (dropping its objects instead of `DELETE`/`TRUNCATE`, so the row
and truncate guards stay untouched), reapplies all 98 migrations and loads the real
S1–S7 dataset (including the six branch accounts and six branch commission settings) in
one transaction; a wrong or missing confirmation refuses before any connection and leaves
the database unchanged, and a failed reset or import rolls back as one transaction. The
normal no-argument importer run keeps its existing behaviour and refusals.

## `backup-restore-roundtrip.sh`

The test behind `make test-backup`, run through the fixture like every other
database-backed check:

```sh
./scripts/test-pg-fixture.sh run -- ./scripts/backup-restore-roundtrip.sh
make test-backup
```

It proves the round trip instead of asserting that two commands exist. One fixture
cycle installs the real dataset with `cmd/importer` into a fresh database — 7 places,
81 catalog entries (76 batteries and 5 complementary products), 157 variants, 1,099
balance rows, 486 branch prices, 76 wholesale prices, 1 provenance row, 7 accounts
(account `1` and the six branch operators), 6 commission settings and 98 applied
migrations — and then:

1. takes a backup with `backup-database.sh` and requires a timestamped file, mode
   `0600`, a reported SHA-256 that matches the file, and a second backup in the same
   directory refused without touching any existing file;
2. restores it with `restore-database.sh` into a fresh **empty** database, typing the
   confirmation at a terminal that `script(1)` allocates, and requires the row counts of
   every installation table and of `schema_migrations`, the digest of the whole
   installation and the count of `public` tables to be identical, `migrate check` to
   accept the result, and a real login through the running server to answer `200` with
   account `1` of `Almacén` and `must_change_password`;
3. requires a dump truncated to half its bytes and a dump with 4 KiB of zeros written
   over it to be **refused** with the target unchanged;
4. forces a failure after the data was copied — an event trigger in the target refuses
   every `CREATE INDEX`, which `pg_restore` emits after the data — and requires the
   restore to fail as one transaction **rolled back**, with the target's counts and
   digest unchanged;
5. requires a wrong `--sha256`, a missing terminal (`setsid`) and a confirmation that
   does not name the database to be refused, each with the target unchanged.

Everything it creates lives in one `mktemp -d` directory outside the worktree — dumps,
the throwaway TLS certificate, the generated administrator password, the `web` directory
the server needs — and is removed on every exit path, including a failure or a signal.
It needs `docker` (through the fixture), `go`, `jq`, `curl`, `openssl` and the `script`
and `setsid` pair from util-linux.

## `preflight-warranty-open-claims.sql`

A read-only question to answer **before** migration `076` is applied, of a
database that already has `warranty_cases` (`065` applied): does a serial carry
more than one open warranty claim?

`076` creates the unique partial index `warranty_cases_one_open_claim` over the
rows already stored — `upper(btrim(serial_number))` where
`origin = 'warranty_claim'` and `phase <> 'closed'` — so a database that already
holds two open claims for one serial refuses that migration. Which of the two is
the real complaint is a person's decision; this script only reports the pairs
that need it.

```sh
psql "$(cat /path/to/database_url)" -f scripts/preflight-warranty-open-claims.sql
```

Run it immediately before applying `076` — before `migrate initialize`, and
before starting a server build that carries it — while the counters are stopped.
It is one statement with two CTEs: no `INSERT`/`UPDATE`/`DELETE`, no temporary
table, no function, no DDL, nothing that survives the session, and no extension
beyond the ones the migrations already require. Two consecutive runs print the
same rows, so it can be repeated until it is clean.

### Reading the result

* **`nothing to report: no serial has more than one open warranty claim`** — the
  single line a clean database prints, and `076` will build its index. The line
  is about serials with more than one open claim, never about the size of the
  tray: a database with hundreds of open claims of hundreds of different
  batteries prints exactly this line.
* **One row per open claim of an offending serial** — normalized serial,
  `case_id`, `case_number`, `phase`, `created_at`, `branch_location_id`,
  `sale_id`, the serial as the counter typed it, and the declared failure. The
  competing rows of one serial are adjacent, so they can be compared side by
  side.
* The key is `upper(btrim(serial_number))`, the exact expression `076` indexes,
  so ` abc/1 ` and `ABC/1` are reported as one serial: that is the pair the
  index would refuse.

### A serial with two open claims

Nothing in the script guesses between them: one of the two is a complaint a
branch is answering to a client about, and being older, or having the lower id,
is not evidence of which one is real.

1. Read both cases — `GET /api/warranty-cases/{id}`, or the branch's tray and the
   case history — and decide which one is the real complaint. A duplicate opened
   by mistake is usually the pair with the same serial, the same sale and the
   same declared failure minutes apart.
2. Take the duplicate out of the open set through the API, in whatever order its
   own phases allow (advance, resolve, release, deliver — a claim needs a loan
   before it can leave the branch). The case keeps its history and nothing is
   deleted.
3. Re-run the script until it prints the nothing-to-report line, then apply
   `076`.

**Do not edit `076` to guess.** The migration is one index over the stored rows
and a decision no SQL statement can make; applied migrations are immutable
(`internal/db.readApplied` compares their checksum), and an index that dropped or
picked one of the two rows would silently discard a case somebody is accountable
for. Do not delete or rewrite the duplicate row either: warranty history is
append-only, and the tray is what the branch answered the client with.

### If it is skipped

`076` fails as it builds the index, and startup fails with it: the server runs
`bootstrap.Initialize` → `db.Apply` before serving anything, so it exits with
`database initialization refused` and no route, login or tray is served until the
duplicate is decided. The database's own error is SQLSTATE `23505`,
`could not create unique index "warranty_cases_one_open_claim"`, with a
`Key (upper(btrim(serial_number)))=(...) is duplicated` detail naming the serial.
That detail is visible only to whoever ran the migration: the binaries print a
sanitized refusal and never driver output, so the offending serial has to be
found by running this script — the machine that failed does not name it.

### What it does not catch

* **Closed claims.** `phase = 'closed'` is outside the index by predicate. One
  open claim plus five closed ones of the same serial is not reported and is not
  a problem: a battery that failed twice is a new claim once its case closed.
* **Claims of another origin.** A `stock_defect` carries no serial at all (`065`
  forbids it) and the index names `origin = 'warranty_claim'`, so a finding on
  the shelf never collides here and is never reported.
* **A `NULL` serial.** `065` already forbids it on a claim, and a unique index
  treats `NULL`s as distinct, so it cannot collide and is left out.
* **Anything after it runs.** A claim opened between the preflight and the
  migration is outside it: run the script right before applying `076`, not hours
  earlier.
* **Any other migration.** This file knows the one index of `076`.

## `demo-seed.mjs`

A fictional demo dataset for a running local trial, created entirely over the
server's public HTTP contracts. It connects to nothing else: no database, no
migration, no Docker, no repository write. Every amount is a canonical
two-decimal Bs string, every name, phone and document is invented, and no
password is ever printed, logged or written anywhere.

```sh
node scripts/demo-seed.mjs --accounts-file "$HOME/.local/share/luson-demo/demo-accounts.json"
```

What it seeds, in this order (the closing is last because it freezes the branch):

1. a branch price for every one of the 76 batteries of the real catalogue, strictly
   below 1000 Bs, in every active branch 2..7 (`SUC 1`..`SUC 6`; `PUT
   /api/catalog/prices`, one write per battery, all six branches at once, never the
   warehouse at location 1);
2. four other products with typed fields — names distinct from the five complementary
   products the real catalog seeds (`Agua destilada 1 lts`, `agua destilada 2 lts`,
   `Agua acidulada 1 lts`, `borne positivo`, `borne negativo`), including *Agua
   destilada de 1 litro* — and their price in every active branch 2..7;
3. two suppliers, one for batteries and one for other products, each with the
   offers its own ingress documents name;
4. five warehouse ingresses: three of batteries and two of other products, one
   kind per document, with deterministic `operation_key`s and remito notes;
5. five transfers — two `send_to_warehouse` (from `SUC 1` and from `SUC 2`) and
   three `direct_shipment` (warehouse → `SUC 1`, warehouse → `SUC 2`, warehouse →
   `SUC 1`) — each driven through its documented acts (approve by the warehouse,
   dispatch by the physical origin, receipt by the physical destination);
6. two wholesale businesses, the wholesale amount of the batteries they buy, and
   five wholesale sales (three to the first business, two to the second) with
   `collected_at_issue` covering part of each total;
7. ten retail sales in each sale branch (`SUC 1` and `SUC 2`, ids 2 and 3): eight
   batteries sold at the branch's suggested price with one physical unit per piece,
   unique serials (`DMO-A-0001`…, `DMO-B-0001`…), terms of 6/12/24 months and a
   couple sold with no term, settled in cash, by cheque and mixed cash + transfer;
   plus two product-only sales per branch that include the distilled water
   (`"units": []`);
8. two warranty returns over sold serials, one per branch: the factory rejects one
   claim (`not_covered`) and repairs the other, which goes back to its client and
   closes with the delivery. A loan is unavoidable there and a loan may only hand
   over a model the used-battery pool already knows and holds, so the script
   first fills that pool through the documented factory-refusal route: one
   `stock_defect` finding on the shelf resolved `not_covered` + `stock`, whose
   units stay in the warehouse's used pool under the battery's catalogue model;
9. one settlement of `SUC 1` (branch 2): commission rate, opening, count, drawer
   draft, proposal by the warehouse and acceptance by the branch.

Against the real catalog its read-backs require 76 battery entries priced in every
active branch 2..7 below 1000 Bs, the nine other products present (the 5 seeded
complementary products plus the 4 demo products), and the 4 demo products priced in
every active branch below 1000 Bs.

It prints one line per phase with its `created`/`reused` counts and the document
ids, then a set of independent read-backs, and exits non-zero if any of them
contradicts the dataset.

Re-running it is safe and creates nothing new: every idempotent document carries a
deterministic `operation_key`/`retry_key`, and every record is looked up first by
its list route (prices, products, suppliers, businesses, transfers, stock entries,
sales by their serials, warranty cases by their serial, the settlement). A
`200` replay is treated as success.

Credentials, in this order (nothing is ever echoed beyond the username and the
source):

* `--accounts-file <path>`, else `DEMO_ACCOUNTS_FILE`, else the trial's own
  private file (`$HOME/.local/share/luson-demo/demo-accounts.json`), whose shape is
  `{"origin":"…","accounts":{"warehouse":{…},"branch_a":{…},"branch_b":{…}}}` with a
  `username` and a `password` per account;
* `DEMO_WAREHOUSE_PASSWORD`, `DEMO_BRANCH_A_PASSWORD` and
  `DEMO_BRANCH_B_PASSWORD` (plus the optional `DEMO_*_USERNAME`) as the fallback
  when no accounts file is readable.

`DEMO_BASE_URL` overrides the server address (`http://127.0.0.1:8080` by default).
Each account logs in exactly once, because the server throttles login attempts; a
`429` is waited out once (`Retry-After`) and a login the server refuses a second
time aborts the run with one line.
