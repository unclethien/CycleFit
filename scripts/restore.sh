#!/usr/bin/env bash
#
# Restore CycleFit from a backup (docs/BACKUP_RESTORE.md).
#
#   ./scripts/restore.sh <database.dump> [media.tar.gz]
#
# DESTRUCTIVE: the application schemas are replaced before the archive is
# restored. Safe against an empty database, destructive against one holding
# unrelated data — hence the confirmation gate below. When the database is not
# empty, a safety dump of it is written (and read back) before anything is
# dropped, so a bad restore can be put back. Run it under tmux or screen on a
# remote host: a dropped shell mid-restore interrupts it.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${repo_root}"

dump_path="${1:-}"
media_path="${2:-}"

if [[ -z "${dump_path}" ]]; then
  echo "Usage: ./scripts/restore.sh <database.dump> [media.tar.gz]" >&2
  exit 1
fi

if [[ ! -f "${dump_path}" ]]; then
  echo "ERROR: no such dump: ${dump_path}" >&2
  exit 1
fi

# A put-back restores one of this script's own safety copies. If it fails, the
# dump being put back is still the good one; the copy taken of the half-restored
# database in between is not.
source_is_safety_copy=0
if [[ "$(basename "${dump_path}")" == cyclefit-pre-restore-*.dump ]]; then
  source_is_safety_copy=1
fi

# Validate every caller-supplied file before the database is touched. A typo in
# the optional media path must not be discovered after a successful DB restore,
# leaving the instance half-restored and stopped.
if [[ -n "${media_path}" ]]; then
  if [[ ! -f "${media_path}" ]]; then
    echo "ERROR: no such media archive: ${media_path}" >&2
    exit 1
  fi

  if ! tar -tzf "${media_path}" > /dev/null; then
    echo "ERROR: media archive is not a readable gzip-compressed tar file: ${media_path}" >&2
    exit 1
  fi
fi

if [[ -f .env ]]; then
  # shellcheck disable=SC1091
  set -a && source .env && set +a
fi

: "${POSTGRES_USER:?POSTGRES_USER is not set (check .env)}"
: "${POSTGRES_DB:?POSTGRES_DB is not set (check .env)}"

# The lock scripts/backup.sh takes: the nightly backup never dumps a database
# this script is halfway through replacing. flock is util-linux; without it (a
# Mac), runs are not serialized.
lock_dir="${CYCLEFIT_LOCK_DIR:-${HOME:-/tmp}/.local/state/cyclefit}"
if command -v flock > /dev/null && mkdir -p "${lock_dir}"; then
  exec 8> "${lock_dir}/backup.lock"
  if ! flock -w 900 8; then
    echo "ERROR: a backup is still running after 15 minutes; restore not started." >&2
    exit 1
  fi
fi

echo "Starting postgres…"
docker compose up -d postgres

# Wait for readiness — restoring into a database still starting up fails
# halfway and leaves a mess that looks like a bad dump.
# `docker compose exec` reads stdin even with -T, so every call that needs no
# input gets </dev/null. Without that, the first one drains this script's stdin
# and the confirmation prompt below hits EOF.
# Running out of attempts stops the restore here, before anything has changed,
# rather than going on to fail at a confusing later step.
echo -n "Waiting for postgres to accept connections"
postgres_ready=0
for _ in $(seq 1 30); do
  if docker compose exec -T postgres pg_isready -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" >/dev/null 2>&1 </dev/null; then
    echo " — ready."
    postgres_ready=1
    break
  fi
  echo -n "."
  sleep 2
done
if [[ "${postgres_ready}" != "1" ]]; then
  echo
  echo "ERROR: postgres did not accept connections within 60 seconds. Nothing was changed." >&2
  echo "Check it with: docker compose logs --tail=50 postgres" >&2
  exit 1
fi

# A corrupt or wrong-format dump must fail before the schema reset below. Run
# the check inside the pinned Postgres container so inspection uses the same
# pg_restore major as the actual restore. `--list` is not enough: it reads only
# the archive's table of contents, so a truncated dump passes it. Decoding the
# whole archive to /dev/null reads every data block and fails on truncation.
if ! docker compose exec -T postgres pg_restore --file=/dev/null < "${dump_path}" > /dev/null; then
  echo "ERROR: database dump is not readable by pg_restore: ${dump_path}" >&2
  exit 1
fi

existing_tables="$(docker compose exec -T postgres psql -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" -tAc \
  "SELECT count(*) FROM information_schema.tables WHERE table_schema IN ('public', 'drizzle');" </dev/null | tr -d '[:space:]')"

if [[ "${existing_tables}" != "0" ]]; then
  echo
  echo "WARNING: '${POSTGRES_DB}' already contains ${existing_tables} table(s)."
  echo "Restoring will DROP and replace them. A safety copy of the current database"
  echo "is written first, and the restore stops if that copy cannot be read back."

  if [[ "${CYCLEFIT_RESTORE_YES:-}" == "1" ]]; then
    # Escape hatch for scripted disaster recovery and restore drills, where
    # there is no human at a terminal to type the name.
    echo "CYCLEFIT_RESTORE_YES=1 — proceeding without a prompt."
  else
    confirmation=""
    # Prefer the terminal, so a redirected stdin (a drill, a cron job) cannot
    # be mistaken for someone confirming.
    if [[ -r /dev/tty ]]; then
      read -r -p "Type the database name (${POSTGRES_DB}) to continue: " confirmation < /dev/tty || true
    else
      read -r -p "Type the database name (${POSTGRES_DB}) to continue: " confirmation || true
    fi

    if [[ "${confirmation}" != "${POSTGRES_DB}" ]]; then
      echo "Aborted — nothing was changed."
      exit 1
    fi
  fi
fi

# Leave a declined restore running normally, but drain every application writer
# after confirmation and before the first destructive database statement. Note
# whether web was running: in a put-back run it is already stopped on a
# half-restored database, and a failure here must not start it.
web_was_running=0
running_services="$(docker compose ps --status running --services < /dev/null || true)"
if grep -qx web <<< "${running_services}"; then
  web_was_running=1
fi

echo "Stopping application writers…"
docker compose stop web

# Every failure before the schema reset leaves the database as it was. Put web
# back only if it was running, say what is unchanged, and stop.
abort_before_change() {
  rm -f "${safety_dump}"
  echo "ERROR: $1 Nothing was changed." >&2
  if [[ "${source_is_safety_copy}" == "1" ]]; then
    echo "The dump you were putting back is unchanged: ${dump_path}. Fix the cause and run the same command again." >&2
  fi
  if [[ "${web_was_running}" == "1" ]]; then
    docker compose start web < /dev/null || true
  else
    echo "The web service was not running before this attempt and stays stopped." >&2
  fi
  exit 1
}

# The schema reset below is the point of no return. When there is data to lose,
# keep a verified copy of it first. Written under umask 077 (it holds every
# user's data) next to the regular backups, then chmod 600 in case the file
# already existed or a default ACL overrides the umask.
safety_dump=""
if [[ "${existing_tables}" != "0" ]]; then
  backup_dir="${CYCLEFIT_BACKUP_PATH:-${repo_root}/backups}"
  safety_dump="${backup_dir}/cyclefit-pre-restore-$(date +%Y%m%dT%H%M%S).dump"

  echo "Writing a safety copy of the current database → ${safety_dump}"
  if ! mkdir -p "${backup_dir}" \
    || ! ( umask 077; docker compose exec -T postgres pg_dump \
      -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" -Fc \
      < /dev/null > "${safety_dump}" ) \
    || ! chmod 600 "${safety_dump}"; then
    abort_before_change "could not write a safety copy of the current database."
  fi

  if ! docker compose exec -T postgres pg_restore --file=/dev/null < "${safety_dump}" > /dev/null; then
    abort_before_change "the safety copy of the current database is not readable by pg_restore."
  fi
  echo "  verified readable by pg_restore"
fi

# From the schema reset on, the old data may be gone. Any exit before the data
# steps finish (a failing command under `set -e`, or INT/HUP/TERM from Ctrl-C or
# a dropped shell) must say how to get it back rather than leave a stopped,
# half-restored instance with no explanation. The signal traps turn a signal
# into a normal exit so the EXIT trap is the single place that reports.
step="drop"
restore_done=0
on_exit() {
  local status=$?
  trap - EXIT INT HUP TERM
  if [[ "${restore_done}" == "1" ]]; then
    exit "${status}"
  fi

  local rollback_lead="Put it back with:"
  echo >&2
  echo "ERROR: the restore stopped during the '${step}' step (exit ${status}); the application schemas may have been replaced." >&2
  echo "The web service is stopped." >&2
  case "${step}" in
    repair | media)
      echo "The dump was loaded and migrated; only the ${step} step did not finish. Fix the cause and finish that step (docs/BACKUP_RESTORE.md) before rolling anything back, then run: docker compose up -d" >&2
      rollback_lead="To roll back to the previous database instead, put it back with:"
      ;;
    *)
      echo "The database is incomplete." >&2
      ;;
  esac

  if [[ -z "${safety_dump}" ]]; then
    echo "The database was empty before this restore, so there is nothing to put back." >&2
    if [[ "${step}" != "repair" && "${step}" != "media" ]]; then
      echo "Fix the cause and run the restore again." >&2
    fi
  elif [[ "${source_is_safety_copy}" == "1" ]]; then
    echo "The dump you were putting back is unchanged: ${dump_path}. Fix the cause and run the same command again:" >&2
    echo "  CYCLEFIT_RESTORE_YES=1 ${repo_root}/scripts/restore.sh \"${dump_path}\"" >&2
    echo "A copy of the state before this attempt was saved to: ${safety_dump}" >&2
  else
    echo "The previous database was saved to: ${safety_dump}" >&2
    echo "${rollback_lead}" >&2
    echo "  CYCLEFIT_RESTORE_YES=1 ${repo_root}/scripts/restore.sh \"${safety_dump}\"" >&2
  fi
  exit "${status}"
}
trap on_exit EXIT
trap 'exit 130' INT
trap 'exit 129' HUP
trap 'exit 143' TERM

# `pg_restore --clean` only drops objects named in the archive. When an older
# dump is restored after a newer migration, newer tables/types are absent from
# the archive and survive, then collide when db:migrate replays that migration.
# Reset both application-owned schemas first so the archive is restored into an
# exact empty target. The confirmation above remains the destructive gate.
echo "Resetting application schemas…"
docker compose exec -T postgres psql \
  -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" -v ON_ERROR_STOP=1 \
  -c 'DROP SCHEMA IF EXISTS drizzle CASCADE; DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;' \
  < /dev/null

step="restore"
echo "Restoring database from ${dump_path} …"
# The archive names the role that owned each object where it was taken. A new
# server, or one set up with a different POSTGRES_USER, has no such role, and
# every ALTER ... OWNER fails the restore. The app uses one role for everything,
# so restoring as that role and skipping ownership and grants loses nothing.
docker compose exec -T postgres pg_restore \
  -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" --no-owner --no-privileges \
  < "${dump_path}"

# The dump captures the schema as of its own moment. Apply every newer
# migration while the long-running web service is still stopped, so no older
# writer can observe an expand/contract rollout halfway through.
step="migrate"
echo "Applying any migrations newer than the dump…"
docker compose run --rm web pnpm db:migrate

# A dump taken before the assisted-exercises migration needs its least-assistance
# records written after that migration has committed; the migration cannot write
# them itself (docs/TRUENAS_DEPLOYMENT.md). The script is idempotent and inserts
# only where a record is missing, so on a newer dump it changes nothing. No -1:
# the script holds its own transaction.
step="repair"
echo "Repairing assisted-exercise records…"
docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" \
  < scripts/repair-assisted-records.sql

step="media"
if [[ -n "${media_path}" ]]; then
  echo "Restoring media from ${media_path} …"
  if [[ -n "${CYCLEFIT_MEDIA_PATH:-}" && -d "${CYCLEFIT_MEDIA_PATH}" ]]; then
    tar -C "${CYCLEFIT_MEDIA_PATH}" -xzf "${media_path}"
  else
    # A one-off container mounts the same named media volume without starting
    # the application writer before migrations are complete.
    docker compose run --rm --no-deps web \
      tar -C /app/data/media -xzf - < "${media_path}"
  fi
fi

# The data steps are done. A failure to start the stack needs no put-back.
restore_done=1
trap - EXIT INT HUP TERM
echo "Starting the full stack…"
docker compose up -d

echo
echo "Restore complete."
if [[ -n "${safety_dump}" ]]; then
  echo "Safety copy of the previous database: ${safety_dump}"
fi
echo "Verify before trusting it:"
echo "  curl -f http://localhost:\${CYCLEFIT_PORT:-3000}/api/health"
echo "  docker compose logs --tail=50 web"
