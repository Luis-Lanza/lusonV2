#!/usr/bin/env bash
# The one database a backup or a restore acts on, resolved without a credential.
#
# Both operator commands (`scripts/backup-database.sh`, `scripts/restore-database.sh`)
# act on exactly one database of one deployment, and they act on it through the
# PostgreSQL client tools that ship with the image the deployment already runs: the
# `db` service of `compose.yaml`, or the container an active test-fixture manifest
# names. Nothing is resolved on the host, so no DSN, password or role ever reaches a
# command line, an environment variable of the operator's shell, a log line or the
# terminal.
#
# The caller defines `log()` and `die()` before sourcing this file, then calls
# `db_target_init`. Everything else is a helper that runs inside the container.
#
# ODD task: odd/tasks/produccion.md (S8, T8).
# shellcheck shell=bash

readonly DATABASE_NAME_RE='^[A-Za-z_][A-Za-z0-9_]{0,62}$'
# `psql` needs some database to read the catalog from, and every cluster the official
# image creates has this one. It is never the target of a backup or a restore.
readonly MAINTENANCE_DATABASE=postgres

# Set by db_target_init; read by every function below.
DB_KIND=""             # compose | fixture
DB_CONTAINER_ID=""     # what `docker container exec` addresses
DB_CONTAINER_DESCRIPTION=""
DB_ROLE=""             # the role the client tools connect as
DB_ADMIN_DATABASE=""   # the deployment's own database in that container
DB_TARGET_DATABASE=""  # the database this invocation acts on

require_command() {
  command -v "$1" >/dev/null 2>&1 || die "required command not found: $1"
}

require_docker() {
  require_command docker
  docker info >/dev/null 2>&1 ||
    die "docker is not reachable for this user; nothing here uses sudo"
}

# One environment variable of the live `db` container. The role and the database are
# read back from the object the deployment actually runs instead of being restated
# here, so a renamed role cannot silently make a backup of nothing.
container_env() {
  local name=$1
  docker container inspect --format '{{range .Config.Env}}{{println .}}{{end}}' \
    "${DB_CONTAINER_ID}" 2>/dev/null |
    sed -n -e "s/^${name}=//p" -e "/^${name}=/q"
}

# The manifest is only trusted after it agrees with a live container: its container
# name and its container id must both name the object Docker has right now. That is
# the same ownership rule the fixture admission applies, restated for a command that
# writes a file holding the whole dataset.
db_target_init_fixture() {
  local manifest=$1 name id live_id running
  [[ -f ${manifest} ]] ||
    die "fixture manifest not found: ${manifest}"
  require_command jq
  jq --exit-status '
      .schema == "luson.test-pg/v1"
      and .status == "active"
      and (.container.name | type) == "string"
      and (.container.id | test("^[a-f0-9]{64}$"))
      and (.admin_role | type) == "string"
      and (.admin_database | type) == "string"
    ' "${manifest}" >/dev/null 2>&1 ||
    die "not an active test-fixture manifest: ${manifest}"
  name=$(jq --raw-output --exit-status '.container.name' "${manifest}")
  id=$(jq --raw-output --exit-status '.container.id' "${manifest}")
  DB_ROLE=$(jq --raw-output --exit-status '.admin_role' "${manifest}")
  DB_ADMIN_DATABASE=$(jq --raw-output --exit-status '.admin_database' "${manifest}")
  [[ ${name} =~ ^luson-transfer-tests-[a-f0-9]{8}-pg$ ]] ||
    die "the manifest does not name a test-fixture container: ${name}"
  live_id=$(docker container inspect --format '{{.Id}}' "${name}" 2>/dev/null) || live_id=""
  [[ ${live_id} == "${id}" ]] ||
    die "no running container matches the manifest: ${name} (${id}). A backup or a restore acts only on the database a live fixture describes"
  running=$(docker container inspect --format '{{.State.Running}}' "${name}" 2>/dev/null) || running="false"
  [[ ${running} == true ]] ||
    die "fixture container ${name} is not running"
  DB_KIND=fixture
  DB_CONTAINER_ID=${name}
  DB_CONTAINER_DESCRIPTION="the test-fixture container ${name}"
}

db_target_init_compose() {
  local ids
  ids=$(docker compose ps --quiet --status running db 2>/dev/null) ||
    die "docker compose could not read compose.yaml; run this from the repository root with the configuration the deployment exports (docs/local-deployment.md)"
  [[ -n ${ids} ]] ||
    die "the db service of this compose project is not running; start it with: docker compose up -d db"
  [[ $(printf '%s\n' "${ids}" | wc -l) -eq 1 ]] ||
    die "docker compose reports more than one running db container; refusing to choose between them"
  DB_KIND=compose
  DB_CONTAINER_ID=${ids}
  DB_ROLE=$(container_env POSTGRES_USER)
  DB_ADMIN_DATABASE=$(container_env POSTGRES_DB)
  [[ -n ${DB_ROLE} && -n ${DB_ADMIN_DATABASE} ]] ||
    die "the db container declares no POSTGRES_USER and POSTGRES_DB; refusing to guess the role or the database"
  DB_CONTAINER_DESCRIPTION="the db service of this compose project"
}

# db_target_init <manifest path or empty> <database name or empty>
#
# An empty manifest means the compose deployment of this repository; an empty
# database means the deployment's own database (POSTGRES_DB for compose, the admin
# database for a fixture).
db_target_init() {
  local manifest=${1:-} database=${2:-}
  require_docker
  if [[ -n ${manifest} ]]; then
    db_target_init_fixture "${manifest}"
  else
    db_target_init_compose
  fi
  if [[ -n ${database} ]]; then
    [[ ${database} =~ ${DATABASE_NAME_RE} ]] ||
      die "not a database name: ${database}"
    DB_TARGET_DATABASE=${database}
  else
    DB_TARGET_DATABASE=${DB_ADMIN_DATABASE}
  fi
  [[ ${DB_TARGET_DATABASE} =~ ${DATABASE_NAME_RE} ]] ||
    die "the deployment names a database that is not a plain identifier: ${DB_TARGET_DATABASE}"
}

# A service of this compose project is running. Only compose mode has services, so a
# fixture target answers "no" instead of inventing one.
db_service_running() {
  local service=$1
  [[ ${DB_KIND} == compose ]] || return 1
  [[ -n $(docker compose ps --quiet --status running "${service}" 2>/dev/null) ]]
}

# Every PostgreSQL client tool runs inside the container that already holds the
# connection: no DSN is parsed, no password is read and none can be printed.
#
# Standard input is NOT attached here, on purpose. `docker exec --interactive`
# keeps reading this process's stdin, so a command that only answers questions would
# still swallow what the operator types — including the confirmation typed after the
# archive check of a restore. Only the two streaming calls below attach it.
db_run() {
  docker container exec "${DB_CONTAINER_ID}" "$@"
}

# For the calls whose input is a file: the dump being restored, or the archive being
# read back. The redirection belongs to the caller, so what the container receives is
# that file and never the terminal.
db_run_stream() {
  docker container exec --interactive "${DB_CONTAINER_ID}" "$@"
}

# One query, unaligned, no header, failing loudly on any SQL or connection error.
db_sql() {
  local database=$1 sql=$2
  db_run psql --no-password --no-psqlrc --quiet --no-align --tuples-only \
    --set ON_ERROR_STOP=1 --username "${DB_ROLE}" --dbname "${database}" \
    --command "${sql}"
}

# Fails closed: a database this command cannot prove exists is not a database it acts
# on, and a restore never creates the database it is about to replace.
db_require_database() {
  local database=$1 found
  found=$(db_sql "${MAINTENANCE_DATABASE}" \
    "select 1 from pg_database where datname = '${database}'") ||
    die "could not read the database catalog of ${DB_CONTAINER_DESCRIPTION}"
  [[ ${found} == 1 ]] ||
    die "database ${database} does not exist in ${DB_CONTAINER_DESCRIPTION}"
}

# The table of contents of a custom-format archive, read without a connection. It is
# the only check that decides whether a file is a whole dump or a truncated one, and
# it runs before anything is written to a database.
db_list_archive() {
  local file=$1
  db_run_stream pg_restore --list <"${file}"
}
