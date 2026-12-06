#!/usr/bin/env bash
# The documented restore of a deployment database (odd/tasks/produccion.md, S8).
#
# This command REPLACES the data of one database. It is destructive, it is not a
# merge, and it cannot be undone from inside itself: whatever the target holds now is
# gone, and any row written after the dump was taken is not in it.
#
# Three refusals stand in front of the write, in this order:
#   1. the file must read back as a complete custom-format archive (a truncated or
#      plain-SQL file is refused before any connection to the database is opened);
#   2. the operator must type the target database's name at the terminal, so that no
#      pipeline, script or stray keypress can replace a deployment's data;
#   3. the restore itself runs as ONE transaction with `--exit-on-error`: if any
#      statement fails — a corrupt data block included — the whole thing rolls back
#      and the database is left exactly as it was, never half-applied.
#
# The ordering rule this deployment already has travels with the command: restore the
# backup taken BEFORE an upgrade, then deploy the image built from the same commit as
# that backup. Restoring a dump into a newer image is the upgrade direction and the
# server applies what follows it; restoring one into an older image is a downgrade,
# which this deployment refuses on purpose.
#
# It connects through the PostgreSQL client tools inside the container that already
# holds the connection, so no DSN, password or role reaches a command line, an
# environment variable or the terminal.
#
# Commands:
#   scripts/restore-database.sh --input <dump file> [--database <name>] [--manifest <path>]
set -euo pipefail

readonly TOOL=restore-database

log() { printf '%s: %s\n' "${TOOL}" "$*" >&2; }
die() {
  log "error: $*"
  exit 1
}

# shellcheck source=lib/database-target.sh
source "$(dirname -- "${BASH_SOURCE[0]}")/lib/database-target.sh"

usage() {
  cat <<'EOF'
usage: scripts/restore-database.sh --input <dump file> [options]

DESTRUCTIVE. Replaces the data of one database with the contents of a backup written
by scripts/backup-database.sh. The target must already exist; this command never
creates a database.

  --input <file>         the dump to restore (custom format, as the backup writes it)
  --sha256 <hex>         refuse unless the file's SHA-256 is this value; the backup
                         command prints it, and it is how a file damaged on disk is
                         caught instead of restored
  --database <name>      the database to replace; defaults to the deployment's own
  --manifest <path>      act on the active test fixture this manifest describes
                         instead of the compose deployment (used by
                         scripts/backup-restore-roundtrip.sh)
  -h, --help             this text

What it discards: every row the target database holds now, and every row written
after the dump was taken. Nothing is merged.

What it does not touch: other databases of the same cluster, database roles and their
passwords, the image, the TLS certificate and the other files of the pgdata volume.

It refuses to run unless you type the target database's name at the terminal, and it
runs as one transaction: a dump that fails part way leaves the database unchanged.

Ordering rule: restore the backup taken before an upgrade, then deploy the image built
from the same commit as that backup.

Exit status: 0 the database was replaced, 1 it was refused or failed and nothing
changed, 2 the usage was refused.
EOF
}

usage_error() {
  usage >&2
  log "error: $*"
  exit 2
}

require_commands() {
  require_command stat
  require_command mktemp
  require_command sha256sum
}

now_ms() { date +%s%N | cut -c1-13; }  # epoch milliseconds

# Owned by the exit trap, so it outlives main.
Scratch=""
cleanup() {
  local status=$?
  trap - EXIT INT TERM
  if [[ -n ${Scratch} && -e ${Scratch} ]]; then
    rm -rf -- "${Scratch}" || log "warning: could not remove ${Scratch}"
  fi
  exit "${status}"
}

# The warning an operator reads before typing anything, and the record of the act
# afterwards. It names the database, not a path and not a DSN.
warn_destructive() {
  log "DESTRUCTIVE: this replaces the data of database ${DB_TARGET_DATABASE} in ${DB_CONTAINER_DESCRIPTION}"
  log "every row stored there now is discarded, and every row written after the dump was taken is lost; nothing is merged"
  log "restore the backup taken BEFORE an upgrade, then deploy the image built from the same commit as that backup: this deployment refuses an older image against a newer schema"
  log "the dump does not carry the database roles, the image or the TLS certificate"
}

# The confirmation is read from the terminal, never from standard input: a pipeline
# can carry a dump, so anything that can feed this command's stdin must not be able to
# answer this question.
confirm_replacement() {
  local database=$1 answer="" tty_fd
  # Opened read-write: the same descriptor asks the question and reads the answer.
  if ! { exec {tty_fd}<>/dev/tty; } 2>/dev/null; then
    die "there is no terminal to confirm on, and a command that replaces the data of ${database} never runs unattended"
  fi
  printf '%s: type the database name (%s) to replace its data; anything else aborts: ' \
    "${TOOL}" "${database}" >&"${tty_fd}" || true
  IFS= read -r answer <&"${tty_fd}" || answer=""
  exec {tty_fd}<&-
  [[ ${answer} == "${database}" ]] ||
    die "restore refused: the confirmation did not name ${database}, and nothing was written"
}

main() {
  local input="" database="" manifest="" listing entries size sha256="" digest
  local started finished duration

  while (($# > 0)); do
    case $1 in
      --input)
        (($# >= 2)) || usage_error "--input needs a file"
        input=$2
        shift 2
        ;;
      --database)
        (($# >= 2)) || usage_error "--database needs a name"
        database=$2
        shift 2
        ;;
      --manifest)
        (($# >= 2)) || usage_error "--manifest needs a path"
        manifest=$2
        shift 2
        ;;
      --sha256)
        (($# >= 2)) || usage_error "--sha256 needs a digest"
        sha256=$2
        shift 2
        ;;
      -h | --help)
        usage
        exit 0
        ;;
      *)
        usage_error "unknown argument: $1"
        ;;
    esac
  done

  [[ -n ${input} ]] || usage_error "--input is required: this command never guesses which backup to restore"
  [[ -e ${input} ]] || die "the dump does not exist: ${input}"
  [[ -f ${input} && ! -L ${input} ]] ||
    die "the dump is not a regular file: ${input}"
  [[ -r ${input} ]] || die "the dump is not readable: ${input}"
  require_commands
  if [[ -n ${sha256} ]]; then
    [[ ${sha256} =~ ^[a-f0-9]{64}$ ]] ||
      usage_error "--sha256 must be a lowercase SHA-256 hexadecimal digest"
  fi
  size=$(stat -c '%s' -- "${input}")
  ((size > 0)) || die "the dump is empty, so it is not a backup: ${input}"

  db_target_init "${manifest}" "${database}"

  # A restore under a live server would replace the tables the process is reading and
  # writing. The dump is a whole database; the service is stopped for it and started
  # again afterwards.
  if db_service_running app; then
    die "the app service of this compose project is running; stop it first with 'docker compose stop app' and start it again after the restore"
  fi
  db_require_database "${DB_TARGET_DATABASE}"

  Scratch=$(mktemp -d "${TMPDIR:-/tmp}/luson-restore.XXXXXX")
  trap cleanup EXIT INT TERM

  # First refusal, when the operator recorded a digest: the file is the file. A dump
  # damaged on disk after it was written can still decode — the archive carries no
  # checksum of its own — so this is the only check that notices it.
  if [[ -n ${sha256} ]]; then
    digest=$(sha256sum -- "${input}" | cut -d' ' -f1) ||
      die "could not read ${input} to verify its SHA-256, so nothing was restored"
    [[ ${digest} == "${sha256}" ]] ||
      die "${input} does not have the SHA-256 it was given (${digest}), so it is not the file that was backed up and nothing was restored"
  fi

  # Second refusal: the file is read as an archive before a single statement reaches
  # the database. Nothing has been written yet at this point.
  listing="${Scratch}/archive-contents"
  if ! db_list_archive "${input}" >"${listing}"; then
    die "${input} is not a complete custom-format archive (a truncated file, a plain-SQL dump or another format), so nothing was restored and ${DB_TARGET_DATABASE} is unchanged"
  fi
  entries=$(grep -c '^[0-9]' "${listing}" || true)
  ((entries > 0)) ||
    die "${input} carries no archive entries, so nothing was restored and ${DB_TARGET_DATABASE} is unchanged"

  warn_destructive
  confirm_replacement "${DB_TARGET_DATABASE}"

  log "restoring ${input} (${size} bytes, ${entries} archive entries) into ${DB_TARGET_DATABASE}"
  started=$(now_ms)
  if ! db_run_stream pg_restore --no-password --username "${DB_ROLE}" \
    --dbname "${DB_TARGET_DATABASE}" --clean --if-exists --single-transaction \
    --exit-on-error <"${input}"; then
    die "the restore failed inside one transaction and was rolled back: database ${DB_TARGET_DATABASE} still holds the data it held before this command"
  fi
  finished=$(now_ms)
  duration=$((finished - started))

  log "restored ${DB_TARGET_DATABASE} in ${duration} ms"
  log "the schema is the dump's version: deploy the image built from the same commit. A newer image applies what follows it; an older one refuses to start"
  log "operator sessions are the ones the dump carried; sign in again after starting the service"
  log "start the service again: docker compose up -d app"
}

main "$@"
