# Phase 2 — Manual workout system (north star)

## Context links

- Parent plan: [`plan.md`](plan.md)
- Decision record: [`docs/IMPLEMENTATION_PLAN.md`](../../docs/IMPLEMENTATION_PLAN.md) — D1, D4, D5, D8, D11
- Depends on: Phase 1 (exercises to plan with, proven optimistic-mutation pattern)
- Blocks: Phase 3 (needs logged history to compute metrics from)

## Overview

- **Date:** 2026-08-21
- **Description:** Profile and equipment, 14-day cycles, manual planner, Today screen, the mobile workout logger with offline-safe optimistic writes, and history.
- **Priority:** P1
- **Effort:** 24h
- **Implementation status:** pending
- **Review status:** not reviewed

## Key insights

- **This phase is the product.** Everything before it is scaffolding; everything after it is intelligence. The gate is a real workout logged from a real phone at a real gym — not a passing test.
- Partial unique indexes are **not deferrable**. The approval/activation transaction must archive the outgoing cycle *first*, then activate the incoming one, in that statement order, or it self-deadlocks on its own constraint (D4).
- `start_date DATE + day_offset` is derived, never stored. A `DATE` has no clock, so no DST transition inside the fortnight can shift a workout. A materialized copy would be a second source of truth that drifts the moment `start_date` is edited.
- Immutability is enforced **in the database** (D5), but **scoped to finished sessions**: the `BEFORE UPDATE OR DELETE` trigger raises only when the parent session has `finished_at IS NOT NULL`. Repository discipline alone does not survive a future refactor bug — but a *blanket* trigger would forbid brief §22's required "Editing set weight/reps" and "Removing an uncompleted set", and would let one fat-fingered set permanently poison `deriveAllowedActions`, which reads `set_logs` as ground truth. Plan generation only reads finished sessions, so nothing D5 exists for is lost.
- Logs **snapshot** their targets. Without that, archiving a plan retroactively changes what a past session was asked to do, and every historical comparison silently lies.
- Offline persistence is here, not Phase 7 (D11). In-memory retry dies with the tab, and a killed tab mid-set is the single most likely way this product loses data.
- `Idempotency-Key` + `ON CONFLICT DO NOTHING` is what makes offline replay safe. Without it, replay double-writes sets.
- The logger must not be a table. Big touch targets, prefilled previous values, minimal typing (brief §46).

## Requirements

1. `user_profiles`, `user_training_preferences`, `equipment` / `user_equipment`; onboarding + settings (RHF + Zod), all brief §16 fields, default timezone `America/Chicago`, novelty dial `consistent|balanced|fresh|experimental`.
2. `training_cycles` / `workout_days` / `planned_exercises` per D4: 14 calendar days, `day_offset 0..13`, `previous_cycle_id`, `generation_source`, `generation_meta jsonb`, statuses `draft|active|completed|archived`, partial unique indexes for one active + one draft.
3. `workout_sessions` / `exercise_logs` / `set_logs` / `daily_checkins` with target snapshots; the D5 trigger scoped to finished sessions (in-session edit/remove stays legal per brief §22).
4. Manual 14-day planner (not a table — cards/calendar per brief §10).
5. `/today` per brief §45: today's workout, rest-day state, prior performance, targets, estimated duration, start/upcoming.
6. Workout logger per brief §46, all brief §22 mutations, optimistic with reliable rollback, visible retry, `Idempotency-Key` on every write, rest timer, substitution, pain flag, add-set, undo, partial-session resume, duplicate-active-session prevention.
7. Offline mutation persistence per D11.
8. `/history` + `/history/[sessionId]`, card/list on mobile.
9. Mobile nav: Today / Plan / Library / Inspiration / History; settings separate.

## Architecture

```
/today (Server Component: initial read)
   └─ <ActiveWorkout>  (client, TanStack Query)
         ↓ optimistic onMutate + snapshot
         ↓ POST/PUT /api/sessions/... with Idempotency-Key     ← D1
         ↓ WorkoutService (transactional)  → repositories → Drizzle
         ↓ onError: rollback + visible retry     onSuccess: retain
   persistQueryClient(localStorage) ── replays pending mutations on reload  ← D11

Planning tables ──┐ (plan generation writes here ONLY)
                  ├── no repository can express a cross-write
Log tables ───────┘ + trigger raises on UPDATE/DELETE once finished_at IS NOT NULL   ← D5
```

Scheduled date = `start_date + day_offset`, computed. "Today" = now → user timezone → local `DATE`.

## Related code files

| Path | Action | Purpose |
|---|---|---|
| `src/server/db/schema/users.ts` | create | `user_profiles`, `user_training_preferences` |
| `src/server/db/schema/equipment.ts` | create | `equipment`, `user_equipment` |
| `src/server/db/schema/cycles.ts` | create | `training_cycles`, `workout_days`, `planned_exercises` + partial unique indexes |
| `src/server/db/schema/logs.ts` | create | `workout_sessions`, `exercise_logs`, `set_logs`, `daily_checkins` + `idempotency_key` uniques |
| `drizzle/00XX_log_immutability.sql` | create | `--custom`: trigger fn (checks parent `finished_at`) + triggers on all three log tables (D5) |
| `src/domain/cycles/calendar.ts` | create | `start_date + day_offset` ↔ local date, pure, timezone-aware |
| `src/domain/cycles/duration.ts` | create | Estimated session minutes, pure |
| `src/server/repositories/cycle-repository.ts` | create | Planning-table writes only |
| `src/server/repositories/workout-repository.ts` | create | Log-table writes only (append-only) |
| `src/server/services/cycle-service.ts` | create | Create/activate cycle; archive-then-activate ordering |
| `src/server/services/workout-service.ts` | create | Session lifecycle, set writes, idempotency |
| `src/app/api/cycles/route.ts`, `[id]/activate/route.ts` | create | Manual planner API |
| `src/app/api/sessions/route.ts` | create | `POST` start session (rejects a second active) |
| `src/app/api/sessions/[id]/route.ts` | create | `PATCH` finish, `GET` resume |
| `src/app/api/sessions/[id]/sets/route.ts` | create | `POST` complete/add set (`Idempotency-Key`) |
| `src/app/api/sessions/[id]/sets/[setId]/route.ts` | create | `PATCH` edit, `DELETE` uncompleted only |
| `src/app/api/sessions/[id]/substitute/route.ts` | create | Exercise substitution |
| `src/app/api/sessions/[id]/pain/route.ts` | create | Pain flag |
| `src/app/api/checkins/route.ts` | create | Energy / soreness |
| `src/features/onboarding/*` | create | RHF + Zod wizard |
| `src/features/settings/*` | create | Profile, equipment, preferences |
| `src/features/cycles/planner.tsx` | create | Manual 14-day planner (cards, not a table) |
| `src/features/workouts/today.tsx` | create | Today screen |
| `src/features/workouts/logger/*.tsx` | create | Set row, rest timer, RIR picker, pain toggle, add-set |
| `src/features/workouts/use-active-workout.ts` | create | Query hooks + mutations, thin |
| `src/lib/query/persist.ts` | create | `persistQueryClient` + resumable mutation cache (D11) |
| `src/features/history/*` | create | List + detail, card/list on mobile |
| `src/components/mobile-nav.tsx` | create | Today / Plan / Library / Inspiration / History |
| `src/app/(app)/{today,plan,history}/**` | create | Routes |
| `tests/unit/calendar.test.ts` | create | DST fortnight, timezone boundaries |
| `tests/integration/cycle-activation.test.ts` | create | One-active/one-draft, archive-then-activate |
| `tests/integration/log-immutability.test.ts` | create | Trigger rejects UPDATE and DELETE |
| `tests/component/logger-*.test.tsx` | create | Optimistic, rollback, retry, resume |
| `tests/integration/idempotency.test.ts` | create | Replayed set write inserts once |
| `e2e/workout.spec.ts` | create | Flows 4–8 |
| `e2e/onboarding.spec.ts` | create | Flows 1–2 |

## Implementation steps

1. **Profile, preferences, equipment.** Schema + onboarding wizard + settings. All brief §16 fields. Timezone default `America/Chicago`; unit system drives display only — persist canonical units and convert at the edge (unit-test the conversion).
2. **Cycle schema + calendar domain.** Tables per D4 with both partial unique indexes. `calendar.ts` pure functions with unit tests that include a DST transition inside a 14-day window in `America/Chicago` — the test exists to prove the derived-date choice.
3. **Log schema + immutability trigger.** Log tables with target snapshot columns (`target_sets`, `target_rep_min/max`, `target_rir`, `target_rest_seconds`, nullable `planned_exercise_id`) and a unique `idempotency_key` scoped per user. Custom migration adds the trigger function: on `UPDATE`/`DELETE`, look up the parent `workout_sessions` row and `RAISE` **only if `finished_at IS NOT NULL`** (one indexed lookup per row-level fire). Integration tests assert **both** halves: an edit inside an active session succeeds, and the same edit after finishing raises. Per **D5** this is settled — no post-hoc correction path in the MVP; if wanted later it is a separate `set_log_corrections` table, never a loosened trigger.
4. **Cycle service.** Create draft, edit draft, activate. Activation is one transaction in this order: complete/archive outgoing → activate draft. Integration test asserts a second active cycle is impossible and that the ordering does not trip the non-deferrable index.
5. **Manual planner UI.** 14-day card/calendar view; add exercises from the Phase 1 library; set targets. Purpose-built, not TanStack Table (brief §10).
6. **Today screen.** Server Component initial read: today's workout or rest-day state, prior performance per exercise, targets, estimated duration, start button, upcoming preview.
7. **Session lifecycle.** `POST /api/sessions` refuses when an active session exists (return the existing one so the client resumes rather than errors). `GET` resumes with all completed sets. `PATCH` finishes and stamps duration.
8. **Set writes with idempotency.** Every mutating endpoint requires `Idempotency-Key`; writes are `INSERT … ON CONFLICT (idempotency_key) DO NOTHING RETURNING *`, returning the existing row on replay. Integration test replays the same key and asserts exactly one row.
9. **Logger UI.** Purpose-built mobile components: large targets, previous values prefilled, ± steppers for weight/reps, RIR picker, completion toggle, rest timer, substitution, pain flag, add-set, undo. No typing required for the common path.
10. **Optimistic layer.** `onMutate` snapshot + write, `onError` rollback + persistent visible error with retry, narrow invalidation. Component tests for each: completion, edit, add, remove, substitute, pain.
11. **Offline persistence (D11).** `persistQueryClient` with a localStorage persister; resumable mutation cache; replay on load. Test: complete a set offline, kill the tab, reload → the set is present exactly once.
12. **History + nav.** `/history` list and `/history/[sessionId]` detail showing every brief §47 field, card/list on mobile. Mobile nav bar. Grow `FRONTEND_DATA_ARCHITECTURE.md` with the query-key, mutation, and optimistic-update conventions actually used.

## Todo list

- [ ] Profile / preferences / equipment schema + onboarding + settings
- [ ] Cycle schema (D4) + partial unique indexes + pure calendar domain w/ DST test
- [ ] Log schema + target snapshots + `idempotency_key` + D5 trigger scoped to finished sessions
- [ ] Cycle service: archive-then-activate in one transaction
- [ ] Manual 14-day planner UI (cards, not a table)
- [ ] `/today` screen
- [ ] Session lifecycle incl. duplicate-active prevention + resume
- [ ] Idempotent set writes + integration replay test
- [ ] Logger UI: steppers, RIR, rest timer, substitution, pain, add-set, undo
- [ ] Optimistic mutations + rollback + visible retry + component tests
- [ ] Offline mutation persistence (D11) + kill-the-tab test
- [ ] History list/detail + mobile nav + FRONTEND_DATA_ARCHITECTURE.md

## Success criteria

- **North star: a real workout logged from a phone.** Not simulated.
- A 14-day cycle can be planned manually and activated; a second active cycle is rejected by the database, not by application code alone.
- Scheduled dates stay correct across a DST boundary inside the cycle (unit-tested).
- Editing a set's weight/reps **inside an active session** succeeds (brief §22); removing an uncompleted set succeeds.
- The same `UPDATE` or `DELETE` **after the session is finished** raises at the database level.
- A session interrupted mid-way resumes with every completed set intact.
- Starting a second session while one is active returns the active one instead of creating a duplicate.
- A forced mutation failure rolls back the UI, shows a persistent error, and retries successfully.
- A set completed with the network disabled, followed by killing the tab and reloading, appears **exactly once**.
- History shows date, name, duration, exercises, sets, reps, weight, RIR, substitutions, notes, pain flags.
- e2e flows 1–8 green. `pnpm verify` + `pnpm test:integration` green.

## Risk assessment

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Activation deadlocks on non-deferrable partial index | Medium | High | Fixed statement order (archive → activate) in one transaction; integration test |
| Optimistic rollback loses a completed set | Medium | **Critical** | Snapshot-based rollback; component test per mutation; idempotent server writes; offline replay |
| Offline replay double-writes | Medium | High | `Idempotency-Key` + `ON CONFLICT DO NOTHING`; replay integration test |
| Trigger blocks a legitimate in-session edit | Low | High | Trigger scoped to `finished_at IS NOT NULL`; tests assert in-session edits succeed as well as post-finish edits failing |
| Post-hoc correction wanted after shipping | Medium | Low | Add `set_log_corrections` (append-only events, reads resolve) — never loosen the trigger |
| Timezone drift in "today" resolution | Medium | High | Pure calendar module, DST unit tests, single resolution point |
| Logger too slow/fiddly for real gym use | Medium | High | Prefilled values, steppers, no-typing common path; validated by the real-phone gate |
| Phase overruns (largest phase) | High | Medium | Logger UI polish is the only deferrable item; schema, idempotency, and immutability are not |

## Security considerations

- **Workout notes, pain flags, energy, and soreness are sensitive personal data** (brief §50). Never logged to stdout, never included in error payloads, never sent to AI beyond what Phase 4 explicitly whitelists.
- Every session/set route resolves ownership server-side via `withAuth`; a session id belonging to another user returns 404 (not 403 — no existence disclosure).
- `Idempotency-Key` is client-generated but scoped per user in the uniqueness constraint, so keys cannot collide across users or be used to probe others' writes.
- Request-size limits on note fields; length caps on all free text.
- Pain flags block progression in Phase 3 — no medical claims, no "train through it" copy anywhere in the logger.
- `persistQueryClient` writes pending mutations to `localStorage`: persist only what replay needs, never auth tokens; clear on sign-out.
- Rate-limit set-write endpoints to bound abuse without impeding legitimate rapid logging.

## Next steps

Phase 3 — [Review + deterministic progression](phase-03-review-progression.md). It needs real logged
history from this phase; do not start it against synthetic data only.
