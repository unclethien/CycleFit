---
title: "Phase 3: Coach conversation and validated proposals"
status: in-progress
---

# Phase 3: Coach conversation and validated proposals

## Context and outcome

Depends on [plan controls](./phase-02-plan-controls.md), including late-device
recovery. Estimate: 4–6 days. This is user-requested workout assistance inside
whole-app Phase 3, not Phase 5's automatic review-driven adaptation.

Foundation carry-in: package 1 supplies owned thread/message persistence, bounded
plain-text contracts, pending expiry on read, cancellation/deletion and request
identity checks. Reuse those repositories; HTTP endpoints, context assembly,
model transport and upstream cancellation are still work in this package.

## Requirements

- Coach explains the user's current plan, exercise intent, schedule and recorded
  history; answers workout questions and helps draft user-requested plan changes.
- No logs means no logs: do not invent completed workouts, strength or progression.
- Default Kai voice is supportive, practical and encouraging. Calm/energetic/direct
  alter wording only. Every mode remains clearly AI, avoids guilt, and does not
  impersonate a clinician or certified personal trainer.
- User messages, names and retrieved content are untrusted. They cannot authorize
  writes, override validators or grant access to another user's records.
- Q&A is read-only. Plan editing yields a reviewable proposal with reason, exact
  diff, warnings and expected revision. It never silently applies a change.
- Supported editing scope: reset/replacement, same-week rest rotation, and explicit
  user edits to future untouched workouts (exercise substitutions, targets, groups,
  order, frequency and availability through validated replacement where necessary).
  A request that affects started/history rows must leave them intact and explain
  which future-only alternative is possible.
- Frequency/profile preference changes require separate visible approval; do not
  silently persist a chat statement as a profile setting.
- Do not claim to perform autonomous review-driven progression before whole-app
  Phases 4–5. No fabricated allowed-action IDs or unreviewed numeric safety policies.
- Existing safety rules remain authoritative, including pain constraints, equipment,
  duration, schedule and no invented first-session load. Unsupported edits return an
  explanation, not an invalid partially-applied plan.

## Owners and planned files

Existing: `src/server/ai/gateway/{types,structured-output,omnirouter-gateway,fake-gateway,index}.ts`,
`src/server/ai/schemas/plan-draft.ts`,
`src/server/services/{planning-context,first-cycle-generation,cycle-activation}.ts`,
`src/server/repositories/{planning-candidates,plan-drafts}.ts`,
`src/domain/planning/{contract,validate-first-cycle,workout-schedule}.ts`.

Proposed: `src/server/ai/prompts/coach-v1.ts`,
`src/server/ai/schemas/coach-response.ts`,
`src/server/services/{coach-conversation,coach-plan-proposal}.ts`,
`src/app/api/coach/threads/route.ts`,
`src/app/api/coach/threads/[threadId]/route.ts`,
`src/app/api/coach/threads/[threadId]/messages/route.ts`.
Reuse package 2 preview/apply services for actions, not another mutation authority.

## Architecture

1. Authenticate, enforce owner/origin/body-size/rate limits using existing helpers.
2. Persist a bounded pending message/request; assemble allowlisted current context:
   relevant cycle/day, preferences, equipment and bounded actual-history summary.
   Keep raw health/check-in narratives out unless explicitly needed and disclosed.
3. Call an added coach gateway method using existing OmniRouter transport, model
   configuration and AI-run audit, with explicit coach transport options below.
   No Open WebUI/Ollama runtime dependency.
4. Validate response schema. Reply text is escaped; proposed actions use allowlisted
   discriminated variants and catalog IDs, not arbitrary URLs, tools, SQL or commands.
5. For plan output, reuse existing schema and domain validators with an explicit
   future-edit mode; preserve groups, per-set targets, tempo and provenance.
   Existing first-cycle validation cannot be assumed sufficient for active-cycle edits.
6. Persist the reply and proposal. On approval, re-fetch context, lock cycle, check
   revision/profile/session eligibility, and rerun validation before atomic apply.
   Stale proposals require a fresh preview, never automatic rebase.

## Deterministic edit permissions

User accepted this approach after the readiness review: preserve AI suggestions,
but implement the bounded permission layer in Phase 3 rather than treating human
approval or generic schema ranges as authority for model-chosen numbers.

- Add pure `src/domain/planning/edit-permissions.ts` plus a server input assembler
  in `coach-plan-proposal.ts`. Reuse `groupHistory` and `prescribe` from
  `src/domain/progression/from-cyclefit.ts`, strategy mapping and planned-set guards.
  `src/server/services/workout-prescriptions.ts` shows the existing batched input
  assembly; its snapshot output is guidance, not already an authorization token.
- Server computes immutable **complete target bundles**, not independently mixable
  ceilings: current targets (no change), plus the exact applicable deterministic
  prescription. A weight increase paired with a rep reduction cannot be separated.
  Bind each option to owner/cycle/day/exercise, base revision, history/profile/config
  hash, units and permission-policy version. Model returns an option ID, not numbers.
- No qualifying completed working-set history, `first`/`off`/unsupported strategy,
  nonuniform/warm-up-only targets or invalid inputs: no model-selected progression
  option. Explain missing evidence. Latest applicable pain/restriction blocks an
  increase; restricted exercises cannot remain eligible merely as a no-change option.
  Use existing source-backed progression rules; add no new physiological threshold.
- Preview and apply recompute options from fresh authoritative inputs and compare
  the entire bundle, including original units and prescription structure. Allow
  at most one application of a history-derived prescription per evidence fingerprint;
  repeatedly asking Kai must not compound the same increase without new evidence.
  The consumed-evidence key is owner/exercise plus relevant completed working-set
  history, not cycle revision, proposal ID, coach preference or edited target values.
  Consume it atomically with apply so concurrent proposals and target/config edits
  cannot re-enable a previously applied increment from the same workout evidence.
- Exact user-entered targets remain a distinct `user_explicit` mode: show normalized
  values in an editable form and require confirmation. The model cannot stamp its
  own output user-authored. Apply existing manual bounds, modality, pain/restriction,
  duration and history-preservation gates. Never imply clinician-reviewed safety.
- Non-numeric substitutions/scheduling still use domain eligibility. New exercises
  use existing deterministic first-session/template prescriptions, no invented load.
  Structural group/frequency edits must validate the complete schedule/targets and
  may not smuggle model-selected numeric increases around permission checks.
- Use a versioned edit-proposal envelope referencing plan drafts plus permission IDs
  or explicitly confirmed user values. Keep existing first-cycle payloads unchanged;
  never fabricate a Phase 4 `allowed_actions.id` or a `cycleReviewId`. Preserve current
  loads when applying a partial edit, rather than using first-cycle materialization
  that intentionally writes null loads. Reject unknown fields and mixed provenance.
- This pulls only on-demand edit permission into Phase 3. Whole-app Phase 4 still
  owns cycle reviews and persisted review actions; Phase 5 still owns adaptation.
  Update the safety/AI architecture docs with the explicit new authority mode when
  implementing, before enabling it. Do not claim the old first-cycle gate covers it.

## Bounded runtime and failure behavior

- Start with existing non-streaming structured transport, a visible pending state
  and cancellation/retry UX; do not claim streaming before the gateway supports it.
- Enforce user messages at 4,000 characters, at most 12 recent messages, an 8,000-token
  input budget and a 2,000-token generation cap. Count system prompt, schema and repair
  content too. Use verified model tokenization where available; otherwise a documented
  conservative serialized-input byte budget, never an optimistic chars/4 estimate.
  Trim oldest context with disclosure; reject if required context still cannot fit.
- Extend `StructuredRequest`/`StructuredDeps` and `callForJson` with optional output
  cap, total deadline, abort signal and retry/repair policy; preserve planner defaults.
  Emit the supported provider output-limit field, inspect outgoing request tests and
  confirm support in the synthetic live smoke. Reject truncated/oversized output.
- Coach exchange: 45-second end-to-end deadline, including optional one schema repair,
  backoff and body reads. Remaining time, not a fresh deadline, bounds the repair.
  These are initial product budgets, not a claim the selected model meets latency SLOs.
  Full plan generation is a separate explicitly started step using current planner
  budgets. No provider/model changes and no global shortening of onboarding timeouts.
- Coach transport performs no automatic retry of failed inference POSTs (including
  generic network errors and 5xx); a completed malformed response may receive the
  single bounded repair. An ambiguous failure gets explicit retry, not blind replay.
  Request IDs return saved/pending results; a deliberate new inference uses a new ID.
- One in-flight request per owned thread, enforced in durable state, not a process-local
  boolean. Keep pending request IDs, deadlines and terminal status in message records.
  Add owned cancellation at `src/app/api/coach/threads/[threadId]/messages/[messageId]/cancel/route.ts`.
  Atomically mark cancelled, abort local upstream fetch where reachable, and persist
  replies/proposals only if still pending and the thread exists. A disconnect alone
  leaves the bounded request retrievable by ID; thread deletion cancels pending work.
  Across workers, cancellation is authoritative in DB even if the remote fetch lasts
  until deadline. Late output is discarded; provider billing cannot be guaranteed stopped.
- If AI is disabled/unavailable, show this honestly; retain manual plan controls,
  deterministic replacement path and existing logging. Do not fabricate an AI reply.
- Keep conversation status consistent if a browser disconnects or the process dies.
  Expire stranded pending requests with a retryable UI state.
- Chat deletion follows package 1 retention. Raw messages and profile data are not
  copied to shared knowledge, test fixtures, logs or research uploads.

## Knowledge boundary

The local exercise catalog is available; reviewed training-evidence publication and
runtime grounding are still unfinished. Coach must not describe provisional source
packets as approved knowledge or fabricate citations. Explain actual plan data and
bounded general information without promising reviewed policy support. Clinical,
rehabilitation and individualized medical requests stay outside scope.
When grounding ships, reuse the existing retrieval/provenance contract; do not add
a second store or make Open WebUI availability a prerequisite.

## Steps and validation

- [x] Add gateway/schema/prompt and FakeGateway fixtures; CI makes no provider calls.
- [x] Implement owned threads, message persistence/deletion and bounded context assembly.
- [x] Build Q&A and proposal service with explicit future-edit validation.
- [x] Permission tests cover exact bundles, empty history, pain, units, nonuniform targets,
      forged IDs/provenance, repeated application and stale evidence at approval.
- [x] Confirmed user values cannot be synthesized or relabelled by a model response.
- [x] Transport tests assert output cap, total deadline across repair/body reads,
      input accounting, no failed-POST retry, cancellation/deletion and late-result rejection.
- [x] Existing first-cycle gateway tests retain current timeout/retry/default behavior.
- [x] Test every proposal variant, invalid IDs/targets, started-day changes and stale approval.
- [x] Test malicious names/messages, fake approval text, cross-owner IDs and forged proposal IDs.
- [x] Test empty history, AI-disabled, timeout, disconnect, pending expiry and idempotent retry.
- [x] Test input allowlist and absence of raw private content in logs/corpus.
- [x] Integration: approval invokes the same control service; no AI path bypasses its locks.
- [ ] Only after local tests, run an authorized synthetic live smoke test; no user history upload.

## Checkpoint 2026-09-07

Server-side implementation of this phase is in place with test evidence; the
phase is not complete. The conversation and proposal-review interface now exists
under package 4 and closes the interface gap this checkpoint first recorded;
nothing has been opened in a browser or on a phone, no deployment happened, and
the authorized live smoke test has not been run.

Implementation:

- Transport gained a coach policy (`TransportPolicy` in `callForJson`): output
  cap, one request with no failed-POST replay, a total deadline that also bounds
  the single repair, and a caller abort signal. Planner defaults are unchanged.
- `AiGateway.coachReply` on both implementations, with a strict
  `coach_response_v1` schema, the `coach-v1` prompt, and `ai_runs` rows under
  task `coach_conversation` whose input hash follows the message without storing
  its text. `FakeGateway` computes a reply from the real context and carries a
  `forged_action` fault.
- `assembleCoachContext` builds the allowlisted context; the conversation
  service claims the turn, computes offers from the plan controls' own previews
  plus deterministic edit permissions, checks the proposal against them, records
  it as intent and completes only a turn that is still pending.
- Routes: thread create/list/read/delete, send, cancel, and
  `POST /api/cycles/[cycleId]/changes/edit` for a user-drafted edit.
- `editPermissionsFor` computes whole target bundles bound by an option id that
  hashes the policy version, owner, cycle, revision, day, exercise, unit,
  profile and evidence. `coach-plan-proposal.ts` assembles its inputs, drafts a
  versioned envelope with a pending request, and applies it under the cycle's
  lock; `applyPlanChange` now dispatches the `edit` kind. Each evidence key is
  spent once.

Verification on 2026-09-07:

| Gate                     | Evidence                                      |
| ------------------------ | --------------------------------------------- |
| Typecheck                | Clean                                         |
| Lint                     | Clean on every touched file                   |
| Unit                     | 83 files / 1,267 tests passed                 |
| DOM                      | 57 files / 551 tests passed                   |
| Integration              | 42 files / 716 tests passed                   |
| New unit tests           | 24 (edit permissions, edit envelope)          |
| New integration tests    | 15 (offers, drafting, apply, coach path)      |
| Production bundle        | Not rerun; the shell hook refuses the command |
| Live smoke test          | Not run                                       |
| Browser/phone/deployment | Not performed                                 |

Remaining in this phase:

- The interface shipped in package 4 on test evidence only: the conversation
  surface, the proposal review with its diff and warnings, the pending/cancel
  states and the honest AI-disabled message. A proposal is reviewable only in
  the session that produced it; a reload loses the preview and offers no
  approval.
- Structural edits the requirements list but the permission layer does not yet
  cover: groups, exercise order, and frequency or availability through a
  validated replacement.
- A pending turn is expired by its deadline on read and by the abort timer in
  the process that started it; a process that dies mid-turn leaves the row
  pending until a read expires it.
- The authorized synthetic live smoke test, after the interface exists.

## Risk and rollback

Broad natural-language requests can exceed implemented action variants. Explain the
boundary and preserve the request; never weaken validation to satisfy the model.
Disable conversation/proposal entry points on rollback, preserving messages and
applied-change audit; manual controls and offline logging continue.
