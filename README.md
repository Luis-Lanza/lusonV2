# Luson inventory and transfers

Luson combines a Go API and PostgreSQL with a React/TypeScript frontend for
private login, inventory consultation and transfers across Almacén and its six
branches (`SUC 1`..`SUC 6`). The frontend uses the existing authenticated backend contracts;
a consulted inventory location does not change the account's assigned authority.

## Implemented workflows

- Consult inventory across the seven locations, with filters and pagination.
- Narrow the assigned location's listing to its low stock — the variants of active
  entries whose physical quantity is at or below the global threshold of their
  class — and follow the count beside the Inventario entry of the panel. The
  warehouse administrator sets the one threshold pair, batteries and other
  products, inside the catalog section.
- Record warehouse ingress and physical-count adjustments. Each document is of
  one catalog kind, batteries or other products, never both, and the stock screen
  lists both kinds with a kind filter.
- Create stock requests (`request_stock`), branch proposals to send stock to the
  warehouse (`send_to_warehouse`), and direct warehouse shipments to branches
  (`direct_shipment`).
- Browse transfer statuses and details; approve or reject proposals, dispatch,
  receive, or cancel before dispatch where the actor and current state permit.
  Direct shipments are authorized and reserved at creation, not approved later.
- Record receipt quantities and use the received-line count-correction and
  restitution workflows, preserving original receipt evidence. Count management
  shows compact per-product confirmed quantities, a pending current→proposed
  comparison, and collapsible revision history with reasons, actors and technical
  evidence. Pending proposals do not change stock; reception credit is not current
  inventory. Existing capture and counterpart review dialogs remain separate from
  the summary, including the proposer's authorized replacement action.
  Origin restitution management uses one desktop table and labeled mobile product
  blocks. Select a product, then explicitly consult before reviewing its permitted
  actions. The maximum is sent minus effective destination credit minus applied
  restitution: mathematical capacity, not evidence of physical retention or stock.
  The transfer table and original receipt remain above management, unchanged.
  Pending restitutions distinguish the proposed quantity from the applied amount
  and show the physical-origin declaration and its original reason. Proposal,
  decision and application audit details expand separately; rules and original
  selected-product quantities are secondary disclosures. Responsive acceptance
  remains tracked in `odd/tasks/transfer-origin-restitution-ux.md`.

See the [inventory API contract](apps/api/docs/inventory-api.md), the
[stock ingress contract](apps/api/docs/stock-entries.md), the
[stock adjustment contract](apps/api/docs/stock-adjustments.md) and the
[transfer API contract](apps/api/docs/transfers-api.md) for backend rules, the
[supplier contract](apps/api/docs/suppliers.md) for the warehouse counterparty
that offers catalogue entries and is required by every new ingress document, and
the [other products contract](apps/api/docs/other-products.md) for the second
catalog kind, the variant identity both kinds share and the surfaces that read
it today.
Frontend composition is in [App](apps/web/src/App.tsx) and
[TransferPending](apps/web/src/TransferPending.tsx), including the reachable
lifecycle, receipt, count-correction and restitution views. Contract documents
may retain earlier slice exclusions; frontend composition shows the integrated UI.

## Personal accounts and passwords

The protected warehouse account manages personal branch accounts and creates
zero-stock branches from **Administración**. Operators receive a temporary
password privately and must change it before accessing operational screens.
Every account, including the administrator, can use **Mi contraseña**; a
successful change closes all sessions and requires a fresh login.

If the sole warehouse administrator loses access, use the private server command
`recover-warehouse` with hidden, confirmed temporary-password input. See
[warehouse recovery](apps/api/docs/warehouse-recovery.md) for configuration,
policy and mandatory-change steps. There is no public recovery or second admin.

See [account administration](apps/web/docs/account-administration.md) for the
UI workflow, private credential handling and current API contracts. The L03/L04
contract below is historical; account IDs are now independent of location IDs.

## Repository map

| Path | Purpose |
| --- | --- |
| `apps/api/` | Go backend, PostgreSQL migrations, fixtures and API contracts |
| `apps/web/` | React/TypeScript frontend and frontend tests |
| `docs/` | Operational setup and historical verification documentation |
| `odd/tasks/` | Feature plans, scope and delivery evidence |
| `odd/design/` | Optional local design exports; not required to build or verify |

Start with [local deployment](docs/local-deployment.md) for configuration and
[historical L05 checks](docs/l05-checks.md) for the original deployment evidence.
[The application role](docs/database-role.md) states the database identity a
deployment connects as and the one-time step that creates it.
The deployment guide also states the operational defaults `compose.yaml` declares:
`restart: unless-stopped` on both services, bounded `json-file` logs (10 MiB × 3 per
container) and the per-request log on by default.
The [transfer UI publication task](odd/tasks/publish-transfer-ui.md) records the
bounded verification and publication work; it is not a general deployment guide.

## Verification and local-test status

Manual acceptance of the integrated transfer flows was reported by the user in
a local test environment, not a production deployment. The transfer UI
publication checks separately passed 2,570 frontend tests across 36 files,
79 focused creation tests, TypeScript checking and a frontend build. These are
recorded checks for that delivery milestone, not a guarantee for future changes
or a new automated browser end-to-end run. They do not establish production
readiness, real-stock reconciliation or operational rollout acceptance.

### Frontend verification quick path

With frontend dependencies already available, run from the repository root:

```sh
npm --prefix apps/web test
npm --prefix apps/web run test:r05
npm --prefix apps/web run typecheck
npm --prefix apps/web run build
```

These commands run Vitest, the R05 ownership and isolation suites, TypeScript
checking, and the compiled frontend build. The R05 suites use `node:test` rather
than Vitest and resolve their fixtures from the repository root, so the script
changes directory before running them; running `node --test` yourself from
`apps/web` fails on a doubled path. They can write workspace caches and build
outputs. By themselves they do not
update an already-running frozen manual-test environment or its database, nor
do they deploy the generated assets. Keep verification separate from that
running environment. Dependency installation, runtime startup and database
changes require separate instructions; none is part of this quick path.

#### Focused development loop

Waiting for the full suite on every save is the wrong loop. Two targets run a
focused part of it, and neither one changes what the gate above runs:

```sh
make test-pg-pkg PKG=./internal/inventory
make test-web-file FILE=src/useInventory.test.ts
```

The first runs one Go package inside one fixture cycle, so no PostgreSQL has to
be started by hand; it deliberately drops `-count=1` (the Go test cache answers
a rerun that changed nothing) and runs one package at a time. The second runs
one Vitest file, or several space-separated ones. An empty `PKG=` or `FILE=`
prints a usage line and exits non-zero instead of quietly running everything.
The full suites are the pre-commit gate, not the save loop.

### Opt-in Go to TypeScript seam check

One frontend test bridges the real Go HTTP output into the strict TypeScript
decoders: `apps/web/src/transferUnifiedReconciliationSeam.test.ts`. It is
skipped by default because it needs an artifact this repository cannot commit.
The Go half is opt-in as well: `TestURHTTPCodecSeam` skips unless
`LUSON_UNIFIED_SEAM_EXPORT=1` is set and an admitted fixture is present. To run
the pair, capture the Go test's stdout into a file and point the frontend at it:

```sh
cd apps/api
go test ./internal/httpapi -run '^TestURHTTPCodecSeam$' -count=1 -v > /tmp/seam.out
cd ../..
LUSON_UNIFIED_SEAM_STDOUT=/tmp/seam.out npm --prefix apps/web test
```

When the variable is set the check is strict: a missing or malformed capture
fails instead of falling back to a copied fixture. When it is unset the suite
reports as skipped, never as passed.

`make test-pg-seam` runs the same pair as one command: one fixture cycle that
runs only the export and writes the capture to `$(SEAM_CAPTURE)`, which defaults
to `$TMPDIR/luson-unified-seam.out`. A failed export deletes the file instead of
leaving a partial one, so a truncated capture is never read as a passing one.
`.github/workflows/verify.yml` runs that target and then the spec itself in the
`go-postgresql` job, where the fixture lives, so CI checks the pair without
making the frontend job wait for the whole database suite.

## Continuous integration

`.github/workflows/verify.yml` runs on every push to `master` and every pull
request, in four jobs. The frontend job installs from the lockfile with `npm ci`
and runs lint, typecheck, the Vitest suite, the R05 ownership and isolation
suites, and the production build. The Go job runs `gofmt`, `go vet ./...` and
`go build ./...`. The image job runs `make image-check` (below). The database
job runs `make test-pg` against the audited fixture and then, in one more
fixture cycle, the Go to TypeScript seam pair: the export, and the Vitest spec
that reads it strictly.

The image job is the delivery check, and it exists because the absence of it was
measured: until it was added this workflow built the Go binaries, the suites and
the web bundle but never the image, so a `Dockerfile` that could not compile
stayed green. `make image-check` runs the two checks a deployment depends on and
nothing else: it resolves `compose.yaml` with placeholder configuration (`docker
compose config --quiet`, so a variable the file demands is supplied and a file
that no longer parses is red) and it builds the runtime image through compose
(`docker compose build app`, the same context, target and tag the operator
runs). It catches **an image that does not build and a compose file that does not
resolve**. It catches nothing else: it starts no container, so it proves no
runtime behaviour — health, restart policy, request logging, a login — and it
applies no migration. Run the deployment itself, per
[the local deployment notes](docs/local-deployment.md), for those. No secret, no
database and no registry login are needed: the base images are public.

`go test ./...` is deliberately **not** part of it. Every PostgreSQL-backed test
requires `LUSON_TEST_PG_MANIFEST` to name a parent-owned fixture whose root path
is machine specific, and admission fails closed by design, so the step would be
red on every run. The Go suite runs where its fixture lives, not in this
workflow. Adding it without providing the fixture would trade a real signal for
permanent noise.

The seam check needs a capture produced by a Go test against that fixture, so it
runs in the database job: `make test-pg-seam` exports the capture and the Vitest
spec reads it through `LUSON_UNIFIED_SEAM_STDOUT`, strictly. In the frontend job,
which holds no capture, that spec reports as skipped, never as passed.

### Nightly browser suite

`.github/workflows/e2e.yml` runs the whole Playwright suite of `apps/web/e2e`
once a night and on demand, through `./scripts/test-e2e.sh`. One command brings
the cycle up and down: an ephemeral PostgreSQL with its data directory on a
tmpfs, the migrations to the head of `apps/api/migrations`, the three accounts
over a private controlling terminal, the frontend build, the API on the origin
the suite drives, the suite itself, and a teardown that stops the API and drops
the database even when a spec fails.

It is deliberately **not** part of `verify.yml`: it boots a real server, a real
PostgreSQL and a real Chromium, mutates stock in every spec and takes far longer
than the pull-request gates, so it runs nightly instead of per pull request. It is
also not a substitute for `make test-pg`: the Go suites prove migrations and
queries under the audited fixture admission, and this one proves screens against
a single database. See [the nightly end-to-end suite](docs/e2e-nightly.md) for how
to run it locally, how it chooses the loopback origin it serves, and what it does
not cover.

## Historical L01–L05 verification status

L01–L04 independently passed; their PostgreSQL bindings are historical and
retired. L05 added compiled same-origin assets, private file configuration and
two-service Compose. Its independent fictional local deployment verification
passed real HTTPS/browser/persistence checks, not operational acceptance.
Transfers were outside that historical slice, and so was any importer: the
versioned first installation documented today is later work.

The L05 verifier passed all seven commands: 107 frontend tests with
no skips, Go webui/config and three CLI packages, vet, typecheck, build and the
real Compose runtime. Acceptance covered exactly app/db, private NSS-trusted
TLS without host installation or certificate bypass, nine hidden PTY inputs,
all nine account/location combinations, warehouse390px and desktop1280px,
filters and pagination. Recreation on the **same volume** preserved the **same
cookie/session**, stock and checksums; bootstrap replay refusal and revocation passed.

The parent completed owned test-resource cleanup and retired the manifest.
Reruns need a newly authorized fixture, not a historical binding. Real stock,
operator provisioning/certificates, hosting/network rollout and backups were
out of scope for L05. No pixel-perfect claim is made.

## Authentication setup

There are two first installations and a deployment uses exactly one of them.

- **A deployment** installs the versioned places, the versioned catalog with its zero
  balance matrix, the six branch accounts and commission settings from
  `INFORMACION DE SUCURSALES` and the **first administrator** (account `1` of
  `Almacén`, `display_name = 'ARIEL COSON'`) with `apps/api/cmd/importer`, documented
  in [first installation](docs/first-installation.md). The six branch accounts are
  enabled with `must_change_password` and an unusable random initial password hash, so
  the administrator resets each password from Administración before handing access
  over. It creates no listener and no route: the first login is the ordinary login
  route.
- **The fictional local trial** keeps the interactive procedure below: three accounts
  (Almacén, `SUC 1` and `SUC 2`), from a private terminal.

The two refuse each other. `bootstrap-accounts` requires no existing account, so a
migrated database installs either the first administrator or the trial's three accounts.

1. Initialize/check the database as described below. Migration002 adds only
   `auth_accounts`, `auth_sessions` and `auth_throttle`; migration001 and stock
   initialization remain unchanged.
2. From `apps/api`, run `go run ./cmd/bootstrap-accounts` in a private terminal.
   Use a private `LUSON_DATABASE_URL_FILE` and explicit `LUSON_PROFILE`
   configuration. Generated test DSNs may still use `LUSON_DATABASE_URL`, but
   exactly one provider must be present (even empty duplicates are rejected). The CLI accepts no arguments, account-password environment
   variables, credential URL, redirected credential file or piped input. It
   opens `/dev/tty` and hides **both usernames and passwords**, with confirmation,
   in Almacén / `SUC 1` / `SUC 2` order. Do not record the terminal.
3. Supply your own three distinct usernames and three distinct passwords. Names
   are case-sensitive ASCII `[a-zA-Z0-9_.-]`, 3–64 bytes. Passwords are 12–128
   UTF-8 bytes without NUL. There are no operational defaults. Provisioning is
   all-three transactional, requires the versioned seven places, and refuses
   existing complete **or partial** accounts; replay never changes accounts or
   balances. The CLI does not initialize trial data. It needs the versioned
   places, so it runs against a trial install and never against a deployment
   whose first administrator is already installed.
4. Set explicit `LUSON_ORIGIN`, `LUSON_LISTEN` and `LUSON_WEB_DIR` (the compiled
   `apps/web/dist` directory), then run `go run ./cmd/server`.
   For an explicit `local-trial` only, `http://localhost:8080` and
   `127.0.0.1:8080` are valid technical examples. HTTP requires both origin and
   listener to be localhost/loopback; LAN/public insecure listeners are refused.
   HTTPS requires `LUSON_TLS_CERT` and `LUSON_TLS_KEY` paths. Production **must**
   use HTTPS and a certificate/key that actually load before any DB startup or
   listener opening. The server itself terminates TLS; forwarded headers are
   not trusted and no third deployment service is assumed.

`GET /api/health` is the service probe, registered beside the auth contract. It
needs no session, sets no cookie and writes nothing to the database: it answers
`{"status":"ok"}` with 200 only when PostgreSQL answers a ping bounded to two
seconds, and `{"status":"unavailable"}` with 503 otherwise, and it publishes no
DSN, build version, row count or migration state. The runtime image is
`scratch` — no shell, `curl` or `wget` — so the probe is the server binary itself:
`server healthcheck` requests the local listener derived from `LUSON_ORIGIN` and
`LUSON_LISTEN` over the configured certificate, and exits 0 on the healthy
document, 1 on every other answer. The image declares `HEALTHCHECK` with that
probe and the `app` service of `compose.yaml` declares the same one.

The server calls `bootstrap.Initialize(ctx, pool, profile)` once on startup.
It does not provision accounts, overwrite balances, invent business responses
or expose public registration, public recovery or direct inventory write routes.
Protected account administration uses the separate authenticated admin contract.
Transfer mutations use their separate authenticated API contract.
Compiled public assets are composed outside the API mux; unknown paths never
become the SPA index. The runtime image contains no frontend development server.

## Browser navigation

Inventory, the transfer list and transfer details use hash URLs:
`/#/inventario`, `/#/transferencias` and `/#/transferencias/<id>`.
Private account screens use `/#/administracion` (warehouse administrator only)
and `/#/mi-contrasena` (every completed-password account). Mandatory-password
sessions see only the password gate and logout, regardless of the requested hash.
Refresh and browser Back/Forward restore the selected view. Detail links fetch
fresh data after authentication and retain the backend's participant checks;
a URL does not grant access. Signing out clears the current private route.
Drafts, open dialogs and pending operation recovery remain memory-only and are
not restored by refreshing. Unknown or malformed routes show Inventory.

## Authentication API contract (for L03/L04)

All responses are `Cache-Control: no-store`; JSON errors are
`{"error":"<code>"}`. Same-origin fetches must retain cookies. No CORS is enabled.

| Route | Request | Response |
| --- | --- | --- |
| `GET /api/auth/session` | No credential body | 200 anonymous: `authenticated:false`, `csrf_token:string`; or 200 authenticated: `authenticated:true`, `identity`, `csrf_token:string` |
| `POST /api/auth/login` | JSON object with **only** string `username`, `password`; maximum1024 bytes | 200 authenticated response identical to session; fresh session cookie |
| `POST /api/auth/logout` | Empty body; mutation headers and cookie | 204 empty response; persistent revocation and cleared cookies |

`luson_session` is a browser-session cookie: it has no `Max-Age` and no `Expires`, so closing the browser requires logging in again. Sessions have no inactivity timeout or absolute age ceiling; explicit logout, credential/password change, disabled or retired accounts and administrative revocation close them. `luson_prelogin` remains a600-second cookie.

`identity` has `account_id:number`, `username:string`, and
`location:{id:number,name:string}`. In the first installation account `1` is assigned to
`Almacén` and the trial accounts are assigned to `SUC 1` and `SUC 2` (places `2` and
`3`); the versioned places are `Almacén` and `SUC 1`..`SUC 6`. The server derives all
identity fields from PostgreSQL; actor/location parameters cannot change assignment.
Every account can consult all seven inventories without changing this assignment.

Before login, fetch session and send its `csrf_token` in `X-CSRF-Token` together
with the exact configured `Origin`. The anonymous response creates a600-second
HttpOnly prelogin cookie; CSRF is domain-separated SHA-256 derived from that
random cookie. Authenticated CSRF is instead derived from the secret session
cookie, so it remains available after handler/process recreation without storing
raw secrets. Both mutation routes require exact Origin, CSRF and, when supplied,
`Sec-Fetch-Site: same-origin`. Fetch session again after revocation or logout.
The browser cannot read either cookie. The prelogin cookie is cleared on login.

Missing, invalid, unknown and wrong credentials return the same401
`invalid_credentials`; malformed JSON (including null/non-string values,
duplicates, unknown keys and trailing input) returns400 `invalid_request`.
Origin/CSRF violations return403 `forbidden`; throttling returns429
`rate_limited` with `Retry-After: 60`; database failures return503
`service_unavailable` without driver details. Wrong methods return405 with Allow;
logout is never GET. Revoked or otherwise closed sessions become anonymous through session
GET; reusable `auth.Service.Middleware` rejects them with401 and places only a
server-resolved `auth.Identity` in request context (`auth.IdentityFrom`). Future
mutations must also apply the origin/CSRF guard; middleware alone is not CSRF.

## Authentication technical defaults and limits

- Passwords: maintained `x/crypto` Argon2id,19MiB,2 passes,1 lane; independent
  CSPRNG16-byte salts and32-byte hashes in fixed-parameter PHC encodings. Corrupt
  encodings cannot request attacker-selected memory/cost. These are technical
  security defaults, not new business rules.
- Sessions: CSPRNG32-byte opaque tokens; PostgreSQL stores only SHA-256 token
  hashes. No inactivity timeout and no absolute age ceiling: a session stays
  valid until closed by explicit logout, password/credential change
  (`authority_version`), a disabled or retired account, or administrative
  revocation. Active reads record `last_seen_at` activity at most once per
  minute; `X-Luson-Passive: 1` and `Peek` never touch it. Login revokes the
  presented old session and creates a new one in one transaction. Conditional
  SQL activity updates cannot clear revocation or revive a closed session. No
  retention cleanup service exists; closed session rows remain as audit evidence.
- Cookies: `luson_session` is a browser-session cookie with no `Max-Age` and no
  `Expires` (closing the browser requires a fresh login), and `luson_prelogin`
  lasts600 seconds; both use Path=/, HttpOnly, SameSite=Strict, no Domain; Secure
  on HTTPS, including required production TLS. Logout clears the identical
  names/path/flags. The loopback HTTP trial exception is not production transport
  protection.
- Throttling precedes expensive hashing: persistent fixed one-minute windows,
  10 attempts/IP bucket,10/username bucket,60/global. Fixed4096 IP and4096
  username hash buckets plus one global row bound limiter storage to8193 rows.
  Collisions conservatively share limits and may deny unrelated users. All
  attempts, including successful ones, count; distributed attacks can exhaust
  the global budget. TCP peer IP only: X-Forwarded-For cannot bypass it. There is
  additionally a **process-local** two-hash concurrency cap (not shared across
  processes); PostgreSQL limits remain persistent/shared. No proxy trust is
  configured. Authentication behind a proxy would share that proxy's IP budget.
- Runtime timeouts:5s headers,10s reads,15s writes,60s idle;8KiB headers, and a
  90 s default startup budget for connecting and applying the pending schema
  (`LUSON_STARTUP_TIMEOUT_SECONDS`, see [startup budget](#startup-budget-and-schema-version)).
  Database access uses the application role, not the image's administrative
  superuser: [the application role](docs/database-role.md) states its grants, why it
  is not the superuser and what an operator has to create. Role creation is not
  automated. Go strings
  cannot guarantee secret-memory erasure; the CLI clears temporary byte input
  but must retain credentials in memory until the transaction finishes.

## Authentication checks

All PostgreSQL tests require **one nonsecret environment pointer**:
`LUSON_TEST_PG_MANIFEST`, an absolute path to a fresh parent-owned
`luson.test-pg/v1` manifest. Missing, inactive or mismatched admission fails
before SQL; there is no skip, historical binding, default-bridge fallback,
host PostgreSQL installation or credential DSN environment provider.

The parent prepares and owns the isolated PostgreSQL17.9 fixture: an internal
private Docker network, no published host ports, and temporary private data.
The manifest and its private DSN file must be regular, nonsymlink, UID1000,
mode0600 files. Do not print their contents or copy credentials into commands,
environment variables or logs. Read-only Docker inspection verifies full
container/network/image identities, exact ownership labels, IPAM, private
address and bind metadata before database creation and cleanup.

`internal/testpg.Open(t)` creates only a cryptographically named **empty
database**, with a bounded pool; callers initialize their own schema/accounts.
The old `internal/auth/testpg` import path delegates to the same helper.
Cleanup closes the pool, rechecks admission and drops only its recorded database
with the matching owner and catalog identity. Tests never create, stop or remove
Docker resources or drop the admin database. Parent fixture lifecycle remains
separate; a manifest does not grant Docker lifecycle permission.

Historical L02–L05 commands and retired bindings are evidence only, not runnable
defaults. Earlier records remain in
`odd/evidence/login-inventory/l02-auth-checks.md` and
`odd/evidence/login-inventory/l03-inventory-checks.md`.

## Run the foundation checks

Requirements: Go 1.27, Python 3 for source comparison, a running Docker daemon,
and the freshly admitted parent-owned fixture described above. Set
`LUSON_TEST_PG_MANIFEST` to its absolute manifest path (not a DSN) in the test
shell before running PostgreSQL checks. From the repository root:

```sh
python3 apps/api/fixtures/normalize.py '/tmp/marca modelo amperaje.xlsx'
cd apps/api
# Fixture-independent admission checks:
go test ./internal/testpg -run '^TestR01AdmissionPure$' -count=1
go test ./internal/auth/testpg -count=1
# Requires LUSON_TEST_PG_MANIFEST from the parent-owned fixture:
go test ./internal/testpg ./internal/bootstrap -run '^(TestR01AdmissionPostgres|TestPostgres|TestAccountsAtomic|TestAccountsPartialRefusal)$' -count=1
go vet ./...
```

The foundation integration test **always runs**, without a skip path, through
that same admission boundary. Its schema/seed, replay, rollback, checksum,
unknown-table and eight-concurrent-initializer assertions remain unchanged.
There is no independent default-bridge container setup. If a process is forcibly
killed, its generated database can remain; the parent must inspect and handle
that exact owned database rather than using wildcard drops or Docker cleanup.

## Initialize or check a privately configured database

Supply the path to a private `LUSON_DATABASE_URL_FILE` for operational use.
Generated isolated tests retain environment `LUSON_DATABASE_URL` compatibility.
Do not put a password/DSN in this repository, logs, command arguments, or shared
shell history. File rules and Compose ownership are in the deployment guide.
In the `production` profile the URL must also **state its transport mode**: a URL
without an explicit `sslmode` is refused at startup, by name, before any
connection is attempted, because the driver's own default (`prefer`) silently
falls back to plaintext. Stating `sslmode=disable` is a legitimate answer for a
database on the same private network; the rule is no silent default, not TLS
everywhere. The `local-trial` profile keeps accepting the URLs it always accepted.
The same URL names the application role, which is not the database superuser; see
[the application role](docs/database-role.md) for its grants and the one-time
step that creates it.
Set `LUSON_PROFILE` explicitly to one of:

| Profile | `initialize` behavior |
| --- | --- |
| `production` | Apply schema only; never insert fictional balances. |
| `local-trial` | Apply schema and atomically seed the fictional opening dataset once. |

Schema only is what the **server's startup** does under `production`. The first
installation of a production database is a separate, explicit act:
`apps/api/cmd/importer` writes the versioned places, the versioned catalog with its zero
balance matrix, the six branch accounts and commission settings, and the first
administrator (`display_name = 'ARIEL COSON'`), and it refuses a database that already
holds accounts. The importer is built into the runtime image beside the server, from
the same commit, so a first installation needs no second build and no mounted binary.
See [first installation](docs/first-installation.md).

The same binary has the documented destructive **reset-and-seed** route for a database
that already holds data: `importer --reset --confirm <database>`, after taking a backup
with `scripts/backup-database.sh`. It drops schema `public`, reapplies all 97 migrations
and loads the real S1–S7 dataset in one transaction, never `DELETE`s or `TRUNCATE`s a
guarded table, and refuses a wrong or missing confirmation before any connection or
write. The normal no-argument run keeps its refusals unchanged. The exact production
Compose and local commands, the confirmation rule and every rollback case are in
[first installation](docs/first-installation.md#reset-and-seed--destructive).

From `apps/api`:

```sh
go run ./cmd/migrate initialize
go run ./cmd/migrate check
```

Missing URLs, invalid PostgreSQL URLs, and unsupported/missing profiles are
rejected. CLI errors deliberately omit driver details because those can expose
connection data. `check` verifies migration tracking and accepts either a wholly
empty data schema or a complete initialized dataset; it never repairs or seeds.
The historical foundation workflow above does not cover reset, drop, backfill
or real-stock import: the versioned importer
([first installation](docs/first-installation.md)) installs the places, the
catalog, the branch accounts and commission settings and the first administrator, and
states every quantity as zero until a counted, audited operation says otherwise. The
explicit destructive reset-and-seed
route of that same importer replaces an existing installation's content with the real
initial dataset in one transaction; it is separate from `migrate initialize` and
never repairs a partial dataset in place.

For server integration, `bootstrap.Initialize(ctx, pool, profile)` is the
entry point. `db.Apply` and `bootstrap.Seed` are separate transactional functions.
Schema application can commit independently of a failed seed; no partial seed
can commit. Both acquire the same transaction-scoped PostgreSQL advisory lock,
so concurrent starters serialize safely. One `schema_migrations` table records
versions and SQL checksums. Changed, unknown, or noncontiguous applied migrations
are refused rather than silently reapplied.

## Startup budget and schema version

The server spends one declared budget on the only two startup steps long enough
to run out of one: connecting to PostgreSQL and applying the embedded schema. It
is `LUSON_STARTUP_TIMEOUT_SECONDS`.

| | |
| --- | --- |
| Variable | `LUSON_STARTUP_TIMEOUT_SECONDS` |
| Accepted | Exactly a whole number of seconds, `1`–`3600`. No sign, unit suffix, fraction, exponent, whitespace or leading zero. |
| Absent | The documented default, `90` seconds. |
| Refused | `invalid startup timeout configuration`, before TLS is loaded, before any listener exists and before the database is touched. |

**The default is measured, not guessed.** On the fixture host (`postgres:17.9-bookworm`
on a Docker bridge, cold empty database, all pending migrations of `apps/api/migrations`
pending) applying the whole embedded schema takes **281 ms** over five
samples of `db.Apply` in `go test ./internal/db`, and the complete first startup
through the server's own entry point — first connection included — takes
**0.24 s** in `go test ./cmd/server`. The 30 s fixed timeout this replaced was
therefore not tight on that host: it was 125× the measured work. The default is
still raised above it for the boot that is not that host — a first production
boot with a cold volume and slower disks, and a second starter queued behind the
schema advisory lock while the first one applies everything — to 90 s, 360× the
measured work, which still ends inside the window the image's own health check
allows before the container is reported unhealthy.

An exhausted budget is a **named** failure and never a driver diagnostic:

```text
startup timeout exhausted: connect stage did not finish within 90s
startup timeout exhausted: initialize stage did not finish within 90s
```

The stage is `connect` (DNS, TCP, TLS, login) or `initialize` (the schema and
seed transaction). A budget that is *not* exhausted changes nothing: every other
startup refusal keeps its own fixed text, so a reachable database that refuses an
installation never looks like a timeout. Nothing from the driver, the DSN or the
key material travels with either message.

A database already at head starts **without reapplying anything**: `db.Apply`
reads `schema_migrations` first and applies only the versions after it, and a
startup against a database at head leaves every version, name, checksum and
application timestamp identical. That is asserted by comparing the whole table
before and after, not assumed.

### Why a downgrade refuses to start, on purpose

`db.readApplied` compares the applied rows against the embedded set row by row,
and a tracking set **larger** than the embedded one is an error, not a warning.
Deploying an older image against an already-migrated database therefore fails to
start. This is deliberate: an older binary was written against a schema that no
longer exists, it cannot know what a later migration changed, and starting it
anyway would serve a process whose queries contradict the database. The same
rule, from the other side, refuses an applied migration whose SQL **checksum**
changed. To move backwards, restore a database backup taken before the upgrade
and deploy the image that matches it; there is no automatic rollback and no
"apply anyway" flag, because a silent one would be a correctness bug with a
friendly name.

## Backup and restore

A named volume is not a backup: it is the database, and it fails with it. Two commands do
it, and [the deployment guide](docs/local-deployment.md#backup-and-restore) states the
whole procedure, the measured cost, what it does not cover and the retention the operator
has to apply.

```sh
# the backup, into a directory the operator chooses (outside this repository, mode 0700)
mkdir -p ~/luson-backups && chmod 700 ~/luson-backups
./scripts/backup-database.sh --output ~/luson-backups

# DESTRUCTIVE: replaces the data of the target database
docker compose stop app
./scripts/restore-database.sh --input ~/luson-backups/luson-<UTC time>.dump \
  --sha256 <the digest that backup printed>
docker compose up -d app
```

The dump is `pg_dump`'s custom format — what a restore applies whole, never plain SQL that
can stop half way — mode `0600`, named after the database and the UTC time, never
overwriting an existing file, and read back as a complete archive before it is kept. **It
holds the whole business dataset in clear text**: treat it as the data itself. The
restore refuses a truncated or corrupted archive before it connects to anything, verifies
the recorded SHA-256 when one is given, asks for the database name typed at the terminal,
refuses to run unattended or behind a running `app`, and applies everything in one
transaction, so a failure leaves the database exactly as it was. Neither command deletes
a backup: rotation is the operator's policy, not a default action.

This is what the downgrade rule above points at. A downgrade is refused on purpose, so the
backup taken before an upgrade is the only way back: **restore the backup taken before the
upgrade, then deploy the image built from the same commit as that backup.**

Restoring a dump and resetting to the real initial dataset are two different destructive
operations: a restore puts back one backup's whole content, while
`cmd/importer --reset --confirm <database>` wipes the current content and reloads the
versioned S1–S7 dataset. The reset also begins with a backup; its exact commands and
confirmation word are in
[first installation](docs/first-installation.md#reset-and-seed--destructive).

`make test-backup` proves the round trip against the repository's own PostgreSQL fixture.
It installs a real dataset with `cmd/importer` (7 places, 81 catalog entries — 76
batteries and 5 complementary products — 157 variants, 1,099 balance rows, 486 branch
prices, 76 wholesale prices, 1 provenance row, 7 accounts — the first administrator and
the six branch operators — and 6 commission settings), dumps it, restores it into a
fresh empty database, and requires identical row counts of every installation table and
of `schema_migrations`, an identical digest of the whole installation, `migrate check`
passing and a real login as account `1` of `Almacén` through the running server. It then
requires a truncated dump and a corrupted dump to be refused with the database untouched,
a restore that fails after the data was copied to be rolled back, a wrong SHA-256 to be
refused, and the restore to refuse a missing terminal and a confirmation that does not
name the database. The script pins the fresh-install counts `7,81,157,1099,1,7,96`
(places, catalog entries, variants, balances, provenance, accounts, applied migrations)
and prints the measured dump size and timing on every run.

## Data and provenance

| Contract | Implementation |
| --- | --- |
| Locations | `Almacén`, `SUC 1`..`SUC 6`, from `internal/catalog/locations.json`; warehouse canonical name and branches verbatim trimmed |
| Staff and commissions | `apps/api/fixtures/staff.json` from sheet `INFORMACION DE SUCURSALES`: six branch operators on locations 2..7 (locations, usernames, display names), warehouse manager `ARIEL COSON`, six canonical commission rates `0.00/4.50/3.00/0.00/3.00/3.00` |
| Source | External `PDF-assets/datos-luson.xlsx`, sheets `PRECIOS`, `INFORMACION DE SUCURSALES`, `PRODUCTOS COMPLEMENTARIOS` (trimmed names) |
| Catalog | 81 exact entries: 76 batteries across 8 brands plus 5 complementary products (`kind = 'other'`) |
| Battery variants | 152 explicit L/R pairs; each complementary product has one null-polarity variant (157 variants total) |
| Branch prices | 486 rows: 6 branches × 81 entries; batteries suggested=sheet and min=suggested−50 Bs, products min=suggested, warehouse 1 excluded |
| Wholesale prices | 76 rows, batteries only, from `PRECIOS CLIENTES POR MAYOR` |
| Balances | 1,099 location/variant rows (7 places × 157 variants), zero from the import; nonnegative integer existing/reserved in trials |
| Availability | Stored generated SQL column `existing - reserved` |
| Capacity | Positive `numeric(12,6)` Ah, exact Go decimal strings; never floats or integer truncation |

Catalog metadata and prices are real and Excel-derived; only the local-trial opening
stock quantities are fictional. The source's doubtful rows load verbatim trimmed
(`CAR BATTERY 80D31` at 80 Ah, `FM-POWER` model `150`, `TOYO BT50L`, the duplicated
70 Ah `BT70`/`N70` models, brands such as `TOYO FREE`), and the complementary products
load with their listed prices and no custom fields.

`apps/api/fixtures/catalog.json` is derived from `PDF-assets/datos-luson.xlsx` by
`apps/api/fixtures/normalize.py`, embedded into Go, and includes the source SHA-256,
the three sheet names, the dataset counts, exact JSON decimal numbers, entry cell
references and the source branch/wholesale prices. The same normalizer writes
`apps/api/internal/catalog/locations.json` and `apps/api/fixtures/staff.json`; it reads
XLSX ZIP/XML with the Python standard library without modifying the source workbook.
The source workbook is not copied into this repo. Source comparison checks all three
fixtures entirely, not only one example; only intentional source maintenance should use
`--write`, and an initialized database rejects a changed fixture fingerprint.

Source SHA-256:
`8d24a19582c733c663bab7f0efaf182dec6a7c554fea2d7943977cf48297d381`.

## Fictional opening quantities and preservation

Explicitly authorized trial quantities are `(variant_id * 7 + location_id * 11)
mod 31`: varied 0–30, with zeros in every location and distinct quantities for
each location/variant. They are not physical stock observations or values taken
from mockups. Reserved starts at zero; there are no phantom transfer holds.
`initialization_metadata.stock_origin = 'fictional-local-trial-v1'` records this
provenance internally, and `versioned-catalog-import-v1` (migration085) records the other
installation this repository knows: the import of the versioned catalog and places with
the zero matrix, which states no quantity at all. Neither value is an application demo
label, and neither names a customer, a branch, an operator or a date.

Seeding refuses any partial existing dataset. On replay it checks catalog,
variants, locations, counts, source SHA, and fixture fingerprint, but **never
compares or resets existing/reserved values to the trial formula**. Deleted
balance rows cause an error, not a reseed. SQL triggers seal catalog, variants,
locations, and initialization metadata against mutation. Database owner-level
administration is not a security boundary; L01 predates [the application
role](database-role.md), which is what a deployment connects as.

The tests cover exact source counts/decimals, configuration safety, invalid
quantities, schema/seed rollback, SQL constraints, migration drift, production
seed rejection, replay preservation, incomplete-data refusal, and eight
concurrent initializers. L05 independently passed durable-volume recreation and
real browser checks for the isolated fictional trial (see historical status above).
The isolated tmpfs test container and named deployment volume are not backups;
[backup and restore](#backup-and-restore) is the procedure that is.
