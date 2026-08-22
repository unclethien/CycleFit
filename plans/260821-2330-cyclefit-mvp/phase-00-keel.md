# Phase 0 — Keel

## Context links

- Parent plan: [`plan.md`](plan.md)
- Decision record: [`docs/IMPLEMENTATION_PLAN.md`](../../docs/IMPLEMENTATION_PLAN.md) — D1, D2 (enums ban only), D6, D7 (extensions), D8, D9 (dep only), D11 (query client)
- Depends on: nothing. First phase, bare repo.
- Blocks: every later phase.

## Overview

- **Date:** 2026-08-21
- **Description:** Prove the riskiest infrastructure seam — Next.js + Drizzle + pgvector + migrations + auth + Docker Compose — before any domain code exists.
- **Priority:** P1
- **Effort:** 8h
- **Implementation status:** pending
- **Review status:** not reviewed

## Key insights

- **Domain work is BANNED here.** No taxonomy, no exercises, no cycles, no metrics. If this phase grows past infra + auth + gateway shell + Docker, it is being done wrong. Cathedral-building in Phase 0/1 is the #1 stall risk (contract §5).
- `CREATE EXTENSION vector` / `pg_trgm` cannot come from `drizzle-kit generate` — needs `drizzle-kit generate --custom` and must be migration **0000**, before anything referencing those types.
- pgvector image runs `postgres` as superuser, so `CREATE EXTENSION` succeeds without extra grants. Document it; do not assume it on a managed PG.
- Better Auth table DDL should come from its own CLI generator, then be committed as Drizzle schema — hand-writing session/account tables invites drift.
- No `psql` on host (verified). All admin SQL goes through `node-postgres`.
- `FakeGateway` is written **before** `OmniRouterGateway`. Tests must never need OmniRouter.
- Docs are stubs. A stub is a title + one-line purpose + "grown in Phase N". Nothing more.

## Requirements

1. pnpm workspace, Next.js App Router, React, TypeScript **strict**, ESLint, Prettier, Tailwind, shadcn/ui, Lucide.
2. Drizzle client + `drizzle.config.ts` + custom extensions migration (`vector`, `pg_trgm`).
3. Server-only env validation (Zod), fails fast at boot. `.env.example` per brief §66.
4. Better Auth + Drizzle adapter (D6): `disableSignUp` permanently true; `/setup` gated on `count(users)==0`, 404 otherwise; `useSecureCookies` on https; `trustedProxyHeaders: true`; `trustedOrigins` from `APP_URL`.
5. `GET /api/health` → `{"status":"ok"}` (brief §60).
6. `lib/query` — provider, key factories, retry/stale policy, persistence wiring point for D11. `lib/table` — server-side param codec (page/pageSize/search/sort/filters) shared by route handler and table.
7. `AiGateway` interface + `FakeGateway` + `OmniRouterGateway` (OpenAI-compatible: `/v1/chat/completions`, `/v1/embeddings`) + `ai_runs` table. **No callers.**
8. Multi-stage `Dockerfile` (pnpm, Next standalone, non-root, ffmpeg for D10), `.dockerignore`, `docker-compose.yml` (web + `pgvector/pgvector:pg17`, healthchecks, `restart: unless-stopped`, named volumes with bind-mount overrides), `docker-compose.test.yml`.
9. All twelve pnpm scripts; `pnpm verify` = lint + typecheck + build + unit. Vitest projects (unit/integration) + Playwright config. Doc stubs + ADRs 0001–0012.

## Architecture

```
Browser
  ↓
Next.js App Router (Server Components default)
  ↓  TanStack Query → Route Handler (src/app/api/**)   ← D1: no Server Actions
  ↓
Application service (src/server/services)
  ↓
Repository (src/server/repositories) → Drizzle → PostgreSQL + pgvector + pg_trgm

src/server/ai/gateway  ──►  OmniRouter (EXTERNAL, never deployed by us)
                       └─►  FakeGateway (tests, ENABLE_AI=false)
```

Compose: `web` (Next standalone) + `postgres` (pgvector). Postgres unexposed to LAN by default.
OmniRouter is **not** a Compose service.

## Related code files

| Path | Action | Purpose |
|---|---|---|
| `package.json`, `pnpm-workspace.yaml`, `tsconfig.json`, `next.config.ts` | create | Toolchain; TS strict; `output: "standalone"` |
| `eslint.config.mjs`, `.prettierrc`, `postcss.config.mjs`, `components.json` | create | Lint/format/Tailwind/shadcn config |
| `src/app/layout.tsx`, `src/app/page.tsx`, `src/app/globals.css` | create | Shell + Tailwind entry |
| `src/env.ts` | create | Zod env schema, `server-only`, throws at boot |
| `drizzle.config.ts` | create | Drizzle Kit config → `drizzle/` |
| `drizzle/0000_extensions.sql` | create | `CREATE EXTENSION IF NOT EXISTS vector; … pg_trgm;` (`--custom`) |
| `src/server/db/index.ts` | create | `node-postgres` pool + Drizzle client, server-only |
| `src/server/db/schema/auth.ts` | create | Better Auth tables (from its CLI generator) |
| `src/server/db/schema/ai-runs.ts` | create | `ai_runs` per brief §53 |
| `src/server/db/schema/index.ts` | create | Barrel re-export |
| `src/server/auth/index.ts` | create | `betterAuth()` config per D6 |
| `src/app/api/auth/[...all]/route.ts` | create | Better Auth handler mount |
| `src/app/api/setup/route.ts`, `src/app/setup/page.tsx` | create | Zero-user bootstrap; 404 when a user exists |
| `src/server/auth/with-auth.ts` | create | `withAuth(handler)` — session + ownership resolution (D1) |
| `src/app/api/health/route.ts` | create | Health endpoint |
| `src/lib/query/client.ts`, `provider.tsx`, `keys.ts` | create | QueryClient defaults, provider, key-factory conventions |
| `src/lib/table/params.ts` | create | Server-side page/filter/sort codec + Zod parse |
| `src/server/ai/gateway/types.ts` | create | `AiGateway` interface + role config |
| `src/server/ai/gateway/fake-gateway.ts` | create | Deterministic fake — written first |
| `src/server/ai/gateway/omnirouter-gateway.ts` | create | OpenAI-compatible client |
| `src/server/ai/gateway/index.ts` | create | Factory keyed on `ENABLE_AI` |
| `Dockerfile`, `.dockerignore`, `docker-compose.yml`, `docker-compose.test.yml`, `.env.example` | create | Self-hosting |
| `vitest.config.ts`, `tests/setup.ts`, `tests/integration/harness.ts` | create | Unit + template-DB harness (D8) |
| `playwright.config.ts`, `e2e/smoke.spec.ts` | create | Boot + health + setup smoke |
| `docs/*.md` (11 stubs), `docs/DECISIONS/0001–0012` | create | Brief §72; stubs only |
| `README.md` | create | Clone → env → compose up |

## Implementation steps

1. **Scaffold + toolchain.** `pnpm init`, Next.js App Router, TS strict (`strict`, `noUncheckedIndexedAccess`), ESLint, Prettier, Tailwind, shadcn/ui init, Lucide. `next.config.ts` → `output: "standalone"`. Wire all twelve pnpm scripts now, even where they no-op, so the gate exists from commit one.
2. **Env validation.** `src/env.ts` — Zod schema over brief §66 vars, `import "server-only"`, parse at module load, throw with the offending var named. Write `.env.example` with no real values.
3. **DB client + extensions migration.** `drizzle.config.ts`; `drizzle-kit generate --custom` → `0000_extensions.sql` with `vector` + `pg_trgm`. Drizzle client on `node-postgres`, server-only.
4. **Auth.** Generate Better Auth Drizzle schema via its CLI, commit under `src/server/db/schema/auth.ts`. Configure per D6. Mount `[...all]` route. Build `/setup` + its route handler: inside one transaction, count users; if `> 0` return 404; else create via Better Auth server API. Add `withAuth` wrapper and route protection.
5. **Health + query/table foundations.** `/api/health`. `lib/query` defaults (retry policy, staleTime) and key-factory convention doc-comment. `lib/table/params.ts` codec with unit tests — first real unit tests in the repo.
6. **AI gateway shell.** `AiGateway` interface (brief §4 methods). `FakeGateway` first, deterministic. Then `OmniRouterGateway` against `/v1/chat/completions` + `/v1/embeddings`, reading the four logical role vars. `ai_runs` table. Factory returns Fake when `ENABLE_AI=false` or gateway vars absent. No callers this phase.
7. **Docker.** Multi-stage `Dockerfile`: deps → build → runtime (standalone, non-root user, ffmpeg installed). `docker-compose.yml`: `web` + `postgres` (`pgvector/pgvector:pg17`), healthchecks both, `restart: unless-stopped`, named volumes `pgdata`/`media` with `CYCLEFIT_DATA_PATH`/`CYCLEFIT_MEDIA_PATH` bind overrides, `CYCLEFIT_PORT` mapping, no privileged mode, no docker socket, postgres unpublished. `docker-compose.test.yml`: pgvector only, deterministic host port.
8. **Test harness.** Vitest projects `unit` + `integration`. Integration global setup: bring up the test container if down, migrate once into `cyclefit_template` keyed by a hash of `drizzle/`, then per-file `CREATE DATABASE test_<id> TEMPLATE cyclefit_template` and drop after — all via `node-postgres` (D8). Playwright config against `next build && next start`. One smoke spec: boot → health → first-user setup → second signup refused.
9. **Docs + ADRs.** Eleven doc stubs per brief §72. ADRs 0001–0012 transcribing D1–D12 headlines with rationale pointers. `README.md` with the clone→compose flow.

## Todo list

- [ ] Scaffold Next.js + TS strict + lint/format/Tailwind/shadcn + twelve pnpm scripts
- [ ] `src/env.ts` Zod server-only env validation + `.env.example`
- [ ] Drizzle client + `0000_extensions.sql` (`vector`, `pg_trgm`)
- [ ] Better Auth per D6 + `/setup` zero-user gate + `withAuth`
- [ ] `/api/health` + `lib/query` + `lib/table` codec (with unit tests)
- [ ] `AiGateway` + `FakeGateway` + `OmniRouterGateway` + `ai_runs`, no callers
- [ ] Dockerfile + docker-compose.yml + docker-compose.test.yml + .dockerignore
- [ ] Vitest unit/integration projects + template-DB harness + Playwright smoke
- [ ] Eleven doc stubs + ADRs 0001–0012 + README

## Success criteria

- `pnpm verify` green.
- `pnpm db:migrate` green; `vector` and `pg_trgm` both present (assert via integration test query on `pg_extension`).
- `docker compose config` valid; `docker compose build` succeeds; `docker compose up -d` → both services healthy.
- `GET /api/health` → `{"status":"ok"}`.
- First-user setup succeeds; a second signup attempt is refused; `/setup` returns 404 once a user exists.
- `docker compose down && docker compose up -d` → the created user still exists (persistence proven).
- `pnpm test:e2e` smoke green.
- Missing a required env var fails boot with that var named — not a runtime 500 later.
- Zero domain tables exist. No `exercises`, `taxonomy_terms`, or `training_cycles` in the schema.

## Risk assessment

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Phase scope creep into taxonomy/domain | High | High | Success criteria include "zero domain tables". Reject any exercise/cycle work here. |
| `CREATE EXTENSION` denied | Low | High | pgvector image runs superuser; integration test asserts both extensions; documented in TRUENAS_DEPLOYMENT stub |
| Better Auth option names drift from docs | Medium | Medium | Generate schema via its CLI; verify `disableSignUp` exact option name at implementation time against current docs |
| Secure cookies fail only in prod behind proxy | Medium | High | `trustedProxyHeaders: true` + documented `x-forwarded-proto`/`host` requirement; assert in deployment doc checklist |
| Next standalone image missing runtime files | Medium | Medium | Verify by running the built image, not just building it |
| Template-DB harness flakiness under parallel Vitest | Medium | Medium | Unique db name per file; drop in teardown; deterministic container port, reuse not respawn |

## Security considerations

- `src/env.ts` is `server-only`; no `NEXT_PUBLIC_` exposure of gateway URL, key, or `DATABASE_URL`.
- `AI_GATEWAY_API_KEY` never reaches the client and is never logged. Gateway errors log status + task, never headers or body.
- No `.env` copied into the image (`.dockerignore`), no secrets in Compose literals — all via `.env`.
- Public registration permanently disabled; `/setup` self-closes on DB state, so there is no bootstrap token to leak.
- Non-root runtime user; no privileged mode; no docker socket mount; Postgres unpublished to LAN.
- `withAuth` resolves the user server-side. No client-supplied user id is ever trusted.
- Health endpoint leaks nothing beyond liveness.

## Next steps

Phase 1 — [Exercise knowledge base + write seam](phase-01-exercise-kb.md). Do not start it until every
success criterion above is met by an executed command.
