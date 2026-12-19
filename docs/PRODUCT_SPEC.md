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

1. **Raw workout data**: sets, reps, load, duration, distance, how a set felt (Hard,
   Right or Easy; stored as RIR, with older RPE history read the same way),
   bodyweight, history, recovery.
2. **Deterministic training engine**: progression, stalls, deloads, PRs, volume,
   adherence, exercise eligibility, allowed actions.
3. **AI coach**: cycle programming, schedule adaptation, exercise selection,
   inspiration integration, variety, explanations. Selects among layer-2 allowed
   actions; cannot invent progressions or mutate the DB.

App remains fully useful when AI is unavailable.

## 2. Core product loop

1. Onboarding: goals, height and weight, availability, equipment,
   preferences, limitations, novelty, and the day the first cycle starts.
2. Exercise Knowledge Base seeded by the openGym catalog import (+ user-created
   - approved inspiration exercises).
3. User follows a training cycle (§12), logs workouts.
4. Deterministic engine computes progression + review metrics.
5. End of cycle: engine emits allowed training changes → AI proposes next cycle
   from those options → app validates → user reviews/edits/rejects/regenerates/
   approves → approved plan becomes next cycle.
6. Previous cycles and logs are immutable.

## 3. Differentiators

- **Adaptive two-week cycles**: reviewed against adherence, set completion, rep/load
  performance, how sets felt, progression status, stalls, deload indicators, duration,
  recovery/energy/soreness, pain flags, schedule/equipment changes, preferences,
  skipped exercises, boredom, novelty preference.
- **Inspiration Inbox**: save exercises from Instagram/TikTok/YouTube/uploads →
  media resolver → sampled frames → AI analysis → candidate → matching → user
  approval → Knowledge Base → future planning (§19).
- **Exercise Knowledge Base**: normalized DB — exercises, aliases, variants,
  relationships, muscle/equipment mappings, movement patterns, modalities, media,
  sources, provenance, embeddings. The openGym bundle is an import source only,
  never the production datastore.

## 4. Visual identity and openGym boundary

CycleFit has its own visual world, **Contribution log**: training drawn like
GitHub's contribution graph, with neutral grounds, bordered boxes, one
four-level ramp for work done, blue for where you are now, and red only for the
old value in a diff and for errors (decided 2026-09-25; this replaces the
2026-09-03 decision to take openGym's look). Tokens and components are in
`DESIGN.md`, the engineering rules in `docs/DESIGN_SYSTEM.md`, and the product
context behind the design in `PRODUCT.md`.

openGym (`github.com/arvids-unavailable/openGym`, AGPL-3.0) remains the source
of CycleFit's progression engine and a few other files, so CycleFit stays
licensed AGPL-3.0-or-later and credits openGym in `NOTICE.md`.

- **What still derives from openGym.** The progression module
  (`progression.js`, the session-reading half of `history.js`, `onerm.js`,
  `effort.js`, with their tests), the heatmap grid and muscle-region model
  behind Stats, the icon paths, the body map (whose geometry is MuscleMap's,
  MIT), the sheet store, applying the appearance, and four screens restyled
  around openGym-derived markup. The list, and why each file stays, is
  `docs/DESIGN_SYSTEM.md` §7. Every derived file starts with a header naming the
  openGym path, the pinned commit and the licence, and
  `tests/unit/derived-file-headers.test.ts` enforces the header and the list.
- **Nothing of the look is copied.** No openGym stylesheet, token, logo or
  control remains. A file moved into the world is rewritten from an empty buffer
  and drops its header.
- **Never fork.** openGym's server, store, router, bundler, native shell,
  service worker, i18n, importers and admin dashboard are not used. CycleFit's
  data model (training cycles, `set_logs`, cycle reviews), backend, offline sync
  and AI layers are CycleFit's own.
- **Data and media are not code.** openGym's exercise dataset is not copied; the
  matched-exercise media pipeline fetches from `hasaneyldrm/exercises-dataset`
  under that dataset's own terms (see `NOTICE.md`, `docs/DATA_SOURCES.md`).
- wger (also AGPL) remains a possible future import source only.

## 5. AI infrastructure boundary

User runs an existing self-hosted OmniRouter (multi-provider model router).
CycleFit treats it as an external OpenAI-compatible service. Never deploy,
install, clone, or configure OmniRouter; never manage provider credentials;
never reimplement routing.

App-level abstraction (see docs/AI_ARCHITECTURE.md):

```
AiGateway { generateWorkoutPlan, analyzeExerciseMedia, coachReply, createEmbeddings }
├── OmniRouterGateway
└── FakeGateway   (tests only; CI never requires OmniRouter)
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

display name, timezone (default America/Chicago), unit system, height, body
weight, primary goal, training experience, preferred/available days, max workout
duration, rest between sets, available equipment, preferred/disliked exercises,
movement restrictions, recovery preferences, novelty preference, notes. (The RIR-or-RPE
preference is gone from every screen: the stored column keeps its default and a
settings or onboarding save that omits it leaves it alone.)
Cycle length: 14 calendar days, except the first cycle (§12).

Where each is edited: the display name in Settings → Account (its own
`PUT /api/settings/account`, because the name is on `users` while the
preferences are on `user_profiles`); the primary goal, training experience,
height and timezone in Settings → Profile, travelling in the preferences PUT.
Height is captured at onboarding and editable there afterwards, entered in the
unit system on screen and stored as whole centimetres. Onboarding asks in four
steps — about you (units, height, weight, goal, experience), your week (days,
frequency, session length, optional cardio, rest between sets), equipment and restrictions, then the
start date and variety — over one form and one save: nothing is written until
the last step's button. Height and weight are required there, and the start
date is the one answer that is not part of the profile at all; it names the day
the first cycle opens on, from today to thirty days out. The step states how
long that first cycle runs and the Sunday it ends on (§12). Body weight is captured
at onboarding as the day's first reading and is never edited as a profile field
afterwards — it changes only through a check-in or a weigh-in, so the series
keeps one reading per day. The timezone
is captured from the device at onboarding — the deployment default applies only
when the device reports no usable zone — and it decides which calendar day the
snapshot, the planner, the rest-day rotation and the coach call "today", so a
change moves which day is today from the next read on.

**Rest between sets.** The "your week" step asks for the rest new plans write:
short (30 seconds), standard (90 seconds after a main lift, 60 after anything
else; the default, and what the app wrote before the choice existed) or long
(150 and 90), with a main lift's seconds a step higher for an advanced lifter.
The choice is stored as `rest_preference` (DATA_MODEL) and reaches the template,
the fill, the coach's added accessory and the seconds the planner is told to
write. The user changes it later from Settings through "Open training setup",
which reopens onboarding with the saved answers, and it applies to the next plan,
never to a plan already written. The rest timer's default in Settings is
separate: it is only the fallback for an exercise with no rest of its own.

**Optional cardio.** The "your week" step offers thirty minutes of cardio after
the lifting (`includeCardio`, default off). The switch is disabled below a
75-minute session, because thirty minutes of cardio must still leave forty-five
of lifting (`MIN_MINUTES_FOR_CARDIO` in
[`day-kind.ts`](../src/domain/planning/day-kind.ts)). When it is on, every
training day ends with one thirty-minute cardio row and its lifting is planned
to the session less thirty minutes. The app places the row, never a planner. On
most days it is the first of the machines the user owns (treadmill, stationary
bike, rowing machine) and otherwise a brisk walk or easy jog. A dedicated leg
day gets low-impact cardio instead, because the legs have already done the
work: the 12-3-30 incline treadmill walk first, then the stationary bike, the
elliptical, a brisk flat walk and the arm ergometer; with none of those on hand
the leg day goes without and says so. Those are the app's eight built-in cardio
rows, and the block prefers them over the imported catalog's cardio: on a machine that has a
built-in row only the built-in rows are considered, so an imported "Stationary
Bike Run" never replaces the plain stationary bike, and a leg day tries every
built-in low-impact row before any imported one. A stepmill is never
low-impact. A cardio exercise the user swapped into
the block is kept on the next plan when it still suits the day. The row is
placed again on every plan, first cycle or next, so the user's current answer
reaches the very next plan. If the lifting would not leave room, the lifting is
trimmed from its end rather than the cardio. [`cardio-block.ts`](../src/domain/planning/cardio-block.ts)
owns the placement rules and the row's exact shape.

**Movement restrictions and notes.** Only chosen movement patterns filter
exercises out of generated plans. Onboarding's equipment step separates the
two: "Movements to keep out of your plans" offers plain examples that select
real catalog movement-pattern slugs alongside a pattern picker showing plain
names before biomechanics terms, while free-text notes are labelled as notes
("Recorded only, does not filter.") and are never parsed or matched
automatically. Both the onboarding review step and the setup summary list
filtering patterns under "Kept out of your plans" and free-text entries under
"Notes". On a draft plan, the app reports how many otherwise-eligible
exercises each active movement-pattern restriction keeps out of the lifter's
plans, with plain examples computed on load from the lifter's current
equipment, visible exercises and restricted patterns.

**The shape of a planned day.** Generated plans are written the way a personal
trainer writes a session. A day runs compound, then the same muscle from other
angles, then isolation; the opening lifts are four sets pyramided 15, 12, 10, 10
reps, with arm isolation as a superset. Each day is named for what it trains:
push is chest, shoulders and triceps, pull is back, biceps and traps, and legs
is legs and abs, with every group getting a lift before any group gets a second.
Only a leg day closes its lifting on a core circuit, with the cardio block
after it when cardio is on; a push or pull day has none, and a full-body, upper
or lower day closes on one as before. A session too short for
every group drops a group's extras first and its only lift last, and says which
group it gave up. A generated first cycle with a push, pull and legs week is
checked for this (AI_SAFETY, gate 15); a next cycle only warns, and a stored
plan or an edit is never refused for it. The lifts are named exactly: a squat, a conventional deadlift, a
sumo deadlift, a Romanian deadlift and a rack pull are different lifts, so a leg
day opens on a sumo deadlift, then a squat, a Romanian deadlift, a hip
extension and a split-squat superset, and a pull day carries a rack pull; the
opening pyramid lifts are loaded lifts whenever the pool has one. A training day
aims for 80 to 90 percent of the session length the user gave (96 to 108 minutes of
120), which leaves the last tenth for a session that runs long: a first cycle that comes back short is
topped up with sets and a few more accessories rather than left for the user to
fill, and a day the pool cannot fill carries a warning saying so. A next cycle is
not topped up, because its sets are what the review offered; a day that runs past
the session is shortened from its end instead. The minutes are a gym session's,
not the sets alone: every exercise carries a setup allowance, a warm-up set
costs time only where the plan writes one, and rest defaults where the plan names
none. The session-length gate stays a ceiling (AI_SAFETY, gate 9). The estimator
is [`estimate-duration.ts`](../src/domain/planning/estimate-duration.ts); the
shapes and the fill live in
[`template-first-cycle.ts`](../src/domain/planning/template-first-cycle.ts) and
[`fill-to-budget.ts`](../src/domain/planning/fill-to-budget.ts). Today's
"short on time" choice (§13) sets aside whole blocks from the end of the day,
but protects any cardio the way Plan again does, including a cardio row the user
placed: the cut takes lifting and the core circuit from the end and never a
block holding cardio, and when what is protected already exceeds the time it
names the minimum instead.

## 8. Novelty preference

`consistent | balanced | fresh | experimental` — from mostly-established
exercises to high accessory variation. Novelty never overrides safety, equipment,
progression, recovery, or goals.

What the level decides is how long an accessory may sit in the plan before the
review offers to rotate it, counting the cycle just finished as its first:
`consistent` never offers, `balanced` once it has been planned three cycles
running, `fresh` two, `experimental` after a single one. Two things bypass tenure
at every level except `consistent` — an exercise the user marked "Not for me",
and one skipped in at least half of the sessions that planned it (two sessions
minimum, so one missed workout is not read as avoidance). Work a shorter
version of the workout deferred (§13) counts as neither: the session never
asked for it, so it is neither a skip nor one of the sessions being counted. A
favourite is immune to tenure alone but not to a dislike or to being skipped.
The level never touches the plan's compounds, and never rotates an exercise the
fortnight flagged pain on — that is a stop, not a preference.

## 9. Exercise modalities & measurements

Never assume weight×reps. Modalities: strength, bodyweight, timed, distance,
cardio, unilateral, isometric (extensible). Measurements: load, reps, duration,
distance, speed, incline, bodyweight, added_load, assisted_load, reps_per_side,
and how the set felt (the logger saves RIR; RPE only on older history or a CSV import). UI adapts by modality; irrelevant fields never shown. Bodyweight is not
zero load (supports BW, BW+load, BW−assistance). A bodyweight exercise is
logged in reps. A hold, such as a plank, a wall sit or an L-sit, is an
isometric exercise: it is planned and logged in seconds, never in reps. The
catalog import files an exercise openGym marks as a hold as isometric, with
reviewed overrides for the exceptions (docs/EXERCISE_IMPORT.md); exercises with
a moving part stay reps. The AI
planner, the standard plan, the plan editor and Kai give a hold a time target
only, and a reps target on one is refused with "this exercise is planned by
time, not reps." Kai adds a hold at the planner's default time (30 s for a
beginner, 45 s otherwise) and cannot change its seconds yet. A hold takes an
optional added weight, a plate on the back or a bell in the hand, logged the
way a bodyweight set logs its belt and shown as "+10 kg · 45s". A plan never
targets that weight; it comes from what was logged. A timed custom exercise
logs seconds alone. The work timer appears wherever a set records a duration:
timed, isometric, distance and cardio exercises.

Volume and records read the external load only. **Volume** is the sum of (load +
added load) × reps over completed working sets, everywhere it is shown: the
Overview tile, the weekly body-region bars and the post-workout summary. Only
finished workouts count, including one ended early; an abandoned or still-open
workout's sets stay in History and add no volume. Each figure names the span it
covers, such as "Last 26 weeks". A plain
bodyweight set and an assisted set add 0, and a weighted pull-up adds its plate.
A hold adds 0 whatever its added weight, and its record is the longest hold,
with or without weight; it sets no weight or estimated-1RM record.
An assisted lift (band or machine help, flagged on the exercise) records the
help in assisted_load and never in load, so it sets no heaviest-set or
estimated-1RM record. Its record is **Least assistance**: the lowest assistance
at a completed rep, and at equal assistance the most reps, shown as a minus load
times reps, for example "−80 lb × 10".

## 10. Muscles / variants / preferences

Muscle roles: primary/secondary/tertiary; AI muscle labels normalize into the
controlled taxonomy — arbitrary AI strings never create categories. Variants are
explicit relationship rows (e.g. Cable Curl → Bayesian/Rope/Single-Arm/Kneeling).
Per-user preference rows track favorite/disliked, interest & novelty scores,
times_performed, last_performed/suggested, notes.

## 11. Exercise catalog import

Source: a filtered copy of openGym's exercise catalogue, pinned to one upstream
commit and committed as `src/server/imports/opengym/data/exercises.json`: about
4,400 entries on common gym equipment, including machines, the Smith machine,
cardio machines, bands and kettlebells, in the strength, calisthenics,
isometric, plyometrics, cardio and olympic categories. Command:
`pnpm import:exercises` (`--dry-run` to preview). Pipeline: validate the bundle
→ map each entry (equipment, muscles, patterns, logging type, side, assisted,
difficulty), with reviewed per-entry overrides winning → match by upstream id →
one transactional write → an `import_runs` row. A second run changes nothing.
Built-in cardio rows are never written and the bundle's copies of them are
skipped. Rows from the earlier workbook catalog that plans, logs, records or
preferences point at are never deleted: a reviewed adoption map rewrites a row
from a compatible openGym entry, keeps it as a legacy row, or lets
`--retire-workbook` turn it off. Each exercise carries its upstream steps as
plain-text instructions. Provenance per source: name, URL, version, license,
attribution, external ID (docs/DATA_SOURCES.md). Details:
docs/EXERCISE_IMPORT.md.

## 12. Training cycles

Tables per docs/DATA_MODEL.md. A cycle has start/end dates, a goal, an
optional previous-cycle ref, source metadata, approval required before
activation. Statuses: draft/active/completed/archived. One active cycle per user.
Activation always starts the plan the user is looking at, never the last
_saved_ one. "Start this plan" is the editor's primary action for a draft and
"Save draft" the secondary one: starting validates the plan, saves it if the
screen has moved on from the server's copy, and activates the cycle that save
resolved to — the id a first save minted, not the one the page was opened with.
A refused save sends no activation and keeps the edits; a refused activation
keeps the saved draft and retries against it rather than creating a second one.
One action touches a cycle at a time, refused as the tap arrives rather than by
dimming a control a render later: a save, a start, a regeneration, the
deterministic swap and a discard all take the same lock, and a start holds it
across both its save and its activation. Starting also takes the editor's own
sheets off the screen first — the settings sheets and the option selectors
opened inside them, each of which is a sheet in its own right — and leaves the
fields locked until it is done, so nothing can edit the plan between the save
and the activation; sheets another screen opened are left alone. A plan that
moved while it was being stored is caught as well, and abandons the activation
rather than starting a cycle of something else.
Groups: normal/superset/circuit — grouping independent of exercise identity.
**Trained day.** One rule decides whether a day can still be moved or
deleted, and whether a plan can start on it: a day is trained when a workout on it is open or finished, or was
abandoned after at least one set was logged. A workout started by mistake and
abandoned with nothing logged is discarded: the Finish sheet offers "Discard workout"
while no set is logged ("Abandon workout" after one), it works offline like any
abandon, and the day stays open to swap, rotate, edit, start a plan on and delete. The
session row is never deleted; history shows it as "Discarded" and the cycle
review does not count it as an abandoned workout. Swap, rest-day rotation, the
coach's edit permissions, a reset's start day, delete, rewrite and review adherence all read
this one rule ([`trained-session.ts`](../src/domain/workouts/trained-session.ts)).

**Reset**: an active cycle can be replaced, including one the user has trained
on. The current cycle stays active and usable while the replacement is planned
and reviewed; the swap happens only when the user approves the draft, and
cancelling leaves the original untouched. A workout open on the plan refuses the
reset and says so. A reset may name the day the new plan starts on, from today
to six days ahead (Kai offers those days and the plan page's sheet starts it
today); with no day it starts today, as before. A day nobody trained, in any
plan or as an ad-hoc workout, is the only day a plan can start on today, so a
workout logged today closes today and leaves tomorrow. Approval archives the old
plan and starts the new one on that day. Archiving a trained plan keeps its
logged workouts in the history and the stats, but the plan never gets a review,
the rotation tenure, which ignores archived plans, restarts, and progress carries
forward through the starting weights of the new plan; the review card says what
is kept from the server's own count. Until the start day Today shows "Your new
plan starts {weekday, date}" and no planned workout, and ad-hoc logging stays
available. The new plan is sized like a first cycle from its start day (a Friday
start runs 17 days), and a day that has passed by the time the user approves
refuses as stale. Kai can propose a reset, with the user's schedule wish and,
when the user names a day ("from tomorrow"), one of the offered start days; an
app version that cannot show the start day is not offered a reset of a trained
plan and is never given a day. When the user also names the session to open with
("Legs first"), Kai picks one of the current plan's training-day names and the
review card reads "Starts Fri, Oct 16 with Legs". The new plan's first training
day on or after the start day then has that name, whether the AI planner or the
standard template wrote it: the week's sessions rotate around the training days,
rest days stay where they were and the split keeps its order. If no session
carries the name, or the reordered plan fails a first-cycle check, the plan keeps
its own order and the review says "Couldn't start with Legs; this plan starts with
Push." Endpoint contract: docs/DATA_MODEL.md.

**Unplanned workout**: a workout logged outside the plan, started with "Log a
workout". It is offered on Today and on the Start tab wherever there is no
workout to start: a rest day, nothing planned, a plan that is not started or has
not begun, a finished cycle, an old plan, and beside Start on a planned day that
holds no exercises. The user picks exercises in the order to train them, from the
favourites and the most recently trained that the phone already holds (a short
list the offline snapshot carries, so it works from a cold launch with no
network) or, with a connection, from a search of the library. Each exercise opens
as an empty row with no target, prescription or "Last" line, and the user records
what they did. It is one durable workout like any other: it is saved on the
phone first, drains the same way, and cannot start while another workout is open.
History names it "Unplanned workout". Its sets count toward records, estimated
1RM and stats. It belongs to no cycle, so the review's adherence and set
completion leave it out, though a record it sets is counted. The progression
engine never reads it as a hit or a miss: a planned lift whose newest evidence is
an unplanned workout holds once, and pain flagged in it still holds the planned
lift. It counts as training that day, so a plan can then start only from the next
day. Adding an exercise to a workout already under way is not part of it.

**End and delete**: an active cycle can be ended at any time except while a
workout on it is in progress. Ending archives it: its logged workouts stay in the
history, it never gets a review, and the next plan follows nothing, so a user who
has never finished a cycle plans a week-aligned first cycle again. A cycle nobody
trained on — no trained day, so a workout discarded empty does not block it,
and its session row stays in the history — can be deleted
instead, whether active or already ended; a completed cycle and a trained one
cannot. Both ask for confirmation, wait for the device's queue like the other
plan controls, and withdraw the cycle's pending changes, discarding a reset's
drafted replacement and any next plan already drafted from it. The coach can
propose an end, but only when the user explicitly asks to end or stop the plan,
and the user approves it in the same review card as any other coach proposal:
the button reads "End plan", styled as destructive, and the card's consequence
line (how many logged workouts stay in the history, and that the plan gets no
review) is written by the server, never the model. An end that was proposed and
then went stale because a workout started or the plan changed is refused. The
coach never proposes a delete: when asked, it says the user can delete the plan
themselves from the Plan page.

**Rewrite days ahead**: the workouts still ahead in an active plan can be
planned again so each fits the user's session length. It replaces the contents
of the days it names and nothing else, and it names every later day that is not
trained, plus today only while no workout of any status exists for it. A workout
started and discarded still keeps today out, because another device may hold a
queued start that names today's rows; days before today and trained days are
never offered. Like a reset it runs in three steps (prepare, read the changes,
approve), the live plan is untouched until approval, and it is online-only,
waits for this device's queue to drain and is applied against the reviewed
revision. When the planner model is available it redraws the days, which may
change their exercises; when it is off, unreachable or answers something the
gates refuse, the days are trimmed instead, whole exercises from the back, so
every exercise keeps its identity. The coach can propose one when the user asks
for it, optionally carrying a short schedule wish ("more legs", "start with
Pull"); the wish rides with the recorded request and the planner reads it as
quoted user text that can only steer a choice among the exercises and days
already offered, and the date it applies from is the server's own today, never
one the model names. When the user also names the session to start with ("start
with Pull"), Kai picks one of the plan's training-day names and the review card
reads "Starts with Pull"; the first workout the rewrite replaces (today, when
today trains and nothing was opened for it) then carries that session and the
others follow in the planner's order, whether or not the model followed the
wish. Rest days and days the rewrite does not cover never move. If no redrawn
session carries the name, the planner's order stands and the review says
"Couldn't start with Pull; the new days start with Legs A." The same is said
when the model's days could not be used and the plan's own days were shortened
instead: those keep the sessions they have, so the first workout opens with the
session it already is, and the review says so unless that is the one named. The
name Kai copies from the plan ("Pull A") finds the session even when the planner
wrote it its own way ("Pull", or "Back & Biceps" for a pull day). The scope is
[`rewritable-days.ts`](../src/domain/planning/rewritable-days.ts), the
generation [`plan-rewrite.ts`](../src/server/services/plan-rewrite.ts).

**Extend the plan**: an active plan can run longer by whole weeks, one or two,
as long as it stays within 28 days. Every day added repeats the session on the
same weekday a week earlier (a second week repeats the first), so the weekly
rhythm and every week already trained stay as they were, and nothing already in
the plan changes. The new days carry no target weights: their starting weights
are seeded the same way a new plan's are, from the user's recent sessions. The
review lists the days added ("Adds 7 days: …"), the date the plan then ends and
says the weeks copy the one before; the button reads "Extend plan" and the toast
"Plan extended". The longer plan must still pass the checks a generated plan
passes against the user's current schedule, equipment and session length, so a
week that no longer fits is refused rather than copied. It is online-only,
waits for the device's queue and is applied against the reviewed revision; a
workout set, a changed profile or an edited plan since the review closes the
request. A queued start from a device that has not yet synced the longer plan
is rejected as a conflict like any other plan change. The coach can propose it
when the user asks for more weeks, naming only the counts the server offered.
The review after the plan keeps reading the last 14 days, and the next plan
starts on the day after the last day of the extended plan. Endpoint contract:
docs/DATA_MODEL.md; the copy is
[`extend-cycle.ts`](../src/domain/planning/extend-cycle.ts), the approval
[`plan-extension.ts`](../src/server/services/plan-extension.ts).

**Starting weights for a new plan.** A new plan's exercises start at the weight
the user would be prescribed for them today. The planner never writes a load;
after its plan passes the gates the server fills the rows that have none, from
the same history and the same engine the logger's prescription uses
([PROGRESSION_ENGINE](./PROGRESSION_ENGINE.md)). A row asks for its own day name
first, so a Pull day reads the last Pull days (trimmed, case-insensitive: "Pull"
is not "Pull A"), then any day's sessions of that exercise, then nothing, and
only sessions up to 42 days old count. No history means no load, and the logger
prefills the last weight lifted as before. Exercises that log no load, rows on a
maximum-based rule (percentage, training max, 5/3/1) and rows that already carry
a load are left alone. This runs for a generated first cycle (model or template
path) and for the new days of a rewrite. The plan review says where a seeded
weight came from, quietly, under the exercise ("From your last 3 Pull days" or
"From your recent Row sessions") and the logger's reason uses the same words.
Because the seed and Today share one computation, they show one number unless a
workout of that exercise is logged between planning and the day, or the sessions
the seed came from grow older than 42 days by then. A pain flag on a newer
session of another day name still makes the lift hold, and a row on a
maximum-based rule is neither seeded nor narrowed to its day name.

**The plan page's one menu.** An active plan carries a single "Change plan" ⋯
menu in its header: Swap two days, Catch up a missed day, Rewrite days ahead,
Reset plan, End plan and Delete plan, each opening its own sheet so one change is
in progress at a time and the page stays the plan. An item appears only when the plan can offer it: a
catch-up needs a skipped workout it could still bring to today, a rewrite needs a
day ahead to replace, and Delete is for a plan nobody trained on
([`plan-change-menu.tsx`](../src/features/cycles/plan-change-menu.tsx)). The
loads and training max in an exercise's settings are typed and read in the
user's own unit and stored as kilograms.

**Cycle length.** Every cycle is 14 days except a user's first. Weeks start on
Monday, and the first cycle ends on the first Sunday at least 13 days from its
start, so the second starts on a Monday and every cycle after it lines up with
the calendar week: Monday 14, Tuesday 13, Wednesday 19, Thursday 18, Friday 17,
Saturday 16, Sunday 15. Only the first cycle adjusts: a cycle started late from
a review is still 14 days from that day. Cycles stored under the earlier
nearest-Sunday rule run 11 to 17 days, and an extended plan runs up to 28; every reader accepts 11 to 28 days
(`STORED_CYCLE_MIN_DAYS` to `STORED_CYCLE_MAX_DAYS`), so they still load, swap,
skip, rewrite and review. A new first cycle is still 13 to 19 days
(`FIRST_CYCLE_MIN_DAYS` to `FIRST_CYCLE_MAX_DAYS`): the write path checks it. A first cycle is one with no previous cycle, for a user who has never
completed one — onboarding's draft, a manual first plan and the replacement
after a reset alike (`isFirstCycle` in `src/server/repositories/cycle-editor.ts`).
The rule lives in `src/lib/cycles/cycle-length.ts`; the server refuses a write
of the wrong length (`wrong_cycle_length`) and derives the end date from the
days written. Drafts written under an earlier rule keep their length and can
still be saved and started as they are while their start date is unchanged. In the editor, a new start date that changes a
first-cycle draft's length rebuilds every day by weekday from the plan's last
week, so edits made only to earlier days are dropped; the editor's length note
says so before the date is changed.

A cycle's **plan weeks** count back from its end: the last seven days are one
week, the seven before another, and a shorter remainder at the start is a
lead-in week. A 14-day cycle is two whole weeks; a first cycle's weeks run
Monday to Sunday after its lead-in. Take rest today, the weekly-frequency gate
and the editor's week groups all read these weeks.

## 13. Workout experience requirements

- **Today screen** (`/today`): the day's workout as the title ("Push", "Rest
  day") under a small greeting by time of day and name, then at most four
  blocks, in this order.
  1. The workout slot: today's workout with its estimated minutes, start, "short
     on time" and take rest today, each exercise opening a preview with its
     videos and what was done last time; or the rest-day, nothing-planned and
     plan-not-started states ("Your first cycle starts …", or "Your new plan
     starts …" when an earlier plan exists, as after a reset on a later day). Once the active cycle's days are over, a
     "Cycle finished" box takes the slot, because there is no workout until the
     cycle is reviewed, and offers "Review this cycle". A workout already under
     way keeps the slot, so the way back into it is never put behind a review.
  2. The check-in, which is what the coach reads and what the cycle review
     measures soreness from. It is recommended, never required — "Not today"
     puts it away until the next local date, it never blocks or delays the
     workout, and once answered or dismissed it stays available as a row for the
     rest of the day. Reopened, it shows the day's answers and saves only what
     changed; offline, answers it cannot load read "Unchanged" and are left as
     they are.
  3. The graph: the training heatmap, with this cycle outlined and headed "Day N
     of M", the sessions done and a week streak once there is something to
     count. It is the one place Today says how far into the cycle it is.
  4. One status row that says the single most urgent thing, in this order: the
     sync queue, being offline or a device that cannot open today's workout
     offline (§14), install guidance, then the notifications prompt. It is
     silent when everything is saved
     ([`today-status-row.tsx`](../src/features/today/today-status-row.tsx)).
- **Take rest today**: brings the nearest later rest day in the same plan week
  forward and shifts the workouts between them by one day, preserving their
  order and the cycle's own dates. It never crosses a plan week, never drops a
  session and never moves a trained day. When the move would land a workout
  on a weekday the user does not train, it needs an explicit one-off exception;
  when the plan week has no later rest day, it explains that instead of moving
  anything. This, **Reset plan**, **Swap two days**, **Catch up a missed day**
  and **Rewrite days ahead** (§12) are online-only server operations applied
  against the plan revision the user reviewed — a plan that changed in between is refused, not applied blind —
  and none is offered while the offline queue holds work. Offline logging is
  unaffected.
- **Swap two days** (in the plan's "Change plan" menu): exchanges the whole
  contents of two exact dates in the active cycle, one time, on those dates
  only. The two days trade places and every other day stays where it is — it is
  a swap, not a shift. Either date may be in either plan week, and a date that
  has already passed may be named as long as it was never trained — so a day
  whose workout was started by mistake and discarded with nothing logged can
  still be swapped (§12). A trained day is never offered, and the picker says
  why rather than dropping the date. Two rest days are refused, because they
  would exchange nothing. The
  preview states both directions by date, and states prominently when the
  exchange sends a future workout backwards onto a date that has passed —
  which is the price of moving a missed workout forward. Nothing is written
  until the user approves; every identity, exercise, group and log stays with
  the day it belonged to, and only the date that day sits on changes. Like the
  controls above it is online-only, applied against the reviewed revision, and
  not offered while this device's queue holds work. The coach can propose
  one the same way, naming two exact dates it was offered; approval is the
  user's.
- **Catch up a missed day** (Today card and the Plan menu): a workout that was
  skipped earlier in the active plan, and never started, can be done today. The
  skipped workout moves to today, and today's day and each day after it move one
  date later, up to the first rest day ahead, which takes the skipped date — so
  the plan's own rest pays for it and no workout is lost. When today is itself a
  rest day, the skipped workout and today's rest simply trade. When no rest day
  is left in the plan, the plan's last day takes the skipped date, where it cannot
  be trained, and the preview says in plain words that this workout will not
  happen this cycle. The server works the arrangement out; the preview lists every
  day that moves and nothing is written until the user approves. Today shows the
  most recent skipped workout (usually yesterday) above its own day, which stays
  startable; the sheet lets the user pick an earlier one. Only the current plan is
  reached: a skipped date from a plan that has ended is not offered. It is held
  back while today has been trained (finished, or abandoned with sets logged) and
  while any workout of the plan is still open, even one forgotten from yesterday,
  until that is ended. Every workout day keeps its identity and exercises; only the
  dates change. Online-only, applied against the reviewed revision and not offered
  while this device's queue holds work, like a swap; a set logged on the plan
  after the preview closes it as out of date. The coach offers it when the user
  mentions a skipped workout and proposes one date from the server's list; the
  arrangement is always the server's. The swap picker also reads a past workout
  nobody trained as "Missed · can still move" (not "Already passed"), and a dimmed
  Confirm says to tick the box about training on an unusual day.
- **Reschedule** (asked of the coach, not in the menu): puts the days still
  ahead into a new arrangement, one time — "start with Pull", "legs on Monday",
  "shift the rest". The coach names the date each moved day goes to; the plan
  has to keep every one of those days exactly once, only today and later move,
  nothing already trained moves or is moved onto, and at least one day changes
  date. The preview lists each move by date, workouts keep their exercises, and
  a workout landing on a day the user does not train needs the same one-off
  confirmation. The button reads "Approve new schedule" and the confirmation
  "Schedule updated." Online-only and applied against the reviewed revision,
  like a swap.
- **Edit days** (asked of the coach, not in the menu): Kai adds an exercise to
  a day, removes one, or sets a row's sets, reps and weight ("add face pulls to
  Tuesday, 3 sets of 12", "make bench 4x6 at 82.5"). Only days after today that
  have not been trained can change: targets for the next seven days, additions
  and removals within the next 14. The review lists one line per change ("Add
  Face Pull 3x12 on Tue", "Remove Shrug from Thu", "Bench Press: 4x6 at 82.5 kg
  (was 3x8 at 80 kg)") and the button reads "Apply changes". Kai stays inside
  fixed limits: 1 to 6 sets and 1 to 30 reps per exercise, 30 working sets in a
  day, 25 working sets per muscle in a plan week, the user's session length, and
  at least one exercise on every training day. A weight must be within 20% of
  what the app would prescribe from the user's logged sets, and Kai cannot set
  one for an exercise with no history; the workout then shows it as set at the
  user's request, and the next session progresses from what was actually lifted.
  An exercise inside a superset or circuit keeps its sets and place, and an
  exercise with individually written sets keeps them. An edit past a limit is
  refused with the reason, which Kai relays. Online-only and applied against the
  reviewed revision, like a swap.
- **Short on time**: before a workout starts, Today and the Start tab offer a
  one-off duration for that day alone. The user names the minutes they have and
  sees, before committing to anything, which whole blocks would be kept, which
  would wait, the estimated minutes either way, and a note on what the
  estimate counts (sets, rest, the warm-up sets the plan writes and a short setup per exercise) and
  what it leaves out (getting to the gym, a busy floor). A budget the whole day already
  fits in sends them back to Start; a budget the protected work, including the
  cardio block, cannot fit names the minimum it needs and refuses. Nothing is written until the user accepts,
  and accepting starts the workout in one durable operation; cancelling changes
  nothing. The plan, its dates and its targets are never touched — this is a way
  of performing today, not a change to the cycle. An accepted session says so
  wherever it is read: in the logger's header, in the finish summary, which names
  the exercises and the sets it set aside, and in its history entry, which keeps
  that list for good.
- **Logger** (phone-optimized, NOT a generic table): large tap targets,
  one-handed, minimal typing, fast set completion, quick load/rep adjust, an
  optional Hard/Right/Easy tap after a ticked set, previous values prefilled, add/remove set, substitution, pain flag,
  rest+work timers, resume, offline-safe state, visible sync state.
  - **Lean set rows.** A set is one line: its number, a typed cell for each
    measurement its modality poses (§9) and the check that records it, so any
    set can be corrected in place. Only the next set still to do is open, and
    only it carries the big −/+ steppers for its weight and reps. Everything
    beyond logging sets sits behind the one ⋯ menu in the exercise's header:
    substitute, flag pain, demo videos and remove set. Add set sits under the
    sets.
  - **Weights carry forward on straight sets.** An unchecked set with no
    weight of its own opens on the weight just logged for the same exercise on
    that side when it has no target weight, or when its target weight is the
    same as the target of the set just logged. So one weight is typed once for
    3 × 10 at one weight, while a set planned at a different weight (a ladder or
    a pyramid) keeps its own target. A weight crosses to the other side of a
    one-sided lift only into a set with no target weight and nothing typed of
    its own, and never into that side's same-numbered set. Targets are compared
    in kilograms at stored precision, and a missing target is not a target of
    zero. A value the lifter typed or recorded is never overwritten
    ([`set-entry.ts`](../src/lib/workouts/set-entry.ts) owns the order).
  - **A swap starts the exercise afresh.** Substituting an exercise carries no
    weight from sets ticked before the swap, only from sets ticked on the
    substitute after it; a set unticked and ticked again after the swap counts
    as ticked after it, and a second swap starts afresh again. A number typed
    into a set still to do does not survive the swap. The substitute's target
    states the slot's planned reps, as a range when the plan gives one
    ("8–12"), never reps earned on the exercise it replaced; its reps cell
    starts on the range's low end, which is what a tick records. The server
    stores the moment of each swap; a swap recorded before the app kept that
    moment counts as made before every tick. The slipped-digit check on a
    substitute weighs only the sets ticked on it, never the heavier lift it
    replaced.
  - **A ticked set shows what was recorded.** A completed set shows its stored
    values only; a cell left empty when it was ticked stays empty rather than
    showing a target or a carried weight.
  - **A weight is asked for, and a cleared one is gone.** Ticking a set of a
    lift that takes a load (the server decides from its equipment) with reps
    and no weight asks "Log this set with no weight?". Add weight opens the
    weight cell; Log reps only stores the set and is not asked again for that
    exercise in this workout on this tab. A substitute is asked about afresh,
    and the answer is forgotten when the workout is finished or abandoned. No
    bar weight is guessed. The empty weight of a set still to do reads "Add kg"
    or "Add lb"; a done set's reads "No kg" or "No lb". Emptying a stored cell of a
    done set and applying it clears the stored value (and, for a weight, the
    unit it was entered in).
  - **A long time is asked about.** Before a time is saved, the logger asks
    "That's {time}. Keep it?" when the time is more than twice the set's
    target, or more than 3 minutes when the set has no target, on every
    exercise logged in seconds. Change it keeps the time in its cell to edit;
    Keep it saves, and the same value is not asked about again. "Stop and
    complete set" goes through the same questions as a tap, the added-weight
    question on a hold included, and nothing saves until they are answered;
    plain Stop fills the cell without saving. A hold with no added weight
    saves without a weight question, and a blank added weight is stored as
    none, not 0.
  - **A cell takes a plain number, within what a set can hold.** Every
    measurement cell reads plain decimals ("60", "62.5", "60." and ".5"), and
    one comma is read as the decimal point ("60,5", ",5"). A number typed with
    a thousands mark is refused rather than guessed, whichever mark it uses:
    "1,000" and "1.000" could each be a thousand or one, so the row names both
    readings and asks for the one meant, with no mark ("2.500" could mean 2500
    or 2.5). One that only grouping explains ("1,000,000", "1.000,5") is
    refused too, naming the plain number to type ("1000.5"). Three decimals
    after a leading zero ("0.125", ",125") are a decimal and are read. The
    app never fills a cell with such a number itself: whatever it writes in
    (a carried weight, a stored value, a step, a stopped time) has at most
    two decimals. Text that is not a number ("60 kg", "0x10", "1e2") is
    refused too, never read as empty. So is a number outside the cell's limits, which
    are the operation schema's own: a negative weight, reps, time, distance or
    speed; a fraction of a rep or a second; or more than the column holds,
    with a load's limit stated in the lifter's unit. Incline may be negative,
    from −999.9 to 999.9. Each refusal says at the row which cell and why,
    marks that cell invalid, and stores nothing, whether the set was ticked,
    corrected or completed by stopping the work timer (the stopped time stays
    in its cell). Changing a cell or discarding the correction takes the
    message away. A done set holding such text counts as a correction not yet
    applied, so a tap does not untick it and the exits ask about it.
  - **An unapplied correction is asked about.** A correction typed into a
    done set and not applied is asked about before Finish, Abandon and Back to
    Today: Apply stores it the way the set's own update would, slipped-digit
    check included, and Discard puts the stored values back. A correction
    already applied is not asked about again while its stored set reads back,
    so it is queued once. Nothing is saved on blur, and a reload or the
    browser's back button drops an unapplied correction.
  - **One counter.** The header's "done / total" sets is the only count of
    progress; the position bar below it says where the walk is, never how much is
    done. The Finish sheet states the same count once: "4 sets logged" when
    every set is in, "4 of 6 sets logged" before.
  - **Counting sets.** A set is one exercise's set number. A one-sided set
    has a left and a right row under one number and counts once, when both
    sides are ticked; a warm-up counts like any set. The header, the day
    list's count per step, the Finish sheet, History, Stats and the trained-day rule all count
    this way, so a workout abandoned with only one side of a set ticked is
    discarded, not trained. Planned totals count a planned set once whichever
    side it is done on, so a one-sided "3 × 8" reads "3 × 8 · each side" on
    the Start tab and in the logger.
  - **The header.** Home on the left, the day's name (wrapping onto a second
    line rather than cut short), the counter and the clock, and one labelled
    Finish button. Discard and Abandon are the Finish sheet's secondary
    action, under Finish and Keep going, and ask before they act.
- **One exercise at a time, and the list**: the logger shows one exercise (or
  one superset or circuit) on screen, with its position in the workout and
  previous and next to walk it. The position counts what is walked, so a
  superset is one step: "3 of 7", or "5 of 5 · Superset Triceps", where only
  the group's name may be cut short. A finished card folds, and "Next
  exercise" ("Finish workout" on the last step) stays below it and takes
  focus when the fold was the logger's and not the lifter's own; nothing
  moves on by itself. In a superset each partner wears a chip ("A1", "A2"
  for a lettered group, "A", "B" for a named one, read out in full), and the
  card a round started on offers "Next: <partner>", which brings that
  partner's next open set into view; after the last partner it points back
  to the first, and it goes once the group is done. A list sheet shows the whole day: tap an
  exercise to go there, move one up or down, or skip one, which sends it to
  the end of the walk where "Undo" puts it back. Skipping and reordering only
  change the order the workout is walked in. They are kept in the browser tab
  (not synced, not written to the queue) and forgotten when the workout is
  finished or discarded; row drafts, timers, group semantics and writes are
  the same whichever order is walked.
- **Start destination**: `/workout` with nothing in progress is today's workout,
  ready to start, not a "nothing in progress" dead end.
- **Modality UIs**: strength SET/LB/REPS · bodyweight SET/REPS/ADDED ·
  assisted SET/REPS/ASSIST (these three show the Feel taps under a ticked set) · timed SET/DURATION · distance SET/DIST/DUR ·
  cardio DUR/DIST/SPEED/INCLINE · unilateral SET/LOAD/REPS-PER-SIDE.
- **Previous performance**: show latest relevant sets when opening an exercise
  (on Today, in the exercise's preview, before anything starts); prefill
  targets; never overwrite history.
- **Captured intention**: starting freezes displayed targets separately from
  actual measurements, together with the day name, groups/rest and original
  exercise context. Resume must preserve these when Today changes or disappears.
  Editing/removing a performed set does not erase its target; bonus sets do not
  enlarge the original requirement. History and review distinguish captured,
  inherited and unknown targets; older/imported history is never backfilled with
  today's prescription. See [target evidence](./PROGRESSION_ENGINE.md#historical-target-evidence).
- **Finishing with sets left**: a set left unticked is a miss for its exercise
  once the workout is finished, even when nothing in that exercise was ticked
  and even when its rows are removed, because grading reads the captured
  target. So the finish sheet names each exercise that will count as a miss and
  what that does to its next target (the weight or target does not go up, a wave
  week is repeated, a greyskull weight comes down). It lists only exercises the
  engine would grade: not ones with no automatic progression, a set-by-set
  sequence written by hand or any target that could not be graded, a pain flag,
  every set ticked, or an exercise never done before with nothing ticked. A
  weight the lifter or Kai chose counts as a miss too but stays where it was set
  (the weight does not go up, whatever the plan would have done). It shows the
  first three and counts the rest, and changes nothing about what Finish does,
  which stays one offline-safe change.
- **Rest timer**: default + per-exercise override, adjust/skip/restart,
  timestamp-based accuracy, superset-aware (rest after last group exercise).
- **Work timer** for timed exercises; record actual completed duration.
- **Wake Lock** during active workout; graceful fallback; user setting; failure
  never blocks logging.
- **Feel**: after a ticked set on a strength, bodyweight or assisted lift the
  logger offers "How did it feel?" with Hard, Right and Easy. It is optional,
  saved at once as the set's `rir` (Hard 0, Right 2, Easy 4), can be switched but
  not cleared, and Right means the same as no tap. Nobody picks a scale and no
  RIR or RPE number is shown; history keeps which scale a row was recorded on
  and reads an RPE row back into the same three words (the logger never writes an
  RPE; a CSV import can). A Hard last set steers the
  weight (§15, PROGRESSION_ENGINE.md "Effort").
- **Navigation**: bottom bar Today/Plan/Start/Stats/Library; settings separate.
  The coach is a floating bubble under the name the user gave it, on every app
  screen except `/coach` (which is the conversation already) and `/workout`
  (the rest-timer bar owns that corner). It opens a panel over the screen and
  minimizes back to the bubble. At 768px and wider the panel is non-modal, so a
  suggestion can be checked against the plan underneath without leaving it;
  below 768px it covers most of the screen and is modal (focus stays in it and
  the page behind is inert). Escape minimizes it from anywhere once no sheet is
  open. The entries on the plan screens open that same panel, and Today leaves
  the coach to the bubble. `/coach` remains the full-screen route for deep
  links, the no-model explanation and desktop; expanding the panel to it closes
  the panel and keeps the conversation, so leaving `/coach` shows the bubble.
  Pages where the bubble shows leave room to scroll their last control clear
  of it. No sixth bar slot either way.
  History is the last segment of `/stats` and `/history` redirects to it; one
  workout stays its own route at `/history/[sessionId]` (cards on phone; admin
  tables on desktop). A swapped exercise keeps the plan it replaced there: a
  Planned part names the planned exercise and its targets, and the done sets
  follow under the exercise each was done on, split at the latest swap's
  moment (a set ticked at that very moment counts as before it, as the logger
  reads it). A swap saved before the app kept that moment shows its sets as
  one list that names no exercise.
- **A plan's days**: a plan, read or edited, has a way to any of its days
  without scrolling past the others. On a phone a "Jump to day" bar stays at
  the top while the plan scrolls and opens a sheet listing every day; from
  1000px wide an index of the days stands to the left of the column instead,
  marking the day in view and today. Choosing a day brings its heading into
  view and puts focus on it.
- **Stats readings**: Overview shows the training heatmap for its window with
  sessions, sets, volume (external load only, §9) and records set inside that
  same window, plus the standing records timeline — newest first, the category named in words, the
  achieving set and the value in the profile's unit; the list itself is not
  windowed, because a best set from last year is still the record held. Every
  count of sets and workouts on Stats (the heatmap and its tiles, the muscle
  map, the weekly trend and the Lifts table) counts the way the logger does,
  warm-ups included, so a day with only warm-ups on it is a day trained; volume,
  records and the estimated-1RM curve read working sets only. Body
  opens on body weight — the current reading in the profile's unit, the date
  it was taken, the change since the oldest reading held, a line over the
  recorded days and the recent readings as rows — with a Log weight button that
  writes through the same check-in operation as every other weigh-in, so there
  is one writer and one table behind it; with a single reading it says the trend
  starts at the second, and with none it says so and still offers the weigh-in.
  Below that Body shows the muscle map and a stacked weekly volume trend over 4,
  8 or 12 weeks, one region per exercise so the stack is real tonnage; a region
  trained without external load (bodyweight, assisted, timed, distance) counts its sets
  with zero volume ("6 sets, no volume") and is one tap away rather than dropped. Exercises marks the
  sessions that set an estimated-1RM record on the curve, from the stored
  estimates rather than from the plotted points, so a capped window cannot claim
  a record the lifter had already beaten. Every chart carries a summary
  `aria-label`; the muscle-balance chart also carries a visually hidden table of
  its values, and the body weight card lists its recent readings beside the line.
  All of it is read from logged sessions, sets, records and stored estimates;
  nothing is recomputed for display.

## 14. Offline (MVP-critical — user's gym has no internet)

Installed-PWA + IndexedDB pending-operation queue; write to disk BEFORE network;
sync on reconnect/reopen; idempotent mutations keyed by client operation IDs
(complete/edit/add/remove set, finish workout, substitute); retries never
duplicate. Sync states: Saved/Saving/Offline/Pending Sync/Sync Failed — never
claim server persistence for local-only data. Queue survives refresh, PWA
close/reopen, network loss. Offline scope = active workout, not a DB replica.
The count of unsynced changes is said in Today's status row. Details:
docs/OFFLINE_SYNC.md.

Only Today and the workout open offline; every other page lands on one static
offline page. While the server is out of reach (the phone reports no
connection, a write could not get through, or Today's status row says Offline),
the ways to those pages say so before they are tapped: Today's links, the cycle
review among them, carry a small "Needs connection" label, the Plan, Stats
and Library tabs read quieter and say "needs connection" in their accessible
name, and the Settings button says it too. They stay tappable,
because the connection may be back before the app notices. The offline page
names where the lifter was going ("Library needs a connection") from a closed
list of places, never the address itself. The workout's saved copy carries each
planned and logged exercise's details in words (description when the catalogue
has one, muscles, equipment), so the details open with no network: from the
exercise's preview on Today in place of the library link, and from the
exercise's menu in the logger. A copy saved before the details were carried
offers no details until one online refresh.

The one-off duration above is decided on the device, so it works with no
network — but only from a plan whose saved copy carries the server's signed
statement of it. A copy cached before that existed asks for one online refresh
and offers nothing until it has one, rather than guessing; ordinary logging is
unaffected either way.

Today's status row also says whether this device holds today's workout,
independent of the sync queue: partial, missing, stale and error are worded,
while a rest day or no plan is neutral rather than a missing cache. Online, a
missing or stale copy is what the next refresh fixes, so it is not announced on
every cold start; a partial copy or a failed check stays on the row. The row
offers an online refresh through the same atomic snapshot path, never claims
freshness against a server it cannot reach or a guarantee the copy survives, and
never disables Start or Resume.

## 15. Progression engine (deterministic)

Strategy abstraction `ProgressionStrategy.evaluate(ctx) → decision`. Initial:
manual, linear (configurable increment, lb/kg), double_progression (configurable
rep-range rules), amrap_based, time_progression, bodyweight_progression
(reps→sets→load→harder variation), repetition_progression, percentage_based (a
share of the best stored est-1RM), training_max (a share of a training max the
plan states), volume_progression (sets first, load only at the ceiling),
wave_531 (fives, threes, a single, then a light week). The last four take a
share of a recorded maximum, so they need an exercise logged with a load and
reps and a rep target rather than a duration; with no maximum recorded they name
no weight and ask for one instead of inventing it. Stall = configurable
consecutive missed targets (missed WORKOUTS are not failures). Deload options on
stall: reduce load/volume, hold, change rep range, change exercise. Pain flags
override progression/deload. Every decision carries reason_code + human
explanation (AI may reword, never invent). PRs: highest load, est-1RM, most reps
@load, longest duration/distance, fastest pace — deterministic; est-1RM only for
appropriate modalities. A hold grows by 5 s once every set held its goal and
stops at 60 s: there the target stays, and the reason suggests adding weight
or a harder variation. A goal above 60 s that the lifter set is never lowered.
A workout at a heavier added weight starts a new baseline from the shortest
completed working hold at that weight, rounded down to 5 s, with the miss count
reset, so a heavier hold builds back up rather than counting as a miss. Any
automatic rule on an exercise logged in seconds runs as time progression. A
timed custom exercise has no ceiling. Details: docs/PROGRESSION_ENGINE.md.

## 16. Cycle review & allowed actions (deterministic — AI never computes these)

A review is computed on demand from the review screen once the cycle's window
has closed — there is no cron, and measuring a cycle completes it, so a screen
load is not a decision (Back, a reload, a bookmark or a tab left open measure
nothing). The plans list and Today both lead a finished cycle there with a
"Review this cycle" tap, and that entry tap is the decision: the link carries
`?measure=1`, the screen measures once as it opens, drops the flag from the
address and shows the numbers without asking a second time. A plain visit to a
finished cycle shows "Ready to review" with a "Review the cycle" button, and
the same button asks again if measuring did not finish. The plans list calls a
finished cycle "Finished" in a "Cycle finished" box and makes "Review and plan
the next one" its one primary action. A cycle the user reset is archived and never gets a review; a
workout recovered from a disconnected device after a review was taken makes it
stale, and it is recomputed in place rather than reconciled.

The MVP computes six metrics. Each is defined here exactly as the code
computes it (`src/domain/metrics/`), because these are the numbers a person
changes their training on:

1. **Adherence %** — distinct cycle days carrying a completed session, divided
   by the cycle's non-rest days. Days, not intentions: a second session on the
   same day counts once, and a rest-day rotation is invisible here because it
   moves a day's offset without changing how many days are workouts. Sessions
   whose day an edit removed from the cycle are reported separately rather than
   folded in. A workout logged outside the plan belongs to no cycle, so the
   review does not see it at all; a record it sets is still counted.
2. **Set completion %** — completed working sets over planned working sets,
   counted over completed sessions only: an unfinished workout has no honest
   denominator, and adherence already reports the ones abandoned. Captured
   logical working-set identities are the authority: a unilateral set requires
   both sides, removed rows remain required, and bonus sets cannot fill another
   identity. Warm-ups are never scored. Legacy sessions retain the plan fallback.
   Everything is attributed to the planned slot, so a substituted exercise still
   completes the slot's work. The [completion owner](../src/domain/metrics/completion.ts)
   defines how frozen accepted work and legacy plans supply the denominator.
   A workout the user shortened on purpose (§13) is scored on the work it
   accepted, never on the day it was trimmed from: the deferred sets are
   reported on their own, beside the day's original ask, so "I did all of a
   short workout" and "I did most of a long one" stay different sentences.
3. **Per-exercise progression status** — the engine's own verdict for the
   exercise actually performed: first, up, hold, deload or off (§15), plus
   `pain`, which is not a prescription but the absence of one.
4. **Trend** — first against last performance of the exercise, and only ever
   like against like. One metric is chosen for the pair: the highest-priority
   one both ends can answer, in the order e1RM → load → duration → reps (e1RM
   and load only where a load exists, duration only for timed and cardio work).
   Two sessions is the floor; one point is not a trend. Loads are stored in
   kilograms and read in the user's own unit.
5. **Average effort** — the mean of the rated working sets in reps-in-reserve,
   shown on the review as the feel word of the nearest tap (Hard, Right or Easy:
   a mean below 1 is Hard, below 3 Right, otherwise Easy), never as a number of
   reps. An RPE log is converted, never mixed, so a history
   spanning a scale change is one series rather than two half-empty ones.
6. **Stalls** — consecutive sessions that missed the target, per §15's
   configurable threshold, with the exercises at that threshold flagged as
   deload-due.

Alongside them the envelope carries scheduled / completed / abandoned workouts
(one discarded with nothing logged is not abandoned, §12),
planned / completed sets, the original ask and the sets a time budget deferred,
personal records set inside the window, the
pain-flagged exercises, and a **missing-data** list naming what was never
recorded (effort, load, check-ins) so the review can say so instead of
averaging the three sets that happen to carry a number. Effort is counted in
workouts, since a tap is optional: a workout is rated when any of its performed
working sets carries a rating, and effort is reported missing when fewer than
half the performed workouts in the window are. A workout counts once however
many exercises it held; the per-exercise "Not rated" is that exercise's own. The long tail —
substitutions, duration trend beyond the shorten signal, energy/recovery
aggregates, boredom — is additive later; the envelope is versioned so a new
metric costs no migration.

Each exercise also carries the facts variety is judged on, which are read
rather than computed: whether it is a **compound or an accessory** (decided from
its rank-1 movement pattern and whether the movement can carry a load at all —
a bodyweight push-up is not somebody's bench press), how many **consecutive
earlier cycles** planned it, how many **completed sessions of a day that
planned it logged none of its sets** — a session that deferred it is not one of
those, because it never asked for it — and whether the user has marked it
**disliked** or a **favourite** along with any interest score the inbox scored
it with. Because these arrive from outside the pure computation, an envelope
computed without them reads every exercise as a compound, so a missing read
offers to swap nothing rather than offering to replace somebody's squat. They
arrived with a version of the envelope, as did the deferred-set counts. A
review stored under an earlier version is not migrated or half-read — it fails
to parse, and the screen offers to recompute it, which is what the versioning is
for.

Allowed actions generated deterministically: keep, increase_repetitions,
increase_weight, decrease_weight, increase_sets, decrease_sets, change_rep_range,
substitute_exercise, move_workout, shorten_workout, add_recovery,
introduce_inspiration_exercise, refresh_exercise, no_change. Each: id, scope, current, proposed,
reason code, explanation, blocked + reasons. AI selects among these. Every kind
is emitted for a reviewed cycle whether or not it applies, because "why can I
not do this?" is a question the review has to answer; a blocked action carries
its reasons. The screen lists the moves that can be made and keeps the blocked
ones, with their reasons, behind one closed "Why not other changes?" disclosure
per scope. A pain-flagged exercise offers only substitute_exercise,
add_recovery and no_change unblocked (§17). A timed exercise's deload surfaces
as `decrease_weight` — the engine shortens the hold, and there is no separate
kind for it. A hold at its 60 s ceiling, or at an unchanged new baseline, reads
as no change needed, never as a target it came up short of. A hold time the
engine revised, such as a heavier hold's new baseline, is carried into the
review's proposal and the next cycle's draft, and is explained as a new
baseline rather than a miss, a weight decrease or a deload. `shorten_workout` weighs a day's estimate against the wall-clock
mean of the sessions that ran their full length; a session the user shortened
on purpose contributes none, so choosing a 25-minute version on a busy Tuesday
never argues that the day should lose an exercise for good.
`introduce_inspiration_exercise` is unblocked exactly when the inbox (§19) holds
an approved exercise that is not already planned in a cycle
starting on or after its approval; it then proposes those exercises at two sets
and the analysis's rep suggestion clamped to 5–20 (8–12 where there is none).
With nothing approved it is offered blocked, so the review still answers "why
can I not add an exercise I saw?". Because the offer speaks in sets and reps,
an approved exercise whose modality is timed, isometric, distance or cardio is
left out of it and is added to a cycle by hand instead.

`refresh_exercise` is the variety offer, and it is the one action that is not
emitted for every exercise: a compound gets no row at all rather than a blocked
one, because "you could swap your squat, but not yet" is not a decision this app
wants to be one blocker away from making. Every accessory does get one, blocked
or not, so the review can answer "why is my plan the same as last time?". The
verdict is §8's rule read once — pain first, then the compound and the
`consistent` answers, then a dislike, then skipping half of the sessions that
planned it, then tenure — and unblocking it also needs somewhere to go: up to
five replacements, best first, each at the outgoing exercise's sets and rep
range with no weight and no duration, because a replacement has no history to
carry a load over from. They are drawn from the user's approved inbox first —
something they went looking for beats something the app found — and then from
the same planning pool a cycle is built out of — the pool exercises that train
the same muscle group as the outgoing one first, then the rest of the pool on
that movement pattern, since one pattern spans more than one group and a catalog
row may not name a group at all. A refresh can never widen the pattern, nor
widen what the user's equipment, restrictions and experience already allow, and
never offers something disliked, pain-flagged, already in the plan or suggested
and passed over last cycle. Being due with an empty library is its own answer
(`no_refresh_candidates`) rather than an empty swap. Each candidate carries the
verdict's reason code, so the sentence on the review card, the sentence the
planner is given and the sentence in the next plan's diff are one sentence.

**Plan next cycle.** From the review, one button ("Plan next cycle") drafts the
standard next cycle: it keeps the previous cycle's structure and applies only the unblocked
progression decisions, with no model involved. An unblocked `refresh_exercise`
is one of them: the top-ranked replacement takes the accessory's place on every
day of the fortnight it was planned on, at the offer's own sets and rep range,
and the plan's diff says it arrived for variety. The choice is deterministic —
the first candidate, not a random one — so drafting twice cannot quietly give
two different plans. The draft opens on the plan
screen, where the user can edit it or throw it away like any other draft;
approving it completes the old cycle and activates the new one in one
transaction. It is refused while the review is stale, and asking twice opens
the draft that already exists rather than planning a second one. The new cycle
starts the day after the old one ends — a Monday after a first cycle — or today
when the review is read later, and it is 14 days either way. Each day keeps the
weekday it was trained on, so a late start rotates the fortnight rather than
shifting it onto other days. A first cycle of another length is read as the 14
days ending on its last date: its last 14 when it is longer, its last full week
twice when it is shorter.

## 17. Safety rules (enforced independently of AI)

Pain blocks progression; never encourage training through pain; never diagnose;
no medical claims; insufficient history prevents aggressive changes; missed
workouts ≠ failures; novelty never overrides safety; history never silently
modified; AI cannot bypass progression limits.

## 18. AI planner contract

Input: goal, experience, schedule, equipment, session length, whether the app
adds cardio (a yes or no, not the preference as typed), height in
centimetres, recent bodyweight history (the last seven weigh-ins, newest first,
in kilograms), previous cycle, cycle review, progression state, allowed actions,
pain flags, recovery, history, preferences, approved inspiration, novelty. The
body numbers are context for relative strength, bodyweight-movement choice and
trend; the planner never prescribes a load, a weight goal or a diet from them.
No unrelated private data.
Output: strict Zod-validated PlanWeek (schemaVersion, cycleTitle, summary, 7 days
at offsets 0-6, per-day exercises with sets/rep-range/targets/rest/sourceType
established|progression|inspiration|refresh and an explanation, warnings[]). A
cycle is one week the app repeats: at the gateway boundary, before validation,
the server lays the answered week across the cycle's dates by weekday —
offsets 7-13 again for a fortnight, each date taking its own weekday's day for
a first cycle of another length — so everything downstream reads a whole-cycle
PlanDraft and a model can never hand back two different weeks. Group ids are
re-keyed on each copy so they stay unique across the cycle. A hand-edited cycle may still
carry two different weeks; when the previous one does, the next plan is still
asked of the model, and only a plan the gates refuse is reported as
`asymmetric_previous`. Validation gate: one day per date of the cycle, with
unique offsets; the requested sessions in every whole plan week and no more in
a lead-in week; available days, exercise IDs exist, equipment, restrictions,
modality-appropriate fields, rep/load/duration/RIR/rest bounds (and the legacy RPE), session
duration, volume limits, progression caps, allowed-action IDs, inspiration
eligibility, no historical mutation. Pain flags are held upstream of
validation, not by a gate (see AI_SAFETY.md). Invalid plans cannot activate. Plan review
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
a deployment with a model can ask the coach for the next fortnight ("Let the
coach plan it", which then leads the review's offers) instead of taking the
deterministic one (§16). What the model is shown is the review's own numbers,
the fortnight just finished (for a first cycle, the 14 days §16 reads) —
rotated onto the new start date, so "day one"
means the same thing to the prompt, the gates and the diff, then folded onto the
one week the model is asked to write, each session on its own weekday, so a
session trained in only one of the two weeks is still in front of it; the gates
and the diff still read the rotated fortnight — and, per exercise, only the
moves the review left unblocked, each with the targets it proposes. A blocked move is never sent. There is no weight in the schema and
none in the prompt. Where the review offered to rotate an accessory (§16) the
prompt also carries that offer's ranked replacements, each with its sets, rep
range and the reason the rotation is due; nothing is sent for an accessory whose
offer is blocked, and the model may decline every offer it is shown.

Four rules decide whether the answer may be shown at all, on top of the ones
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
- A rotated-in exercise is allowed only where a refresh was offered: it names
  that offer's own move, is one of the replacements that offer ranked, asks for
  no more sets than the offer proposed and reps inside its range, asks for no
  duration, and the exercise it replaces is gone from every day of the
  fortnight. Half a rotation — the new exercise added while the old one stays —
  is refused, and so is a replacement the offer never listed.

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

Two ways into one account. A username and password is the way every account
starts, because it works on a borrowed laptop, on a browser that has never seen
this phone, and on the desktop where the first user sets the instance up. A
passkey is added afterwards from Settings and gives the "open app → Face ID →
signed in" path on the phone that holds it.

Registration takes a username, a display name and a password, plus an invite
token once the instance has its first user. The username is the sign-in handle,
lower-case and fixed; the display name is what the app greets you with and can
be changed. Whether an invite is needed is asked of the server when the form
opens; if that check fails, the invite field stays, with a note and "Try again",
rather than leaving an invitee nowhere to put the code, and a blank code is left
out of the request so the server decides. Passwords are at least twelve
characters and are never the username. Passkeys keep naming, removal and
multiple credentials; the last one can only be removed when a password is set,
or the account would have no way in. Settings' "Sign-in and security" is where
both are managed, and the account row above it says how this account signs in
("Signs in with a password", with a passkey or passkeys, or both) from what the
account actually has, claiming neither when it cannot read them. Recovery is an
operator running the break-glass script on the server.
HTTPS in production. See `docs/DECISIONS/0008-username-password-with-scrypt-beside-passkeys.md`.

Registration ends on a short install walkthrough rather than the app itself:
the phone that just created the account is the phone that should hold the Home
Screen icon, and on iOS a web app installed later starts signed out because the
Home Screen has its own cookie jar.

## 21. Notifications (opt-in)

Five topics: rest complete, workout reminder, cycle ending, AI plan ready,
inspiration analyzed. Every one off until the user turns it on, and the app is
fully functional without permission — a deployment can leave notifications
switched off entirely (`ENABLE_PUSH`), and then the Settings section does not
exist rather than being a switch that fails.

Opt-in twice over. The master switch in Settings asks this browser for
permission — on the tap, never on load — subscribes it, and turns on rest
complete alone; the other four are the user's to choose. Turning the master
switch off unsubscribes this browser and clears every topic, because "off"
that left the browser addressable from another device would not be off.

iOS bounds the design and the copy says so: notifications need CycleFit
installed to the Home Screen, and Safari itself is never allowed to receive
them. A browser that cannot subscribe at all is told that instead of being
offered the switch.

The workout reminder is timed: a scheduler on the server sends it within about
five minutes of the set local time on a planned day not yet started, with the
app closed. It never sends one more than an hour late; a reminder it could not
send in that hour is sent instead when Today is next opened that day. Either
way it arrives at most once a day. The cycle-ending warning has no scheduler
and is sent when the app is next opened on some device at or after the time it
became due. The settings copy states both. The rest notification is a timer
inside the service worker on the device that started the rest, which the
system may stop before it fires; it is suppressed when the app is already
visible, since the screen is showing the countdown. AI plan ready and inspiration analyzed are sent
behind the response that finished the work, and each event is sent once
however many times it is noticed.

Interval complete is not a topic: intervals are watched on screen, and a
notification per interval would be a stream of them nobody asked for.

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

MVP = M0 foundation → M1 catalog import + KB → M2 logger WITH offline sync AND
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

## 26. Workout history imports

A history logged in another app becomes this one's, at `/history/import`. Strong
ships; Hevy, FitNotes and a CycleFit export are the same shape behind one
contract, `WorkoutImporter { id, detect, parse }`, and the wger importer stays
lower priority than the exercise catalog import. Details: `docs/WORKOUT_IMPORT.md`.
The way out is a CSV download of every performed set, from Settings:
`docs/WORKOUT_EXPORT.md`. The importer does not read that file back yet.

The rule the feature is judged on is that **no row disappears**. Every data row
of the file ends up as exactly one of four things, and the run's counts are
counts of stored rows rather than a tally the code kept:

`rows_seen = imported + pending mapping + skipped as duplicate + failed`

- **Imported** — a set in a real `workout_sessions` row, with `cycle_id` and
  `workout_day_id` null and `import_run_id` naming the run. Everything
  downstream reads it through the same tables as a workout logged in the gym,
  which is why records, the heatmap and the volume split need no import branch.
- **Pending mapping** — waiting on a name the library does not hold. Only the
  exact and alias rungs of the matching ladder may answer for the person; a
  fuzzy or structured suggestion is shown and never applied, because a wrong
  auto-map writes a bench press into somebody's history as a leg press with no
  screen that would ever show it. A workout is written whole, so one unanswered
  exercise holds back every set of the workout it appears in.
- **Skipped as duplicate** — a workout with the same start instant and name that
  an earlier run of this user already imported. The identical file is refused
  outright, by content hash.
- **Failed** — a row that produced no set, kept with the row number and a
  sentence: an unreadable date, an unreadable number, a missing exercise name,
  a blank row, or a rest-timer marker where a set order belongs.

An answer is remembered per user (`exercise_name_mappings`), so a later export
never asks the same question twice. A whole run can be discarded, which removes
the workouts it wrote; the remembered names outlive it, because they were the
person's answers rather than the file's. Any personal record the run held goes
back to the best set left in the person's remaining history.

An imported workout carries only what the exporting app recorded — no check-in,
no pain flag, no rest timings — so the history list labels it rather than
letting a reader mistake a gap in the file for a workout that went badly.

## 27. E2E journey list (canonical — referenced by tests and plan criteria)

One journey per line, because the numbers are referenced elsewhere and a
compact inline list gets renumbered by the formatter.

1. First-user setup
2. Password and passkey auth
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
17. AI next cycle generation: from a computed review, "Let the coach plan it"
    drafts the next fortnight from the engine's unblocked moves, and the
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
32. Deterministic next cycle approved with no model: from the review, "Plan
    next cycle" drafts the next fortnight, the plan screen activates it, the old
    cycle reads Completed and the new one Active
33. AI next cycle approved against the model stub: a finished cycle reviewed,
    "Let the coach plan it" planned from its moves, the change panel read on the
    plan screen,
    activation completing the old cycle and starting the new one — and a second
    run with the model down landing on the deterministic plan with its reason
    line
34. Stats after a workout: one logged session is counted by the Records tile,
    named in the records timeline with the set that set it, stacked into its
    body region in the weekly volume trend, and marked as a record on the
    per-exercise estimated-1RM curve
35. Turning notifications on: the Settings switch asks this browser for
    permission on the tap, subscribes it, and stores the endpoint; rest
    complete is on and the other four are not; a second topic chosen
    deliberately survives a reload; turning the switch off forgets the browser
    and clears every topic
36. Importing a workout history: a Strong export uploaded at `/history/import`
    accounts for every row on screen, writes the workouts whose names the
    catalog answered, asks about the one it could not, and on being answered
    releases the workout that was waiting — which then reads as ordinary
    history, labelled as imported
37. A percentage rule from the builder to the bar: the training-max rule picked
    in an exercise's settings, a training max entered beside it, the cycle
    activated, and today's first set opening on 90 % of that number rather than
    on an empty box — while the same rule is offered on neither a hold measured
    in seconds nor an exercise the logger shows no weight box for
38. Rotating an accessory nobody enjoys: the exercise marked disliked on its
    library entry, the fortnight trained and reviewed, the review offering to
    refresh it with named replacements and the reason it is due, the
    deterministic next cycle taking the top one and saying so in its diff — and
    the same setup under "keep the same exercises" offering the rotation
    blocked, with no replacements and no swap in the plan
39. Swapping two dates: a workout missed on Monday paired with Thursday's from
    the plan's "Change plan" menu, the preview naming both directions and warning that
    Thursday's session lands on a date that has passed, approval exchanging
    exactly those two days — and the same swap asked of the coach by two exact
    dates, proposed once and approved from the bubble
40. Catching up a skipped day: yesterday's workout offered on Today above
    today's own, the preview listing every day that slides and the rest day taking
    yesterday's date, approval putting the workout on today; the same from the
    Plan menu, and the same proposed by the coach from the days it was offered

Journeys 1-15, 22 and 30 land by Phase 4; 16 and 32 with the cycle-review
slice of the same phase; 17-18 and 33 by Phase 5; 19-21 in Phase 6. 23-29, 31,
39 and 40 belong to the coach and plan-controls slice of Phase 3. 34-38 land with
Phase 7.
