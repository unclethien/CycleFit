# Inspiration inbox — planner side (phase 2, B2)

Wave A, agent B2. Review offer, gates 11–13, prompt block, diff source type.

## What shipped

`src/lib/reviews/contract.ts`

- `REASON_CODES` gains `no_inspiration_approved` and `inspiration_available`;
  `inspiration_pipeline_absent` kept (stored reviews still parse; nothing issues it now).
- `inspirationProposalSchema` / `InspirationProposal`:
  `{ exercises: { exerciseId (uuid), name, sets, repMin, repMax }[] }`, strict, integers.
  It is the payload of an unblocked `introduce_inspiration_exercise`'s `proposed`.
  Note: there was **no existing per-action proposal union** in this module (`proposed` is
  `unknown` by contract and each producer/consumer parses locally, e.g.
  `targetBundleSchema` in `deterministic-plan.ts`), so the schema is exported standalone
  rather than added to a union that does not exist.

`src/domain/review/allowed-actions.ts`

- `InspirationApproval = { exerciseId; name; suggestedRepMin: number|null; suggestedRepMax: number|null }`.
- `AssembleAllowedActionsInput.inspiration?: readonly InspirationApproval[] | undefined`
  (optional so `cycle-review.ts`, owned by C1, keeps compiling; omitted reads as none).
- Empty → cycle-scope action blocked, `reasonCode: "no_inspiration_approved"`, `proposed: null`.
  Non-empty → unblocked, `reasonCode: "inspiration_available"`, `proposed` = every approval
  with `sets: 2` and reps clamped: suggestion rounded into 5..20, missing suggestion → 8..12,
  and `repMax = max(repMin, repMax)` so an inverted suggestion still yields a usable range.

`src/domain/review/explanations.ts`

- `ExplanationArgs.inspirationCount`; templates for both new codes. The available sentence
  names the count ("You have 2 exercises approved in your inspiration inbox…") and still
  reads without one. Exhaustiveness test unchanged and green.

`src/domain/planning/contract.ts`

- `InspirationOfferPrompt = { actionId; exerciseId; name; sets; repMin; repMax }`.
- `ReviewPromptData.inspiration: InspirationOfferPrompt[]` (required).

`src/domain/planning/validate-next-cycle.ts`

- `InspirationOfferTargets = { sets; repMin; repMax }`,
  `NextCycleInspirationOffer = { actionId: string; exercises: ReadonlyMap<string, InspirationOfferTargets> }`,
  `NextCycleContext.inspiration?: NextCycleInspirationOffer | null | undefined`.
- Gate 13 is now a real check. A `sourceType: "inspiration"` row passes only when: an offer
  exists, the exercise is in it, `allowedActionId === offer.actionId`, `sets ≤` offered,
  `repMin ≥` and `repMax ≤` offered (a null rep bound fails), no `targetDurationSeconds`,
  and the exercise appears at most once per plan week (offsets 0–6, 7–13). Unknown source
  strings still fail gate 13 with the source-type message.
- Gate 11: an inspiration row is routed to gate 13 instead of `checkReplacement`, so it is
  never asked to be a substitution. Every other row keeps today's rules.
- Gate 12: the inspiration action id counts against `usedActionIds`, so one decision still
  authorises one row per day (gate 12 error). A non-inspiration row citing the cycle-scope
  action id still fails gate 12 through the existing "belongs to no exercise" rule.

`src/server/ai/prompts/next-cycle-v1.ts`

- Rule 8 gains the inspiration sentence (one per week, cite the block's `actionId`,
  `sourceType: "inspiration"`, copy sets and range, no duration).
- Fourth data block `label="inspiration"`, one line of JSON, rendered only when non-empty;
  each `name` passes through `sanitizeUserText`. `inspiration` is destructured out of the
  `review` block so it is not carried twice.

`src/lib/cycles/plan-diff.ts` / `src/domain/planning/diff-plan.ts`

- `added` change gains `sourceType: z.enum(PLANNED_EXERCISE_SOURCES).optional()`;
  `PLAN_DIFF_SCHEMA_VERSION` stays 1 and every other change kind is untouched.
- `diffPlans` fills it from the draft row when the row's source is one the contract names,
  and omits it otherwise (an unknown string would only stop the whole diff parsing).
  Consequence: added rows now also carry `"established"` / `"progression"`; the pinned diff
  fixture in `tests/unit/planning/diff-plan.test.ts` was updated for that one line.

`src/server/services/ai-next-cycle.ts`

- One added line: `inspiration: []` in `reviewPromptData`. No other change (the gate context
  needed none because `NextCycleContext.inspiration` is optional).

## Tests

- `tests/unit/planning/validate-next-cycle.test.ts`: new `describe` for the inbox route —
  accepted on the offer's terms, accepted once in each week, and one failure each for no
  offer, an unapproved exercise, another decision or none, an extra set, a narrow/wide/absent
  rep bound, a row turned into a timed one, twice in one week, the same decision twice on a
  day (gates 12 + 13), an established row claiming the inspiration decision (gate 12), and a
  substitution beside an inspiration row still passing. The old "refuses an inspiration
  exercise outright" case became the "review approved nothing" case.
- `tests/unit/review/allowed-actions.test.ts`: blocked with `no_inspiration_approved`; three
  approvals → unblocked, `proposed` parses through `inspirationProposalSchema` with sets 2 and
  clamped reps, explanation names the count; one approval reads in the singular.
- `tests/unit/reviews/contract.test.ts`: proposal round-trips (and inside an
  `allowedActionViewSchema` row); four malformed offers refused; the old reason code still
  parses on its own and inside a stored review.
- `tests/unit/next-cycle-prompt.test.ts`: inspiration block round-trips through `JSON.parse`,
  absent when empty, rules text mentions it, fence stripped from an offer's name, and the
  review block no longer repeats the offer. Its `messagesFor` helper now reads a turn's text
  through a small `textOf` (B1's `ChatMessage.content` is `string | ContentPart[]`).
- `tests/unit/planning/diff-plan.test.ts`: `added` carries `sourceType: "inspiration"`, an
  unknown source is omitted and the diff still parses.
- `tests/unit/plan-draft-schema.test.ts` and `tests/dom/plan-diff-panel.test.tsx`: untouched;
  nothing in the schema change forced a fixture edit.

## Commands

| Command                                       | Result                                                           |
| --------------------------------------------- | ---------------------------------------------------------------- |
| `npx vitest run --project unit --project dom` | 167 files, 2310 tests passed                                     |
| `npx tsc --noEmit -p tsconfig.json`           | clean (whole repo, including the other agents' work in the tree) |
| `npx eslint src tests`                        | clean                                                            |
| `npx prettier --check` (my files)             | clean (two test files needed `--write` first)                    |

No commits, no staging. No build, Playwright, integration project or `pnpm verify` run.

## Names B1 and C1 depend on

From `@/lib/reviews/contract`:
`REASON_CODES` (+ `no_inspiration_approved`, `inspiration_available`),
`inspirationProposalSchema`, `InspirationProposal`.

From `@/domain/review/allowed-actions`:
`InspirationApproval`, `AssembleAllowedActionsInput.inspiration`.

From `@/domain/planning/contract`:
`InspirationOfferPrompt` (`actionId`, `exerciseId`, `name`, `sets`, `repMin`, `repMax`),
`ReviewPromptData.inspiration`.

From `@/domain/planning/validate-next-cycle`:
`InspirationOfferTargets`, `NextCycleInspirationOffer`, `NextCycleContext.inspiration`.

From `@/lib/cycles/plan-diff`: the `added` change's optional `sourceType`.

## Deviations and things for the controller

1. **`NextCycleContext.inspiration` is optional (`?: … | null | undefined`), not required.**
   plan.md writes it as a required field, but `cycle-activation.ts` (C1's file, phase 3) also
   builds a `NextCycleContext`, and making it required would have left a typecheck error in a
   file I may not edit. Optional is fail-closed: an absent offer refuses every inspiration
   row, which is exactly today's shipped behaviour. C1 still passes it from both callers.
2. **`AssembleAllowedActionsInput.inspiration` is optional** for the same reason
   (`cycle-review.ts` is C1's), as my task specified.
3. **`InspirationApproval` is not re-exported from `src/domain/review/index.ts`** — that file
   is outside my ownership. C1 should either import it from `@/domain/review/allowed-actions`
   or add the re-export when wiring `listApprovedInspirationExercises`.
4. **`diffPlans` now emits `sourceType` on every `added` change**, not only inspiration ones
   ("fills it from the draft row"). Stored diffs written before this parse unchanged.
5. **An approved exercise whose modality is `timed`, `isometric`, `distance` or `cardio`
   cannot be planned.** The offer is always stated in sets and repetitions (plan.md fixes the
   proposal shape that way), and gate 7 refuses a rep range on those variants
   (`src/lib/workouts/modality.ts`), so the draft row fails the first gate wall. The inbox can
   still approve such an exercise into the library; only the AI planner route is closed to it.
   Left as-is because changing the proposal shape is a plan-level decision, not this phase's.
   The same fact makes gate 13's duration rule a belt rather than the only guard: a strength
   row carrying a duration is caught by gate 7 first, so the unit test for that rule uses a
   cardio candidate where gate 7 permits the duration and gate 13 does the refusing.
6. **`docs/AI_SAFETY.md` gate 13 and `docs/PRODUCT_SPEC.md` §16/§18 still say inspiration is
   refused outright and the action always blocked.** Docs are C2's ownership (phase 4); the
   code no longer matches them.
7. Noticed but not touched: `deterministic-plan.ts` and `next-cycle.ts` each keep their own
   copy of a `targetBundleSchema` for parsing `AllowedActionView.proposed`.

Status: DONE
Summary: The review now offers approved inspiration exercises at clamped targets, gate 13
checks an inspiration draft row against that offer (with gates 11 and 12 amended around it),
the prompt carries the offer as a fenced one-line block, and an added diff change names its
source; unit + dom, typecheck, lint and prettier are green.
Concerns/Blockers: `NextCycleContext.inspiration` and the assembler's `inspiration` are
optional rather than required so C1's untouched files still typecheck (both default to a
fail-closed "nothing approved"); an approved timed or cardio exercise cannot reach a plan
because the offer is stated in repetitions and gate 7 refuses those on such modalities.
