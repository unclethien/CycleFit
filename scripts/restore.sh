#!/usr/bin/env bash
#
# Restore CycleFit from a backup (docs/BACKUP_RESTORE.md).
#
#   ./scripts/restore.sh <database.dump> [media.tar.gz]
#
# DESTRUCTIVE: pg_restore runs with --clean --if-exists, which drops existing
# objects before recreating them. Safe against an empty database, destructive
# against one holding unrelated data — hence the confirmation gate below.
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

existing_tables="$(docker compose exec -T postgres psql -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" -tAc \
  "SELECT count(*) FROM information_schema.tables WHERE table_schema='public';" </dev/null | tr -d '[:space:]')"

if [[ "${existing_tables}" != "0" ]]; then
  echo
  echo "WARNING: '${POSTGRES_DB}' already contains ${existing_tables} table(s)."
  echo "Restoring will DROP and replace them. This cannot be undone."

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

echo "Restoring database from ${dump_path} …"
docker compose exec -T postgres pg_restore \
  -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" --clean --if-exists \
  < "${dump_path}"

if [[ -n "${media_path}" ]]; then
  if [[ ! -f "${media_path}" ]]; then
    echo "ERROR: no such media archive: ${media_path}" >&2
    exit 1
  fi

  echo "Restoring media from ${media_path} …"
  if [[ -n "${CYCLEFIT_MEDIA_PATH:-}" && -d "${CYCLEFIT_MEDIA_PATH}" ]]; then
    tar -C "${CYCLEFIT_MEDIA_PATH}" -xzf "${media_path}"
  else
    docker compose up -d web
    docker compose exec -T web tar -C /app/data/media -xzf - < "${media_path}"
  fi
fi

echo "Starting the full stack…"
docker compose up -d

# The dump captures the schema as of its own moment; migrations authored since
# then still need applying.
echo "Applying any migrations newer than the dump…"
docker compose run --rm web pnpm db:migrate

echo
echo "Restore complete. Verify before trusting it:"
echo "  curl -f http://localhost:\${CYCLEFIT_PORT:-3000}/api/health"
echo "  docker compose logs --tail=50 web"
