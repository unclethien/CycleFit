# Security and data-integrity review — proposal authority, locks, retained late logs

Date: 2026-09-08
Scope: the acceptance item "Security/data-integrity review covers proposal
authority, locks and retained late logs" in
[phase 4](../260907-1605-ai-coach-and-plan-controls/phase-04-interface-and-acceptance.md).
Method: source review of the coach and plan-control server surface at `5fc3cf7`.
No penetration testing, no deployed environment, no live model call.

Status: DONE_WITH_CONCERNS

## Verdict

No critical or high-severity issue. The authority model holds: a model cannot
author a plan change, a forged approval has nowhere to enter, and no logged set
is discarded without the owner asking for it. Five findings, worst is medium,
and it is a UI confirmation gap rather than a hole in the authority chain.

## Files reviewed

Routes: `changes/{route,preview,apply,edit,replacement,cancel}`,
`coach/threads/**`, `workouts/recovery`.
Services: `plan-controls`, `plan-control-context`, `plan-change-approval`,
`coach-plan-proposal`, `coach-conversation`, `workout-recovery`.
Domain and repositories: `edit-permissions`, `cycle-revisions`, `coach`,
`sessions`, `ai-runs`.
Boundary: `http/request`, `http/rate-limit`, `auth/middleware`, `auth/session`,
`workouts/recovery-token`, `workouts/payload-hash`, `ai/prompts/coach-v1`,
`lib/offline/queue`, `features/workouts/failed-operations`.

## Controls that hold

**Proposal authority.** A model reply can only name an offer the server
computed in the same turn: `acceptProposal`
(`src/server/services/coach-conversation.ts:398`) matches the proposal against
the offer list and fails the whole turn on anything else. An option id is a
content hash over owner, cycle, base revision, day offset, planned exercise,
unit, profile hash, bundle and evidence fingerprint
(`src/domain/planning/edit-permissions.ts:260`), and it is used only as a
lookup key into freshly recomputed offers — so a forged id resolves to nothing
rather than to a bundle of the caller's choosing. The prompt forbids writing
numbers, and the server enforces it independently: the only numeric path is
`user_explicit`, whose bounds are schema-checked and which is never reachable
from a model reply. A coach proposal is drafted through the same
`draftEditProposal` a manual edit uses, with `source: "coach"`.

**Approval is not a description of the change.** `resolveApproval`
(`src/server/services/plan-change-approval.ts:23`) resolves a recorded request
scoped by `userId`, refuses a path/row cycle mismatch as `not_found`, and
refuses any drift in `contextHash` or `baseRevision` as `approval_mismatch`.
Which change runs is decided by `recorded.kind`, never by the caller
(`src/server/services/plan-controls.ts:254`). An already-applied row replays its
stored result instead of running again, and a broken applied row with a null
result is refused rather than answered.

**Locks.** Apply loads its context with `SELECT … FOR UPDATE` on the owned
`training_cycles` row (`src/server/services/plan-control-context.ts:76`), which
is the same row `startPlannedSession` locks
(`src/server/repositories/sessions.ts:487`), so the "no started workout" check
cannot race a concurrent start. `applyEditWithin` additionally locks the `users`
row (`src/server/services/coach-plan-proposal.ts:757`) so two devices approving
different proposals built from the same completed workouts cannot both pass the
evidence check. `contextHash` covers profile, days, planned exercises, groups,
equipment, restrictions and sessions, so a preference change between review and
approval is refused; `payload.requestedDate` is pinned so a rotation approved
yesterday cannot move today's plan; `markOthersStale` closes competing requests
once one applies. Rotation rewrites day offsets in a park-then-land pair of
passes with a post-check, so the per-row unique constraint stays legal mid
transaction (`src/server/services/plan-controls.ts:346`).

**Revision history is append-only and owner-scoped.** `captureCycleRevision`
runs before the mutation and again after `advanceCycleRevision`, both inside the
same transaction and under the same lock, so the pre-change plan a late device
needs is always preserved. `findActiveCycleRevisions` filters on the joined
cycle's owner and re-checks `snapshot.cycle.userId`
(`src/server/repositories/cycle-revisions.ts:24`).

**Retained late logs.** The recovery token is HMAC-SHA256 over `AUTH_SECRET`
with a domain-separation prefix, a 15-minute expiry and a timing-safe compare
(`src/server/workouts/recovery-token.ts`). Its claims bind userId, operationId,
entityId, payload hash, cycle, workout day, revision, planned date and snapshot
hash, and `recoverWorkout` re-verifies every one of them against the
authenticated user and the freshly recomputed candidate set. Duplicate delivery
is blocked twice: `claimOperation` on the unique operation id, and `exactPrior`,
which refuses a same-id operation whose kind, entity or payload hash differs.
Recovery refuses to run at all when ordinary synchronization would work, when
another session is active, or when no preserved snapshot matches. Discarding is
user-initiated only and hands the row back so the payload can be shown
(`src/lib/offline/queue.ts:242`).

**Tenancy and disclosure.** Every route is `requireApiUser` plus userId-scoped
queries; rows belonging to another owner return a generic `not_found`.
`ai_runs` stores hashes, model, provider, latency and cost only — no prompt
text, so no training or health data lands in telemetry
(`src/server/repositories/ai-runs.ts:67`). No `dangerouslySetInnerHTML` outside
the pre-paint theme script, so model output has no XSS surface.

## Findings

### 1. Queued logged sets are discarded in one click, with no confirmation (medium)

`src/features/workouts/failed-operations.tsx:255` deletes a failed operation on
a single click. The payload sits behind a collapsed `<details>`, so readability
is offered, not required — the button is reachable without ever expanding it.
The queue module's own rationale says discarding is "only allowed to be offered
alongside the payload" because "nothing silently lost" is a product rule
(`src/lib/offline/queue.ts:236`), and this screen satisfies the letter of that
by returning the row while letting the user skip reading it.

The contrast inside the codebase makes the gap concrete: discarding a _draft_
cycle — which by its own copy loses nothing logged — goes through a confirm
sheet with a second explicit button
(`src/features/cycles/cycle-editor.tsx:113`). Discarding a queued
`log_set`/`start_session` destroys the only copy of real logged work, because
the server never received it.

Failure scenario: a user opens the failed-operations sheet to retry, taps
Discard on the wrong row, and the sets logged offline are gone with no undo and
no server copy.

Fix: reuse the existing two-step confirm, and state in the confirmation what is
being destroyed (kind, count, the fact that the server has no copy).

### 2. Deleting a coach thread does not revoke the proposal it created (low-medium)

`deleteCoachThread` (`src/server/repositories/coach.ts:324`) deletes the thread
and its messages; `DELETE /api/coach/threads/[threadId]` additionally aborts an
in-flight upstream call. Neither cancels the `plan_change_requests` row a
completed turn recorded, nor the `plan_drafts` payload behind it.

The mid-flight case is handled correctly: when `completeCoachTurn` cannot
complete because the thread was deleted or the message cancelled, the recorded
proposal is cancelled (`src/server/services/coach-conversation.ts:249`). The
gap is the already-completed turn: its pending request survives the deletion,
so a tab still holding `requestId`, `contextHash` and `expectedRevision` can
approve it after the user believes the conversation is gone.

This is not privilege escalation — same owner, and apply re-validates the
permission, the evidence and the context under the lock — but it contradicts the
phase's own acceptance line "Cancel/deleted thread cannot receive late replies
or proposals", and it leaves proposal payloads in `plan_drafts` indefinitely.

Fix: cancel every pending `plan_change_requests` row whose `draftId` came from
the deleted thread, in the same transaction as the delete.

### 3. The prompt fence strips only the exact closing tag (low)

`sanitize` is `text.split("</user-data>").join("")`
(`src/server/ai/prompts/coach-v1.ts:179`). Variants a language model will
still read as a close — `</user-data >`, `</USER-DATA>`, `</user-data\n>` —
pass through untouched, so user-controlled text (coach name, cycle goal, day
name, message body) can present a plausible fence terminator and argue it is
outside the data block.

Impact is capped by the enforcement layer rather than by the prompt: a
successful injection can at most make the coach name an offer the server already
computed, which still requires explicit human approval and full server-side
revalidation. It cannot invent a number, a target or a request id.

Fix: strip case-insensitively and whitespace-tolerantly, e.g.
`text.replace(/<\/\s*user-data\s*>/gi, "")`, and strip the opening form too so
the block structure cannot be imitated.

### 4. The recovery route rate-limits after authenticating (low)

`src/app/api/workouts/recovery/route.ts:20` calls `requireApiUser` and the
queue-owner header check before `enforceRateLimit` at line 24. Every other
route in this surface limits first. An unauthenticated flood therefore reaches
the session lookup on this endpoint before the limiter, and this is the endpoint
with the largest body allowance (`MAX_JSON_BODY_BYTES + 8192`).

Fix: move `enforceRateLimit` above `requireApiUser`, matching the other routes.

### 5. Stale plan drafts are never closed (informational)

`markDecided(tx, userId, draftId, "approved")` runs only on the success path of
`applyEditWithin` (`src/server/services/coach-plan-proposal.ts:837`). Every
`markStale` path closes the request row but leaves the draft at
`status: "draft"`, so superseded proposal payloads accumulate with no
expiry. Data hygiene rather than a vulnerability, but it is training data about
a person retained past its purpose.

### 6. Defense-in-depth notes, not defects

- `markOthersStale` filters on `cycleId` and `status` without `userId`
  (`src/server/services/plan-change-approval.ts:77`).
- The planned-exercise write filters on the row id alone
  (`src/server/services/coach-plan-proposal.ts:834`).

Both ids are proven owner-scoped upstream in the same locked transaction, so
neither is exploitable today. Adding the owner predicate would make each
statement safe read in isolation, which is what a future reader will do.

## CSRF: correct today, single point of failure

Mutations rely entirely on `sameSite: "lax"` session cookies
(`src/server/auth/session.ts:94`). `parseJsonBody` never inspects
`Content-Type`, `Origin` or `Sec-Fetch-Site`
(`src/server/http/request.ts:104`), so a cross-site form POST would be accepted
on its merits — it is stopped only because Lax withholds the cookie on
cross-site POST. That is genuinely sufficient in current browsers, so no finding
is raised. It is recorded because the margin is one cookie attribute wide:
flipping the session cookie to `sameSite: "none"`, or adding any
token-in-header auth path, exposes every mutation endpoint at once.

## Threat model, for the findings not raised

The deployment is a single container serving one owner over a public domain,
with an in-process IP-keyed rate limiter deliberately chosen over a shared store
(`src/server/http/rate-limit.ts:8`). Given that, the following are non-issues
here and were not filed: the limiter being per-address rather than per-user, the
shared `"unknown"` bucket when no trusted hop is present, and the absence of
distributed cancellation for an in-flight model call across workers — all three
are documented decisions with the reasoning in place.

## Not covered by this review

- No deployed environment was tested; this is source review only.
- The five model-dependent acceptance rows still need a provider call, so no
  end-to-end evidence exists for a model-authored proposal reaching approval.
- No phone, passkey or airplane-mode verification.
- The pre-upgrade queue shape remains integration-tested rather than
  browser-tested.

## Unresolved questions

1. Should deleting a thread cancel its pending proposal (finding 2), or should
   the proposal outlive the conversation and remain approvable from Plan? The
   phase text says the former; the code implements the latter.
2. Is a retention limit wanted for superseded `plan_drafts` (finding 5), or is
   indefinite retention acceptable for a single-owner deployment?
