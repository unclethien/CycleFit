---
title: "Cycle review and deterministic next cycle — whole-app Phase 4"
description: "Personal records and e1RM rows, the core six review metrics, allowed actions with reasons, and a deterministic next cycle that activates with no model"
status: completed
priority: P1
effort: "7–9 engineering days, four waves"
tags: [cyclefit, review, progression, phase-4]
created: 2026-09-08
---

# Cycle review and deterministic next cycle

Child plan of whole-app
[Phase 4](../260824-1805-cyclefit-whole-app-implementation/phase-04-deterministic-engine-and-cycle-review.md).
The progression engine half of that phase already shipped through the openGym
port (`src/domain/progression/`, `docs/PROGRESSION_ENGINE.md`). What is left is
everything that consumes it after a cycle: records, the review, the allowed
actions and a next cycle a person can approve with `ENABLE_AI=false`.

## Outcome

When a 14-day cycle's window has closed, the user opens a review that shows
adherence, set completion, per-exercise progression status, load or e1RM trend,
average effort and stalls, each with a sentence explaining why. Personal records
and estimated one-rep maxes exist as rows, written when a workout finishes.
From the review, "Use deterministic plan" produces a draft of the next cycle
that keeps the previous structure and applies only the unblocked progression
decisions; approving it on the plan screen completes the old cycle and
activates the new one in one transaction. No model is involved anywhere.

## Constraints

- Deterministic only. Metrics, actions, explanations and the draft come from
  pure functions in `src/domain/`; the AI never computes any of it
  (PRODUCT_SPEC §16, §17). Same inputs, same outputs, tested.
- Additive schema only: four new tables, no change to any Phase 2–3 table
  (DATA_MODEL "Migration policy"). Back up (`scripts/backup.sh`) before
  migrating any database that holds real data; the e2e and test databases are
  migrated too (see the tooling notes in memory).
- The engine stays stateless: `progression_decisions` from DATA_MODEL is not
  created. `docs/PROGRESSION_ENGINE.md` already rules that nothing is
  persisted about a decision; the review's `allowed_actions` rows carry the
  decision, its reason and its explanation instead. DATA_MODEL is amended.
- Missed workouts are not failures (§17). A rest-day rotation moved a day, so
  adherence counts against the cycle's current days; an archived reset cycle
  gets no review; late recovered logs make a review stale and it is recomputed.
- Pain blocks progression: an exercise whose cycle carries a pain flag offers
  only `substitute_exercise`, `add_recovery` and `no_change` unblocked.
- No cron. The review is computed on demand from the review screen; the
  cycle's status changes only inside that user action or inside the approval
  of the next cycle.
- No provider calls in any test; CI stays model-free. No live smoke, phone,
  deployment or real-data claims.

## Non-goals

- Long-tail metrics (boredom, duration trend beyond the shorten signal,
  energy aggregates) beyond what the envelope carries; additive later.
- AI adaptation of the next cycle (whole-app Phase 5) and the inspiration
  action's pipeline (Phase 6): `introduce_inspiration_exercise` is emitted
  blocked with its reason.
- Editing the deterministic draft here; it is approved or discarded through
  the existing plan screen, which already edits drafts.
- Real-data validation of the first review: that is the dogfood gate and stays
  unchecked until the user has fourteen days of logs.

## Phases

| #   | Phase                                                                                         | Status   |
| --- | --------------------------------------------------------------------------------------------- | -------- |
| 1   | [Schema and contracts](./phase-01-schema-and-contracts.md)                                    | Complete |
| 2   | [Metrics, actions and records domain](./phase-02-metrics-actions-and-records-domain.md)       | Complete |
| 3   | [Review services, routes and next cycle](./phase-03-review-services-routes-and-next-cycle.md) | Complete |
| 4   | [Review interface, journeys and docs](./phase-04-review-interface-journeys-and-docs.md)       | Complete |

Dependencies: 1 → 2 → 3; 4 runs alongside 3 against the contract phase 1 fixes.
Phase 2 is three parallel agents on disjoint directories.

## Acceptance

- [x] `personal_records` and `estimated_1rms` rows appear when a workout finishes, from the ported `one-rm` functions, with categories per modality; a backfill script fills them for sessions already logged.
- [x] Adherence and set completion on a seeded 14-day cycle equal the hand-computed values written in the test, including a rest-day rotation and a DST change inside the window (America/Chicago).
- [x] Every one of the thirteen action kinds is emitted for a reviewed cycle with a reason code and an explanation; blocked actions carry reasons; a pain-flagged exercise offers only substitute, recovery and no change.
- [x] Every reason code has an explanation template (exhaustiveness test).
- [x] With `ENABLE_AI=false`, the deterministic draft is produced from the review, approved on the plan screen, and the new cycle is active while the old one is completed, in a browser journey.
- [x] Zero migrations touch Phase 2–3 tables; `pnpm verify` green from a worktree build; integration once.
- [x] Docs updated: PRODUCT_SPEC §16/§27, DATA_MODEL, PROGRESSION_ENGINE, parent Phase 4 rows. Real-data validation left unchecked.

## Checkpoint 2026-09-08

Delivered in six commits on `main`: `4d2acd4` schema and contract, `41246a6`
domain (records, metrics, actions, draft builder), `9ad8840` services and
routes, `c69bcf2` screen, journeys and docs, `8aaf0f0` and `db3c74c` the two
fixes the browser suite forced (gate context, weekday rotation). Gates: prettier,
lint, typecheck, unit+dom 155 files / 2049 tests, integration once 46 files /
763 tests, standalone build and 55 Playwright journeys from a worktree at
`db3c74c`. Databases dev/test/e2e at 18 migrations; dev dumped first.
Open: the real-data review after fourteen days of the user's own logs; a
phone check of the review screen; `AllowedAction.kind` in the planning
contract stays `string` because a gateway fixture uses kinds outside the
thirteen; two engine helpers restated in `src/domain/records/` for the Node
backfill; `findReviewEvidence` runs several queries per review.
