---
phase: 3
title: "OmniRouter gateway and first-cycle prompt"
status: completed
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
  - `ai_runs`: `requested_model` = the configured `AI_PLANNER_MODEL` value
    actually sent as the body's `model` field (itself a logical role name
    OmniRouter resolves, `ARCHITECTURE.md` line 163 — so the "never a provider
    model name" rule in `ai-runs.ts` still holds, and the
    requested/resolved pair becomes worth comparing). `FakeGateway` keeps the
    literal `"planner"`; it has no configured role.
    <!-- Updated: Brainstorm continuation 2026-09-05 -->
    `resolved_model`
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
    the real `ai_runs` writer, and assigns `cached` so one instance serves
    the process.
- Non-functional: the API key never appears in thrown errors, logs, or
  `ai_runs`; `fetch` is injectable for tests; no dependency added.
- Config is injected, never read inside the gateway: the constructor takes
  `{ config, fetch, runs, now?, sleep? }` and `index.ts` resolves `config`
  from `env`. Two reasons, both load-bearing. `env.ts` types the three AI
  values `.optional()` and only guarantees them through the `superRefine` at
  `src/server/env.ts:209`, so a gateway reading `env` sees
  `string | undefined`. And `tests/integration/setup.ts:17` pins
  `ENABLE_AI=false`, so a gateway that read `env` at construction could not be
  built in the integration test at all. Same shape as
  `resolveEmbeddingConfig` (`src/server/ai/embeddings.ts:71`).
  <!-- Updated: Brainstorm continuation 2026-09-05 -->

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

`structured-output.ts` does not reuse `embeddings.ts`'s `withEndpointDeadline`
and shares no helper with it, and a comment says why so a later reviewer does
not merge them. The resemblance is shape, not knowledge: embeddings _throw_ on
failure where this _returns_ outcomes; embeddings deliberately never retry the
same URL (`src/server/ai/embeddings.ts:293` — "a failing endpoint usually keeps
failing… this runs 100+ times in a backfill") where this retries twice; and
embeddings fall back across two base URLs, which has no analogue here.
<!-- Updated: Brainstorm continuation 2026-09-05 -->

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
8. Manual smoke, run by the user after the commit — the phase ships
   code-complete without it (user decision, 2026-09-05). Set
   `AI_PLANNER_MODEL` to a concrete model and `ENABLE_AI=true` in
   `.env.local`, restart the dev server, onboard a fresh user, confirm
   `source=ai` and the run row. Report the resolved model and latency back for
   the phase notes, never the key. Until it runs, the strict-schema and
   header-name assumptions stay unproven and the risks below stay open.
   <!-- Updated: Brainstorm continuation 2026-09-05 -->

## Success Criteria

- [x] All structured-output branches covered by unit tests, including the
      SSE-without-`stream:false` case and the no-retry-on-4xx rule.
- [x] `ai_runs` row fields populate from headers and usage (unit and
      integration).
- [x] `ENABLE_AI=false` never touches `fetch` (test).
- [x] The key is absent from every recorded row and error (test).
- [x] Prompt keeps untrusted text inside labeled data blocks (test).
- [x] The gateway takes an injected config and stub `fetch`; nothing in it
      reads `env`.
- [x] `pnpm verify` and `pnpm test:integration` green.
- [ ] Manual smoke against the user's OmniRouter produced an `ai` draft.
      Runs after the commit, by the user; the phase closes code-complete with
      this box open and is ticked when the result comes back.
      <!-- Updated: Brainstorm continuation 2026-09-05 -->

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
