# CycleFit Product Spec

Distilled authority from the master spec (2026-08-24) + accepted decisions in
`plans/reports/2026-08-24-build-vs-opengym-decision.md`. **This spec wins on
conflict** — the decision report is a historical snapshot distilled INTO this
document; where its details drifted (e.g. metric lists), this spec is current.

## 1. Vision

Self-hosted, mobile-first, installable PWA workout app with adaptive AI-assisted
training plans. Feels like a polished gym tracker; intelligence stays behind the
scenes. Primary loop: open → today's workout → start → log sets → rest/continue →
finish. User never feels like they operate an AI dashboard, spreadsheet, database,
or analytics app.

Three intelligence layers — AI never replaces layers 1-2:

1. **Raw workout data**: sets, reps, load, duration, distance, RIR/RPE, bodyweight,
   history, recovery.
2. **Deterministic training engine**: progression, stalls, deloads, PRs, volume,
   adherence, exercise eligibility, allowed actions.
3. **AI coach**: 14-day programming, schedule adaptation, exercise selection,
   inspiration integration, variety, explanations. Selects among layer-2 allowed
   actions; cannot invent progressions or mutate the DB.

App remains fully useful when AI is unavailable.

## 2. Core product loop

1. Onboarding: goals, availability, equipment, preferences, limitations, novelty.
2. Exercise Knowledge Base seeded by Excel import (+ user-created + approved
   inspiration exercises).
3. User follows a 14-day training cycle, logs workouts.
4. Deterministic engine computes progression + review metrics.
5. End of cycle: engine emits allowed training changes → AI proposes next cycle
   from those options → app validates → user reviews/edits/rejects/regenerates/
   approves → approved plan becomes next cycle.
6. Previous cycles and logs are immutable.

## 3. Differentiators

- **Adaptive 14-day cycles**: reviewed against adherence, set completion, rep/load
  performance, RIR/RPE, progression status, stalls, deload indicators, duration,
  recovery/energy/soreness, pain flags, schedule/equipment changes, preferences,
  skipped exercises, boredom, novelty preference.
- **Inspiration Inbox**: save exercises from Instagram/TikTok/YouTube/uploads →
  media resolver → sampled frames → AI analysis → candidate → matching → user
  approval → Knowledge Base → future planning (§19).
- **Exercise Knowledge Base**: normalized DB — exercises, aliases, variants,
  relationships, muscle/equipment mappings, movement patterns, modalities, media,
  sources, provenance, embeddings. Excel workbook is import source only, never the
  production datastore.

## 4. openGym boundary

openGym (`github.com/arvids-unavailable/openGym`, AGPL-3.0) is CycleFit's design
source (decided 2026-09-03; this supersedes the earlier "ideas only" rule and the
2026-08-24 build-vs-openGym verdict). CycleFit is therefore licensed
AGPL-3.0-or-later and credits openGym in `NOTICE.md`.

- **Copy, with a header.** Design tokens, component CSS, icon paths, controls,
  sheet and toast behaviour, the tab bar, the rest-timer bar and the progression
  module (`progression.js`, the session-reading half of `history.js`, `onerm.js`,
  `effort.js`, with their tests) are copied or translated from one pinned commit.
  Every derived file starts with a comment naming the openGym path, the commit and
  the licence; `tests/unit/derived-file-headers.test.ts` enforces it. The
  inventory of what is copied lives in `docs/DESIGN_SYSTEM.md`.
- **Never fork.** openGym's server, Zustand store, React Router, Vite, Capacitor,
  service worker, i18n, importers and admin dashboard are not used. CycleFit's
  data model (14-day cycles, `set_logs`, cycle reviews), backend, offline sync and
  AI layers stay CycleFit's; copied UI is rebuilt against CycleFit's queries and
  mutations.
- **Data and media are not code.** openGym's exercise dataset is not copied; the
  matched-exercise media pipeline fetches from `hasaneyldrm/exercises-dataset`
  under that dataset's own terms (see §4 of `NOTICE.md`, `docs/DATA_SOURCES.md`).
- wger (also AGPL) remains a possible future import source only.

## 5. AI infrastructure boundary

User runs an existing self-hosted OmniRouter (multi-provider model router).
CycleFit treats it as an external OpenAI-compatible service. Never deploy,
install, clone, or configure OmniRouter; never manage provider credentials;
never reimplement routing.

App-level abstraction (see docs/AI_ARCHITECTURE.md):

```
AiGateway { generateWorkoutPlan, analyzeExerciseMedia, summarizeWorkout, createEmbeddings }
├── OmniRouterGateway
└── FakeGateway   (mandatory for dev/tests; CI never requires OmniRouter)
```

Logical model roles via env (never hardcode model names):
`AI_PLANNER_MODEL`, `AI_VIDEO_MODEL`, `AI_FAST_MODEL`, `AI_EMBEDDING_MODEL`,
plus `AI_GATEWAY_BASE_URL`, `AI_GATEWAY_API_KEY`, `ENABLE_AI`.
Never compare vectors from incompatible embedding models; store model metadata.

## 6. Stack (mandated)

Next.js App Router · React · TypeScript strict · pnpm · Tailwind CSS · shadcn/ui ·
Lucide · React Hook Form + Zod · TanStack Query/Table (Virtual only when justified)
· PostgreSQL + pgvector · Drizzle ORM/Kit · Vitest + RTL + Playwright · ESLint +
Prettier · Docker + Compose.

Modular monolith: Next.js → application/domain layer → repositories → Drizzle →
PostgreSQL+pgvector. Do NOT introduce microservices, Kubernetes, GraphQL, Redis,
Convex, separate backend/AI service, or a second primary database without a
documented requirement. Domain rules never live in React components; route
handlers stay thin. Repository layout per docs/ARCHITECTURE.md.

## 7. User profile

display name, timezone (default America/Chicago), unit system, primary goal,
training experience, preferred/available days, max workout duration, available
equipment, preferred/disliked exercises, movement restrictions, recovery
preferences, novelty preference, RIR-vs-RPE preference, notes.
Cycle length: 14 calendar days.

Where each is edited: the display name in Settings → Account (its own
`PUT /api/settings/account`, because the name is on `users` while the
preferences are on `user_profiles`); the primary goal, training experience and
timezone in Settings → Profile, travelling in the preferences PUT. The timezone
is captured from the device at onboarding — the deployment default applies only
when the device reports no usable zone — and it decides which calendar day the
snapshot, the planner, the rest-day rotation and the coach call "today", so a
change moves which day is today from the next read on.

## 8. Novelty preference

`consistent | balanced | fresh | experimental` — from mostly-established
exercises to high accessory variation. Novelty never overrides safety, equipment,
progression, recovery, or goals.

## 9. Exercise modalities & measurements

Never assume weight×reps. Modalities: strength, bodyweight, timed, distance,
cardio, unilateral, isometric (extensible). Measurements: load, reps, duration,
distance, speed, incline, bodyweight, added_load, assisted_load, reps_per_side,
RIR, RPE. UI adapts by modality; irrelevant fields never shown. Bodyweight is not
zero load (supports BW, BW+load, BW−assistance).

## 10. Muscles / variants / preferences

Muscle roles: primary/secondary/tertiary; AI muscle labels normalize into the
controlled taxonomy — arbitrary AI strings never create categories. Variants are
explicit relationship rows (e.g. Cable Curl → Bayesian/Rope/Single-Arm/Kneeling).
Per-user preference rows track favorite/disliked, interest & novelty scores,
times_performed, last_performed/suggested, notes.

## 11. Excel import

Workbook: `Functional+Fitness+Exercise+Database+(version+2.9).xlsx`, sheet
`Exercises`, header row 16, ~3,240 rows × 31 cols. Import source only. Command:
`pnpm import:exercises <file>`. Pipeline: inspect → validate headers → normalize
(muscles/equipment/movement/modality) → dedupe → transactional insert. Dry-run
preview + summary report. Track `import_runs` (file hash detects repeats),
preserve raw rows as JSONB in `exercise_import_records`. Provenance per source:
name, URL, version, license, attribution, external ID (docs/DATA_SOURCES.md).
Known quirks: 15 preamble rows; duplicate column names; `Unsorted*` sentinels;
demo URLs live in hyperlink relationships, not cell text.

## 12. Training cycles

Tables per docs/DATA_MODEL.md. Cycle = exactly 14 days, start/end dates, goal,
optional previous-cycle ref, source metadata, approval required before
activation. Statuses: draft/active/completed/archived. One active cycle per user.
Groups: normal/superset/circuit — grouping independent of exercise identity.
**Reset**: an active cycle with no started workout can be replaced. The current
cycle stays active and usable while the replacement is planned and reviewed; the
swap happens only when the user approves the draft, and cancelling leaves the
original untouched. A started workout refuses the reset and says so. Endpoint
contract: docs/DATA_MODEL.md.

## 13. Workout experience requirements

- **Today screen** (`/today`): a greeting by time of day and name, today's
  workout, check-in, estimated duration, progression explanation, previous
  performance, start, reschedule, upcoming; rest-day state.
- **Take rest today**: brings the nearest later rest day in the same plan week
  forward and shifts the workouts between them by one day, preserving their
  order and the cycle's own dates. It never crosses a plan week, never drops a
  session and never moves a started workout. When the move would land a workout
  on a weekday the user does not train, it needs an explicit one-off exception;
  when the plan week has no later rest day, it explains that instead of moving
  anything. Both this and **Reset plan** are online-only server operations
  applied against the plan revision the user reviewed — a plan that changed in
  between is refused, not applied blind — and neither is offered while the
  offline queue holds work. Offline logging is unaffected.
- **Logger** (phone-optimized, NOT a generic table): large tap targets,
  one-handed, minimal typing, fast set completion, quick load/rep adjust, RIR/RPE
  select, previous values prefilled, add/remove set, substitution, pain flag,
  rest+work timers, resume, offline-safe state, visible sync state.
- **Modality UIs**: strength SET/LB/REPS/RIR · bodyweight SET/REPS/ADDED/RIR ·
  assisted SET/REPS/ASSIST/RIR · timed SET/DURATION · distance SET/DIST/DUR ·
  cardio DUR/DIST/SPEED/INCLINE · unilateral SET/LOAD/REPS-PER-SIDE.
- **Previous performance**: show latest relevant sets when opening an exercise;
  prefill targets; never overwrite history.
- **Rest timer**: default + per-exercise override, adjust/skip/restart,
  timestamp-based accuracy, superset-aware (rest after last group exercise).
- **Work timer** for timed exercises; record actual completed duration.
- **Wake Lock** during active workout; graceful fallback; user setting; failure
  never blocks logging.
- **RIR and RPE**: both supported, user picks preferred scale, history preserves
  which scale was recorded; never treated as identical.
- **Navigation**: bottom bar Today/Plan/Start/Stats/Library; settings separate.
  The coach is a floating bubble under the name the user gave it, on every app
  screen except `/coach` (which is the conversation already) and `/workout`
  (the rest-timer bar owns that corner). It opens a non-modal panel over the
  screen and minimizes back to the bubble, so a suggestion can be checked
  against the plan underneath without leaving it; the entries on Today and the
  plan screens open that same panel. `/coach` remains the full-screen route for
  deep links, the no-model explanation and desktop. No sixth bar slot either
  way.
  History is the last segment of `/stats` and `/history` redirects to it; one
  workout stays its own route at `/history/[sessionId]` (cards on phone; admin
  tables on desktop).

## 14. Offline (MVP-critical — user's gym has no internet)

Installed-PWA + IndexedDB pending-operation queue; write to disk BEFORE network;
sync on reconnect/reopen; idempotent mutations keyed by client operation IDs
(complete/edit/add/remove set, finish workout, substitute); retries never
duplicate. Sync states: Saved/Saving/Offline/Pending Sync/Sync Failed — never
claim server persistence for local-only data. Queue survives refresh, PWA
close/reopen, network loss. Offline scope = active workout, not a DB replica.
Unsynced-count badge on Today. Details: docs/OFFLINE_SYNC.md.

## 15. Progression engine (deterministic)

Strategy abstraction `ProgressionStrategy.evaluate(ctx) → decision`. Initial:
manual, linear (configurable increment, lb/kg), double_progression (configurable
rep-range rules), amrap_based, time_progression, bodyweight_progression
(reps→sets→load→harder variation), repetition_progression. Stall = configurable
consecutive missed targets (missed WORKOUTS are not failures). Deload options on
stall: reduce load/volume, hold, change rep range, change exercise. Pain flags
override progression/deload. Every decision carries reason_code + human
explanation (AI may reword, never invent). PRs: highest load, est-1RM, most reps
@load, longest duration/distance, fastest pace — deterministic; est-1RM only for
appropriate modalities. Details: docs/PROGRESSION_ENGINE.md.

## 16. Cycle review & allowed actions (deterministic — AI never computes these)

A review is computed on demand from the review screen once the cycle's window
has closed — there is no cron, and the same user action that measures a cycle
completes it. A cycle the user reset is archived and never gets a review; a
workout recovered from a disconnected device after a review was taken makes it
stale, and it is recomputed in place rather than reconciled.

The MVP computes six metrics. Each is defined here exactly as the code
computes it (`src/domain/metrics/`), because these are the numbers a person
changes their training on:

1. **Adherence %** — distinct cycle days carrying a completed session, divided
   by the cycle's non-rest days. Days, not intentions: a second session on the
   same day counts once, and a rest-day rotation is invisible here because it
   moves a day's offset without changing how many days are workouts. Sessions
   with no day left in the cycle (ad-hoc work, a day an edit removed) are
   reported separately rather than folded in.
2. **Set completion %** — completed working sets over planned working sets,
   counted over completed sessions only: an unfinished workout has no honest
   denominator, and adherence already reports the ones abandoned. Extra sets are
   capped at what the slot planned, or one bonus set would make a day read as
   fully done. Individual per-set targets are the authority when the plan states
   them; warm-ups are never scored. Everything is attributed to the planned
   slot, so a substituted exercise still completes the slot's work.
3. **Per-exercise progression status** — the engine's own verdict for the
   exercise actually performed: first, up, hold, deload or off (§15), plus
   `pain`, which is not a prescription but the absence of one.
4. **Trend** — first against last performance of the exercise, and only ever
   like against like. One metric is chosen for the pair: the highest-priority
   one both ends can answer, in the order e1RM → load → duration → reps (e1RM
   and load only where a load exists, duration only for timed and cardio work).
   Two sessions is the floor; one point is not a trend. Loads are stored in
   kilograms and read in the user's own unit.
5. **Average effort** — the mean of the rated working sets in reps-in-reserve.
   An RPE log is converted, never mixed, so a history spanning a scale change
   is one series rather than two half-empty ones.
6. **Stalls** — consecutive sessions that missed the target, per §15's
   configurable threshold, with the exercises at that threshold flagged as
   deload-due.

Alongside them the envelope carries scheduled / completed / abandoned workouts,
planned / completed sets, personal records set inside the window, the
pain-flagged exercises, and a **missing-data** list naming what was never
recorded (effort, load, check-ins) so the review can say so instead of
averaging the three sets that happen to carry a number. The long tail —
substitutions, duration trend beyond the shorten signal, energy/recovery
aggregates, boredom — is additive later; the envelope is versioned so a new
metric costs no migration.

Allowed actions generated deterministically: keep, increase_repetitions,
increase_weight, decrease_weight, increase_sets, decrease_sets, change_rep_range,
substitute_exercise, move_workout, shorten_workout, add_recovery,
introduce_inspiration_exercise, no_change. Each: id, scope, current, proposed,
reason code, explanation, blocked + reasons. AI selects among these. Every kind
is emitted for a reviewed cycle whether or not it applies, because "why can I
not do this?" is a question the review has to answer; a blocked action carries
its reasons. A pain-flagged exercise offers only substitute_exercise,
add_recovery and no_change unblocked (§17). A timed exercise's deload surfaces
as `decrease_weight` — the engine shortens the hold, and there is no separate
kind for it. `introduce_inspiration_exercise` is unblocked exactly when the
inbox (§19) holds an approved exercise that is not already planned in a cycle
starting on or after its approval; it then proposes those exercises at two sets
and the analysis's rep suggestion clamped to 5–20 (8–12 where there is none).
With nothing approved it is offered blocked, so the review still answers "why
can I not add an exercise I saw?". Because the offer speaks in sets and reps,
an approved exercise whose modality is timed, isometric, distance or cardio is
left out of it and is added to a cycle by hand instead.

**Use deterministic plan.** From the review, one button drafts the next cycle:
it keeps the previous cycle's structure and applies only the unblocked
progression decisions, with no model involved. The draft opens on the plan
screen, where the user can edit it or throw it away like any other draft;
approving it completes the old cycle and activates the new one in one
transaction. It is refused while the review is stale, and asking twice opens
the draft that already exists rather than planning a second one. The new cycle
starts the day after the old one ends, or today when the review is read later;
each day keeps the weekday it was trained on, so a late start rotates the
fortnight rather than shifting it onto other days.

## 17. Safety rules (enforced independently of AI)

Pain blocks progression; never encourage training through pain; never diagnose;
no medical claims; insufficient history prevents aggressive changes; missed
workouts ≠ failures; novelty never overrides safety; history never silently
modified; AI cannot bypass progression limits.

## 18. AI planner contract

Input: goal, experience, schedule, equipment, session length, previous cycle,
cycle review, progression state, allowed actions, pain flags, recovery, history,
preferences, approved inspiration, novelty. No unrelated private data.
Output: strict Zod-validated PlanDraft (schemaVersion, 14 days, per-day exercises
with sets/rep-range/targets/rest/sourceType established|progression|inspiration,
changes[] with reasons, warnings[]). Validation gate: exactly 14 unique day
offsets, available days, exercise IDs exist, equipment, restrictions, pain flags,
modality-appropriate fields, rep/load/duration/RIR/RPE/rest bounds, session
duration, volume limits, progression caps, allowed-action IDs, inspiration
eligibility, no historical mutation. Invalid plans cannot activate. Plan review
UI shows previous vs proposed diff + explanations; actions: approve/edit/reject/
regenerate/use-deterministic. Approval is transactional. Safety chain: DB →
deterministic metrics → allowed actions → AiGateway → structured output → Zod →
domain validation → user review → transactional write. AI never mutates the DB.

Prompt-injection: workout notes, captions, transcripts, exercise descriptions,
spreadsheet text are untrusted data — never instructions.

AI runs tracked in `ai_runs` (task, requested/resolved model, provider, prompt/
schema versions, timing, status, validation errors, repair, hashes, approval)
for future model comparison; never hardcode one model as best.

**The next cycle, planned from a review.** Once a cycle is reviewed, a user on
a deployment with a model can ask for the next fortnight instead of taking the
deterministic one (§16). What the model is shown is the review's own numbers,
the fortnight just finished — already rotated onto the new start date, so "day
one" means the same thing to the prompt, the gates and the diff — and, per
exercise, only the moves the review left unblocked, each with the targets it
proposes. A blocked move is never sent. There is no weight in the schema and
none in the prompt.

Three rules decide whether the answer may be shown at all, on top of the ones
every generated plan passes:

- Every exercise it keeps names one of the moves that exercise was offered, and
  carries that move's numbers exactly — or last cycle's numbers where the move
  proposes none. An exercise the review offered nothing for is carried forward
  unchanged. A move used twice on one day, a move belonging to another
  exercise, and an id nothing offered are all refused.
- A new exercise is allowed only where a swap was offered, the exercise it
  replaces is actually gone from the plan, and it asks for no more sets and no
  more reps than the one it replaced.
- An exercise from the inbox (§19) is allowed only where the review offered
  one: it has to be in that offer, name the offer's own move, stay inside the
  sets and reps the offer proposed, ask for no duration, and appear at most
  once in the fortnight. Everything else must be an established exercise or a
  progression of one.

Weights come from the engine either way. The app copies last cycle's weight
onto each row, or the weight the named add-weight/deload move prescribed, and
only onto rows that carried one last cycle — a row with no history, and a
movement with nowhere to hang a weight, get nothing.

What changed is computed once, when the draft is written, and stored with it,
so the plan screen shows the same comparison every time it is opened: the
counts, one card per day that differs, before → after targets in the user's own
unit, the move each change enacted and the plan's own sentence about why, with
unchanged exercises collapsed behind their count and the plan's warnings
underneath. From there: approve (activation, which completes the measured cycle
and starts this one in one transaction), edit it in place, reject it,
regenerate it, or replace it with the deterministic plan built from the same
moves.

If the model cannot be reached, answers with something that is not a plan, or
answers with one the rules above refuse, the user still gets the deterministic
fortnight — with a line saying which of the three happened, so the engine's
plan is never presented as the model's. A refused answer is kept as an invalid
draft with its reasons, for the record and for comparing models later. With
`ENABLE_AI=false` the review offers only the deterministic plan and nothing
else about the flow changes.

## 19. Inspiration Inbox

Route `/inspiration`, reached from the library header: paste a URL or attach a
video/image, watch each entry's status, then review what was detected against
the exercises already in the library. Full pipeline in
docs/INSPIRATION_PIPELINE.md.

Saving: a URL is refused outright when it is not public http(s), and Instagram,
TikTok and YouTube links are recorded and ask for the file instead — downloading
platform video is a non-goal, and scraping is never a critical dependency. A
direct media URL is fetched. An attached file is capped at 60 MB of video or
12 MB of image and has to be in the mime allowlist. Media is stored on disk and
served privately: a signed-in owner only, and never cached by the service
worker.

Processing has no daemon behind it. The inbox screen posts a drain while
anything is waiting; the drain claims an entry, samples frames (FFmpeg for
video), and asks the vision model for a structured, untrusted analysis. Frames
are the model input — audio transcripts and direct video upload are deferred
until a live probe justifies either. Each proposed exercise becomes a candidate,
scored against the library by taxonomy normalization → exact → alias → fuzzy →
structured similarity → pgvector, and every rung is recorded so the review can
say how a match was found. A candidate is never inserted into the catalog on the
model's word alone.

Reviewing: per candidate, link it to an existing exercise, create a variant of
one, create a new exercise, or reject it. A create names its modality, movement
pattern, muscles and equipment from the taxonomy — the pattern is required,
because the planner places an exercise in a cycle by its pattern and one created
without it could never be planned — and the new exercise is an ordinary custom
row with the inbox recorded as its source. Deleting an entry takes its media and
candidates with it and leaves anything already approved in the library.

Statuses: pending/processing/needs_review/approved/rejected/failed. A link
waiting on its upload stays pending and says so. `failed` means the media could
not be read at all; an analysis that failed, was malformed or found nothing
still lands in `needs_review`, and with `ENABLE_AI=false` every entry does —
the reader names the exercise and gets the same matches and the same four
outcomes.

## 20. Auth

Passkeys/WebAuthn via maintained library ("open app → Face ID → signed in").
Multiple passkeys, naming, removal, recovery, admin reset. HTTPS in production.
Alternative auth requires an ADR.

## 21. Notifications (post-MVP, opt-in)

Rest complete, interval complete, workout reminder, cycle ending, AI plan ready,
inspiration analyzed. App fully functional without permission.

## 22. Deployment

Target: TrueNAS SCALE + Docker Compose (web + postgres w/ pgvector; OmniRouter
external). git clone → .env → compose build → up -d; updates via git pull +
migrate. No Vercel/Netlify/serverless/K8s/managed-DB dependency. Multi-stage
Dockerfile, standalone output, non-root, /api/health, no baked secrets.
Persistence: postgres, media, backups — named volumes default, TrueNAS bind
mounts supported via CYCLEFIT_DATA/MEDIA/BACKUP_PATH. Configurable port,
APP_URL behind reverse proxy (passkeys/cookies must work behind HTTPS
termination; don't deploy a proxy unless asked). Backup: pg_dump/pg_restore +
media; TrueNAS snapshots supplement, don't replace. Docs: TRUENAS_DEPLOYMENT.md,
BACKUP_RESTORE.md.

## 23. Security

Server-only secrets, env validation, authz, rate limiting, request size limits,
secure cookies, safe errors, sanitized rendering, no secret logging, no client
AI credentials, no arbitrary AI tools, no AI DB writes. Fitness data, pain
reports, notes, history = private user data.

## 24. Commands

`pnpm dev|build|lint|typecheck|test|test:integration|test:e2e|db:generate|
db:migrate|db:seed|import:exercises|verify` (verify = important non-destructive
checks).

## 25. MVP definition (user-amended 2026-08-24)

MVP = M0 foundation → M1 Excel import + KB → M2 logger WITH offline sync AND
**AI-generated first cycle at onboarding** (user re-sequencing 2026-08-24;
onboarding-only inputs, validated + approved like any draft; deterministic
template as ENABLE_AI=false fallback) → M3 deterministic engine + cycle
review → M4 AI review-driven adaptation (diff, full review UI, transactional
approval). Post-MVP: M5 Inspiration Inbox (§19, shipped), M6 workout refresh +
enhancements
(notifications, importers, analytics, more progressions). PWA, not native —
dogfood one full 14-day cycle on iPhone; Capacitor wrapper only on concrete
failure (lost set / broken timer / janky logging). Contingency: first dogfoodable
workout by 2026-10-15, else cut to the deterministic template first cycle
(never a date slip); openGym stopgap is deep fallback only.

## 26. Workout history imports (future)

`WorkoutImporter { detect, parse }` for Strong/Hevy/FitNotes/CSV/CycleFit
exports. Unknown exercises enter mapping/review, never dropped. wger importer
lower priority than Excel.

## 27. E2E journey list (canonical — referenced by tests and plan criteria)

One journey per line, because the numbers are referenced elsewhere and a
compact inline list gets renumbered by the formatter.

1. First-user setup
2. Passkey auth
3. Onboarding
4. Exercise browsing
5. Exercise filtering
6. Manual plan creation
7. Start workout
8. Log strength sets
9. Log bodyweight set
10. Log timed exercise
11. Rest timer
12. Resume partial workout
13. Finish workout
14. View history
15. Progression calculation
16. Cycle review: a finished cycle measured on request, its six metrics,
    per-exercise verdicts, and the allowed actions with the reasons the blocked
    ones carry
17. AI next cycle generation: from a computed review, "Ask AI to plan the next
    cycle" drafts the next fortnight from the engine's unblocked moves, and the
    plan screen names its source, its changes and its reasons
18. Plan approval: a drafted next cycle is edited, rejected, regenerated or
    swapped for the deterministic one, and approving it completes the measured
    cycle and starts the new one in one transaction
19. Inspiration submission: a link the app will not download asks for the file
    instead, an attached clip is queued, and the inbox screen drains it without
    a worker behind it
20. Candidate review: on a deployment with no model the reader names the
    exercise; a candidate is linked to a match, created as a variant, created
    new or rejected, and an approved one is in the library with the inbox named
    as its source
21. Exercise matching: matches are shown with how each was found and how close
    it is, and an exercise approved from the inbox reaches the next cycle's plan
    marked as coming from there
22. Offline workout recovery (incl. cold-start: force-quit → airplane mode →
    open → log)
23. Ask the coach a question from Today or a plan screen, under the name the
    user gave it
24. Review a coach proposal: before/after diff, explicit approve or reject
25. Change coach name, personality and response length
26. Take rest today: the nearest later rest day in the same plan week comes
    forward, workout order preserved
27. Reset a plan: the current one stays live until the replacement is approved
28. A workout started on a disconnected device against a plan that moved,
    recovered against the schedule it was written for
29. An instance with no model behind it: the coach says so, deterministic
    planning and logging still work
30. Previous-performance prefill: an exercise left on manual progression, where
    the engine prescribes nothing, opens its next session on what was lifted
    last time
31. Ask for a plan change from the coach panel, minimize it, check the plan
    underneath and on Today, approve from the bubble without leaving the screen
32. Deterministic next cycle approved with no model: from the review, "Use
    deterministic plan" drafts the next fortnight, the plan screen activates
    it, the old cycle reads Completed and the new one Active
33. AI next cycle approved against the model stub: a finished cycle reviewed,
    "Ask AI" planned from its moves, the change panel read on the plan screen,
    activation completing the old cycle and starting the new one — and a second
    run with the model down landing on the deterministic plan with its reason
    line

Journeys 1-15, 22 and 30 land by Phase 4; 16 and 32 with the cycle-review
slice of the same phase; 17-18 and 33 by Phase 5; 19-21 in Phase 6. 23-29 and
31 belong to the coach and plan-controls slice of Phase 3.
