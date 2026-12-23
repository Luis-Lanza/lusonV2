# First installation of a deployment

`cmd/importer` is the documented procedure that turns a **clean, migrated database** into
an installation a branch can log in to. It writes, in one transaction:

- the seven places of a first installation (`Almacén`, `SUC 1`..`SUC 6`; names only);
- the 81 catalog entries of the versioned source: 76 batteries of 8 brands plus 5
  complementary products of `kind = 'other'`, with their 157 variants (152 battery
  `L`/`R` pairs and 5 single polarity-less product variants);
- the branch prices for the six active branches (2..7) and the wholesale prices of the
  76 batteries, from the same source sheet;
- the zero balance matrix: one row per place and variant (7 × 157 = 1,099), every
  quantity stated as `0`, with no stock or sales movement of any kind;
- the provenance of the import (`initialization_metadata`);
- the **first administrator**: account `1`, the warehouse's account, with
  `display_name = 'ARIEL COSON'`; created from `LUSON_ADMIN_USERNAME` and the
  password file, `must_change_password = true` and enabled;
- the **six branch operators** of the versioned staff fixture (`INFORMACION DE
  SUCURSALES`): accounts for `SUC 1`..`SUC 6` at locations `2`..`7`, enabled,
  `must_change_password = true`, `authority_version = 1`, each hashed by
  `auth.HashPassword` from a fresh random password generated at installation time and
  never stored, logged, echoed or returned;
- the **six branch commission settings** of the same fixture, inserted after account
  `1` exists and authored by it: `0.00`, `4.50`, `3.00`, `0.00`, `3.00`, `3.00` for
  branches `2`..`7`, with no setting for the warehouse (branch `1`).

The first login is the existing authenticated route (`POST /api/auth/login`). The
procedure opens **no listener** and creates **no route**: nothing new is exposed on the
network, and nothing it writes is reachable without a session.

It does **not** write physical stock. Zero is not an observation: it is the state of an
installation that has not counted anything yet. Counts, purchases and stock entries are
later, audited operations of the running system.

## The versioned source

The installation's versioned inputs are files in this repository, embedded in the binary at
build time, and read by one function (`catalog.LoadSource`):

| Half | File | Content |
| --- | --- | --- |
| Catalog | `apps/api/fixtures/catalog.json` | 81 entries (76 batteries, 5 complementary products), 8 battery brands, source sheet names, counts, source prices and SHA-256 `8d24a195…` |
| Places | `apps/api/internal/catalog/locations.json` | identities 1..7 with their names (`Almacén`, `SUC 1`..`SUC 6`) |
| Staff and commissions | `apps/api/fixtures/staff.json` | six branch operators (location, branch, username, display name) and six commission rates on locations 2..7, the warehouse manager `ARIEL COSON`, source sheet `INFORMACION DE SUCURSALES` and SHA-256 `8d24a195…` |

All three files are derived from `PDF-assets/datos-luson.xlsx` (read-only source) by
`apps/api/fixtures/normalize.py`, which reads the workbook with the Python standard
library and records sheet `PRECIOS` (76 batteries with branch and wholesale prices),
`INFORMACION DE SUCURSALES` (seven place names, the encargado display names, the
warehouse manager and each branch's `PAGO` commission) and `PRODUCTOS COMPLEMENTARIOS`
(five complementary products with their listed price). Every value is loaded verbatim
trimmed: the source cells state `TOYO `, `SUC 6 `, brands such as `TOYO FREE`, and the
same doubled and doubtful rows the workbook states (`CAR BATTERY 80D31` at 80 Ah,
`FM-POWER` model `150`, `TOYO BT50L`). The warehouse's source cell `ALMACEN` is the same
word as its canonical `Almacén`, which the existing migration `014` guard keeps;
locations 2..7 load `SUC 1`..`SUC 6`. The six operator usernames are the fixed decision
of `staff.json`, paired with the sheet's display names; the dirección and celular
columns of the source are not loaded.

Battery branch prices take the source column `PRECIOS POR SUCURSAL` as suggested price
and subtract 50 Bs for the minimum; complementary products use `min_price =
suggested_price` = their listed price; wholesale prices take `PRECIOS CLIENTES POR
MAYOR` for batteries only. The same values are written to every active branch (ids 2..7);
the warehouse (location 1) never holds a branch price and products never hold a
wholesale price.

The sheet column `PAGO` maps to the canonical two-decimal commission percentage:
`Sueldo fijo` and `Trabaja solo por pasión` mean `0.00` (a configured rate, so a
settlement can still be proposed instead of refusing `commission_rate_missing`),
`4.5%` means `4.50` and `Sueldo fijo + 3%` means `3.00`. The loader (`catalog.LoadSource`)
validates the staff fixture before any database work: its source SHA and sheet, the
warehouse manager `ARIEL COSON`, exactly six operators and six rates, unique valid
usernames, locations 2..7 (never 1), the exact display names and canonical two-decimal
rates within 0..100. A corrupted or mismatching fixture is refused before any write, so
nothing is left behind.

`internal/catalog/locations.json` is the only authority for which places exist at
installation time; the same file is what the local-trial seed writes, so the seed and the
importer cannot disagree. A place is identified by its number: `1` is the warehouse and a
branch is every identity after it. A later branch is allocated by `create_branch_funded`,
never by editing this file. Editing the file is a source change like any other: the
schema's own rules (`migrations 001/014`) still hold, and an identity that is missing,
repeated, displaced or unnamed is refused by the decoder before a connection is opened.

## Preconditions

- A PostgreSQL 17 deployment with an empty `luson` database (Compose's `db` service, or
  any PostgreSQL the DSN names).
- **A backup before anything that touches a database which already holds data.** This
  procedure refuses a database with accounts, so a first installation cannot overwrite
  an installation; the destructive [reset-and-seed route](#reset-and-seed--destructive)
  below does overwrite one, and it begins with a backup. The *upgrade* of a deployment,
  and the rehearsal of that upgrade on restored data, begin with a dump instead: a
  refused upgrade is undone by restoring the backup taken before it, never by reversing a
  migration ([backup and restore](local-deployment.md#backup-and-restore) states the
  commands, the destructive warning and the retention policy).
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

Exit codes: `0` the installation (or reset-and-seed) was written, `1` the installation
or reset was refused, `2` the usage or the configuration was refused before anything was
attempted. The command prints one fixed line per outcome; a driver diagnostic, a path and
a value are never echoed.

## What a second run does

Nothing. The procedure refuses **by name** — `existing accounts present; installation
refused` — and writes no row. An account is the record that this installation already ran
or that an operator administers the deployment, and the procedure never writes beside one.
Run it twice and the database is the same database: no duplicated location, battery,
variant, balance or account.

## Reset and seed — destructive

The reset-and-seed route wipes the current database content and loads the real initial
dataset through the same first-installation transaction. It is the documented answer for
a database that already ran, holds trial data or holds operational data that must be
replaced. It is **not** a merge and it cannot be undone from inside itself.

**Take a backup before running it.** The backup command and retention policy are in
[backup and restore](local-deployment.md#backup-and-restore):

```sh
mkdir -p ~/luson-backups && chmod 700 ~/luson-backups   # outside this repository
./scripts/backup-database.sh --output ~/luson-backups
```

The route is the same `importer` binary and the same production image; no second binary
and no migration is added. Run it from the deployed commit after stopping the service:

```sh
# production Compose deployment: backup first, then stop the service
docker compose stop app

docker compose run --rm --no-deps --entrypoint /usr/local/bin/importer \
  -v "$LUSON_ADMIN_PASSWORD_FILE:/run/secrets/admin_password:ro" \
  -e LUSON_ADMIN_USERNAME="$LUSON_ADMIN_USERNAME" \
  -e LUSON_ADMIN_PASSWORD_FILE=/run/secrets/admin_password \
  app --reset --confirm luson

docker compose up -d app
```

From a checkout of the deployed commit against a database reachable directly (for
example the local database of a development host, named `luson_local` in its DSN):

```sh
export LUSON_PROFILE=production
export LUSON_DATABASE_URL_FILE=/run/secrets/database_url
export LUSON_ADMIN_USERNAME=…
export LUSON_ADMIN_PASSWORD_FILE=/run/secrets/admin_password
go -C apps/api run ./cmd/importer --reset --confirm luson_local
```

The confirmation word is the **exact database name the DSN path names**: `luson` for
the Compose deployment, `luson_local` for the local database. A wrong or missing word is
refused before any connection or transaction is opened and writes nothing; the database
is byte-for-byte unchanged. The command accepts only `--reset --confirm <database>`
(the two flags in either order); the normal no-argument run keeps its existing
behaviour and refusals.

What the reset does:

1. opens **one transaction** under the same advisory lock as the schema and the seed;
2. wipes schema `public` by dropping every object of the schema owned by the connecting
   role (the equivalent of dropping and recreating the schema for the documented
   application role) — it never `DELETE`s or `TRUNCATE`s a guarded table, and every
   row/truncate guard stays installed and untouched;
3. reapplies **every one of the 97 embedded migrations** and records them in
   `schema_migrations`, so the database is the same full schema a first installation
   applies;
4. loads the S1–S7 real dataset through the same import transaction as the no-argument
   first installation: seven places, 81 catalog entries (76 batteries and 5
   complementary products), 157 variants, the zero balance matrix (`7 × 157 = 1,099`),
   486 branch prices, 76 wholesale prices, import provenance, the first administrator
   (account `1`, `display_name = 'ARIEL COSON'`), the six branch accounts and the six
   branch commission settings; every old row — accounts, branches, catalog entries,
   prices, stock entries, sales, suppliers and movements — is gone.

A failed wipe, migration reapply or import rolls the **whole transaction** back: the
database returns to exactly the state it held before the command, never to a
half-installed schema or a partial dataset that pretends to be complete. Fix the cause
and re-run; if the schema itself had to be dropped, re-running rebuilds it. Success
prints `reset and first installation completed`; the service then starts against the
new installation exactly as after a first installation.

## Every refusal, and what is left behind

| Refusal | When | Rows left |
| --- | --- | --- |
| Malformed, unknown field, duplicate key, missing place or invalid staff/commission fixture | decoding the versioned files | none: no connection is opened |
| Invalid administrator login or password | before the transaction | none |
| Existing account | first statement of the transaction | none |
| Partial dataset (a place or a battery with no installation) | before any write | none |
| Database error, constraint or injected failure | inside the transaction | none: one transaction |
| Wrong or missing reset confirmation (`--confirm <database>`) | before any connection or transaction | none: the database is untouched |
| Reset migration reapply or import failure | inside the reset transaction | none: the whole transaction rolls back |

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
   all pending migrations on a cold empty database is 281 ms on the reference host, so
   the default is margin for slower hardware rather than a requirement. A budget that runs
   out exits 1 with one line naming
   the stage (`startup timeout exhausted: initialize stage did not finish within 90s`); the
   `scratch` image has no shell, so `docker compose logs app` is where that line lives. See
   [startup budget](../README.md#startup-budget-and-schema-version).
2. Log in once with the first administrator (`display_name = 'ARIEL COSON'`). The
   session reports `must_change_password: true`, and the provisional password cannot
   administer anything: state a new password, then the account holds administrator
   authority.
3. Activate each seeded branch operator by resetting its password from Administración
   (`POST /api/admin/accounts/{id}/password`, already part of the authenticated
   contract and never needing the old password). The reset replaces the unusable random
   initial hash, forces `must_change_password`, and the encargado states a new password
   at first login. The six accounts (`rodrigo.fernandez`, `rodrigo.castro`,
   `romel.gallardo`, `sebastian.velasquez`, `oriel.cardozo`, `fernando.tola`) are
   already assigned to their branches and enabled; the six commission rates are already
   configured. Any later operator or later branch is managed through the same
   administration contract; the first administrator is account `1` of `Almacén` and a
   branch operator belongs to its branch.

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
