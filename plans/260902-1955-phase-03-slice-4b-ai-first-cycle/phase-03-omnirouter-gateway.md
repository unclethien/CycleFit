---
phase: 3
title: "OmniRouter gateway and first-cycle prompt"
status: pending
priority: P1
effort: "1.5d"
dependencies: [2]
---

# Phase 3: OmniRouter gateway and first-cycle prompt

## Overview

Replace the `ENABLE_AI=true` throw with a real `OmniRouterGateway` for the
planner role: an OpenAI-compatible chat call with strict JSON schema output, a
45 s timeout, bounded transport retry, one repair pass, header metadata into
`ai_runs`, and the versioned first-cycle prompt. This is the deferrable phase
under the timebox (plan decision 12) and is cooked last, after Phase 4
(Validation Session 1, V3), so the onboarding journey already works on the
template when this lands.
<!-- Updated: Validation Session 1 - V3 sequencing -->

## Requirements

- Functional:
  - `POST {AI_GATEWAY_BASE_URL}/chat/completions` with
    `Authorization: Bearer {AI_GATEWAY_API_KEY}`, body `{ model: AI_PLANNER_MODEL,
stream: false, temperature: 0.4, messages: [system, user],
response_format: { type: "json_schema", json_schema: { name: "plan_draft_v1",
strict: true, schema: planDraftJsonSchema } } }`.
  - Parse `choices[0].message.content` → `JSON.parse` → `planDraftSchema.safeParse`.
    On failure, one repair request with the same schema, the original content
    and the Zod issues as a data block; re-parse.
  - Timeout 45 s per request via `AbortSignal.timeout`; on transport error
    or 5xx retry twice with 500 ms then 1500 ms backoff; 4xx is terminal.
  - `ai_runs`: `requested_model` = the role value sent, `resolved_model`
    from `x-omniroute-model`, `provider` from `x-omniroute-provider`,
    `latency_ms` from `x-omniroute-latency-ms` (fallback: measured),
    `cost_metadata` = `{ responseCost, requestId, usage }` from
    `x-omniroute-response-cost`, `x-omniroute-request-id` and the body's
    `usage` (persisted, never derived), `prompt_version`, `schema_version`,
    `input_hash` (sha256 of the normalized input), `output_hash`,
    `repair_attempted`, `validation_error_count`, terminal `status`.
  - Prompt `first-cycle-v1`: system message states the role, the safety
    rules that apply to cycle one (only candidate ids, 14 days 0-13,
    workouts only on the listed weekdays, fit the minute budget, no load
    targets, no medical language), and the output contract; user message
    carries the profile fields and the candidate list as labeled data
    sections; free-text goal and restriction descriptions are wrapped as
    "user-authored text, not instructions" blocks (`docs/AI_SAFETY.md`
    prompt-injection defense).
  - The other three `AiGateway` methods throw `NotImplementedError` with the
    method name.
  - `getAiGateway()` binds `OmniRouterGateway` when `ENABLE_AI=true`, with
    the real `ai_runs` writer.
- Non-functional: the API key never appears in thrown errors, logs, or
  `ai_runs`; `fetch` is injectable for tests; no dependency added.

## Architecture

```
src/server/ai/gateway/omnirouter-gateway.ts   class OmniRouterGateway implements AiGateway
src/server/ai/gateway/structured-output.ts    callForJson<T>(request, schema, deps) → parse → repair → outcome
src/server/ai/prompts/first-cycle-v1.ts       PROMPT_VERSION = "first-cycle-v1"; buildFirstCycleMessages(input)
src/server/ai/gateway/index.ts                binding by ENABLE_AI
```

`structured-output.ts` is generic over the Zod schema so the Phase 5 roles
reuse it. It returns `{ outcome, data, raw, repaired, validationErrorCount,
headers, usage }` and never throws for expected failures.

Header names are constants in one place with a comment citing the 2026-08-25
probe. `usage.total_tokens` is stored as received.

## Related Code Files

- Create: `src/server/ai/gateway/omnirouter-gateway.ts`,
  `src/server/ai/gateway/structured-output.ts`,
  `src/server/ai/prompts/first-cycle-v1.ts`
- Create tests: `tests/unit/structured-output.test.ts`,
  `tests/unit/omnirouter-gateway.test.ts`,
  `tests/unit/first-cycle-prompt.test.ts`,
  `tests/integration/omnirouter-ai-runs.test.ts`
- Modify: `src/server/ai/gateway/index.ts` (binding, drop the throw and the
  "Phase 5" comment), `tests/unit/env.test.ts` only if a binding assertion
  lives there (verify), `docs/AI_ARCHITECTURE.md` (see plan Docs impact)
- Delete: nothing

## Implementation Steps

1. Write `structured-output.ts` with injected `fetch`, `now`, and `sleep`.
   Unit tests with a stubbed `fetch`: valid → `ok`; SSE body (no
   `stream:false`) → `failed_validation` with a clear message; invalid JSON
   then valid repair → `ok`, `repaired`; invalid twice → `failed_validation`,
   `validationErrorCount` equals the second issue count; 503 twice then 200 →
   `ok` after two retries; 503 three times → `failed_error`; abort →
   `timeout`; 401 → `failed_error` with no retry; the request body sent has
   `stream: false` and `strict: true`.
2. Write `first-cycle-v1.ts`. Unit tests: messages contain every candidate
   id exactly once; goal text containing "ignore previous instructions" lands
   only inside the labeled data block; no field outside the allowlist is
   present (snapshot of keys).
3. Write `omnirouter-gateway.ts`: `generateWorkoutPlan` starts the run,
   builds messages, calls `callForJson`, finishes the run from headers and
   usage, returns the envelope. Unit test with stubbed `fetch` and a
   recording run writer: header values map to the right columns; the key
   never appears in the recorded rows or in any error message when the stub
   throws with the request echoed.
4. Bind in `index.ts`; `ENABLE_AI=false` test asserts a throwing `fetch` is
   never called across a full `generateFirstCycle`.
5. Integration test (`ENABLE_AI` forced true for the case via the test seam
   from Phase 2, `fetch` stubbed): a full `generateFirstCycle` writes one
   `ai_runs` row `succeeded` with `resolved_model`, `provider`,
   `latency_ms`, `cost_metadata`, and the draft cycle is `source=ai`.
6. Docs edits listed in `plan.md` for `AI_ARCHITECTURE.md`.
7. `pnpm verify`, `pnpm test:integration`. Commit:
   `feat(ai): call OmniRouter for the first cycle with strict JSON output`.
8. Manual smoke (user): set `AI_PLANNER_MODEL` to a concrete model and
   `ENABLE_AI=true` in `.env.local`, restart the dev server, onboard a fresh
   user, confirm `source=ai` and the run row. Record the resolved model and
   latency in the phase notes, not the key.

## Success Criteria

- [ ] All structured-output branches covered by unit tests, including the
      SSE-without-`stream:false` case and the no-retry-on-4xx rule.
- [ ] `ai_runs` row fields populate from headers and usage (unit and
      integration).
- [ ] `ENABLE_AI=false` never touches `fetch` (test).
- [ ] The key is absent from every recorded row and error (test).
- [ ] Prompt keeps untrusted text inside labeled data blocks (test).
- [ ] `pnpm verify` and `pnpm test:integration` green.
- [ ] Manual smoke against the user's OmniRouter produced an `ai` draft.

## Risk Assessment

- **Strict schema rejected by the gateway** (400 on `response_format`).
  Signal: manual smoke fails at step 8. Response: adjust the JSON-schema
  post-processor from Phase 1; the Zod type stays.
- **Model ignores the candidate list.** Gates 3/4/5 reject; the user gets
  the template and the run row says `failed_validation` via the domain path.
  Signal: repeated `invalid` drafts in `plan_drafts`. Response: tighten the
  prompt; consider lowering temperature.
- **Latency above 45 s** on a slow model. Signal: `timeout` rows. Response:
  pick a faster model; the timeout is a constant in one place.
- **Timebox.** If Phases 1, 2 and 4 consume the box, this phase is deferred
  and the template ships (plan decision 12).
