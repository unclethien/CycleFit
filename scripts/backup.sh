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

# Each file is written under a .partial name and takes its real name only once
# it is complete (the dump only once it has been read back). A failed run then
# leaves nothing behind that a later prune or upload could take for a backup.
db_part="${db_out}.partial"
media_part="${media_out}.partial"
trap 'rm -f -- "${db_part}" "${media_part}"' EXIT

# One backup or restore at a time for this account: the nightly run, a deploy's
# manual backup and a restore never dump or replace the database at once. A
# second run waits up to 15 minutes. flock is util-linux; without it (a Mac),
# runs are not serialized.
lock_dir="${CYCLEFIT_LOCK_DIR:-${HOME:-/tmp}/.local/state/cyclefit}"
if command -v flock > /dev/null && mkdir -p "${lock_dir}"; then
  exec 8> "${lock_dir}/backup.lock"
  if ! flock -w 900 8; then
    echo "ERROR: another backup or restore is still running after 15 minutes." >&2
    exit 1
  fi
fi

echo "Backing up database → ${db_out}"
# -Fc (custom format): compressed, supports selective/parallel restore, and is
# what `pg_restore` can read back for verification. Plain SQL cannot.
# -T disables the pseudo-tty; without it the redirected dump can be corrupted
# by terminal control bytes.
docker compose exec -T postgres pg_dump \
  -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" -Fc \
  > "${db_part}"

# Verify the dump is readable rather than trusting that pg_dump exited 0 — a
# backup nobody has ever read back is an unverified backup. Decode the whole
# archive: `--list` reads only the table of contents and passes a truncated
# dump.
if ! docker compose exec -T postgres pg_restore --file=/dev/null < "${db_part}" > /dev/null; then
  echo "ERROR: dump at ${db_out} is not readable by pg_restore." >&2
  exit 1
fi
mv -- "${db_part}" "${db_out}"
echo "  verified readable by pg_restore"

media_path="${CYCLEFIT_MEDIA_PATH:-}"
if [[ -n "${media_path}" && ! -d "${media_path}" ]]; then
  # A configured bind mount that is not there (an unmounted dataset) must not
  # fall through to the volume path: Compose would create the missing directory
  # empty, and an empty archive would count as a good backup.
  echo "ERROR: CYCLEFIT_MEDIA_PATH is set but is not a directory; media was not backed up." >&2
  exit 1
fi
if [[ -n "${media_path}" ]]; then
  echo "Backing up media → ${media_out}"
  tar -C "${media_path}" -czf "${media_part}" .
else
  # Media lives in a Docker-managed volume rather than a bind mount. A one-off
  # container mounts the same volume, so this works whether web is running or
  # stopped, and starts nothing else (--no-deps). -T keeps a pseudo-tty from
  # corrupting the archive on stdout.
  echo "Backing up media from the media volume → ${media_out}"
  docker compose run --rm --no-deps -T web \
    tar -C /app/data/media -czf - . < /dev/null > "${media_part}"
fi
mv -- "${media_part}" "${media_out}"

# Dumps and archives written before the umask above were created with the
# shell's default (typically world-readable). Tighten them in place. Best
# effort by design: the backup above is already complete and verified, so a file
# this account does not own must warn rather than fail the run.
if ! find "${backup_dir}" -maxdepth 1 -type f \
  \( -name 'cyclefit-*.dump' -o -name 'media-*.tar.gz' \) \
  -exec chmod 600 {} +; then
  echo "WARNING: could not restrict permissions on some older backups in ${backup_dir}." >&2
fi

# The nightly run sends exactly these two files off the host, not whichever is
# newest by name, which could be another run's.
if [[ -n "${CYCLEFIT_BACKUP_RESULT:-}" ]]; then
  printf 'dump=%s\nmedia=%s\n' "${db_out}" "${media_out}" > "${CYCLEFIT_BACKUP_RESULT}"
fi

echo
echo "Backup complete:"
ls -lh "${db_out}" "${media_out}"
echo
echo "Reminder: .env holds AUTH_SECRET, POSTGRES_PASSWORD and AI_GATEWAY_API_KEY."
echo "Store it encrypted and separately — never alongside these files."
