#!/usr/bin/env bash
#
# Back up the CycleFit database and media (docs/BACKUP_RESTORE.md).
#
# Run this before EVERY migration against real data — a bad migration is far
# cheaper to undo from a same-day dump than from last night's cron backup.
#
#   ./scripts/backup.sh
#
# Reads .env for POSTGRES_* and CYCLEFIT_*_PATH. Writes timestamped files into
# CYCLEFIT_BACKUP_PATH (default ./backups).
#
# Fails loud: any failing step aborts with a non-zero exit rather than leaving
# a silent partial backup that looks like a good one.
set -euo pipefail

# A dump is every user's data, and the media archive is their uploads. Files
# this script creates (including the shell-redirected ones below) are readable
# by the operator alone, whatever the login shell's default umask is.
umask 077

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${repo_root}"

if [[ -f .env ]]; then
  # shellcheck disable=SC1091
  set -a && source .env && set +a
fi

: "${POSTGRES_USER:?POSTGRES_USER is not set (check .env)}"
: "${POSTGRES_DB:?POSTGRES_DB is not set (check .env)}"

backup_dir="${CYCLEFIT_BACKUP_PATH:-${repo_root}/backups}"
timestamp="$(date +%Y%m%dT%H%M%S)"

mkdir -p "${backup_dir}"

db_out="${backup_dir}/cyclefit-${timestamp}.dump"
media_out="${backup_dir}/media-${timestamp}.tar.gz"

echo "Backing up database → ${db_out}"
# -Fc (custom format): compressed, supports selective/parallel restore, and is
# what `pg_restore` can read back for verification. Plain SQL cannot.
# -T disables the pseudo-tty; without it the redirected dump can be corrupted
# by terminal control bytes.
docker compose exec -T postgres pg_dump \
  -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" -Fc \
  > "${db_out}"

# Verify the dump is readable rather than trusting that pg_dump exited 0 — a
# backup nobody has ever read back is an unverified backup. Decode the whole
# archive: `--list` reads only the table of contents and passes a truncated
# dump.
if ! docker compose exec -T postgres pg_restore --file=/dev/null < "${db_out}" > /dev/null; then
  echo "ERROR: dump at ${db_out} is not readable by pg_restore." >&2
  exit 1
fi
echo "  verified readable by pg_restore"

media_path="${CYCLEFIT_MEDIA_PATH:-}"
if [[ -n "${media_path}" && -d "${media_path}" ]]; then
  echo "Backing up media → ${media_out}"
  tar -C "${media_path}" -czf "${media_out}" .
else
  # Media lives in a Docker-managed volume rather than a bind mount; read it
  # out through the container, which can see the volume.
  echo "Backing up media from the web container → ${media_out}"
  docker compose exec -T web tar -C /app/data/media -czf - . > "${media_out}"
fi

# Dumps and archives written before the umask above were created with the
# shell's default (typically world-readable). Tighten them in place. Best
# effort by design: the backup above is already complete and verified, so a file
# this account does not own must warn rather than fail the run.
if ! find "${backup_dir}" -maxdepth 1 -type f \
  \( -name 'cyclefit-*.dump' -o -name 'media-*.tar.gz' \) \
  -exec chmod 600 {} +; then
  echo "WARNING: could not restrict permissions on some older backups in ${backup_dir}." >&2
fi

echo
echo "Backup complete:"
ls -lh "${db_out}" "${media_out}"
echo
echo "Reminder: .env holds AUTH_SECRET, POSTGRES_PASSWORD and AI_GATEWAY_API_KEY."
echo "Store it encrypted and separately — never alongside these files."
