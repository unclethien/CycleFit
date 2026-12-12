#!/usr/bin/env bash
#
# The workout-reminder scheduler (docs/TRUENAS_DEPLOYMENT.md "Workout reminder
# scheduler"). Run from the host's crontab every five minutes:
#
#   */5 * * * * /path/to/cyclefit/scripts/push-reminders.sh
#
# Asks the running web container to send the workout reminders that are due,
# by calling POST /api/internal/push/reminders from inside the container at
# 127.0.0.1:3000. The bearer token is the container's own CRON_SECRET, read by
# the Node one-liner from its environment, so the secret never passes through
# this script, a command line or the log. Nothing here depends on how port 3000
# is published on the host.
#
# Silent on success, so cron has nothing to mail. On anything but a 2xx answer,
# or on an answer saying someone's reminder could not be evaluated, it appends
# one line to ~/.local/state/cyclefit/reminders.log, says the same on
# standard error, and exits non-zero. After a success, when
# CYCLEFIT_REMINDER_HEARTBEAT_URL is set in .env, it requests that address so
# an alert fires when the job stops; a heartbeat that cannot be sent is logged
# and never fails the run.
set -euo pipefail
umask 077

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${repo_root}"

if [[ -f .env ]]; then
  # shellcheck disable=SC1091
  set -a && source .env && set +a
fi

# The heartbeat address is a secret: anyone holding it can report a good run.
# It is kept out of every argument list and log line. The app's own secret is
# not this script's business, so it is not handed to anything run from here.
heartbeat_url="${CYCLEFIT_REMINDER_HEARTBEAT_URL:-}"
export -n CYCLEFIT_REMINDER_HEARTBEAT_URL 2> /dev/null || true
unset CRON_SECRET

state_dir="${HOME}/.local/state/cyclefit"
log_file="${state_dir}/reminders.log"

# One line in the log: the time and what went wrong, newlines folded.
log_failure() {
  local message="${1//$'\n'/ }"
  message="${message:0:400}"
  printf 'reminders: %s\n' "${message}" >&2
  mkdir -p "${state_dir}" \
    && printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "${message}" >> "${log_file}"
}

# One run at a time: a call that hangs must not collect a new process behind it
# every five minutes. flock is util-linux; a Mac without it runs unlocked.
if command -v flock > /dev/null && mkdir -p "${state_dir}"; then
  exec 9> "${state_dir}/reminders.lock"
  flock -n 9 || {
    log_failure "skipped: the previous run has not finished"
    exit 1
  }
fi

# Runs inside the container. No body, no Origin and no Content-Type, so the
# app's cross-site check lets it through; no CF-Connecting-IP, which the route
# refuses. Exits 0 only on a 2xx that reports nobody failed: the route answers
# 200 even when someone's reminder could not be evaluated, and a run like that
# must not send the heartbeat. The secret is checked before it reaches a
# header, because fetch quotes an unusable header value in its error message.
request='
const secret = process.env.CRON_SECRET;
if (!secret) {
  console.error("CRON_SECRET is not set in the web container");
  process.exit(1);
}
if (!/^[\x21-\x7e]+$/.test(secret)) {
  console.error("CRON_SECRET has characters a header cannot carry");
  process.exit(1);
}
fetch("http://127.0.0.1:3000/api/internal/push/reminders", {
  method: "POST",
  headers: { authorization: "Bearer " + secret },
  signal: AbortSignal.timeout(60000),
})
  .then(async (response) => {
    const body = (await response.text()).slice(0, 200);
    if (!response.ok) {
      console.error("HTTP " + response.status + " " + body);
      process.exit(1);
    }
    let failed = 0;
    try {
      failed = Number(JSON.parse(body).failed) || 0;
    } catch {}
    if (failed > 0) {
      console.error("the reminder could not be evaluated for " + failed + " user(s)");
      process.exit(1);
    }
    process.exit(0);
  })
  .catch((error) => {
    const cause = error && error.cause && error.cause.code;
    console.error(String((error && error.name) || "Error") + ": " + (cause || (error && error.message)));
    process.exit(1);
  });
'

if ! output="$(docker compose exec -T web node -e "${request}" < /dev/null 2>&1)"; then
  log_failure "failed: ${output:-no output}"
  exit 1
fi

[[ -n "${heartbeat_url}" ]] || exit 0

# Quotes, backslashes and whitespace cannot be written safely into curl's
# config, and no real ping address has them.
if [[ ! "${heartbeat_url}" =~ ^https?://[^[:space:]\"\\]+$ ]]; then
  log_failure "heartbeat: CYCLEFIT_REMINDER_HEARTBEAT_URL is not an http(s) address; none sent" || true
  exit 0
fi

# The address goes to curl in a config read from standard input, never as an
# argument, and curl's own message is dropped rather than risk it naming the
# address.
if ! printf 'url = "%s"\n' "${heartbeat_url}" \
  | curl --config - --silent --fail --max-time 10 --retry 2 > /dev/null 2>&1; then
  log_failure "heartbeat: could not be sent" || true
fi
exit 0
