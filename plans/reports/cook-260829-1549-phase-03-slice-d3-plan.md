# Phase 3 Slice D3 — the rest timer and Wake Lock

Planned 2026-08-29, from `plans/handoffs/phase-03-slice-d3-timers-and-wake-lock-20260829-1546.md`.
Baseline: HEAD `dd9b25b`, `pnpm verify` exit 0.

## Desired outcome

A rest timer that is still right after a three-minute screen lock, and a Wake
Lock that makes that lock happen less often. Neither may ever stand between the
user and logging a set.

## Constraints

- No server change and no migration. Slice A closed all ten operation kinds and
  D3 introduces no eleventh.
- `src/lib/offline/` is not modified. The logger is its consumer.
- The snapshot is never written by the UI (`OFFLINE_SYNC.md` §2).
- New `preferences` fields carry Zod `.default()`, never `required` — a required
  field would make every snapshot cached by the current build read back as "no
  cached workout" (risk 4 in the handoff). That cost was paid once already.
- The tick lives in a leaf. `useActiveSession` re-runs `resolveActiveSession` on
  every render and every `SetRow` re-derives its prefill, so a 1 Hz tick held at
  screen level would re-render every row of the workout every second.

## Non-goals

- The work timer for timed exercises, which needs D4's timed modality row.
- The superset UI — grouping, A1/A2 labels, rounds, and the "go to A2 now" cue.
  The superset REST SEMANTICS are in scope after all; see the outcome below for
  why they could not wait for D4.
- A durable preferences settings screen. See decision 3.

## Acceptance criteria

1. Rest remaining is derived from `max(completedAt)` over the projected session
   and from nothing else — no decrementing counter anywhere in the tree.
2. It survives a refresh mid-rest, because its anchor is projected from the
   queue rather than held in component state.
3. It recomputes on `visibilitychange`, `pageshow` and `focus`, and is within
   two seconds of true after three minutes with no tick delivered.
4. A planned exercise's `restSeconds` overrides the profile default, and a
   superset rests only after the last exercise of its group.
5. Adjust, skip and restart are all present (`PRODUCT_SPEC` §13).
6. Wake Lock is feature-detected, re-acquired when the page becomes visible
   again, and every rejection is cosmetic.
7. `pnpm verify` exit 0, with the new behavior covered by tests.

## Decisions

**1. The snapshot's `preferences` key gains `restTimerDefaultSeconds` and
`wakeLockEnabled`, both with `.default()`.** Prescribed by the handoff and by
the phase file's Revision Log. Landed first, since it is independent of
everything below. `findProfileSnapshotSettings` now reads the two columns that
have existed since the schema was written and that no code had ever read.

**2. The timer anchors on the most recent completed set in the whole session,
not per exercise.** A person rests from the set they just finished, whichever
exercise it belonged to; a per-exercise timer would keep counting on a card the
user has already left. The rest length comes from the planned exercise that owns
the anchor set, so the override still follows the exercise. Two behaviors fall
out of this for free and were checked against the appliers rather than assumed:
`editSet` never sends `completedAt` (`set-operations.ts`), so correcting a
logged set does not restart the rest; and `remove_set` drops the row, so the
anchor falls back to the set before it.

**3. Adjust, skip and restart are component-local, and the Wake Lock toggle is
session-local.** Both would otherwise need durable state, and there are only
three places to put it: the profile (an online write, and this app exists for a
basement with no signal), an eleventh operation kind (server work the handoff
rules out), or localStorage (profile state maintained by code other than the
profile's — the drift argument that already ruled localStorage out for identity
in `OFFLINE_SYNC.md` §2). The fallback when the state is lost is the true
remaining rest computed from the anchor, which is the correct answer anyway.
`preferences.wakeLockEnabled` is the default and the toggle is this workout's
override — derived per render rather than seeded into state, since the snapshot
is an asynchronous read and a seed would capture the fallback. The phase file's own logger checklist says "Wake Lock toggle", so this
is the shape the phase asked for. Durable preference editing belongs to a
settings screen that will own the unit system, the effort scale and the rest
default together, and does not exist yet.

## Files

- Change: `src/lib/workouts/snapshot.ts`, `src/server/repositories/profile.ts`,
  `src/server/services/workout-snapshot.ts` (done).
- Create: `src/lib/workouts/rest-timer.ts` — pure anchor, duration and
  remaining math.
- Create: `src/lib/workouts/planned-exercise.ts` — `plannedExerciseFor`,
  extracted from `workout-screen.tsx` so the timer and the logger cannot
  disagree about which plan row an exercise came from.
- Create: `src/features/workouts/rest-timer.tsx` — the leaf that ticks.
- Create: `src/features/workouts/use-wake-lock.ts`.
- Change: `src/features/workouts/workout-screen.tsx` — render both.
- Tests: `tests/unit/rest-timer.test.ts`, `tests/dom/rest-timer.test.tsx`,
  plus the fixture and expectation updates already made.

## Risks

- The ±2 s criterion is ultimately an iPhone measurement. The jsdom proxy
  advances the clock without delivering ticks, which is the mechanism the
  criterion is really about, but hardware verification stays open (handoff
  risk 1).
- A leaf that ticks is still a leaf inside a tree that re-renders for other
  reasons; the interval must terminate on its own, or the screen ticks forever
  after the last set of the workout. (It terminates on staleness — stopping it
  at zero instead was tried and was wrong; see the outcome.)

## Outcome

Landed. `pnpm verify` exit 0 (42 files, **481 tests**, from 436 at slice start);
`pnpm test:integration` exit 0 (20 files, **292 tests**, from 291). `/workout`
still `○ (Static)`, precache still 35 URLs, route list unchanged.

### What the reviews changed

Two subagents, both authorised by the invocation's `--advice` flag: an advisory
pass before implementation and a code review after, plus a go/no-go. Every
finding was verified in the code before being acted on.

**Accepted and acted on.**

1. **Supersets are reachable today** — verified at `day-card.tsx` and
   `cycle-editor.ts` before acting. Scope of the slice grew by one pure function
   and seven tests. See the phase file's Revision Log.
2. **The tick stopped at zero**, freezing the overrun at `+0:00` and preventing
   the bar from ever retiring itself while the screen stayed awake. Found
   independently by both reviewers. Fixed; the regression test was confirmed to
   fail against the old behavior before being kept.
3. **Two concurrent Wake Lock requests orphaned a sentinel.** A bfcache restore
   fires `pageshow` and `visibilitychange` together and both passed the
   pre-`await` guard, so the user's own "Screen may sleep" would have released
   only the lock the hook remembered. Fixed with a post-`await` re-check;
   likewise confirmed to fail first.
4. **No state seeding for the Wake Lock setting.** The snapshot is an async read,
   so a `useState` initialised from it would capture the fallback and request a
   lock the user's profile had disabled. Derived per render, with a test.
5. **`aria-live` moved off the ticking number** onto the label, which changes
   twice per rest. On the whole section it would have made VoiceOver read a new
   number every second.
6. **An over-trimmed rest no longer vanishes.** Staleness is measured against the
   longer of the served and planned rest, so repeated −15 s cannot retire the bar
   along with the +15 s that would undo it.

**Declined, with reasons.**

- _Filter anchors on `completedAt` alone._ Kept the AND of `completed` and
  `completedAt`: an instant on a set that was never completed is not a rest
  anyone is owed, and the `NaN` case the advice was guarding is covered by an
  explicit `Date.parse` check. The adviser conceded on review.
- _Render nothing once remaining hits zero._ Kept "Rest over" plus the overrun.
  The moment a rest ends is the cue to start the next set, and a bar that
  vanishes at exactly 0:00 removes the signal precisely when it is wanted. An
  hour-old anchor still renders nothing, via staleness.

### Found by implementation, not by review

`now` is captured at mount and redraws stop when a rest ends, so a held reading
could predate the set starting the NEXT rest — a 4:00 rest displayed 4:01.
Caught by a DOM test asserting a tolerance rather than an equality. Fixed by
clamping elapsed at zero in `restStateAt`, which is the correct reading rather
than a papered-over clamp: on one device's clock, a reading earlier than the
completion can only be a stale one.

### Not verified

- **The ±2 s criterion on hardware.** Proved in jsdom by moving `Date.now`
  three minutes without delivering a single tick, which is the mechanism the
  criterion is about, and separately from a cold mount onto an already-running
  rest (the eviction path iOS actually takes). What no test can answer: whether
  standalone iOS delivers `visibilitychange`/`pageshow` on unlock at all,
  whether Wake Lock is granted in an installed PWA, and Low Power Mode refusal.
  Handoff risk 1 stands, and D5's cold-start e2e should drive the clock in a
  real browser.
- **`pnpm test:e2e`** — no e2e journey covers the logger until D5. A successor
  must `pnpm build` before running it.
