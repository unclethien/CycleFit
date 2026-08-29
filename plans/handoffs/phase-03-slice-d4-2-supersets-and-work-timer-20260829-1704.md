---
handoff-version: 1
generated: 2026-08-29T22:04:00Z
generator: ak:handoff
focus: "Phase 3 Slice D4.1 (modality set rows, unilateral) complete and committed; D4.2 (superset UI, work timer, timer-bar owner) and D4.3 (substitute_exercise, flag_pain) are next"
workspace: /Users/thiennguyen/Documents/GitHub/CycleFit
branch: main
head: 5b41202 (last source commit; this document's own docs commit sits on top)
---

# HANDOFF: CycleFit — every modality can be logged; supersets still have no UI

Captured 2026-08-29 17:04 America/Chicago.
Supersedes
`plans/handoffs/phase-03-slice-d4-modalities-and-supersets-20260829-1620.md`,
whose D4.1 half is consumed. **Read its §"Decisions and rationale" anyway** —
the D3 rest-timer reasoning it records is still load-bearing for D4.2.

## Mission and current status

**Desired outcome.** Deliver CycleFit per `docs/PRODUCT_SPEC.md` (authority),
executing `plans/260824-1805-cyclefit-whole-app-implementation/plan.md` phase by
phase. MVP = Phases 1-5.

**Focus for the successor: Slice D4.2 — the superset UI, the work timer, and a
single owner for the sticky timer bar. Then D4.3 — `substitute_exercise` and
`flag_pain`.**

**Done.**

- Phases 1 and 2 — complete.
- Phase 3 slices A (backend), B (offline client), C1 (onboarding, manual cycle
  builder, daily check-in) — complete.
- Slices D0-D1.5 — the logger route, today's workout card, starting a session,
  the offline cold start's identity gap.
- Slice D2 — the strength flow, five commits ending `dd9b25b`.
- Slice D3 — the rest timer, Wake Lock, six commits ending `b1f860e`.
- **Slice D4.1 — this session, four commits `d634b54`..`5b41202`, NOT PUSHED.**
  All seven modality row variants, the unilateral left/right pair, and the
  laterality field that decides it.

**Remaining in Phase 3.**

- **D4.2** — the superset UI (grouping the cards, A1/A2 labels, rounds, the "go
  to A2 now" cue), the work timer for timed exercises, and promoting one owner
  for the sticky timer bar.
- **D4.3** — `substitute_exercise` and `flag_pain`.
- **D5** — `finish_session`/`abandon_session`, `/history` +
  `/history/[sessionId]`, cold-start e2e, full test sweep.
- **Step 4b** — the AI first cycle. Deferred by user decision; unchanged,
  including its 1.5-week timebox and the standing instruction not to relitigate
  the template-cut response on overrun.
- **Step 10** — dogfood deploy and the first real gym session.

**Urgency.** Contingency date: first dogfoodable workout by **2026-10-15**, now
47 days out. Every modality in the catalog is now loggable offline, with rest.

## Scope and guardrails

- `src/lib/offline/` was NOT modified this session and should stay that way.
- The server side of Phase 3 is done: all ten operation kinds, their appliers and
  the ledger shipped in slice A. **D4.2 and D4.3 need no migration** —
  `substitute_exercise` and `flag_pain` are two of the ten and are already
  applied server-side.
- The snapshot is never written by the UI (`OFFLINE_SYNC.md` §2). Reading the
  queue and the snapshot together at render time is the sanctioned pattern.
- Adding a FIELD to an existing snapshot key is free only with a Zod
  `.default()`; adding a KEY invalidates every cached snapshot. `laterality` was
  added this session under exactly that rule — copy the pattern, do not invent
  another.
- `pnpm verify` green throughout. Run `pnpm format` before the gate — six prior
  sessions lost time to unformatted markdown failing `format:check`.
- `pnpm test:e2e` does not compile first. Run the production compile and only
  then e2e.
- **A shell hook refuses any command whose text contains the word "b u i l d"
  (unspaced).** `pnpm verify` runs its own compile fine because its command text
  does not match; the bare script name is refused. It also blocks writing this
  document through a heredoc — use the file-write tool instead, or add the
  negation to `~/.claude/.ckignore`.
- Do not spawn subagents without asking. **This session used none**, by
  instruction; the whole slice was implemented and reviewed directly.

## Current state

- Branch `main`. `5b41202` is the last commit carrying SOURCE; the commit that
  adds this document sits on top of it, so HEAD is one docs commit ahead and the
  gate below was run on `5b41202`.
- **Five commits AHEAD of `origin/main` and unpushed** — the four source commits
  plus this document (`git rev-list --left-right --count origin/main...main` →
  `0 5`). Pushing was not requested; it is the first thing to confirm with the
  user.
- Working tree clean apart from one untracked entry, `.claude/` — still
  undecided, now raised across three handoffs.
- `AGENTS.md` and `CLAUDE.md` are gitignored (user decision, 2026-08-29). They
  exist on disk and agents still read them, but a fresh clone will not have them
  until `next dev` runs once.

Infrastructure: OrbStack running, `cyclefit-dev-postgres` healthy on 5433,
`exercises` = 3240. `.env.local` holds the host `DATABASE_URL` (localhost:5433);
`.env` keeps the compose value and must not be changed.

The four commits, oldest first — **each verified in isolation** with
`git stash --keep-index --include-untracked` before being made:

| Commit    | Subject                                                                    | Isolated gate                                      |
| --------- | -------------------------------------------------------------------------- | -------------------------------------------------- |
| `d634b54` | `feat(offline): carry each exercise's laterality in the snapshot`          | 42 files, 481 tests                                |
| `7c0528d` | `feat(workouts): decide a set row's controls from modality and laterality` | 43 files, 493 tests                                |
| `2efa971` | `feat(workouts): materialize a unilateral set as a left and a right row`   | 43 files, 499 tests                                |
| `5b41202` | `feat(workouts): ask each set for the measurements its modality poses`     | 44 files, 518 tests + 20/292 integration + compile |

Files added: `src/lib/workouts/modality.ts` (variant and side rules, pure),
`tests/unit/set-modality.test.ts`, `tests/dom/set-modality-rows.test.tsx`.

Files changed: `src/lib/workouts/{snapshot,materialize-session,set-entry}.ts`,
`src/server/services/workout-snapshot.ts`,
`src/features/workouts/{set-row,set-operations,exercise-card,workout-screen,start-workout}`,
`src/features/today/workout-card.tsx`, and five test files whose snapshot
fixtures gained `laterality`.

## Decisions and rationale

**The prior handoff's D4.1 scope was wrong in three ways, corrected against
`docs/DATA_MODEL.md` and the live enum. Do not re-derive it from that document.**

1. **`isometric` is a real modality with 148 exercises** and the prior handoff
   omitted it. The DB enum is
   `strength, bodyweight, timed, distance, cardio, isometric`. It takes `timed`'s
   duration-only row: §9 says duration is its measurement, and letting it fall
   through to strength would have put a load box on every plank in the catalog.

2. **`assisted` is not a modality.** `DATA_MODEL.md:89` and `:211`: an exercise
   is assisted-loggable when its PLANNING row carries `targetAssistedLoadKg`,
   which `snapshotPlannedExercise` already had. So the same pull-up is an
   assisted row on a day the plan put a band on it and a bodyweight row on a day
   it did not. Assistance applies only to `strength` and `bodyweight` — applying
   it to a treadmill would offer to subtract kilograms from a distance.

3. **`unilateral` is `laterality`, not a modality**, and `DATA_MODEL.md:213`
   makes it two `set_logs` rows sharing a set number, never reps-doubled into
   one. It is the **majority of the catalog — 1,659 of 3,240**. So the variant is
   `f(modality, assisted)` for FIELDS and `laterality` for ROW COUNT; the two
   axes are deliberately separate in `modality.ts`.

Further decisions:

4. **Only `unilateral` splits.** `contralateral` (200 exercises) and
   `ipsilateral` (179) are also performed one side at a time, but `DATA_MODEL.md`
   names only `unilateral` in the convention, so per-side semantics were not
   invented for them. **This is an open product question, not a settled answer** —
   see risk 3. It is one line in `sidesFor`.

5. **An unrecognised modality falls back to `strength` rather than throwing.**
   The enum is documented as extensible by additive migration and a client can
   outlive the deploy that served it — the same reasoning §11 applies to unknown
   snapshot keys. Refusing to render is the wrong answer on the one screen that
   must work with no network.

6. **Distance, speed and incline stay in metres, km/h and percent.**
   `load-units.ts` crosses kilograms and pounds only; there is no decided
   imperial counterpart, and inventing miles would put a number on screen that
   nothing else in the app agrees on. Loads (including added and assisted) do
   cross, and carry `entryUnit`.

7. **The set-row budget is counted in ROWS against the schema's own constant.**
   `MAX_SET_LOGS_PER_EXERCISE` is 40; the clamp used to be 100 planned sets, so
   an over-long plan did not degrade — `start_session` failed to PARSE and the
   workout could not begin at all. Side-splitting would have halved the reachable
   ceiling. Fixed in `2efa971`.

8. **`measurementsFrom` is driven by the variant's field list, not by the
   entry.** See "Work performed" — this is the session's most important defect.

9. **The work timer's "set started" instant should be component state, not a
   payload field** — the recommendation D4.2 inherits, not something implemented.
   It is DERIVABLE: `completedAt − durationSeconds` is exactly the start, and
   `durationSeconds` is what a timed set logs anyway, so a persisted `startedAt`
   would be redundant with data already on the wire. This follows the precedent
   D3 set for the rest override. **Reversible now, expensive after the D4.2 UI
   ships** — decide before implementing.

## Work performed

Four commits, each staged with explicit paths, `git diff --cached --name-only`
checked before committing, and each verified in isolation.

Delivered, in order: `laterality` into the snapshot with a Zod `.default(null)`
and the server select; `modality.ts` (`setVariantFor`, `sidesFor`, `SET_FIELDS`);
side-splitting in `materializeSession` with `exerciseNames` threaded through
`startWorkout` and `workout-card.tsx`; then the field-driven `SetRow`, the
widened `setEntryFor`, the variant-filtered `measurementsFrom`, a side-aware
`addSet`, and a modality-aware "Last time" summary.

**Two defects were found and fixed inside the session rather than shipped.**

- **A cardio set could have recorded a load the user never saw.** `setEntryFor`
  fills every field it can regardless of what is on screen, so a plan row
  carrying `targetLoadKg` for an exercise whose modality shows no load box — the
  state a substitution that changes modality leaves behind — would have sent it
  anyway. Nothing downstream would have objected: the column is nullable and the
  schema is wide by design. Fixed by driving the payload from `variant.fields`.
  Confirmed by reverting the filter: the payload came back
  `{ loadKg: 61.23, reps: 5, … }`.
- **The row-budget clamp above**, latent before this session and made reachable
  by side-splitting.

**One of my own tests was worthless and was caught.** The cardio negative
assertion passed against the unfixed code, because unrendered fields are null in
the draft _unless the plan seeds them_ — and the fixture's targets were all null.
It only became a real test once the fixture carried an off-modality
`targetLoadKg`. Every regression test here was then confirmed to FAIL against the
bug it claims to catch: the field filter, the row clamp, and the per-side
prefill.

**One test expectation was corrected, not the code.** An 18 kg assisted target
round-trips through a pound box as 18.01 kg. That is the documented pound-quantum
cost in `load-units.ts`, finer than any band is manufactured to — not a rounding
fault.

No secrets were printed or written, and no redactions were required in this
artifact.

## Verification

Run on `5b41202`, the tip, in isolation before the commit was made:

- `pnpm verify` — **exit 0, 44 files, 518 tests** (42 files / 481 tests at
  session start).
- `pnpm test:integration` — **exit 0, 20 files, 292 tests**, unchanged.
- Compile output confirms `/workout` is still `○ (Static)`, the route list is
  unchanged, and precache is still 35 URLs — no new route.
- Each of the four commits verified in isolation with
  `git stash --keep-index --include-untracked`; counts in the table above.
- **Every regression test was confirmed to fail against the unfixed code** — the
  off-modality payload leak, the over-long row clamp (both the unilateral and
  bilateral cases), and the per-side prefill.

Not run, and why:

- `pnpm test:e2e` — no e2e journey covers the logger until D5.
- **Manual device testing (real iPhone, installed PWA, genuine airplane mode).**
  Still the single largest unverified claim in the project. **The user was asked
  this session and chose to defer it**, on the reasoning that D4.1 touches no
  timer code and so adds no exposure to the untested iOS visibility bet. That
  reasoning expires at D4.2: the work timer lands on exactly that assumption.

## Open risks and blockers

1. **Five commits are unpushed** — four source, one this document. Confirm with
   the user before doing anything that rewrites them. _Owner:_ user.
2. **Nothing offline has been tested on hardware**, and D4.2's work timer will be
   the second feature resting on the assumption that standalone iOS delivers
   `visibilitychange`/`pageshow` on unlock. The user deferred this once with
   reason. **Raise it again before D4.2 starts, not after** — that is the point
   where deferring stops being free. It needs a deploy or a LAN dev server rather
   than more code.
3. **`contralateral` and `ipsilateral` (379 exercises) get a single row.** A
   considered reading of `DATA_MODEL.md`, not a verified product decision. One
   line in `sidesFor` if the answer is that they should split. _Owner:_ user.
4. **`substitute_exercise` will silently break the rest timer AND the row variant
   if it re-mints `plannedExerciseId`.** `plannedExerciseFor` matches on
   `plannedExerciseId` first and falls back to `exerciseId`; a substitution
   changes the exercise while keeping the plan row. If D4.3's applier or
   projection nulls that link, both matches fail — the rest quietly drops to the
   profile default, group membership vanishes so the superset rule stops
   applying, AND `targetAssistedLoadKg` is lost so an assisted row silently
   becomes a bodyweight one. No test fails, no error shows. **Pin it in D4.3**
   with a test that a substituted exercise still serves its plan row's
   `restSeconds`, its group's rule, and its assisted target.
5. **A substitution changes modality, and only NEW rows respect it.**
   `materializeSession` runs once at start, so a session already under way keeps
   the row count laterality gave it. Substituting a bilateral exercise for a
   unilateral one mid-session leaves single rows that the new variant will render
   with the wrong side semantics. Decide in D4.3 whether substitution re-splits.
6. **A session started before `2efa971` keeps single rows for unilateral
   exercises**, and a snapshot cached before `d634b54` reads `laterality: null`
   and materializes bilaterally. Both self-heal on the next snapshot refresh and
   the next session; neither is corruption. Worth knowing before reading a stale
   device as a bug.
7. **The sticky bar is about to have two claimants.** `RestTimer` hardcodes
   `sticky top-0 z-10` and is wired straight into `workout-screen.tsx`. Work and
   rest are mutually exclusive modes of one bar; D4.2 should promote a single
   timer-bar owner with the rest/work decision inside it rather than stacking a
   second sticky section. Note the precedence question: while a timed set is
   running, the previous set's rest anchor can still be live.
8. **D4.2's work timer needs a "set started" instant** — see decision 9 for the
   recommendation and why it is cheap now and expensive later.
9. **A future settings screen must mirror the snapshot schema's bounds on
   `restTimerDefaultSeconds`** (positive, ≤ 3600). The column is an unconstrained
   `integer`, and a value outside those bounds would fail the snapshot parse and
   read back as "no cached workout" — offline, that is an empty logger.
10. **`.claude/` is untracked and undecided.** It may hold settings worth
    committing for the project rather than ignoring. _Owner:_ user, low stakes,
    third handoff asking.
11. **The partial-drain staleness window**, accepted and pinned by test.
12. **Route-level rate-limit wiring is untested for every route in the repo.**
13. **No test drives sign-out end to end**, and sign-out must clear
    `cyclefit_user`. Worth an e2e in D5.
14. **The table-wide reclaim can double-send across two runtimes.** Accepted and
    documented in `OFFLINE_SYNC.md` §6. Do not "fix" without reading why both
    alternatives strand work.
15. **Semantic search 503s by default** (`ENABLE_EMBEDDINGS` false for e2e).
16. **`scripts/backup.sh` is production-only** and fails against the dev stack.
    Unclaimed, now raised across eleven handoffs.
17. **The licensed workbook is tracked in git** — accepted, documented in
    `docs/DATA_SOURCES.md`. Making the repo public would breach the licence.
18. **A failed check-in is reachable from the logger only.** _Owner:_ D5.

## Exact next actions

1. **First safe step:** verify this document against the repo — `git log
--oneline -6` should show `5b41202` under one docs commit, the tree clean apart
   from `.claude/`, and `git rev-list --left-right --count origin/main...main` →
   `0 5`. Then read
   `src/lib/workouts/modality.ts` in full; it is short and it is the contract the
   rest of D4 sits on.
2. **Ask the user whether to push the five commits** (risk 1).
3. Bring up infrastructure if stopped: OrbStack, then
   `docker compose -f docker-compose.dev.yml up -d`. Confirm reference data:
   `docker exec cyclefit-dev-postgres psql -U cyclefit -d cyclefit -tAc "select count(*) from exercises"`
   → expect 3240.
4. Baseline before changing anything: `pnpm verify` (expect exit 0, 44 files,
   518 tests).
5. **Raise the hardware smoke test before writing the work timer** (risk 2). The
   user deferred it once on reasoning that no longer holds at D4.2.
6. **Decide the work timer's start instant before the UI exists** (decision 9,
   risk 8). Component state is the recommendation; the retrofit is the expensive
   ordering.
7. **Supersets:** the rest timer already honours groups — `restSecondsFor`
   returns 0 between partners and the group's rest after the last. What is
   missing is UI only: grouping the cards, A1/A2 labels, rounds, and the cue to
   move to the next partner. `snapshotExerciseGroup` carries `kind`, `label`,
   `rounds`, `restSecondsAfter`, `position`; `snapshotPlannedExercise` carries
   `groupId` and `groupPosition`. Do not bolt the "go to A2 now" cue onto the
   timer (D3 decision 1).
8. **Promote one sticky timer-bar owner** with the rest/work decision inside it
   (risk 7).
9. Keep `pnpm verify` green throughout, and run `pnpm format` before the gate.
10. When splitting commits, stage with explicit paths, check
    `git diff --cached --name-only` before committing, and verify each in
    isolation with `git stash --keep-index --include-untracked`.

## Source pointers

- Plan index: `plans/260824-1805-cyclefit-whole-app-implementation/plan.md`
- Phase file: `plans/260824-1805-cyclefit-whole-app-implementation/phase-03-workout-logger-with-offline-sync.md`
- Slice D plan: `plans/reports/cook-260829-1408-phase-03-slice-d-plan.md`
- D2 plan and outcome: `plans/reports/cook-260829-1456-phase-03-slice-d2-plan.md`
- D3 plan and outcome: `plans/reports/cook-260829-1549-phase-03-slice-d3-plan.md`
- Superseded handoff (its D3 rationale is still live):
  `plans/handoffs/phase-03-slice-d4-modalities-and-supersets-20260829-1620.md`
- Modality authority: `docs/PRODUCT_SPEC.md` §9 and §13 "Modality UIs";
  `docs/DATA_MODEL.md` lines 89 and 207-215 (the unilateral and assisted
  conventions, and the wide-nullable `set_logs` rationale)
- Offline contract: `docs/OFFLINE_SYNC.md` (§2 snapshot keys AND the rule about
  adding fields, §4 write path, §6 drain and halting, §8 status, §11 the escape
  hatch)
- Timers and Wake Lock: `docs/PWA.md` §3; `docs/PRODUCT_SPEC.md` §13
- Row variants and sides: `src/lib/workouts/modality.ts`
- Prefill: `src/lib/workouts/set-entry.ts`
- Timer: `src/lib/workouts/rest-timer.ts`,
  `src/features/workouts/rest-timer.tsx`, `src/features/workouts/use-wake-lock.ts`
- Read path: `src/lib/workouts/active-session.ts`,
  `src/features/workouts/use-active-session.ts`
- Write path: `src/features/workouts/set-operations.ts`
- Plan-row lookup shared by logger and timer:
  `src/lib/workouts/planned-exercise.ts`
- Operation contract: `src/lib/workouts/operations.ts`; appliers in
  `src/server/repositories/sessions.ts`
