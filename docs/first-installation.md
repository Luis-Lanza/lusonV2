# First installation of a deployment

`cmd/importer` is the documented procedure that turns a **clean, migrated database** into
an installation a branch can log in to. It writes, in one transaction:

- the three places of a first installation (`Almacén`, `Sucursal A`, `Sucursal B`);
- the 95 batteries and their 190 explicit polarities of the versioned catalog;
- the balance matrix: one row per place and variant, every quantity stated as `0`;
- the provenance of the import (`initialization_metadata`);
- the **first administrator**: account `1`, the warehouse's account.

The first login is the existing authenticated route (`POST /api/auth/login`). The
procedure opens **no listener** and creates **no route**: nothing new is exposed on the
network, and nothing it writes is reachable without a session.

It does **not** write physical stock. Zero is not an observation: it is the state of an
installation that has not counted anything yet. Counts, purchases and stock entries are
later, audited operations of the running system.

## The versioned source

Both halves of the installation are files in this repository, embedded in the binary at
build time, and read by one function (`catalog.LoadSource`):

| Half | File | Content |
| --- | --- | --- |
| Catalog | `apps/api/fixtures/catalog.json` | 95 entries, 11 brands, source SHA-256 `b48e97ce…` |
| Places | `apps/api/internal/catalog/locations.json` | identities 1, 2, 3 with their names |

`internal/catalog/locations.json` is the only authority for which places exist at
installation time; the same file is what the local-trial seed writes, so the seed and the
importer cannot disagree. A place is identified by its number: `1` is the warehouse and a
branch is every identity after it. A later branch is allocated by `create_branch_funded`,
never by editing this file. Editing the file is a source change like any other: the
schema's own rules (`migration 001`) still hold, and an identity that is missing,
repeated, displaced or unnamed is refused by the decoder before a connection is opened.

## Preconditions

- A PostgreSQL 17 deployment with an empty `luson` database (Compose's `db` service, or
  any PostgreSQL the DSN names).
- **A backup before anything that touches a database which already holds data.** This
  procedure refuses a database with accounts, so a first installation cannot overwrite
  an installation. The *upgrade* of a deployment, and the rehearsal of that upgrade on
  restored data, begin with a dump instead: a refused upgrade is undone by restoring
  the backup taken before it, never by reversing a migration
  ([backup and restore](local-deployment.md#backup-and-restore) states the commands, the
  destructive warning and the retention policy).
- A private DSN file (mode `0600`, owned by the runtime user) exactly as the deployment
  guide describes: it names the application role and it states its transport mode. For
  the `db` service of `compose.yaml` that mode is `sslmode=disable`, because that
  service serves no TLS on the private network; a database that terminates TLS states
  `require`, `verify-ca` or `verify-full`. In `production` a URL that states no mode is
  refused before anything is attempted, and the importer exits `2` with the named line
  the deployment guide quotes. The role is not the image's `luson` superuser: see
  [the application role](database-role.md) for its grants and the one-time step that
  creates it. Create the role **before** this procedure runs — the schema is applied by
  the identity that holds this DSN, so the objects it creates belong to it.
- A private administrator password file (mode `0600`, owned by the runtime user),
  containing 12–128 UTF-8 bytes without NUL and with no surrounding whitespace. One
  terminal newline is accepted and is not part of the password.
- The username for the first administrator, in `LUSON_ADMIN_USERNAME`: ASCII
  `[a-zA-Z0-9_.-]`, 3–64 bytes.

`config` refuses a password file that is not a regular, last-component non-symlink file
owned by this process with exactly `0600`. There is no environment provider for the
password: an environment value is readable from `docker inspect`, a process listing and a
crash dump, and this is the credential of the administrator of the whole deployment.

## The procedure

The importer ships in the runtime image, beside the server and built from the same commit
in the same `scratch` image. The image has no shell, so the installer is that binary and
the deployment never builds a second one: build the image once, then run the importer
once, attached to the deployment network, with the private files the deployment already
uses:

```sh
# 1. from the repository root, build the image of the deployed commit (server + importer)
docker compose build app

# 2. the database of the deployment must be up (and nothing else needs to be)
docker compose up -d db

# 3. one installation, in one transaction
docker compose run --rm --no-deps --entrypoint /usr/local/bin/importer \
  -v "$LUSON_ADMIN_PASSWORD_FILE:/run/secrets/admin_password:ro" \
  -e LUSON_ADMIN_USERNAME="$LUSON_ADMIN_USERNAME" \
  -e LUSON_ADMIN_PASSWORD_FILE=/run/secrets/admin_password \
  app
```

`docker compose run app` already carries `LUSON_PROFILE`, `LUSON_DATABASE_URL_FILE` and
the `database_url` secret, so the DSN stays in its private file and never reaches a
command line. The one extra mount is the administrator password; it is not a Compose
secret because it is used by this single run and by nothing else. That file must be
readable by the runtime user (`${LUSON_APP_UID:-1000}`) with mode `0600`.

The same command runs from a checkout of the deployed commit for a database that is
reachable directly (no Compose):

```sh
export LUSON_PROFILE=production
export LUSON_DATABASE_URL_FILE=/run/secrets/database_url
export LUSON_ADMIN_USERNAME=…
export LUSON_ADMIN_PASSWORD_FILE=/run/secrets/admin_password
go -C apps/api run ./cmd/importer
```

Because the importer is the binary of the same image, a deployment cannot run an
importer from another commit without also running a server from that commit: one image,
one version, one act.

Exit codes: `0` the installation was written, `1` the installation was refused, `2` the
usage or the configuration was refused before anything was attempted. The command prints
one fixed line per outcome; a driver diagnostic, a path and a value are never echoed.

## What a second run does

Nothing. The procedure refuses **by name** — `existing accounts present; installation
refused` — and writes no row. An account is the record that this installation already ran
or that an operator administers the deployment, and the procedure never writes beside one.
Run it twice and the database is the same database: no duplicated location, battery,
variant, balance or account.

## Every refusal, and what is left behind

| Refusal | When | Rows left |
| --- | --- | --- |
| Malformed, unknown field, duplicate key, missing place | decoding the versioned file | none: no connection is opened |
| Invalid administrator login or password | before the transaction | none |
| Existing account | first statement of the transaction | none |
| Partial dataset (a place or a battery with no installation) | before any write | none |
| Database error, constraint or injected failure | inside the transaction | none: one transaction |

The whole installation is one transaction under the same advisory lock the schema and the
seed use, so a refusal is retried by fixing the cause, never by cleaning up after it.

## Provenance

`initialization_metadata.stock_origin` records how the stock was seeded, and the import
writes `versioned-catalog-import-v1` (migration `085`, beside the trial's
`fictional-local-trial-v1`): the import of the catalog and the places this repository
versions, with the zero matrix. It names the act and its version — never a customer, a
branch, an operator or a date, because those are not the origin of stock. A future change
of what an import writes needs a new value, not a rewritten one.

`migrate check` and the server's startup accept either provenance, because both are
complete installations; an installation that declares anything else is refused.

## After the installation

1. Start the service (`docker compose up -d app`). The server applies schema only under
   `production`; it never seeds and never invents balances. Start it **after** the import:
   the running server needs the places the import writes, so a server started against a
   database with no installation refuses to start (`realtime startup unavailable`) and
   its `restart: unless-stopped` policy keeps retrying until the installation exists.
   That first schema application happens inside the declared startup budget,
   `LUSON_STARTUP_TIMEOUT_SECONDS`, which defaults to `90` seconds; the measured cost of
   all 85 migrations on a cold empty database is 281 ms on the reference host, so
   the default is margin for slower hardware rather than a requirement. A budget that runs
   out exits 1 with one line naming
   the stage (`startup timeout exhausted: initialize stage did not finish within 90s`); the
   `scratch` image has no shell, so `docker compose logs app` is where that line lives. See
   [startup budget](../README.md#startup-budget-and-schema-version).
2. Log in once with the first administrator. The session reports
   `must_change_password: true`, and the provisional password cannot administer anything:
   state a new password, then the account holds administrator authority.
3. Create every other operator through the authenticated administration contract. The
   first administrator is account `1` of `Almacén`; a branch operator belongs to its
   branch.

`bootstrap-accounts` (the interactive three-account CLI of the local trial) is **not** part
of this procedure: it refuses a database that already holds accounts, so a deployment
installs either the first administrator or the trial's three accounts, never both.

A **downgrade is refused on purpose**, and an operator has to plan for it: every migration
is applied and sealed in `schema_migrations` with its SQL checksum, so an image built
before the current schema refuses to start against a database that has moved past it. That
is the correct answer — the older binary does not know what the later migration changed —
and there is no override. Going back means restoring the backup taken before the upgrade
and deploying the image that matches that backup, which is why a backup is a precondition
of the upgrade and not a later nicety.

## What this procedure does not cover

The importer travels in the image and is not a service: it is run with `--rm` for one
act and writes nothing to disk, so it does not publish a port, terminate TLS or reach
the network except PostgreSQL. The restart policy, log rotation and the request log of
the running service are described in the [deployment guide](local-deployment.md).
Tailscale publication, the certificate of the `*.ts.net` name and the loopback-only
publication today are declared in `README.md` and are implemented when that work
enters. Backups, physical stock counts and the application database role are outside
this procedure — but a backup is no longer only a precondition somebody else owns:
[backup and restore](local-deployment.md#backup-and-restore) documents the two
commands, their measured cost, what they do not cover and the retention the operator
has to apply.
