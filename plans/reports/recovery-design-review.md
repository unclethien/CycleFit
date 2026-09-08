# Original-workout recovery design review

Date: 2026-09-07. Read-only design review of the accepted
[plan-controls contract](../260907-1605-ai-coach-and-plan-controls/phase-02-plan-controls.md).
No source changes or database tests performed. The controller inspected the ledger
in parallel; this review concentrated on start validation, provenance, queue and UX.

## Recommended integration

The proposed signed-candidate approach is a suitable small design: an authenticated
preview validates a failed planned start against owned immutable original snapshots,
then explicit approval uses a short-lived token bound to owner, operation ID,
session/entity ID, canonical payload hash, selected revision/date and snapshot hash.
The existing ledger can record the original start once; a new recovery table or
new offline operation kind is unnecessary.

1. Parse the original operation through the existing schema. Only a planned
   `start_session` is eligible. A previous rejection is not durably recorded, so
   the server cannot prove the client previously submitted it: treat this as a
   not-yet-applied start requiring reconciliation, not a trusted client `failed` flag.
2. Verify owned cycle and original snapshot/day identity. Supplied revision/date
   constrain the candidates exactly; never let selection override known provenance.
   Missing fields require explicit original-schedule selection, not a clock-based
   guess or automatic selection. Return compact bounded candidates rather than raw
   historical snapshot trees.
3. On approval, check an exact scoped ledger replay before rejecting token expiry;
   a response lost after commit must remain recoverable. Bind replay to the selected
   revision/date/snapshot hash as well as original kind/entity/payload hash when
   a legacy payload can fit more than one snapshot. Persist selection metadata
   with the recorded result so a retry reports the actual accepted original.
4. Claim the original operation ledger identity, then lock owned cycle and canonical
   rows in the ordinary start order. Revalidate token, ownership, immutable snapshot
   and active-session eligibility inside the atomic materialize/result transaction.
   Keep the partial unique active-session index as the final race guard; never
   finish/abandon another active session automatically.
5. Materialize the original client-minted session/exercise/set IDs. Validate against
   selected original prescriptions, not today's targets. Source historical day name
   from the selected snapshot. Persist selected recovery provenance explicitly while
   retaining whether the original client omitted it in audit metadata; do not patch
   the queued operation to make its original hash change.
6. After server success, retry the unchanged original queue group. Its start replays
   from the ledger, and its dependent operations drain in their existing `seq` order.
   Keep the failed start and every dependent row through network/token/validation
   errors, including an approval whose response is lost.

## Exact touchpoints and safety boundaries

- `src/server/repositories/sessions.ts`: `validateStartSession` currently requires
  an active/current cycle and checks current day/targets; `startSession` then reads
  the current day name and inserts original IDs. Factor shared structural validation
  and materialization behind a server-only historical context. Do not add a
  client-supplied `skipValidation` or allow a planned start to masquerade as ad-hoc.
- Reuse `expectedPlannedSetRows`, `validatePlannedTargets`, and `validateSetPayload`
  from the existing validation boundary. Continue checking unique client IDs,
  exactly one occurrence of every original planned row, exercise identity/order,
  side/set-number shape, modality and measurement bounds. Preserve legitimate
  per-set warm-up roles and actual queued measurements; do not manufacture performed
  measurements from plan targets.
- `findOwnedSetContext` and `findOwnedExerciseLogContext` currently read assisted
  targets through the live planned row; subsequent set operations also consult
  current canonical modality/laterality. A historical context must preserve the
  relevant original assisted/metadata interpretation where the current plan changed,
  or dependent queued sets can still fail after a recovered start succeeds.
- `cycle-revisions.ts`: choose the first captured active snapshot as the active
  baseline (or unchanged migrated active revision 0), not `revision > 0` as evidence
  of active changes. Draft edits and activation already increment the counter.
  Ordinary starts missing provenance require reconciliation after an active-plan
  change; accepted original ledger replays retain priority over that admission test.
- Existing FKs require live original cycle/day/planned-exercise identities. Reset
  must archive the original tree; rotation must retain those IDs. A changed day
  offset is expected and recoverable. Missing identities or changed ownership
  relationships stay explicitly unresolved; do not recreate deleted rows or attach
  recovered work to a replacement plan.
- Snapshot/Today/start admission need completion by owned cycle/day identity.
  `WorkoutCard` currently offers every non-rest today plan when no session is active,
  and `validateStartSession` has no completed-day guard. A recovered rotated workout
  must not be offered/accepted again at its moved date merely because its original
  scheduled date differs. Aggregate `sessionsDone` alone cannot establish this.

## Recovery UX assessment

The proposed extension to `FailedOperations` is appropriate:

- Offer **Review original schedule** on failed planned-start rows. Candidates show
  original local date and workout name prominently, revision secondarily. Escape all
  names as text. Start radio selection empty even if only one candidate exists.
- Explicit confirmation explains that pending sets are preserved and another active
  workout cannot be ended by recovery. A failed start fitting no trustworthy candidate
  remains visible with its queued data retained.
- Reset selected candidate/token when operation ID or payload hash changes. Re-read
  the queued row before confirmation. While approval is pending, disable the same
  sheet's confirm/retry/discard controls to avoid conflicting local actions.
- Do not reuse `FailedOperationsSheet.run()` unchanged for network approval: its
  generic catch message describes local queue storage failure. Show actual recovery
  errors inline. Recovery requests must carry the queue-owner header and use the
  same-owner reauthentication boundary for 401/403.
- On approval success, retry the original group through the engine; do not discard,
  re-enqueue or change IDs. Say recovery was accepted and remaining changes are
  syncing, rather than claiming Saved before the drain confirms them.

## Feasible ownership split

| Owner          | Files/responsibility                                                                                                                                                                     |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backend helper | Session validation/materialization and historical-context helpers; revision candidate reads and optional captured metadata; dedicated recovery service/contract and focused server tests |
| Controller     | Existing ledger integration, authenticated recovery routes, failed-operations UI and queue-owner handling, snapshot/day-completion presentation and normal-start coordination            |
| Tester         | New isolated recovery integration/DOM tests after contract names settle; no edits to controller/helper production files                                                                  |

`sessions.ts` and shared operation contracts need a single writer. The controller
should request helper changes there rather than editing it simultaneously. Ordinary
start guard and recovery validator must agree before either endpoint is enabled.

## Known limits requiring explicit closeout

The backend helper identified absent historical canonical metadata in existing
revision snapshots (name/slug/modality/laterality). The controller approved optional
metadata capture for new snapshots and an explicit unresolved response for snapshots
without trustworthy metadata. This avoids trusting changed catalog semantics, but
has a material compatibility consequence: `captureCycleRevision` returns early for
an existing `(cycle, revision)` and immutable snapshots cannot be enriched in place.
The foundation's already-captured active snapshots therefore remain metadata-free;
a known original revision cannot be silently replaced by a newer candidate. Record
this remaining recovery-acceptance limitation and keep the queue available until a
trustworthy compatibility path or explicit resolution exists.

The controller also scoped the current helper to active/archived current cycles and
originally active snapshots, excluding completed-current-cycle recovery from that
assignment. That boundary is not independently justified as full satisfaction of all
late-history scenarios; it remains a documented pending case rather than a reason
to discard a completed cycle's late operations.

No missing decision blocks the proposed bounded implementation. Before claiming
the complete plan-controls recovery acceptance, verify cross-owner/forged-token and
replay cases, ambiguous legacy selections, active-session races, lost approval
responses, unchanged dependent sets, and prevention of duplicate moved workouts.

Status: DONE_WITH_CONCERNS

Summary: Signed explicit recovery can reuse the original ledger and queue safely.
Main risks are historical metadata compatibility, unchanged original identities,
dependent-set interpretation and moved-workout completion admission.

Unresolved questions: no new user decision required for this bounded implementation;
legacy metadata and completed-cycle limitations must remain explicit acceptance gaps.
