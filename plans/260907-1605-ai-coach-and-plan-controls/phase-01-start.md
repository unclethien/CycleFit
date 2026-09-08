---
title: "Phase 1: Contracts, profile and persistence"
status: pending
---

# Phase 1: Contracts, profile and persistence

## Context and outcome

Depends on the [accepted outcome](./plan.md). Estimate: 2–3 days.
Read root-relative `docs/{AI_SAFETY,DATA_MODEL,ARCHITECTURE,PRODUCT_SPEC}.md`
before execution. Shipped persistence and offline contracts are documented in
`docs/DATA_MODEL.md` and `docs/OFFLINE_SYNC.md`.

## Requirements

- Compatible defaults: Kai, supportive, concise.
- Personality: supportive/calm/energetic/direct; length: concise/detailed.
- Name: trimmed 1–40 characters, no controls, escaped on display. No arbitrary
  system prompt field; treat names as untrusted data, never instructions.
- Reserve the dedicated `/coach` route via Today/Plan for packages 3–4; preserve
  existing five navigation slots. Foundation settings disclose upcoming AI chat.
- Mutations use owner-scoped request IDs, expected cycle revision and relevant
  profile/context hash. A changed plan invalidates previews.

## Source owners and planned files

Existing: `src/lib/settings/preferences.ts`, `src/server/db/schema/profile.ts`,
`src/server/repositories/profile.ts`, `src/app/api/settings/preferences/route.ts`,
`src/server/db/schema/{workouts,ai}.ts`,
`src/server/repositories/{cycle-editor,plan-drafts,sessions}.ts`,
`src/server/services/{cycle-activation,workout-snapshot}.ts`,
`src/lib/workouts/{snapshot,operations}.ts`, `src/lib/offline/{queue,sync-engine}.ts`.

Proposed: `src/lib/coach/contracts.ts`, `src/lib/cycles/plan-controls.ts`,
`src/server/db/schema/coach.ts`, `src/server/repositories/coach.ts`,
and an additive migration using the existing migration convention. Reuse plan-draft
payloads and validators instead of defining a second workout-plan schema.

## Persistence

- Add profile preferences with defaults and a monotonic cycle revision (baseline 0).
  Missing revision on a legacy client remains unknown, not silently defaulted to 0.
  Snapshot readers accept absence; newly written snapshots include the stored revision.
- `coach_threads`: owner, optional cycle and timestamps.
- `coach_messages`: thread, request ID, role, bounded text, status, optional
  AI-run and proposal references. Private, never shared knowledge.
- `plan_change_requests`: owner/cycle, reset/skip/edit kind, revision/context hash,
  validated proposal or draft reference, status/result/timestamps. Reuse for online
  control audit/idempotency, not a generic agent framework.
- Unique owner/request ID; reject same-ID/different-payload replay.
- Store immutable before/after schedule and prescription snapshots with applied
  changes, keyed by cycle/revision. Capture revision 0 before the first mutation;
  retain historical IDs and original dates needed for late-start recovery.
- Planned session starts gain optional `planRevision` and `plannedFor` local date;
  copy them from the snapshot used to materialize that session. Persist through
  operation parsing, IndexedDB and replay without replacing them during refresh.
  Add nullable original-plan provenance to persisted sessions for reconciliation.
- Extend AI-run task classification for conversation, preserving historical rows.
  Keep credentials server-side and raw private chat out of operational logs.
- Retention: private messages persist until thread/account deletion.
  Provide thread deletion, remove message content and detach optional links;
  retain minimal applied-change audit needed to explain preserved plans.
  Document retention; no analytics or training use.

## Steps

1. Verify schema, route ownership/error conventions and migration sequence.
   Before any DB change, take and verify a recoverable backup; retain additive
   migrations and historical data during rollback.
2. Extend preference validation/repository/route and compatible old-profile reads.
3. Add tables/indexes; specify thread deletion, cycle archival and account deletion FKs.
4. Implement bounded message and versioned preview/request contracts.
5. Inspect all cycle writers: edits, activation and controls increment revision.
   Apply also rechecks sessions/profile, not just a counter. Use consistent locking:
   controls and existing session start serialize on the same cycle row.
   Never hold locks across model/network calls or introduce reverse lock order.
6. Update `src/lib/workouts/{snapshot,operations,materialize-session}.ts`,
   `src/features/workouts/start-workout.ts`, `src/lib/offline/{queue,db}.ts`,
   `src/server/services/workout-snapshot.ts` and session persistence for provenance.
   `materializeSession` has one production caller: `start-workout.ts`; enumerate
   test callers before editing. Preserve all ten operation kinds. Optional fields
   are absent on legacy operations, never invented by replay or schema defaults.
7. Re-estimate, recording any schedule impact before proceeding.

## Validation checklist

- [x] Preference unit/DOM/route tests cover defaults, enum validation and escaped names.
- [x] Migration/ownership/retention/idempotency integration tests pass.
- [x] Cross-owner IDs and forged revisions cannot disclose or modify another user's data.
- [x] Conflicting writers/lock order audited against source.
- [x] Legacy snapshot and operation compatibility tests plus typecheck pass.
- [x] Snapshot → materializer → parsed queue → replay → session preserves original provenance.
- [x] Before-change snapshots retain all IDs/dates/targets required by recovery.

## Risk and rollback

A revision cannot discover another disconnected device's start. Package 2 owns
explicit recovery, not a claim of global knowledge. Rollback disables new writers
and entry points, retaining additive schema/data. Never restore a backup over newer workouts.

## Execution evidence — 2026-09-07

Canonical checklist: complete via `ak plan check`; `ak plan parse` derives `done`.
The legacy Pending table/frontmatter labels are stale because this CLI updates
checkboxes without rewriting them. Reindex succeeded; see the
[closeout report](../reports/pm-260907-coach-foundation.md).

Implemented: bounded coach preferences and accessible settings controls; omission
preservation across old settings/onboarding writers; owned private thread/message
and plan-request storage; immutable cycle snapshots; monotonic edit/activation
revisions; original snapshot → queued start → persisted session provenance.
No coach page, model conversation, control endpoint or late-device recovery UI
is enabled. Stored pending messages expire on read/begin/completion; a bounded
message reader and durable cancellation prevent stale completion from reviving
deleted/cancelled work. Upstream model cancellation remains package 3 work.

The controller verified readable local development/test backup dumps in
`/private/tmp/cyclefit-coach-backup-e9u3R7` (about 63 MB/127 KB) with
`pg_restore --list`. Additive migrations `0015` and `0016` were applied to both
local databases; no production migration or restore was performed. Backup
listing is not a full restore rehearsal.

Verification reported by the controller and
[tester](../reports/tester-260907-1649-coach-storage.md): 1,663 unit/DOM tests and
572 integration tests passed. Focused provenance integration 85 and coach
integration 29 are subsets, not extra tests. Lint, typecheck and Drizzle schema
alignment passed. The default `pnpm build` failed at a
Turbopack CSS-worker port bind with `EPERM`, including the escalated attempt.
`pnpm exec next build --webpack && pnpm exec serwist build` passed, with 89
precache URLs. This verifies a fallback production build, not a passed default
build command, browser journey or real-device test.

[Independent foundation review](../reports/code-reviewer-260907-coach-foundation.md)
found no blocking defect in its scoped review; preferences were excluded because
that reviewer authored them. The separate
[preference review](../reports/debugger-260907-preference-compatibility.md) passed
without findings. Package 1's functional validation checklist is complete; the
[closeout report](../reports/pm-260907-coach-foundation.md) retains the default-build
limitation and later-package release gates. No claim of full feature release is made.

Remaining packages are provisionally 8–13 engineering days, with the 2026-10-15
dogfood target unchanged and no throughput-based completion prediction. Package 2
must distinguish the first active snapshot revision from pre-activation edits.
Consistent snapshot metadata/tree reads are implemented in the subsequent
[read-only preview checkpoint](../reports/pm-260907-plan-previews.md); active
mutations still require the remaining recovery and approval gates.
