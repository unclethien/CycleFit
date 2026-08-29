# Phase 3 Slice D2 — the logger core, strength flow

Plan for the D2 sub-slice of
`plans/reports/cook-260829-1408-phase-03-slice-d-plan.md`, executing phase step 6
(strength flow) of
`plans/260824-1805-cyclefit-whole-app-implementation/phase-03-workout-logger-with-offline-sync.md`.

Baseline at start: `7fecfb1`, `pnpm verify` exit 0, 37 files, 380 tests,
`/workout` `○ (Static)`, 34 precached URLs, `exercises` = 3240.

## Contract

**Outcome.** A strength workout can be logged set by set on a phone with no
signal — tap to complete, adjust load and reps, add or remove a set — and every
tap is durable on disk before the UI moves on and survives a refresh.

**Constraints.**

- No migration. All ten operation kinds shipped in Slice A.
- The snapshot is never written by the UI (`OFFLINE_SYNC.md` §2).
- `src/lib/offline/` is the logger's dependency, not its subject.
- `pnpm verify` green throughout; `pnpm format` before the gate.

**Non-goals.** Timers and Wake Lock (D3). Non-strength modalities, supersets,
`substitute_exercise`, `flag_pain` (D4). `finish_session`/`abandon_session`,
history, cold-start e2e (D5). Step 4b.

**Acceptance.**

- Sets complete offline, and a refresh mid-workout still shows them completed
  while their operations are queued.
- `edit_set`, `add_set` and `remove_set` reach the queue as those operations.
- Previous performance prefills from the snapshot, in the user's own unit.
- A parked operation can be retried or discarded, so one 409 cannot strand the
  rest of the session.
- `pnpm verify` green.

## Decisions taken 2026-08-29 (user-approved)

1. **Queued set operations are projected in `resolveActiveSession`, not held in
   component state.** The handoff instructed component state; overridden. Once
   `start_session` drains, the resolver short-circuits to server truth, so every
   later queued `complete_set` becomes invisible — a refresh mid-workout redraws
   completed sets as empty, which fails the phase's "refresh + force-close →
   resume with pending ops intact" criterion. It also manufactures duplicates:
   the user re-taps, and the second operation carries a fresh `opId` the ledger
   cannot dedupe. `OFFLINE_SYNC.md` §2 prescribes exactly this read ("UI reads
   pendingOps + snapshot together at render time"); it is a read, so it does not
   re-introduce the snapshot **write** that decision 4 of the previous session
   forbids.

2. **A minimal failed-operation surface lands in D2.** Nothing in the app calls
   `discardOperation` or `retryFailedOperations` — §11's escape hatch is built
   but unreachable. Survivable while the only queue write was a check-in; not
   survivable here, because a duplicate `add_set` returns 409, which parks the
   operation, which halts that group's drain (§6) — and the group is the whole
   session. Retry keeps the same `opId`; discard shows the payload first, as §11
   requires.

3. **A fourth snapshot key `preferences`, carrying `unitSystem` and
   `effortScale` only.** The logger must render pounds or kilograms and RIR or
   RPE from a cold start, and the only client path to either today is
   `/api/onboarding/status` — a network call `/api/*` is deliberately never
   cached. Rejected: deriving the unit from `previousPerformance[].entryUnit`
   (absent on a first-ever session, stale after a preference change), and a
   second client-readable cookie (profile state maintained by different code —
   the drift argument that already rejected localStorage for identity).
   `restTimerDefaultSeconds` and `wakeLockEnabled` are deferred to D3: no
   migration and no schema version means deferral costs one Zod object and one
   fixture later, and D2 has no consumer for either.

4. **Plate-aware means unit-derived, and says so.** No plate or equipment
   increment config exists anywhere in the repo; `exerciseNames` carries only
   `{id, name, modality}`. D2 ships `loadIncrement({unitSystem})` → 5 lb (a pair
   of 2.5s) or 2.5 kg (a pair of 1.25s), with the field directly editable for
   anything else. The context object is the seam for the equipment config
   PROGRESSION_ENGINE.md defers, so call sites do not have to change when it
   arrives.

5. **Stepper arithmetic lives in display units; kilograms are derived per
   write.** Every payload carries an absolute value freshly converted from an
   exact display number, so repeated stepping cannot accumulate error. Reading
   back snaps to 0.05 lb, which exactly recovers any entered value that is a
   multiple of 0.05 lb — every real plate loading down to a quarter-pound
   microplate pair — because the 0.01 kg storage quantum bounds round-trip error
   at about 0.011 lb. Kilogram entry passes the snapshot's text through
   unchanged, as the rest of the pipeline already does.

## Known, accepted, and pinned by test

**The partial-drain staleness window.** The engine refreshes the snapshot only
after a whole drain finishes with no halted group (`sync-engine.ts:389-396`),
and operations are deleted on 2xx one at a time. If one drains and the network
dies before the next, the drained one is gone from the queue while the snapshot
predates it, so that set reads uncompleted until a clean online drain. Display
staleness, not data loss — the server holds it, and a re-tap is an UPDATE to the
same absolute values. Accepted for MVP dogfooding and pinned by a test so it
cannot change silently. Component state has this hole _and_ the refresh hole.

## Steps

1. **Resolver.** Restructure `resolveActiveSession` into "pick the base session,
   then project", add a pure `projectSetOps`. Appliers are idempotent and
   no-op on an absent target, because an operation whose response was lost is
   both applied server-side and still queued (§6's reclaim). Fixes a latent bug
   found while reading: the short-circuit at `active-session.ts:32` returns
   before the end-operation check, so a workout abandoned offline still renders
   as active.
2. **Units.** `src/lib/workouts/load-units.ts` — `toKg`, `fromKg`, `snap`,
   `loadIncrement`, `formatLoad`. Round-trip tests over every 0.05 lb and 0.25
   kg step, and a long stepper sequence asserting zero drift.
3. **Preferences key.** Zod schema, `SNAPSHOT_KEYS`, the profile read the
   snapshot service already performs, the contract test, and `OFFLINE_SYNC.md`
   §2's three-key list.
4. **Set rows.** The strength row on the `checkin-form.tsx` enqueue pattern —
   `await enqueueOperation`, `await engine.refreshState()`,
   `void engine.triggerDrain()` — with the control disabled across the awaited
   enqueue, tap-to-complete, steppers, prefill, add and remove.
5. **Failed operations.** Inline indicator per row from `deriveSyncStatus` over
   the operations targeting that set, plus Retry and Discard-with-payload.
6. `pnpm format`, then `pnpm verify`.

## Risks carried in

- Adding a snapshot key means a snapshot cached by an earlier build reads back
  as "no cached workout" until one online refresh, because `readSnapshot`
  requires every key's row. Acceptable pre-deploy for a single dogfooding user.
- Route-level rate-limit wiring is untested repo-wide; the logger's new mutating
  surface inherits that gap.
- Non-strength modalities render the strength row until D4 specializes them.

## Outcome

Delivered. `pnpm verify` exit 0 — 40 files, **436 tests** (from 380). Build
clean, `/workout` still `○ (Static)`, precache 34 → 35 URLs (one new chunk, no
new route). `pnpm test:integration` exit 0 — 20 files, **291 tests** (from 289).
`pnpm test:e2e` not run: no journey covers the logger yet, and that is D5.

### Found in review, fixed, not deferred

1. **A controlled `input[type="number"]` could record a set with no load while
   the screen showed one.** The element reports an empty value for anything not
   yet a valid float, so `135.` read back as nothing; React saw the DOM already
   agree and left the visible text alone. The row now holds typed text and
   parses when the operation is built. Two regression tests, both confirmed to
   fail against the old input and pass against the new.
2. **The failed-operation surface never appeared for a failure that happened
   while the screen was open.** The queue query was keyed on the engine's
   pending COUNT, and a drain flips an operation to `failed` in place without
   changing it. The query is now invalidated from the engine's own
   notifications. Reproduced with a failing test before the fix.
3. **The recovery surface was unreachable exactly when it mattered most.** A
   refused end operation resolves the session to null, and the surface only
   rendered beside an active workout. It now renders in the no-session branch
   over every queue group, which also reaches a parked check-in.
4. Smaller: a re-entry guard on the set row's write (two taps in one tick both
   read the pre-render `busy`), an error message where `add_set` swallowed a
   storage failure, and a reported message for the edit that names no field.

### Deliberately not changed

A `failed` operation still projects. It is queued, retryable under the same
`opId`, and describes something the user did — so it keeps its effect beside a
"Sync failed" indicator, and discarding is what removes it (§11). Skipping
failed operations would have a completed set flip back to empty on its own while
its operation sat in the failed list. Recorded because two reviews have now
raised it from opposite directions.

### Carried to D5

- The e2e journeys, including the offline cold start on real hardware.
- `finish_session` / `abandon_session`, whose resolver shape is already here.
- Non-strength modalities render the strength row until D4 specializes them.
