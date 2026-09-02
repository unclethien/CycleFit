# Phase 2/3 Remediation Summary

Status: completed and verified on 2026-09-02.

## Outcome

Closed all 18 accepted Phase 2/3 review findings and completed Phase 6 data
repair. Planned workouts remain restricted to the user's active cycle. Detailed
finding-to-test traceability lives in the
[Phase 6 completion evidence](./project-manager-260902-1219-phase-06-evidence.md).

## Fixed

- Server write integrity: terminal workouts reject later mutations and status
  reversal; planned starts, substitutions, cycle activation, set modality, and
  laterality are validated against authoritative server state.
- Offline recovery: queues are isolated by user, expired sessions can resume
  only after same-user verification, successful groups refresh independently,
  and Today reports aggregate initializing/saved/saving/offline/failed state.
- History convergence: History forces a post-mount IndexedDB read and performs
  one loop-safe server refresh after a queued terminal operation drains. This
  covers both delivery-before-navigation and navigation-before-delivery without
  a manual page reload or merging local queue rows into server history.
- Workout fidelity: known bodyweight is captured, unilateral add/remove stays
  atomic and projects complete pairs, and finalized history preserves performed
  exercise metadata, measurements, laterality, and effort values.
- Exercise knowledge base: embedding text includes taxonomy, indexed responses
  and configured model identity are validated, requests have bounded
  cancellation, custom exercise slugs never collapse to empty, workbook extent
  checks cover data outside the expected range, and user-source provenance is
  singleton-safe under concurrency.
- Operations: history/source migrations are reversible, restore stops the web
  writer before database replacement, migration replay precedes restart, and
  named-volume media restore avoids starting dependent services.

## Data Work

- Applied and verified migrations `0000` through `0009` in development, test,
  and E2E databases.
- Regenerated all 3,240 exercise embeddings with `qwen3-embedding:8b` at 4,096
  dimensions.
- Post-run audit: 3,240 current, 0 stale, 100% coverage, no missing or duplicate
  hashes.
- Verified pre-change backups:
  - `/private/tmp/cyclefit-dev-pre-phase6-20260902.dump` (63M)
  - `/private/tmp/cyclefit-embeddings-pre-phase6-20260902.dump` (62M)
  - `/private/tmp/cyclefit-test-pre-phase6-20260902.dump` (109K)
  - `/private/tmp/cyclefit-e2e-pre-phase6-migrations-20260902.dump` (110K)

## Verification

- Focused final regression gate: 107 unit/DOM tests passed, including the
  fresh-but-wrong React Query cache race and both History/drain orderings.
- Full unit/DOM: 66 files, 755 tests passed.
- Full integration: 21 files, 393 tests passed.
- Full Playwright: 30/30 passed; offline finish appears in History without a
  post-navigation manual reload.
- Production: Next.js Webpack build passed; Serwist precached 74 URLs totaling
  1.44 MB.
- Static/tooling: format, lint, typecheck, Drizzle metadata, restore shell
  syntax, and `git diff --check` passed.
- Independent code review: passed with no findings after the cache-timing race
  was fixed. Documentation audit: no additional evergreen-doc change required.

## Deferred Whole-App Scope

AI first-cycle generation, rescheduling, D6 polish, TrueNAS deployment,
physical-device testing, and dogfooding remain outside this remediation. The
whole-app plan remains in progress; this remediation no longer blocks it.

## Unresolved Questions

None.
