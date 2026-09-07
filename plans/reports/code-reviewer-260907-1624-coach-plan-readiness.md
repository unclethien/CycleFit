---
title: "AI Coach plan readiness review"
date: 2026-09-07
status: changes-requested
scope: plan-review-only
---

# AI Coach plan readiness review

## Verdict

**Changes requested before implementation:** two high-priority contract gaps and
one medium-priority runtime gap. Requested features are represented; do not cut them.
Review used `ak-brainstorm`, `ak-code-review` and one independent read-only
code reviewer for offline/reset safety. This is architectural plan review, not a
claim that unimplemented code fails tests.

Target: [AI Coach and plan controls](../260907-1605-ai-coach-and-plan-controls/plan.md).
Repo baseline: `main` at `1b85143`, plus pending planning documents. No source,
plan, database, service configuration or external state was changed by this review.
Only this report was added.

## Contract check

- Outcome covered: named configurable coach, Today/Plan entry, explicit proposal
  approval, untouched-plan reset and same-week rest rotation preserving order.
- Constraints retained: online controls, offline logging preservation, existing
  OmniRouter, no fabricated history, user approval, no clinical claims.
- Non-goals retained: no infrastructure changes, WebUI uploads, Phase 4 reviews
  or Phase 5 review-driven adaptation implemented in this slice.
- Acceptance exists, but the three findings below prevent treating it as executable
  without unresolved design choices. Existing format validation is not safety validation.

## Findings

### 1. P1 — Specify legacy offline-start provenance and recovery

Plan: [snapshot compatibility](../260907-1605-ai-coach-and-plan-controls/phase-01-start.md#L66)
and [late-device recovery](../260907-1605-ai-coach-and-plan-controls/phase-02-plan-controls.md#L65).
The plan adds optional snapshot revision but does not define propagation into queued
starts or handling of starts created before that field existed.

Evidence: [start payload](../../src/lib/workouts/operations.ts#L127) has cycle/day IDs
and timestamps but no schedule revision. [Start validation](../../src/server/repositories/sessions.ts#L354)
checks active status, day identity/rest state and prescriptions; it does not check
the day offset. [Queue replay](../../src/lib/offline/queue.ts#L100) reparses stored
operations; a refreshed snapshot cannot reconstruct missing original provenance.

Failure: device B starts Monday's workout offline; A moves it to Tuesday. Its IDs
and targets still match, so B's revisionless start is silently accepted against the
moved day instead of triggering the promised reconciliation. Archiving the old cycle
helps reset but does not detect this in-place rotation case.

Correction: define snapshot → start-payload → durable queue → locked server-check
provenance. Versioned stale starts enter recovery. Legacy starts against a changed
cycle enter recovery unless preserved authoritative history proves compatibility;
never fill an absent field with the current revision. Preserve legitimate legacy
starts on unchanged cycles. Include required wire-schema/queue compatibility work.

Acceptance: pre-upgrade queued start after rotation, versioned stale start, unaffected
legacy cycle, and all dependent set operations survive explicit recovery exactly once.

### 2. P1 — Define authority for AI-proposed numeric target edits

Plan: [target edits and safety](../260907-1605-ai-coach-and-plan-controls/phase-03-coach-conversation.md#L26)
promise changes to future targets while retaining current safety rules and leaving
review/allowed-action generation in whole-app Phases 4–5. A new future-edit validator
is named, but its source of permitted numeric changes is not defined.

Evidence: [AI safety gates 10–12](../../docs/AI_SAFETY.md#L71) require deterministic
volume/progression ceilings and real allowed actions. The
[first-cycle validator](../../src/domain/planning/validate-first-cycle.ts#L20)
explicitly omits those gates. [Plan-draft action provenance](../../src/domain/planning/contract.ts#L178)
requires an allowed action outside the first-cycle case.

Failure: “make next week harder” leads the model to increase sets/reps within generic
schema/duration ranges. No defined deterministic ceiling authorizes that increase.
Human approval is necessary but is not a substitute for the safety gate. Merely
calling this a user-requested edit does not resolve who selected the numbers.

Correction: explicitly distinguish user-entered exact values from model-selected
training changes. Define a deterministic edit-permission contract and provenance
for the latter, including insufficient-history/pain behavior and empty-permission
results. Identify the existing progression functions it can reuse and the bounded
work pulled into Phase 3; update Phase 4/5 ownership accordingly. Do not invent new
physiological thresholds or treat unreviewed knowledge as policy approval.

Acceptance: a schema-valid increase without deterministic permission is refused;
permitted changes remain approvable; exact user-entered edits have explicit separate
provenance and applicable validation; pain and insufficient-history cases are tested.

### 3. P2 — Make chat budgets and cancellation enforceable in transport

Plan: [bounded runtime](../260907-1605-ai-coach-and-plan-controls/phase-03-coach-conversation.md#L74)
promises 2,000 reply tokens, cancellation, bounded inputs and existing timeout-policy
reuse, but does not specify the gateway changes needed to enforce them.

Evidence: [request type](../../src/server/ai/gateway/structured-output.ts#L64) has no
output-token cap or caller cancellation signal; [request body](../../src/server/ai/gateway/structured-output.ts#L284)
does not send an output cap. [Deadline](../../src/server/ai/gateway/structured-output.ts#L49)
is 120 seconds per request, not per conversation exchange; schema repair starts
another request. [Transport retries](../../src/server/ai/gateway/structured-output.ts#L349)
also replay generic network failures and 5xx, not just proven pre-send failures.
Literal timeout errors are already terminal and should not be reported as retried.

Failure: reusing this transport unchanged allows long non-streaming chat waits,
unbounded generated output and a cancellation UI that does not cancel server work.
Some network failures can be ambiguous about whether inference already ran.

Correction: define per-call output cap, total exchange deadline, cancellation and
repair/retry policy. Include schema overhead and repair messages in the input budget.
Preserve first-cycle behavior by default; use explicit coach options rather than
globally reducing planner limits. Clarify that cancellation cannot guarantee the
upstream provider stops billing, and ignore late results after cancellation/deletion.

Acceptance: inspect outgoing caps; test total deadline across repair, cancellation,
oversized/repair contexts, and ambiguous transport failure without blind replay.

## Verified non-findings

Already covered: reset includes abandoned zero-set sessions; reset approval rechecks
eligibility; cycle locks serialize starts; temporary offsets address unique indexes;
recovery must preserve old prescriptions and handle active-session uniqueness;
AI has no direct mutation authority. These are implementation obligations, not absent
requirements. No recommendation to remove explicit user scope or switch providers.

## Verification and recommendation

- Read plan and relevant source; independently verified the reviewer's offline finding.
- Fresh `ak plan validate` passes; `git diff --check` passes. These are structural checks.
- No application tests, live inference, database calls or uploads were performed.
- Recommend a focused plan amendment for these three contracts, then readiness re-review.
  Keep the four-package structure and re-estimate only the affected work.

## Unresolved decision

Choose the Phase 3 boundary for AI-selected numeric edits: implement a bounded
deterministic permission service now (recommended to retain the planned capability),
or explicitly narrow numeric editing to exact user-supplied values pending later
adaptation work. The latter changes planned behavior and requires user acceptance;
it has not been applied. Neither option permits bypassing existing safety rules.
