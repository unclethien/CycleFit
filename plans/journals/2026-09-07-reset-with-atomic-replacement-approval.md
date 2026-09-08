# Reset with atomic replacement approval

**Date:** 2026-09-07
**Plan:** `plans/260907-1605-ai-coach-and-plan-controls/`, Phase 2 step 4

## What happened

The reset control's server side landed today: record intent, plan a
replacement, approve, cancel. The shape that made it tractable was refusing to
treat reset as a variant of rotation. Both are approvals of a recorded request,
so they share how a request is resolved — owner, cycle, fingerprint, revision,
status — and nothing else. The apply route reads the recorded `kind` and hands
off; a client cannot pick the operation.

The decision worth recording is how refusals inside the approving transaction
behave. Before any write, a refusal returns normally so the stale mark commits
and the user sees a fresh conflict. After the archive has been written, a
refusal must not return — it throws, the transaction rolls back, and the old
plan is exactly as it was. The line between the two is the first `UPDATE` on the
old cycle, and the code is arranged so that every eligibility check sits before
it and only activation sits after.

## What surprised me

The test meant to prove that rollback first failed with `context_changed`
rather than `replacement_invalid`. I had removed the user's equipment to make
the replacement's exercises unequippable, forgetting that the context
fingerprint binds equipment on purpose — a user who changed their gear should
review the plan again, not have a stale approval go through. The refusal was
the right one; the test was aiming at the wrong layer. Damaging the
replacement's own stored plan reaches activation without touching anything the
fingerprint covers.

The fixture also assumed a freshly activated cycle sits at revision 0.
Activation snapshots the draft and advances the revision, so every preview came
back `stale_revision`. Reading the live revision after activation fixed all
eighteen at once, and the assertions became relative to it rather than to zero.

## Later the same day: the controls

Both controls went in behind one client module. The choice I want on record is
where the drain gate reads from. A fresh Dexie count would be more literal, but
the engine already publishes `pendingCount` for the Today badge, and a second
definition of "the queue is empty" is exactly how the badge and a control would
one day disagree. The controls read the engine's state, and re-read it through
`refreshState()` right before approving, which is the moment that matters.

The eager staleness on the server came out of writing the Plan control: with
two devices each holding a reviewed request, the second would have sat
"pending" until someone tried it. Closing it when the first applies costs one
update inside the same transaction.

## What is not done

Checklist item 6 is open because simultaneous `edit` has no writer yet. The
production bundle was not rerun — the shell hook refuses the command — and
nothing was opened in a browser or on a phone. Phase 4 still owns the coach
voice and the explanation for a day with no eligible rest. None of this is a
release claim.
