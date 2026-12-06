#!/usr/bin/env bash
# The documented backup of a deployment database (odd/tasks/produccion.md, S8).
#
# One `pg_dump --format=custom` of one database of the running deployment, written to
# the directory the operator names, named after the database and the UTC time, mode
# 0600, never replacing an existing file, and read back as a complete archive before
# it is kept. That is the whole reason this command exists: the migration ledger is
# sealed by checksum and a downgrade is refused, so the file this writes is the only
# way back from an upgrade.
#
# Three facts about the file, stated where the command is:
#   * it holds the whole business dataset of the deployment in clear text;
#   * it is one database, not the cluster: roles, their passwords, the image, the TLS
#     certificate and every other file of the `pgdata` volume are not in it;
#   * nothing here deletes or rotates anything. Keeping and copying it is the
#     operator's policy (README.md, "Backup and restore").
#
# It connects through the PostgreSQL client tools inside the container that already
# holds the connection, so no DSN, password or role reaches a command line, an
# environment variable or the terminal. `pg_dump` takes a consistent snapshot, so the
# service can keep serving while this runs.
#
# Commands:
#   scripts/backup-database.sh --output <directory> [--database <name>] [--manifest <path>]
#
# `--manifest` targets an active test fixture instead of the compose deployment; the
# round-trip test uses it and an operator does not.
set -euo pipefail

readonly TOOL=backup-database
readonly STAMP_FORMAT='%Y%m%dT%H%M%SZ'

log() { printf '%s: %s\n' "${TOOL}" "$*" >&2; }
die() {
  log "error: $*"
  exit 1
}

# shellcheck source=lib/database-target.sh
source "$(dirname -- "${BASH_SOURCE[0]}")/lib/database-target.sh"

usage() {
  cat <<'EOF'
usage: scripts/backup-database.sh --output <directory> [options]

Writes one custom-format dump of a deployment database to
<directory>/<database>-<UTC timestamp>.dump.

  --output <directory>   an existing directory, outside this repository, that the
                         backup is written into. Nothing is written anywhere else
  --database <name>      the database to dump; defaults to the deployment's own
  --manifest <path>      act on the active test fixture this manifest describes
                         instead of the compose deployment (used by
                         scripts/backup-restore-roundtrip.sh)
  -h, --help             this text

The file holds the whole business dataset in clear text and is created mode 0600.
An existing file is never replaced. The command prints the path it wrote and its
SHA-256: the path on standard output, the digest and everything else on standard
error. Record that digest next to the file: scripts/restore-database.sh --sha256
verifies it before it touches a database, which is the only way to notice a file
that was damaged on disk after it was written.

Exit status: 0 the backup was written and read back whole, 1 it was refused or failed
and nothing was kept, 2 the usage was refused.

It does not cover: database roles and their passwords, the image, the TLS
certificate, the other contents of the pgdata volume, or this repository's
configuration. It does not delete old backups.
EOF
}

usage_error() {
  usage >&2
  log "error: $*"
  exit 2
}

require_commands() {
  require_command date
  require_command stat
  require_command mktemp
  require_command sha256sum
}

now_ms() { date +%s%N | cut -c1-13; }  # epoch milliseconds

# Owned by the exit trap, so it outlives main: a partial file this command created is
# removed on every path, and main returning is not an exception.
Partial=""
Scratch=""
cleanup() {
  local status=$?
  trap - EXIT INT TERM
  if [[ -n ${Partial} && -e ${Partial} ]]; then
    rm -f -- "${Partial}" ||
      log "warning: could not remove the partial file ${Partial}; it is not a backup"
  fi
  if [[ -n ${Scratch} && -e ${Scratch} ]]; then
    rm -rf -- "${Scratch}" || log "warning: could not remove ${Scratch}"
  fi
  exit "${status}"
}

# The dump must never land in the repository. It is not a build input, it holds every
# business row in clear text, and a path inside the worktree is one `git add` away
# from being committed.
refuse_inside_repository() {
  local directory=$1 root
  root=$(git rev-parse --show-toplevel 2>/dev/null) || root=""
  [[ -n ${root} ]] || return 0
  root=$(cd -- "${root}" && pwd -P)
  case ${directory} in
    "${root}" | "${root}"/*)
      die "the output directory is inside this repository (${root}); write the backup outside it, the file holds the whole dataset in clear text"
      ;;
  esac
}

main() {
  local output="" database="" manifest="" directory file listing digest
  local stamp entries size started finished duration

  while (($# > 0)); do
    case $1 in
      --output)
        (($# >= 2)) || usage_error "--output needs a directory"
        output=$2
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
      -h | --help)
        usage
        exit 0
        ;;
      *)
        usage_error "unknown argument: $1"
        ;;
    esac
  done

  [[ -n ${output} ]] ||
    usage_error "--output is required: the backup is written where the operator says, never into a default path"
  [[ -d ${output} ]] ||
    die "the output directory does not exist: ${output}. Create it yourself (mode 0700, outside this repository) so a typo cannot make a tree of dumps"
  require_commands

  directory=$(cd -- "${output}" && pwd -P) || die "cannot resolve the output directory: ${output}"
  refuse_inside_repository "${directory}"

  db_target_init "${manifest}" "${database}"
  db_require_database "${DB_TARGET_DATABASE}"

  Scratch=$(mktemp -d "${TMPDIR:-/tmp}/luson-backup.XXXXXX")
  listing="${Scratch}/archive-contents"
  trap cleanup EXIT INT TERM

  stamp=$(date -u +"${STAMP_FORMAT}")
  file="${directory}/${DB_TARGET_DATABASE}-${stamp}.dump"
  Partial="${file}.partial"
  if [[ -e ${file} ]]; then
    die "refusing to overwrite the existing file ${file}; take this backup into another directory or wait for the next second"
  fi
  # noclobber, so a name that appears between the check above and this line is never
  # truncated: the file is either new or nothing is written.
  (set -o noclobber && : >"${Partial}") 2>/dev/null ||
    die "refusing to overwrite the existing file ${Partial}"
  chmod 600 -- "${Partial}" || die "cannot set mode 0600 on ${Partial}"

  log "dumping database ${DB_TARGET_DATABASE} from ${DB_CONTAINER_DESCRIPTION}"
  log "the file this writes holds the whole business dataset in clear text; treat it as the data itself"
  started=$(now_ms)
  if ! db_run pg_dump --no-password --format=custom \
    --username "${DB_ROLE}" --dbname "${DB_TARGET_DATABASE}" >"${Partial}"; then
    die "pg_dump failed, so no backup was written (the partial file is removed)"
  fi
  finished=$(now_ms)
  duration=$((finished - started))

  size=$(stat -c '%s' -- "${Partial}")
  ((size > 0)) ||
    die "the dump is empty, so no backup was written (the partial file is removed)"

  # A dump nobody read back is a hope. The archive is read as the restore command
  # reads it, before the file is given its final name.
  if ! db_list_archive "${Partial}" >"${listing}"; then
    die "the dump just written cannot be read back as a complete custom-format archive, so it was not kept and is not a backup"
  fi
  entries=$(grep -c '^[0-9]' "${listing}" || true)
  ((entries > 0)) ||
    die "the dump just written carries no archive entries, so it was not kept and is not a backup"
  # The archive states its own format and the database it came from, and both are
  # read back from the file instead of assumed: a custom-format archive is what
  # restores whole, and a file that names another database is not this backup.
  grep -qE '^; +Format: CUSTOM$' "${listing}" ||
    die "the dump just written is not a custom-format archive, so it was not kept"
  grep -qE "^; +dbname: ${DB_TARGET_DATABASE}\$" "${listing}" ||
    die "the dump just written declares another database than ${DB_TARGET_DATABASE}, so it was not kept"

  chmod 600 -- "${Partial}"
  mv --no-clobber -- "${Partial}" "${file}" ||
    die "could not move the finished dump to ${file} (the partial file is removed)"
  if [[ ! -e ${file} || -e ${Partial} ]]; then
    die "the file ${file} appeared while the dump was being written; refusing to replace it"
  fi
  Partial=""
  [[ $(stat -c '%a' -- "${file}") == 600 ]] ||
    die "the finished backup ${file} is not mode 0600"

  digest=$(sha256sum -- "${file}" | cut -d' ' -f1)
  [[ ${digest} =~ ^[a-f0-9]{64}$ ]] ||
    die "could not read back the SHA-256 of ${file}, so this backup cannot be verified later"

  log "wrote ${file}"
  log "${size} bytes, ${entries} archive entries, backup ${duration} ms"
  log "sha256 ${digest}"
  log "nothing was deleted: keeping, copying and rotating this file is the operator's policy"
  printf '%s\n' "${file}"
}

main "$@"
