---
title: "Fix Phase 1 review findings"
status: completed
priority: P1
created: 2026-09-01
---

# Fix Phase 1 review findings

## Outcome

Repair the accepted Phase 1 foundation findings so local setup and the upcoming
TrueNAS deployment behave as documented, without changing database schemas,
stored data, or application API response contracts.

## Constraints

- Preserve localhost HTTP support for WebAuthn development; deployed origins
  must be valid HTTPS origins.
- Keep the existing standalone Docker and Serwist architecture.
- Backward-compatible environment names and CLI commands.
- Update only the smallest owning documentation surfaces.
- Do not commit, push, deploy, or run a physical-device smoke test.

## Non-goals

- Phase 2 or Phase 3 code review.
- AI first-cycle work, Phase 3 D6, or TrueNAS installation.
- Database migrations or data changes.

## Work

- [x] Harden passkey environment validation and add regression tests.
- [x] Require a deploy-specific service-worker revision in Docker builds.
- [x] Verify uncached-navigation fallback behavior and make document caching
      policy explicit.
- [x] Load `.env` / `.env.local` for host-side Node CLI commands.
- [x] Make restore preflight and old-schema recovery exact and safe.
- [x] Correct TrueNAS runtime ownership guidance.
- [x] Reconcile stale README status and workbook licensing claims.
- [x] Run focused tests, broader verification, e2e coverage, and pending-diff
      review.

## Acceptance criteria

- Invalid non-localhost HTTP, IP RP ID, path-bearing, or mismatched passkey
  origins fail at environment load; valid localhost and HTTPS configs pass.
- The documented Docker build path cannot silently emit a `dev` precache
  revision.
- An uncached document navigation while offline renders `/~offline`.
- `pnpm db:migrate` can consume the documented local env files without manually
  exporting `DATABASE_URL`.
- Restore validates every input before mutation and removes schema objects that
  are absent from an older dump before replaying newer migrations.
- TrueNAS ownership commands match the image's actual runtime UID.
- README describes the current implementation and tracked-workbook constraint.
- Focused regressions, every non-build `pnpm verify` stage, an equivalent
  production build, and relevant e2e pass.

## Validation

- Focused Vitest tests for env, CLI env loading, compose revision contract, and
  restore script structure.
- Playwright PWA fallback journey against the standalone production artifact.
- `pnpm verify` and local pending-change review.

## Risks and rollback

- Over-strict origin validation could reject a legitimate deployment; guard the
  documented localhost and public-HTTPS configurations explicitly.
- Resetting the public schema is destructive by design; keep the existing
  confirmation gate and make the reset part of the already-authorized restore
  path only.
- Service-worker routing changes can hide real navigation errors; scope the
  explicit route and fallback matcher to document requests.
- Rollback is the inverse patch; no migration or data rollback is required.

## Completion evidence

- Focused unit regressions: 32 tests passed across environment, image revision,
  CLI env loading, restore safety, and service-worker routing contracts.
- Full unit/DOM gate: formatting, lint, typecheck, and 688 tests passed.
- `pnpm verify` reached `next build` but Turbopack twice failed because the
  execution sandbox denied its internal port bind. The supported webpack build
  path and the subsequent Serwist production build both passed.
- PWA Playwright suite: 10 tests passed against the standalone production
  artifact, including uncached fallback and precached-shell navigation.
- Integration suite: 320 tests passed after backing up the isolated test
  database to `/private/tmp/cyclefit-test-pre-phase1-fix.dump`.
- Shell syntax, Compose interpolation, formatting, and pending-diff review all
  passed with no remaining findings.
- The original offline-fallback finding did not reproduce against the original
  worker because Serwist's final same-origin default route matches navigations.
  The explicit navigation route remains as policy hardening so arbitrary HTML
  is never added to the generic runtime cache.
