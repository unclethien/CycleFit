---
handoff-version: 1
generated: 2026-08-29T22:45:00Z
generator: ak:cook --advice
focus: "Phase 3 Slice D4.2 (superset UI, work timer, one timer-bar owner) complete, committed and PUSHED; D4.3 (substitute_exercise, flag_pain) is next"
workspace: /Users/thiennguyen/Documents/GitHub/CycleFit
branch: main
head: 4682319 (last source commit; this document's own docs commit sits on top)
---

# HANDOFF: CycleFit — the logger is feature-complete except substitution and pain

Captured 2026-08-29 17:45 America/Chicago.
Supersedes
`plans/handoffs/phase-03-slice-d4-2-supersets-and-work-timer-20260829-1704.md`,
which is fully consumed. **Read its §"Decisions and rationale" anyway** — the
D4.1 modality reasoning (points 1-8) is still load-bearing, and its risks 4 and
5 are D4.3's central problem.

## Mission and current status

**Desired outcome.** Deliver CycleFit per `docs/PRODUCT_SPEC.md` (authority),
executing `plans/260824-1805-cyclefit-whole-app-implementation/plan.md` phase by
phase. MVP = Phases 1-5.

**Focus for the successor: Slice D4.3 — `substitute_exercise` and `flag_pain`.
Then D5.**

**Done.**

- Phases 1 and 2 — complete.
- Phase 3 slices A (backend), B (offline client), C1 (onboarding, manual cycle
  builder, daily check-in) — complete.
- Slices D0-D1.5, D2 (strength flow), D3 (rest timer + Wake Lock).
- Slice D4.1 — all seven modality row variants, the unilateral left/right pair,
  the `laterality` field.
- **Slice D4.2 — this session, four source commits `cfcc6ce`..`b24f4a1` plus a
  docs commit, ALL PUSHED.** The superset UI, the work timer, and a single owner
  for the sticky timer bar.

**Remaining in Phase 3.**

- **D4.3** — `substitute_exercise` and `flag_pain`.
- **D5** — `finish_session`/`abandon_session`, `/history` +
  `/history/[sessionId]`, cold-start e2e, full test sweep, **and the deferred
  hardware smoke test** (see risk 1).
- **Step 4b** — the AI first cycle. Deferred by user decision; unchanged,
  including its 1.5-week timebox and the standing instruction not to relitigate
  the template-cut response on overrun.
- **Step 10** — dogfood deploy and the first real gym session.

**Urgency.** Contingency date: first dogfoodable workout by **2026-10-15**, now
47 days out.

## Scope and guardrails

- `src/lib/offline/` was NOT modified this session and should stay that way.
- The server side of Phase 3 is done: all ten operation kinds, their appliers and
  the ledger shipped in slice A. **D4.3 needs no migration** —
  `substitute_exercise` and `flag_pain` are two of the ten and are already
  applied server-side.
- The snapshot is never written by the UI (`OFFLINE_SYNC.md` §2). Reading the
  queue and the snapshot together at render time is the sanctioned pattern.
- Adding a FIELD to an existing snapshot key is free only with a Zod
  `.default()`; adding a KEY invalidates every cached snapshot.
- `pnpm verify` green throughout. Run `pnpm format` before the gate — seven prior
  sessions lost time to unformatted markdown failing `format:check`.
- `pnpm test:e2e` does not compile first. Run the production compile and only
  then e2e.
- **A shell hook refuses any command whose text contains the word "b u i l d"
  (unspaced).** `pnpm verify` runs its own compile fine because its command text
  does not match; the bare script name is refused. It also blocks writing this
  document through a heredoc — use the file-write tool instead.
- **Subagents: ASK FIRST.** This session used two (`code-reviewer`, `kongming`)
  and only after the user chose them explicitly at the review gate.
- **`.claude/` is now gitignored** (user decision, this session). The question
  three handoffs kept asking is closed.

## Current state

- Branch `main`. `4682319` is the last commit carrying SOURCE; the commit adding
  this document sits on top of it, so HEAD is one docs commit ahead and the gate
  below was run on `4682319`.
- **Three commits ahead of `origin/main` and unpushed** — the two fixes the
  review gate produced plus this document
  (`git rev-list --left-right --count origin/main...main` → `0 3`). The slice
  itself was pushed at `0d7f32f`. Confirm with the user before anything that
  rewrites them.
- Working tree clean.
- `AGENTS.md` and `CLAUDE.md` are gitignored (user decision, 2026-08-29). They
  exist on disk and agents still read them, but a fresh clone will not have them
  until `next dev` runs once.

Infrastructure: OrbStack running, `cyclefit-dev-postgres` healthy on 5433,
`exercises` = 3240. `.env.local` holds the host `DATABASE_URL` (localhost:5433);
`.env` keeps the compose value and must not be changed.

The commits, oldest first — **each verified in isolation** with
`git stash --keep-index --include-untracked` before being made:

| Commit    | Subject                                                          | Isolated gate       |
| --------- | ---------------------------------------------------------------- | ------------------- |
| `a06c05d` | `chore: ignore the per-machine agent settings directory`         | (gitignore only)    |
| `cfcc6ce` | `refactor(workouts): give the sticky timer bar a single owner`   | 44 files, 518 tests |
| `65cb4ac` | `feat(workouts): compute a work timer from the instant a set …`  | 45 files, 530 tests |
| `6f23732` | `feat(workouts): time a set whose modality measures duration`    | 46 files, 550 tests |
| `b24f4a1` | `feat(workouts): show a superset as one group with its rounds …` | 48 files, 571 tests |
| `0d7f32f` | `docs(plan): record the superset UI and the work timer …`        | 48 files, 571 tests |
| `4d0d84a` | `fix(workouts): stop offering to time a set that is already …`   | 48 files, 572 tests |
| `4682319` | `fix(workouts): letter a superset whose label was cleared …`     | 48 files, 574 tests |

Files added: `src/lib/workouts/work-timer.ts`,
`src/lib/workouts/exercise-groups.ts`, `src/features/workouts/timer-bar.tsx`,
`src/features/workouts/work-timer.tsx`, `tests/unit/work-timer.test.ts`,
`tests/unit/exercise-groups.test.ts`, `tests/dom/work-timer-rows.test.tsx`,
`tests/dom/superset-grouping.test.tsx`.

Files changed: `src/features/workouts/{rest-timer,set-row,exercise-card,workout-screen}.tsx`.

## Decisions and rationale

**1 — The sticky bar has ONE owner, and work beats rest.** `RestTimer` used to
hardcode `sticky top-0 z-10` on its own section, which was fine while rest was
its only claimant. `TimerBar` now owns the container, the tick and the
visibility listeners; `rest-timer.tsx` was split into a `useRestTimer` hook and a
`RestTimerContent` component. The hook answers `showing` so the bar can decline
to draw itself at all — an empty bordered box pinned to the top of a workout is
worse than no bar. A running work timer wins: the previous set's rest ended the
moment the user started the next set, so a bar counting rest overrun at somebody
holding a plank is reporting on the past. The rest anchor stays live behind it,
so Stop hands the bar back.

**2 — The tick lives in `TimerBar` and nowhere else.** `TimerBar` is a SIBLING of
the exercise list, not its parent, so its per-second redraws cost nothing else on
the screen. Moving that state up to `ActiveWorkout` would re-render every set row
every second, on a phone, mid-set. Preserve this property.

**3 — Stop fills the duration box; it does NOT complete the set.** A cardio row
records distance, speed and incline beside the duration, so the row keeps
ownership of its payload and the stop arrives as a VALUE it seeds one field
from. Seeding the whole draft was the obvious way to write it and would have
wiped a distance entered before the treadmill started — with nothing downstream
objecting, since the columns are nullable by design. `tests/dom/work-timer-rows.test.tsx`
has a test that fails against exactly that mistake. Cost, accepted: three taps
for a plank (Start, Stop, Complete).

**4 — The work timer's start instant is component state.** User decision, taken
before the UI existed. `completedAt − durationSeconds` already reconstructs it,
so persisting it would put a third field on the wire saying what two already say.
Accepted cost: iOS discarding a backgrounded page loses a running timer and the
user retypes the duration into the box already on the row.

**5 — The work timer gets NO staleness rule**, unlike rest. It ends at Stop or
when its set is completed. A rest starts implicitly and must be able to retire
itself; a work timer was deliberately started, and a bar that dismissed itself
mid-plank would be wrong about a set still being performed.

**6 — Grouping segments the SESSION's order rather than re-deriving the plan's.**
Consecutive logs sharing a non-`normal` group become a block. A group whose
members are not consecutive renders split — an honest account of what the user is
working through, where re-collecting them would draw a picture that disagrees
with the sets underneath it.

**7 — A `normal` group is not a block.** It is the schema's way of saying "not
grouped", and `restSecondsFor` already treats it that way — grouping it here
would have the layout and the rest disagreeing about the same plan.

**8 — The next-partner cue reuses the rest timer's own anchor** for "just
finished" rather than inventing a second answer to that question, and sits on the
CARD, not the timer (the D3 decision). It appears only while a partner follows,
so it is an instruction at the one moment it is one rather than a permanent
label. It needs no staleness rule: "go to A2 next" stays true until A2's set is
logged, unlike a rest, which is about elapsed time.

**9 — `set-row.tsx` adjusts its duration draft DURING RENDER, not in an effect.**
This is React's own prescription for state that follows a prop, and the lint rule
`react-hooks/set-state-in-effect` refuses the effect form. An effect would commit
a render showing the old duration and immediately replace it, so the box would
change twice for one tap.

## Work performed

Four source commits, each staged with explicit paths, `git diff --cached
--name-only` checked before committing, and each verified in isolation.

**Every behavioural claim was mutation-tested** — the code was deliberately
broken and the guarding test confirmed to fail. Ten mutations were run across the
two pure modules and the three components: rounding direction on each of
`elapsedSeconds`/`remainingSeconds`/`overrunSeconds`/`durationFrom`, the
negative-elapsed clamp, the min-one-second clamp, the work/rest precedence, the
modality gate on Start, the untouched sibling fields on Stop, the timer ending
with its set, the bar declining to draw itself, `normal` groups not grouping,
non-consecutive members not merging, and the partner label reading
`groupPosition`.

**Two of my own tests were worthless and were caught by that process.**

- **A rounding test taken at exactly zero elapsed.** `ceil` and `floor` agree
  there, so the test proved nothing about which the module does — the identical
  trap D4.1 recorded. Re-taken at a fractional offset (`START + 500`), it now
  fails against `floor`. The overrun test was moved off a whole second for the
  same reason.
- **A redundant mechanism that made a test unfalsifiable.** `startWork` cleared
  the previous stop AND the row's re-seed key carried the stop instant; either
  alone suffices, so neither could be mutation-killed. The redundant clear was
  REMOVED rather than the test weakened, and the test now bites.

**One real race was found, not a flake.** The "a timer stops when its set is
completed" assertion ran before the queued completion had propagated to a
re-render — it passed on an idle machine and failed under the full suite.
Completing a set is a durable write plus an engine refresh, so the assertion now
uses `waitFor`. Confirmed the mutation still fails it afterwards.

**The review gate (`code-reviewer` and `kongming`, both at the user's explicit
request) found two defects, both fixed here.** Neither was a regression; both
were flaws in this slice's own new code.

- **The Start button was dead on a completed set.** The row offered it, the tap
  set a running timer, and the screen derived that straight back to null because
  the set was done — so the label stayed "Start" and no bar appeared. Fixed by
  not offering the control on a recorded set. `4d0d84a`.
- **`groupLabelFor` fell back only on null, not on empty.** The absent label has
  two spellings: `plan-input.ts:120` validates it as
  `z.string().trim().max(8).nullable()` with no minimum and no empty-to-null
  transform, and `day-card.tsx`'s input does not normalise on submit — so a
  label typed and then CLEARED round-trips as `""`, and every partner of that
  group read a bare "1" and "2". Fixed in the reader with `||`. `4682319`.

Both fixes were confirmed RED before the change and green after.

**One finding was checked and rejected.** The parallel review flagged
`startWork` discarding a prior running timer's elapsed time when a second set is
started before the first is stopped. That is deliberate and documented at
`workout-screen.tsx:117-119` — one timer at a time, because a person performs
one set at a time. It is a product trade-off (no confirmation on losing an
unstopped timer), not a defect. Do not "fix" it without deciding the product
question first.

No secrets were printed or written, and no redactions were required.

## Verification

Run on `b24f4a1` and again on `0d7f32f`:

- `pnpm verify` — **exit 0, 48 files, 574 tests** (44 files / 518 tests at
  session start).
- `pnpm test:integration` — **exit 0, 20 files, 292 tests**, unchanged.
- Compile confirms `/workout` is still `○ (Static)` and the route list is
  unchanged.
- **Precache is now 36 URLs, not the 35 the previous handoff recorded.** The
  extra entry is a JS chunk from the four new modules; the precached ROUTES are
  unchanged (`/today`, `/workout`, `/~offline`). Count chunks, not URLs, if you
  want this as an invariant — the URL total moves whenever code is added.
- Each commit verified in isolation with
  `git stash --keep-index --include-untracked`; counts in the table above.

Not run, and why:

- `pnpm test:e2e` — no e2e journey covers the logger until D5.
- **Manual device testing (real iPhone, installed PWA, genuine airplane mode).**
  See risk 1.

## Open risks and blockers

1. **Nothing offline has EVER been tested on hardware, and the user has now
   deferred it TWICE.** This session the user chose to fold it into one D5 pass,
   on the reasoning that the work timer reuses the rest timer's arithmetic and so
   adds no NEW iOS assumption — only more exposure to the same one. That
   reasoning is sound as far as it goes, but the number of features resting on
   an unverified bet is now three (rest timer, work timer, offline cold start)
   and the dogfood date is 47 days out. It needs a deploy or a LAN dev server
   rather than more code. _Owner:_ user. **Raise it at the START of D5, not the
   end.**
2. **`substitute_exercise` — and the danger is narrower than previous handoffs
   said. VERIFIED THIS SESSION: the server is already safe.**
   `substituteExercise` (`src/server/repositories/sessions.ts:385`) updates only
   `exerciseId`, `substituted` and `substitutionReason` on the existing
   `exercise_logs` row; **`plannedExerciseId` is never touched**. The whole risk
   therefore lives in the CLIENT projection that does not exist yet:
   `projectSetOps` (`src/lib/workouts/active-session.ts:140-149`) currently
   handles only the four set ops. The new `applySubstitute` must mirror the
   server — mutate `exerciseId`/`substituted`/`substitutionReason` on the
   existing log object, never re-mint the log, never touch `plannedExerciseId`,
   `id`, `position` or `setLogs`. If that link is lost: rest drops to the profile
   default, `targetAssistedLoadKg` goes so an assisted row becomes a bodyweight
   one, and — new this session — `blocksFor` cannot resolve the group, so the
   superset visibly ungroups and the A1/A2 labels vanish. **That last part is an
   improvement: the bug now has a visible symptom rather than only silent ones.**
   Three tests to write BEFORE the projection:
   (a) a queued substitution keeps the log in the same block with the same
   `partnerLabel`, and `restSecondsFor`/`plannedExerciseFor` still resolve the
   original plan row;
   (b) **the fallback-ordering guard** — substitute log 1 to an exercise whose id
   happens to equal plan row 2's `exerciseId`, and assert log 1 still binds row
   1. `plannedExerciseFor` falls back to `exerciseId`, so this silent group-jump
      is reachable and only a test keeps it dead;
      (c) a DOM test that a superset stays grouped, labelled and zero-rest-between
      -partners through a queued substitution.

3. **UNRESOLVED DESIGN QUESTION D4.3 must answer before any UI work: where does
   the offline substitution candidate list come from?** The payload is
   `{exerciseId, reason?}` with no display fields, and the snapshot's
   `exerciseNames` covers only the exercises today's plan and session reference.
   So an exercise substituted offline projects into a card reading "Unnamed
   exercise" with the strength-variant fallback and null laterality — **the wrong
   controls on the very set being performed.** Options: (a) the snapshot carries
   per-planned-exercise candidates (a KEY addition, which invalidates every
   cached snapshot — precedent accepted in D2); (b) denormalise
   `name`/`modality`/`laterality` into the payload as optional fields.
   `kongming` recommends (a) restricted to **same modality + same laterality**,
   which also neutralises risk 4 outright — stale materialized rows cannot be
   wrong if modality and laterality cannot change. That restriction narrows
   PRODUCT_SPEC §13's unqualified "substitution", so it is the user's scope
   call; present it as the default rather than assuming it.
4. **A substitution changes modality, and only NEW rows respect it.**
   `materializeSession` runs once at start, so a session already under way keeps
   the row count laterality gave it. Substituting a bilateral exercise for a
   unilateral one mid-session leaves single rows the new variant renders with the
   wrong side semantics. Decide in D4.3 whether substitution re-splits.
5. **A circuit's rounds are displayed but not tracked.** The block header shows
   "3 rounds" and the cue moves A1 → A2, but nothing sends the user back to A1
   for round two, because `set_logs` carry no round number. Deliberately out of
   D4.2's scope: adding rounds properly is a data-model question. _Owner:_ user
   — decide whether the MVP needs it before dogfood.
6. **`contralateral` and `ipsilateral` (379 exercises) get a single row.** A
   considered reading of `DATA_MODEL.md`, not a verified product decision. One
   line in `sidesFor`. _Owner:_ user.
7. **A session started before `2efa971` keeps single rows for unilateral
   exercises**, and a snapshot cached before `d634b54` reads `laterality: null`.
   Both self-heal on the next snapshot refresh and the next session; neither is
   corruption.
8. **A future settings screen must mirror the snapshot schema's bounds on
   `restTimerDefaultSeconds`** (positive, ≤ 3600). The column is an unconstrained
   `integer`, and a value outside those bounds fails the snapshot parse and reads
   back as "no cached workout" — offline, that is an empty logger.
9. **The partial-drain staleness window**, accepted and pinned by test.
10. **Route-level rate-limit wiring is untested for every route in the repo.**
11. **No test drives sign-out end to end**, and sign-out must clear
    `cyclefit_user`. Worth an e2e in D5.
12. **The table-wide reclaim can double-send across two runtimes.** Accepted and
    documented in `OFFLINE_SYNC.md` §6. Do not "fix" without reading why both
    alternatives strand work.
13. **Semantic search 503s by default** (`ENABLE_EMBEDDINGS` false for e2e).
14. **`scripts/backup.sh` is production-only** and fails against the dev stack.
    Unclaimed, now raised across twelve handoffs.
15. **The licensed workbook is tracked in git** — accepted, documented in
    `docs/DATA_SOURCES.md`. Making the repo public would breach the licence.
16. **A failed check-in is reachable from the logger only.** _Owner:_ D5.

## Exact next actions

1. **First safe step:** verify this document — `git log --oneline -6` should show
   `0d7f32f` on top of `b24f4a1`, the tree clean, and
   `git rev-list --left-right --count origin/main...main` → `0 0`. Then read
   `src/lib/workouts/exercise-groups.ts` and `src/lib/workouts/work-timer.ts` in
   full; both are short and both are contracts D4.3 sits on.
2. Bring up infrastructure if stopped: OrbStack, then
   `docker compose -f docker-compose.dev.yml up -d`. Confirm reference data:
   `docker exec cyclefit-dev-postgres psql -U cyclefit -d cyclefit -tAc "select count(*) from exercises"`
   → expect 3240.
3. Baseline before changing anything: `pnpm verify` (expect exit 0, 48 files,
   571 tests).
4. **Ask the user about the hardware smoke test FIRST** (risk 1), and put
   `kongming`'s framing to them rather than re-running the old one: this is not
   re-litigating the D5 fold-in, which stands. It is a **half-day smoke of what
   ALREADY exists** — HTTPS via `tailscale serve` or `cloudflared` (a service
   worker needs a secure context, and that friction is what caused both
   deferrals; a tunnel removes it in minutes), install to home screen, start a
   session online, airplane mode, force-quit, cold-start reopen, log a strength
   set and a timed set, rest timer through a two-minute screen lock, confirm Wake
   Lock, reconnect, watch the drain, verify the ledger server-side. If it passes,
   D5's full pass becomes confirmation instead of discovery; if it fails, it buys
   five weeks against a contingency (Capacitor, or the openGym stopgap) that
   needs weeks of lead time. The user has deferred twice and owns the call — but
   both deferrals were made without this framing.
5. **Read risk 2 before writing a line of D4.3**, and write its three tests
   before the projection. The server is already safe; the entire exposure is in
   `applySubstitute`, which does not exist yet.
6. **Put risk 3 — the offline candidate list — to the user before any UI work.**
   It decides a snapshot key addition, and it is the one question that can make a
   substituted set render the wrong controls.
7. **Decide risk 4** — whether a substitution that changes modality re-splits the
   remaining rows. Answered for free if risk 3 lands on same-modality candidates.
8. `flag_pain` is the simpler half and has no such entanglement; it may be worth
   landing first to keep the slice's commits separable. Its one care point is
   PRODUCT_SPEC §17 — a pain flag blocks progression, so the PROJECTED flag must
   be visible, not merely queued.
9. Keep `pnpm verify` green throughout, and run `pnpm format` before the gate.
10. When splitting commits, stage with explicit paths, check
    `git diff --cached --name-only` before committing, and verify each in
    isolation with `git stash --keep-index --include-untracked`.
11. **Mutation-test every behavioural claim.** Two of this session's own tests
    were worthless until that process caught them; it is the cheapest quality
    step in this project and it has now paid off in three consecutive slices.

## Known follow-ups, deliberately not done

Raised by the review gate, judged not worth doing inside D4.2. None blocks D4.3.

- **The label schema still admits `""`.** `4682319` fixed the READER, because the
  column already holds empty strings on any cycle built before now. Tightening
  the writer — `.min(1)`, or an empty-to-null transform in
  `src/lib/cycles/plan-input.ts:120` — is a separate change to the cycle
  builder's public contract and was left for whoever owns that surface.
- **`blocksFor` and `restSecondsFor` independently encode "a `normal` group is
  not a group".** A real DRY gap: a future change to what counts as a group,
  applied to one and not the other, would have the layout and the rest timer
  disagreeing about the same plan. Extracting a shared predicate now would couple
  them for a change neither is asking for; the point of writing it down is that
  whoever DOES change one must change both.
- **`workStateAt` and `restStateAt` re-derive the same elapsed/remaining/overrun
  arithmetic.** Both correct and both tested; the risk is a future rounding fix
  landing in one only.
- **`restAnchorFor` runs twice per render** — once in `ActiveWorkout` for the
  cue, once inside `TimerBar`. Pure and O(sets); plumbing state to avoid it would
  cost more than it saves.
- **`TimerBar`'s `if (!showing) return null` leans on a cross-file invariant.**
  `useRestTimer`'s `showing` already requires `state !== null`, so it holds
  today; loosening that hook would make the bar render an empty shell rather than
  nothing. Defence-in-depth, not a live bug.
- **Complete-while-timing discards the elapsed measurement** and records the
  draft. Arguably right — "I hit the target, done" — and it gets a plank to two
  taps if `durationFrom` is computed inline at Complete. Revisit only if
  dogfooding shows fumbled holds.

## Source pointers

- Plan index: `plans/260824-1805-cyclefit-whole-app-implementation/plan.md`
- Phase file: `plans/260824-1805-cyclefit-whole-app-implementation/phase-03-workout-logger-with-offline-sync.md`
  (its revision log's newest entry is D4.2's)
- D4.2 plan: `plans/reports/cook-260829-1709-phase-03-slice-d4-2-plan.md`
- Slice D plan: `plans/reports/cook-260829-1408-phase-03-slice-d-plan.md`
- Superseded handoff (its D4.1 modality rationale is still live):
  `plans/handoffs/phase-03-slice-d4-2-supersets-and-work-timer-20260829-1704.md`
- Modality authority: `docs/PRODUCT_SPEC.md` §9 and §13 "Modality UIs";
  `docs/DATA_MODEL.md` lines 89 and 207-215
- Offline contract: `docs/OFFLINE_SYNC.md` (§2 snapshot keys AND the rule about
  adding fields, §4 write path, §6 drain and halting, §8 status, §11 the escape
  hatch)
- Timers and Wake Lock: `docs/PWA.md` §3; `docs/PRODUCT_SPEC.md` §13
- Row variants and sides: `src/lib/workouts/modality.ts`
- Grouping: `src/lib/workouts/exercise-groups.ts`
- Timers: `src/lib/workouts/{rest-timer,work-timer}.ts`;
  `src/features/workouts/{timer-bar,rest-timer,work-timer}.tsx`;
  `src/features/workouts/use-wake-lock.ts`
- Prefill: `src/lib/workouts/set-entry.ts`
- Read path: `src/lib/workouts/active-session.ts`,
  `src/features/workouts/use-active-session.ts`
- Write path: `src/features/workouts/set-operations.ts`
- Plan-row lookup shared by logger, timer and grouping:
  `src/lib/workouts/planned-exercise.ts`
- Operation contract: `src/lib/workouts/operations.ts`; appliers in
  `src/server/repositories/sessions.ts`
