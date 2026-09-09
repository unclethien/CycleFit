# AI next cycle — generation service, routes, activation

Agent B1. Model-written next cycle: service, endpoints, shared next-cycle
plumbing, and the review re-gate at approval.

## Files

Created:

| File                                                   | Lines |
| ------------------------------------------------------ | ----- |
| `src/server/services/ai-next-cycle.ts`                 | 449   |
| `src/app/api/cycles/[cycleId]/review/ai-plan/route.ts` | 112   |
| `tests/integration/ai-next-cycle.test.ts`              | 728   |
| `tests/unit/ai-next-cycle-route.test.ts`               | 133   |

Modified (net lines):

| File                                                              | ±                                             |
| ----------------------------------------------------------------- | --------------------------------------------- |
| `src/server/services/deterministic-plan.ts`                       | +474/-71 (now the shared next-cycle plumbing) |
| `src/server/services/cycle-activation.ts`                         | +85                                           |
| `src/lib/reviews/contract.ts`                                     | +66                                           |
| `src/domain/review/next-cycle.ts`                                 | +64 (rotation helper extracted)               |
| `src/server/repositories/cycle-editor.ts`                         | +56                                           |
| `src/lib/reviews/review-client.ts`                                | +47                                           |
| `src/server/repositories/reviews.ts`                              | +46                                           |
| `src/server/repositories/plan-drafts.ts`                          | +26                                           |
| `src/app/api/cycles/[cycleId]/review/deterministic-plan/route.ts` | +23                                           |
| `src/domain/review/index.ts`                                      | +8                                            |

No file outside the phase's ownership list was touched.

## Response shapes

`POST /api/cycles/[cycleId]/review/ai-plan`, body `{ regenerate?: boolean }`
(absent body accepted; defaults false; unknown keys rejected):

- 200 `{ cycleId, existing, source: "ai" | "deterministic", summary, warnings, fallbackReason }`
  — validated against `nextCycleResultSchema` on the way out. 200 and not 201
  even for a new draft: `existing` is what says whether anything was written.
- refusal `{ reason, error: { code, message } }` with the status `apiError`
  gives that code:
  - 404 `not_found`
  - 400 `invalid` (also the answer to an unreadable body, without calling the
    service)
  - 409 `no_review`, `stale_review`, `already_active`, `draft_exists`,
    `not_onboarded`, `ai_disabled`

The refusal enum has **eight** members, two more than the phase text named:
`draft_exists` (a draft planned from something else is waiting — pre-existing
behaviour of the deterministic gate, now shared) and `not_found` / `invalid`
which are not 409s. `nextCycleRefusalSchema` in `src/lib/reviews/contract.ts`
covers all of them and is a non-strict object so it still parses the refusal
body with its `error` envelope beside `reason`.

`POST /api/cycles/[cycleId]/review/deterministic-plan` now accepts
`{ replaceDraft?: boolean }`. Its success body is unchanged
(`{ cycleId, existing }`). With `replaceDraft: true` the draft cycle planned
from this review is deleted and its `plan_drafts` row marked `superseded` in
the same transaction that writes the replacement.

Client (`src/lib/reviews/review-client.ts`): `postAiPlan(cycleId, { regenerate }, signal)`
and `postDeterministicPlan(cycleId, { replaceDraft }, signal)`. Both reject with
`HttpError` on a refusal — they do not return a refusal union — because
`fetchJson` throws on non-2xx and a second convention would be a second thing to
remember. `createDeterministicPlan` is kept and now delegates to
`postDeterministicPlan`, so C1's existing `review-screen.tsx` call site is
untouched.

## Where `fallbackReason` lives

**In the response only. It is not persisted, and it is not on
`PlanDraftDigest`.**

`NEXT_CYCLE_FALLBACK_REASONS` = `model_unavailable` (any gateway outcome other
than ok or failed_validation), `invalid_output` (failed_validation / schema),
`failed_gates` (our gates refused the model's plan).

No existing `plan_drafts` column fits it without a migration, and the phase
forbids one:

- `validation_errors` holds `GateError[]` and existing assertions read it as
  that; reshaping it would break them and would lie about a fallback that
  happened because the model was unreachable (no gate errors exist).
- `ai_run_id` is null on the deterministic fallback draft by design — the draft
  that gets stored was not written by a run.
- `payload` and `diff` are strict schemas; adding a field means a schema change
  callers parse with.
- Prefixing `warnings` was explicitly ruled out.

Consequence for C1 and the controller: the reason is available on the
generation response (so the screen can say "the AI planner was unavailable, so
this is the engine's plan" right after the click) but it is **not** readable
later from a re-render or a page load. If it must survive a refresh, that needs
a migration in a follow-up phase.

`readDraftDigest` / `PlanDraftDigest` are unchanged (`{ summary, warnings }`).

## How activation re-gates

`activateDraftCycle` (`src/server/services/cycle-activation.ts`) keeps its
existing `revalidateStoredCycle` pass and then, still inside the same
transaction and still only when `cycle.planDraftId !== null`, calls the new
private `stillEnactsItsReview`. It:

1. reads `plan_drafts.cycle_review_id` and `payload` for the draft;
2. returns true immediately when `cycle_review_id` is null (a first cycle has no
   review to disagree with) — a manual cycle never reaches here at all;
3. parses the payload with `storedPlanDraftSchema` and refuses if it will not
   parse (an unanswerable safety question is a failed one);
4. loads the review by id (`findReviewById`) and the reviewed cycle's evidence
   (`findReviewEvidence`), refusing if either is gone;
5. runs `validateNextCycle` with `planning.gates`, the draft cycle's `startsOn`,
   `gateActionsOf(review.actions)` and
   `previousCycleForGates(rotatePreviousCycle(evidence.structure, startsOn))`.

A refusal is the existing `{ ok: false, reason: "invalid" }` outcome, so the
activate endpoint's "no longer fits" answer covers it with no route change.

**It gates the stored draft payload, not the plan tree.** `allowedActionId` is
not a column on `planned_exercises` (only `sourceType` and the targets are), so
the rows cannot say which decision they enacted; gating them would fail gate 11
for every review draft. It also means a user's own edits to a draft cycle stay
out of these gates, which judge what the generator proposed — which is what the
gates are for.

## Other contract-visible changes

- `EditableCycle` gains `previousCycleId: string | null` and
  `diff: PlanDiff | null` (read from the draft's `diff` column through a lenient
  parse that never throws).
- `insertDraft` gains `diff?: PlanDiff | null`, and **both** planners write it,
  so "what changed" is a property of the plan and not of who wrote it.
- `createCycle` takes an optional `TransactionRunner`, so the draft row, the
  superseding of a replaced draft and the new cycle land in one commit.
- `rotatePreviousCycle` is exported from `@/domain/review` and is now the single
  source of the rotation feeding the prompt, the gates and the diff.
- `findReviewActions` and `findReviewById` added to the reviews repository.

## Commands

| Command                                                                                                                                               | Result                         |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `pnpm typecheck`                                                                                                                                      | pass                           |
| `pnpm lint`                                                                                                                                           | pass                           |
| `pnpm prettier --write` on the 14 owned files                                                                                                         | pass                           |
| `pnpm vitest run --project unit`                                                                                                                      | 98 files, 1494 tests, all pass |
| `pnpm vitest run --project integration` for `ai-next-cycle`, `deterministic-next-cycle`, `cycle-review`, `first-cycle-generation`, `plan-replacement` | 5 files, 75 tests, all pass    |

No build, no Playwright, no commits, no staging.

## Integration coverage

15 cases in `tests/integration/ai-next-cycle.test.ts`: the model's plan kept and
attributed (draft `ai_run_id` + `cycle_review_id`, `diff` parses with
`planDiffSchema` and has 14 days, `ai_runs` `succeeded`, cycle `source: "ai"` and
`previous_cycle_id` set, fortnight reproduced); a forged action id recorded as an
`invalid` draft then the engine's plan stored with `failed_gates`; the fake's
`over_cap` fault likewise; `timeout` → `model_unavailable` with no refused draft
to record; `zod` → `invalid_output`; `existing: true` on a second call, matching
summary and warnings; `regenerate` producing a new cycle with the old draft
`superseded` and its cycle gone; `ai_disabled` when no gateway is bound; both
route-level status paths; the deterministic route's `replaceDraft` swap; the AI
draft going live and closing the fortnight it followed; and activation refusing
after every action on the review is blocked.

The forged-action case is a locally subclassed `FakeGateway` that rewrites one
`allowedActionId` after the real (network-free) call, keeping the honest
`ai_runs` row. `FakeGateway.misbehaved` only implements `outside_pool` and
`over_cap` for plan generation — `forged_action` is coach-only — and that file
belongs to another agent.

## Concerns

- `fallbackReason` is response-only, as above.
- A previous-cycle group echoed verbatim into the prompt can fail the group gate
  if its member set counts moved; the result is a fall back to the deterministic
  plan, which is correct but loses the model's plan. Not reachable in the
  fixtures (`templateFirstCycle` emits no groups).

Status: DONE_WITH_CONCERNS
Summary: The model-written next cycle ships end to end — service, both routes,
the shared gating and storage plumbing, and a review re-gate at approval — with
15 new integration cases and 7 route unit cases green alongside the four
neighbouring integration suites.
Concerns: `fallbackReason` cannot be persisted without a migration, so it is
returned by the service and the endpoint but is not readable after a page
reload; a follow-up phase needs a column if the screen must survive a refresh.
