# A1 — gates, diff, loads

Wave A, agent A1, plan `260908-1827-review-driven-ai-next-cycle`, phase 1.

## Files created

| File                                              | Lines | Contents                                                                                                               |
| ------------------------------------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------- |
| `src/lib/cycles/plan-diff.ts`                     | 158   | `diffTargetsSchema`, `planDiffChangeSchema`, `planDiffDaySchema`, `planDiffSchema`, `DIFF_TARGET_FIELDS`, types        |
| `src/domain/planning/validate-next-cycle.ts`      | 349   | `validateNextCycle`, `ReviewAction`, `PreviousCycleFor{Gates,Day,Exercise}`, `NextCycleContext`, `previousExerciseFor` |
| `src/domain/planning/apply-action-loads.ts`       | 80    | `applyActionLoads`                                                                                                     |
| `src/domain/planning/diff-plan.ts`                | 306   | `diffPlans`                                                                                                            |
| `tests/unit/planning/validate-next-cycle.test.ts` | 558   | 15 cases                                                                                                               |
| `tests/unit/planning/diff-plan.test.ts`           | 333   | 7 cases                                                                                                                |
| `tests/unit/planning/apply-action-loads.test.ts`  | 245   | 7 cases                                                                                                                |

## Files modified

- `src/domain/planning/validate-first-cycle.ts` — `GateId` widened to `1 | 2 | 3 | 4 | 5 | 7 | 8 | 9 | 11 | 12 | 13`, doc comment on the type says where 11–13 are enforced. Nothing else. No exhaustive map over `GateId` exists anywhere in `src/` (only `GateError.gate`, the local `Fail` signature and `plan-drafts.ts`'s `validationErrors?: GateError[]`), so no copy table needed fixing.

## Gate rules as implemented

`validateNextCycle(draft, context)` runs `validateFirstCycle(draft, context)` first and returns its result unchanged when it fails (verified by a test: an out-of-pool row carrying an unauthorised set count reports gate 3 only). Otherwise gates 11–13 append `GateError { gate, path, message }` rows; a non-empty list becomes `{ ok: false, errors }`, else the first-cycle success (plan + warnings) is returned as-is.

**Gate 13.** `sourceType` must be `"established"` or `"progression"`. Path `days[i].exercises[j].sourceType`. Checked for every row, action-named or not.

**Gate 12** (rows with a non-null `allowedActionId`), path always `days[i].exercises[j].allowedActionId`:

1. id must be in `context.actions` **and unblocked** — a blocked id fails identically to a forged one;
2. the action's `exerciseId` must equal the row's `exerciseId`;
3. the same id may not appear twice within one day (across days it may: the deterministic builder reuses one decision on both of an exercise's days).

Failures 1 and 2 `continue` — gate 11 is skipped for that row, since a forged or misattributed action gives no baseline to compare targets against. Failure 3 still runs gate 11.

**Gate 11, rows that named an action.** For each of `sets`, `repMin`, `repMax`, `targetDurationSeconds`: `expected = action.proposed[field] ?? previousRow[field]`; the row's value must equal it. `expected === null` (the action proposes nothing and last cycle carried nothing) means the row must carry nothing either — an invented target fails. The field is skipped only when the action proposes nothing _and_ the exercise has no previous row at all. Path is the offending field, e.g. `days[3].exercises[1].sets`.

Previous-row matching (`previousExerciseFor`, exported and shared with the load rule): same `dayOffset` first, else the first occurrence by ascending offset.

**Gate 11, rows with `allowedActionId: null`.** Allowed only when the row's day of the previous cycle holds an exercise that (a) is the subject of an unblocked `substitute_exercise` action, (b) is absent from the **whole** draft, and (c) has not already backed another replacement on this day. Otherwise `days[i].exercises[j].allowedActionId` fails. When a replacement is authorised, `sets` may not exceed the replaced row's `sets` (path `.sets`) and `repMax` may not exceed the replaced row's `repMax` (path `.repMax`); a null on the replaced side is not a ceiling.

**Loads.** `applyActionLoads(draft, actions, previous)` returns a new payload (input untouched, pinned by a test). Per row: no previous counterpart, or a counterpart with `targetLoadKg === null` → `targetLoadKg: null`. Otherwise the named action's `proposed.targetLoad` when that action is unblocked and its kind is `increase_weight`/`decrease_weight`, converted with `toKilograms(value, previous.unit)` (the same crossing `buildDeterministicDraft` makes, imported from `@/lib/workouts/load-units` rather than duplicated); else last cycle's kilograms. A `keep` whose bundle carries the current load, a blocked increase, an unknown id and a plank whose engine-prescribed belt weight is 2.5 kg all fall back to (or stay at) the previous value.

**Diff.** `diffPlans(previous, next, names, actionKinds?)`. Both payloads `PlanDraftPayload`-shaped, `previous` already rotated. Days emitted in ascending offset over the union of both sides' offsets; changes in draft order, then that day's removals. `kept` when no `DIFF_TARGET_FIELDS` value differs, `targets` with `fields` in `DIFF_TARGET_FIELDS` order otherwise, `moved` when the row is absent from its previous day and present on another day of the **same 7-day block** (unclaimed, and vacated there), `added`/`removed` otherwise. A move is stated once, at the arrival day; the departure day stays silent. Day kind: rest flip wins (`rest_to_workout`/`workout_to_rest`), else `changed` when any change is not `kept`, else `kept`; a day present on only one side is `added`/`removed`. `summary` counts changes exactly, `changed` counting `targets`.

## Deviations from plan.md, and why

1. **`ReviewAction` carries `blocked: boolean`** on top of the listed subset. Gates 11 and 12 are specified in terms of _unblocked_ actions, and the listed fields cannot express that. Still a structural subset of `AllowedActionView`.
2. **`PreviousCycleForGates` carries `unit: Unit`.** `TargetBundle.targetLoad` is in the user's unit and plan rows store kilograms; with `applyActionLoads(draft, actions, previous)` fixed at three arguments, the unit has nowhere else to live. No gate reads it.
3. **`diffPlans` takes four positional arguments** (`previous, next, names, actionKinds?`). `plan.md`'s two-argument form cannot supply names; `actionKinds` is optional because the plan's `allowedActionKind` is not derivable from two payloads.
4. **"absent from the draft" read globally**, not per day: a replacement is authorised only when the substituted exercise is gone from the whole fortnight. The stricter reading of the two the plan's wording allows; an exercise trained twice must therefore be substituted on both days.
5. **One substitution backs one replacement per day**, tracked so two new rows need two offered substitutions. Not stated in the plan; without it a single offer authorises unbounded added volume.
6. **Gate 11 also refuses a target nothing named** (expected null, row states a value). Implied by "must equal the previous cycle's value where the action proposes nothing"; spelled out because it is the branch that stops invented fields.
7. **Day-level `added`/`removed` diff kinds are implemented** (an offset on one side only). Unreachable for two well-formed fourteen-day payloads, but both kinds are in the plan's union and the alternative was throwing.
8. **`PlanDiffChange["targets"].fields` is typed as `DiffTargetField[]`** rather than `string[]` — same JSON, and it cannot name a field the targets object does not have.
9. `previousExerciseFor` is exported from `validate-next-cycle.ts` so the load rule matches previous rows the same way the gates do (one matcher, not two).

## Commands run

| Command                                              | Result                                                                     |
| ---------------------------------------------------- | -------------------------------------------------------------------------- |
| `pnpm typecheck`                                     | clean (last run after A2's concurrent edits landed)                        |
| `pnpm lint`                                          | clean, whole tree                                                          |
| `pnpm prettier --check <8 owned files>`              | clean (`--write` was applied to 4 of them first)                           |
| `pnpm vitest run --project unit tests/unit/planning` | 3 files, **29 tests passed**                                               |
| `pnpm vitest run --project unit`                     | 97 files, **1484 tests passed** (no regression from the `GateId` widening) |

No build, no Playwright, no integration project, no commits, no staging. Only the files listed above were touched.

Case coverage, `validate-next-cycle.test.ts` (15): compliant draft passes; per-day baseline kept for a hold that proposes no set count; over-cap `sets`; rep range the action never proposed; target neither action nor previous cycle named; forged id; wrong-exercise id; blocked id; id reused on one day; authorised replacement passes; replacement with no substitution offered; replacement that keeps the exercise it claims to replace; replacement above the replaced row's sets; `sourceType: "inspiration"`; first-cycle failure short-circuits.

## Open questions for phase 2

1. **`ReviewAction.proposed` arrives parsed.** Phase 2 must `JSON`-parse/zod-parse `allowed_actions.proposed` into `TargetBundle | null` before calling (the same `strictObject({ sets, repMin, repMax, targetLoad, targetDurationSeconds })` shape `src/domain/review/next-cycle.ts` uses). Day- and cycle-scope rows carry `DayPlacement`/`DayLength`/`CycleRest`, not a bundle: hand those over as `proposed: null` or filter them out — no gate reads them, and `workoutDayId` is carried only so the type stays a subset of the view.
2. **`PreviousCycleForGates.days[].dayOffset` must already be rotated** by the same `phaseShift`/`rotatePreviousCycle` the prompt uses, and `targetLoadKg` must be kilograms as a number (the column comes back as `numeric` text). Rest days may be passed through with empty `exercises`.
3. **Diff inputs.** `diffPlans` needs the previous cycle as a rotated `PlanDraftPayload` — the same rotated structure the prompt is built from, converted to payload shape — plus `names` (exerciseId → name, from the candidate/catalog read the prompt already does) and `actionKinds` (allowedActionId → `action`).
4. **Order in the service:** gate the raw model draft (no loads), then `applyActionLoads`, then `diffPlans` on the loaded payload, so the stored diff shows the weights the user will see.
5. **Activation re-check has no entry point yet.** `validateNextCycle` takes a `PlanDraftPayload`; `revalidateStoredCycle` takes a `CyclePlan`. For "activation runs the review gates again", B1 needs either to rebuild a payload from the stored tree (`allowedActionId` and `sourceType` are on `planned_exercises`, so it is reconstructible) or an added `revalidateStoredNextCycle` export here. Deliberately not added: this file's scope in the phase lists `validateNextCycle` only, and the choice belongs with whoever owns `cycle-activation.ts`.
6. **Cross-check test not written.** Phase 1's success criteria leaves "the fake gateway's review-mode draft passes `validateNextCycle`" to A1-after-A2 or to the controller. A2's `fake-gateway.ts` was still uncommitted and changing while this ran, and it is not an A1 file — the controller should add that test once A2 reports.

Status: DONE
Summary: Gates 11–13, the load rule, the pure diff and the shared `plan-diff` contract are implemented with 29 unit tests; typecheck, lint, prettier and the whole unit project (1484 tests) are green.
Concerns/Blockers: Two type shapes needed one field each beyond the phase's list (`ReviewAction.blocked`, `PreviousCycleForGates.unit`) or the "unblocked" and kilogram rules were not expressible; the activation-time re-check has no entry point in this module by design (open question 5).
