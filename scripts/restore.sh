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
# dropped, so a bad restore can be put back.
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

echo "Starting postgres…"
docker compose up -d postgres

# Wait for readiness — restoring into a database still starting up fails
# halfway and leaves a mess that looks like a bad dump.
# `docker compose exec` reads stdin even with -T, so every call that needs no
# input gets </dev/null. Without that, the first one drains this script's stdin
# and the confirmation prompt below hits EOF.
echo -n "Waiting for postgres to accept connections"
for _ in $(seq 1 30); do
  if docker compose exec -T postgres pg_isready -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" >/dev/null 2>&1 </dev/null; then
    echo " — ready."
    break
  fi
  echo -n "."
  sleep 2
done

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
# after confirmation and before the first destructive database statement.
echo "Stopping application writers…"
docker compose stop web

# The schema reset below is the point of no return. When there is data to lose,
# keep a verified copy of it first. Written under umask 077 (it holds every
# user's data) next to the regular backups.
safety_dump=""
if [[ "${existing_tables}" != "0" ]]; then
  backup_dir="${CYCLEFIT_BACKUP_PATH:-${repo_root}/backups}"
  safety_dump="${backup_dir}/cyclefit-pre-restore-$(date +%Y%m%dT%H%M%S).dump"

  echo "Writing a safety copy of the current database → ${safety_dump}"
  # Nothing has been changed yet, so every failure here puts web back and stops.
  if ! mkdir -p "${backup_dir}" \
    || ! ( umask 077; docker compose exec -T postgres pg_dump \
      -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" -Fc \
      < /dev/null > "${safety_dump}" ); then
    rm -f "${safety_dump}"
    echo "ERROR: could not write a safety copy of the current database. Nothing was changed." >&2
    docker compose start web < /dev/null || true
    exit 1
  fi

  if ! docker compose exec -T postgres pg_restore --file=/dev/null < "${safety_dump}" > /dev/null; then
    rm -f "${safety_dump}"
    echo "ERROR: the safety copy of the current database is not readable by pg_restore. Nothing was changed." >&2
    docker compose start web < /dev/null || true
    exit 1
  fi
  echo "  verified readable by pg_restore"
fi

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

# From here the old data is gone. Any failure below must say how to get it back
# rather than leave a stopped, half-restored instance with no explanation.
on_restore_failure() {
  local status=$?
  trap - ERR
  echo >&2
  echo "ERROR: restore failed after the application schemas were replaced (exit ${status})." >&2
  echo "The web service is stopped and the database is incomplete." >&2
  if [[ -n "${safety_dump}" ]]; then
    echo "The previous database was saved to: ${safety_dump}" >&2
    echo "Put it back with:" >&2
    echo "  CYCLEFIT_RESTORE_YES=1 ./scripts/restore.sh \"${safety_dump}\"" >&2
  else
    echo "The database was empty before this restore, so there is nothing to put back." >&2
    echo "Fix the cause and run the restore again." >&2
  fi
  exit "${status}"
}
trap on_restore_failure ERR

echo "Restoring database from ${dump_path} …"
docker compose exec -T postgres pg_restore \
  -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" \
  < "${dump_path}"

# The dump captures the schema as of its own moment. Apply every newer
# migration while the long-running web service is still stopped, so no older
# writer can observe an expand/contract rollout halfway through.
echo "Applying any migrations newer than the dump…"
docker compose run --rm web pnpm db:migrate

# A dump taken before the assisted-exercises migration needs its least-assistance
# records written after that migration has committed; the migration cannot write
# them itself (docs/TRUENAS_DEPLOYMENT.md). The script is idempotent and inserts
# only where a record is missing, so on a newer dump it changes nothing. Single
# quotes: the container's own environment supplies the user and database names.
echo "Repairing assisted-exercise records…"
docker compose exec -T postgres sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
  < scripts/repair-assisted-records.sql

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

trap - ERR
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
