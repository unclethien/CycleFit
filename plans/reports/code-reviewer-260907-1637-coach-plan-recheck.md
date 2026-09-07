---
title: "Coach plan amendment re-review"
date: 2026-09-07
status: ready-for-implementation
scope: plan-review-only
---

# Coach plan amendment re-review

## Summary

READY at plan level. User approved the recommendations from the
[initial review](./code-reviewer-260907-1624-coach-plan-readiness.md).
The existing four-package plan was amended without dropping features. One
independent read-only reviewer rechecked all three findings against source and
reported no new blocking contradictions. Implementation and release are not approved
by test evidence yet; their checklists remain pending.

## Findings closed

| Finding                                        | Amended contract                                                                                                                                                                           | Required implementation proof                                                                                                 |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| Legacy offline start loses original schedule   | Snapshot/materializer/queue/session carry original revision/date; missing legacy fields remain unknown; unchanged baseline cycles retain admission; changed cycles enter explicit recovery | Pre-upgrade and versioned stale starts, replay, dependent sets, retained prescription and no duplicate scheduled completion   |
| Numeric edits have no defined authority        | Complete server-computed target bundles; model selects permission IDs; pain/history/structure guards; atomic anti-compounding; separately confirmed user-entered values                    | Forged or stale permission, mixed bundles, repeated evidence, missing history, pain, units and false user provenance rejected |
| Chat promises limits not enforced by transport | Coach-only output cap and shared 45-second deadline; bounded input including repair; no failed-POST retry; durable cancellation/deletion prevents late persistence                         | Outgoing limits, full deadline, repair, cancellation races, ambiguous failure and unchanged planner defaults                  |

Owners: [contracts](../260907-1605-ai-coach-and-plan-controls/phase-01-start.md),
[controls](../260907-1605-ai-coach-and-plan-controls/phase-02-plan-controls.md),
[conversation](../260907-1605-ai-coach-and-plan-controls/phase-03-coach-conversation.md),
[acceptance](../260907-1605-ai-coach-and-plan-controls/phase-04-interface-and-acceptance.md).

Source checks: `src/lib/workouts/{operations,materialize-session}.ts`,
`src/features/workouts/start-workout.ts`, `src/lib/offline/queue.ts`,
`src/server/repositories/sessions.ts`, `src/server/services/workout-prescriptions.ts`,
`src/domain/progression/{from-cyclefit,next-prescription}.ts`,
`src/server/ai/gateway/structured-output.ts`.

## Whole-plan consistency sweep

- Re-read `plan.md` and all four package files after substantive amendments.
- Three decision deltas propagated through contracts, steps, tests and UI acceptance.
- Parent roadmap and whole-app Phase 4/5 assumptions distinguish on-demand edit
  permission from future cycle-review action generation.
- Estimate revised transparently: 10–16 engineering days, previously 8–12.
  This is provisional, not measured delivery performance or a changed milestone.
- No remaining blocking contradiction identified; controls still require proven
  recovery before release. No code or database migration was executed.

## Recommendation

Begin package 1 with focused contract/compatibility tests and additive persistence.
Back up before database changes. Preserve the deferred phone/gym and qualified
knowledge-review gates. No model rescan or knowledge upload is needed for this amendment.

## Unresolved questions

None blocking plan readiness. Runtime latency, integration correctness and recovery
remain test obligations, not results established by this review.
