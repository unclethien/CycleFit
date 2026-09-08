---
phase: 3
title: "Workout Logger with Offline Sync (M2)"
status: in-progress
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

**Current continuation, 2026-09-05:** the user added evidence-informed planner
knowledge to this phase after accepting the brainstorm. Execute
[Planner knowledge and flexible schedules](./workout-planner-knowledge.md)
as slice 4c; do not reopen completed slice 4b. Open WebUI is the research
workspace, not a required workout-generation dependency. Phone deployment and
physical-device checks are explicitly deferred, not passed.

**Current continuation, 2026-09-07:** the accepted
[AI Coach and plan controls](../260907-1605-ai-coach-and-plan-controls/plan.md)
slice adds named workout conversation, profile personality, safe untouched-plan
reset and online same-week rest-day rotation. It supersedes the 2026-08-29
post-dogfood rescheduling deferral for this bounded control, not offline logging
semantics or arbitrary cycle sliding. It is planned, not shipped. Knowledge review
and grounding remain separate unfinished gates; the new chat cannot claim them.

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
  preference tuning arrives with Phase 4/5 needs, except desired weekly workout
  count and knowledge applicability inputs now owned by slice 4c.

**Revision pass 2026-08-24 (after Phase 1 completed).** Assumptions re-checked;
all still hold. One changes _how_ the service-worker work is done:

- **Service worker precaching moved.** Phase 1 could not use `@serwist/next`'s
  `withSerwist` (Next 16 defaults to Turbopack, which rejects the webpack config
  it injects) and uses Serwist **configurator mode** instead —
  `docs/DECISIONS/0002`. Consequences for this phase:
  - Precache entries go in **`serwist.config.js`**, not `next.config.ts`.
  - `precachePrerendered` is deliberately `false`; shell routes are listed
    explicitly with the deploy's git SHA as revision (PWA.md §2). Add the
    logger shell there the same way.
  - The logger is `/workout`, with no session id in the path, and precaches
    exactly like `/today` did. A dynamic route builds as server-rendered-on-
    demand and so has no URL to precache; the id was redundant because one
    active session is already an invariant. Decided 2026-08-29 — see the
    Revision Log.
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
- Create: `src/app/(app)/workout/page.tsx`,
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
   4c. **Evidence-informed planner continuation:** research and review training
   guidance; Open WebUI/Ollama research tooling with LAN-primary/HTTPS-fallback
   access; versioned knowledge in existing PostgreSQL; frequency-aware planning,
   structured group/per-set prescriptions, and evidence-backed explanations.
   Follow [the execution detail](./workout-planner-knowledge.md) for dependencies,
   files, validation, rollout, and open prerequisites. Existing progression math
   remains deterministic; cycle review/adaptation still belongs to Phases 4/5.
5. Today screen — **client route, SW-precached shell, hydrates
   Dexie-snapshot-first** (offline cold-start is the defining requirement;
   FRONTEND_DATA_ARCHITECTURE §1) + unsynced badge. Include simple
   rest-day state. **Rescheduling is deferred** until after dogfooding; the
   2026-08-29 decision supersedes the original offline day-offset swap proposal.
   No new offline operation kind is authorized by this continuation.
6. Logger: strength flow first (prefill from previous-performance service,
   tap-to-complete, plate-aware +/- steppers) → timers (timestamp-recompute,
   visibilitychange, Wake Lock w/ setting + fallback) → superset flow →
   remaining modality set-row variants (bodyweight/assisted/timed/distance/
   cardio/unilateral per PRODUCT_SPEC §13).
7. Finish flow + history views.
8. Offline cold-start: snapshot cache (today's plan **with embedded previous
   performance** + active session + exercise names) + SW-precached client
   shells for `/today` and `/workout` (PWA.md §2) — force-quit →
   airplane mode → cold open must render and log.
9. Test sweep: unit (queue, sync engine, reducers), RTL (optimistic set
   completion, rollback, offline badge), integration (idempotency), e2e
   (log workout offline → reconnect → verify server state, refresh mid-workout,
   resume).
10. **Dogfood deploy to TrueNAS + first real gym session.** Record friction
    list; start 14-day data window for Phase 4. Deferred by user 2026-09-05;
    not a prerequisite to starting slice 4c research, still required for the
    real-device/dogfood claims and final phase completion.

## Success Criteria

- [x] Airplane-mode full workout: log sets, finish; reconnect → all data on server, 0 duplicates (D5 e2e). **Timers are not asserted in that journey** and the ledger audit is covered by the integration suite rather than by the journey itself.
- [x] **Cold start offline**: force-quit → airplane mode → open → the workout renders from the precached shell plus Dexie, and a set can be logged (D5 e2e journey 22). Previous-performance prefill is NOT asserted there. Chromium only — no device has run this (risk 1).
- [x] Expired session mid-queue: ops stay pending, reauth prompt shown, drain resumes after re-login (DOM and integration regressions; cross-user recovery is refused)
- [x] Refresh + force-close mid-workout → resume with pending ops intact (D5 e2e journeys 12 and 22)
- [x] Previous performance prefills correctly from prior session (D5 e2e journey 30: an exercise left on `manual` gets no prescription, so its second session opens on last time's 42.5 kg × 6 — load box, rep box and the "Last time" line — with no prescription chip; journey 15 covers the other prefill, where the engine's target outranks history)
- [x] All modality set-row UIs functional (all seven variants D4.1; unilateral splits into a left/right pair; timed, isometric, distance and cardio can be timed rather than estimated D4.2)
- [ ] Rest timer ±2 s after 3-min screen lock (manual iPhone test)
- [x] Superset rest fires after last group exercise (timer semantics D3; the grouping, A1/A2 labels, rounds and next-partner cue landed D4.2)
- [x] Sync badge states correct through offline→online transition — per-set state and the Today aggregate count/status cover pending, sending, offline, failed, and saved states.
- [x] Onboarding → AI-generated first cycle → validated → approved → active (or template fallback if AI unavailable); invalid drafts cannot activate
- [ ] First real gym session logged from that cycle (dogfood gate) before 2026-10-15
- [x] `pnpm verify` + e2e green (re-confirmed 2026-09-02 after D6: verify, integration and e2e all green)
- [ ] Slice 4c research, reviewed knowledge publication, and LAN-primary/HTTPS-fallback research access verified
- [ ] Slice 4c requested-frequency, structured prescription, grounded-generation, and compatibility acceptance gates pass

Checked release verification above is historical evidence, not the current
worktree's release status. See the latest gateway notes and slice 4c release
gate. Device checks remain unchecked despite desktop automated coverage.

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

### 2026-09-07 — coach interaction and explicit plan controls planned

User approved friendly customizable AI coaching, reset before a cycle starts and
bringing the nearest future rest day forward within the same plan week while
preserving workout order. Execution is in the linked child plan's four packages.
Reset keeps an old plan recoverable until replacement approval; skip preserves
cycle boundaries and existing workout IDs. Unknown starts on another offline
device require explicit retained-data reconciliation before controls can ship.
No code, migration, live upload or completion claim accompanies this revision.
The older rescheduling discussion below is historical and superseded only as noted.

### 2026-09-07 — guarded knowledge publication tooling

The [publication execution contract](./workout-planner-knowledge.md) now has a
maintenance-only JSON command: read-only preview by default, explicit backup and
review attestations for atomic publication, immutable provenance and guarded
supersession. Existing candidate and planner runtime contracts remain unchanged.
Only the isolated, backed-up test database received synthetic test writes. No
real corpus publication, model calls, migrations or production changes occurred.
See [verification](../reports/test-260907-1530-knowledge-publication.md).
Qualified content review, baseline policies, grounding and real-device gates
remain open; this does not complete Phase 3 or the whole C acceptance gate.

### 2026-09-06 — knowledge storage without publication

The [knowledge infrastructure checkpoint](./knowledge-infrastructure.md) adds
public-source provenance, immutable card versions and reviewed-only applicable
retrieval. Candidate writers cannot approve; no publication surface or planner
wiring exists. Local databases were backed up before the additive migration;
the development corpus remains empty. Verification and remaining boundaries are
in [the report](../reports/test-260906-1519-knowledge-infrastructure.md).
This does not complete the combined research/publication/grounding gate.

### 2026-09-06 — structured prescription compatibility

The [structured-prescription checkpoint](./structured-prescriptions.md) implements
generated groups, individual reps/seconds, warm-up roles and tempo through
editor, persistence and offline logger. Additive nullable JSONB keeps scalar
fallback; old-client omission is preserved and recorded values win. Review
caught and fixed oversized/stale calculated duration writes. Local migration
was backed up; final regression evidence is recorded in the checkpoint.
Phase 3 remains open for reviewed knowledge, grounded generation and deferred
real-device/dogfood gates. No live model calls, account workout changes,
knowledge publication or deployment belong to this slice.

### 2026-09-05 — planner knowledge continues Phase 3

User accepted an evidence-informed fitness-coach knowledge scope and the split
between Open WebUI research, local Ollama extraction candidates, CycleFit-owned
approved knowledge, and subscription-backed OmniRouter workout generation.
Requested updating this existing plan, not creating a replacement plan.

Open WebUI primary: `http://192.168.0.199:31028`; fallback:
`https://openwebui.thienng.dev`. HTTP is the initial interpretation of the
scheme-less LAN address; verify before credentials are sent. Both addresses
refer to the same intended TrueNAS-hosted service, not independent failover
compute. Ollama's direct address and exact model tag are not yet verified.

The full contract is [slice 4c](./workout-planner-knowledge.md). Six training days
are an example, not a default; existing 2–7-day compatibility is preserved.
Phone testing is deferred at the user's request. No real completed workout or
saved AI draft is implied by earlier temporary-account smoke tests. The current
account's existing workout data must not be silently replaced to test this slice.

Planning only: no implementation, remote configuration, credentials, schema,
workout data, or deployment changed. Completed slices remain immutable records.

### 2026-09-05 — live AI onboarding verified

The final manual criterion in the AI-first-cycle slice passed after the user
selected `agy/claude-opus-4-6-thinking`, approved its persistent configuration,
and the development server was restarted. Real browser registration and
onboarding produced a visible AI draft through `POST /api/cycles/generate`
(201); the successful run resolved `claude-opus-4-6-thinking` on Antigravity,
74,733 ms, with no repair. The stored plan passed the domain gates and remained
unapproved. Temporary accounts, invitation, and generated rows were cleaned up
after a verified backup; original users were preserved.

Evidence and release-verification limitations are recorded in
`plans/260902-1955-phase-03-slice-4b-ai-first-cycle/phase-03-omnirouter-gateway.md`.
The parent phase remains in progress: rescheduling, previous-performance
verification, physical-device offline/timer checks, and dogfooding are still
open. The AI-first-cycle slice's UI phase already shipped; it is not the next
implementation step.

### 2026-09-05 — 4b: the first cycle is generated

**Slice 4b.** Executed from `plans/260902-1955-phase-03-slice-4b-ai-first-cycle/`
in phases 1, 2 and 4, and then phase 3, which added the real gateway on the
same day. The slice is complete apart from one live smoke against the user's
own router.

**The model is called for real.** With `ENABLE_AI=true`, `getAiGateway()` binds
a gateway that posts an OpenAI-compatible chat request carrying the plan's
strict JSON schema, parses the answer, gives it one repair pass when it does
not match, and retries twice on a failing or unreachable server. A 4xx and a
timeout are terminal, because neither gets better by asking again while someone
watches a spinner. Whatever happens, the run is one `ai_runs` row: the role
asked for and the model the router resolved it to, the provider, the latency,
the cost and token usage as reported, hashes of the input and the output, and
whether a repair was needed. The key is stripped from every message that could
reach a log. Nothing in the ladder above changed — a call that fails still ends
on the template, and the user still gets a cycle.

**Onboarding now produces a plan.** Saving the answers reads `/api/cycles`, and
a user with none gets `POST /api/cycles/generate` and lands on the cycle it
wrote. The generation service tries the gateway, falls back to a deterministic
fourteen-day template, and records the attempt as one `ai_runs` row either way.
With `ENABLE_AI=false` there is no gateway at all — `getAiGateway()` returns
null and the template runs directly, which is also what makes each rung of the
fallback ladder testable.

**The plan is a proposal until the user starts it.** The draft is materialized
as `training_cycles` rows in `draft` status so review happens in the real
editor, above a banner naming the source, the summary and every warning.
Activation is the approval: one transaction re-runs the gates against the user
as they are now, marks the `plan_drafts` row `approved`, and flips the cycle to
`active`. Discarding it marks the draft `rejected`. Gates 1-9 apply; 10-13 need
a previous cycle and begin at cycle two.

**The e2e catalog can be planned from.** `seed-catalog.ts` now inserts the
movement patterns the template plans around and one rank-1 row per exercise —
`findPlanningCandidates` inner-joins on that, so without them every generated
cycle was fourteen rest days. The planning journey asserts the schedule against
the weekdays onboarding offered; a second journey discards the proposal and
builds a cycle by hand.

### 2026-09-02 — D6: the UI reads finished

**Slice D6.** The last pre-dogfood polish pass, executed from
`plans/260902-1433-phase-03-slice-d6-ui-finish-pass/` in four commits plus one
pure move. Nothing new in the data model beyond a data-only backfill of
`equipment.category`; no new snapshot key or operation kind.

**Equipment is chosen from presets, then trimmed.** The 39 catalog rows carry
one of four buckets (commercial gym, home basics, specialty, bodyweight — the
last its own bucket so both presets include it without a slug exception).
"Start from commercial gym" and the other two replace the selection and reveal
the chosen buckets as chips; "Add more equipment" reveals the rest. Nothing is
ever defaulted on.

**`/settings` closes onboarding's promise.** Units, effort scale, rest default,
Wake Lock and the equipment set save together in one PUT that re-validates with
the form's schema; the rest bound is pinned to the snapshot schema by a unit
test. Onboarding and Settings write equipment through one shared repository
helper, and equipment is still validated before movement patterns — a test now
pins which slug a doubly-wrong submission names. Settings is online and
DB-authoritative; the logger sees a change on its next snapshot read, never
through a snapshot write.

**The bottom navigation lands, and the deferral below is closed.** An `(app)`
route-group layout renders Today, Plan, Library and History on every signed-in
screen, `/workout` included (revisit after the first phone session if it
attracts taps mid-set). The layout reads no request data, so `/today` and
`/workout` stay static, precached shells; the offline e2e asserts the bar is in
that shell. Today's header keeps only Settings. Not yet done: a phone-width check
that nothing on `/workout` hides behind the bar with the finish panel open.

**Five buttons, no default, own polarity per scale.** The shared five-point
control is a row of five pressed toggle buttons with end labels; a re-tap clears the answer so
"unanswered" stays reachable, and the payload tests prove a skipped question is
still absent. Two mutations were lethal before the commit: defaulting a scale to
3 fails the check-in payload test, and a control that never emits null fails the
control's own test. Review moved both controls off radio semantics (no arrow-key
contract, and a radio must not clear when re-activated) onto `aria-pressed`,
like the day and equipment pickers. Experience and variety are choice cards with a one-line
explanation each; every enum a user reads now goes through a label map pinned to
its tuple, including the cycle builder's group kinds and the locked-cycle notice.

**Review gate.** `code-reviewer` and `tester` passes ran per phase; reports in
`plans/reports/*-d6-phase-0{1,2,3}-*.md`. Working tree byte-identical after each
tester pass.

### 2026-09-01 — a workout can be finished, read back, and actually logged

**Slice D5.** `finish_session` and `abandon_session` given their client half,
`/history` and `/history/[sessionId]` added, and the first e2e journey to drive
the logger written. Plan and full outcome:
`plans/reports/cook-260901-1233-phase-03-slice-d5-plan.md`.

**The end state is owned by the resolver, not the projection.** Neither end kind
is registered in `PROJECTED_OPERATION_KINDS`, and that is deliberate rather than
an omission: `resolveBaseSession` reads end operations out of the queue and
returns null before `projectPendingOps` runs, so an applier for either could
never execute. Confirmed by registering them and watching all 636 tests stay
green — the path is unreachable. The set carries a comment saying so, because the
obvious "fix" adds dead code that implies the opposite ownership.

**History is a server read, not a snapshot key.** §14 puts the offline scope at
the active workout, and a new snapshot key makes every snapshot cached by an
earlier build read back as "no cached workout" until one online refresh. The
consequence is handled rather than accepted: a workout finished with no network is
on the phone and absent from a server read, so `/history` counts the queue and
says how many are missing. It does not render them as entries — that would be the
queue merged into a server read for display, which §2 forbids and which is how a
half-delivered workout comes to appear twice.

**An unanswered energy or soreness is omitted, never sent as null.** `finishSession`
strips undefined, and the same two questions were already answered by
`start_session`, so a null at the end would erase the answer from the start. Both
scales now render through one extracted control, so D6 turns all of them into
button rows in one place.

**The sweep found two defects on the MVP-critical path, both pre-existing.** With
the user's decision to fix rather than defer:

1. When `start_session` drained out of the queue the snapshot had not yet
   refreshed, so the resolver answered "no session" about a workout in progress.
   The logger replaced its whole tree, every set row unmounted, and each remounted
   row re-seeded its draft from the plan — a typed load and reps were discarded
   and the next Complete enqueued the prefill instead. The snapshot hook now
   reports whether its answer is mid-refetch and the resolver holds the last
   session across that window, forgetting a workout whose end operation is queued.
2. react-query's default `networkMode` pauses an invalidated query while
   `navigator.onLine` is false, so a set completed offline was written to disk and
   never shown until a reload. Both the queue read and the cached-snapshot read
   are local IndexedDB reads and must not be gated on connectivity.

**Neither is expressible in jsdom**, which is why nothing caught them: RTL wraps
its events in `act`, committing a render between interactions, and
`navigator.onLine` is true there. Verified by reintroducing a related bug and
watching all 18 logger DOM tests stay green. No DOM test was added for either — it
would pass with and without the fix — and both fix sites say the e2e is the only
guard.

**That gap was then closed** (same day, after the slice). `fallbacks` can only
fire for a request some runtime route handled, and `defaultCache` hands it no
handler for a navigation. `sw.ts` now registers an explicit `NetworkOnly` route
for same-origin navigations ahead of `defaultCache`, which keeps the precached
shell as the only offline document source while giving the fallback something to
attach to. PWA.md §2 records the caveat. Both halves — the fallback firing, and
the precached shells still serving from cache — are asserted in
`e2e/pwa.spec.ts`. A later review rewrote this entry to say the gap had never
reproduced and the route was hardening only; on 2026-09-02 that was tested by
disabling the route's matcher, recompiling and running the PWA e2e suite. The
uncached-route test failed with `net::ERR_FAILED`, so the route is required and
this account stands.

Fixing it also exposed that **the D5 journey itself was flaky, about one run in
five.** It waited for the logger to report no workout before reading history, but
the resolver honours a queued end operation, so that is true before the server
has been told; history then rendered "Still open · 3 sets". It now waits for the
unsynced notice to clear — which means the operation left the queue, so the
server has it — and then re-fetches the list.

### 2026-09-01 — pain is recorded, and an exercise can be swapped offline

Slice D4.3 landed in nine commits, `0876dba`..`a3a2229`. `pnpm verify` exit 0 at
each, rising from 48 files / 574 tests to 52 / 616; integration 20 files / 303
tests, green on three consecutive runs.
`/workout` is still `○ (Static)` and the precached routes are still three.

**Drizzle omits an `undefined` value from the `SET` clause, and both appliers
depend on it.** `flagPain` and `substituteExercise` pass `payload.note` and
`payload.reason` straight through, so server-side an absent note or reason
LEAVES the existing column alone. The obvious client mirror — `payload.x ?? null`
— clears it instead, and the projection and the server then disagree about the
same row until a drain replaces one with the other. Nothing type-checks this and
no test existed for it. Two tests exist now, and each is confirmed to fail
against the `?? null` form. Any future applier taking an optional field inherits
the same trap.

**The substitution shortlist is the server's answer, carried per row.**
`snapshotExerciseName` gained `substitutionFor: z.array(z.uuid()).default([])` —
free under §2's rule, so a snapshot cached by an earlier build parses and reads
back empty. Deriving candidacy on the device from modality and laterality reads
as simpler and merges every anchor's shortlist into one array: a session holding
a bench press and a squat would offer squat variations for the bench. Adding the
movement pattern fixes that and breaks on the 62 exercises with no ranked
pattern, where `null === null` matches every pattern-less row.

**"Same modality and laterality" bounds nothing** — 1,534 rows for the commonest
bucket, which is the IndexedDB replica §14 forbids. Measured against the live
catalog with the predicate "every equipment this exercise needs is owned", 1,350
of 3,240 active exercises are performable and the worst pre-cap pool is 259, so
the cap (twelve per exercise, applied in SQL by a window function) is what does
the bounding. The equipment predicate is "all owned", not "at least one": with a
barbell and no rack, an exercise needing both is not one the user can perform.

**The invariant that makes substituting safe mid-exercise:** candidates share the
anchor's modality and laterality, so `setVariantFor` and `sidesFor` give the same
answers after the swap and the set rows do not change shape under a set in
progress. A DOM test compares the row's markup across a substitution. Widening
the candidate rule later without preserving that would break the controls
beneath a set someone is performing.

**`projectSetOps` is now `projectPendingOps`.** It folds two exercise-log
operations as well as the four set ones, in ONE `seq`-ordered pass so ordering
stays global.

**Four of this slice's own tests were worthless and the mutation pass caught all
four.** The cap assertion held against an uncapped query, because no anchor's
natural pool in the shared 60-row fixture reaches twelve. The inactive-exercise
assertion held against a query with no `active` filter, because the catalog's
retired rows sit in nobody's bucket. A pain-flag ordering assertion agreed with
the unprojected session, so it passed against a projection that ignored
`flag_pain` entirely. And an existing assertion that the snapshot names today's
plan "and nothing more" was passing only because the fixture user owns no
equipment. All four now bite; the first two seed clones into the anchor's own
bucket, and the last gained a second case that bounds the list by the cap with a
shortlist actually present.

**A pre-existing order dependence was exposed and fixed** (`d51d4c5`). Six
catalog-only suites call `resetCatalog` without clearing the workout tables, and
`planned_exercises` references `exercises` — so they failed their own setup
whenever the database still held a plan, depending on which file the runner
scheduled first. Reproduced deliberately (seven failures, then seven passes) and
fixed in `resetCatalog`, because the dependency belongs to the operation rather
than to any one suite.

**The review gate found four more, all in this slice's own new code.** A
`code-reviewer` and a `kongming` pass ran, both at the user's explicit request.

- **Two DOM assertions were vacuous, and no mutation could have revealed it.**
  The picker renders inside the exercise card, so asserting the card's text
  contains the new exercise's name was satisfied by a candidate BUTTON's label
  the instant the picker opened. Mutation testing proves a test can fail when the
  CODE is wrong; it says nothing about a test asserting on the wrong element.
  Those need a reader. The name has its own testid now.
- **The equipment-family partition key was genuinely unstable.** Every imported
  exercise carries one primary equipment row, so an unordered `LIMIT 1` looked
  deterministic — but `insertCustomExercise` writes EVERY equipment the user
  picked with `role: 'primary'`. Any custom exercise with two of them left
  Postgres free to choose differently across plans and vacuums, breaking the one
  property the ranking exists to guarantee. Ordered now, pinned by a test that
  builds the two-primary shape the catalog never produces.
- **A pain flag outlives a substitution** and neither side clears it. Kept
  deliberately, because substituting is often the remedy FOR the pain — but the
  card no longer claims it of the exercise now being performed. `kongming`
  argued for clearing the flag instead, on the grounds that relabeling launders
  an observation; the decision to keep and relabel was the user's, and the
  dissent is recorded here rather than settled.
- **Recorded sets follow the swap.** `findPreviousPerformance` attributes sets by
  `exercise_logs.exercise_id` (`sessions.ts:601`), so sets logged before a
  substitution become the substitute's history and prefill it next session. §17
  says history is never silently modified, so the picker says how many sets it
  will move rather than preventing a legitimate act.

**And the ranking, which only real data exposed.** `order by name` is
deterministic, which the snapshot needs — but a name begins with its equipment,
so alphabetical order concentrated all twelve slots on one family: a bench press
offered twelve barbell permutations differing by grip and bench angle, while the
first dumbbell alternative ranked 27th. Candidates are now ranked within their
equipment family. **Muscle overlap is a tiebreak and never a gate**, and the
reason is worth keeping: measured against a barbell bench press, `EZ Bar Close
Grip Bench Press` shares ZERO primary muscles with it while `Battle Rope Power
Slam to Burpee` shares one. A `shared >= 1` predicate would drop the good
substitute and keep the poor one.

**A reason is now always sent, empty included, so a blank one clears.**
Absent-means-leave-alone is right for the pain note, a durable annotation, and
wrong for a reason that belongs to one swap. No contract change: `shortNote`
already admits `""` and every reader treats it as absent.

**A second self-inflicted order dependence.** A test seeding twenty-one catalog
clones left them behind and a later suite collided on its own unique names —
alternating pass and fail across consecutive full runs, deterministic rather than
a race. A test removes exactly what it creates now.

**Deliberately not built.** No note input on the pain flag; the projection
handles a note because the payload schema admits one, but the UI ships a toggle.
The §17 marker reads "this exercise will not be progressed", which describes a
Phase 4 behaviour that does not exist yet — it is the spec's rule and the honest
promise, but if Phase 4 lands differently the copy must follow.

### 2026-08-29 — supersets read as one thing, and a timed set can be timed

Slice D4.2 landed in four commits (`cfcc6ce`..`b24f4a1`). Three things are worth
carrying forward.

**The sticky bar has one owner, and work beats rest.** `RestTimer` used to
hardcode `sticky top-0 z-10` on its own section, which was fine while rest was
the only claimant. `TimerBar` now owns the container, the tick and the
visibility listeners, and decides between the two modes; `useRestTimer` answers
whether a rest is owed so the bar can decline to draw itself at all, because an
empty bordered box pinned to the top of a workout is worse than no bar. A
running work timer wins: the previous set's rest ended the moment the user
started the next set, so a bar counting rest overrun at somebody holding a plank
is reporting on the past. The rest anchor stays live behind it, so Stop hands
the bar back.

**Stop fills the duration box; it does not file the set.** A cardio row records
distance, speed and incline beside the duration, so the row keeps ownership of
its payload and the stop arrives as a value it seeds ONE field from. Seeding the
whole draft was the obvious way to write it and would have wiped a distance
entered before the treadmill started — with nothing downstream objecting, since
the columns are nullable by design. There is a test that fails against exactly
that mistake. The work timer's start instant is component state per the decision
taken before the UI existed: `completedAt` minus `durationSeconds` already
reconstructs it.

**Grouping segments the session's order rather than re-deriving the plan's.**
Consecutive logs sharing a non-normal group become a block. A group whose
members are not consecutive renders split, which is an honest account of what
the user is working through — the alternative draws a picture that disagrees
with the sets underneath it. A `normal` group is not a block, matching what
`restSecondsFor` already does with it, so layout and rest cannot disagree about
the same plan. The next-partner cue reuses the rest timer's own anchor for "just
finished" rather than inventing a second answer, and sits on the card, not the
timer (the D3 decision).

**The review gate found two defects in this slice's own new code, both fixed.**
The Start button was offered on a completed set and the tap did nothing — the
screen ends a timer whose set is complete, so it was derived straight back to
null (`4d0d84a`). And `groupLabelFor` fell back only on null, so a group label
typed and later CLEARED reached it as `""` and every partner rendered as a bare
"1" and "2" (`4682319`); the reader was fixed rather than the schema, because the
column already holds empty strings on cycles built before now. One further
finding was checked and REJECTED: starting a second work timer discarding the
first is deliberate and documented, not a defect.

**A gap worth naming: a circuit's rounds are displayed but not tracked.** The
group's `rounds` is shown on the block header, and the cue moves the user from
A1 to A2 — but nothing sends them back to A1 for round two, because `set_logs`
carry no round number. Adding rounds properly is a data-model question, not a UI
one, and it was not in this slice's scope.

### 2026-08-29 — the rest is computed, never counted

Slice D3 (timers and Wake Lock) landed. Three things are worth carrying forward.

**Superset rest semantics arrived here rather than in D4, because supersets are
already reachable.** The manual cycle builder appends `kind: "superset"` groups
(`day-card.tsx`) and `groupPosition` is assigned server-side
(`cycle-editor.ts`), so a superset day is something a user can build and log
today. A rest timer that fired a full rest between A1 and A2 would not have been
an unbuilt feature, it would have been a wrong answer given against real
workouts. `restSecondsFor` therefore returns 0 between partners and
`group.restSecondsAfter ?? planned.restSeconds ?? profile default` after the
last one. D4 still owns the superset UI — the grouping, the labels, the "go to
A2 now" cue, which is nobody's job yet and must not be bolted onto the timer.

**The rest bar goes on ticking after the rest ends, and that is deliberate.**
Stopping at zero was tried first and is wrong in a way worth recording: `now`
freezes at the crossing tick, so the overrun sits at `+0:00` and the staleness
that retires the bar never arrives — and because Wake Lock is holding the screen
awake, no visibility event comes along to unstick it either. The interval now
runs while the bar is shown and terminates when staleness hides it, so it lives
at most twice the rest it serves. Two reviews found this independently.

**Adjust, skip and restart are component state, and the Wake Lock toggle is for
the session.** Making any of them durable would take an online profile write, an
eleventh operation kind, or localStorage shadowing a column the settings screen
will own. What is lost to an iOS page eviction is a conservative fallback rather
than a wrong answer — the timer under-reports and one tap restores it. When a
general settings screen arrives it should own `unit_system`, `effort_scale`,
`rest_timer_default_seconds` and `wake_lock_enabled` together, and it must
mirror the snapshot schema's bounds on `restTimerDefaultSeconds` (positive, at
most 3600): the column is an unconstrained `integer`, and a value outside those
bounds would fail the snapshot parse and read back as "no cached workout".

**Known and accepted:** nothing can tell the user the rest is over while the
screen is locked — no background execution, no Web Push before M6, no Vibration
API on iOS Safari. Recorded in `PWA.md` §3 so dogfooding does not file it as a
bug.

### 2026-08-29 — the logger reads the queue, it does not remember it

Slice D2 (the strength flow) landed. Two decisions and one bug are worth
carrying forward.

**Queued set operations are projected in `resolveActiveSession`, not held in
component state.** The D2 handoff instructed component state; that was
overridden after checking it against this phase's own success criteria. Once
`start_session` drains, the resolver takes the session from server truth, so
every `complete_set` queued afterwards is invisible to it — a refresh
mid-workout would redraw completed sets as empty, failing "refresh + force-close
mid-workout → resume with pending ops intact". Worse than the display: the user
re-taps, and the second operation carries a fresh `opId`. Idempotency keys on
the operation id, so the ledger cannot recognise the two as one act, and the set
applies twice. `OFFLINE_SYNC.md` §2 already prescribed the fix — "UI reads
pendingOps + snapshot together at render time" — and folding at read time is not
the snapshot WRITE the 2026-08-29 entry below forbids. Nothing durable moves.

The appliers are idempotent and skip an absent target, because §6's reclaim
re-delivers an operation whose response was lost: after a snapshot refresh the
base already carries its effect. `status` is deliberately not consulted — a
failed operation keeps its effect on screen beside its failure, and discarding
it is what takes the effect away (§11).

**Restructuring the resolver fixed a latent bug.** It returned the snapshot's
session before ever reading the queue, so a workout finished or abandoned with
no network went on rendering as active. The end operations themselves are D5;
the resolver shape that handles them is here now.

**A fourth snapshot key, `preferences: {unitSystem, effortScale}`.** The logger
renders pounds or kilograms and RIR or RPE, and a cold start must get both
right; the only other client path to them is `/api/onboarding/status`, which §7
keeps out of the service-worker cache by design. Built from the profile row the
snapshot service already read for the timezone. Rejected: deriving the unit from
`previousPerformance[].entryUnit` (absent for an exercise never performed, stale
after a preference change) and a second cookie (profile state maintained by code
other than the profile's — the drift that ruled out localStorage for identity).
D3's rest-timer and wake-lock fields should join this key with Zod `.default()`
rather than as required fields, so a cached snapshot is not invalidated again.

**Known and accepted:** the engine refreshes the snapshot only after a whole
drain completes with no halted group, so an operation accepted just before the
network dies is gone from the queue while the snapshot predates it, and that one
set reads uncompleted until a clean drain. Display staleness, not lost work.
Pinned by a test.

**Two bugs found in review, both fixed, both worth not repeating.**

A controlled `input[type="number"]` reports an empty value for anything not yet
a valid float, so `135.` read back as nothing while the box still showed it, and
completing there would have recorded a set with no load while the screen showed
one. The row now holds typed text and parses when an operation is built.

The queue query was keyed on the engine's pending COUNT, which does not change
when a drain flips an operation from `pending` to `failed` in place — so the
failed-operation surface never appeared for a failure that happened while the
screen was open, which is the only way it happens. The query is invalidated from
the engine's own notifications instead.

**The §11 escape hatch is reachable at last.** Nothing called
`discardOperation` or `retryFailedOperations` before, and §6 halts a group at
its first permanently-failed operation — a workout's group being the whole
session. It renders with no active session too, since a refused end operation is
itself a reason no session resolves, and a parked check-in belongs to no workout
at all.

### 2026-08-29 — the offline cold start did not work, and why

Found while building slice D1, proved rather than inferred: with no network the
logger rendered "Sign in to see your workout" instead of the cached session.

The cause was a gap between two correct decisions. Giving each user their own
IndexedDB queue (commit 9fb252f) fixed a real defect — queued work delivered
under whoever signed in next on the same browser. Keeping `/api/*` out of the
service-worker cache (src/app/sw.ts) is equally deliberate, so there is exactly
one offline data source and auth responses are never served stale. Together
they left the client with no way to learn its own user id offline: the database
is named after the user, and the only source of the id was a request that
cannot succeed in airplane mode. `/today` had carried the same hole since that
commit — its `SyncEngineProvider` sits behind the session query, so offline it
mounted neither the check-in nor anything else.

This is the phase's headline success criterion, so it could not wait for slice
D5 to discover.

**Fix: a companion `cyclefit_user` cookie**, not httpOnly, set in
`createSession` and deleted in `destroySession`, with the session's own
lifetime. `/api/auth/session` backfills it for sessions that predate it, since
a valid session should not require signing out and back in to gain an offline
cold start. The name is declared once in `src/lib/auth/user-cookie.ts` and
imported by the server module, because the server module is `server-only` and
two copies of a cookie name that must match is the kind of duplication that
drifts silently.

Alternatives rejected. Caching an identity response in the service worker
contradicts the `NetworkOnly` rule for `/api/*` and its stated reasoning about
auth responses. Returning to a single shared database reverts the fix 9fb252f
made. Enumerating databases with `indexedDB.databases()` stores nothing new but
is unimplemented in Firefox and ambiguous with two users on one browser —
failing precisely where the per-user split matters. Keeping the id in
localStorage works, but leaves it managed by different code from the session it
describes, so the two can drift and open one user's queue under another's
session.

**Accepted consequence.** Offline the app cannot authenticate, so "signed in"
becomes "this device was last used by this person", and it renders and logs on
that basis. The alternative considered was read-only-until-verified, which was
rejected because it fails the criterion the offline design exists for: a gym
with no signal is exactly when logging has to work. Anything reaching the server
still carries the real session cookie. Recorded in ARCHITECTURE.md "Auth" and
OFFLINE_SYNC.md §2.

The check-in is deliberately not shown offline while the profile is unknown: its
bodyweight field is denominated in the user's own unit, and defaulting an
imperial user to kilograms would put the wrong unit in front of them at the
moment they are least able to notice. The workout card needs nothing from the
profile and renders either way.

### 2026-08-29 — the logger route, and two decisions about rescheduling

**The logger is `/workout`, with no session id.** This closes the precache
question the offline-client slice left open and that four handoffs carried
without resolving.

`additionalPrecacheEntries` takes concrete URLs with a revision, which is why
`/today` could be precached: it builds as static. A dynamic route builds as
server-rendered-on-demand, and App Router has no static-fallback shell —
`generateStaticParams` cannot enumerate session ids that do not exist yet. So
there is no URL to precache, and offline cold start of the logger is the
phase's headline criterion.

The alternative considered was keeping `/workout/[sessionId]` and serving it a
synthetic precached shell through a Serwist document route ordered ahead of the
`/~offline` fallback, with the client parsing the id off `location.pathname`.
Rejected: it puts branching service-worker logic in the one path that must not
fail in airplane mode, to preserve an id the client can already derive.

One active session is an invariant the data layer holds — `findActiveSession`
filters `status = 'active'` with `limit(1)`, and the snapshot carries a single
nullable `activeSession`. `/workout` therefore means "the workout you are in
the middle of", which is what a cold start after a force-quit has to resolve
from a cached document and nothing else. It is also more forgiving of the
failure it exists for: a force-quit loses the tab, and with it the id that the
dynamic route needed to get back.

Per-session URLs were only ever wanted for history, and this file already
scopes history to `/history` + `/history/[sessionId]` — Server Components,
read-only, no offline requirement, so dynamic routes are correct there.

`docs/PWA.md` §2 and `docs/FRONTEND_DATA_ARCHITECTURE.md` §1 were amended to
match. The offline-client slice's entry below still describes the question as
open; that entry is a record of what was true when it was written and has been
left alone.

**Reschedule is online-only, and leaves this phase's logger work.** Step 5 says
"reschedule … via op". Rescheduling is a planning act done at home with a
network, not something done mid-workout in a basement; what must survive no
signal is logging sets, and that already does. No eleventh operation kind for
it.

**An unplanned rest day is the better shape, and is deferred to its own slice.**
One tap to skip today reads better than picking a target date, but it is not
the cheap change it looks like. Today's plan is
`daysBetween(cycle.startsOn, today)`, so moving the start date forward resolves
_tomorrow_ correctly while resolving _today_ to the day already trained.
Correct behavior needs the mapping to become "days since start, minus rest days
taken" — and that mapping is computed in four places which must agree:
`buildTodayPlan`, the plan builder's weekday labels, `cycleEndDate`, and Phase
4's review. A plan screen and a Today screen disagreeing about which day it is
would be worse than not having the feature.

It is a migration too, not a constant: `OPERATION_KINDS` is backed by the
`client_operation_kind` Postgres enum, and those tables now hold real data.

Note `workout_days.is_rest` already exists and the snapshot carries it —
_planned_ rest days are modelled; this is only about unplanned ones. Deferred
until the logger has been dogfooded, because two weeks of real use answers
whether an unplanned rest day should slide the whole cycle or simply skip a
day, and that is cheaper to settle with evidence than by argument.

### 2026-08-25 — onboarding, the manual cycle builder and the check-in (slice C1)

Step 4 is complete apart from 4b, which was split out. The AI first cycle keeps
its own timebox and its own documented fallback; onboarding plus the builder is a
coherent AI-free deliverable that unblocks the logger slice, and it settles the
two contracts 4b needs — the planner's input is the onboarding answers, and the
review screen's edit surface is the manual builder.

**Shipped.** Onboarding (`/onboarding`) writing `user_profiles`, `user_equipment`
and `movement_restrictions` in one transaction, with a crude restrictions form so
the table is populate-able before the safety gates. The manual fourteen-day cycle
builder/editor (`/plan`, `/plan/new`, `/plan/[cycleId]`) with rest days, groups
(normal/superset/circuit), planned exercises carrying targets and
`progression_strategy`, and a transactional activation. The daily check-in on
`/today` with an optional bodyweight, and it is the first surface that writes
through the Dexie queue rather than posting directly. Migration
`0005_profile_onboarded_at`.

**Verified.** `pnpm verify` exit 0. Unit + component 347 (from 269). Integration
289 (from 243). e2e 27 (from 26). Reference catalog unchanged at 3,240 exercises
/ 3,240 embeddings.

Forty-seven mutation proofs, each confirmed applied by a fixed-string grep count
before its result was believed, then reverted. Forty died on the first pass.
Seven survived: five were tests that could not tell right from wrong and are
fixed, two were comments claiming a protection the code did not provide and the
comments are corrected. One further substitution was refused outright by the
harness because its anchor was not unique — the guard working rather than a false
"survived".

**The AI gateway was probed live**, which the phase file asked for before
building 4b around it. It answers: HTTP 200, 1,638 models, `x-omniroute-version
3.8.49`. Four findings 4b needs. `response_format: {type: "json_schema", strict:
true}` is genuinely enforced — a schema was honoured against a prompt explicitly
demanding plain prose. `stream: false` must be sent explicitly or the response is
SSE, not a JSON body. Provider, resolved model, cost and latency arrive as
`x-omniroute-*` response headers, not in the body, which is where `ai_runs` will
have to read them; `usage.total_tokens` does not equal the sum of its parts, so
it must be persisted rather than derived. `auto/*` aliases route
non-deterministically, so `AI_PLANNER_MODEL` — currently unset — should be pinned
to a concrete model or `ai_runs` comparisons mean nothing.

**One contract conflict for 4b to settle.** The existing `PlanDraftPayload`
in `src/server/ai/gateway/types.ts` uses `dayIndex` 1-14; `AI_SAFETY.md` gate 1
and the `workout_days` table both use `day_offset` 0-13. C1 uses 0-13 throughout.

**Decisions worth not relitigating.**

| Decision                                                                        | Rationale                                                                                                                                                                                                                          | Alternative rejected                                          |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `user_profiles.onboarded_at` is an explicit stamp                               | Deriving "has onboarded" from whether the answers happen to be populated pushes a long-standing user back through onboarding the first time they clear a goal in settings. It also records _when_, which the dogfood window wants. | Deriving it from `primary_goal` and `available_days`          |
| The offline queue is one Dexie database per user                                | IndexedDB is per origin and the server takes the user from the session cookie, so a shared store delivers one person's queued check-in under the next person's session on a shared browser.                                        | One store, guarded by a user stamp on each row                |
| Sign-out stops the drain but neither closes the connection nor clears the queue | Closing mid-drain is an unhandled rejection rather than a handled storage failure; deleting the queue destroys unsynced work, which is the one thing the offline design exists to prevent.                                         | Clearing the queue on sign-out                                |
| Equipment is replaced as a set, restrictions are deactivated                    | Every catalog row is a checkbox, so an unchecked box is a positive statement. `movement_restrictions.active` exists precisely so a resolved restriction survives as the reason it once existed.                                    | Merging equipment; deleting restrictions                      |
| A save replaces the whole plan rather than diffing it                           | The editor submits the entire tree, so an incremental update would infer deletions from absence — and getting that wrong drops a day's work silently instead of failing.                                                           | A diff against what is stored                                 |
| Only a draft is editable, and activation decides that in the statement          | An active cycle has sessions logged against its `planned_exercises` rows. A pre-read cannot enforce it: two activations of one draft both see `draft` under READ COMMITTED.                                                        | A pre-read, which is the TOCTOU shape already fixed once here |
| Position and group position come from array order, not the wire                 | They are properties of where a thing sits in the tree; a client-sent position could disagree with the order that same client displayed.                                                                                            | Carrying position in the payload                              |
| Bodyweight rides on the `checkin` operation                                     | It is measured by the same form at the same moment, and a separate operation could be accepted while the check-in beside it was parked. Absent means "not measured", so it never erases the day's reading.                         | Its own operation kind                                        |
| The exercise picker searches names, not vectors                                 | Semantic search sits behind `ENABLE_EMBEDDINGS`, which is false by default and pinned false for e2e, so the vector endpoint answers 503 on the ordinary path. A builder wants the row it named, not neighbours.                    | `/api/exercises/search`                                       |
| Activation is not optimistic                                                    | FRONTEND_DATA_ARCHITECTURE §4: transactional and one-shot. A false "active" that rolled back would have the user believe a cycle is live when it is not.                                                                           | Optimistic activation                                         |
| `/today` renders a screen with nothing to click while redirecting               | The route is `force-static`, so the check cannot be a Server Component redirect and always runs after hydration — leaving the nav up means a tap lands on a link detached before the click resolves.                               | Redirecting with the ordinary screen still on show            |
| The bottom navigation is deferred to the logger slice                           | Three of its four destinations do not exist yet. Flagged rather than silently dropped.                                                                                                                                             | Building it now around one real route                         |

**Review gate.** A `tester` audit and a `code-reviewer` pass both ran, told to
work directly rather than fan out; the working tree came back byte-identical.
The code-reviewer raised one High and three Medium findings. The High was real
and is fixed: sign-out left the sync engine and its queue behind for the next
user on a shared browser to drain, a data-misattribution path this slice created
by being the first thing ever to enqueue. Two Mediums were real and are fixed —
a concurrent activation race, and three onboarding enum tuples that a doc comment
claimed were pinned against the Postgres enums when no test pinned them. The
third Medium was this documentation, not yet written at the time it looked.
The tester's High was a defence-in-depth test gap rather than a live hole: the
plan-replacing update was already gated by an owner-scoped `SELECT ... FOR
UPDATE`, but no test would have caught the write being broadened, so the scope is
now repeated in the statement and a two-user test covers it. Its claim that
`cycleEndDate` had no month- or year-boundary coverage was refuted — those tests
exist, including a leap day.

### 2026-08-25 — backend slice delivered (schema, op ledger, appliers, snapshot)

Steps 1 and 2 are complete, plus the previous-performance service and the
snapshot read that the Dexie cache will be built against. No client code, no UI.

**Shipped.** Migration `0004_workout_logs_and_op_ledger` creates all fourteen
tables (the eleven this phase owns plus `ai_runs`, `plan_drafts` and
`client_operations`); `POST /api/workouts/ops` with the ten appliers;
`GET /api/workouts/snapshot`; `pnpm sweep:ledger`.

**Verified.** `pnpm verify` exit 0. Unit + component 174 (from 159).
Integration 231 (from 125). e2e 26 (from 23). Migration applied to
`cyclefit_test`, `cyclefit_e2e`, `cyclefit`, and to a scratch database from
zero. Reference catalog unchanged at 3,240 exercises / 3,240 embeddings.

Nine mutation proofs, each confirmed applied by grep count before its result was
believed, then reverted: both partial unique indexes dropped (2 red); the
ownership scoping removed from the applier subqueries and the two session
updates (8 red, one per cross-user case); the cycle and planned-exercise
ownership checks removed from `start_session` (2 red); the ledger replay branch
disabled (4 red); a rejected operation keeping its ledger claim (1 red); the
`dense_rank` id tiebreak removed (1 red); the timezone-aware local date replaced
with a UTC read (2 red); the outcome-to-status mapping inverted (2 red). One
earlier attempt silently failed to apply and produced a green run — caught by the
count, not by the result.

**Decisions worth not relitigating.**

| Decision                                                                      | Rationale                                                                                                                                                                                                                                                                | Alternative rejected                                                 |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| The ledger claim, the apply and the result write are ONE transaction          | OFFLINE_SYNC §7 read literally leaves a window where a replay arriving mid-apply reads a null result and answers null. Proven by a test that holds an uncommitted claim open and asserts the second delivery has not settled.                                            | The two-statement sketch, which is racy                              |
| A rejected operation leaves no ledger row                                     | A 4xx parks the operation as permanently failed; a manual retry must be able to re-attempt it rather than read back a claimed row with an empty result.                                                                                                                  | Keeping the claim, which makes a retry answer 200 with nothing in it |
| Ownership is a WHERE clause inside the statement, never a pre-read            | A read-then-write is the TOCTOU shape that had to be fixed in the custom-exercise create.                                                                                                                                                                                | Checking ownership then writing                                      |
| The client mints every id in the session tree                                 | A session begun in airplane mode already refers to ids no server has seen, so the server cannot expand a plan and hand ids back.                                                                                                                                         | Server-generated session/log/set ids                                 |
| `POST /api/workouts/ops` is NOT rate limited                                  | A queue drain legitimately bursts a whole offline session at once and §6 maps every 4xx to permanent failure, so a 429 would park real workout data. Recorded in ARCHITECTURE.md rather than left implicit.                                                              | A limit, which would need the drain to treat 429 as retryable first  |
| A second active session answers 409 via the partial unique index              | An application check races under READ COMMITTED; the index does not.                                                                                                                                                                                                     | A pre-read of the active session                                     |
| A replay with a different payload returns the first result and logs a warning | §7 makes the payload hash an audit signal, not a block; refusing would park a real workout over a field nobody reads.                                                                                                                                                    | Rejecting the mismatch                                               |
| `plan_drafts` ships now and `training_cycles.plan_draft_id` is a real FK      | DATA_MODEL says the drafts table ships in this phase; a plain uuid would need a later ALTER on a table holding real training history. This phase file's "Related Code Files" says plain uuid in one place and a real FK in another — DATA_MODEL is the higher authority. | A bare uuid column                                                   |
| One snapshot endpoint, not three                                              | The client overwrites its snapshot wholesale, so separate reads could persist a torn state — a plan from before a substitution beside a session from after it.                                                                                                           | Separate plan/session/names endpoints                                |
| Previous performance excludes active AND abandoned sessions                   | Prefilling from a workout that was walked out of halfway proposes the abandoned numbers as the standard to beat.                                                                                                                                                         | Most recent session of any status                                    |
| The ledger sweep ages rows by `created_at`                                    | The operation id encodes a phone's clock, wrong by days in airplane mode, and `applied_at` is nullable in shape. Required adding `created_at`, which DATA_MODEL's Conventions already put on every table.                                                                | Sweeping by `applied_at` or by the uuidv7 timestamp                  |
| `getWorkoutSnapshot` takes the instant as a parameter                         | Which day it returns is a function of the instant AND the zone; leaving the clock ambient makes every boundary case untestable except by waiting for it.                                                                                                                 | Reading `new Date()` inside                                          |
| A check-in replaces rather than merges                                        | It is a whole form; merging would make clearing a value impossible — there would be no way to say "actually I'm not sore".                                                                                                                                               | Patch semantics                                                      |

**Two columns added that DATA_MODEL does not list, both additive.**
`planned_exercises.target_assisted_load_kg`, because DATA_MODEL's `set_logs`
section says an exercise is assisted-loggable "when its planning row carries a
target assisted_load" and nothing else made that implementable; and
`client_operations.created_at`, per the sweep decision above.

**Deferred to the UI slices, deliberately.** `bodyweight_entries`, `ai_runs` and
`plan_drafts` are created but unwritten — the check-in operation records
`daily_checkins` only, and the optional bodyweight field arrives with the
onboarding and check-in UI. `user_equipment` and `movement_restrictions` are
likewise created and unwritten until onboarding.

**Review gate.** A `tester` audit and a `code-reviewer` pass both ran. The
tester raised seven findings, all INFERRED: three were refuted by mutation
evidence already in hand (the duplicate-delivery and rejected-operation tests do
NOT survive removal of the mechanisms they cover), one was refuted by the type
system, two were declined because §6 drains FIFO per session so one client never
issues those operations concurrently, and two were accepted and fixed — no
HTTP-level test of the handlers, and a `Promise.all` race that did not
deterministically force lock contention. The code-reviewer pass came back
materially incomplete (one of five verifier subagents returned; seven of eight
adversarial targets unchecked) with a single finding, a duplicated twenty-column
select list in the previous-performance read, which was real and is fixed. The
seven unchecked targets were then closed directly with tests and mutation
proofs rather than by another delegation round.

### 2026-08-25 — offline client delivered (Dexie store, op queue, sync engine)

Step 3 is complete. `src/lib/offline/` exists and is proven; no UI, so steps 4-8
are untouched.

**Shipped.** `src/lib/offline/{uuid,db,queue,sync-status,sync-engine}.ts` plus
`src/lib/workouts/snapshot.ts`, the browser-safe Zod contract for the snapshot
response. `dexie@4.4.5` and `fake-indexeddb@6.2.5` added, both pinned exactly —
jsdom ships no IndexedDB, so without the second one none of this is testable.
The jsdom vitest project now also collects `*.test.ts`, since the queue needs a
browser but has no JSX.

**Verified.** `pnpm verify` exit 0. Unit + component 269 (from 174). Integration
243 (from 234). e2e 26, unchanged — there is no UI in this slice. Reference
catalog unchanged at 3,240 exercises / 3,240 embeddings. Twenty-eight mutation
proofs, each confirmed applied by a fixed-string grep count before its result was
believed, then reverted.

Two of the first twenty survived, and both were real gaps rather than noise.
Removing the stranded-send reclaim left the suite green because nothing skipped a
`sending` row — the doc comment described a bug the code did not have. Sorting
the FIFO read by the clock instead of by insert order also stayed green, because
the clock-jump test asserted against Dexie's `orderBy` directly rather than
through the function the drain actually calls. Both closed, and both mutations
now go red. Fixing the first surfaced a third defect: the status check read a
listing taken before the loop began, so the guard it protected was inert against
anything that changed during a request — including an operation the user
discarded mid-drain. Each row is now re-read immediately before it is sent.

One earlier mutation run reported all twenty as "not applied". The cause was the
verification itself: `grep -c` read the marker as a regex rather than a literal
and matched nothing. It failed in the safe direction — no false green — but it is
the same class of failure the previous session hit from the other side.

**Decisions worth not relitigating.**

| Decision                                                        | Rationale                                                                                                                                                                                                                         | Alternative rejected                                            |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| The FIFO index is `queueGroup`, not `sessionId`                 | A check-in belongs to no session and IndexedDB does not index an absent key, so a check-in keyed that way is invisible to the drain and never sends. Check-ins share one group, which also preserves their same-day order.        | The doc's literal `sessionId`                                   |
| A `sending` row is reclaimed at drain start, and skipped after  | The status is persisted, so a killed app strands the row and everything behind it forever. After the reclaim, a `sending` row can only belong to another runtime, and halting its group preserves order.                          | Following §6's "skip" alone, which strands work permanently     |
| 408 and 429 are retryable                                       | Both mean "not now". §6 maps every 4xx to permanent, so a limit appearing in front of the endpoint later would park real logged work as unrecoverable.                                                                            | Treating every 4xx alike                                        |
| Each row is re-read immediately before it is sent               | A request takes time and the queue stays writable: deciding from the opening listing would re-send an operation the user discarded mid-drain.                                                                                     | Trusting the listing, which made the in-flight guard inert      |
| The snapshot is refreshed wholesale after a drain, never merged | Every id in an operation's result was minted by the client, so a merge reconstructs what the phone already knows while risking a snapshot half from before the write and half from after. §2 replaces it wholesale regardless.    | §6's per-kind merge                                             |
| The backoff ladder is a pure exported function                  | Inferring the delay by advancing a fake clock and watching for a request makes the assertion depend on IndexedDB's scheduler settling in the same tick — a property of the harness, not of the backoff. Three tests failed on it. | Asserting the delay through a fake clock                        |
| The snapshot response gets its own browser-safe Zod contract    | It is the offline cold start's only input, so a malformed payload persisted there cannot be recovered without a network. Pinned against the server's own type in both directions by unit test, since nothing else connects them.  | Casting the response, or deferring the contract to the UI slice |
| A cached snapshot is validated on read as well as on write      | A row written by an earlier build is read by a later one (§11). Degrading to "no cached workout" is a state the screen can render; an exception during hydration is not.                                                          | Trusting what was validated on the way in                       |
| The engine takes its network, clock and connectivity as inputs  | Every interesting branch here is a branch on one of them, and the integration suite points the transport at the real Route Handler rather than at a mock.                                                                         | Mocking `fetch` and proving only the branches                   |

**Deliberately not built.** No React hooks, no logger UI, no Today wiring — the
engine publishes state and the screens are Slice D. The
`/workout/[sessionId]` precache question is still open and still lands there.

**Review gate.** A `tester` audit and a `code-reviewer` pass both ran, each told
to work directly rather than fan out; the working tree was fingerprinted before
and after and came back byte-identical. The reviewer covered all eight of its
targets itself, which the previous slice's fanning pass had not.

Four findings, all accepted after independent verification. Both agents
separately found the same real defect: six drain attempts nobody awaits — three
event listeners, the scheduled retry, and the drain following a discard — were
fired with a bare `void`, so a storage failure surfaced as an unhandled rejection
over something the next trigger retries. The tester called two test gaps
cosmetic; a mutation showed the first was not, since the read that orders the
drain's groups could be re-sorted by the device clock with every test still
green. The reviewer's remaining finding was that the reclaim comment claimed more
than it should, which was correct, and one unreachable classification edge — a
status no branch claims, such as a 3xx from a proxy — which was worth closing
anyway because the old fall-through reported the phone as offline when the
request had plainly arrived.

Nothing was refuted, and nothing either agent raised turned out to need a
decision reversed.
