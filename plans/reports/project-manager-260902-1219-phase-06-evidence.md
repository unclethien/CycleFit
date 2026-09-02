# Phase 6 Completion Evidence

Status: completed on 2026-09-02.

## Outcome

All 18 accepted Phase 2/3 review findings and every Phase 6 verification gate
are closed. The seeded fresh-empty-cache history regression and the corrected
no-manual-reload browser journey now pass. The remediation plan is complete;
the parent whole-app plan remains in progress with its existing deferrals.

## Finding Traceability

| #   | Finding                            | Named passing proof                                                                                                                                                                                                                                                                                                                        |
| --- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Terminal mutation/status reversal  | `tests/integration/workout-ops-appliers.test.ts`: finish/set serialization plus generated post-finish/post-abandon mutation matrix.                                                                                                                                                                                                        |
| 2   | Expired-auth recovery              | `tests/dom/reauthentication-prompt.test.tsx`, `tests/dom/sync-engine-provider-reauthentication.test.tsx`, and `tests/integration/offline-drain.test.ts`: same-user resume, cancellation, unverifiable session, expired session, and cross-user refusal.                                                                                    |
| 3   | Per-group snapshot refresh         | `tests/dom/offline-sync-engine.test.ts` and `tests/integration/offline-drain.test.ts`: completed group refreshes before a later independent group fails; partial groups do not refresh.                                                                                                                                                    |
| 4   | Set modality/laterality validation | `tests/integration/workout-ops-appliers.test.ts`: per-modality invalid-field matrix, effort-scale coherence, bilateral/unilateral-side rejection, and canonical metadata lock proof.                                                                                                                                                       |
| 5   | Planned-start coherence            | `tests/integration/workout-ops-appliers.test.ts`: draft/completed/archived cycle, inactive exercise, missing/extra/duplicate/cross-day row, mismatched exercise, and malformed set-tree rejection.                                                                                                                                         |
| 6   | Substitution compatibility         | `tests/integration/workout-ops-appliers.test.ts`: missing, inactive, different-modality, and different-laterality substitute rejection.                                                                                                                                                                                                    |
| 7   | Draft activation revalidation      | `tests/integration/cycle-builder-route.test.ts`: missing day, rest-day, cross-day group, stored-position, target, retired-exercise, and retirement-race checks.                                                                                                                                                                            |
| 8   | Bodyweight snapshots               | `tests/unit/active-session.test.ts`, `tests/integration/workout-snapshot.test.ts`, and `tests/dom/set-modality-rows.test.tsx`: cached/latest queued measurement resolution and complete/edit capture.                                                                                                                                      |
| 9   | Unilateral pair durability         | `tests/dom/unilateral-set-operations.test.ts` and `tests/unit/active-session.test.ts`: atomic add/remove rollback and whole-pair projection from either remaining operation.                                                                                                                                                               |
| 10  | Immutable, complete history        | `tests/integration/session-history.test.ts` and `tests/unit/session-display.test.ts`: catalog mutation, deleted-cycle day name, bodyweight, added/assisted load, laterality, and explicit RIR/RPE.                                                                                                                                         |
| 11  | History convergence                | `tests/dom/history-unsynced.test.tsx`: seeded fresh-empty-cache regression proves the completed row replaces stale intermediate history. `e2e/offline-workout.spec.ts`: offline finish drains and appears completed without manual reload.                                                                                                 |
| 12  | Today aggregate sync state         | `tests/dom/today-sync-badge.test.tsx` and `tests/unit/offline-sync-status.test.ts`: initializing, saved, saving, pending, offline, failed, count, and recovery controls.                                                                                                                                                                   |
| 13  | Taxonomy-bearing embedding input   | `tests/unit/backfill-embeddings-contract.test.ts` and `tests/unit/embeddings.test.ts`: qualified deterministic taxonomy SQL plus fixed-order muscle, equipment, and pattern text.                                                                                                                                                          |
| 14  | Embedding index/model identity     | `tests/unit/embeddings.test.ts`: exact indexed permutation reorder; mixed, duplicate, out-of-range, negative, and fractional index rejection; configured-model mismatch rejection.                                                                                                                                                         |
| 15  | Bounded embedding cancellation     | `tests/unit/embeddings.test.ts`: endpoint timeout/fallback, body-read timeout, caller abort, and no fallback after caller cancellation.                                                                                                                                                                                                    |
| 16  | Nonempty custom slugs              | `tests/integration/exercise-create.test.ts`, `tests/unit/exercise-import-normalization.test.ts`, `tests/dom/custom-exercise-form.test.tsx`, and `e2e/library.spec.ts`: deterministic punctuation/non-Latin fallback plus create route/form journey.                                                                                        |
| 17  | Exact workbook extent              | `tests/integration/exercise-import.test.ts`: short B:AF extent, leading column A, adjacent AG, and later AH data all fail before knowledge-base writes.                                                                                                                                                                                    |
| 18  | Singleton user provenance          | `tests/unit/user-source-rollout-contract.test.ts` and `tests/integration/exercise-create.test.ts`: owner repoint/index/rollback/re-contract contract plus concurrent distinct-name creation. Restored pre-migration proof consolidated two sources and repointed `exercises`, `exercise_media`, and `external_references` to one survivor. |

Independent code re-review: `DONE`, no findings.

## Data and Migration Proof

| Gate           | Evidence                                                                                                                                                                                                                                                                          |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backups        | `/private/tmp/cyclefit-dev-pre-phase6-20260902.dump` (63M), `/private/tmp/cyclefit-embeddings-pre-phase6-20260902.dump` (62M), `/private/tmp/cyclefit-test-pre-phase6-20260902.dump` (109K), and `/private/tmp/cyclefit-e2e-pre-phase6-migrations-20260902.dump` (110K) verified. |
| Migrations     | Development, test, and e2e databases reached all 10 migrations (`0000`-`0009`); schema/history/source invariants passed.                                                                                                                                                          |
| Corpus         | Full `--all` regeneration wrote 3,240 vectors in 1,459.1 seconds. Post-run dry-run reported 3,240 current, 0 stale, no duplicate or missing hashes, model `qwen3-embedding:8b`, width 4,096.                                                                                      |
| Restore safety | `restore.sh` stops web after confirmation and before destructive reset, restore, migration, media restore, and restart. Syntax and contract gates passed.                                                                                                                         |

## Final Quality Gates

| Gate                | Result                                                                              |
| ------------------- | ----------------------------------------------------------------------------------- |
| Focused unit/DOM    | 247 passed.                                                                         |
| Focused integration | 273 passed.                                                                         |
| Full unit/DOM       | 66 files, 755 tests passed.                                                         |
| Full integration    | 21 files, 393 tests passed.                                                         |
| E2E                 | 30/30 passed.                                                                       |
| Production          | Webpack build and Serwist passed; 74 URLs, 1.44 MB precached.                       |
| Static/tooling      | Bash syntax, format, lint, typecheck, Drizzle check, and `git diff --check` passed. |
| Documentation       | Final audit `DONE`; no findings and no documentation changes required.              |

## Unresolved Questions

None.
