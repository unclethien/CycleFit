---
phase: 3
title: "Workout Logger with Offline Sync (M2)"
status: pending
priority: P1
effort: "4.5w"
dependencies: [2]
---

# Phase 3: Workout Logger with Offline Sync (M2)

## Overview

The heart of the product: **AI-generated first cycle at onboarding** (user
decision 2026-08-24 — pulled forward from Phase 5), Today screen,
phone-optimized logger for all modalities, previous-performance prefill,
rest/work timers, Wake Lock, offline-safe logging (MVP-critical — user's gym
has no internet), history. **Dogfooding starts the day this ships** —
contingency trigger 2026-10-15: cut to deterministic template first cycle
(the ENABLE_AI=false fallback, built regardless) rather than slip.

## Assumptions

- Offline stack per `plans/reports/researcher-260824-1805-pwa-offline.md`:
  Dexie for IndexedDB, hand-rolled op-queue (NOT TanStack mutation
  persistence), uuidv7 pkg for operation IDs, timestamp-recompute timers,
  reconnect-triggered sync (no Background Sync on iOS).
- Route Handlers for all workout mutations (Server Action IDs are per-build —
  unsafe for cross-deploy replay).
- Phase 2 KB shipped: exercise catalog + modalities available for planning.
- Strength modality is the polish priority; other modality UIs functional but
  minimal (schema supports all — DATA_MODEL set_logs wide-nullable).
  Conventions fixed (DATA_MODEL): unilateral = two set rows (left/right)
  sharing set_number; assisted = planning-time assisted_load target derived
  from equipment/user toggle, not a modality. Timed/distance/cardio exercises
  enter the KB via Phase 2's create-custom-exercise form.
- Onboarding kept minimal (profile basics + equipment + effort scale) — full
  preference tuning arrives with Phase 4/5 needs.

**Revision pass 2026-08-24 (after Phase 1 completed).** Assumptions re-checked;
all still hold. One changes *how* the service-worker work is done:

- **Service worker precaching moved.** Phase 1 could not use `@serwist/next`'s
  `withSerwist` (Next 16 defaults to Turbopack, which rejects the webpack config
  it injects) and uses Serwist **configurator mode** instead —
  `docs/DECISIONS/0002`. Consequences for this phase:
  - Precache entries go in **`serwist.config.js`**, not `next.config.ts`.
  - `precachePrerendered` is deliberately `false`; shell routes are listed
    explicitly with the deploy's git SHA as revision (PWA.md §2). Add the
    logger shell there the same way.
  - `/workout/[sessionId]` is **dynamic**, so it cannot be precached by URL like
    `/today` was. Precaching its shell needs a different approach than Phase 1
    used — decide this early, since offline cold-start of the logger is the
    phase's headline criterion.
  - Registration is explicit, in `src/features/pwa/service-worker-registrar.tsx`;
    Serwist no longer injects it.
- `/today` already exists as a client route with a precached shell
  (`src/features/today/today-screen.tsx`) — extend it rather than replacing it.
- `uuidv7@1.2.1` is already a dependency. Dexie is not yet installed.
- The `/api/*` never-cached rule is enforced in `src/app/sw.ts` and asserted by
  an e2e test; offline reads must come from Dexie, not the SW cache.
- 401 handling already distinguishes reauth from network failure: Route Handlers
  return JSON 401 (never a redirect), and `HttpError` in
  `src/lib/query/fetch-json.ts` carries the status for the drain logic to branch
  on.
- Session lifetime is 75 days, so a queued op rarely meets an expired session.

## Requirements

- Functional: onboarding (profile, unit system, RIR/RPE preference,
  available days, equipment); **AI first-cycle generation**: onboarding →
  OmniRouterGateway.generateWorkoutPlan (inputs: goal/experience/schedule/
  equipment/session-length/novelty ONLY — no review/allowed-actions for
  cycle 1) → PlanDraft Zod schema → domain validation gate (all applicable
  §18 checks) → minimal review screen (day cards + targets + warnings) →
  transactional approval → active cycle; deterministic template first cycle
  as ENABLE_AI=false fallback; manual cycle builder/editor (14 days, workout
  days, groups normal/superset/circuit, planned exercises w/ targets +
  progression_strategy field stored for Phase 4) as the edit surface;
  `/today` (workout card,
  check-in, start/resume, rest-day state, unsynced badge); logger (per-modality
  set rows, prefilled previous performance, add/remove set, RIR/RPE, pain
  flag, substitution, rest timer w/ override/skip/restart, work timer, Wake
  Lock toggle, visible per-set sync state); finish/abandon; `/history` +
  `/history/[sessionId]`; daily check-in (energy/soreness).
- Offline: every mutation written to Dexie queue BEFORE network; queue drains
  on online/visibilitychange/open/manual; idempotent server ledger
  (client_operations); sync states Saved/Saving/Offline/Pending/Failed; queue
  survives refresh/close/reboot.
- Non-functional: set completion tap → UI <100 ms offline; rest timer ±2 s
  after 3-min screen lock; one-handed reach for primary actions.

## Architecture

Per docs/OFFLINE_SYNC.md + docs/FRONTEND_DATA_ARCHITECTURE.md. Active-workout
state lives client-side (Dexie snapshot + TanStack Query read cache); server
is authoritative once synced. Mutation contract:
`POST /api/workouts/ops` body `{operationId(uuidv7), kind, entityId, payload}`
→ ledger insert ON CONFLICT DO NOTHING → apply → store result.

## Related Code Files

- Create: schema — training_cycles (plan_draft_id as PLAIN nullable uuid, FK
  lands in Phase 4), workout_days, exercise_groups, planned_exercises,
  workout_sessions, exercise_logs, set_logs, daily_checkins,
  bodyweight_entries, client_operations, **user_equipment,
  movement_restrictions** (DATA_MODEL.md — the latter two were unowned,
  red-team defect 4; onboarding/settings write them, AI_SAFETY gates read them)
- Create: `scripts/sweep-ledger.ts` (90-day client_operations sweep, pnpm
  script; run manually/via compose exec)
- Create: `src/lib/offline/{db.ts(Dexie),queue.ts,sync-engine.ts,uuid.ts}`
- Create: `src/server/services/{workout-ops.ts,cycles.ts,sessions.ts,`
  `previous-performance.ts}` + repositories
- Create: `src/app/api/workouts/ops/route.ts` (single idempotent op endpoint),
  `src/app/api/cycles/*`, `src/app/api/sessions/*` (reads)
- Create: `src/app/(app)/today/page.tsx`, `src/features/today/*`
- Create: `src/app/(app)/workout/[sessionId]/page.tsx`,
  `src/features/workouts/*` (SetRow per modality, RestTimer, WorkTimer,
  SyncBadge, SubstitutionSheet, PainFlag)
- Create: `src/app/(app)/plan/*` (manual cycle builder/editor),
  `src/features/cycles/*`
- Create (pulled forward from Phase 5): `src/server/ai/gateway/`
  `omnirouter-gateway.ts` (generateWorkoutPlan + createEmbeddings),
  `src/server/ai/schemas/plan-draft.ts`, `src/domain/planning/validate-plan.ts`,
  `src/server/services/{plan-generation.ts,plan-approval.ts}`,
  `src/server/db/schema` ai_runs + plan_drafts (moves the plan_draft_id FK
  question: plan_drafts now exists in THIS phase, FK created here directly),
  first-cycle prompt `src/server/ai/prompts/first-cycle-v1.ts`,
  deterministic template `src/domain/planning/template-first-cycle.ts`
- Create: `src/app/(app)/history/*`, `src/features/history/*`
- Create: `src/app/(app)/onboarding/*` (RHF + Zod)
- Create: bottom navigation layout (`src/app/(app)/layout.tsx`)
- Create: `src/lib/offline/__tests__/*`, RTL tests, e2e offline journey
  (Playwright context.setOffline)

## Implementation Steps

1. Schema + migration (all Phase 3 tables at once — includes client_operations).
2. Op endpoint + ledger + service-layer appliers for every op kind
   (start/complete_set/edit_set/add_set/remove_set/substitute/finish/abandon/
   checkin/flag_pain); integration tests incl. replay + conflicting replays.
3. Dexie schema + queue + sync engine (FIFO per session by `seq`;
   401/403 → reauth-required state, ops stay pending, drain resumes after
   passkey re-login; other permanent-4xx parks op failed with UI surface +
   **Discard/Abandon-locally escape hatch** (payload surfaced, never silently
   lost); 5xx/network retries w/ backoff). Per OFFLINE_SYNC.md §6/§11.
4. Onboarding (incl. equipment → user_equipment; a crude movement-restrictions
   settings form so the table is populate-able before Phase 5's gates) +
   manual cycle builder/editor (validates 14 days, groups, targets). Daily
   check-in includes optional **bodyweight** field (feeds bodyweight_entries).
4b. **AI first cycle**: ai_runs + plan_drafts schema; OmniRouterGateway
   (probe live endpoint first — moved up from Phase 5 step 1); PlanDraft Zod
   schema + validate-plan gate; first-cycle prompt (onboarding inputs only);
   deterministic template fallback (ENABLE_AI=false or AI failure; shape
   picked by available days: 2-3 → full-body, 4 → upper/lower, 5-6 →
   push/pull/legs+ — validation decision); review screen WITH inline target
   edits (sets/reps/load, exercise swap; RHF, re-validated server-side
   through the same gate — validation decision, pulled from Phase 5);
   transactional approval service (Phase 4/5 reuse this). Timebox: 1.5 weeks
   — overrun = ship template path + approve-only review, defer AI call/edits
   to Phase 5 (contingency in plan.md).
5. Today screen — **client route, SW-precached shell, hydrates
   Dexie-snapshot-first** (offline cold-start is the defining requirement;
   FRONTEND_DATA_ARCHITECTURE §1) + unsynced badge. Include simple
   **reschedule** (move today's workout to another day in cycle via op —
   swaps workout_days.day_offset).
6. Logger: strength flow first (prefill from previous-performance service,
   tap-to-complete, plate-aware +/- steppers) → timers (timestamp-recompute,
   visibilitychange, Wake Lock w/ setting + fallback) → superset flow →
   remaining modality set-row variants (bodyweight/assisted/timed/distance/
   cardio/unilateral per PRODUCT_SPEC §13).
7. Finish flow + history views.
8. Offline cold-start: snapshot cache (today's plan **with embedded previous
   performance** + active session + exercise names) + SW-precached client
   shells for `/today` and `/workout/[sessionId]` (PWA.md §2) — force-quit →
   airplane mode → cold open must render and log.
9. Test sweep: unit (queue, sync engine, reducers), RTL (optimistic set
   completion, rollback, offline badge), integration (idempotency), e2e
   (log workout offline → reconnect → verify server state, refresh mid-workout,
   resume).
10. **Dogfood deploy to TrueNAS + first real gym session.** Record friction
    list; start 14-day data window for Phase 4.

## Success Criteria

- [ ] Airplane-mode full workout: log sets, timers work, finish; reconnect → all data on server, 0 duplicates (ledger audit query)
- [ ] **Cold start offline**: force-quit app → airplane mode → open → today's workout renders from snapshot (with previous-performance prefill) and sets can be logged (e2e journey 22)
- [ ] Expired session mid-queue: ops stay pending, reauth prompt shown, drain resumes after re-login
- [ ] Refresh + force-close mid-workout → resume with pending ops intact
- [ ] Previous performance prefills correctly from prior session
- [ ] All modality set-row UIs functional (strength polished)
- [ ] Rest timer ±2 s after 3-min screen lock (manual iPhone test)
- [ ] Superset rest fires after last group exercise
- [ ] Sync badge states correct through offline→online transition
- [ ] Onboarding → AI-generated first cycle → validated → approved → active (or template fallback if AI unavailable); invalid drafts cannot activate
- [ ] First real gym session logged from that cycle (dogfood gate) before 2026-10-15
- [ ] `pnpm verify` + e2e green

## Risk Assessment

- **Biggest project risk: offline machinery scope creep** (decision report).
  Boundary: queue covers active-workout ops ONLY; no generalized sync
  framework; no conflict resolution beyond last-write-wins per op (single
  user). Signal = sync-engine work exceeding 1 week; response = cut to
  online-first with local draft + manual retry, ship, iterate.
- **iOS PWA storage eviction**: hours-scale queue makes exposure tiny;
  navigator.storage.persist() + installed-app exemption. Signal = lost pending
  ops in dogfood; response = Capacitor decision path (decision report).
- **Timer jank on screen lock**: timestamp recompute is the guarantee; Wake
  Lock only UX. Signal = drift >2 s; response = fix recompute, never trust ticks.

## Revision Log

(empty)
