# CycleFit

[![License: AGPL v3](https://img.shields.io/badge/license-AGPL--3.0-a3e635?style=flat-square)](LICENSE)

Self-hosted, offline-first workout tracker built around 14-day training cycles.
The first cycle runs to the first Sunday at least 13 days out, so every cycle
after it starts on a Monday.
Logs sets at a gym with no signal, reviews the cycle deterministically from your
own data, and uses AI only to choose among moves the engine already approved.

Product authority: [`docs/PRODUCT_SPEC.md`](docs/PRODUCT_SPEC.md).
Architecture: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).
Design system: [`docs/DESIGN_SYSTEM.md`](docs/DESIGN_SYSTEM.md).

CycleFit's look is its own, the Contribution log world ([`DESIGN.md`](DESIGN.md)).
Its progression engine is derived from
[openGym](https://github.com/arvids-unavailable/openGym) (Duarte Santos, AGPL-3.0):
openGym's progression policies are translated one for one from a pinned commit,
along with a few other files (`docs/DESIGN_SYSTEM.md` §7). Every derived file
carries an origin header; [`NOTICE.md`](NOTICE.md) records the commit and the
third-party notices. CycleFit is not a fork: the server, data model, offline
sync and AI layers are its own.

> **Status:** Built and deployed from this repository. Onboarding, planning (the
> AI planner with a deterministic engine behind it), the coach, offline workout
> logging, reviews, stats and history import are in, in CycleFit's own visual
> world. Real-device checks, such as Face ID on an iPhone, are done by hand.
> `plans/` is a local planning record and is not tracked.

## Stack

Next.js 16 (App Router, Turbopack) · React 19 · TypeScript (strict) ·
Tailwind v4 · Drizzle ORM · PostgreSQL 17 + pgvector · scrypt passwords and
passkeys via SimpleWebAuthn · TanStack Query · Serwist service worker ·
Vitest · Playwright.

Node 24 or later (the image and CI run Node 26), pnpm 11.

## Quickstart (local development)

```bash
pnpm install

# Postgres for development. Publishes 5433 so it cannot collide with a
# system Postgres on 5432.
docker compose -f docker-compose.dev.yml up -d

cp .env.example .env
# Generate a secret and paste it into AUTH_SECRET:
openssl rand -base64 32
# For local dev, point DATABASE_URL at the published dev port:
#   DATABASE_URL=postgres://cyclefit:cyclefit@localhost:5433/cyclefit

pnpm db:migrate

# Load the exercise catalog. The planner and the library have nothing to offer
# until it is imported. It reads the openGym bundle committed under
# src/server/imports/opengym/data/, so it needs no file and no network
# (docs/EXERCISE_IMPORT.md for the command, docs/DATA_SOURCES.md for the licence).
pnpm import:exercises

pnpm dev            # http://localhost:3000
```

Register the first user at `/register` — pick a username, a display name and a
password of at least twelve characters. The first account on an instance
bootstraps freely and becomes the administrator, unless the operator set
`SETUP_TOKEN` (then that registration must present it in the invite-code field).
Everyone after needs an invite link generated from `/settings/security`. Registration finishes on a short
walkthrough for putting the app on a phone's Home Screen.

A passkey is optional and is added afterwards from Settings. Passkeys work over
`http://localhost` (the one origin the WebAuthn spec exempts from HTTPS). They
do **not** work over `http://<lan-ip>` — a bare IP is not a valid Relying Party
ID. Password sign-in has no such restriction, so a phone on the LAN can still
sign in against a dev server.

Forgotten password, on a deployment:
`docker compose run --rm -T web node scripts/set-password.ts <username>`.

## Commands

| Command                 | What it does                                                                   |
| ----------------------- | ------------------------------------------------------------------------------ |
| `pnpm dev`              | Development server. No service worker (Serwist is disabled in dev).            |
| `pnpm build`            | `next build` then `serwist build` — the service worker is a separate step.     |
| `pnpm start:standalone` | Runs the production standalone server locally, as the container does.          |
| `pnpm verify`           | Format check, lint, typecheck, unit tests, build. The gate.                    |
| `pnpm test`             | Unit and component tests (pure, no database).                                  |
| `pnpm test:integration` | Integration tests. Needs a real Postgres — see below.                          |
| `pnpm test:e2e`         | Playwright journeys against a production build.                                |
| `pnpm db:generate`      | Generate a migration from schema changes. Never `drizzle-kit push`.            |
| `pnpm db:migrate`       | Apply pending migrations.                                                      |
| `pnpm db:seed`          | Development seed (nothing to seed in Phase 1).                                 |
| `pnpm import:exercises` | Import the openGym exercise catalog. `--dry-run` to preview.                   |
| `pnpm sweep:ledger`     | Delete idempotency-ledger rows past the 90-day window. `--dry-run` to preview. |
| `pnpm format`           | Prettier.                                                                      |

### Running the test suites

Integration and e2e each use their own database, so a failing run never
corrupts your development data:

```bash
docker compose -f docker-compose.dev.yml up -d

# integration
docker compose -f docker-compose.dev.yml exec postgres \
  psql -U cyclefit -d cyclefit -c "CREATE DATABASE cyclefit_test;"
DATABASE_URL=postgres://cyclefit:cyclefit@localhost:5433/cyclefit_test pnpm db:migrate
pnpm test:integration

# e2e
docker compose -f docker-compose.dev.yml exec postgres \
  psql -U cyclefit -d cyclefit -c "CREATE DATABASE cyclefit_e2e;"
DATABASE_URL=postgres://cyclefit:cyclefit@localhost:5433/cyclefit_e2e pnpm db:migrate
pnpm build && pnpm test:e2e
```

Both suites delete data, so before anything writes they ask the connection
which database it reached and refuse any other: integration runs only on
`cyclefit_test` or `cyclefit_test_<name>` (from `DATABASE_URL`, defaulting to
`cyclefit_test` on port 5433), e2e only on `cyclefit_e2e` or
`cyclefit_e2e_<name>` (from `E2E_DATABASE_URL`, defaulting to `cyclefit_e2e`).
A per-worktree run points the setting at its own `_<name>` database. A
`DATABASE_URL` exported for development is refused rather than used: unset it,
or point it at a test database, before running the suite. The allowlist lives in
`tests/support/disposable-database.ts`; a new naming convention widens it there.

The `CREATE DATABASE` line is one-time; `pnpm db:migrate` against each of them
is not. Nothing migrates these databases automatically, so re-run it after new
migrations land or a run fails on a column that does not exist yet — the symptom
is a raw `Failed query: insert into "user_profiles"` alert during registration
rather than a migration error. Compare what a database has applied with:

```bash
docker compose -f docker-compose.dev.yml exec postgres \
  psql -U cyclefit -d cyclefit_e2e \
  -tAc 'select count(*) from drizzle.__drizzle_migrations'
```

The passkey e2e journeys drive a Chrome DevTools virtual authenticator, so the
e2e project is Chromium-only. Face ID on a real iPhone is verified by hand.
Each spec file presents its own `X-Forwarded-For` address
(`e2e/support/client-address.ts`): the auth limiter is per client address, and
without it the whole suite shares one 20-ceremonies-a-minute allowance. A new
spec file needs a new address.

## Deployment

Docker Compose, targeted at TrueNAS SCALE. Full runbook:
[`docs/TRUENAS_DEPLOYMENT.md`](docs/TRUENAS_DEPLOYMENT.md).

```bash
cp .env.example .env    # then fill in every CHANGE_ME
./scripts/build-image.sh
docker compose run --rm web pnpm db:migrate    # migrations never run on boot
docker compose up -d
```

That sequence is for a first deployment. Updates must follow the staged update
workflow in the full runbook—especially the one-time writer-first rollout for
the user-source uniqueness migration. Do not run pending production migrations
under an older application writer.

Passkeys and installable PWAs need a stable HTTPS origin, so put a reverse
proxy (Caddy, Nginx Proxy Manager, a Cloudflare Tunnel) in front and set
`APP_URL`, `PASSKEY_ORIGIN`, and `PASSKEY_RP_ID` to that public domain.
**Changing the domain after passkeys are registered breaks them** — the RP ID
is bound at registration. Password sign-in survives a domain change.

Back up before every migration against real data:
[`docs/BACKUP_RESTORE.md`](docs/BACKUP_RESTORE.md).

```bash
./scripts/backup.sh                     # database + media, timestamped
./scripts/restore.sh <dump> [media]     # confirmation-gated, destructive
```

## Repository layout

```
src/
  app/            routes, layouts, route handlers (thin)
  components/     shared UI primitives
  features/       feature UI + client hooks
  domain/         pure functions — progression, metrics, validation (no IO)
  server/         server-only: auth, db, ai gateway, services
  lib/            query client + key factories, offline queue and sync
drizzle/          generated SQL migrations
docs/             authority documents
e2e/  tests/      Playwright journeys; unit, component (jsdom) + integration tests
scripts/          image build, migrate, seed, backup, restore, icons
```

Rules that matter: domain logic never lives in components; route handlers stay
thin; database code is server-only; every untrusted boundary is `unknown` +
Zod.

## AI

AI is optional and off by default. With `ENABLE_AI=false` no gateway is bound
(`getAiGateway()` returns `null`) and the AI UI is hidden, so the app stays fully
usable on its deterministic engine. `FakeGateway` is
the test binding; CI never calls a model.

Real calls go to **OmniRouter**, an external multi-provider router you run
yourself. This repo never deploys or configures it and holds exactly one secret
for it (`AI_GATEWAY_API_KEY`). Model env vars name a _role_
(`AI_PLANNER_MODEL`, …), never a provider's model string. The real gateway is
`OmniRouterGateway` (`src/server/ai/gateway/`); `docs/AI_ARCHITECTURE.md` is the
authority.

## Licensing note

CycleFit is licensed under the GNU AGPL-3.0-or-later ([`LICENSE`](LICENSE))
because it derives from openGym; see [`NOTICE.md`](NOTICE.md) for the openGym
commit, the MuscleMap (MIT) body geometry and the exercise-media terms.

The exercise catalog is imported from a filtered copy of openGym's exercise
catalogue (AGPL-3.0, with an MIT core from ExerciseDB), pinned to one commit and
committed under `src/server/imports/opengym/data/`; `NOTICE.md` carries the
attribution. openGym's own media is never used. The personal-use-licensed
workbook the catalog used to come from has been removed from this repository
and its history. See [`docs/DATA_SOURCES.md`](docs/DATA_SOURCES.md).
