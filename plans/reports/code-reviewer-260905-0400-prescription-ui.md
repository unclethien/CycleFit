# Code Review: prescription UI (chip, why sheet, prefill precedence, pain hold)

## Scope

Uncommitted slice on `main` @ `b0d8d53` (read-only review; nothing edited, staged, reverted, or run beyond the allowed commands — no `pnpm verify`, no e2e, no integration project).

Files reviewed (diff + direct read):

- `src/domain/progression/from-cyclefit.ts` — `painFlag` on `HistorySetRow`/`HistorySession`, policy-aware rep goal in `toExerciseConfig`, `prescribe()` + `PAIN_HOLD_WHY`
- `src/domain/progression/next-prescription.ts`, `policies.ts` — timed-deload-snaps-to-own-increment fix, `PRESCRIPTION_KINDS`
- `src/server/repositories/sessions.ts` — `painFlag` column added to `findExerciseHistory`, `lte` swap
- `src/server/services/workout-prescriptions.ts` — now calls `prescribe`
- `src/lib/progression/why-copy.ts` (new) — `renderWhy`, `KIND_CHIP`, `describeTarget`
- `src/lib/workouts/set-entry.ts` — four-source prefill precedence, `prescribedLoad` unit conversion
- `src/features/workouts/exercise-card.tsx` — chip, why button, why sheet
- `e2e/offline-workout.spec.ts` — journey 15 (second-session prefill)
- Tests: `tests/unit/progression/{why-copy,from-cyclefit,next-prescription}.test.ts`, `tests/unit/set-entry.test.ts`, `tests/dom/exercise-card-prescription.test.tsx`, `tests/integration/workout-prescriptions.test.ts`
- Docs: `docs/PROGRESSION_ENGINE.md`, `docs/OFFLINE_SYNC.md`, `docs/ARCHITECTURE.md`, `docs/DATA_MODEL.md`
- Read for context (not part of this diff, traced because acceptance criteria require it): `src/features/workouts/set-row.tsx`, `src/features/today/workout-card.tsx`, `src/features/workouts/start-workout.ts`, `src/lib/workouts/materialize-session.ts`, `src/features/workouts/use-workout-snapshot.ts` (renamed `useWorkoutSnapshot`), `src/features/workouts/use-active-session.ts`, `src/domain/progression/strategy-map.ts`
- Confirmed as already fixed from the prior pass (`code-reviewer-260905-0220-prescription-snapshot.md`): the integration test's `up`/`hold` laterality bug (now `makeBilateral` forces it in the DB), addendum #1 (rep-goal floor vs. ceiling), #3 (timed deload increment), #4 (`why-copy.ts` now exists), #6 (`docs/OFFLINE_SYNC.md` now documents `prescription`). Not re-verified in depth beyond confirming the fix is present and correct — see below. Addendum #2 (silent `off` on a policy/mode mismatch) and #5 (duplicate `dense_rank` scaffolding) are untouched by this slice and correctly left open (and are honestly listed under "Known limits" in the rewritten `docs/PROGRESSION_ENGINE.md`).

Independently re-ran: `pnpm exec tsc --noEmit` (clean), `pnpm exec eslint` on all touched files (clean, 0 errors/warnings), `pnpm exec vitest run --project unit --project dom` (94 files / 1150 tests, all pass — 7 more than the previous pass's 1143, matching the new `why-copy.test.ts` cases). Integration and e2e were not run (out of bounds for this pass); the integration test was read and its logic traced against the engine, not executed.

Lines of code analyzed: ~350 net new/changed across the 8 non-doc, non-test files, plus ~110 lines of new test code and the e2e addition.

## Overall Assessment

Well-scoped and internally consistent. The pain rule (`prescribe`) is a faithful, minimal implementation of PRODUCT_SPEC §17 — it holds rather than deloads or advances, names no numbers when there is nothing before the flagged session, and is proven correct against `groupHistory`'s "oldest first" ordering and the "off stays off" case. `why-copy.ts` is a clean, well-tested template renderer. `set-entry.ts`'s four-source precedence and unit conversion are correct and match the doc's stated intent, including the "zero is bodyweight, not a target" rule. The rewritten `docs/PROGRESSION_ENGINE.md` is unusually honest — it documents its own known limits (`Known limits` section) rather than hiding them, and its claimed `progression_config` keys (`incrementKg`/`incrementLb`/`incrementSeconds`) were verified against `readIncrement` in `from-cyclefit.ts`.

However, tracing the full path from "server computes a fresh prescription" to "the number appears in the input box" (acceptance criterion (a), and the entire point of journey 15) surfaces a real bug in `set-row.tsx`'s re-seed effect — pre-existing, not touched by this diff, but this is the first slice that makes it reliably reachable in production. See Critical below.

## Critical Issues

1. **`src/features/workouts/set-row.tsx:300-310` — the re-seed guard only checks `stored`, so a prescription that arrives after the row has already mounted is silently never shown.**

   ```ts
   const seen = useRef(stored);
   const prefillKey = SET_FIELDS.map((field) => prefilled[field]).join("|");

   useEffect(() => {
     if (seen.current === stored) return;
     seen.current = stored;
     setDraft(draftFrom(prefilled));
     // `prefilled` is rebuilt every render; `prefillKey` is its value identity,
     // which is what this actually depends on.
     // eslint-disable-next-line react-hooks/exhaustive-deps
   }, [stored, prefillKey]);
   ```

   `prefillKey` is in the dependency array — so the effect _runs_ when only the prescription changes and `stored` (the actual recorded set fields) does not — but the body's only guard, `if (seen.current === stored) return;`, compares `stored` alone. When `stored` hasn't changed, this returns immediately without calling `setDraft`, even though the comment directly above claims `prefillKey` is "what this actually depends on." The initial `useState(() => draftFrom(prefilled))` lazy initializer only ever reads `prefilled` once, at mount.

   Net effect: if `planned.prescription` is `null`/stale the first time a `SetRow` mounts, and the live snapshot query (`useWorkoutSnapshot`'s `live` query in `use-workout-snapshot.ts`) resolves with the _correct_ prescription a moment later, the resulting re-render recomputes `prefilled`/`prefillKey` correctly, but the effect bails on the `stored` check and `setDraft` is never called. The box keeps showing whatever it showed at mount — permanently, until something unrelated changes `stored` (a completion, a drain) and incidentally picks up the by-then-current `prefilled` as a side effect.

   This directly threatens acceptance criterion (a) ("second session prefills the engine's weight"): `SetRow` is keyed on `set.id` (`exercise-card.tsx:418`), which is stable across a snapshot refresh, so no remount ever happens to paper over this — the row that showed 60 kg at mount can go on showing 60 kg even after the engine's 67.5 kg prescription has landed in the query cache and re-rendered every component that reads it. It's not merely a display lag; it does not self-correct.

   **Why this is newly load-bearing rather than a preexisting cosmetic gap**: before this slice, `prefilled` (via `setEntryFor`) only depended on `set`, `previous`, and static plan targets — none of which typically change asynchronously _after_ a row has mounted within the same session (`previousPerformance` is fixed for the life of the snapshot; plan targets don't change mid-cycle). `prescription` is the first field that is expected to change shortly after mount, exactly because it comes from a live network fetch racing the row's own first render — which is precisely the race journey 15's e2e comment describes ("Today refreshes from the server on a read while online"). No existing test (including the new `tests/dom/exercise-card-prescription.test.tsx`) exercises a live update landing _after_ the row has mounted — every case writes the snapshot to Dexie before rendering.

   **Fix**: track `prefillKey` in the guard too, not just in the dependency array, e.g.:

   ```ts
   const seenStored = useRef(stored);
   const seenPrefillKey = useRef(prefillKey);

   useEffect(() => {
     if (seenStored.current === stored && seenPrefillKey.current === prefillKey) return;
     seenStored.current = stored;
     seenPrefillKey.current = prefillKey;
     setDraft(draftFrom(prefilled));
   }, [stored, prefillKey, prefilled]);
   ```

   (Or simplify to a single combined key `` `${stored}||${prefillKey}` `` compared against one ref.) This file is outside this diff's own file list, but the bug is unreachable without this slice's `prescription` field, and the same acceptance criterion this diff exists to satisfy depends on it being fixed.

2. **`src/lib/workouts/set-entry.ts:86-93` (`addedLoad`) — the prescription is only wired into the `load` field, so a weighted bodyweight exercise (belt/vest) never shows its prescribed target anywhere on screen.**

   ```ts
   addedLoad: firstOf(
     loadFromText(set.addedLoadKg, unit),
     loadFromText(previous?.addedLoadKg ?? null, unit),
   ),
   ```

   `modality.ts`'s `bodyweight` variant renders `["reps", "addedLoad", "effort"]` — there is no `load` field in the DOM for a bodyweight-modality exercise at all. Its external load is `addedLoadKg` (a belt/vest), and `next-prescription.ts:326-336`'s own comment is explicit that this is a real, designed-for case, not a misconfiguration: _"a dip done with a belt has a load to progress and belongs on the normal policies."_ When `weight > 0` and the strategy isn't `repsOnly`, the engine skips the rep-climbing branch entirely and falls through to the same weight-advancing code every strength policy uses (e.g. `double`'s `weight: snap(weight + increment, increment)` at line 402) — a genuine new target, not a pass-through of the current value.

   That computed `weight` reaches the snapshot as `SnapshotPrescription.weight` exactly like a strength exercise's, but `set-entry.ts`'s `prescribedLoad()` is called only inside the `load:` `firstOf(...)` chain (line 77). The `addedLoad:` chain above has no `prescribedLoad` call, and `assistedLoad`'s doesn't either (though for pure assisted work the engine's `weight` is the current negative pass-through, which `prescribedLoad`'s `weight <= 0` guard would treat as "no opinion" anyway, so assisted is likely a non-issue in practice — verified `assisted`'s `weight <= 0` routes through the same rep-climbing branch as unloaded bodyweight, never a real target). The effect for a weighted dip/pull-up on `bodyweight_progression`: the chip correctly says "Up" (`exercise-card.tsx` reads `prescription.kind` directly, unaffected), the why sheet correctly names the new added-load number (`describeTarget` also reads the raw prescription, unaffected), but the `addedLoad` input the user actually types into keeps showing last session's value — the one number this feature exists to move never appears where the user would act on it.

   **Fix**: add an added-load counterpart to `prescribedLoad` (or generalize it) and use it in the `addedLoad` chain, gated the same way (`prescription.weight > 0`), for example:

   ```ts
   addedLoad: firstOf(
     loadFromText(set.addedLoadKg, unit),
     prescribedLoad(prescribed, unit),
     loadFromText(previous?.addedLoadKg ?? null, unit),
   ),
   ```

   This is safe for the unloaded-bodyweight case too: `prescribedLoad` already returns `null` for `weight <= 0`, so a pure bodyweight exercise (no belt) falls through to `previous`/`null` exactly as today.

## High Priority Findings

1. **`e2e/offline-workout.spec.ts:362-368` — the "goto twice" wait does not actually wait for the refreshed snapshot, and this file already has a documented lesson about exactly that mistake.**

   ```ts
   await reopened.goto("/today");
   await expect(reopened.getByTestId("start-workout")).toBeVisible({ timeout: 20_000 });
   await reopened.goto("/today");
   await reopened.getByTestId("start-workout").click();
   ```

   `start-workout` becomes visible as soon as `useActiveSession()` resolves to "no session" (`workout-card.tsx:54,80-100`) — which can be true from the **cached** (Dexie) snapshot alone, independent of whether the **live** network fetch (the one carrying the fresh `prescription`, per `use-workout-snapshot.ts`'s `live` query) has completed. Each `goto()` is a full navigation, so it creates a fresh `QueryClient`; the `live` query for the freshly-loaded page starts from nothing and is not awaited before the click on the second `goto`. Nothing here ties the click to "the network response with the new prescription has actually landed" — only to "some render, cached or live, shows no active session."

   Compounding Critical #1: even if this race is lost only rarely, the `SetRow` bug means a lost race doesn't just render one stale frame that Playwright's auto-retrying `toHaveText`/`toHaveValue` would recover from — `startWorkout` → `materializeSession` (`start-workout.ts`) bakes the session into the queue once, and the prefill itself is display-time (`setEntryFor` reads `planned.prescription` live), so a late-arriving live fetch updates `planned` but, per Critical #1, is silently dropped by the row that already mounted. The two bugs compound: this test can pass most runs (if the live fetch usually wins the race against first paint) and fail unpredictably otherwise — the same class of flake this very file already diagnosed and fixed once, in the comment immediately above at lines 309-316: _"Waiting on the logger instead is what made this test flaky — roughly one run in five... Delivery is what this waits on."_

   **Fix**: wait for the actual delivery signal — the snapshot network response — rather than a UI state reachable from stale data:

   ```ts
   const [response] = await Promise.all([
     reopened.waitForResponse(
       (res) => res.url().includes("/api/workouts/snapshot") && res.ok(),
     ),
     reopened.goto("/today"),
   ]);
   // optionally: assert on the body to pin the exact expectation this test cares about
   // expect((await response.json()).todayPlan.plannedExercises[...].prescription.weight).toBe(67.5);
   await reopened.getByTestId("start-workout").click();
   ```

   This also removes the need for the first `goto`/wait pair, since it no longer relies on a second page load happening to observe what the first one wrote to Dexie.

## Medium Priority Improvements

1. **`src/features/workouts/exercise-card.tsx:329` (`prescription!.kind`)** — a non-null assertion where a narrowing restructure is straightforward and avoids the only `!.` in this directory's `.tsx` files. `chip` and `prescription` are computed independently, so TS can't see that `chip !== null` implies `prescription !== null`. Fix by branching on `prescription` directly:

   ```tsx
   {
     prescription === null || chip === null ? null : (
       <span
         className={`tag${CHIP_TONE[prescription.kind]}`}
         data-testid={`prescription-${log.id}`}
       >
         {chip}
       </span>
     );
   }
   ```

## Low Priority / Nits

1. `tests/unit/set-entry.test.ts` — "is converted when the profile's unit changed since the snapshot" and "converts a prescription in lb to the user's current kg unit" (both new, near end of file) assert the identical scenario (lb prescription, kg display, `toBeCloseTo(61.23, 2)`) with no distinguishing setup. Harmless duplication; one could be dropped or repurposed (e.g., an lb→lb no-op conversion, which isn't otherwise covered).
2. `docs/PROGRESSION_ENGINE.md`'s "Modules" table lists `one-rm.ts` and `effort.ts` — pre-existing files, not part of this diff, not verified again here (out of scope; the prior pass already covered the module layout this table describes).

## Positive Observations

- `prescribe()` (`from-cyclefit.ts:262-284`) is exactly as small as the rule requires: pain excludes one session from the engine's view and overrides only `kind`/`why` on whatever the engine would otherwise have said, preserving `off` unconditionally. The "with nothing before it the hold names no numbers" edge case is deliberately tested (`from-cyclefit.test.ts`, "names no numbers when the painful session was the first").
- The rep-goal fix (`toExerciseConfig`) is precise: `climbsTheRange = policy === "double" && !repsOnly` correctly separates `double_progression`/`bodyweight_progression` (climb to the top) from `repetition_progression` (`REPS_ONLY`, climbs from the floor) — verified against `strategy-map.ts`'s `STRATEGY_POLICIES` table.
- `why-copy.ts`'s `renderWhy` deliberately leaves an unfilled `{n}` slot visible rather than blanking it, with a test (`why-copy.test.ts`) proving it and a code comment explaining why (a hole in fluent prose reads as a bug where it can be found, not silently).
- `set-entry.ts`'s `prescribedLoad` correctly treats the prescription's own unit as authoritative and converts only when the display unit differs from it — proven by both a same-unit and a converted-unit test, plus the deliberate "weight ≤ 0 is bodyweight, not a target" rule with its own test.
- The integration test's previously-Critical fixture bug (non-bilateral `up`/`hold` targets) is now fixed via an explicit `makeBilateral` helper that updates `exercises.laterality` in the DB before logging history — exactly the option the prior review recommended, done cleanly with its own doc comment explaining why the fixture can't get both "bilateral" and "back" naturally.
- `docs/PROGRESSION_ENGINE.md`'s rewrite is honest about limits rather than papering over them (the "Known limits" section documents the exact two addendum items from the prior pass that remain unfixed), which is the right call for a doc whose job is to be trusted later.

## Recommended Actions

1. **(Critical)** Fix the re-seed guard in `src/features/workouts/set-row.tsx:300-310` so a `prefillKey`-only change (prescription arriving after mount, with `stored` unchanged) re-seeds the draft. Add a DOM test that writes an initial snapshot, renders, then updates the snapshot query cache (or refetches) with a different prescription and asserts the input value changes — the current test suite has no case for this.
2. **(Critical)** Wire `prescribedLoad` into `set-entry.ts`'s `addedLoad` chain so a weighted bodyweight exercise's prescribed target actually appears in the field the user types into.
3. **(High)** Rewrite `e2e/offline-workout.spec.ts`'s journey 15 wait to key off the actual snapshot network response (`page.waitForResponse`) rather than two `goto`s and a `start-workout` visibility check, consistent with the "delivery, not the logger" lesson already documented a few lines above it in the same file.
4. **(Medium, optional)** Narrow `prescription` directly in `exercise-card.tsx` instead of asserting `prescription!.kind`.
5. **(Low, optional)** De-duplicate the two identical unit-conversion cases in `tests/unit/set-entry.test.ts`.

## Metrics

- Type Coverage: `tsc --noEmit` clean (strict + `exactOptionalPropertyTypes`); all new optional fields use the `?: X | undefined` convention already in use (`Prescription`, `PrescriptionInput`).
- Test Coverage: `vitest --project unit --project dom` 94 files / 1150 tests pass (independently re-run). Integration and e2e not executed this pass (out of bounds); both read and traced against the engine/component logic.
- Linting Issues: `eslint` clean on all touched files (0 errors, 0 warnings).
- No plan IDs, phase numbers, or audit-finding labels found in any touched source or test file (checked directly).

## Acceptance criteria checklist (from the task)

- (a) Second session prefills the engine's weight: correct for a `strength`-modality exercise in `set-entry.ts`/tested in isolation and in the DOM test that writes the snapshot before mount — **but not proven end-to-end for a snapshot that updates after mount** (Critical #1), and **not true at all for a weighted `bodyweight`-modality exercise**, whose only visible load field (`addedLoad`) never consults the prescription (Critical #2).
- Chip + why sheet: correct — `off`/`null` render neither chip nor why button (tested), the sheet shows `describeTarget` + `renderWhy` (tested and read), and this is unaffected by either Critical finding (both read the raw `prescription` object, not the prefilled field).
- Pain holds: correct and tested at both the domain layer (`from-cyclefit.test.ts`) and through real logged history (`workout-prescriptions.test.ts`'s new pain-hold case).
- (b) Regressions in `setEntryFor` consumers: `entryDiffers` is unaffected (still keys off `variant.fields`, orthogonal to the new prescription source). `set-row.tsx`'s draft re-seeding is one regression risk (Critical #1); `setEntryFor` itself under-serving `addedLoad`/`assistedLoad` is the other (Critical #2).
- (c) Public contracts: snapshot shape's `prescription` field is nullable+defaulted (pre-existing, previously reviewed). `HistorySetRow` gained a required `painFlag`; grepped for other producers/consumers — only `sessions.ts` (producer) and `from-cyclefit.ts`/its test (consumer) exist, no other caller to break.
- (d) Pain rule vs. PRODUCT_SPEC §17 and the doc: matches — "pain blocks progression," neither a hit nor a miss, held rather than deloaded, doc section added and accurate.
- (e) Ghost Button holding a full sentence: consistent with the existing `variant="ghost" className="dim"` idiom already used for `bodyweight-sheet.tsx`'s "Skip · keep…" and `finish-workout.tsx`'s dismiss actions — this is the first inline (`size="sm"`) use of that idiom rather than a full-width sheet button, but it's the same visual language, not a new one.
- (f) TS strict + `exactOptionalPropertyTypes`: clean. No plan IDs/phase numbers/audit labels in code or tests. Comment density and voice match the surrounding file's established style throughout.

## Addendum: independent background pass

A separate, background `/code-review --level high` pass over the same uncommitted tree (not scoped to this task's file list, run concurrently) surfaced two findings, both independently verified by direct code reading before inclusion here:

1. **Corroborated and folded in above as Critical #2** (`set-entry.ts`'s `addedLoad` chain missing `prescribedLoad`) — confirmed correct by reading `modality.ts` (`bodyweight` variant has no `load` field), `next-prescription.ts:326-336` (the belt/vest case explicitly falls through to the normal weight-advancing branches), and `set-entry.ts` itself (only `load:` calls `prescribedLoad`). Also checked its `assistedLoad` claim: assisted work's `weight` is negative, so it routes through the same `weight <= 0` rep-climbing branch as unloaded bodyweight and never produces a real load target — `prescribedLoad`'s existing `weight <= 0` guard would return `null` there regardless, so `assistedLoad` is not an actual gap even though it also lacks a `prescribedLoad` call.
2. **Not new** — `sessions.ts`'s `findExerciseHistory` duplicating `findPreviousPerformance`'s `dense_rank()` scaffolding is the same observation as addendum item #5 in the prior review (`code-reviewer-260905-0220-prescription-snapshot.md`), correctly left open there as a non-blocking cost concern. No new information; not repeated as a separate finding here.

## Unresolved Questions

- None — all six acceptance-criteria checks above were resolved by reading code and tests directly, not left open.

Status: DONE_WITH_CONCERNS
Summary: Clean, well-tested pain-hold rule, why-copy renderer, and docs — but two independent Critical findings both defeat this slice's own acceptance criterion ("second session prefills the engine's weight"): `set-row.tsx`'s re-seed guard silently drops a prescription that arrives after a set row has mounted (exactly the race the new e2e journey 15 exercises without reliably waiting past), and `set-entry.ts` never wires the prescription into the `addedLoad` field, so a weighted bodyweight exercise's prescribed target never appears anywhere on screen even though the chip and why sheet correctly describe it.
Concerns/Blockers: Fix both `set-row.tsx`'s guard and `set-entry.ts`'s `addedLoad` chain, and rewrite the e2e wait to key off actual delivery, before trusting this slice's UI-facing acceptance criteria or journey 15 as a merge gate.
