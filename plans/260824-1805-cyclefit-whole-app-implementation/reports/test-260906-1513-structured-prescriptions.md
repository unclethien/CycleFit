---
type: tester
date: 2026-09-06
---

# Structured-prescription verification

## Summary

The [bounded prescription slice](../structured-prescriptions.md) adds generated
groups and optional individual set instructions through the editor, database,
snapshot and offline logger. No live AI calls or active workout rewrites.

## Verification

| Check                                                   | Result                                                          |
| ------------------------------------------------------- | --------------------------------------------------------------- |
| Unit/component suite                                    | 126 files, 1,573 tests passed; final run 10.88 seconds          |
| Full integration suite                                  | 30 files, 501 tests passed; final run 106.56 seconds            |
| Duration-save regressions                               | Focused cycle-builder route suite: 37 tests passed              |
| Typecheck / lint                                        | Passed                                                          |
| Changed tracked source/test formatting; diff whitespace | Passed                                                          |
| Webpack production build + Serwist                      | Passed; 89 precache URLs, 1.61 MB                               |
| Independent code review                                 | Two duration findings fixed; re-review found no remaining issue |
| Owning docs/plan local links                            | Eight files checked, no broken local links                      |

Default Turbopack build remains previously environment-blocked on port binding;
the webpack result is not a claim that `pnpm verify` passed. Serwist emitted a
nonfatal local update-check/config-store permission warning. No coverage
percentage, Playwright run, real phone test or deployed-provider test is claimed.

Coverage includes strict nested-load rejection, legacy v1 draft parsing,
unknown-version snapshot fallback, ordered/count-matched targets, unilateral
role materialization, recorded-value precedence, matching-role history, cached
logger cues, incompatible-modality cue hiding, generated group consistency,
omission-safe writes, explicit clearing, activation/snapshot round-trip and
active-cycle rejection. Existing operation formats and timer behavior remain.

## Review findings and corrections

- Derived estimates could exceed the editor's 600-minute bound and create an
  unreadable draft. POST/PUT now validate computed estimates and roll back with
  400 instead of persisting them.
- Clearing the final sequence/group stopped recalculation and retained stale
  estimates. Every draft save now derives its estimate from current targets,
  groups and canonical laterality; client estimates are not authoritative.
- Local edge-case review found warm-ups inheriting working-set historical load.
  Historical prefill now matches warm-up/working role before side/set number.

## Local migration and recovery

Migration [0013](../../../drizzle/0013_planned-set-prescriptions.sql) adds only
nullable JSONB, without a backfill. Applied to the verified local development
and test databases on localhost:5433 after custom-format backups; dump catalogs
were checked with `pg_restore --list` (292 listing lines each).

Private temporary recovery directory:
`/private/tmp/cyclefit-prescriptions-backup.LL1NKM/` contains `cyclefit.dump`
and `cyclefit-test.dump`. These are outside the repository, not durable backup
storage, and no restore drill was performed. No TrueNAS database was changed.

Rollout needs the additive column and compatible readers/server before new
writers. Rollback retains the column and omission-preserving server/readers;
disable writers, never discard prescriptions or queued operations.

## Scope and next steps

OmniRouter remains the planner; local Qwen is still research-only. No model
configuration, knowledge publication, deployment, commit or push. Existing
dirty work and the user's development server were preserved.

Full-plan sweep: completed phases remain historical records; Phase 3's combined
knowledge/grounding/compatibility gates stay open. The existing Phase 2
frontmatter/table discrepancy is not used to claim more completion. Phase 4/5
assumptions already require checking extended prescriptions before adaptation;
no review-driven progression or allowed-action generation was added here.

Next: qualified evidence/policy review and the remaining knowledge publication,
retrieval and grounding work. Frequency/group/per-set mechanics do not establish
physiological workload/recovery policy. No new product decision blocks this
bounded implementation; real-device and dogfood gates remain deferred.
