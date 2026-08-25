---
phase: 1
title: "Foundation (M0)"
status: completed
priority: P1
effort: "2w"
dependencies: []
completed: 2026-08-24
---

# Phase 1: Foundation (M0)

## Overview

Deployable skeleton: Next.js app + Postgres/pgvector + Drizzle migrations +
passkey auth + PWA shell + Docker/TrueNAS deploy + AiGateway stub + test
harness. CycleFit is deployable to TrueNAS at the END of this phase.

## Assumptions

- Versions per `plans/reports/researcher-260824-1805-foundation-stack.md`
  (2026-08-24): Next.js 16.3.x / React 19.2.x, drizzle-orm 0.45.x + kit 0.31.x,
  pgvector/pgvector:0.8.6-pg17, @simplewebauthn v13.3.x, TanStack Query
  5.102.x, Tailwind 4.3.x (CSS-first), Vitest 4.x, Playwright 1.62.x, pnpm 11,
  Node 24 LTS. Re-verify majors at execution start if >4 weeks elapsed.
- ESLint flat-config + eslint-config-next compat flagged shaky in research —
  smoke-test before pinning; fall back to previous ESLint major if broken.
- Hand-rolled session + @simplewebauthn chosen over Better Auth (fewer moving
  parts, spec prefers maintained WebAuthn lib + own sessions). Revisit only if
  passkey flow exceeds timebox.
- Single-user-first but schema is multi-user (users table, FKs everywhere).

## Requirements

- Functional: first-user registration with passkey; sign-in via Face ID;
  credential naming/removal; /api/health; installable PWA shell with offline
  fallback page; env-validated boot; `pnpm verify` pipeline.
- Non-functional: strict TS, no `any`; secrets server-only; compose deploy on
  TrueNAS; migrations generated (never `drizzle-kit push` — HNSW bug #5792).

## Architecture

Per docs/ARCHITECTURE.md. This phase creates the skeleton of every directory
(`src/app`, `src/domain`, `src/server`, `src/lib`, `src/features`) plus
`drizzle/`, `scripts/`, `tests/`, `e2e/`.

## Related Code Files

- Create: `package.json`, `pnpm-workspace.yaml`(n/a single pkg), `tsconfig.json`
  (strict), `next.config.ts` (`output: "standalone"`), `.env.example`,
  `.gitignore`, `eslint.config.mjs`, `prettier.config.mjs`
- Create: `src/server/env.ts` (Zod-validated env, fail-fast)
- Create: `src/server/db/{client.ts,schema/*.ts}` — M0 tables: users,
  user_credentials, auth_challenges, sessions, user_profiles (DATA_MODEL.md)
- Create: `drizzle.config.ts`, first migration via `pnpm db:generate`
- Create: `src/server/auth/{webauthn.ts,session.ts,middleware.ts}`,
  `src/app/(auth)/register|login` routes,
  `src/app/api/auth/webauthn/{options,verify}/route.ts`
- Create: `src/app/api/health/route.ts` → `{"status":"ok"}` (+ internal db ping)
- Create: `src/app/manifest.ts`, icons, `src/app/sw.ts` (Serwist),
  `src/app/~offline/page.tsx`
- Create: `src/lib/query/{client.ts,keys.ts}` (QueryClient provider)
- Create: `Dockerfile` (multi-stage, Node 24, pnpm 11, standalone output —
  manual copy of `public` + `.next/static`, non-root), `docker-compose.yml`
  (web + postgres pinned pgvector image, healthchecks, restart
  unless-stopped, named volumes + CYCLEFIT_*_PATH bind overrides),
  `.dockerignore`
- Create: `scripts/backup.sh`, `scripts/restore.sh` (per BACKUP_RESTORE.md)
- Create: `src/server/ai/gateway/{types.ts,fake-gateway.ts}` (interface + Fake
  only; OmniRouter impl in Phase 5)
- Create: `vitest.config.ts`, `playwright.config.ts`, sample tests
- Create: `README.md` (quickstart), `docs/DECISIONS/` dir

## Implementation Steps

1. Scaffold Next.js (create-next-app, TS, Tailwind 4, App Router, no src opt-out),
   strict tsconfig, ESLint flat config smoke-test, Prettier.
   **`.gitignore` MUST include the Excel workbook** (`*.xlsx` at root —
   personal-use license, never committed; see docs/DATA_SOURCES.md; deploy
   copies it to the host manually).
2. Env module + `.env.example` (full variable set per TRUENAS_DEPLOYMENT.md).
3. Drizzle: client, M0 schema files, `pnpm db:generate && pnpm db:migrate`
   against dockerized Postgres; enable pgvector extension migration
   (`CREATE EXTENSION IF NOT EXISTS vector`).
4. Passkeys: registration (first user bootstrap → is_admin), login, challenge
   table w/ expiry sweep, opaque session cookie (httpOnly/secure/samesite-lax,
   **60-90 day lifetime** — offline queue must rarely meet an expired session),
   credential list/rename/remove UI under `/settings/security`.
   simplewebauthn v13 API (v10 Uint8Array userID, v11 WebAuthnCredential renames).
   **Document the break-glass recovery path** (lost passkey on a single-user
   instance: SQL bootstrap to re-enter registration) in TRUENAS_DEPLOYMENT.md
   troubleshooting.
   4b. **Invite-only registration** (validation decision): user_invites table;
   admin generates invite links under /settings/security; register route
   requires valid token after first user.
   4c. **Public-exposure hardening** (validation decision — deployment is a
   public domain, e.g. Cloudflare Tunnel): in-process rate limiter on auth +
   mutation Route Handlers (no Redis), request body-size caps, PASSKEY_RP_ID
   = public domain documented in TRUENAS_DEPLOYMENT.md reverse-proxy section.
5. PWA: manifest (standalone, icons, theme), Serwist SW with explicit precache
   revisioning (git SHA), `/~offline` fallback; A2HS guidance page stub.
6. Health endpoint + Docker: multi-stage build, compose up on dev machine;
   persistence test (`down` no `-v`, `up`, data intact).
7. Wire `pnpm` scripts: dev/build/lint/typecheck/test/test:integration/
   test:e2e/db:generate/db:migrate/db:seed/verify.
8. AiGateway interface + FakeGateway with fixture returns; unit test.
9. e2e: first-user setup + passkey auth journey (Playwright, virtual
   authenticator).
10. Deploy to TrueNAS following docs/TRUENAS_DEPLOYMENT.md; record any doc
    corrections found during the real deploy.

## Success Criteria

- [x] `pnpm verify` green (lint, typecheck, unit, build) — 27 unit tests
- [ ] Passkey register + Face ID login works on iPhone against local HTTPS or deployed instance
      — **NOT VERIFIED: requires a physical iPhone + HTTPS origin.** Automated
      equivalent passes (Playwright CDP virtual authenticator, full
      register → session → manage → sign-out journey). This is the one criterion
      that cannot be closed from this machine; it must be checked on the real
      device at the first deploy.
- [x] `docker compose up -d` healthy; /api/health ok; postgres internal-only
      — verified locally on Docker 29.4 / Compose v5.1. Postgres publishes no
      host port and is unreachable on 5432. **Not yet run on TrueNAS SCALE.**
- [x] Persistence survives compose down/up; pgvector extension present
      — marker row, pgvector 0.8.6, and migration history all survived
      `down` (no `-v`) → `up`.
- [x] PWA installable (A2HS) with offline fallback page — manifest asserts
      standalone + 192/512/maskable icons; `/~offline` renders; SW registers and
      precaches the shell; `/api/*` proven absent from SW caches.
- [x] FakeGateway returns fixture PlanDraft in a unit test — plus determinism
      and allowed-action-containment tests.
- [x] No secrets in repo; .env.example complete — `.env` and `*.xlsx`
      gitignored; no secrets baked into the image (see Revision Log).

## Risk Assessment

- **ESLint/Next plugin compat** (research-flagged): signal = lint fails on
  scaffold; response = pin previous ESLint major, note in Revision Log.
- **Passkeys behind proxy**: RP ID/origin mismatch signal = NotAllowedError on
  iPhone; response = document exact APP_URL/PASSKEY_* combo in TRUENAS doc.
- **Timebox**: passkeys+PWA are commodity; >50% overrun → cut credential
  management UI to post-MVP, keep register/login only (scope-cut inside phase
  per decision report).

## Revision Log

### 2026-08-24 — phase completed

Stack versions from the research report were re-verified live against npm and
all matched, with two exceptions and several integration surprises.

**Deviations from the phase assumptions**

1. **ESLint 9, not 10/11.** The research report said npm `latest` was ESLint
   11.23.0; the live registry says **10.9.1** (11.23.0 is pnpm's version — the
   report appears to have duplicated it). More importantly the assumption's
   flagged risk was real, in two layers: `FlatCompat` crashes on ESLint 10, and
   after fixing that with `eslint-config-next`'s native flat-config exports, it
   fails inside `eslint-plugin-react@7.37.5` — the newest published version, so
   there is no upgrade path. Took the assumption's stated fallback: pin the
   previous major. → `docs/DECISIONS/0001`.
2. **Serwist configurator mode, not `withSerwist`** (not anticipated by the
   plan). Next 16 builds with Turbopack by default and refuses to run alongside
   the webpack config `withSerwist` injects. Configurator mode is
   bundler-agnostic, ships in the pinned `@serwist/next@9.5.12`, and runs after
   prerendering. → `docs/DECISIONS/0002`.
3. **TypeScript 5.9, not 7.0** (TS 7 became `latest` and is unvalidated against
   Next 16). → `docs/DECISIONS/0003`.
4. **No `tsx` in the runtime image**: Node 24 runs `.ts` natively, so
   `db:migrate` needs no bundler. Required `outputFileTracingIncludes` for the
   whole of `drizzle-orm` — a partial copy loses the `exports` map. →
   `docs/DECISIONS/0004`.

**Bugs found by actually deploying, not by inspection**

- **Empty-string env vars.** compose writes `${VAR:-}` as `""`, and Zod's
  `.optional()` only accepts `undefined` — so the first real compose boot failed
  with `AI_GATEWAY_BASE_URL must be an absolute URL` despite `ENABLE_AI=false`.
  Fixed by dropping empty values before validation. Regression test added. →
  `docs/DECISIONS/0005`.
- **Build needed secrets.** `next build` evaluates `env.ts`; placeholders are
  now substituted during `NEXT_PHASE=phase-production-build` so no secret is
  ever baked into a layer. Runtime fail-fast is unchanged.
- **Corepack + pnpm in the runtime image.** pnpm was downloaded at container
  runtime into a non-writable home; and pnpm 11 tried to `pnpm install` before
  running any script. Fixed by pre-activating pnpm into `/opt/corepack` and
  setting `verifyDepsBeforeRun: false` (which pnpm 11 reads from
  `pnpm-workspace.yaml`, not `.npmrc`).
- **`docker compose exec -T` eats stdin**, which silently killed `restore.sh`'s
  confirmation prompt under `set -e`. Fixed, plus a `CYCLEFIT_RESTORE_YES=1`
  escape hatch for drills.
- **WebAuthn rejects an IP as RP ID** (`127.0.0.1 is an invalid domain`); the
  e2e origin is `localhost`. Added to the deployment troubleshooting table.

**Security fix found in review**

`isFirstUser` was computed in the route handler and trusted inside the
registration transaction. On a public origin two registrations racing during the
setup window would both observe an empty `users` table and both self-grant admin
with no invite. Now decided inside the transaction under
`pg_advisory_xact_lock`. The regression test was initially vacuous — it passed
with the lock removed — so it now holds the read-then-write window open; without
the lock it reliably produces 3 admins instead of 1.

**Scope notes**

- Credential-management UI was NOT cut (the timebox risk did not materialise):
  list, rename, remove, plus a guard refusing removal of the last passkey.
- Added beyond the phase list: `/settings/security` invite management UI,
  `scripts/generate-icons.sh` + SVG icon sources, `scripts/start-standalone.sh`
  (the e2e suite runs the real production artifact, since `next start` does not
  work with `output: "standalone"`), and the A2HS guidance component.
- Break-glass recovery documented in TRUENAS_DEPLOYMENT.md. It notes an honest
  gap: re-attaching a passkey to an existing _populated_ account without the
  admin-reset UI is not solved — restore-from-backup is the answer until that
  UI ships.

**Verification performed**

`pnpm verify` green · 27 unit tests · 18 integration tests against real
Postgres · 15 Playwright journeys against the production standalone build ·
image built and `pnpm db:migrate` run inside it · compose stack healthy ·
persistence across `down`/`up` · `backup.sh` + `restore.sh` exercised end to end
(backup → delete all rows → restore → rows returned).

**Carried into Phase 2**

- iPhone Face ID verification is still open (needs the real device + HTTPS).
- TrueNAS-specific deploy (datasets, UIDs, reverse proxy) still unverified.
- Phase 2 step 1 must still probe the live embedding endpoint for its dimension
  before writing the `exercise_embeddings` migration — pgvector is installed and
  registered (0.8.6), so nothing blocks that.
