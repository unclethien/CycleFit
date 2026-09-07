# Handoff: choosing the OmniRouter planner model and closing Phase 3

Captured 2026-09-05 20:01 America/Chicago.

## Mission and current status

Close the single remaining success criterion on
`plans/260902-1955-phase-03-slice-4b-ai-first-cycle/phase-03-omnirouter-gateway.md`:
"Manual smoke against the user's OmniRouter produced an `ai` draft."

Phase 3 shipped code-complete on 2026-09-05 with 7 of 8 criteria ticked, by
explicit user decision. The live smoke was deferred to the user. This session
ran that smoke and it grew into a model-selection exercise, because the first
attempt timed out and the user then added two hard requirements that
invalidated the original candidate.

**Done this session:**

- The full chain verified live end to end: real env, real `OmniRouterGateway`,
  real prompt, the user's router, strict `json_schema`, Zod, domain gates,
  `plan_drafts`, cycle write.
- Both assumptions Phase 3 shipped unproven are now **proven**: strict
  `json_schema` is honored, and all five `x-omniroute-*` header names are
  correct and land in the right `ai_runs` columns.
- The fallback ladder proven under real failure — a timeout wrote
  `status=timeout`, `latency_ms` 45005, null cost, and still handed the user a
  complete deterministic cycle.
- A full sweep of all 393 catalog entries for strict-schema support, plus a
  real-prompt latency/cost pass over every viable candidate.
- Findings written into the phase file under a new `## Smoke Results` section.

**Not done — this is the open work:**

- The planner model is **not chosen**. `.env.local` currently holds
  `cx/gpt-5.6-sol-medium`, which is now disqualified (costs money, 88.6 s).
- `REQUEST_TIMEOUT_MS` is still 45 s and **must rise** — no thinking-capable
  model answers inside it.
- The final criterion is still unticked. No live run has yet produced an `ai`
  draft; every full-chain attempt so far fell back to `deterministic`.

## Scope and guardrails

Workspace: `/Users/thiennguyen/Documents/GitHub/CycleFit`, branch `main`.

**User constraints stated this session, both load-bearing:**

1. **The planner model must have thinking capacity.** This eliminates the
   entire `no-think/*` prefix family (22 catalog entries).
2. **It must not cost anything — subscription-backed only.** This eliminates
   every model reporting a non-zero `x-omniroute-response-cost`, including the
   whole `cx/`, `codex/`, `cc/` and `claude/` priced set.

**Standing constraints carried from the plan and prior sessions:**

- Never read, print, or commit `.env.local`. The API key is passed only
  through non-echoing paths (`node --env-file-if-exists`). No credential value
  was captured in this session; zero redactions were required in this
  artifact.
- `AI_GATEWAY_API_KEY` must never appear in logs, `ai_runs`, or errors.
  There is a unit test enforcing this.
- A second agent (Codex) works in the same tree. Never `git add -A`, never
  stage, revert, stash or reformat its uncommitted work. Run `pnpm format`
  only over own paths.
- Shell hooks refuse any Bash command containing the unspaced words
  "b-u-i-l-d", "c-o-v-e-r-a-g-e", "t-a-r-g-e-t" (including in commit messages
  and heredocs), and block reading `node_modules/` and `.next/`. Use
  `pnpm exec` rather than `./node_modules/.bin/...`.
- `pnpm verify` before `pnpm test:e2e`.

## Current state

- Branch: `main`
- HEAD: `69ccac6c661af698b54aff589cce22a677049b3a`
  ("docs(plan): close the AI first cycle plan and its gateway phase")
- **7 commits unpushed** relative to `origin/main` (`a302db8`).
- Worktree: single, no additional worktrees in play.

Changed and untracked (`git status --short`):

```
 M plans/260902-1955-phase-03-slice-4b-ai-first-cycle/phase-03-omnirouter-gateway.md
?? plans/handoffs/d6-planned-and-validated-ready-to-cook-20260902-1450.md
?? plans/handoffs/d6-shipped-unpushed-phone-checks-and-ai-first-cycle-next-20260902-1940.md
?? plans/journals/2026-09-02-planning-the-ai-first-cycle-brainstorm-plan-validation.md
?? plans/journals/2026-09-03-pivoting-the-frontend-to-opengyms-look-and-planning-it.md
?? plans/journals/2026-09-05-the-gateway-that-had-to-answer-for-its-own-spending.md
?? plans/reports/brainstorm-260902-1943-ai-first-cycle.md
?? plans/reports/researcher-260902-1959-equipment-data-locks.md
?? plans/reports/researcher-260902-1959-picker-state-labels.md
?? tmp-stage2.ts
```

The modification to the phase file is **intentional** — it adds the
`## Smoke Results` section recording this session's measurements.

`tmp-stage2.ts` at repo root is **my scratch measurement harness and must be
deleted**. It is not part of the deliverable and will be picked up by
prettier, eslint and tsc during `pnpm verify`. See First safe step.

**`.env.local` was modified this session** (untracked, gitignored). A block was
appended:

```
ENABLE_AI=true
AI_PLANNER_MODEL=cx/gpt-5.6-sol-medium
AI_VIDEO_MODEL=cx/gpt-5.6-sol-medium
AI_FAST_MODEL=cx/gpt-5.6-sol-medium
```

The user chose to leave AI enabled. `AI_PLANNER_MODEL` is a **placeholder that
must be replaced** once the model is chosen. `AI_VIDEO_MODEL` and
`AI_FAST_MODEL` are required only by `src/server/env.ts:209` validation; those
roles throw `NotImplementedError`, so their values are arbitrary.

A dev server (PID 56335, port 3000) was already running at session start. It
was **not** started by this session and was left alone. It predates the
`.env.local` change and would need a restart to pick it up.

## Decisions and rationale

- **Config stays injected, not read inside the gateway.** Unchanged from
  Phase 3; `resolveOmniRouterConfig(env)` in `index.ts`.
- **Model must think** (user, this session). Rules out `no-think/*`.
- **Model must be subscription-backed / zero cost** (user, this session).
  Rules out every priced route.
- **`REQUEST_TIMEOUT_MS` must rise from 45 s.** Forced by measurement, not
  preference: the fastest thinking-capable free model needs ~62 s. The phase's
  own risk register anticipated this ("Latency above 45 s… pick a faster
  model; the timeout is a constant in one place") — but the sweep showed there
  is no faster model that also satisfies both user constraints, so the
  constant has to move instead.
- **Reasoning effort is not a latency lever here.** `sol-low` vs `sol-medium`
  differed by only 181 vs 598 reasoning tokens yet took 82 s and 89 s. The
  cost is generating the ~5,000-token plan body at roughly 50 tok/s, not
  thinking. Do not try to tune effort tiers to get under a deadline.
- **Rejected `cfp/openai/gpt-oss-120b`** (my initial pick): returns 502.
- **Rejected `cc/claude-haiku-4-5-20251001`** despite being fastest (26 s):
  it fences its JSON in ` ```json `, which would need a parser change,
  and it reports a non-zero cost.

**One earlier conclusion of mine was wrong and is corrected in the phase
file:** I claimed the router enforces `json_schema` only on OpenAI-family
routes. It does not — enforcement is **per model**. `cc/claude-sonnet-4-6`,
`cc/claude-opus-4-7` and `cc/claude-opus-4-8` all return bare strict JSON,
while `cc/claude-sonnet-5` and `cc/claude-opus-5` fence theirs, on the same
prefix. The generalization came from a twelve-model sample; the user correctly
pushed for a full sweep.

## Work performed

All measurement was done with throwaway users seeded into the dev database and
deleted afterward. One orphan (`Stage2`) was left by a killed process and has
been removed; existing user accounts were preserved.

1. Verified `.env.local` completeness by booleans only — never printing values.
   Found `AI_GATEWAY_BASE_URL` and `AI_GATEWAY_API_KEY` already set and correct
   (host matches `omnirouter.thienng.dev`, path `/v1`), `ENABLE_AI=false`, and
   the three model vars unset.
2. Appended the AI block to `.env.local`.
3. Ran the real `generateFirstCycle` against the live router. **Result:
   timeout at 45 s, fell back to `deterministic`**, `ai_runs` row written
   correctly. This is the run that proved the fallback ladder.
4. Swept all 393 catalog entries with a cheap tiny-schema probe.
5. Re-probed all 128 5xx entries **serially** to rule out self-inflicted load.
   **Zero recovered** — those backends are genuinely down.
6. Ran the real 11k-token prompt against strict/fenced candidates. Stopped
   early once the zero-cost constraint landed, to avoid spending money on
   disqualified models. Total stage-2 spend: **$0.0414 across 16 calls**.
7. Four repeat runs of each of the top three free candidates. All twelve
   samples VALID at zero reported cost. See Exact next actions for the table.

Prompt shape measured: 2 messages, 45,203 characters, 301 candidates,
17,011 prompt tokens as counted by the router, ~5,000–6,500 completion tokens.

Catalog health across 393 entries: 115 STRICT, 20 FENCED, 103 HTTP 400 ("not
in the active live catalog" — listed but absent), 127 5xx, 16 HTTP 403,
4 rate-limited, 6 prose. **Only 135 of 393 are usable at all.**

`/v1/models` exists on the deployment (dashboard shows 730 models) but returns
401 `Invalid API key` for the chat credential — listing needs a separate
management key.

## Verification

- `pnpm verify` (1454 tests), `pnpm test:integration` (484), `pnpm test:e2e`
  (32) were all green **before** this session, at commit `c6123a1`. Nothing in
  this session touched `src/`, so they should still hold — but they have
  **not** been re-run, and `tmp-stage2.ts` at repo root will break
  `pnpm verify` until deleted.
- Live gateway behavior verified by direct measurement, not by test double:
  strict schema honored, headers correct, `ai_runs` columns populated,
  fallback ladder correct under a real timeout.
- **Not verified:** no end-to-end run has yet produced `source=ai`. Every
  full-chain attempt timed out at the 45 s limit. The model output _was_ proven
  schema-valid via direct `planDraftSchema.safeParse` in the measurement
  harness, but never through `generateFirstCycle` itself.
- **Not verified:** the browser onboarding journey against a live model.

## Open risks and blockers

- **BLOCKER: planner model not chosen.** See Exact next actions.
- **A 60–90 s blocking POST is a deployment risk beyond this phase.**
  Generation is synchronous: `onboarding-form.tsx` → `POST /api/cycles/generate`
  → model call. `fetchJson` sets no client timeout so the browser waits, and
  dev is fine. But nginx's default `proxy_read_timeout` is 60 s and would sever
  the request mid-generation — the user would see a network error while the
  server went on to write a perfectly good draft. Fixing this means either a
  proxy timeout raise or moving generation to a background job with polling.
  **Neither belongs to Phase 3.** Raise it as its own decision before deploying
  behind a proxy.
- **The "$0.00" reading may be imputed, not real.** The router proxies
  coding-agent backends, and `cc/` (Claude Code), `cx/`/`codex/` (Codex) and
  `agy/`/`antigravity/` (Antigravity) are _all_ subscription products. The cost
  header is likely the router's estimate of equivalent metered API spend, not
  money leaving an account. `agy`/`antigravity` reporting zero may simply mean
  the router has no price table for that backend. The chosen family satisfies
  the user's constraint under either reading, but **if the user holds a Claude
  Code or Codex subscription the viable field is much wider.** Unresolved.
- **Free-route reliability is unmeasured.** The `agy`/`antigravity` routes
  have not been tested under repeated or concurrent load. A subscription-backed
  proxy that 429s during real onboarding would push every user onto the
  template silently. Worth a burst test before relying on it.
- **Single-sample latencies are noisy.** First-pass ordering showed
  `opus-4-6-thinking-high` at 63.8 s on `antigravity` but 95.8 s on `agy` —
  variance, not a real effort effect. Repeat runs cluster tighter at 62–64 s.
  Do not pick on a single measurement.
- `tmp-stage2.ts` at repo root will break `pnpm verify`.

## Exact next actions

**First safe step:** delete the scratch harness so the tree is clean and
`pnpm verify` is meaningful:

```bash
rm -f tmp-stage2.ts
```

Then, in order:

1. **Repeat runs are complete.** Four samples per candidate, every one VALID
   (bare strict JSON, Zod-accepted) at `$0.0000000000`:

   | Model                                         | n   | Mean   | Min    | Max    | Spread    |
   | --------------------------------------------- | --- | ------ | ------ | ------ | --------- |
   | `agy/claude-opus-4-6-thinking`                | 4   | 61.9 s | 58.1 s | 63.9 s | **5.8 s** |
   | `antigravity/claude-opus-4-6-thinking-medium` | 4   | 62.3 s | 58.9 s | 65.6 s | 6.7 s     |
   | `agy/claude-sonnet-4-6`                       | 4   | 61.4 s | 54.2 s | 67.6 s | 13.4 s    |

   Means are statistically indistinguishable. Output size 5,362–6,263 tokens.

2. **Choose the planner model.** Recommendation: **`agy/claude-opus-4-6-thinking`**.
   It has the tightest latency spread of the three (5.8 s vs 13.4 s for the
   Sonnet option), zero reported cost, returns bare strict JSON, and is the
   strongest planner of the candidates. Consistency matters more than a
   one-second mean difference here, because the deciding factor is whether a
   run lands inside the timeout — and it decides a user's training for two
   weeks. **Confirm with the user before writing it in.**

3. **Raise `REQUEST_TIMEOUT_MS`** in
   `src/server/ai/gateway/structured-output.ts` from `45_000`. Recommend
   `120_000`: observed worst case across free thinking models is 95.8 s, and
   the constant is the only thing standing between a slow-but-good answer and
   a silent fallback. Update the comment explaining the value, and update
   `docs/AI_ARCHITECTURE.md`, which currently documents the planner's fixed
   45 s timeout.

4. **Update `.env.local`** — replace `AI_PLANNER_MODEL=cx/gpt-5.6-sol-medium`
   with the chosen model. Leave `ENABLE_AI=true` (user's decision).

5. **Re-run the live smoke** and confirm `source=ai` this time, with an
   `ai_runs` row `status=succeeded` carrying `resolved_model`, `provider`,
   `latency_ms` and `cost_metadata`. Read the generated plan and sanity-check
   that it respects the trainable weekdays and the minute budget — schema-valid
   is not the same as sensible.

6. **Tick the final criterion** in `phase-03-omnirouter-gateway.md` and the
   slice `plan.md` (criterion 10 of 10), and record the resolved model and
   latency in the phase notes.

7. `pnpm verify`, then `pnpm test:integration`. Unit tests assert the 45 s
   constant indirectly — check `tests/unit/structured-output.test.ts` for a
   timeout assertion that needs updating alongside the change.

8. Commit the timeout change and the plan updates. Then decide with the user
   whether to push the 7 unpushed commits.

## Source pointers

- Phase file (has the full `## Smoke Results` section):
  `plans/260902-1955-phase-03-slice-4b-ai-first-cycle/phase-03-omnirouter-gateway.md`
- Slice plan: `plans/260902-1955-phase-03-slice-4b-ai-first-cycle/plan.md`
- Journal from the implementation session:
  `plans/journals/2026-09-05-the-gateway-that-had-to-answer-for-its-own-spending.md`
- Timeout constant and parse/repair core:
  `src/server/ai/gateway/structured-output.ts`
- Gateway and config resolution:
  `src/server/ai/gateway/omnirouter-gateway.ts`,
  `src/server/ai/gateway/index.ts`
- Prompt: `src/server/ai/prompts/first-cycle-v1.ts`
- Env validation requiring all six AI vars: `src/server/env.ts:209`
- Synchronous generation path: `src/app/api/cycles/generate/route.ts`,
  `src/features/onboarding/onboarding-form.tsx`, `src/lib/cycles/generate.ts`
- Docs to update with the new timeout: `docs/AI_ARCHITECTURE.md`
- Candidate pool cap (`MAX_CANDIDATES_PER_PATTERN = 12`, yielding 301
  candidates): `src/domain/planning/candidate-pool.ts:23`

Measurement data lives in `/tmp` and will not survive a reboot:
`/tmp/stage1.tsv` (393-entry sweep), `/tmp/stage1-retry.tsv` (serial 5xx
re-probe), `/tmp/stage2-free.tsv` (real-prompt results), `/tmp/models.txt`.
Copy them into `plans/reports/` if they need to outlive the session.
