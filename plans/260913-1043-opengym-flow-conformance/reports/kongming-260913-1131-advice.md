---
title: "Kongming advice on openGym-inspired flows"
date: 2026-09-13
model: gpt-6-astra
reasoning: high
status: qualified-go
---

# Kongming advisory checkpoint

User requested `ak-plan --advice`, explicitly retaining Astra High. The native
Kongming role ran with that model/effort override. This is product/design counsel,
not a second complete source or phase audit. Source-review evidence remains in
[source-review.md](./source-review.md).

## Counsel

**GO, with a bounded design checkpoint before broad implementation.** The accepted direction—openGym-inspired flow, a focused workout with an overview, and preservation of CycleFit’s training behavior—is coherent. The risk is letting the six correctness repairs become the definition of success while the intended experience remains implicit.

This is qualified counsel: the combined document output was truncated, and the checkpoint ended before source scouting. I cannot claim a complete phase review or independently confirm implementation seams.

1. **Make the visible outcome the opening acceptance contract.**  
   Describe one concrete journey: identify today’s workout → start or resume → understand the current exercise and set → log it → rest → see what comes next → finish confidently. Attach each diagnosed repair to the point in that journey it improves. Keep all six repairs; express their purpose through user behavior.

   **Visible gain:** users can immediately tell what to do next and whether their action succeeded.

2. **Resolve the focused-workout interaction before changing the whole screen.**  
   Preserve the accepted focused view and overview. Specify what receives focus after completing a set, how superset partners advance, how users jump through the overview, and what remains intact when they return. Typed values, timers, and queued writes are acceptance conditions for these transitions.

   The design-system documentation describes today’s active workout as a sequence of exercise blocks, with superset cards, set controls, and timer surfaces. Moving to focus changes navigation and information hierarchy; styling alone cannot establish that interaction.

   **Visible gain:** less scanning during training, with the whole workout still accessible.

3. **Use one representative workout as the first integration slice.**  
   Carry a workout containing a superset and timed work through start, editing, overview navigation, logging, rest, resume, and finish. Include pending-write feedback in that slice. This is sequencing, not a reduction of the remaining screen review or repair scope.

   **Visible gain:** the central experience becomes reviewable early, so later screens follow a proven interaction pattern.

4. **Keep full-screen re-review, but give it explicit design criteria.**  
   For each affected screen, review primary action, information hierarchy, density, navigation, and empty/loading/error states. Judge whether it belongs to the same product as the focused workout. Use the existing design system’s controls, sheets, typography, and navigation grammar; avoid reopening the entire visual language without a demonstrated need.

   **Visible gain:** Today, Plan, Workout, and supporting screens feel connected rather than individually repaired.

5. **Separate functional completion from rendered acceptance.**  
   Functional checks should establish that the six repairs work and training state survives transitions. Rendered review should establish that the current set, next action, timer, overview, and completion feedback are understandable at realistic phone sizes. Passing one gate should not imply passing the other.

   **Visible gain:** the result is both dependable and easier to use.

The architecture boundary already supports this approach. CycleFit explicitly records that it adapts openGym’s frontend while retaining its own server, data model, offline sync, and AI layers. That favors adapting presentation and interaction around existing behavior, rather than turning this into backend convergence. See [NOTICE.md:30](../../../NOTICE.md:30). Its existing attribution also covers derived controls, sheets, navigation, and timer behavior; retaining provenance is an established convention, not a new workstream. See [NOTICE.md:8](../../../NOTICE.md:8).

**Evidence boundaries:** verified documentation establishes the existing visual vocabulary and adaptation boundary. It is a reasonable design assumption that focus will reduce scanning; that still needs rendered validation. Navigation-state ownership, timer lifetime, queued-write handling, and the six diagnoses were not independently source-verified in this checkpoint. I have no confirmed technical correction to add, and would not reopen resolved risks without new evidence.

The user should visibly gain a clearer starting point, a calmer workout screen, predictable movement through sets and supersets, an accessible overview, and trustworthy progress and completion feedback. Those outcomes should lead the delivery narrative; the repairs make them dependable.

Status: DONE_WITH_CONCERNS  
Summary: Proceed with the accepted scope, anchored by a concrete workout journey and an early representative implementation slice.  
Concerns/Blockers: No demonstrated blocker. Full phase/source verification and rendered acceptance remain unconfirmed by this advisory checkpoint.

## Controller disposition

Accepted: lead with the visible workout journey; add a bounded layout/interaction
checkpoint before broad implementation; make a superset/timed workout the first
training integration example; use explicit per-screen design criteria and
separate functional from rendered acceptance. Retain all six repairs and the
full inventory. Preserve the existing phase sequence and explicit manual
focus-unit navigation; this counsel supplies no new source evidence warranting
an architecture reversal. Carry `--advice` into later implementation checkpoints.

## Unresolved questions

Whole-plan consistency sweep: reread `plan.md` and all four phase files after
edits. Checked five deltas: visible journey, bounded design checkpoint, explicit
focus transitions, representative integration example, separate acceptance
columns. Phase order and all six repairs remain intact; zero unresolved
contradictions. Controller separately enumerated Coach key/host consumers.

No new product question. Current rendered evidence remains pending. Truncated
input limited this advisor's review; do not report it as full code verification.
