---
title: "Workout refresh and enhancements"
description: "Novelty-driven accessory refresh at cycle review, a Strong CSV history importer, records and trend analytics, opt-in Web Push, and four more progression strategies"
status: completed
priority: P1
effort: "2w"
tags: [review, planner, imports, stats, push, progression]
created: 2026-09-09
---

# Workout refresh and enhancements

Child plan of whole-app
[Phase 7](../260824-1805-cyclefit-whole-app-implementation/phase-07-workout-refresh-and-enhancements.md).
The parent phase's revision log (2026-09-09) records what the pass found; this
plan is the design that came out of it. The user chose the refresh system plus
all four enhancements; the wger importer stays out.

## Overview

Six phases in two waves. Phase 1 lands every schema change as one migration
and the shared flags so five feature agents can then work in parallel with
disjoint files. Each feature phase is independently shippable and none blocks
another.

1. Foundations — migration `0019`, env flags, dependencies, e2e reset.
2. Refresh — boredom and preference signals into the review, a deterministic
   eligibility classifier, a `refresh_exercise` allowed action with ranked
   candidates, the planner block and gate, explanations.
3. Strong CSV importer — `WorkoutImporter { detect, parse }`, mapping review,
   zero silent drops.
4. Analytics — records timeline, per-exercise e1RM trend with records, weekly
   volume per region.
5. Web Push — VAPID, subscriptions, topic preferences, five topics, the
   service-worker listeners.
6. Progression strategies — `percentage_based`, `training_max`,
   `volume_progression`, `wave_531` as engine policies.

## Revision pass (what the parent assumed vs what is true)

- `user_profiles.novelty_preference` exists and reaches `PlannerProfile`, but
  only the first-cycle prompt reads it. The next-cycle prompt, the allowed
  actions and the gates ignore it.
- `user_exercise_preferences` exists (favorite, disliked, interestScore,
  noveltyScore, timesPerformed, lastPerformedAt, lastSuggestedAt) and has no
  writer anywhere. Phase 2 adds the writers; nothing is assumed populated.
- `cycle_reviews.metrics` is a versioned strict envelope (version 1);
  `REASON_CODES` and `ALLOWED_ACTION_KINDS` are closed lists mirrored by a
  pgEnum. Adding a kind is a migration; adding metrics is a version bump.
- Skips: sessions are `active|completed|abandoned`; a planned exercise with no
  completed set in a completed session is the only honest "skipped" signal.
  Rest-day rotation moves days and must not count (parent revision 2026-09-07).
- Records: `personal_records` (six categories, current best only) and
  `estimated_1rms` (per set) exist since `0017`; no screen lists them.
  `src/features/stats` already draws heatmap, tiles, muscle balance by sets and
  a per-exercise e1RM/duration/reps line. Missing: a records timeline, record
  history over time, weekly volume per region.
- Push: `docs/DATA_MODEL.md` fixes `push_subscriptions`; no table, no
  `web-push` dependency, no listeners in `src/app/sw.ts`, no scheduler.
- Imports: `import_runs.kind` already has `workout_history`; there is no
  per-user run, no row table for workout rows, no CSV parser, and
  `workout_sessions.cycle_id`/`workout_day_id` are already nullable for ad-hoc
  sessions.
- Progression: five engine policies (`off|linear|greyskull|double|time`), seven
  planned-exercise strategies mapped onto them; `one-rm.ts` has no training max.

## Goals

| #   | Goal                                                                                                   | Priority |
| --- | ------------------------------------------------------------------------------------------------------ | -------- |
| 1   | A `fresh` lifter sees at least one explained accessory refresh at review; a `consistent` one sees none | P1       |
| 2   | Pain-flagged, disliked, equipment-invalid or already-planned exercises never appear as candidates      | P1       |
| 3   | A Strong export imports every row: session, mapped, queued for mapping or reported — never dropped     | P1       |
| 4   | Records, e1RM history and weekly volume per region are visible in Stats                                | P2       |
| 5   | Web Push is opt-in per topic, works from an installed PWA, and the app is whole without it             | P2       |
| 6   | Four more strategies produce prescriptions through the same engine, gates and editor                   | P2       |

## Design contracts

### Refresh (phase 2)

- Roles: `src/domain/review/exercise-role.ts` classifies a planned exercise as
  `compound` when its rank-1 movement pattern is one of the bilateral loaded
  patterns the template plans around (read the seeded slugs; squat, hinge, the
  horizontal and vertical push and pull) and it carries load; everything else
  is `accessory`. Compounds are never refresh candidates.
- Signals, per exercise, added to `reviewExerciseMetricsSchema` under
  `REVIEW_METRICS_SCHEMA_VERSION = 2`: `role`, `tenureCycles` (consecutive
  earlier cycles of this user that planned the exercise, read from the cycles
  table, capped at 9), `skippedSessions` (completed sessions whose day planned
  the exercise and logged no completed set), `disliked`, `favorite`,
  `interestScore | null`. Rest rotations change dates, not day membership, so
  they do not count as skips.
- Eligibility (`src/domain/review/refresh-eligibility.ts`,
  `classifyRefresh(input): { verdict: "keep" | "refresh" | "blocked"; reasonCode }`):
  `blocked` when pain (`status === "pain"` or `painSessions > 0`); `keep` for
  every compound (`compound_preserved`), for `consistent`
  (`novelty_consistent`) and when nothing below fires (`refresh_not_due`);
  `refresh` for an accessory when `disliked` (`refresh_due_disliked`), when
  `skippedSessions >= 2` and at least half its sessions (`refresh_due_skipped`),
  or when `tenureCycles >= { balanced: 3, fresh: 2, experimental: 1 }`
  (`refresh_due_tenure`). A favorite is never due for tenure.
- Action: new kind `refresh_exercise`, scope `exercise`, one per accessory
  planned exercise. `proposed` is `refreshProposalSchema`:
  `{ candidates: [{ exerciseId, name, sets, repMin, repMax, source: "inspiration" | "catalog", why: ReasonCode }] }`
  (max 5). Ranking: approved inspiration exercises with the same rank-1 pattern
  first (by `interestScore` desc), then catalog exercises from
  `findPlanningCandidates` (equipment, restrictions, experience already applied)
  sharing pattern and primary muscle; excluded: pain-flagged, disliked, already
  planned in the cycle, suggested in the previous review (`lastSuggestedAt`
  inside the last cycle window). Empty ranking blocks with
  `no_refresh_candidates`. Blocked verdicts carry their reason. Sets and reps
  copy the outgoing exercise's targets clamped to `PLANNED_TARGET_BOUNDS`.
- Planned-exercise source `refresh` (enum value from phase 1). Gate 13 accepts a
  `refresh` row only when its `allowedActionId` names an unblocked
  `refresh_exercise` action, its `exerciseId` is in that action's candidates and
  the action's own exercise is absent from the draft. Its `explanation` is the
  swap's rationale; the deterministic draft writes
  `explain(reasonCode)` there. The deterministic next cycle applies the
  top-ranked candidate for every unblocked refresh action; the model may pick
  any listed candidate or keep the exercise.
- Prompt: `next-cycle-v1` gains a `refresh` block (the user's novelty
  preference in words, each refresh action with its candidates and why it is
  due, and the rule that a refresh row needs the action id, a `refresh` source type
  and a one-sentence explanation naming the replaced exercise).
  Version id becomes `next-cycle-v2`.
- Preference writers: finishing a session upserts `timesPerformed` and
  `lastPerformedAt` for each exercise with a completed set; approving an
  inspiration candidate (link, create, variant) upserts `interestScore = 1`;
  computing a review stamps `lastSuggestedAt` on every listed candidate;
  `PUT /api/exercises/[exerciseId]/preference` `{ favorite?: boolean; disliked?: boolean }`
  from a "Favorite" / "Not for me" pair on the exercise detail screen
  (`exercise-favorite`, `exercise-disliked`).
- Review screen: `review-action-refresh_exercise` cards list candidates with
  their source chip ("From your inbox" / "From the library"); plan diff shows
  "Refreshed for variety" on an `added` change with `sourceType: "refresh"`.

### Importer (phase 3)

- `src/server/imports/workouts/contract.ts`:
  `WorkoutImporter { id: "strong"; detect(text): boolean; parse(text, options: { unit: "kg" | "lb"; timeZone: string }): ParsedWorkoutFile }`
  where `ParsedWorkoutFile = { sessions: ParsedSession[]; rows: number; problems: ParseProblem[] }`,
  `ParsedSession = { startedAt: Date; title: string; durationSeconds: number | null; notes: string | null; exercises: [{ name: string; sets: [{ order, weightKg | null, reps | null, distanceM | null, seconds | null, rpe | null, notes }] }]; rowNumbers: number[] }`,
  `ParseProblem = { row: number; reason: "unparseable_date" | "missing_exercise" | "bad_number" | "unknown_column" }`.
  `src/server/imports/csv.ts` is an RFC 4180 parser (quotes, doubled quotes,
  newlines inside quotes, `,` or `;` delimiter sniffed from the header); no new
  dependency.
- Strong: detect by header. Both shapes are fixtures under `tests/fixtures/`:
  the comma export (`Date,Workout Name,Duration,Exercise Name,Set Order,Weight,Reps,Distance,Seconds,Notes,Workout Notes,RPE`)
  and the older semicolon export with `Weight Unit` / `Distance Unit` columns.
  Without a unit column the caller's `unit` applies; a unit column wins. A
  session is one (Date, Workout Name) pair; sets keep Strong's order; rest
  timers, warm-up markers and empty rows become `problems`, never exceptions.
- Persistence (`src/server/services/workout-import.ts`): one `import_runs` row
  per upload (`user_id`, `kind: workout_history`, `source_name: "strong"`,
  `file_hash`; a repeat hash for the same user is refused `already_imported`).
  Each parsed set becomes a `workout_import_records` row with `raw_data`,
  `row_number` and a status. Exercise names go through the matching ladder
  (`matchCandidate`, exact and alias rungs auto-map at score ≥ 0.95; the user's
  `exercise_name_mappings` win first); anything lower is `pending_mapping`.
  Sessions whose exercises are all mapped are written as `completed`
  `workout_sessions` with `cycle_id`/`workout_day_id` null, `import_run_id`
  set, `started_at`/`completed_at` from the file, one `exercise_logs` per
  exercise and `set_logs` marked completed; records are refreshed through
  `refreshSessionRecords` inside the same transaction. Sessions with a pending
  name wait; resolving a name (`POST /api/imports/[runId]/mappings`
  `{ sourceName, exerciseId | { createNew: { name, modality, movementPatternSlug } } }`)
  remembers the mapping and writes every waiting session that is now
  complete. `rows_seen = rows_created + rows_skipped + rows_failed + pending`
  holds on every run; a test asserts it.
- Routes: `POST /api/imports/workouts` (multipart, `.csv` ≤ 5 MB, `unit`
  field, 413 on size), `GET /api/imports/[runId]` (run, counts, pending names
  with the ladder's top matches), `POST /api/imports/[runId]/mappings`,
  `DELETE /api/imports/[runId]` (removes its sessions and records). Screen:
  `src/features/history/import-screen.tsx` at `/history/import` (link
  `history-import-link` from the history screen): file, unit, submit
  (`import-file`, `import-unit`, `import-submit`), then the run summary
  (`import-summary`), the pending list with a match picker per name
  (`import-mapping-<slug>`), and imported sessions appear in the history list
  with an "Imported" chip.

### Analytics (phase 4)

- Repository additions in `src/server/stats/repository.ts`:
  `readRecordTimeline(userId, { limit })` (personal records joined to exercise
  names, newest first, plus the set that achieved each), `readExerciseRecordHistory(userId, exerciseId)`
  (every `estimated_1rms` row over time, so the e1RM line shows its record
  markers from stored data rather than recomputing), `readWeeklyVolume(userId, since)`
  (sum of load × reps per ISO week per body region, over completed sessions).
- Routes under `src/app/api/stats/`: `records`, `volume`; `exercise/[id]`
  extended with record history. Query keys under `statsKeys`.
- Screens: Overview gains a "Records" tile and a `records-timeline` list
  (category label, exercise, value with unit, date); Body gains a
  `volume-trend` stacked weekly chart (4/8/12-week windows) beside the existing
  balance; Exercises marks record points on the e1RM line
  (`line-chart.tsx` already supports markers). Units follow the profile.
- Imported sessions (phase 3) flow in through the same tables; nothing here
  reads import tables.

### Push (phase 5)

- Env: `ENABLE_PUSH` (default false) requires `VAPID_PUBLIC_KEY`,
  `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` when true, following the `ENABLE_AI`
  `superRefine` pattern; `NEXT_PUBLIC_` is not used — the public key is served
  by `GET /api/push/vapid-key`. Docker Compose and `.env.example` pass the
  four through. `scripts/generate-vapid-keys.ts` prints a pair.
- Tables (phase 1): `push_subscriptions` as documented plus
  `expiration_time`; `notification_preferences` (user_id PK, one boolean per
  topic, `reminder_local_time`, `updated_at`); `push_deliveries` (id, user_id,
  topic, `dedupe_key` unique, `sent_at`, `status: sent|failed|expired`, `error`).
- Topics (`src/lib/push/contract.ts`): `rest_complete`, `workout_reminder`,
  `cycle_ending`, `ai_plan_ready`, `inspiration_analyzed`. Payload
  `{ topic, title, body, url, tag }`.
- Sending (`src/server/push/send.ts`, `web-push`): `sendToUser(userId, topic, payload, dedupeKey)`
  checks the topic preference, skips a duplicate `dedupe_key`, sends to every
  subscription, deletes subscriptions that answer 404/410, records a
  delivery row. Never awaited on a request path that must stay fast: callers
  use `after()` from `next/server`.
- Triggers, all in-process (there is no scheduler and this plan adds none):
  `ai_plan_ready` after `storeNextCycle` succeeds (dedupe by draft id);
  `inspiration_analyzed` when a processed inspiration reaches `needs_review`
  (dedupe by inspiration id); `cycle_ending` when a Today/plan read finds the
  active cycle ending within two days (dedupe by cycle id); `rest_complete`
  scheduled client-side through the service worker with a `showNotification`
  at the timer's deadline while the page is hidden (no server hop);
  `workout_reminder` sent when the app reads Today on a planned day after
  `reminder_local_time` with no session yet (dedupe by user + date). The
  reminder therefore fires only if some device opens the app; the settings
  copy says so.
- Service worker: `push` shows the payload, `notificationclick` focuses or
  opens `url`; `pushsubscriptionchange` re-posts the subscription.
- Settings: `src/features/settings/notifications-section.tsx` with a master
  "Enable notifications" row that calls `Notification.requestPermission()` on
  tap, subscribes with the served key and posts to `POST /api/push/subscriptions`;
  per-topic switches save to `PUT /api/settings/notifications`; `DELETE
/api/push/subscriptions` on turn-off. Hidden entirely when `ENABLE_PUSH` is
  false or the browser lacks `PushManager`; an uninstalled iOS Safari sees the
  install hint instead. Test ids `push-enable`, `push-topic-<topic>`.
- Tests: unit for the sender with an injected `webpush`-shaped double; DOM for
  the section states; e2e `e2e/push.spec.ts` in chromium with
  `ENABLE_PUSH=true` and a generated throwaway key pair from the Playwright
  config (`context.grantPermissions(["notifications"])`), asserting the
  subscription row lands and a topic toggle round-trips. A real device is not
  reachable from the suite and the parent's device criterion stays unchecked.

### Progression (phase 6)

- Strategies added to `PROGRESSION_STRATEGIES`, the pgEnum (phase 1), labels
  and descriptions: `percentage_based`, `training_max`, `volume_progression`,
  `wave_531`.
- Policies added to `Policy`: `percentage`, `tm`, `volume`, `wave`; `POLICIES_FOR.reps`
  lists them; `DELOAD_AFTER` entries; `POLICY_NAME` and `POLICY_DESC` copy.
- `one-rm.ts` gains `trainingMaxOf(best: BestEstimate | number, factor = 0.9)`.
  `planned_exercises.training_max_kg` (phase 1, nullable) is the override; when
  null the reference is the exercise's stored best e1RM
  (`estimated_1rms`), and with no history the policy returns `first` with
  `why` saying a reference is needed.
- Rules in `next-prescription.ts`: `percentage` prescribes the configured
  percentage of the reference (`percentOfMax` on `ExerciseConfig`, default
  0.75) and raises the reference by the unit increment when every set hits;
  `tm` is `percentage` over the training max with a 0.9 factor and a deload
  to 0.9 × TM after `DELOAD_AFTER.tm` misses; `volume` holds load and adds one
  set (to `MAX_SETS`) when every set hits, then adds load and drops back to the
  starting sets; `wave` cycles 5s → 3s → 1s → deload by the number of
  completed sessions for the exercise in the cycle at 65/75/85, 70/80/90,
  75/85/95 and 40/50/60 percent of TM with an AMRAP last set. Every rule stays
  inside `PLANNED_TARGET_BOUNDS` and the effort caps in `effort.ts`.
- Editor: `exercise-settings-sheet.tsx` lists the new strategies for loaded
  reps exercises only and shows a training-max field (`training-max`) for the
  two that use it; `edit-permissions.ts`, `labels.ts`, `plan-input.ts`,
  `plan-draft.ts` and the first-cycle validator accept the values; the planner
  prompt's strategy list names them.
- Tests: table-driven unit tests per policy in `tests/unit/progression-*.test.ts`
  (first session, up, hold, deload, bounds), a review-integration check that
  `assembleAllowedActions` produces sensible actions for each new policy.

## Phases

| #   | Phase                                                                                                           | Status    | Wave |
| --- | --------------------------------------------------------------------------------------------------------------- | --------- | ---- |
| 1   | [Foundations: schema, contracts and flags](./phase-01-foundations-schema-contracts-and-flags.md)                | Completed | A    |
| 2   | [Refresh signals, eligibility and review actions](./phase-02-refresh-signals-eligibility-and-review-actions.md) | Completed | B    |
| 3   | [Strong CSV workout importer](./phase-03-strong-csv-workout-importer.md)                                        | Completed | B    |
| 4   | [Analytics: records timeline and trends](./phase-04-analytics-records-timeline-and-trends.md)                   | Completed | B    |
| 5   | [Web Push notifications](./phase-05-web-push-notifications.md)                                                  | Completed | B    |
| 6   | [Progression strategies](./phase-06-progression-strategies.md)                                                  | Completed | B    |

Wave B starts once phase 1 is committed. Phases 2–6 run in parallel with the
ownership below; the controller runs the shared gates after the wave.

## File ownership (wave B)

| Phase | Owns                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 2     | `src/domain/review/**`, `src/domain/planning/validate-next-cycle.ts`, `src/domain/planning/deterministic-next-cycle.ts` (or where the engine draft lives), `src/lib/reviews/contract.ts`, `src/server/services/{cycle-review,ai-next-cycle,cycle-activation}.ts` (refresh paths only), `src/server/ai/prompts/next-cycle-v1.ts`, `src/server/ai/gateway/fake-gateway.ts` (new scenarios), `e2e/support/model-stub.mjs` (new scenarios), `src/server/repositories/{reviews,user-exercise-preferences}.ts`, `src/app/api/exercises/[exerciseId]/preference/**`, `src/features/reviews/**`, `src/features/exercises/` detail screen, `src/features/cycles/plan-diff-panel.tsx`, `src/lib/cycles/plan-diff.ts`, `e2e/refresh.spec.ts`, `docs/PRODUCT_SPEC.md` §8 §16 §18 and journey 38, `docs/AI_SAFETY.md`, `docs/AI_ARCHITECTURE.md`, `docs/DATA_MODEL.md` "Domain: reviews" and preferences paragraphs |
| 3     | `src/server/imports/csv.ts`, `src/server/imports/workouts/**`, `src/server/services/workout-import.ts`, `src/server/repositories/workout-imports.ts`, `src/app/api/imports/**`, `src/features/history/**`, `src/app/(app)/history/import/**`, `tests/fixtures/strong-*.csv`, `e2e/workout-import.spec.ts`, `docs/WORKOUT_IMPORT.md` (new), `docs/PRODUCT_SPEC.md` §26 and journey 36, `docs/DATA_MODEL.md` "Domain: imports"                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 4     | `src/server/stats/**`, `src/app/api/stats/**`, `src/features/stats/**`, `src/lib/query/keys.ts` (`statsKeys` only), `e2e/stats.spec.ts`, `docs/PRODUCT_SPEC.md` journey 34, `docs/FRONTEND_DATA_ARCHITECTURE.md` stats paragraph                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 5     | `src/server/push/**`, `src/lib/push/**`, `src/app/api/push/**`, `src/app/api/settings/notifications/**`, `src/features/settings/notifications-section.tsx`, `src/features/settings/preferences-screen.tsx` (mounting the section), `src/app/sw.ts`, `src/features/workouts/rest-timer.tsx` (worker message only), `src/server/services/{ai-next-cycle,inspirations}.ts` (one `after()` call each — coordinate with phase 2 by adding, never rewriting), `src/features/today/**` (cycle-ending and reminder triggers), `scripts/generate-vapid-keys.ts`, `playwright.config.ts` (push env), `e2e/push.spec.ts`, `docs/PWA.md` "Web Push", `docs/DATA_MODEL.md` "Domain: notifications", `docs/TRUENAS_DEPLOYMENT.md` env table, `docs/PRODUCT_SPEC.md` §21 and journey 35                                                                                                                               |
| 6     | `src/domain/progression/**`, `src/lib/cycles/{plan-input,labels}.ts`, `src/domain/planning/{edit-permissions,validate-first-cycle,template-first-cycle}.ts`, `src/server/ai/schemas/plan-draft.ts` (strategy enum only), `src/server/ai/prompts/first-cycle-v1.ts` (strategy list), `src/features/cycles/exercise-settings-sheet.tsx`, `tests/unit/progression-*.test.ts`, `docs/PROGRESSION_ENGINE.md`, `docs/PRODUCT_SPEC.md` §15 and journey 37                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

Shared files nobody in wave B edits: `src/server/db/schema/**`, `drizzle/**`,
`src/server/env.ts`, `package.json`, `e2e/support/reset-database.ts`,
`docker-compose*.yml`, `.env.example` — all phase 1. A wave-B agent that
needs a schema change stops and reports instead.

## Test doubles and journeys

- Fake gateway scenarios (phase 2): `next_cycle_plan` applies a listed refresh
  candidate with `sourceType: "refresh"`; `forged_refresh` names an exercise
  the action did not list; `refresh_declined` keeps the exercise. Model stub
  mirrors the first.
- Each wave-B agent runs the integration project against its own database
  (`cyclefit_test_p<N>`, created with `docker exec cyclefit-dev-postgres psql -U cyclefit -c 'create database cyclefit_test_p<N>'`
  and migrated with `DATABASE_URL=postgres://cyclefit:cyclefit@localhost:5433/cyclefit_test_p<N> pnpm db:migrate`),
  passing that URL to vitest. `cyclefit_test` is the controller's.
- Journeys appended to PRODUCT_SPEC §27 (numbered by list position as they
  landed): 34 records and trends in Stats, 35 push opt-in and a topic toggle,
  36 Strong import with a mapping, 37 a percentage strategy prescribing from a
  training max, 38 refresh at review.
  Specs: `e2e/refresh.spec.ts`, `e2e/workout-import.spec.ts`, `e2e/stats.spec.ts`,
  `e2e/push.spec.ts`, and phase 6 extends `e2e/planning.spec.ts`. All in the
  `chromium` project; written by the agents, executed by the controller from a
  worktree build.

## Success Criteria

- [x] Fake-gateway and journey evidence: `fresh` + a disliked accessory → one `refresh_exercise` action with candidates and an explanation on the diff; `consistent` → the action is blocked `novelty_consistent`; a compound is never listed
- [x] Gate tests: a `refresh` row naming an unlisted exercise, a pain-flagged exercise or a disliked exercise is `invalid`; the deterministic fallback lands
- [x] Both Strong fixtures import with `rows_seen` equal to the sum of outcomes; an unknown name waits in the mapping list and its session lands once mapped; a re-upload of the same file is refused
- [x] Records timeline, record-marked e1RM line and weekly volume render from seeded and imported sessions in the journey
- [x] With `ENABLE_PUSH=true` in the journey, enabling notifications stores a subscription and a topic toggle round-trips; with the flag off, the section is absent and every screen works
- [x] Each new strategy has table-driven prescriptions, appears in the editor for loaded reps exercises only and survives the first-cycle and next-cycle gates
- [x] Typecheck, lint, `format:check`, unit + dom, the integration project (once, controller) and the full Playwright suite from a worktree build are green; a Docker image is not built here
- [x] Docs describe only what shipped; the parent phase 7 file records the evidence and leaves the real-device push criterion unchecked

## Evidence (2026-09-09)

Commits `966ab97` (plan), `a43146a` (wave A), `bd3d862` (wave B), `519946a` (journey fixes). Per-phase evidence sits in each phase file; reports under `plans/reports/fullstack-260909-*.md`.

Controller gates on `519946a`: format:check, lint, typecheck clean; unit + dom 190 files / 2720 tests; integration 53 files / 923 tests on `cyclefit_test`; Next build in a throwaway worktree; full Playwright suite 68 passed (`chromium` + `chromium-ai`) against that build.

The first Playwright run of `bd3d862` failed four of the five new journeys (refresh candidates, import test-id prefix, push stub across reload, training max on a bodyweight row); `519946a` fixes them, two in app code and two in the test doubles. Left open: the e2e seed's muscle role literal, the mapping picker's pattern-less new exercise, the manual-cycle API path for loaded rules, and any real-device push check.

## Risks

- Five parallel agents: ownership above is the mitigation; the controller
  reconciles `docs/PRODUCT_SPEC.md` and the two service files that phases 2
  and 5 both touch by reading the diff before the wave commit.
- Metrics version bump: stored version-1 reviews stop parsing by design;
  the review screen already recomputes. Confirm `readCycleReview` handles a
  parse failure by offering recompute, not by throwing.
- Enum additions (`allowed_action_kind`, `planned_exercise_source`,
  `progression_strategy`) are `ALTER TYPE … ADD VALUE`, which Postgres cannot
  run inside the same transaction that uses the value; drizzle emits them as
  separate statements. Back up before migrating the dev database.
- Strong's export format has changed over the years; the two fixtures cover
  the shapes we know. Unknown headers fail `detect` with a clear message
  rather than half-parsing.
- Web Push cannot be verified end to end here; the journey proves the
  subscription plumbing, and the parent criterion stays open.
