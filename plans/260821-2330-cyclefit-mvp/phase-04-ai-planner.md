# Phase 4 — AI planner

## Context links

- Parent plan: [`plan.md`](plan.md)
- Decision record: [`docs/IMPLEMENTATION_PLAN.md`](../../docs/IMPLEMENTATION_PLAN.md) — D3, D8, D9 (dep), plus brief §40–44, §51–54
- Depends on: Phase 3 (allowed actions, `composePlan`, `validatePlan`), Phase 0 (gateway shell, `ai_runs`)
- Blocks: Phase 5 (media analysis reuses gateway + untrusted-output discipline), Phase 6

## Overview

- **Date:** 2026-08-21
- **Description:** Wire the planner model through OmniRouter, validate its output so no progression value can be invented, and build the plan-review screen with a real deterministic escape hatch.
- **Priority:** P1
- **Effort:** 12h
- **Implementation status:** pending
- **Review status:** not reviewed

## Key insights

- **The AI emits brief §41's `PlanDraft` in full** — numbers, day structure, day names. Freedom over structure is the point; it is what makes the `experimental` novelty setting meaningful.
- **Every changed value must cite a `progressionActionId` whose `proposedValue` it equals.** That single rule is what keeps §24's "AI does not invent progression values" true while allowing §41's shape. §41 already defines the field and §42 already requires validating allowed progression ids — this is the brief's own mechanism.
- Validation is therefore **load-bearing** (accepted risk, D3). It gets property tests, and the deterministic planner from Phase 3 is the fallback on any failure.
- Unchanged exercises carry values snapshotted from the previous cycle — so "unchanged" is verifiable, not assumed.
- All user-provided text (notes, captions, descriptions) is **data** (brief §52). It goes in a clearly fenced data section, never in an instruction position. Injected instructions can at most select a *different already-allowed* action.
- `ai_runs` records requested vs resolved model when the gateway exposes it, and is not required to (brief §53). This is what makes future model comparison (brief §54) possible without hardcoding a favourite.
- One bounded repair attempt. Not a loop — an unbounded repair loop against a misbehaving model is a cost and latency hazard.

## Requirements

1. `OmniRouterGateway.generateWorkoutPlan` → §41 `PlanDraft`, Zod-parsed.
2. Planner input assembly per brief §40; minimal PII; untrusted content fenced as data (§52).
3. D3 validation: mandatory `progressionActionId` on changed values, proposed-value equality, cited action must be in the set and not `blocked`, plus the full §42 set (reusing Phase 3's `validatePlan`).
4. One bounded repair attempt with machine-readable errors fed back; then fall back to `selectDefaultActions` + `composePlan`.
5. `ai_runs` populated per brief §53.
6. Plan-review screen per brief §44 with Approve / Edit / Reject / Regenerate / **Use deterministic plan**; approval in one transaction.
7. `FakeGateway` produces a valid draft *and* deliberately invalid drafts for tests.
8. `AI_ARCHITECTURE.md` grown; ADR 0003 finalized.

## Architecture

```
CycleMetrics + AllowedActionSet + profile
   ↓ buildPlannerPrompt   — instructions | fenced DATA (notes, prefs)      ← §52
   ↓ AiGateway.generateWorkoutPlan  → OmniRouter /v1/chat/completions
PlanDraft (untrusted)
   ↓ Zod parse                            → fail ─┐
   ↓ validatePlan + citation rules (D3)    → fail ─┤ one repair attempt
   ↓                                              └→ still failing → deterministic fallback
   ↓ user review (diffs, explanations, warnings)
   ↓ approve → one transaction: archive outgoing → activate draft   (D4 ordering)
PostgreSQL          ← AI never writes here directly (§51)
```

## Related code files

| Path | Action | Purpose |
|---|---|---|
| `src/server/ai/schemas/plan-draft.ts` | create | Zod schema for §41 `PlanDraft` |
| `src/server/ai/prompts/planner.ts` | create | Prompt assembly with fenced data section |
| `src/server/ai/prompts/fence.ts` | create | Untrusted-content fencing helper, reused in Phase 5 |
| `src/server/ai/validation/plan-citations.ts` | create | D3 citation + proposed-value equality rules |
| `src/server/ai/gateway/omnirouter-gateway.ts` | modify | Implement `generateWorkoutPlan` |
| `src/server/ai/gateway/fake-gateway.ts` | modify | Valid + invalid fixtures |
| `src/server/ai/run-tracking.ts` | create | `ai_runs` write, latency, hashes, status |
| `src/server/services/ai-planner-service.ts` | create | Orchestrate: prompt → parse → validate → repair → fallback |
| `src/app/api/cycles/[id]/ai-draft/route.ts` | create | `POST` generate AI draft |
| `src/features/reviews/plan-review.tsx` | create | Brief §44 screen; cards/diffs, not a table |
| `src/features/reviews/plan-actions.tsx` | create | Approve / Edit / Reject / Regenerate / Use deterministic |
| `tests/unit/plan-citations.test.ts` | create | Uncited change rejected; mismatched value rejected; blocked action rejected |
| `tests/unit/plan-validation.property.test.ts` | create | No valid draft rejected |
| `tests/integration/ai-fallback.test.ts` | create | Invalid draft ⇒ deterministic fallback, never active |
| `tests/integration/prompt-injection.test.ts` | create | Malicious note cannot escape the data fence |
| `e2e/ai-plan.spec.ts` | create | Flows 10–12 |
| `docs/AI_ARCHITECTURE.md` | modify | Grow from stub |
| `docs/DECISIONS/0003-*.md` | modify | Finalize D3 ADR |

## Implementation steps

1. **Schema.** Zod for §41 `PlanDraft` — `schemaVersion`, `cycleLengthDays: 14`, days with `dayOffset`/`name`/`estimatedMinutes`, exercises with `exerciseId`/`progressionActionId?`/`sets`/`repMin`/`repMax`/`targetRir`/`restSeconds`/`note?`/`sourceType`, `changes[]`, `warnings[]`.
2. **Prompt assembly.** Instructions first; then a clearly delimited data section carrying metrics, the allowed action set (with `blocked` flags visible), equipment, schedule, novelty dial, and approved inspiration exercises. Send **only** what brief §40 lists — no raw notes unless needed, and never pain narrative text.
3. **Citation validation.** For each planned exercise: compare against the previous cycle's prescription; if any of sets/repMin/repMax/targetRir/restSeconds/load differs, require `progressionActionId`, require it to exist in the current set, require `blocked === false`, and require the emitted value to equal the action's `proposedValue`. Unchanged exercises must match the previous snapshot exactly. Unit-test each rejection path.
4. **Gateway method.** `generateWorkoutPlan` against `/v1/chat/completions` using `AI_PLANNER_MODEL`, requesting structured JSON output, with timeout and bounded retry on transport errors only (not on validation failures).
5. **Orchestration + repair.** `ai-planner-service`: build → call → Zod parse → `validatePlan` + citation rules. On failure, one repair call including the machine-readable errors. Still failing ⇒ `selectDefaultActions` + `composePlan`, surfaced in the UI as "deterministic plan used, AI draft rejected" with the reasons. Never silent.
6. **Run tracking.** Write `ai_runs` per brief §53: task, requested + resolved model, provider when exposed, prompt/schema version, timings, latency, status, validation error count, repair attempted, input/output hashes, `user_approved` updated on approval.
7. **Review UI.** Brief §44: previous vs proposed, added/removed/substituted exercises, moved workouts, set/rep/load/RIR/rest changes, inspiration exercises, AI explanations, validation warnings. Approve / Edit / Reject / Regenerate / Use deterministic plan. Approval reuses Phase 3's transaction.
8. **Fake gateway fixtures + docs.** `FakeGateway` returns a valid draft by default and, on request, drafts that are invalid in each specific way (uncited change, value mismatch, blocked action cited, 13 days, duplicate offset). Grow `AI_ARCHITECTURE.md`; finalize ADR 0003.

## Todo list

- [ ] Zod schema for §41 `PlanDraft`
- [ ] Prompt assembly with fenced untrusted data (§52) and §40-only inputs
- [ ] D3 citation + proposed-value-equality validation, all rejection paths tested
- [ ] `OmniRouterGateway.generateWorkoutPlan` (`/v1/chat/completions`, planner role)
- [ ] Orchestration: parse → validate → one repair → deterministic fallback
- [ ] `ai_runs` tracking incl. resolved model when exposed
- [ ] Plan-review screen (§44) + five actions + transactional approval
- [ ] `FakeGateway` valid + per-failure-mode invalid fixtures; `AI_ARCHITECTURE.md`

## Success criteria

- A draft with a changed value and **no** `progressionActionId` is rejected.
- A draft citing an action but emitting a different number is rejected.
- A draft citing a `blocked` action is rejected.
- A draft with 13 days, a duplicate `dayOffset`, or an unknown `exerciseId` is rejected.
- An invalid draft never reaches `active` — proven by integration test.
- Gateway unreachable ⇒ deterministic plan offered, app fully usable, error surfaced not swallowed.
- **Removing every AI env var leaves the whole app usable**, including next-cycle generation.
- A malicious instruction embedded in a workout note does not alter plan structure beyond selecting an already-allowed action (integration test).
- `ai_runs` rows exist for every attempt including failures, with no secrets in any field.
- e2e flows 10–12 green against `FakeGateway`; no test requires OmniRouter.
- `pnpm verify` + `pnpm test:integration` green.

## Risk assessment

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Validation gap lets a bad number through | Medium | **High** | Citation equality is a narrow, exhaustively-tested rule; property test that valid drafts are never rejected; user still approves |
| Model can't reliably produce the schema | Medium | Medium | Structured-output request + one repair + deterministic fallback; never block the user |
| Repair loop becomes unbounded | Low | Medium | Hard limit of one repair attempt, enforced in the service not the prompt |
| Prompt injection via notes/captions | Medium | High | Fenced data section; injected instructions confined to already-allowed actions; dedicated integration test |
| Sensitive data sent to the gateway | Medium | High | Whitelist §40 fields explicitly; no raw pain narrative; review the assembled payload in a test |
| `ai_runs` grows unbounded | Low | Low | Retention note in `AI_ARCHITECTURE.md`; no action in MVP |
| Resolved-model metadata absent | Medium | Low | Treated as optional per §53; comparison degrades, nothing breaks |

## Security considerations

- **AI never writes to the database** (§51). The only write is a user-approved draft through Phase 3's transaction.
- `AI_GATEWAY_API_KEY` stays server-side; never in a client bundle, never in `ai_runs`, never in logs.
- All model output is `unknown` until Zod-parsed. No output field is trusted as an id without existence and ownership checks.
- Untrusted content is fenced as data; instruction/data separation is a tested property, not a convention.
- No arbitrary tool execution and no model-authored SQL. The model returns JSON; the application interprets it.
- Input hashing in `ai_runs` uses content hashes, not raw prompt storage, so sensitive text is not duplicated into an audit table.
- Rate-limit draft generation per user to bound gateway cost and abuse.

## Next steps

Phase 5 — [Inspiration Inbox](phase-05-inspiration.md). Reuses the gateway, the fencing helper, and the
untrusted-output discipline established here.
