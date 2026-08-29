# Code Review: Phase 3 Slice D2 — offline logger strength flow

Reviewed working-tree diff (uncommitted, base `7fecfb1`) against
`plans/reports/cook-260829-1456-phase-03-slice-d2-plan.md` and
`docs/OFFLINE_SYNC.md` §2, §4, §6, §8, §11. Read every changed/new file in
full. **This report supersedes an earlier pass**: `set-row.tsx` and
`workout-screen.tsx` were live-edited partway through the review (the load/reps
inputs moved from `type="number"` to text + `nullableNumber` parsing, and the
`editSet`-clears-a-field no-op now surfaces an error — see Resolved below).
Every finding below was verified against the file contents as they stand now.
Three findings were additionally verified empirically with throwaway
vitest files (`resolveActiveSession` called directly; `WorkoutScreen` mounted
against a real `fake-indexeddb` + the real `SyncEngine`) — created outside the
diff, run, and deleted before finishing; no reviewed file was modified.

## Scope

- Files reviewed: `src/lib/workouts/active-session.ts`, `load-units.ts` (new),
  `set-entry.ts` (new), `snapshot.ts`, `checkin-form.ts`,
  `src/server/services/workout-snapshot.ts`, `src/server/repositories/profile.ts`,
  `src/server/repositories/sessions.ts:73-89,258-360` (server appliers, for
  parity check), `src/features/workouts/{set-operations,set-row,exercise-card,
failed-operations,workout-screen,use-active-session,use-workout-snapshot}.{ts,tsx}`,
  `src/lib/offline/{queue,sync-engine,db}.ts` (unchanged, but read to check the
  claims about `pendingCount`/`notify()` and `listAllOps`), `docs/OFFLINE_SYNC.md`,
  and all touched/new test files.
- Focus: idempotence, numeric fidelity, unit round-trip, `resolveBaseSession`
  regression risk, `set-row.tsx` re-seed effect, blast radius on
  `checkin-form.ts`/`use-active-session.ts`/snapshot contract, and reactivity
  of the failed-op/retry/discard surface under a _live_ status transition (not
  just a cold-start-with-already-failed-op).
- Verification run fresh: `pnpm tsc --noEmit` (clean), `pnpm lint` (clean),
  targeted vitest run — `checkin-form`, `active-session`, `load-units`,
  `set-entry`, `workout-logger` — 5 files, 76 tests, all pass. Two throwaway
  reproduction tests (described inline below, deleted after use) failed in the
  way the findings predict, confirming both are real rather than theoretical.

## Overall assessment

Mixed. The numeric-fidelity, entityId-targeting, unit round-trip, and
snapshot-contract work is solid and matches the server byte-for-byte (see
Positive Observations — unchanged from the first pass). But two of the
exact mechanisms the plan and `OFFLINE_SYNC.md` §11 depend on for a _live_
session — "a permanently-failed operation halts its group but the user can
still see and recover it" — do not actually hold once the app has been open
for a while rather than freshly mounted onto an already-failed queue. Both
are proven below, not inferred:

1. A permanently-rejected `finish_session`/`abandon_session` hides the active
   workout exactly like a legitimate one, with **no route back** in the UI.
2. The `ops` query that both `FailedOperations` and every `SetRow`'s sync badge
   read from does not refetch when an operation's `status` changes in place
   (pending → sending → failed, or failed → pending on retry) without the
   pending-row _count_ also changing — which is exactly what happens on every
   real background drain that halts on a 4xx, as opposed to the tests, which
   only ever mount the logger onto an _already_-failed op written straight to
   Dexie before render.

Every acceptance-criterion-adjacent test that exists passes, but none of them
exercises "the app is already open and mounted, then a background drain
halts" — every failed-op test in `tests/dom/workout-logger.test.tsx` writes
the failed row to Dexie _before_ `renderLogger()`, so the first (and only)
fetch already sees the right status. That is a real coverage gap, not just an
implementation gap.

## Critical Issues

None that lose durable data — the ledger/server side is unaffected by
everything below; these are UI-visibility/recovery-path bugs on top of data
that is still safely on the device or on the server.

## High Priority Findings

1. **A permanently-failed `finish_session`/`abandon_session` op makes the
   active workout disappear with no way to recover it in the UI.**
   `src/lib/workouts/active-session.ts:309-316`:

   ```ts
   function isEndedInQueue(sessionId: string, pendingOps: PendingOp[]): boolean {
     return pendingOps.some(
       (op) =>
         (op.kind === "finish_session" || op.kind === "abandon_session") &&
         op.entityId === sessionId,
     );
   }
   ```

   never checks `op.status`. `pendingOps` here is whatever `listAllOps` returns
   (`src/lib/offline/queue.ts:86`, `db.pendingOps.orderBy("seq").toArray()`),
   which includes `pending`, `sending`, **and `failed`** rows alike — a failed
   row is never removed from the table (only `discardOperation`/§11 removes
   it). So a `finish_session`/`abandon_session` the server permanently rejects
   (a duplicate delivery answered 409, the session already ended another way,
   a stale/unreadable payload rejected client-side per
   `src/lib/offline/sync-engine.ts:445-452`) is treated by
   `resolveBaseSession` (`active-session.ts:56-78`) exactly like one still
   pending: the session resolves to `null`. `workout-screen.tsx`'s
   `active === null` branch (lines ~84-93) renders "No workout in progress"
   and returns _before_ `FailedOperations` is ever mounted — that component
   only appears inside the branch reached when `active !== null`. Net effect:
   the user's still-active-on-the-server workout becomes completely
   inaccessible, with no retry/discard UI anywhere reachable, until a
   developer intervenes.

   Verified empirically (throwaway `tests/unit/*.test.ts`, deleted after run):
   called `resolveActiveSession` with an `activeSession` from the server and a
   single `abandon_session` op targeting it, once with `status: "pending"` and
   once with `status: "failed"`. Both returned `null` — no difference in
   behavior between "still trying" and "permanently rejected." A future retry
   of a permanently-parked abandon would also silently reactivate a session
   the user cannot currently see or interact with (since it renders as gone).

   Fix shape: `isEndedInQueue`/`latestStartSession` (and the equivalent set-op
   filter, finding 2 below) should exclude `status === "failed"` rows, or (better,
   since the intent is genuinely "not yet applied AND not abandoned") should
   only trust `pending`/`sending` rows for this "did the queue already do this"
   read, and `workout-screen.tsx` needs a path to reach `FailedOperations` even
   when the projected session is `null`.

2. **The same status-blindness applies to `complete_set`/`edit_set`/
   `add_set`/`remove_set` inside `projectSetOps`.**
   `src/lib/workouts/active-session.ts:80-86,112-120`:

   ```ts
   const SET_OPERATION_KINDS = new Set<PendingOp["kind"]>([
     "complete_set", "edit_set", "add_set", "remove_set",
   ]);
   ...
   const ordered = pendingOps
     .filter((op) => SET_OPERATION_KINDS.has(op.kind))
     .sort((a, b) => a.seq - b.seq);
   ```

   Same lack of a status check. A `remove_set` the server permanently rejects
   still splices the set out of `exerciseLogs` (`applyRemoveSet`,
   `active-session.ts:205-213`) — the row vanishes from the exercise card
   entirely. Unlike the session-level case, `FailedOperations` _can_ still
   mount here (the session itself resolves non-null), so the generic "One
   change could not be saved" banner is visible — but there is no per-row
   indicator connecting that banner back to the set that just disappeared,
   and finding 3 below means the banner may not even appear promptly. A failed
   `complete_set`/`edit_set` similarly keeps showing its (server-rejected)
   values as if they were live, with only the generic banner — if it renders
   at all — as a signal that they are not.

3. **The `ops` query underlying `FailedOperations` and every `SetRow`'s sync
   badge does not refetch on an in-place status transition.**
   `src/features/workouts/use-active-session.ts:39-43`:

   ```ts
   const ops = useQuery({
     queryKey: [...workoutKeys.all, "pending-ops", state.pendingCount],
     queryFn: () => (db ? listAllOps(db) : []),
     enabled: db !== null,
   });
   ```

   `state.pendingCount` is `ops.length` — the **row count** — computed in
   `src/lib/offline/sync-engine.ts:588-591` inside `notify()`. A background
   drain calls `notify()` after every step (`sync-engine.ts:398,459` and the
   per-op `markSending`+`notify()` at ~459), including the step that marks an
   op `failed` on a permanent rejection or resets it to `pending` on a 5xx/
   network retry or on manual "Try again" (`retryFailedOperations` only flips
   `status`, `src/lib/offline/queue.ts:248-261`) — none of which change the
   row count. React-query hashes the key by value, so an unchanged
   `pendingCount` means the query is not considered stale and is not
   refetched, even though the provider re-renders with a fresh `state` object.
   The visible consequence: once the app is already open, a live drain that
   halts on a 4xx does **not** make `FailedOperations` appear, and tapping
   "Try again" does not make it disappear — both are stuck showing whatever
   `ops.data` last held, until some _unrelated_ enqueue/drain changes the
   total row count.

   Verified empirically (throwaway `tests/dom/*.test.tsx`, deleted after run):
   mounted `WorkoutScreen` with one queued `complete_set` (row count 1, status
   `pending`), confirmed `failed-operations` is absent, then wrote the same
   row to `status: "failed"` via `markFailed` (row count still 1) and called
   the real `SyncEngine.refreshState()` obtained via the module's own
   `getSyncEngine(userId)` — i.e., exactly what a real drain does. Waited up
   to 2s: `failed-operations` never appeared. This directly contradicts
   acceptance criterion 4 ("a parked operation can be retried or discarded")
   for the realistic case where the failure happens while the screen is
   already open, which is the common case (the user is mid-workout when a
   duplicate-tap `add_set` 409s), as opposed to the tested case (app opened
   fresh onto an already-parked op).

   Existing tests don't catch this because `withFailedOp()` in
   `tests/dom/workout-logger.test.tsx:436-449` calls `markFailed` **before**
   `renderLogger()` — the first, only fetch already sees the right status, so
   the retry test (`:449-465`) asserts against `listAllOps(getOfflineDb(...))`
   directly (a raw Dexie read) rather than against the DOM, and would pass
   whether or not the screen's own query ever refetches.

   Fix shape: key the `ops` query on something that changes on any `notify()`
   — a monotonically incrementing revision counter on `SyncEngineState`, or
   subscribe directly to the engine's `state` object reference instead of
   deriving a react-query key from one field of it.

## Medium Priority Improvements

4. **`SetRow`'s `write()` has no internal re-entry guard, unlike
   `ExerciseCard.add()`.**
   `src/features/workouts/set-row.tsx:157-192` relies solely on the DOM
   `disabled={busy}` prop to prevent a second tap; `busy` is only set _inside_
   `write()`, so two `write()` calls dispatched before React commits the first
   `setBusy(true)` both see `busy === false` in their own closures and both
   proceed — there is no `if (busy) return` at the top of `write()` the way
   `ExerciseCard.add()` has one (`exercise-card.tsx:61`:
   `if (db === null || busy) return;`). A fast double-tap (a real touch-device
   hazard the row's own doc comment calls out as needing exactly one op:
   "two taps producing two operations with different ids is work the ledger
   cannot recognise as one act") can enqueue two `complete_set`s, or a
   `complete_set` racing a `remove_set` on the same set, if both click events
   are dispatched before the disabling re-render commits. Not empirically
   reproduced (timing-dependent), but structurally real and inconsistent with
   the sibling component's more defensive pattern.

5. **`ExerciseCard.add()` swallows a Dexie write failure with no user-visible
   feedback**, unlike every other write path in this slice.
   `src/features/workouts/exercise-card.tsx:60-82`:

   ```ts
   try {
     await addSet(db, {...});
   } catch {
     setBusy(false);
     return;
   }
   ```

   `ExerciseCard` has no `error` state at all. `SetRow.write()` and
   `FailedOperations.run()` both set a message on a caught failure
   ("This device could not store that...", swallow-but-still-show-banner);
   `ExerciseCard.add()` just re-enables the button. If storage genuinely fails
   (quota, Dexie error), "Add set" silently does nothing and the user has no
   way to tell the tap failed versus succeeded-and-queued.

6. **`workout-screen.tsx`'s cold-start default literals duplicate
   `DEFAULT_PREFERENCES` instead of importing it.**
   `src/features/workouts/workout-screen.tsx:~104-105`:

   ```ts
   const unitSystem = snapshot?.preferences.unitSystem ?? "imperial";
   const effortScale = snapshot?.preferences.effortScale ?? "rir";
   ```

   vs. the already-exported `DEFAULT_PREFERENCES` constant in
   `src/server/services/workout-snapshot.ts` (`{ unitSystem: "imperial",
effortScale: "rir" }`, mirroring the DB column defaults). The two are
   correct today (verified against `src/server/db/schema/profile.ts`'s
   `.default("imperial")`/`.default("rir")`), but nothing enforces they stay
   in agreement — a future change to the product default that updates the DB
   and the server constant but misses this client literal would silently show
   the wrong unit specifically in the cold-start-with-no-cached-snapshot case
   this code exists to handle. (Client/server code-splitting means a bare
   re-export isn't free here, but a shared literal in `load-units.ts`, which
   is already browser-bundled and already owns unit-system defaults, would
   close the gap.)

7. **`plannedFor`'s fallback match is ambiguous when an exercise appears
   twice in the plan.**
   `src/features/workouts/workout-screen.tsx` (`plannedFor`, near the bottom):
   ```ts
   plan.plannedExercises.find((planned) => planned.id === log.plannedExerciseId) ??
     plan.plannedExercises.find((planned) => planned.exerciseId === log.exerciseId) ??
     null;
   ```
   A set added mid-workout (`plannedExerciseId: null`) for an exercise
   programmed twice in the plan (e.g. as two distinct slots) resolves its
   target load/reps/RIR and "Last time" summary from whichever plan row
   `.find()` hits first, which may not be the slot the user actually meant.
   No uniqueness constraint on `exerciseId` was found in the snapshot schema,
   so this is plausible rather than provably unreachable; low-frequency but
   worth a comment noting the ambiguity is accepted, if not fixed.

## Low Priority Suggestions

8. **`refreshSnapshot`'s strict `.parse()` throws instead of degrading**,
   unlike `readSnapshot`'s `safeParse`-and-null-on-mismatch.
   `src/features/workouts/use-workout-snapshot.ts:33-43` uses
   `workoutSnapshotSchema.parse(...)` on the live network response with no
   catch; a shape mismatch (e.g. a rolling-deploy window where a client build
   expecting `preferences` talks to a not-yet-rolled-forward edge) throws
   inside the query function, `retry: false` means it doesn't retry, and there
   is no `onError` — the live query just errors out silently, falling back to
   whatever the Dexie-cached copy holds (or `null`/no-workout if the cache
   also predates the key). Low severity (this is exactly the kind of "stale
   snapshot on an old build" scenario the plan already accepts as a cost of
   adding a key), but worth noting the two snapshot read-paths (`readSnapshot`
   vs. `refreshSnapshot`) disagree on how to fail.

9. **`MAX_SETS_PER_EXERCISE = 40` in `exercise-card.tsx:33` duplicates the
   schema cap** already exported as `MAX_SET_LOGS_PER_EXERCISE` from
   `src/lib/workouts/operations.ts:63` (`= 40`). Agrees only by copy-paste,
   not by reference — a future retune of the schema cap would silently drift
   from the "Add set" button's disabled threshold.

10. **`RIR_OPTIONS` (`set-row.tsx:45`, `[0,1,2,3,4,5]`) is narrower than what
    the wire schema allows** (`rir: z.int().min(0).max(30).optional()`,
    `operations.ts:91`). This looks like a deliberate product choice — the
    row's own comment says "RIR beyond five is not a number anyone
    estimates" — so it isn't a bug so much as a display edge case: if a
    stored/previous-performance RIR value outside `0..5` is ever prefilled
    (e.g. data from a different client or an older import), the `<select>`
    has no matching `<option>` for it and shows nothing visibly selected,
    even though the underlying `draft.effort`/`entry.effort` state is
    correct and would submit unchanged if the user leaves it alone. No data
    corruption — purely cosmetic — but worth a `<option>`-if-out-of-range
    fallback so the control never looks empty when it isn't.

## Resolved since the first pass (no longer a finding)

- **`editSet` silently no-op on a clearing-only edit** — the version of
  `set-row.tsx` reviewed first left the user with no feedback when their only
  correction blanked a field (empty `edit_set` payload, no error shown). The
  file has since been reworked (text-based `SetDraft`/`nullableNumber` state,
  `set-row.tsx:168-179`) and now explicitly surfaces
  `setError("A set can be corrected, but not cleared.")` when `action(db)`
  returns `false`. Confirmed present in the current file. No longer a
  concern.
- The rework also fixes a `type="number"` half-typed-value hazard the new
  file's own comment documents (`set-row.tsx:100-111`): `input[type=number]`
  reports empty for a value like `135.` mid-keystroke, which could previously
  have let a tap-Complete record no load while the box visibly showed one.
  Text state + `nullableNumber` at the point of enqueue closes that. Verified
  by reading the current `Stepper`/`draftFrom`/`entryFrom` implementation.

## Standing (unaffected) from the first pass — concurrent-edit re-seed clobber

The re-seed effect (`set-row.tsx:135-145`) still resets `draft` to a freshly
computed `prefilled` whenever the _value-based_ `stored` signature changes,
which is correct for ordinary re-renders (verified: `projectSetOps` deep-copies
every set on any pending set-op, producing new object references but
unchanged `stored` strings for untouched sets) but will still silently
overwrite an in-progress, uncommitted correction if a second tab/device
changes the _same_ set concurrently — the same cross-runtime race
`OFFLINE_SYNC.md` §6 already accepts for the `sending` reclaim. Not data loss
(nothing was enqueued yet) and not newly introduced by the live edit; carried
forward from the first pass as a low-priority note.

## Positive Observations

- `projectSetOps` field parity with server `measurementValues`: both list
  exactly `loadKg, addedLoadKg, assistedLoadKg, bodyweightKg, reps,
durationSeconds, distanceM, speedKmh, inclinePct, rir, rpe, effortScale,
entryUnit` — verified by direct comparison of
  `src/lib/workouts/active-session.ts:235-263` against
  `src/server/repositories/sessions.ts:73-89`. No drift found.
- Numeric scale check: `loadKg/addedLoadKg/assistedLoadKg` → `toFixed(2)` vs
  `numeric(6,2)`; `bodyweightKg` → `toFixed(2)` vs `numeric(5,2)`;
  `distanceM` → `toFixed(2)` vs `numeric(8,2)`; `speedKmh` → `toFixed(2)` vs
  `numeric(5,2)`; `inclinePct`/`rpe` → `toFixed(1)` vs
  `numeric(4,1)`/`numeric(3,1)`. All exact matches.
- `entityId` targeting: confirmed against `src/server/repositories/
sessions.ts:258-360` — `completeSet`/`editSet`/`removeSet` all key off
  `operation.entityId` as the set-log id; `addSet` inserts
  `id: operation.entityId` and reads `payload.exerciseLogId` for the parent.
  Client side (`set-operations.ts:58-151`) mints matching shapes exactly.
- Preferences snapshot key: schema, server type, repository, contract test,
  integration test (including a "no profile row" default-fallback case), and
  `docs/OFFLINE_SYNC.md` §2 all agree, including the exact `DEFAULT_PREFERENCES`
  matching the DB column defaults.
- `readSnapshot` genuinely requires every `SNAPSHOT_KEYS` row present, matching
  the doc's claim about stale-build snapshots reading back as absent.
- `src/lib/offline/` confirmed untouched (`git diff --stat` empty) — the
  slice's stated constraint holds. (The queue/engine internals were read, not
  edited, to verify findings 1-3 above.)
- `checkin-form.ts`'s extracted `toKilograms`/`LB_PER_KG` → `load-units.ts` is
  byte-identical in rounding behavior; no remaining import of the old local
  export anywhere in the tree; tests pass.
- `use-active-session.ts`'s new `ops` field is additive; the one other
  consumer (`workout-card.tsx`) is unaffected.
- Acceptance criterion 1 (refresh-mid-workout) has a direct, real DOM test
  (`tests/dom/workout-logger.test.tsx:253`).
- `retryFailedOperations`/`discardOperation` semantics are correct at the
  Dexie layer (same `opId` kept on retry; payload shown before discard) — the
  bug is specifically that the _screen_ doesn't reliably learn about a status
  change once mounted, not that the queue primitives are wrong.

## Recommended Actions

1. **(High)** Make `isEndedInQueue`/`latestStartSession`
   (`active-session.ts`) and the `SET_OPERATION_KINDS` filter in
   `projectSetOps` ignore `status === "failed"` rows (or restrict to
   `pending`/`sending`), and give `workout-screen.tsx` a way to reach
   `FailedOperations` even when the projected active session is `null` —
   otherwise a permanently-rejected end-op is unrecoverable in the UI.
2. **(High)** Fix the `ops` query key in `use-active-session.ts` to react to
   any `notify()`, not just a row-count change — e.g. a revision counter on
   `SyncEngineState`, or keying/subscribing on the state object itself.
   Without this, `FailedOperations` and per-set sync badges are unreliable
   for any failure that happens while the screen is already open.
3. (Medium) Add an internal `if (busy) return` guard at the top of `SetRow`'s
   `write()`, matching `ExerciseCard.add()`'s pattern.
4. (Medium) Surface an error in `ExerciseCard.add()`'s catch block instead of
   silently re-enabling the button.
5. (Low) Import a shared preferences-default constant instead of duplicating
   the literal in `workout-screen.tsx`; likewise share
   `MAX_SET_LOGS_PER_EXERCISE` instead of a second local constant in
   `exercise-card.tsx`.
6. (Low) Add a test that mounts the logger with a _pending_ op, then flips it
   to `failed` in Dexie and calls the real engine's `refreshState()` while
   mounted (not before mount) — this is the coverage gap that let findings 1-3
   through; the existing failed-op tests only cover the cold-start case.

## Metrics

- Files reviewed: ~20 changed/new source files + 9 test files, plus 3
  unchanged `src/lib/offline/` files read for verification.
- `pnpm tsc --noEmit`: clean. `pnpm lint`: clean.
- Targeted vitest run (fresh, this review): 5 files, 76 tests, all pass.
- Two throwaway reproduction tests (not part of the diff, deleted after use)
  both failed in the predicted way, confirming findings 1 and 3.

## Task completeness (plan TODO)

All 6 steps in `plans/reports/cook-260829-1456-phase-03-slice-d2-plan.md`
appear implemented: resolver restructure (step 1), units module (step 2),
preferences key (step 3), set rows (step 4), failed operations (step 5). Step
5 in particular ("A minimal failed-operation surface lands in D2... nothing
calls discardOperation or retryFailedOperations... not survivable here") is
implemented but, per findings 1-3, not reliably _reachable_ once the app has
been open for a while — the plan's stated purpose for step 5 (recovering from
a halted group without developer intervention) is not fully met yet. Step 6
(`pnpm format`/`pnpm verify`) was reported green in the task brief; this
review independently confirms typecheck/lint clean and the touched suites
pass, but the failure mode above was not caught by that green run because
nothing in the suite mounts the screen live and then transitions a status.
No plan file needed a status update — it carries no open checklist, only
narrative steps.

Status: DONE_WITH_CONCERNS
Summary: Numeric fidelity, entityId targeting, unit round-trip, and the
preferences wire contract all check out. But two mechanisms the plan and §11
depend on for a live session are broken and empirically confirmed: a
permanently-failed end-op hides the workout with no recovery UI, and the
failed-ops/sync-badge display goes stale (does not refetch) on any in-place
status transition that doesn't change the pending-row count — which is what
every real background-drain failure looks like. These should be fixed before
this ships, not deferred as polish.
Concerns (ranked):

1. [High] `src/lib/workouts/active-session.ts:309-316` (`isEndedInQueue`) +
   `src/features/workouts/workout-screen.tsx` (`active === null` branch never
   mounts `FailedOperations`) — a permanently-rejected `finish_session`/
   `abandon_session` hides the active workout with zero in-app recovery path.
   Empirically confirmed: `resolveActiveSession` returns `null` identically
   for `status: "pending"` and `status: "failed"` on the same abandon op.
2. [High] `src/features/workouts/use-active-session.ts:39-43` — the `ops`
   query is keyed on `state.pendingCount` (row count), which does not change
   when an op's `status` flips in place. Empirically confirmed: mounting the
   logger, then marking a queued op `failed` and calling the real
   `SyncEngine.refreshState()` (exactly what a live drain does), the
   `FailedOperations` banner never appears. The existing retry/discard tests
   don't catch this because they write the failed op to Dexie _before_
   mounting, and the retry test asserts against a raw Dexie read rather than
   the DOM.
3. [High] `src/lib/workouts/active-session.ts:80-86,112-120`
   (`SET_OPERATION_KINDS` filter) — same status-blindness applied to
   `complete_set`/`edit_set`/`add_set`/`remove_set`; a permanently-rejected
   `remove_set` still removes the row from view, with no per-row link back to
   the (possibly not even visible, per #2) generic failure banner.
4. [Medium] `src/features/workouts/set-row.tsx:157` (`write()`) — no internal
   re-entry guard; a fast double-tap before the disabling re-render commits
   can enqueue two operations for one act.
5. [Medium] `src/features/workouts/exercise-card.tsx:73` (`add()`'s catch) —
   swallows a storage failure with no user-visible error, unlike every other
   write path in this slice.
6. [Low] Duplicated literals: `workout-screen.tsx`'s hardcoded preference
   defaults vs. server's `DEFAULT_PREFERENCES`; `exercise-card.tsx`'s
   `MAX_SETS_PER_EXERCISE` vs. `operations.ts`'s `MAX_SET_LOGS_PER_EXERCISE`.
7. [Low] `workout-screen.tsx`'s `plannedFor` fallback is ambiguous if the same
   exercise appears twice in a plan.
8. [Low] `use-workout-snapshot.ts`'s `refreshSnapshot` throws on a schema
   mismatch instead of degrading like `readSnapshot` does.
9. [Low] `RIR_OPTIONS` narrower than the schema's `0..30`; cosmetic-only
   display gap if an out-of-range value is ever prefilled.
10. [Resolved] The clearing-a-field `editSet` no-op from the first review pass
    is fixed in the current file (explicit error message now shown).

## Unresolved questions

- None of the above needs user input to act on — all are code-level fixes.
  One judgment call worth flagging to the user before implementing fixes: for
  concern 1, should a permanently-failed end-op keep showing the session as
  active-with-a-failed-op-to-resolve (my recommendation), or is there a
  product reason the session should still disappear and the recovery surface
  should live somewhere else (e.g. a global "sync problems" screen rather than
  inside the now-hidden workout)?
