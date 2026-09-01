---
handoff-version: 1
generated: 2026-09-01T16:00:00Z
generator: manual
focus: "D4.3 is complete and reviewed; everything from 0876dba onward is UNPUSHED; D5 is next, and the hardware smoke should come before D5's cold-start e2e is written"
workspace: /Users/thiennguyen/Documents/GitHub/CycleFit
branch: main
head: "see git log; every commit from 0876dba onward is this session's"
---

# HANDOFF: the logger is feature-complete for D4; nothing has ever run on a phone

Captured 2026-09-01 11:00 America/Chicago.

Supersedes
`plans/handoffs/phase-03-slice-d4-3-and-ui-finish-pass-20260829-1822.md`. That
document's §"Scope and guardrails", §"Decisions and rationale" and risks 4-6 hold
unchanged and are not repeated. Its **risk 2 and risk 3 are now closed** — both
were about D4.3, and D4.3 shipped. Its risk 7 (a dev server not owned by the
successor) is superseded by §"Current state" below.

## Mission and current status

**Desired outcome.** Deliver CycleFit per `docs/PRODUCT_SPEC.md` (authority),
executing `plans/260824-1805-cyclefit-whole-app-implementation/plan.md` phase by
phase. MVP = Phases 1-5.

**Focus for the successor: the hardware smoke, then D5.** That ordering is a
recommendation with a reason, not a preference — see risk 1.

**Done.**

- Phases 1 and 2 — complete.
- Phase 3 slices A (backend), B (offline client), C1 (onboarding, manual cycle
  builder, daily check-in) — complete.
- Slices D0-D1.5, D2 (strength flow), D3 (rest timer + Wake Lock), D4.1 (seven
  modality row variants, unilateral splitting), D4.2 (superset UI, work timer,
  one sticky-bar owner) — complete and PUSHED.
- **D4.3 — `flag_pain` and `substitute_exercise`, reviewed and fixed. Five source
  commits plus docs, all of them from `0876dba` onward. NOT PUSHED.**

**Remaining in Phase 3.**

- **D5** — `finish_session`/`abandon_session`, `/history` +
  `/history/[sessionId]`, cold-start e2e, full sweep, the deferred hardware smoke.
- **D6** — the UI finish pass, planned but not scheduled. §4 (equipment presets)
  and §5 (check-in buttons) are decided; see
  `plans/reports/plan-260829-1808-ui-ux-finish-pass.md`.
- **Step 4b** — the AI first cycle. Deferred by user decision; unchanged,
  including its 1.5-week timebox and the standing instruction not to relitigate
  the template-cut response on overrun.
- **Step 10** — dogfood deploy and the first real gym session.

**Urgency.** Contingency date: first dogfoodable workout by **2026-10-15**, 44
days out.

## Current state

Observed at capture time.

- Branch `main`, **working tree clean**.
- **Everything from `0876dba` onward is ahead of `origin/main` and UNPUSHED.**
  A count is deliberately not given here: this document is itself committed, so
  any number written in it is wrong by the time it is read. Run
  `git rev-list --left-right --count origin/main...main`. Confirm with the user
  before anything that rewrites these commits.
- `pnpm verify` **exit 0 — 52 files, 616 tests**. `pnpm test:integration`
  **exit 0 — 20 files, 303 tests**, green on three consecutive runs.
- `/workout` is still `○ (Static)`; the route list is unchanged; **three**
  precached routes (`/today`, `/workout`, `/~offline`). Precache is 36 URLs —
  count routes, not URLs, if this is wanted as an invariant.
- OrbStack running; `cyclefit-dev-postgres` healthy on 5433; `exercises` = 3240.
- **A dev server is RUNNING: `pnpm dev`, listening on http://localhost:3000.**
  Started this session so the user could look at the app. **Ask before killing
  it**, and do not start a second on that port.
- `.env.local` holds the host `DATABASE_URL`; `.env` keeps the compose value and
  must not be changed.
- `AGENTS.md`, `CLAUDE.md` and `.claude/` are gitignored.

**The database now has a workout in it, which is new.** A 14-day active cycle
starting 2026-09-01, training days 0/2/4/7/9/11, 16 planned exercises, chosen so
every slice built so far is reachable in a browser: a superset on day 0 (Barbell
Bench Press A1 / Barbell Bent Over Row A2), an isometric Ring Dead Hang at 45 s
for the work timer, a unilateral lunge on later days for left/right splitting,
and every exercise performable with the 13 equipment slugs the user owns so the
substitution picker has real candidates. Inserted by SQL, not by a committed
script; the dev DB was backed up first (175 MB dump, in the session scratchpad).
`user_profiles` has 1 row, `workout_sessions` is still 0 — nothing has been
logged yet.

Commits this session, newest first:

| Commit    | Subject                                                         |
| --------- | --------------------------------------------------------------- |
| `fc0c211` | `docs(plan): record D4.3's review outcomes and hand off D5`     |
| `a3a2229` | `fix(workouts): act on the review gate's findings`              |
| `2294477` | `fix(workouts): key the substitution picker on the plan slot…`  |
| `ce7b9cc` | `fix(workouts): rank substitutes by equipment family…`          |
| `b3f3751` | `fix(tests): wait for the substituted marker…`                  |
| `e0e9563` | `docs(plan): record D4.3 against phase 3`                       |
| `c312030` | `feat(workouts): swap an exercise for one you can actually do…` |
| `d51d4c5` | `fix(tests): clear the plans that reference the catalog…`       |
| `9a1facd` | `feat(workouts): project a queued substitution…`                |
| `850296c` | `feat(workouts): carry a bounded substitution shortlist…`       |
| `f440903` | `feat(workouts): record pain on an exercise, with no network`   |
| `0876dba` | `docs(plan): plan D4.3 against measured candidate pools`        |

## Decisions and rationale

**1 — Drizzle omits an `undefined` value from the `SET` clause, and both
appliers depend on it.** Server-side, an absent `note` or `reason` LEAVES the
existing column alone. The obvious client mirror, `payload.x ?? null`, clears
it — so the projection and the server would disagree about the same row until a
drain. Nothing type-checks this. Two tests pin it, each confirmed red against the
`?? null` form, and `kongming` verified the premise against drizzle-orm 0.45.2
upstream. **Any future applier taking an optional field inherits this trap.**

**2 — A reason is the exception to that rule and is always sent, empty
included.** A `note` is a durable annotation, so absent-means-leave-alone is
right. A `reason` belongs to ONE swap: without this, "rack was taken" stayed
displayed under a third exercise it was never about. No contract change —
`shortNote` admits `""` and every reader treats it as absent by truthiness.

**3 — Substitution candidacy is stated by the server per row, never re-derived
on the device.** `snapshotExerciseName.substitutionFor: z.array(z.uuid())
.default([])`. Matching modality and laterality client-side merges every anchor's
shortlist, so a session holding a bench press and a squat would offer squat
variations for the bench. Adding the movement pattern fixes that and breaks on
the 62 exercises with no ranked pattern, where `null === null` matches
everything. The `.default()` is what made the field free under §2.

**4 — The cap bounds the payload; the category does not.** "Same modality and
laterality" is 1,534 rows for the commonest bucket. Measured with "every
equipment this exercise needs is owned": 1,350 of 3,240 performable, worst
pre-cap pool 259. Twelve per exercise, applied in SQL by a window function.
`exercise_equipment.role` is `primary`/`secondary`, not required/optional, so
both count toward "owned".

**5 — Candidates are ranked within equipment family, and muscle overlap is a
TIEBREAK, never a gate.** `order by name` concentrated all twelve slots on one
family, because a name begins with its equipment. **Do not promote muscle
overlap to a filter:** measured against a barbell bench press, `EZ Bar Close Grip
Bench Press` shares ZERO primary muscles with it while `Battle Rope Power Slam to
Burpee` shares one, so `shared >= 1` would drop the good substitute and keep the
poor one.

**6 — The picker keys on the PLAN SLOT, not the log's exercise.** Keying on the
log dead-ends after one swap: `log.exerciseId` is not an anchor until a drain plus
an online refresh, so offline a second swap opened an empty picker and swapping
back was impossible. The projection deliberately keeps `plannedExerciseId`, so
the slot is stable even when what is performed in it is not.

**7 — The invariant that makes substituting safe mid-exercise.** Candidates share
the anchor's modality and laterality, so `setVariantFor` and `sidesFor` give the
same answers after the swap and the set rows do not change shape under a set in
progress. **Widening the candidate rule without preserving this breaks the
controls beneath a set someone is performing.** A DOM test compares the row's
markup across a substitution.

**8 — A pain flag is KEPT across a substitution, and the card stops claiming it
of the new exercise** (user, 2026-09-01). Substituting is often the remedy FOR
the pain, so staying conservative in that slot is the safe reading. **`kongming`
dissented**, arguing that relabeling launders an observation recorded against
Back Squat into a claim about Leg Press, and that a session-level signal would be
the cleaner home for "be conservative today". The decision was the user's; the
dissent is unresolved rather than refuted, and Phase 4 will have to settle what
the flag's horizon is when it builds the progression gate.

**9 — Recorded sets follow the swap, and the picker says so.**
`findPreviousPerformance` attributes sets by `exercise_logs.exercise_id`
(`sessions.ts:601`), so sets logged before a substitution become the substitute's
history and prefill it next session. §17 says history is never silently modified;
this is the user's own act, so it is announced rather than prevented.

## Verification

- `pnpm verify` exit 0 at every commit; each commit verified in isolation with a
  rising count (584 → 590 → 599 → 616).
- `pnpm test:integration` exit 0, three consecutive runs.
- Every behavioural claim mutation-tested. The mutations that must stay lethal:
  `?? null` on either optional field; dropping `plannedExerciseId` in
  `applySubstitute`; re-minting the log; keying the picker on the log; alphabetical
  ranking; unordered equipment-family pick; dropping the history notice; reverting
  the pain copy.

Not run, and why:

- `pnpm test:e2e` — no e2e journey covers the logger until D5.
- **Manual device testing on a real iPhone.** See risk 1.
- **The seeded cycle was verified by SQL and by the route smoke (`/today` 200,
  `/workout` 200, `/api/workouts/snapshot` 401 unauthenticated), not by logging a
  set through the UI.** Nobody has performed a workout in this app.

## Open risks and blockers

1. **Nothing offline has EVER run on hardware, across slices A through D4.3.
   Deferred three times.** `kongming`'s framing, and the reason for the ordering
   recommendation at the top: **D5's cold-start e2e will encode assumptions about
   Safari IndexedDB persistence, PWA cookie behaviour and cold-start rendering
   that have never once been observed on a device.** Writing it first means
   writing assertions against a simulation and re-planning when the phone
   disagrees. The smoke is half a day: HTTPS via `tailscale serve` or
   `cloudflared` (a service worker needs a secure context, and that friction is
   what caused all three deferrals), install to home screen, start a session
   online, airplane mode, force-quit, cold-start reopen, log a strength set and a
   timed set, rest timer through a two-minute screen lock, confirm Wake Lock,
   substitute an exercise offline, reconnect, watch the drain, verify the ledger.
   Contingencies (Capacitor, the openGym stopgap) need weeks of lead time.
   _Owner:_ user. **A cycle is now seeded, so there is finally something to
   perform.**
2. **This session's commits are unpushed.** Ask before rewriting.
3. **Mutation testing cannot catch a test that asserts on the wrong element.**
   Two DOM assertions in this slice were satisfied by the picker's own markup
   rather than by the card's name, and a reviewer found it by reading. Where a
   child component renders inside a parent's testid, assert on a testid the child
   cannot satisfy.
4. **`user_exercise_preferences` and `exercise_import_records` reference
   `exercises` and are cleared by neither `resetCatalog` nor `resetWorkouts`.**
   Nothing currently populates them in the integration suites, so it does not
   bite today — but the same class of order dependence `d51d4c5` fixed is one
   populated table away from returning.
5. **A test that seeds catalog rows must remove them.** One seeding twenty-one
   clones left them behind and a later suite collided on its own unique names,
   alternating pass and fail across consecutive full runs. Deterministic, not a
   race.
6. **The picker's filter box searches the twelve, not the catalog.** Honest but
   slightly over-promising. If dogfooding hits "the exercise I want isn't listed"
   more than about once a week, the answer is an online search path in D6, not a
   bigger snapshot.
7. **The reason column can hold `""`.** Same shape as the group-label gap
   (risk 6 of the superseded handoff): readers treat it as absent by truthiness,
   which is deliberate here, but Phase 4 must not test `!== null`.
8. **`kongming`'s dissent on the pain flag is unresolved** — see decision 8.
9. **D6 is planned but not scheduled**, and its two internal blockers stand: who
   defines the equipment categories (recommendation: agent drafts, user
   corrects), and whether the settings screen ships in the same slice — if not,
   onboarding's copy must stop promising it.
10. **`/inspiration` in the nav before Phase 6 would open an empty screen.**
    Recommend omitting that tab until Phase 6.

## Exact next actions

1. **First safe step:** verify this document — `git log --oneline -15` should show
   this session's commits from `0876dba` upward with `f440903`, `850296c`,
   `9a1facd`, `c312030` and `a3a2229` among them, and the tree clean. Then
   `pnpm verify` (expect exit 0, 52 files, 616 tests) and `pnpm test:integration`
   (expect exit 0, 20 files, 303 tests).
2. **Ask the user whether to push.**
3. **Raise the hardware smoke with risk 1's framing BEFORE writing D5's
   cold-start e2e**, not after. This is the third deferral point.
4. Bring up infrastructure if stopped: OrbStack, then
   `docker compose -f docker-compose.dev.yml up -d`. Confirm
   `docker exec cyclefit-dev-postgres psql -U cyclefit -d cyclefit -tAc "select count(*) from exercises"`
   → expect 3240.
5. **If D5:** `finish_session`/`abandon_session` are already applied
   server-side, like D4.3's were. The projection will need both kinds added to
   `PROJECTED_OPERATION_KINDS` — and note that `resolveBaseSession` ALREADY reads
   end operations from the queue (`isEndedInQueue`), so the session resolves to
   null before any projection runs. Check that interaction before adding an
   applier that will never see its own operation.
6. **Before any progression work (Phase 4):** decision 8's dissent, and the
   pain-flag horizon question — does a flag block the next cycle only, or until
   cleared? Also note `flag_pain.note` writes to `exercise_logs.notes`, the SAME
   column the exercise's own note uses; decide separate column versus prefix
   before building a pain-note UI, or one will silently overwrite the other.
7. Keep `pnpm verify` green throughout; run `pnpm format` before the gate.
8. When splitting commits, stage with explicit paths, check
   `git diff --cached --name-only`, and verify each in isolation.
9. **Mutation-test every behavioural claim**, and read the tests as well —
   risk 3.
10. **Name working backups for what they hold.** An hour was lost this session to
    a `cp` restore that clobbered a finished change and its test, leaving a
    half-present state whose symptoms read like a database problem for several
    runs. `git status` before believing any diagnosis.

## Source pointers

- Plan index: `plans/260824-1805-cyclefit-whole-app-implementation/plan.md`
- Phase file:
  `plans/260824-1805-cyclefit-whole-app-implementation/phase-03-workout-logger-with-offline-sync.md`
  (newest revision-log entry is D4.3's, including the review-gate outcomes)
- D4.3 plan: `plans/reports/cook-260901-0844-phase-03-slice-d4-3-plan.md`
- D6 plan: `plans/reports/plan-260829-1808-ui-ux-finish-pass.md`
- Journal: `plans/journals/2026-09-01-the-shortlist-that-offered-twelve-of-the-same-lift.md`
- Superseded handoff (its D4.2 decisions are still live):
  `plans/handoffs/phase-03-slice-d4-3-and-ui-finish-pass-20260829-1822.md`
- Authorities: `docs/PRODUCT_SPEC.md` (§4 openGym boundary, §9 and §13 modality
  UIs and navigation, §14 offline, §17 safety); `docs/DATA_MODEL.md` lines 89 and
  207-215; `docs/OFFLINE_SYNC.md` §§2, 4, 6, 8, 11 (§2's `exerciseNames` bullet
  was corrected this session); `docs/PWA.md` §3
- D4.3 surfaces: `src/features/workouts/exercise-operations.ts` (writers),
  `src/features/workouts/substitute-picker.tsx`,
  `src/lib/workouts/substitution.ts` (`substitutionCandidatesFor`,
  `revertTargetFor`), `src/server/services/workout-snapshot.ts`
  (`findSubstitutionCandidates`, `SUBSTITUTION_CANDIDATES_PER_EXERCISE`)
- Projection: `src/lib/workouts/active-session.ts` (`projectPendingOps`,
  `applyFlagPain`, `applySubstitute`)
- Plan-row lookup shared by logger, timer, grouping and now substitution:
  `src/lib/workouts/planned-exercise.ts`
- Grouping: `src/lib/workouts/exercise-groups.ts`; timers:
  `src/lib/workouts/{rest-timer,work-timer}.ts`
- Operation contract: `src/lib/workouts/operations.ts`; appliers in
  `src/server/repositories/sessions.ts`
