# A2 — input block, prompt, gateway, doubles

## Files created

- `src/server/ai/prompts/next-cycle-v1.ts` — `NEXT_CYCLE_PROMPT_VERSION = "next-cycle-v1"`, `buildNextCycleMessages(input)`.
- `src/server/ai/prompts/plan-rules.ts` — the prompt pieces both modes share, extracted out of `first-cycle-v1.ts`: `scheduleAndTargetRules(profile)` (rules 1–5), `setAndBudgetRules()` (groups, plannedSets, rule 7 + its paragraph), `strategyAndLanguageRules()` (rules 9, 10), `UNTRUSTED_DATA_NOTE`, `trainableOffsets(startsOn, availableDays)`, `candidatesBlock(candidates)`.
- `tests/unit/next-cycle-prompt.test.ts` — 10 tests.

## Files modified

- `src/domain/planning/contract.ts` — added `OfferedActionPrompt`, `PreviousCycleExercisePrompt`, `PreviousCyclePromptData`, `ReviewPromptData` exactly as `plan.md` fixes them, plus `review?: ReviewPromptData | undefined` on `PlanGenerationInput`. `planDraftSchema` untouched; the model still cannot write `targetLoadKg`.
- `src/server/ai/prompts/first-cycle-v1.ts` — now imports the shared pieces from `plan-rules.ts`; keeps its own rule 6 and rule 8 lines. Output is byte-identical (existing `first-cycle-prompt.test.ts` passes unchanged, including the injection/escape assertions).
- `src/server/ai/gateway/omnirouter-gateway.ts` — `generateWorkoutPlan` picks the prompt pair before opening the run row: `cycleReviewId !== null` → `buildNextCycleMessages` + `NEXT_CYCLE_PROMPT_VERSION`, else the first-cycle pair. Missing `review` in review mode throws before `startRun`, so no run is left running. No transport, policy, hash or accounting change.
- `src/server/ai/gateway/fake-gateway.ts` — review-mode `adaptedCycle`, `failWith: "over_cap"`, and the fault split (`isTransportFault` / `OUTPUT_FAULTS`) that replaces the two inline `!== "outside_pool" && !== "forged_action"` checks in both `generateWorkoutPlan` and `coachReply`.
- `e2e/support/model-stub.mjs` — `next_cycle_plan` scenario, `untrustedJson(prompt, label)`, `nextCyclePlan`/`adaptedExercise`, `notJson()` shared with the existing `not_json` scenario, header documents the scenario.
- `tests/unit/fake-gateway.test.ts` — new `FakeGateway in review mode` block (6 tests) and an `over_cap` test in the failure-seams block. Every pre-existing assertion untouched and green.
- `tests/unit/omnirouter-gateway.test.ts` — `REVIEW_INPUT` fixture, `promptOf(body)` helper, and three tests: first-cycle prompt when no review, next-cycle prompt + recorded `next-cycle-v1` when there is one (asserted on the request body the fake fetch received), and the throw with no `review` block.

## The prompt's user message (order fixed, phase 2 assembles the data)

1. `The cycle starts on <startsOn>, which is day offset 0.`
2. trainable day offsets (shared helper)
3. `Minute budget for a training day: <n>.`
4. `<user-data label="profile">` … pretty JSON from `firstCycleProfileData` … `</user-data>`
5. `<user-data label="review">` … pretty JSON of `ReviewPromptData` minus `previousCycle` … `</user-data>`
6. `<user-data label="previous-cycle">` … `JSON.stringify(previousCycle)` **on one line** … `</user-data>`
7. `<user-data label="candidates">` … the same candidate lines as the first-cycle prompt … `</user-data>`

`allowedActions` is not rendered separately: the unblocked actions travel inside `previousCycle.days[].exercises[].offeredActions`, so each id appears exactly once in the message.

System message: the same numbered rules as the first-cycle prompt (1–5, 7 with its paragraphs, 9, 10) with a review-mode rule 6 (no load: the app carries the weight over from the action) and rule 8 replaced by the allowedActionId/copy-the-proposal/substitute/`sourceType`/once-per-day rule. Untrusted-data sentence unchanged.

## Stub extraction rule (exact)

```js
const open = `<user-data label="${label}">`; // e.g. label = "previous-cycle"
start = prompt.indexOf(open); // null when absent
end = prompt.indexOf("</user-data>", start + open.length);
JSON.parse(prompt.slice(start + open.length, end).trim());
```

The prompt is the concatenation of every message's `content` joined with `\n`. The stub reads two blocks: `previous-cycle` (required — absent ⇒ it answers the `not_json` body `"I am afraid I cannot do that."`) and `profile` (for `effortScale`; anything other than `"rpe"` is treated as `rir`). The previous cycle is written on one line precisely so `slice + trim` is the whole value.

Verified out of band: the stub was spawned on port 3399, given `{ kind: "next_cycle_plan" }` and a prompt in this exact form; it answered a `schemaVersion: 2` payload with the rep range moved to the action's proposal, `sourceType: "progression"` on that row, `established` + `allowedActionId: null` on the row with no offered action, groups and rest day reproduced. A prompt with no block answered the `not_json` body.

## Review-mode rules (identical in `FakeGateway.adaptedCycle` and the stub)

- Days sorted by `dayOffset`; `dayOffset`, `name`, `isRest`, `groups` and exercise order reproduced verbatim. Rest days keep an empty exercise list.
- `allowedActionId = offeredActions[0]?.id ?? null` (the engine puts its progression move first).
- Targets: `proposed?.<field> ?? previous.<field>` for `sets`, `repMin`, `repMax`, `targetDurationSeconds`; `sets` floored at 1. A `proposed: null` action (keep/no_change/substitute) therefore changes nothing.
- `sourceType: "progression"` when any of those four actually moved, else `"established"` — not derived from the action's name.
- `restSeconds` copied (`?? 0`), `progressionStrategy` copied, `groupId` copied, `plannedSets: null`, effort per `profile.effortScale` (`rir` ⇒ `targetRir` kept and `targetRpe` null, `rpe` ⇒ the reverse).
- Explanation: `Fake plan: applying "<kind>".` or `Fake plan: kept as it was.` (stub wording differs, it is user-facing prose). Fake summary: `Generated by FakeGateway. The same <n> days as last cycle, applying <k> of the engine's actions.` `warnings: []`, `cycleTitle: "Fake adapted cycle"`.
- No `review` block in review mode ⇒ the old round-robin `adaptedCycle` is used unchanged, so every existing test holds.
- `failWith: "over_cap"` produces the honest plan, then adds one set to the first exercise that carries an `allowedActionId`.

## What phase 2 must know

- `PlanGenerationInput.review` is required whenever `cycleReviewId !== null`. `OmniRouterGateway.generateWorkoutPlan` throws (plain `Error`) before opening the run row: _"generateWorkoutPlan was given a cycleReviewId with no `review` block; the next-cycle prompt cannot be built without it."_ `buildNextCycleMessages` throws its own error mentioning "`review` block" if called directly without one. Neither is a returned failure outcome — it is a caller bug, not a model failure, so it must not trip the deterministic fallback.
- Every `ReviewPromptData` field is rendered; none is optional. `previousCycle.days[].dayOffset` must already be rotated onto the new start (`rotatePreviousCycle`), because the prompt, the gates and the diff all read that number.
- `offeredActions` must contain unblocked actions only, engine progression move first, and `proposed` must be `null` (not a zeroed bundle) for actions that move no target. `proposed` carries no load by contract.
- User-authored names (`days[].name`, `exercises[].name`) are passed through `sanitizeUserText` before the previous cycle is stringified — field by field, not over the rendered JSON, because the marker pattern runs to the next `>` and stripping it from the whole document could swallow the structure between two names. The assembler does not need to sanitize.
- The run row's `prompt_version` is `next-cycle-v1` in review mode; `inputHash` still hashes `startsOn` + allowlisted profile + candidate ids only (unchanged, as instructed).
- Gate note for A1/the cross-check: an exercise the review offered nothing unblocked for gets `allowedActionId: null` while still being present in the previous cycle (the deterministic builder does the same). Gate 11's "new to the plan" branch has to key on absence from the previous day, not on the null id alone, or both the fake's and the deterministic draft fail it.
- The fake and the stub reproduce `groups` verbatim, so a previous cycle whose group members get different set counts from their actions would produce a group whose `rounds` no longer match — the deterministic builder drops such groups; the doubles do not. Keep the cross-check fixture's grouped rows on actions that leave `sets` alone.

## Commands run

- `pnpm typecheck` — clean (run again after A1's files landed: still clean; no errors in any file).
- `pnpm lint` — clean.
- `pnpm prettier --check` on the ten touched files — clean.
- `pnpm vitest run --project unit tests/unit/{next-cycle-prompt,first-cycle-prompt,fake-gateway,omnirouter-gateway}.test.ts` — 4 files, 75 tests, all pass.
- `pnpm vitest run --project unit` (whole project, includes A1's `tests/unit/planning/*`) — 97 files, 1484 tests, all pass.
- Out-of-band stub exercise via a scratchpad Node script (spawned `e2e/support/model-stub.mjs` on port 3399, killed afterwards). No Playwright, no integration, no build, no provider call, no commit.

## Unresolved questions

- None blocking. Two judgement calls to be aware of: the user message carries no separate `allowedActions` block (the phase's spec lists only profile/review/previous-cycle/candidates, and the ids travel with the exercises), and the previous cycle's names are sanitized before stringify (a fence-safety addition to `plan.md`'s literal `JSON.stringify(previousCycle)`).

Status: DONE
Summary: The `review` input block, the `next-cycle-v1` prompt with its shared rule module, the gateway's prompt switch, the fake's review-mode reproduction plus `over_cap`, and the stub's `next_cycle_plan` scenario are in place, with unit tests for each and typecheck/lint/prettier/unit all green.
Concerns/Blockers: Gate 11 must treat a null `allowedActionId` on a row that existed in the previous cycle as "held", not "new"; and the doubles reproduce groups verbatim, so a cross-check fixture that moves a grouped row's set count would fail the group gate rather than the action gates.
