# 0006 — Explicit Compose project names

Date: 2026-08-24 · Phase 1 (post-completion fix) · Status: accepted

## Decision

Both compose files declare a top-level project name:

- `docker-compose.yml` → `name: cyclefit`
- `docker-compose.dev.yml` → `name: cyclefit-dev`

**Never remove these keys.**

## Why

Compose derives a project name from the directory when none is declared. Both
files live in the repository root, so both resolved to `cyclefit` — and both
declare a service literally named `postgres`. Compose therefore treated them as
the same service in the same project.

The consequence, observed live: starting the dev database **replaced** the
production `postgres` container, joined the production network, and took over
the `postgres` DNS name. `web` then authenticated against the dev database,
whose credentials are the fixed, repository-committed `cyclefit`/`cyclefit`.

```
cyclefit_default: cyclefit-web-1 192.168.97.3, cyclefit-dev-postgres 192.168.97.2
dns 'postgres' from web → 192.168.97.2      # the dev container
docker ps → cyclefit-postgres-1 absent
```

Surfaced in the browser as an opaque `Minified React error #441`, which decodes
to "a Server Component render threw; the message is omitted in production". The
actual error was only in `docker compose logs web`:
`password authentication failed for user "cyclefit"`.

## The risk this actually removes

The error was the _lucky_ outcome. Hit in a different order the same collision
is silent: a production `web` connected to a throwaway database with a public
password — reporting zero users and writing real data somewhere disposable.

## Consequences

- Renaming the dev project changed its volume name, so pre-existing
  `cyclefit_test` / `cyclefit_e2e` databases had to be recreated. They are
  throwaway; the README setup commands recreate them.
- Guarded by `tests/unit/compose-project-isolation.test.ts`, which parses both
  files and asserts distinct project names. Verified to fail without the fix.
- Operator-facing symptom and cause recorded in TRUENAS_DEPLOYMENT.md
  troubleshooting.

## Generalisable lesson

When an error names a framework, check whether the framework is reporting its
own failure or forwarding someone else's. React 441 is literally a wrapper
saying "the real message is elsewhere". Decode the error code before forming a
hypothesis.
