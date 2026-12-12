#!/usr/bin/env bash
#
# The scheduled backup (docs/BACKUP_RESTORE.md "Nightly schedule").
#
#   ./scripts/backup-nightly.sh                     # what cron runs
#   ./scripts/backup-nightly.sh --init-offsite      # once: create the restic repository
#                                                   # and send every local file as a seed
#   ./scripts/backup-nightly.sh --check-offsite     # list snapshots, verify the repository
#   ./scripts/backup-nightly.sh --restore-offsite DIR   # latest nightly snapshot into DIR
#
# In order:
#   1. scripts/backup.sh: a verified dump and a media archive. If it fails,
#      nothing else runs.
#   2. The off-host copies: restic sends exactly those two files to the S3
#      repository in the off-host env file, then forgets old nightly snapshots;
#      then the same for the second repository when CYCLEFIT_OFFSITE2_ENV names
#      one. Each repository's result is recorded and the run carries on, so one
#      failing never stops the other from being tried.
#   3. Local pruning, only once that night's copy is in the first repository
#      and its seed is there: every file from the last 14 days stays, then the
#      newest of each month for 12 months. With no off-host env file, or when
#      the first copy fails, nothing local is deleted.
#   4. On the sweep weekday (default Sunday), whatever the copies did: the
#      ledger sweep, after the dump it would be restored from, then a restic
#      check of each repository that took that night's copy.
# The run exits non-zero if any of these failed.
#
# Every run, good or failed, rewrites ${CYCLEFIT_BACKUP_PATH}/.last-nightly
# with its status and the step it stopped at (the first that failed), and, when
# CYCLEFIT_HEARTBEAT_URL is set, pings that address, or the address with /fail
# appended when the run failed.
#
# Expected stages: with CYCLEFIT_HEARTBEAT_URL set, the first repository is
# expected, and with CYCLEFIT_OFFSITE2_ENV set, the second is. An expected
# repository with no env file is a failure, not a skip. With neither set, a
# missing first env file only means the backup stays on this host.
#
# The off-host env file is Docker env-file format (KEY=value, no quotes):
#   RESTIC_REPOSITORY=s3:https://host:port/bucket
#   RESTIC_PASSWORD=...
#   AWS_ACCESS_KEY_ID=...
#   AWS_SECRET_ACCESS_KEY=...
# A ca.pem beside it is used to verify a self-signed endpoint, so keep each
# repository's file in its own directory. The secrets reach restic through
# --env-file only, never as command arguments.
set -euo pipefail
umask 077

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${repo_root}"

# A repository named on the command line (a one-off run against the second
# repository) wins over one named in .env.
offsite_env_override="${CYCLEFIT_OFFSITE_ENV:-}"

if [[ -f .env ]]; then
  # shellcheck disable=SC1091
  set -a && source .env && set +a
fi

backup_dir="${CYCLEFIT_BACKUP_PATH:-${repo_root}/backups}"
offsite_env="${offsite_env_override:-${CYCLEFIT_OFFSITE_ENV:-${HOME}/.config/cyclefit/offsite.env}}"
offsite2_env="${CYCLEFIT_OFFSITE2_ENV:-}"
restic_image="${CYCLEFIT_RESTIC_IMAGE:-restic/restic:0.19.1}"
sweep_weekday="${CYCLEFIT_SWEEP_WEEKDAY:-7}"

# The heartbeat address is a secret: anyone holding it can report a good night.
# It is kept out of every argument list and log line, and is not exported to
# what this script runs (backup.sh reads .env again for itself).
heartbeat_url="${CYCLEFIT_HEARTBEAT_URL:-}"
export -n CYCLEFIT_HEARTBEAT_URL 2> /dev/null || true

# Local copies: every file from the last 14 days, then the newest of each month
# for 12 months. Off-host: restic keeps its own, longer history. Grouped by host
# and tag: each night's file names differ, so restic's default grouping (which
# includes paths) would make every snapshot its own group and the retention
# would never forget anything.
local_days=14
local_months=12
restic_keep=(--group-by host,tags --keep-daily 14 --keep-weekly 8 --keep-monthly 12)

log() {
  printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"
}

# Local time, as backup.sh names its files. GNU date on the VM, BSD date on a
# Mac: the same instant, formatted either way.
format_epoch() {
  date -d "@$1" "+$2" 2>/dev/null || date -r "$1" "+$2"
}

# Returns 0 when ${offsite_env} exists with every key, 1 when there is no file,
# and 2 (after saying which key) when the file is incomplete.
offsite_file_state() {
  [[ -f "${offsite_env}" ]] || return 1
  local key
  for key in RESTIC_REPOSITORY RESTIC_PASSWORD AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY; do
    if ! grep -q "^${key}=." "${offsite_env}"; then
      log "ERROR: ${offsite_env} has no ${key}."
      return 2
    fi
  done
}

require_offsite() {
  local state=0
  offsite_file_state || state=$?
  if [[ "${state}" -eq 1 ]]; then
    log "ERROR: no off-host env file at ${offsite_env}."
  fi
  [[ "${state}" -eq 0 ]] || exit 1
}

# Extra `docker run` arguments for one call, such as a restore target mount.
restic_extra=()

restic_run() {
  local cache="${HOME}/.cache/cyclefit-restic"
  mkdir -p "${cache}" || return 1
  local args=(
    run --rm
    --user "$(id -u):$(id -g)"
    --env-file "${offsite_env}"
    -e RESTIC_CACHE_DIR=/cache
    -e RESTIC_HOST=cyclefit-vm
    -v "${cache}:/cache"
    -v "${backup_dir}:/backups:ro"
  )
  local cacert
  cacert="$(dirname "${offsite_env}")/ca.pem"
  if [[ -f "${cacert}" ]]; then
    args+=(-v "${cacert}:/ca.pem:ro" -e RESTIC_CACERT=/ca.pem)
  fi
  docker "${args[@]}" ${restic_extra[@]+"${restic_extra[@]}"} "${restic_image}" "$@" < /dev/null
}

prune_local() {
  local prefix="$1" suffix="$2"
  local now cutoff this_month months month_cutoff
  now="$(date +%s)"
  cutoff="$(format_epoch $((now - local_days * 86400)) %Y%m%dT%H%M%S)"
  # The current month and the 11 before it: count months, not days.
  this_month="$(format_epoch "${now}" %Y%m)"
  months=$((10#${this_month:0:4} * 12 + 10#${this_month:4:2} - 1 - local_months))
  month_cutoff="$(printf '%04d%02d' $((months / 12)) $((months % 12 + 1)))"

  local seen=" " name stamp month removed=0
  # `<prefix>2*` leaves restore.sh's cyclefit-pre-restore-* safety copies and
  # any .partial file alone.
  while IFS= read -r name; do
    [[ -n "${name}" ]] || continue
    stamp="${name#"${prefix}"}"
    stamp="${stamp%"${suffix}"}"
    month="${stamp:0:6}"
    if [[ ! "${stamp}" < "${cutoff}" ]]; then
      seen+="${month} "
      continue
    fi
    if [[ "${seen}" != *" ${month} "* && "${month}" > "${month_cutoff}" ]]; then
      seen+="${month} "
      continue
    fi
    rm -f -- "${backup_dir:?}/${name}"
    removed=$((removed + 1))
  done < <(find "${backup_dir}" -maxdepth 1 -type f -name "${prefix}2*${suffix}" -exec basename {} \; | sort -r)
  log "pruned ${removed} local ${prefix}*${suffix}"
}

case "${1:-}" in
  --init-offsite)
    require_offsite
    # Safe to run again: a seed that failed part-way is retried against the
    # repository the first attempt created.
    if restic_run cat config > /dev/null 2>&1; then
      log "offsite: repository exists"
    else
      restic_run init
    fi
    # Everything already on this host goes up once, so the first nightly prune
    # never deletes a file that exists nowhere else. The nightly retention only
    # forgets snapshots tagged nightly, so the seed stays until removed by hand.
    restic_run backup --tag seed --exclude '.*' --exclude '*.partial' /backups
    exit 0
    ;;
  --check-offsite)
    require_offsite
    restic_run snapshots
    restic_run check
    exit 0
    ;;
  --restore-offsite)
    require_offsite
    target="${2:?Usage: $0 --restore-offsite DIR}"
    mkdir -p "${target}"
    restic_extra=(-v "$(cd "${target}" && pwd):/restore")
    restic_run restore latest --tag nightly --target /restore
    log "restored into ${target}/backups; restore the dump with scripts/restore.sh"
    exit 0
    ;;
  "") ;;
  *)
    echo "Usage: $0 [--init-offsite | --check-offsite | --restore-offsite DIR]" >&2
    exit 2
    ;;
esac

# One nightly run at a time. backup.sh has its own lock against a deploy's
# manual backup and a restore. flock is util-linux; a Mac without it runs unlocked.
lock_dir="${CYCLEFIT_LOCK_DIR:-${HOME:-/tmp}/.local/state/cyclefit}"
if command -v flock > /dev/null && mkdir -p "${lock_dir}"; then
  exec 9> "${lock_dir}/nightly.lock"
  flock -n 9 || {
    log "ERROR: another nightly run holds the lock."
    exit 1
  }
fi

step="backup"
dump=""
offsite="skipped"
prune="skipped"
sweep="skipped"
offsite2="skipped"
# The first stage that failed. A failure is recorded and the run carries on;
# the run exits non-zero at the end if this is set.
failed_step=""
mkdir -p "${backup_dir}"
result="$(mktemp "${TMPDIR:-/tmp}/cyclefit-nightly.XXXXXX")"

fail_at() {
  [[ -n "${failed_step}" ]] || failed_step="$1"
}

# The address goes to curl in a config read from standard input, never as an
# argument. No log line names it, and nothing here can fail the run: curl's
# result is only reported.
send_heartbeat() {
  local status="$1" line="$2"
  [[ -n "${heartbeat_url}" ]] || return 0
  # Quotes, backslashes and whitespace cannot be written safely into curl's
  # config, and no real ping address has them.
  if [[ ! "${heartbeat_url}" =~ ^https?://[^[:space:]\"\\]+$ ]]; then
    log "WARNING: CYCLEFIT_HEARTBEAT_URL is not an http(s) address; no heartbeat sent."
    return 0
  fi
  local url="${heartbeat_url%/}"
  [[ "${status}" == "ok" ]] || url+="/fail"
  if printf 'url = "%s"\n' "${url}" \
    | curl --config - --silent --show-error --fail --max-time 10 --retry 3 \
      --data-binary "${line}" > /dev/null; then
    log "heartbeat: sent (${status})"
  else
    log "WARNING: the heartbeat could not be sent."
  fi
}

# Written on every exit, so a failed night never leaves the previous night's
# "ok" line looking current. Nothing in here may fail: under set -e a failing
# command would change the exit code and cut the rest short.
finish() {
  local code=$?
  rm -f -- "${result}" || true
  local status="ok"
  [[ "${code}" -eq 0 ]] || status="failed"
  local line
  line="$(date -u +%Y-%m-%dT%H:%M:%SZ) status=${status} step=${step} dump=${dump:-none}"
  line+=" offsite=${offsite} prune=${prune} sweep=${sweep} offsite2=${offsite2}"
  printf '%s\n' "${line}" > "${backup_dir}/.last-nightly" || true
  log "nightly: ${status} (step=${step}, offsite=${offsite}, prune=${prune}, sweep=${sweep}, offsite2=${offsite2})" || true
  send_heartbeat "${status}" "${line}" || true
}
trap finish EXIT

# Sends the night's two files to the repository in ${offsite_env}, then forgets
# old nightly snapshots there. Sets repo_result to ok, failed or skipped. A
# missing file is a skip only when the repository is not expected; an
# incomplete file is always a failure.
repo_result=""
send_offsite() {
  local name="$1" expected="$2" state=0
  offsite_file_state || state=$?
  if [[ "${state}" -eq 1 && "${expected}" != "1" ]]; then
    repo_result="skipped"
    return 0
  fi
  if [[ "${state}" -eq 1 ]]; then
    log "ERROR: ${name}: no off-host env file at ${offsite_env}."
  fi
  if [[ "${state}" -ne 0 ]]; then
    repo_result="failed"
    return 0
  fi
  if ! restic_run backup --tag nightly "/backups/${dump}" "/backups/${media}"; then
    log "ERROR: ${name}: off-host copy failed; local files are kept as they are."
    repo_result="failed"
    return 0
  fi
  if ! restic_run forget --tag nightly "${restic_keep[@]}" --prune; then
    log "ERROR: ${name}: off-host retention failed; local files are kept as they are."
    repo_result="failed"
    return 0
  fi
  repo_result="ok"
  log "${name}: ok"
}

log "backup: start"
CYCLEFIT_BACKUP_RESULT="${result}" ./scripts/backup.sh < /dev/null
dump_path="$(sed -n 's/^dump=//p' "${result}")"
media_path="$(sed -n 's/^media=//p' "${result}")"
if [[ ! -s "${dump_path}" || ! -s "${media_path}" ]]; then
  log "ERROR: backup.sh did not report the files it wrote."
  exit 1
fi
dump="$(basename "${dump_path}")"
media="$(basename "${media_path}")"
log "backup: ok ${dump} ${media}"

# Both repositories go through the same code: offsite_env names the one in use,
# so restic_run reads its env file and the ca.pem beside it.
offsite1_env="${offsite_env}"
first_expected=0
[[ -z "${heartbeat_url}" ]] || first_expected=1

step="offsite"
send_offsite offsite "${first_expected}"
offsite="${repo_result}"
[[ "${offsite}" != "failed" ]] || fail_at offsite

if [[ -n "${offsite2_env}" ]]; then
  step="offsite2"
  offsite_env="${offsite2_env}"
  send_offsite offsite2 1
  offsite2="${repo_result}"
  [[ "${offsite2}" != "failed" ]] || fail_at offsite2
  offsite_env="${offsite1_env}"
fi

if [[ "${offsite}" == "ok" ]]; then
  # Files from before the schedule exist only here until --init-offsite has
  # sent them up as the seed; until a seed snapshot is there, nothing goes.
  # Only the first repository decides.
  step="prune"
  if [[ "$(restic_run snapshots --tag seed --json)" == *'"id"'* ]]; then
    prune_local "cyclefit-" ".dump"
    prune_local "media-" ".tar.gz"
    prune="ok"
  else
    prune="no-seed"
    log "WARNING: no seed snapshot off the host; run --init-offsite. Nothing local is pruned."
  fi
elif [[ "${offsite}" == "skipped" ]]; then
  if [[ "${offsite2}" == "ok" ]]; then
    log "WARNING: no off-host env file at ${offsite_env}; nothing local is pruned."
  else
    log "WARNING: no off-host env file at ${offsite_env}; the backup stays on this host and nothing local is pruned."
  fi
fi

# The sweep and the checks run whatever the copies did; a failure in one is
# recorded and the next still runs.
if [[ "$(date -u +%u)" == "${sweep_weekday}" ]]; then
  step="sweep"
  if docker compose exec -T web pnpm sweep:ledger < /dev/null; then
    sweep="ok"
    log "ledger sweep: ok"
  else
    sweep="failed"
    fail_at sweep
    log "ERROR: ledger sweep failed."
  fi

  step="check"
  if [[ "${offsite}" == "ok" ]]; then
    if restic_run check; then
      log "offsite check: ok"
    else
      fail_at check
      log "ERROR: offsite check failed."
    fi
  fi
  if [[ "${offsite2}" == "ok" ]]; then
    offsite_env="${offsite2_env}"
    if restic_run check; then
      log "offsite2 check: ok"
    else
      fail_at check
      log "ERROR: offsite2 check failed."
    fi
    offsite_env="${offsite1_env}"
  fi
fi

if [[ -n "${failed_step}" ]]; then
  step="${failed_step}"
  exit 1
fi
step="done"
