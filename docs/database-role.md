# The application database role

The deployment has two database identities and they are not the same one:

| Identity | Who uses it | Where its secret lives |
| --- | --- | --- |
| `luson` | the image's administrative **superuser**: it creates the application role, takes backups and intervenes | the `database_password` secret, mounted only into the `db` service |
| the application role, `luson_app` here | the server and the importer, through the one DSN file | the `database_url` secret, mounted only into `app` |

`compose.yaml` sets `POSTGRES_USER: luson`, so the image creates that superuser on the
first boot of an empty volume. It exists for administration. **The application must not
connect as it**, and this document is the statement of what the application role is
instead, what it needs, and what an operator has to create.

Role creation is **not automated**. There is no initialized script in this repository and
none is mounted into the `db` service; the one-time step below is manual, and
the last section states exactly what automating it would take.

## What the running service needs

The server and the importer share one DSN, and that one identity does two jobs:

1. **Apply the embedded schema on startup** (`db.Apply`, migrations `001`–`085`, inside one
   transaction under an advisory lock). This is DDL: create tables, indexes, sequences,
   views, functions, triggers and constraints in schema `public`, and comment on and alter
   the objects it created. PostgreSQL 17 does not grant `CREATE` on `public` to `PUBLIC`
   any more, so the role needs it explicitly.
2. **Serve requests and install the first installation.** This is DML on those same
   objects plus a few things that are easy to miss:
   - `EXECUTE` on the schema functions. Migrations `014`, `048`, `049` and `054` end with
     `REVOKE ALL ON FUNCTION … FROM PUBLIC` (`create_branch`, `create_branch_funded`,
     `load_branch_funds`), so those functions are callable by their **owner** and by nobody
     else. A role that did not create them cannot call them, and no migration grants
     `EXECUTE` to anyone.
   - transaction-scoped advisory locks (`pg_advisory_xact_lock`) and a transaction-local
     custom setting (`set_config('luson.transfer_account_id', …)`): both need no privilege.
   - `CONNECT` on the `luson` database and `USAGE` on schema `public`.

It needs nothing else. It does **not** need `SUPERUSER`, `CREATEDB`, `CREATEROLE`,
`REPLICATION` or `BYPASSRLS`, membership in `pg_read_all_data`/`pg_write_all_data`/
`pg_monitor`, `CREATE EXTENSION` (no migration creates an extension), or any access to
another database in the cluster, to `pg_authid`, or to the operating-system files and
programs of the `db` container.

## Why it is not the superuser

A superuser bypasses every privilege check in the cluster, so a defect in the application,
an injected statement or a leaked DSN is not "one application's tables" but the whole
PostgreSQL instance and the process that runs it:

- it reads and writes **every database and every table**, with no grant involved;
- `COPY … FROM PROGRAM` runs a shell command as the operating-system user of the
  PostgreSQL process inside the `db` container — a database credential becomes command
  execution next to the volume that holds the only copy of the data;
- `CREATE EXTENSION`, `ALTER SYSTEM`, role and membership changes, and
  `pg_terminate_backend` on any session are all available to it;
- it cannot be audited by its own privileges: nothing distinguishes the application from an
  administrator, so a statement that changed data has no privilege boundary around it.

With the application role, the same defect is bounded by grants: it owns the objects of the
`luson` database and nothing outside them, it cannot see another database, and the
superuser credential never enters the `app` container — the compose mounts
`database_password` only into `db`.

### What this role still is, stated honestly

Because the same identity applies the migrations, it **owns** the application's tables and
functions. That is more than a read/write role: a leaked DSN can restructure the schema
(drop a check, add a trigger, remove a `REVOKE`) inside the `luson` database. It cannot
leave that database. Removing even that requires a second identity (a migration role that
owns the schema, and a runtime role limited to DML), which does not exist today; see the last section.

## What an operator creates

Once, before the first startup or the first installation, from an unrecorded private
terminal, connected to the `luson` database **as the superuser**:

```sh
docker compose exec db psql -U luson -d luson
```

```sql
CREATE ROLE luson_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
\password luson_app
GRANT CONNECT ON DATABASE luson TO luson_app;
GRANT USAGE, CREATE ON SCHEMA public TO luson_app;
```

- `\password` asks twice, without echo, and sends only the SCRAM hash: the cleartext
  password reaches neither the server log, the statement history of the session nor this
  repository. Do not paste a `PASSWORD '…'` literal instead.
- The password is the one the DSN file must carry, URL-encoded. Supply it yourself; there
  is no default anywhere in this repository, and no password belongs in `compose.yaml`, a
  source file, a command argument or an environment value.
- Create the role **before** the first startup. The schema is applied by whoever holds the
  DSN, so the first installation of a real deployment must be the application role's, not
  the superuser's; tables owned by `luson` cannot be altered by `luson_app` afterwards.
  There is no data to migrate yet. Once data exists, moving ownership
  (`REASSIGN OWNED BY luson TO luson_app`, run as the superuser inside the `luson`
  database) is possible but is **not** a documented procedure here and would have to be
  rehearsed on a restored copy first.
- Optional hardening, with its cost: `REVOKE ALL ON DATABASE luson FROM PUBLIC;` removes
  the implicit `CONNECT`/`TEMP` for unknown roles. `luson_app` keeps `CONNECT` from the
  grant above; check any inspection tooling first, because it may rely on that default.

The DSN file then states both halves of the configuration, in the shape the deployment
guide gives:

```text
postgres://luson_app:<url-encoded password>@db:5432/luson?sslmode=disable
```

`sslmode=disable` because the `db` service of `compose.yaml` serves no TLS on the private
`luson` network. In `production` the server refuses a DSN that states no mode at all; the
deployment guide explains that refusal.

## How to check what an installation actually uses

```sql
SELECT current_user, current_database();
SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = 'luson';
SELECT rolsuper, rolcreatedb, rolcreaterole, rolbypassrls FROM pg_roles WHERE rolname = current_user;
```

Read from the application's own session, these answer "which role is serving this
deployment" and "is it any kind of administrative role". Nothing in the repository runs
them automatically.

## What is not implemented

- **No automated provisioning.** The compose has no `docker-entrypoint-initdb.d` script, so
  the role is created by the step above. Automating it needs a new file outside this unit
  (for example `deploy/db/01-app-role.sql`, mounted into `db`), a password the operator
  supplies outside the repository, and an update to `compose.yaml` — a separate change.
- **No runtime check that the DSN names a non-superuser role.** The server cannot answer
  "is this role a superuser" without connecting, which is the very thing the transport
  refusal avoids, so this document is the rule and the queries above are the inspection.
  Refusing a superuser identity at startup is a candidate for a later unit.
- **No split between a migration role and a runtime role.** One DSN applies the schema and
  serves requests, so the application role owns what it creates. A DML-only runtime role
  would need a second DSN for `db.Apply`, ownership of the schema by the migration role, and
  explicit `GRANT EXECUTE` for the functions the migrations revoke from `PUBLIC`.
