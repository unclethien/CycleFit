# Phase 3 Slice D — the workout logger

Plan for phase steps 5-9 of
`plans/260824-1805-cyclefit-whole-app-implementation/phase-03-workout-logger-with-offline-sync.md`.

## Contract

**Outcome.** A workout can be logged start to finish on a phone with no signal,
from a cold start, and every set survives to the server once there is a network.

**Constraints.**

- `src/lib/offline/` is built and unchanged by this slice — the logger is its
  first real consumer, not a reason to rewrite it.
- Server side is done: all ten op kinds, their appliers and the ledger shipped
  in Slice A. This slice adds no migration.
- `pnpm verify` green throughout; run `pnpm format` before the gate.
- `pnpm test:e2e` does not build first — `pnpm build` then e2e, or the run
  grades stale code.

**Non-goals.** Step 4b (the AI first cycle). Phase 4's engine. Bottom
navigation beyond what the logger needs to be reachable.

**Acceptance.** The phase file's Success Criteria for steps 5-9: airplane-mode
full workout with 0 duplicates by ledger audit; cold start offline renders and
logs; refresh and force-close mid-workout resume with pending ops intact;
previous-performance prefill; rest timer within 2s after a 3-minute lock;
superset rest after the last exercise in a group; sync badge correct across the
offline/online transition.

## Accepted decision — the logger route

`/workout`, no path parameter, `force-static`, precached beside `/today`.

`findActiveSession` (`src/server/repositories/sessions.ts:699-717`) already
filters `status = 'active'` with `limit(1)`, and the offline contract carries a
single `activeSession` (`src/server/services/workout-snapshot.ts:90`). One
loggable session is an invariant the data layer holds, so the id in the URL
carried no information the client did not already have — and a dynamic route
builds as `ƒ`, which has no URL to precache and therefore no offline cold start.

History keeps per-session URLs at `/history/[sessionId]`, a Server Component
with no offline requirement (`FRONTEND_DATA_ARCHITECTURE.md` §1, phase file
lines 84-85). Amending three documents is part of D0 below.

## Sub-slices

Sized to land one at a time with the gate green. This is multi-session work.

### D0 — record the route decision

`docs/PWA.md` §2, `docs/FRONTEND_DATA_ARCHITECTURE.md` §1 and the phase file
name `/workout/[sessionId]`. Amend all three to `/workout` with the reasoning
above, and add a phase-file Revision Log entry. Docs-only, no code.

### D1 — today's workout card and starting a session

`/today` renders `todayPlan` from the Dexie snapshot before the network
(`FRONTEND_DATA_ARCHITECTURE.md` §1), with the unsynced badge from
`deriveSyncStatus`. Snapshot fetch and cache wiring against
`/api/workouts/snapshot`. "Start workout" enqueues `start_session` and routes to
`/workout`. Follows `checkin-form.tsx` — Dexie before network, status from the
queue, never a success toast tied to a response.

### D2 — the logger core, strength flow

The route, its precache entry and the session read landed in D1 — moved there
because D1 navigates to it, and because doing so derisked the cold start early
enough for the identity gap to surface. D2 is the logging itself.
Set rows with tap-to-complete (`complete_set`), `edit_set`, `add_set`,
`remove_set`, plate-aware steppers, previous-performance prefill from the
snapshot's embedded `previousPerformance`. Optimistic completion with rollback.

### D3 — timers and Wake Lock

Rest timer recomputed from timestamps rather than ticked, so a locked screen
does not drift; `visibilitychange` re-sync; Wake Lock with a setting and a
fallback for browsers without it.

### D4 — remaining modalities and supersets

Set-row variants for bodyweight, assisted, timed, distance, cardio and
unilateral (`PRODUCT_SPEC` §13; `SET_SIDES` already models unilateral as two
rows sharing a set number). Superset grouping with rest after the last exercise
in the group. `substitute_exercise` and `flag_pain`.

### D5 — finish, history, cold start, tests

`finish_session` and `abandon_session`. `/history` and `/history/[sessionId]` as
Server Components. Cold-start verification: force-quit, airplane mode, cold open
renders and logs. Test sweep per phase step 9 — unit, RTL, integration, and the
e2e journeys including offline cold start.

## Decisions taken 2026-08-29

1. **Reschedule is online-only, and out of this slice.** Phase step 5 says
   "reschedule … via op", but rescheduling is a planning act done at home on
   wifi, not something done mid-workout in a basement. Logging sets is what has
   to survive no signal, and that already does. No eleventh op kind for it.

2. **An unplanned rest day is a better shape than reschedule, and is deferred
   to its own slice.** One tap to skip today beats picking a target date off a
   calendar. It does not fit here, for two reasons found while sizing it.

   Shifting `training_cycles.starts_on` forward by a day is not sufficient on
   its own. Today's plan is `daysBetween(cycle.startsOn, today)`
   (`workout-snapshot.ts:175`), so moving the start forward makes _tomorrow_
   resolve correctly while making _today_ resolve to the day already trained.
   Correct behavior needs the mapping to become "days since start, minus rest
   days taken", and that mapping is computed in four places which must agree —
   `buildTodayPlan`, the plan builder's weekday labels (`day-card.tsx:38`),
   `cycleEndDate` (`cycle-editor.ts:274`), and Phase 4's review. A cycle screen
   and a Today screen that disagree about which day it is would be worse than
   no feature.

   Adding the operation is also a migration, not a constant: `OPERATION_KINDS`
   is backed by the `client_operation_kind` Postgres enum
   (`drizzle/0004_workout_logs_and_op_ledger.sql:12`), and those tables now hold
   real data, so it needs a backup first.

   Note that `workout_days.is_rest` already exists and the snapshot carries it —
   _planned_ rest days are modelled. This decision is only about unplanned ones.

   Deferred deliberately until the logger has been dogfooded: two weeks of real
   use answers whether an unplanned rest day should slide the whole cycle or
   simply skip a day, and that question is cheaper to answer with evidence than
   by argument.

3. **This session lands D0 and D1.**

4. **The offline cold start needed its own slice, taken before D2.** D1 proved
   that the logger rendered "Sign in to see your workout" with no network: the
   queue is one database per user, and the id came only from an endpoint that
   is deliberately never cached. Closed with a companion `cyclefit_user` cookie
   set beside the session; offline, "signed in" now means "this device was last
   used by this person", and the app renders and logs on that basis. Full
   reasoning and the rejected alternatives are in the phase file's Revision Log
   entry for 2026-08-29.

## Risks carried in

- `/workout/[sessionId]` precache: closed by the accepted decision above.
- Route-level rate-limit wiring is untested for every route in the repo; the
  logger's new mutating surface inherits that gap.
- No test drives sign-out end to end. D5's queued work makes that testable.
