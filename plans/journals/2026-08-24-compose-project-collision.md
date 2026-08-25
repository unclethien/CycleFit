# 2026-08-24 — "React error #441" was a Docker Compose collision

A browser error that named React turned out to have nothing to do with React.

## The chain

`Minified React error #441` decodes to: _"An error occurred in the Server
Components render. The specific message is omitted in production builds… A
digest property is included."_ It is not a bug — it is React declining to leak
server details to the browser. The real error was one `docker compose logs web`
away:

```
⨯ Error: Failed query: select count(*)::int from "users"
  digest: '1091332520'
  [cause]: error: password authentication failed for user "cyclefit"
```

`web` was authenticating against the wrong database.

## Root cause

Both `docker-compose.yml` and `docker-compose.dev.yml` live in the repository
root, so Compose derived the **same project name** for both. Both also declare a
service literally named `postgres`. To Compose they were therefore the same
service in the same project — so starting the dev database _replaced_ the
production container, joined its network, and took over the `postgres` DNS name.

Evidence, not inference:

```
cyclefit_default: cyclefit-web-1 192.168.97.3, cyclefit-dev-postgres 192.168.97.2
dns lookup 'postgres' from web → 192.168.97.2      # the dev container
```

The production `postgres` container was simply gone from `docker ps`.

**Why now:** I started the dev database to test the integration-test preflight
check I had just added — while the production stack was running. Before that
moment the dev container had been removed, so `postgres` resolved to the
production container and everything looked fine. I introduced this in Phase 1
and triggered it myself an hour later.

## The part that actually matters

The loud failure was the lucky one. The same collision, hit in a different
order, points a **production** `web` at a throwaway database whose password is a
fixed value committed to the repository — no error, just an app that quietly
reports zero users and writes real data somewhere disposable. I shipped that in
Phase 1 and called the phase verified.

Fix: an explicit `name:` in each file (`cyclefit`, `cyclefit-dev`). Two lines.
Verified by reproducing the exact trigger — production up, then dev up — and
confirming the dev container stays off the production network and `postgres`
still resolves to `cyclefit-postgres-1`.

## What I got right, and what that cost

The healthcheck worked: `web` reported `unhealthy` the whole time. The
fail-fast env validation was irrelevant here because the credentials were
_valid-looking_, just pointed at the wrong server — a reminder that config
validation cannot catch "correct value, wrong target."

The regression test is a unit test that parses both compose files and asserts
distinct project names. I checked it fails without the fix before believing it
— the second time today that habit earned its keep.

## Lesson worth keeping

When an error names a framework, check whether the framework is actually
reporting its own failure or just forwarding someone else's. React 441 is
literally a wrapper that says "the real message is elsewhere." I could have
spent a long time studying `useSyncExternalStore` — my most recent React change,
and a genuinely plausible suspect — and found nothing, because the answer was in
a container log.

Decode the error code before forming a hypothesis. It cost one `curl` of React's
`codes.json` to rule out an entire wrong direction.
