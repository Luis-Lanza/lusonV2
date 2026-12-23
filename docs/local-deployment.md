# Local HTTPS deployment candidate

## What this delivers — and what it does not

Exactly two services: **app** serves compiled React and the Go API on one HTTPS
origin; **db** is PostgreSQL17.9 with unpublished ports and persistent named
storage at `/var/lib/postgresql/data`. No Vite, proxy or additional runtime.

This is an authorized **fictional local HTTPS trial**, not real operational
stock, certificate issuance, account defaults or network rollout. Backups are a
documented and tested procedure of this deployment; see
[Backup and restore](#backup-and-restore).
[L05 checks](l05-checks.md) distinguish source checks from pending runtime checks.
The `production` profile applies empty schema only, and a clean production
database is installed by the separate, documented importer
([first installation](first-installation.md)): the versioned places, the versioned
catalog with the zero balance matrix, the six branch accounts and commission settings
from `INFORMACION DE SUCURSALES`, and the first administrator (account `1` of
`Almacén`, `display_name = 'ARIEL COSON'`). The six branch accounts are enabled with
`must_change_password` and an unusable random password hash, so the administrator
resets each password from Administración when handing access over. That procedure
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
| `LUSON_BIND_ADDRESS` | Optional host address the app port is published on; default `127.0.0.1`. The default keeps the loopback publication and the local trial unchanged; the [production server deployment](deployment-server.md) sets the server's Tailscale address instead. |
| `LUSON_IMAGE` | Optional image Compose runs; default `luson-local:latest`, the tag `docker compose build app` produces. The default keeps the local trial unchanged; the [production server deployment](deployment-server.md) sets an immutable GHCR tag for the deployed commit. |

Compose publishes on **127.0.0.1** by default; `LUSON_BIND_ADDRESS` overrides that
address. A local trusted origin may use localhost or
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
application. It is measured, not estimated: on the reference host all pending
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
upgrade and deploy the image that matches it ([backup and restore](#backup-and-restore)
states the commands, the destructive warning and the ordering rule). This is
exactly why the upgrade direction — a newer image against an older database —
must be rehearsed on restored data before a real deployment.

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

## Backup and restore

Two commands, run from the repository root with the configuration the deployment
exports. Both act on the `db` service of this file, through the PostgreSQL client
tools inside that container, so no DSN or password is read here, printed, or put
on a command line or into this shell's environment.

| Command | Effect |
| --- | --- |
| `./scripts/backup-database.sh --output <directory>` | writes one dump of the `luson` database |
| `./scripts/restore-database.sh --input <file> [--sha256 <hex>]` | **replaces** the data of the `luson` database |

They are the only supported way back. The named `pgdata` volume is not a backup:
it is the database itself, so it fails with it.

### Taking a backup

```sh
mkdir -p ~/luson-backups && chmod 700 ~/luson-backups   # outside this repository
./scripts/backup-database.sh --output ~/luson-backups
```

It prints the path it wrote on standard output, and the size, the archive entry
count and the SHA-256 on standard error. The file is
`<directory>/luson-<UTC time>.dump`, mode `0600`, in `pg_dump`'s custom format —
the format a restore applies as one whole transaction, not plain SQL that can
stop half way.

**That file holds the whole business dataset in clear text.** It is not
encrypted by this command: treat it as the data itself and keep it where you
would keep the database. It carries no password and no DSN; those live only in
the private files this deployment mounts.

The command is safe against the live service: `pg_dump` reads one consistent
snapshot, so trade during the backup is included once or not at all, and nothing
is stopped. It refuses to overwrite an existing file, writes under a partial name
and renames only after reading the archive back, so a file with its final name is
a complete archive. It never deletes anything.

The output directory is the operator's choice: it must exist, it must be outside
this repository (a dump inside a build context is one `git add` away from being
committed), and mode `0700` is what a directory of them deserves.

### Restoring a backup — destructive

**The restore replaces the data of the target database.** Every row stored now is
discarded, and every row written after the dump was taken is lost. Nothing is
merged.

```sh
docker compose stop app                        # nothing writes while it happens
./scripts/restore-database.sh \
  --input ~/luson-backups/luson-20261206T010057Z.dump \
  --sha256 <the SHA-256 that backup printed>
docker compose up -d app
```

`--sha256` is optional and recommended. A dump can be damaged on disk after it
was written and the archive carries no checksum of its own, so a file whose
digest differs is refused before anything is read. Record the digest the backup
prints, next to the file.

The command then:

1. reads the file back as a complete custom-format archive. A truncated file, a
   plain `.sql` dump or another format is refused **before any connection to the
   database is opened**;
2. prints what it is about to discard and asks you to **type the database name**
   (`luson`) at the terminal; anything else aborts. There is no `--yes`: a
   pipeline, a `cron` entry or a stray keypress cannot answer that question, and
   no terminal means no restore;
3. runs the whole restore as **one transaction**. One failing statement rolls
   everything back and the database is left exactly as it was, so a restore never
   leaves half of the data behind.

The target database must already exist — a restore replaces a database, it never
creates one. After a wiped volume, start `db` once (`docker compose up -d db`,
which creates `luson` and the `luson` superuser from the password file) and, if
the volume is gone, re-create the application role **before** the restore: the
dump keeps object ownership and grants, so it names that role. That is
[the application role](database-role.md), the one part of the deployment the dump
does not carry, and a missing role fails the restore loudly instead of being
invented.

**The ordering rule of this deployment**: restore the backup taken **before** an
upgrade, then deploy the image built from the same commit as that backup. The
restore puts back the schema version the dump was taken from; a newer image
applies the migrations after it, and an older image refuses to start (see the
downgrade rule above). Restoring a dump and then deploying an older image is
exactly the downgrade this deployment refuses.

Operator sessions are whatever the dump carried: sign in again once the service
is up. Sessions created after the dump are gone.

### Reset and seed — destructive

To wipe the current database content and load the real initial dataset through the
documented first-installation path, use the importer's reset-and-seed route. It is
destructive, replaces every row and cannot be undone from inside itself, so **take a
backup first** with the command above and keep its SHA-256:

```sh
mkdir -p ~/luson-backups && chmod 700 ~/luson-backups   # outside this repository
./scripts/backup-database.sh --output ~/luson-backups
```

Production Compose deployment (from the deployed commit, with the service stopped so
nothing reads the tables while the schema is replaced):

```sh
docker compose stop app
docker compose run --rm --no-deps --entrypoint /usr/local/bin/importer \
  -v "$LUSON_ADMIN_PASSWORD_FILE:/run/secrets/admin_password:ro" \
  -e LUSON_ADMIN_USERNAME="$LUSON_ADMIN_USERNAME" \
  -e LUSON_ADMIN_PASSWORD_FILE=/run/secrets/admin_password \
  app --reset --confirm luson
docker compose up -d app
```

Local binary from a checkout of the same commit, for a database reachable directly
(for example the local development database named `luson_local`):

```sh
export LUSON_PROFILE=production
export LUSON_DATABASE_URL_FILE=/run/secrets/database_url
export LUSON_ADMIN_USERNAME=…
export LUSON_ADMIN_PASSWORD_FILE=/run/secrets/admin_password
go -C apps/api run ./cmd/importer --reset --confirm luson_local
```

The confirmation word must equal the database name in the DSN path (`luson` for Compose,
`luson_local` for the local database); a wrong or missing confirmation word is refused before
any connection or write and leaves the database untouched. The reset runs one
transaction under the initialization lock: it drops every object of schema `public`
owned by the connecting role and reapplies all 98 migrations without any `DELETE` or
`TRUNCATE` on a guarded table, then runs the same import as a first installation (7
places, 81 catalog entries, 157 variants, 1,099 zero balances, 486 branch prices, 76
wholesale prices, import provenance, the first administrator, the six branch accounts
and the six commission settings). A failure rolls back
the whole transaction, never leaving a half-installed schema. The no-argument importer
run is unchanged. Full details and every refusal are in
[first installation](first-installation.md#reset-and-seed--destructive).

### Retention: the operator's policy, never a default action

**These commands delete nothing, on purpose.** A script cannot know the value of a
dump: only a person knows whether last month's copy is the evidence of a business
dispute. Rotation is a policy, not a default action. This is the policy this
deployment recommends:

* Take one backup **before every upgrade** and keep it until the upgrade is
  verified *and* the next pre-upgrade backup exists. A downgrade is refused, so
  that file is the only way back to the schema you left.
* Keep the two most recent backups on the host and at least one copy **off the
  host** — another disk or another machine. A dump on the same disk as `pgdata`
  does not survive the failure it exists for.
* If you rotate by age, delete dumps older than the window you chose (30 days is a
  common floor) *after* verifying that the newest one restores, and never delete
  the newest one. Do it from your own schedule, never from
  `scripts/backup-database.sh`.
* Verify the recorded SHA-256 before a restore. Nothing inside the archive checks
  its own data.

### What the backup does not cover

* **Database roles and their passwords.** The dump carries ownership and grants,
  never a role's password; [the application role](database-role.md) is a separate
  one-time step.
* **The rest of the `pgdata` volume**: PostgreSQL's own configuration, the WAL and
  any other database of the same cluster. One backup is one database.
* **The image.** Rebuild it from the same commit; a tag is not a digest.
* **The TLS certificate and key and every other private file** this deployment
  mounts: the password file, the DSN file, `LUSON_ORIGIN` and the rest of the
  exported configuration.
* **Anything written after the dump.** It is a point-in-time logical dump, not a
  WAL archive: there is no point-in-time recovery, so the recovery point objective
  is the age of the newest backup. A daily backup brings back at most the state of
  the previous one, and up to a day of work is gone.
* **Logs**, which are rotated and bounded by design (above).

### Measured cost

The repository's own round-trip test (`make test-backup`, one fixture cycle that
builds the binaries and installs the real dataset with `cmd/importer`) prints the
current fresh-install counts — 7 places, 81 catalog entries (76 batteries and 5
complementary products), 157 variants, 1,099 balance rows, 486 branch prices, 76
wholesale prices, 1 provenance row, 7 accounts (the first administrator plus the six
branch operators), 6 commission settings, 98 applied migrations, 81 tables —
together with the dump size, archive entries and the backup and restore durations
of the host that runs it. Run it on the deployment's hardware instead of relying on
a number copied from another host.

**What an operator should expect:** for a database this size the data movement is
a small part of recovery, which is dominated by the steps around it — stopping
`app`, typing the confirmation, starting `app` again and one login. Budget
**minutes** for a deployment of this size, and re-measure as the data grows: the
size the backup prints is the number to watch.

### Every refusal, and what it leaves behind

| Refusal | Cause | Data left |
| --- | --- | --- |
| `the output directory does not exist` / `is inside this repository` | the dump was pointed at a directory that is missing or belongs to the build context | nothing written |
| `refusing to overwrite the existing file` | the target name already exists, including the same second | the existing file is untouched |
| `cannot be read back as a complete custom-format archive` | the write failed or the file could not be read after writing | the partial file is removed; no backup is kept |
| `is not a complete custom-format archive` (restore) | truncated file, plain `.sql` dump, another format | nothing read from the database |
| `does not have the SHA-256 it was given` | the file is not the one the digest names | nothing read from the database |
| `no terminal to confirm on` | the restore ran unattended | nothing written |
| `the confirmation did not name <database>` | the answer was anything else | nothing written |
| `the restore failed inside one transaction and was rolled back` | a statement failed mid-restore | the database is exactly as before |
| `the app service of this compose project is running` | a server is reading and writing the tables | nothing written |
| `database <name> does not exist` | the target was removed or was never created | nothing written |

## Build, initialize and provision

These are operator steps, **not evidence that the candidate was executed**:

```sh
docker compose build app
docker compose up -d db app
docker compose exec -it app /usr/local/bin/bootstrap-accounts
```

Run bootstrap only from a private controlling terminal. The CLI hides nine
inputs: username/password/confirmation for Almacén, `SUC 1` and `SUC 2`. Supply
three distinct valid usernames and passwords yourself; never record the terminal
or pass credentials through argv/environment. Provisioning is once-
only and atomic; complete or partial account replay is refused. No account is
created by server startup. Schema/trial initialization is repeat-safe and never
resets an existing balance. Optional explicit inspection:

```sh
docker compose exec app /usr/local/bin/migrate check
```

This interactive procedure belongs to the **trial**. A deployment installs the
versioned dataset — places, catalog, prices, zero balances, first administrator, the
six branch accounts and the six commission settings — with `cmd/importer` instead, and
it cannot then run this CLI: both refuse a database that already holds accounts. The
importer ships in the same image as the server, built from the same commit, so the
first installation needs no second build and no mounted binary;
[first installation](first-installation.md) states the exact command and every
refusal.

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
There is intentionally **no volume-deletion or pruning recipe**: the named volume is
never removed. Replacing the database content is the separate, documented
destructive [reset-and-seed route](first-installation.md#reset-and-seed--destructive)
of `cmd/importer` (`--reset --confirm <database>`): take a backup first, it drops
schema `public` and reapplies every migration in one transaction without `DELETE` or
`TRUNCATE` on guarded tables, and it refuses without the exact database name. A
persistent volume is not a backup: [backup and restore](#backup-and-restore) is
the documented procedure for returning to a dump, and the reset route has its own
exact commands above. The test harness never uses an operational volume or Compose
project.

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
