#!/usr/bin/env bash
# The round trip of the documented backup and restore (odd/tasks/produccion.md, S8).
#
# It does not assert that two commands exist: it takes a dump of a database that holds
# a real installation, restores it into a fresh empty database, and compares what came
# back with what went in — the row count of every table the installation writes and of
# `schema_migrations`, the digest of the whole installation, and a real login against
# the restored database through the running server. Then it proves the two refusals
# that make a restore safe: a truncated dump is refused before anything is written, and
# a dump corrupted inside a data block fails inside one transaction and leaves the
# database exactly as it was. Finally it proves the restore will not proceed without
# the confirmation typed at the terminal.
#
# It runs against the repository's own ephemeral PostgreSQL fixture, never against a
# deployment, and it never touches the development database:
#
#   ./scripts/test-pg-fixture.sh run -- ./scripts/backup-restore-roundtrip.sh
#   make test-backup
#
# Requirements: docker (through the fixture), go, jq, curl, openssl, `script` and
# `setsid` from util-linux, coreutils. Everything it creates lives in one temporary
# directory outside the worktree and is removed on every exit path, and the fixture
# brings its own container down behind it.
set -euo pipefail

readonly TOOL=backup-restore-roundtrip
# Fixed names: the fixture container is created fresh for this run and is destroyed
# after it, so these two databases cannot collide with anything that outlives it.
readonly SOURCE_DB=backup_roundtrip_src
readonly TARGET_DB=backup_roundtrip_target
readonly ADMIN_USERNAME=roundtrip-admin
# locations, catalog_entries, catalog_variants, inventory_balances,
# initialization_metadata, auth_accounts, schema_migrations.
readonly EXPECTED_COUNTS='7,81,157,1099,1,7,96'

step() { printf '%s: %s\n' "${TOOL}" "$*" >&2; }
log() { printf '%s: %s\n' "${TOOL}" "$*" >&2; }
die() {
  log "error: $*"
  exit 1
}
fail() {
  log "FAIL: $*"
  exit 1
}

# shellcheck source=lib/database-target.sh
source "$(dirname -- "${BASH_SOURCE[0]}")/lib/database-target.sh"

readonly REPO_ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
readonly BACKUP="${REPO_ROOT}/scripts/backup-database.sh"
readonly RESTORE="${REPO_ROOT}/scripts/restore-database.sh"

WORK=""
SERVER_PID=""
MANIFEST=""
ADMIN_DSN=""
ADMIN_PASSWORD=""

cleanup() {
  local status=$?
  trap - EXIT INT TERM
  if [[ -n ${SERVER_PID} ]]; then
    kill -TERM "${SERVER_PID}" 2>/dev/null || true
    wait "${SERVER_PID}" 2>/dev/null || true
    SERVER_PID=""
  fi
  if [[ -n ${WORK} && -e ${WORK} ]]; then
    rm -rf -- "${WORK}" || log "warning: could not remove ${WORK}"
  fi
  exit "${status}"
}

now_ms() { date +%s%N | cut -c1-13; }  # epoch milliseconds

random_hex() { od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; }

# The installation tables, in the one order the counts and the digest below use.
counts_sql() {
  printf '%s' "
select (select count(*) from locations)
  || ',' || (select count(*) from catalog_entries)
  || ',' || (select count(*) from catalog_variants)
  || ',' || (select count(*) from inventory_balances)
  || ',' || (select count(*) from initialization_metadata)
  || ',' || (select count(*) from auth_accounts)
  || ',' || (select count(*) from schema_migrations)"
}

# The whole installation as one text, ordered, exactly as the repository's own
# installation test compares it: equal digests mean equal rows, not equal counts.
snapshot_sql() {
  printf '%s' "
select md5(jsonb_build_object(
 'locations',(select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) from locations x),
 'entries',(select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) from catalog_entries x),
 'variants',(select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) from catalog_variants x),
 'balances',(select coalesce(jsonb_agg(to_jsonb(x) order by x.location_id,x.variant_id),'[]'::jsonb) from inventory_balances x),
 'metadata',(select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) from initialization_metadata x),
 'accounts',(select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) from auth_accounts x),
 'settings',(select coalesce(jsonb_agg(to_jsonb(x) order by x.branch_location_id),'[]'::jsonb) from branch_settings x)
)::text)"
}

public_tables_sql() {
  printf '%s' "select count(*) from pg_tables where schemaname='public'"
}

counts_of() { db_sql "$1" "$(counts_sql)"; }
snapshot_of() { db_sql "$1" "$(snapshot_sql)"; }
public_tables_of() { db_sql "$1" "$(public_tables_sql)"; }

# An empty database has no `locations` table at all, so "empty" is asked of the
# catalog and not of a query that would fail on a database that is not installed.
require_empty_database() {
  local database=$1 tables
  tables=$(public_tables_of "${database}") ||
    fail "could not read the catalog of ${database}"
  [[ ${tables} == 0 ]] ||
    fail "${database} is not an empty database (${tables} tables in public); the round trip needs a fresh target"
}

create_database() {
  local database=$1
  db_sql "${MAINTENANCE_DATABASE}" "create database ${database}" >/dev/null ||
    fail "could not create ${database}"
}

# The fixture's admin URL with another database name. The password stays where the
# fixture put it, in a file the admission wrote; it is never printed. The name is
# replaced in the path only: `postgres://` carries the same `/<name>` shape, so a
# blind substitution would rewrite the role instead of the database.
dsn_for() {
  local database=$1 creds rest host suffix
  creds=${ADMIN_DSN%@*}
  rest=${ADMIN_DSN##*@}
  host=${rest%%/*}
  [[ ${rest} == "${host}/${DB_ADMIN_DATABASE}"?* || ${rest} == "${host}/${DB_ADMIN_DATABASE}" ]] ||
    fail "the fixture DSN does not name ${DB_ADMIN_DATABASE} in its path"
  suffix=${rest#*/"${DB_ADMIN_DATABASE}"}
  printf '%s@%s/%s%s' "${creds}" "${host}" "${database}" "${suffix}"
}

# Quotes a command line so `script --command` can run it through a shell and still
# keep one argument per word.
quote_command() {
  local out="" argument
  for argument in "$@"; do out+="$(printf '%q' "${argument}") "; done
  printf '%s' "${out% }"
}

# Runs the restore the way an operator runs it: at a terminal, with the confirmation
# typed. `script` gives the command a real controlling terminal, so `/dev/tty` is the
# only place the answer can come from. Its output, both streams, is printed by the
# caller's capture.
restore_on_pty() {
  local typed=$1
  shift
  printf '%s\n' "${typed}" |
    script --quiet --return --command "$(quote_command "${RESTORE}" "$@")" /dev/null
}

pick_port() {
  local attempt port
  for ((attempt = 0; attempt < 40; attempt++)); do
    port=$((RANDOM % 20000 + 20000))
    if ! (exec 3<>"/dev/tcp/127.0.0.1/${port}") 2>/dev/null; then
      printf '%s' "${port}"
      return 0
    fi
  done
  fail "could not find a free loopback port for the login check"
}

# The point of the whole file, at the last: a person signs in on the restored
# database. The server is this commit's binary, the certificate is a throwaway, and
# the password never reaches a command line.
require_login_on() {
  local database=$1 dsn=$2 web="${WORK}/web" cert="${WORK}/tls-cert.pem" key="${WORK}/tls-key.pem"
  local port origin jar="${WORK}/cookies" body="${WORK}/body" server_log="${WORK}/server.log"
  local attempt health=0 csrf code

  mkdir -p -- "${web}"
  printf '<!doctype html><title>roundtrip</title>\n' >"${web}/index.html"
  (umask 077 && openssl req -x509 -newkey rsa:2048 -nodes -days 1 \
    -subj "/CN=127.0.0.1" -addext "subjectAltName=IP:127.0.0.1" \
    -keyout "${key}" -out "${cert}" >/dev/null 2>&1) ||
    fail "could not generate the throwaway certificate of the login check"
  port=$(pick_port)
  origin="https://127.0.0.1:${port}"

  step "starting the server against the restored database ${database}"
  env -u LUSON_DATABASE_URL_FILE \
    LUSON_PROFILE=production \
    LUSON_DATABASE_URL="${dsn}" \
    LUSON_ORIGIN="${origin}" \
    LUSON_LISTEN="127.0.0.1:${port}" \
    LUSON_TLS_CERT="${cert}" \
    LUSON_TLS_KEY="${key}" \
    LUSON_WEB_DIR="${web}" \
    LUSON_REQUEST_LOG=0 \
    "${WORK}/server" >"${server_log}" 2>&1 &
  SERVER_PID=$!

  for ((attempt = 0; attempt < 200; attempt++)); do
    if curl --silent --fail --max-time 2 --cacert "${cert}" \
      "${origin}/api/health" >/dev/null 2>&1; then
      health=1
      break
    fi
    kill -0 "${SERVER_PID}" 2>/dev/null ||
      fail "the server exited before answering its health probe: $(tail -n 3 "${server_log}" 2>/dev/null)"
    sleep 0.1
  done
  ((health == 1)) ||
    fail "the server never answered its health probe on the restored database: $(tail -n 3 "${server_log}" 2>/dev/null)"

  curl --silent --show-error --fail --max-time 5 --cacert "${cert}" \
    -c "${jar}" -o "${body}" "${origin}/api/auth/session" ||
    fail "the restored database refused an anonymous session"
  csrf=$(jq --raw-output '.csrf_token // ""' "${body}")
  [[ -n ${csrf} ]] || fail "the anonymous session carried no csrf token"

  # The password travels on standard input, so it is in neither the argv of curl nor
  # the process listing.
  code=$(printf '{"username":"%s","password":"%s"}' "${ADMIN_USERNAME}" "${ADMIN_PASSWORD}" |
    curl --silent --show-error --max-time 5 --cacert "${cert}" \
      -b "${jar}" -c "${jar}" \
      -H "Origin: ${origin}" \
      -H "X-CSRF-Token: ${csrf}" \
      -H 'Content-Type: application/json' \
      --data-binary @- --write-out '%{http_code}' --output "${body}" \
      "${origin}/api/auth/login") ||
    fail "the login request failed on the restored database"
  [[ ${code} == 200 ]] ||
    fail "the login on the restored database answered ${code}: $(jq --compact-output . "${body}" 2>/dev/null)"
  jq --exit-status '
      .authenticated == true
      and .identity.must_change_password == true
      and .identity.account_id == 1
      and .identity.location.name == "Almacén"
    ' "${body}" >/dev/null ||
    fail "the login on the restored database did not answer the first administrator's session: $(jq --compact-output . "${body}" 2>/dev/null)"

  step "login on the restored database: 200, account 1 of Almacén, must_change_password"
  kill -TERM "${SERVER_PID}" 2>/dev/null || true
  wait "${SERVER_PID}" 2>/dev/null || true
  SERVER_PID=""
}

main() {
  require_command go
  require_command jq
  require_command curl
  require_command openssl
  require_command script
  require_command setsid
  require_command stat

  MANIFEST=${LUSON_TEST_PG_MANIFEST:-}
  [[ -n ${MANIFEST} ]] ||
    die "LUSON_TEST_PG_MANIFEST is not set: run this through ./scripts/test-pg-fixture.sh run -- or through make test-backup, so the fixture owns the container"
  WORK=$(mktemp -d "${TMPDIR:-/tmp}/luson-roundtrip.XXXXXX")
  trap cleanup EXIT INT TERM
  mkdir -p -- "${WORK}/dumps"

  db_target_init "${MANIFEST}" ""
  ADMIN_DSN=$(cat -- "$(jq --raw-output --exit-status '.dsn_file' "${MANIFEST}")")
  [[ -n ${ADMIN_DSN} ]] || fail "the fixture manifest carries no admin DSN file"
  ADMIN_PASSWORD=$(random_hex 32)
  (umask 077 && printf '%s\n' "${ADMIN_PASSWORD}" >"${WORK}/admin-password")
  chmod 600 -- "${WORK}/admin-password"

  step "building the importer, the migration checker and the server of this commit"
  go -C "${REPO_ROOT}/apps/api" build -o "${WORK}/importer" ./cmd/importer ||
    fail "the importer does not build"
  go -C "${REPO_ROOT}/apps/api" build -o "${WORK}/migrate" ./cmd/migrate ||
    fail "cmd/migrate does not build"
  go -C "${REPO_ROOT}/apps/api" build -o "${WORK}/server" ./cmd/server ||
    fail "the server does not build"

  step "installing a known dataset into ${SOURCE_DB} with the documented importer"
  create_database "${SOURCE_DB}"
  env -u LUSON_DATABASE_URL_FILE \
    LUSON_PROFILE=production \
    LUSON_DATABASE_URL="$(dsn_for "${SOURCE_DB}")" \
    LUSON_ADMIN_USERNAME="${ADMIN_USERNAME}" \
    LUSON_ADMIN_PASSWORD_FILE="${WORK}/admin-password" \
    "${WORK}/importer" ||
    fail "the importer refused the installation of ${SOURCE_DB}"

  local source_counts source_snapshot source_tables
  source_counts=$(counts_of "${SOURCE_DB}")
  source_snapshot=$(snapshot_of "${SOURCE_DB}")
  source_tables=$(public_tables_of "${SOURCE_DB}")
  [[ ${source_counts} == "${EXPECTED_COUNTS}" ]] ||
    fail "the source installation counted ${source_counts}, expected ${EXPECTED_COUNTS}"
  step "source installation: ${source_counts} (locations, entries, variants, balances, metadata, accounts, migrations), ${source_tables} tables, digest ${source_snapshot}"

  # --- 1. the documented backup ------------------------------------------------
  step "taking the documented backup of ${SOURCE_DB}"
  local backup_started backup_finished backup_ms dump dump_bytes dump_mode digest
  backup_started=$(now_ms)
  dump=$("${BACKUP}" --manifest "${MANIFEST}" --database "${SOURCE_DB}" \
    --output "${WORK}/dumps" 2>"${WORK}/backup.log") ||
    fail "the backup command failed: $(cat "${WORK}/backup.log")"
  backup_finished=$(now_ms)
  backup_ms=$((backup_finished - backup_started))
  cat "${WORK}/backup.log" >&2
  digest=$(sed -n 's/^backup-database: sha256 \([a-f0-9]\{64\}\)$/\1/p' "${WORK}/backup.log")
  [[ ${digest} =~ ^[a-f0-9]{64}$ ]] ||
    fail "the backup did not report the SHA-256 of the file it wrote: $(cat "${WORK}/backup.log")"
  [[ $(sha256sum -- "${dump}" | cut -d' ' -f1) == "${digest}" ]] ||
    fail "the SHA-256 the backup reported is not the SHA-256 of ${dump}"

  [[ -f ${dump} ]] || fail "the backup command did not print a file that exists: ${dump}"
  [[ ${dump} =~ /${SOURCE_DB}-[0-9]{8}T[0-9]{6}Z\.dump$ ]] ||
    fail "the backup is not named after the database and the UTC time: ${dump}"
  dump_bytes=$(stat -c '%s' -- "${dump}")
  ((dump_bytes > 0)) || fail "the backup is empty: ${dump}"
  dump_mode=$(stat -c '%a' -- "${dump}")
  [[ ${dump_mode} == 600 ]] ||
    fail "the backup is mode ${dump_mode}, not 0600: ${dump}"
  step "backup: ${dump_bytes} bytes, mode ${dump_mode}, ${backup_ms} ms, sha256 ${digest}"

  # --- 2. it never replaces a file ---------------------------------------------
  # The name carries a one-second stamp, so the run that follows can land in this
  # second or in one of the next three. Every candidate name is claimed before that
  # run starts — with a marker file, or by the dump just written — and none of them
  # may be touched.
  local offset candidate existing known refusal_out="${WORK}/refusal"
  local -a candidates=() markers=()
  for offset in 0 1 2 3; do
    candidate="${WORK}/dumps/${SOURCE_DB}-$(date -u -d "+${offset} seconds" +%Y%m%dT%H%M%SZ).dump"
    candidates+=("${candidate}")
    if [[ -e ${candidate} ]]; then
      continue
    fi
    (umask 077 && printf 'pre-existing file: must never be replaced\n' >"${candidate}")
    markers+=("${candidate}")
  done
  if "${BACKUP}" --manifest "${MANIFEST}" --database "${SOURCE_DB}" --output "${WORK}/dumps" \
    >/dev/null 2>"${refusal_out}"; then
    fail "the backup replaced existing files in its output directory"
  fi
  grep -q 'refusing to overwrite the existing file' "${refusal_out}" ||
    fail "the backup refused an existing file without naming the reason: $(cat "${refusal_out}")"
  for candidate in "${markers[@]}"; do
    grep -q 'pre-existing file: must never be replaced' "${candidate}" ||
      fail "the backup changed the pre-existing file ${candidate}"
  done
  for existing in "${WORK}"/dumps/*.dump; do
    [[ ${existing} == "${dump}" ]] && continue
    known=0
    for candidate in "${candidates[@]}"; do
      if [[ ${existing} == "${candidate}" ]]; then
        known=1
      fi
    done
    ((known == 1)) ||
      fail "the refused backup wrote a new file: ${existing}"
  done
  [[ $(stat -c '%s' -- "${dump}") == "${dump_bytes}" ]] ||
    fail "the refused backup changed the dump taken before it"
  step "a second backup into the same directory was refused and replaced nothing"

  # --- 3. the documented restore into a fresh empty database -------------------
  create_database "${TARGET_DB}"
  require_empty_database "${TARGET_DB}"

  step "restoring ${dump} into the fresh database ${TARGET_DB}, with the confirmation typed at a terminal"
  local restore_started restore_finished restore_ms restore_out="${WORK}/restore"
  restore_started=$(now_ms)
  restore_on_pty "${TARGET_DB}" --manifest "${MANIFEST}" --database "${TARGET_DB}" \
    --input "${dump}" --sha256 "${digest}" >"${restore_out}" 2>&1 ||
    fail "the restore of a whole dump failed: $(cat "${restore_out}")"
  restore_finished=$(now_ms)
  restore_ms=$((restore_finished - restore_started))
  grep -q 'restored' "${restore_out}" ||
    fail "the restore reported success without saying so: $(cat "${restore_out}")"

  local target_counts target_snapshot target_tables
  target_counts=$(counts_of "${TARGET_DB}")
  target_snapshot=$(snapshot_of "${TARGET_DB}")
  target_tables=$(public_tables_of "${TARGET_DB}")
  [[ ${target_counts} == "${source_counts}" ]] ||
    fail "the restored database counted ${target_counts}, the source counted ${source_counts}"
  [[ ${target_snapshot} == "${source_snapshot}" ]] ||
    fail "the restored installation differs from the source installation (${target_snapshot} against ${source_snapshot})"
  [[ ${target_tables} == "${source_tables}" ]] ||
    fail "the restored database has ${target_tables} tables in public, the source has ${source_tables}"
  step "restore: ${target_counts} (identical counts), identical installation digest ${target_snapshot}, ${restore_ms} ms"

  step "checking the restored database with the repository's own installation check"
  env -u LUSON_DATABASE_URL_FILE \
    LUSON_PROFILE=production \
    LUSON_DATABASE_URL="$(dsn_for "${TARGET_DB}")" \
    "${WORK}/migrate" check ||
    fail "the repository's own check refused the restored database"

  require_login_on "${TARGET_DB}" "$(dsn_for "${TARGET_DB}")"

  # --- 4. a truncated dump is refused before anything is written --------------
  local dump_size
  dump_size=$(stat -c '%s' -- "${dump}")
  # The corruption below writes inside the middle of the file and must not extend it:
  # a longer file would move the table of contents and prove something else.
  ((dump_size > 262144)) ||
    fail "the dump is only ${dump_size} bytes, too small to corrupt in the middle without moving its table of contents"
  head -c $((dump_size / 2)) "${dump}" >"${WORK}/truncated.dump"
  step "offering a dump truncated to half its bytes: it must be refused before the database is touched"
  if restore_on_pty "${TARGET_DB}" --manifest "${MANIFEST}" --database "${TARGET_DB}" \
    --input "${WORK}/truncated.dump" >"${WORK}/truncated.out" 2>&1; then
    fail "the restore accepted a truncated dump"
  fi
  grep -q 'is not a complete custom-format archive' "${WORK}/truncated.out" ||
    fail "the truncated dump was not refused by the archive check: $(cat "${WORK}/truncated.out")"
  [[ $(snapshot_of "${TARGET_DB}") == "${source_snapshot}" ]] ||
    fail "the refused truncated dump changed the target database"
  step "a truncated dump was refused and the target database is unchanged"

  # --- 5. a corrupted dump is refused before anything is written -------------
  # A custom-format archive is read as a stream, so a damaged block header is noticed
  # by the archive check itself: the run never reaches the transaction. The candidate
  # is searched for because the refusal has to be caused by the damage — the check
  # must fail on the corrupted file and pass on the dump it came from.
  local block corrupt_block=""
  for ((block = 1; block < 20; block++)); do
    cp -- "${dump}" "${WORK}/corrupted.dump"
    dd if=/dev/zero of="${WORK}/corrupted.dump" bs=4096 seek="${block}" count=1 \
      conv=notrunc status=none
    if ! db_list_archive "${WORK}/corrupted.dump" >/dev/null 2>&1; then
      corrupt_block=${block}
      break
    fi
  done
  [[ -n ${corrupt_block} ]] ||
    fail "could not damage the dump in a way its archive check notices, so the corrupted case was not exercised"
  step "offering a dump with ${corrupt_block} KiB of zeros written over it: it must be refused"
  if restore_on_pty "${TARGET_DB}" --manifest "${MANIFEST}" --database "${TARGET_DB}" \
    --input "${WORK}/corrupted.dump" >"${WORK}/corrupted.out" 2>&1; then
    fail "the restore accepted a corrupted dump"
  fi
  grep -q 'is not a complete custom-format archive' "${WORK}/corrupted.out" ||
    fail "the corrupted dump was not refused by the archive check: $(cat "${WORK}/corrupted.out")"
  [[ $(counts_of "${TARGET_DB}") == "${source_counts}" ]] ||
    fail "the refused corrupted dump changed the target database"
  [[ $(snapshot_of "${TARGET_DB}") == "${source_snapshot}" ]] ||
    fail "the refused corrupted dump rewrote data in ${TARGET_DB}"
  step "a corrupted dump was refused and ${TARGET_DB} still holds the whole installation"

  # --- 6. a restore that fails after the data was written is rolled back -----
  # The archive checks catch a damaged file. What they cannot show is the guarantee
  # that makes the write safe: the restore is ONE transaction. An event trigger in
  # the target refuses every CREATE INDEX, which pg_restore emits after the data, so
  # the whole installation has been dropped and copied again by the time it fails.
  # If the transaction is what this says it is, the target comes back untouched.
  step "forcing a failure after the data was written: an event trigger refuses every index of the restore"
  db_sql "${TARGET_DB}" "
    create or replace function roundtrip_refuse_indexes() returns event_trigger
    language plpgsql as \$\$
    begin
      if exists (select 1 from pg_event_trigger_ddl_commands() where command_tag = 'CREATE INDEX') then
        raise exception 'roundtrip probe refuses every index of this restore';
      end if;
    end
    \$\$" >/dev/null || fail "could not create the probe function in ${TARGET_DB}"
  db_sql "${TARGET_DB}" "
    create event trigger roundtrip_refuse_indexes on ddl_command_end
    execute function roundtrip_refuse_indexes()" >/dev/null ||
    fail "could not create the probe event trigger in ${TARGET_DB}"
  if restore_on_pty "${TARGET_DB}" --manifest "${MANIFEST}" --database "${TARGET_DB}" \
    --input "${dump}" --sha256 "${digest}" >"${WORK}/rolled-back.out" 2>&1; then
    fail "the restore reported success although the target refused every index it created"
  fi
  grep -q 'was rolled back' "${WORK}/rolled-back.out" ||
    fail "the failure was not reported as a rolled-back transaction: $(cat "${WORK}/rolled-back.out")"
  [[ $(counts_of "${TARGET_DB}") == "${source_counts}" ]] ||
    fail "the failed restore left ${TARGET_DB} half-applied: $(counts_of "${TARGET_DB}") against ${source_counts}"
  [[ $(snapshot_of "${TARGET_DB}") == "${source_snapshot}" ]] ||
    fail "the failed restore rewrote data in ${TARGET_DB}"
  [[ $(public_tables_of "${TARGET_DB}") == "${source_tables}" ]] ||
    fail "the failed restore left tables behind in ${TARGET_DB}"
  db_sql "${TARGET_DB}" "drop event trigger roundtrip_refuse_indexes" >/dev/null ||
    fail "could not remove the probe event trigger from ${TARGET_DB}"
  step "a restore that failed after the data was copied was rolled back: ${TARGET_DB} still holds the whole installation"

  # --- 7. the digest, the terminal and the name are all required --------------
  step "offering the right dump with the wrong SHA-256: it must be refused before anything is read"
  if restore_on_pty "${TARGET_DB}" --manifest "${MANIFEST}" --database "${TARGET_DB}" \
    --input "${dump}" --sha256 "${digest//0/1}" >"${WORK}/wrong-digest.out" 2>&1; then
    fail "the restore accepted a file that is not the one the digest names"
  fi
  grep -q 'does not have the SHA-256 it was given' "${WORK}/wrong-digest.out" ||
    fail "the wrong digest was not refused by name: $(cat "${WORK}/wrong-digest.out")"
  [[ $(snapshot_of "${TARGET_DB}") == "${source_snapshot}" ]] ||
    fail "the refused digest changed ${TARGET_DB}"
  step "a dump that does not match the recorded SHA-256 was refused and nothing was written"

  # --- 8. no confirmation, no restore ----------------------------------------
  step "running the restore with no terminal: it must refuse instead of running unattended"
  if setsid --wait "${RESTORE}" --manifest "${MANIFEST}" --database "${TARGET_DB}" \
    --input "${dump}" </dev/null >"${WORK}/no-tty.out" 2>&1; then
    fail "the restore ran without a terminal to confirm on"
  fi
  grep -q 'no terminal to confirm on' "${WORK}/no-tty.out" ||
    fail "the restore without a terminal did not refuse for that reason: $(cat "${WORK}/no-tty.out")"
  [[ $(snapshot_of "${TARGET_DB}") == "${source_snapshot}" ]] ||
    fail "the restore without a terminal changed ${TARGET_DB}"

  step "answering the confirmation with the wrong name: it must refuse"
  if restore_on_pty "not-${TARGET_DB}" --manifest "${MANIFEST}" --database "${TARGET_DB}" \
    --input "${dump}" >"${WORK}/wrong-name.out" 2>&1; then
    fail "the restore ran with a confirmation that did not name the database"
  fi
  grep -q 'the confirmation did not name' "${WORK}/wrong-name.out" ||
    fail "the wrong confirmation was not refused by name: $(cat "${WORK}/wrong-name.out")"
  [[ $(snapshot_of "${TARGET_DB}") == "${source_snapshot}" ]] ||
    fail "the refused confirmation changed ${TARGET_DB}"
  step "the restore refused a missing terminal and a confirmation that did not name the database, and wrote nothing"

  log "OK: backup ${dump_bytes} bytes in ${backup_ms} ms, restore in ${restore_ms} ms"
  log "OK: the restored database counts ${target_counts}, carries the same installation digest, passes the repository's own check and serves a login as account 1 of Almacén"
  log "OK: a truncated and a corrupted dump are both refused before the database is touched, a restore that fails after the data was copied is rolled back, a dump that does not match its SHA-256 is refused, and the restore needs the database name typed at the terminal"
}

main "$@"
