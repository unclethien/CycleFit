# 0005 — Substitute placeholder env during `next build`

Date: 2026-08-24 · Phase 1 · Status: accepted

## Decision

`src/server/env.ts` substitutes placeholder values when
`NEXT_PHASE === "phase-production-build"`. Runtime validation is unchanged.

## Why

`src/server/env.ts` validates at module evaluation so a misconfigured instance
fails at boot rather than mid-workout. But `next build` imports every route
module to collect page data, which reaches `env.ts` — so a build demanded a
complete, valid environment including `AUTH_SECRET` and `DATABASE_URL`.

The alternatives were both worse: bake real secrets into a Docker build layer,
or make validation lazy and give up fail-fast-at-boot.

Only compilation is exempt. The server process starts outside the build phase
and re-runs the real validation, so a misconfigured deploy still fails
immediately and loudly. Confirmed empirically: `NEXT_PHASE` is set to
`phase-production-build` throughout `next build`, and the container refuses to
start on a bad environment.

## Related fix — empty-string variables

The same module drops variables that are **present but empty**. docker-compose
writes `FOO: ${FOO:-}` as `""` rather than leaving it unset, and Zod's
`.optional()` only accepts `undefined` — so the first real compose boot failed
with `AI_GATEWAY_BASE_URL must be an absolute URL` despite `ENABLE_AI=false`.

Required variables that arrive empty are now reported as missing, which is both
truer and clearer than a format complaint.

Regression test: `tests/unit/env.test.ts`.
