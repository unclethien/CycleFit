# Coach foundation review

Date: 2026-09-07. Scope: pending package 1 implementation of contracts, private coach persistence, migration, cycle revisions, and original workout provenance. This reviewer did not review the preference code they authored. Read-only review; no production code or database changes.

## Verdict

No blocking or actionable correctness defect found in the reviewed scope. This is a code-review verdict, not a declaration that package 1's remaining delivery gates passed. Full integration/build evidence and documentation closeout remain with the controller.

## Evidence

- Owner isolation: `src/server/repositories/coach.ts` checks the owner before locking or returning a thread; cycle, draft, AI-run and proposal references are checked against the caller. The owner/request/role key and request payload hash prevent same-ID/different-input coach replays. Plan requests use an owner/request key, payload hash, cycle ownership and expected revision before inserting intent.
- Cancellation and deletion: beginning, completing, cancelling, reading and deleting a thread serialize through its row. Completion updates only a pending response before its deadline; cancellation makes that predicate false. Deleting a thread cascades its messages and makes a later completion fail the owned-thread lookup. The minimal plan request audit is not a child of a private thread, so deleting private conversation does not erase it.
- Lock ordering: existing `replaceCyclePlan`, `activateCycle`, and planned `startSession` lock the owned cycle before inspecting/mutating its child rows. Revision capture reuses that cycle lock; it does not introduce a later acquisition of another cycle. Coach transactions contain no model/network call. Beginning a coach turn additionally locks its owner before its thread to serialize owner-wide request identity reuse; other thread lifecycle operations do not acquire an owner lock after the thread.
- Immutable snapshots: `src/server/repositories/cycle-revisions.ts` captures complete cycle/day/group/prescription rows with historical identities, absolute planned dates and numeric strings. It returns without overwriting an existing `(cycleId, revision)` snapshot. Draft replacement captures before deletion and captures again after advancing; activation records both draft and active states in its transaction. New cycles capture revision 0, and legacy cycles capture their current baseline before the first edited/activated mutation.
- Legacy compatibility: `src/lib/workouts/snapshot.ts` and `operations.ts` accept absent provenance without defaulting it to zero. Materialization copies the cached revision when known and its original planned date. The existing queue serializer preserves the parsed payload, and session insertion stores nullable original provenance. Starts with supplied mismatching revision/date are rejected before insertion; legacy starts remain accepted while active-plan controls are unavailable.
- Schema/migration alignment: `drizzle/0015_coach-and-plan-provenance.sql` adds the conversation task enum value, coach tables, revision snapshots, baseline revision and nullable session provenance. Table/FK/index definitions match the reviewed schemas. Thread/account deletion cascades private messages; cycle deletion detaches optional thread links and removes cycle-owned audit. Archiving a cycle through status would preserve those rows.
- Scope: message and completion contracts bound plain text and reject arbitrary extra actions. Plan requests reference the existing draft representation rather than introduce a parallel workout-plan schema. Recording a request is explicitly intent-only and has no plan application path.

## Fresh verification

Command run by this reviewer:

```sh
pnpm exec vitest run --project unit tests/unit/coach-contracts.test.ts tests/unit/materialize-session.test.ts tests/unit/workout-operations-schema.test.ts tests/unit/workout-snapshot-contract.test.ts
```

Result: **4 files passed, 82 tests passed**, 2026-09-07 16:52 local. Read the real-DB revision/provenance integration cases; did not run database tests because another agent/controller owns their exclusive execution.

## Package 1 criteria still requiring controller evidence

- Full migration/ownership/retention/idempotency integration results, including the real snapshot → materializer → IndexedDB → refreshed cache → replay → persisted session case.
- Final typecheck/build and review of the separately authored preference slice.
- Durable documentation of shipped preferences/provenance and private-message retention, plus the required remaining-effort and schedule-impact estimate in the phase record.
- Backup/recovery verification is controller-owned and was not independently repeated.

The dedicated coach route, active controls/recovery, server-computed approval safety/context checks, bounded inference-context assembly, and upstream transport cancellation are intentionally later packages. Their absence is not a package 1 defect and must not be represented as shipped behavior. Follow-up source inspection confirms `readCoachMessages` now expires overdue pending records and bounds its result to the latest 100 messages; the earlier worker-loss expiry concern is addressed at persistence level. Model transport and upstream cancellation remain later conversation work.

Status: DONE_WITH_CONCERNS

Summary: Reviewed foundation changes independently of the preference implementation; no blocking defect found. Remaining concerns are unclaimed controller verification/documentation gates and explicitly deferred conversation transport integration.

Unresolved questions: none.
