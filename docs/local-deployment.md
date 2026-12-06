# Local HTTPS deployment candidate

## What this delivers — and what it does not

Exactly two services: **app** serves compiled React and the Go API on one HTTPS
origin; **db** is PostgreSQL17.9 with unpublished ports and persistent named
storage at `/var/lib/postgresql/data`. No Vite, proxy or additional runtime.

This is an authorized **fictional local HTTPS trial**, not real operational
stock, certificate issuance, account defaults, backups or network rollout.
[L05 checks](l05-checks.md) distinguish source checks from pending runtime checks.
The `production` profile applies empty schema only, and a clean production
database is installed by the separate, documented importer
([first installation](first-installation.md)): the versioned places, the versioned
catalog with the zero balance matrix and the first administrator. That procedure
creates no listener and no route, so nothing here becomes reachable without a
session, and switching profiles never disguises trial stock as operational data.

## Prepare private configuration outside the repository

Use an external private directory, not the build context, with mode0700.
Supply your own PostgreSQL password, its corresponding DSN, and externally
issued/trusted TLS certificate/key. There are no default passwords/accounts.
Keep account credentials out of these files: they are entered only in the
private interactive bootstrap terminal.

Export **paths and nonsecret settings only**:

| Variable | Required value |
| --- | --- |
| `LUSON_PROFILE` | Explicit `local-trial` or `production` |
| `LUSON_DB_PASSWORD_FILE` | Absolute external private PostgreSQL password file |
| `LUSON_DATABASE_URL_FILE` | Absolute external private PostgreSQL URL file |
| `LUSON_TLS_CERT_FILE` | Absolute external certificate PEM file |
| `LUSON_TLS_KEY_FILE` | Absolute external private key PEM file |
| `LUSON_ORIGIN` | Exact trusted HTTPS browser origin including nondefault port |
| `LUSON_HTTPS_PORT` | Explicit nonzero unoccupied host port |
| `LUSON_APP_UID`, `LUSON_APP_GID` | Optional matching **nonzero** host IDs; defaults1000:1000 |
| `LUSON_STARTUP_TIMEOUT_SECONDS` | Optional startup budget in whole seconds, `1`–`3600`; default `90`. Budgets the connect and schema-apply steps only. |
| `LUSON_REQUEST_LOG` | Optional per-request log switch. Compose defaults it to `1`; an explicitly **empty** value turns it off, and any non-empty value, `"0"` included, turns it on. |

Compose publishes **127.0.0.1 only**. A local trusted origin may use localhost or
127.0.0.1 with a matching certificate SAN. Existing HTTPS policy permits the
container listener `0.0.0.0:8443`; the loopback-only HTTP development policy is
unchanged, not broadened for Docker. Never disable TLS trust in a browser.

The DSN file contains a URL for the `luson` database at Compose hostname `db`,
port5432, naming the **application role** and **stating its transport mode**:

```text
postgres://<application role>:<url-encoded password>@db:5432/luson?sslmode=disable
```

Both halves are required. In `production` the server, the importer and `migrate` refuse
a URL that states no transport mode, by name, before TLS is loaded, before any listener
exists and before any connection is attempted:

```text
a production database URL must state sslmode (for example sslmode=disable for a database on the same private network without TLS)
```

The three administrative CLIs (`bootstrap-accounts`, `recover-warehouse`,
`transfer-recovery`) refuse the same URL before opening anything too, but they print
their fixed `invalid database configuration` line instead: they flatten every loader
refusal into one text, and the field name is reported by the binaries a deployment
starts with.

The rule is **no silent default**, not "TLS or nothing". The `db` service of this file
serves no TLS on the private `luson` network, so `sslmode=disable` is the honest
statement of what this candidate does and it is what the URL file must say. A database
reached outside this Compose that terminates TLS states `require`, `verify-ca` or
`verify-full` instead. Nothing is inherited from the driver, whose own default is
`prefer` — a mode that falls back to plaintext on its own, which is exactly the
unstated choice the refusal exists to prevent. The `local-trial` profile is unchanged:
it accepts every URL it accepted before, because that profile exists for a local
database.

The role is **not** the image's `luson` superuser. [The application role](database-role.md)
states what it needs, why it is not the superuser, what an operator has to create and what
is not automated. Create it before the first startup: whoever holds the DSN applies the
schema, so the schema must belong to the application role from the beginning.

Do not put the URL/password into command arguments, environment,
shell history, source, screenshots, logs or Compose config dumps.

## Startup budget, a first boot and a downgrade

The container's first start against an empty database applies every embedded
migration. That work happens inside `LUSON_STARTUP_TIMEOUT_SECONDS` (default
`90`), which bounds exactly two steps: the first connection and the schema
application. It is measured, not estimated: on the reference host all 85
migrations of `apps/api/migrations` take 281 ms on a cold empty database,
and the whole first startup 0.24 s. Raise the variable on slower hardware; it is
the only knob that matters for a slow first boot, and `compose.yaml` does not set
it, so the documented default applies.

A budget that runs out ends the process with exit status 1 and one line naming
the stage, never a driver diagnostic:

```text
startup timeout exhausted: connect stage did not finish within 90s
startup timeout exhausted: initialize stage did not finish within 90s
```

Because the runtime image is `scratch`, that line is all the diagnosis there is:
read it with `docker compose logs app`. A malformed or out-of-range value is
refused earlier, with `invalid startup timeout configuration`, before TLS loads
and before the database is touched.

**Redeploying an older image against an already-migrated database refuses to
start, by design.** The server compares the applied rows of `schema_migrations`
against the migrations embedded in its own binary; a database ahead of the binary
is a refusal, as is an applied migration whose SQL checksum changed. An older
binary cannot know what a later migration did, so serving from it would answer
queries against a schema it was not written for. There is no downgrade flag and
no automatic rollback: to go backwards, restore the backup taken before the
upgrade and deploy the image that matches it. This is exactly why the upgrade
direction — a newer image against an older database — must be rehearsed on
restored data before a real deployment.

An already-migrated database starts without reapplying anything: `db.Apply` reads
the applied set first and applies only what follows it, so a restart against a
database at head does no schema work and rewrites no tracking row.

### Go file-provider rules

Every binary uses `config.LoadEnv`, and the importer also reads its administrator
secret through the same private machinery. Exactly one **present** variable among
`LUSON_DATABASE_URL` and `LUSON_DATABASE_URL_FILE` is accepted: even two empty
variables are an error. Environment DSNs are retained only for backward-
compatible generated tests; operational database passwords use files.

The file must be a regular, last-component nonsymlink, current-runtime-UID-owned
file with exactly0600 permission bits and no special permission bits. Size is
1–4096 bytes **including** an optional single terminal LF. No CR, extra LF,
embedded NUL, empty value or surrounding whitespace is accepted. The remaining
raw URL must pass PostgreSQL URL/driver parsing. Parent directories must remain
private and controlled. The open inode is checked after a NOFOLLOW/nonblocking
open; every loader failure uses fixed sanitized text, not paths or driver errors.

The first administrator of a deployment uses the same machinery: the username in
`LUSON_ADMIN_USERNAME` and the password in a private `LUSON_ADMIN_PASSWORD_FILE`
with those exact rules. There is no environment password provider, because an
environment value is readable from `docker inspect`, a process listing and a
crash dump, and this is the credential of the administrator of the whole
deployment.

Standalone Compose file secrets are bind mounts: Docker documents that their
`uid`, `gid`, and `mode` attributes are ignored. **Do not assume0444 remapping.**
Set real host-file ownership/readability to the selected app UID/GID and0600.
The image defaults1000:1000; optional identity settings reject zero or a mismatch
with the running process. TLS files must also be readable by that identity.
The PostgreSQL image's root entrypoint reads its separate password file before
switching to its PostgreSQL user; the DB URL secret is mounted only into app.

## Build, initialize and provision

These are operator steps, **not evidence that the candidate was executed**:

```sh
docker compose build app
docker compose up -d db app
docker compose exec -it app /usr/local/bin/bootstrap-accounts
```

Run bootstrap only from a private controlling terminal. The unchanged CLI hides
nine inputs: username/password/confirmation for Almacén, Sucursal A, Sucursal B.
Supply three distinct valid usernames and passwords yourself; never record the
terminal or pass credentials through argv/environment. Provisioning is once-
only and atomic; complete or partial account replay is refused. No account is
created by server startup. Schema/trial initialization is repeat-safe and never
resets an existing balance. Optional explicit inspection:

```sh
docker compose exec app /usr/local/bin/migrate check
```

This interactive procedure belongs to the **trial**. A deployment installs the
first administrator with `cmd/importer` instead, and it cannot then run this CLI:
both refuse a database that already holds accounts. The importer ships in the same
image as the server, built from the same commit, so the first installation needs no
second build and no mounted binary; [first installation](first-installation.md)
states the exact command and every refusal.

## Operational defaults of the running services

Both services in `compose.yaml` declare the same operational bounds, and `app` adds the
per-request log. They are part of the candidate and are what an operator of this
deployment actually gets; none of them changes a table, a route or a response.

### Restart policy

`app` and `db` declare `restart: unless-stopped`. A process that exits on its own — a
crash, an OOM kill, a fatal startup refusal — is started again by Docker with the named
`pgdata` volume reused, not recreated, and a host reboot brings both back with no human
involved. A container stopped or killed on purpose (`docker compose stop app`, `docker
kill app`, `docker compose down`) stays down: `unless-stopped` remembers the manual stop
across a daemon restart, and only `docker compose start`/`up` brings it back. That is the
measured behavior of this candidate, not an assumption: a crash-looping `app` was
restarted by Docker repeatedly, and a killed one was not. Docker's restart policy acts on
the container **exiting**. A container whose process is still alive but no longer
answering its health probe is reported `unhealthy` and is **not** restarted by Docker
itself; that state is what an operator or an external monitor reads from `docker compose
ps` and the container's health log, and the crash it usually precedes is what the policy
covers. The probe is the image's own binary asking its own listener
(`/usr/local/bin/server healthcheck`), so it works in a `scratch` image with no shell, no
`curl` and no `wget`.

### Bounded logs

Compose declares the `json-file` driver explicitly, with `max-size: 10m` and
`max-file: "3"` for each service. The operator gets **at most three log files per
container in total** — the current one and its rotations — each at most 10 MiB, so no
service can fill the disk with logs and the total is bounded at **30 MiB per container**
(60 MiB for `app` and `db` together). The oldest file is discarded first; a rotated file
is history that has already left the window, not an audit trail and not a backup.
Rotation touches only Docker's log files, never the database volume. `docker compose
logs app` reads whatever is inside the window, so startup refusals, the request log and
PostgreSQL logs are all reachable there; a line older than that window is gone, which is
why the per-request log below is for operating the service and not for reconstruction.
The 30 MiB is the size of the stored JSON records, so the request text `docker compose
logs` prints is a fraction of it.

### Request log

The server records one line when a request arrives and one when it ends, to stderr, and
`compose.yaml` turns it on for every deployment (`LUSON_REQUEST_LOG`, default `1`). Each
line carries the method, the escaped path **without the query string**, the status the
handler answered and the time it took; never a header, a body, a cookie or a credential,
so a session token cannot leak through it. This is the instrument that makes a failing
first installation or a slow screen visible: a request that never ended shows its start
and no end, and a slow one shows the duration nobody has to guess.

It stays a choice. **The local trial can keep its own:**

```sh
LUSON_REQUEST_LOG= docker compose up -d app
```

An explicitly empty value turns the instrument off; leaving it unset, or setting any
non-empty value including `"0"`, leaves it on, because the server reads presence and
the compose default is `1`. Turning it off changes no other behavior: it is a wrapper
around the same handler, so responses, cookies and static assets are identical either
way. Turning it on is why the candidate's logs now show the first request of a first
installation.

Do not dump configuration or database/account/session values to shared output.
Ordinary `docker compose up -d --force-recreate db app` preserves the named
volume; stop services without removing storage when ending a local session.
There is intentionally **no volume-deletion, pruning or data-reset recipe**.
A persistent volume is not a backup; operational backup/recovery remains later
work. The test harness never uses an operational volume or Compose project.

## Image and public-directory boundary

Observed official tags are node26.8.1-bookworm-slim, golang1.27.0-bookworm and
postgres17.9-bookworm; Linux amd64 manifests were confirmed before this work,
not builds. The multi-stage image compiles existing pinned React and CGO-disabled
Go server/bootstrap/migrate binaries. The scratch final image runs nonroot with
root-owned0555 assets/binaries and read-only root filesystem; no source, shell,
Node or writable business files. Credentials/certificates are external mounts,
never build arguments or copied layers. `.dockerignore` denies unrelated root
assets, Git/.atl/backups/odd, secrets, evidence, caches, modules and existing dist.

The trusted compiled directory is snapshotted/validated at startup. `/` and
`/index.html` revalidate; actual hashed JS/CSS/WOFF/WOFF2 assets are immutable.
Unknown/missing/stale paths return404, not a invented SPA route. Unsafe separators,
dot paths, symlinks, source/maps/private paths are refused. GET/HEAD preserve MIME,
length and nosniff; static methods other than GET/HEAD get405/Allow. Canonical
`/api` and `/api/*` remain API-owned, including unknown404s. No private business
information is stored in the public directory.

## External verifier ownership

The separately authorized verifier runs `apps/web/e2e/l05-run-compose.mjs` only
with the active parent manifest. It uses an external0700 fixture,0600 generated
TEST secrets, trusted TEST TLS and private Chromium trust store, builds once,
boots exactly app/db and verifies actual browser/auth/static/persistence behavior.
Every effect/SQL/recreation/cleanup requires fresh parent network and real-volume
inspection, plus exact full container IDs/custom and standard Compose labels.
Test overrides reference parent resources as **external**. Container recreation
never removes the volume; the harness removes only its exact containers,
processes and private files. The built image is retained for parent disposition.
Only the parent retires the empty bound network and unreferenced test volume.
