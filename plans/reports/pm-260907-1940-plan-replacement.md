# Reset and replacement checkpoint — 2026-09-07

Status: DONE_WITH_CONCERNS

## Outcome

Phase 2's server workflow is complete for both controls. Rest-day rotation was
already applying under the cycle lock; this session added the reset workflow —
record intent, plan a replacement while the current plan stays live, approve
atomically, or cancel — and made the apply route dispatch on the recorded
request's kind. No user-facing control exists yet and both controls stay
disabled in the interface, so Phase 2 is not complete. Changes remain
uncommitted after foundation commits `aee063f` and `227abfd`; nothing was
deployed.

## What changed

Approval resolution is now one module, `plan-change-approval.ts`: find the row by
owner and request id, refuse a mis-addressed cycle, a mismatched fingerprint or
revision, or a closed request, and replay an applied row's stored result.
Rotation and reset both start there and only then diverge.

`plan-replacement.ts` owns the reset. Generation runs outside any lock through
`generateFirstCycle` with a `replacement` option that skips the one-active-cycle
guard — only this workflow sets it — and binds the new draft to the request via
the existing `draft_id` column. Approval, inside the applying transaction, reloads
the context under the row lock, refuses if any session exists on the cycle
(active, completed or abandoned with zero sets) or if the fingerprint moved,
snapshots the old cycle, archives it, advances its revision, links the
replacement through `previous_cycle_id` and activates it with the same validity
checks a first cycle receives. Activation's core became `activateDraftCycle(tx, …)`
so it can run in that transaction; the public `activateCycle` wraps it unchanged.

A replacement that no longer activates throws `PlanChangeRolledBack` inside the
transaction. Returning a refusal there would commit the archive; throwing undoes
it, and the dispatcher turns the reason into an ordinary conflict. The request
stays pending, so the user can plan again and approve.

Cancel deletes the drafted replacement cycle, marks its draft rejected — as a
declined first draft would be — and closes the request. It never touches the
current plan.

Routes: `POST /api/cycles/{cycleId}/changes` records intent (400 when the body
names another cycle, 409 on a replayed id with a different body or a stale
revision), `…/changes/replacement` plans, `…/changes/apply` approves either kind,
`…/changes/cancel` withdraws. No migration: `plan_change_requests` and its
`draft_id` already existed.

## Verification

| Gate                     | Evidence                                         |
| ------------------------ | ------------------------------------------------ |
| Full integration         | 40 files / 685 tests passed                      |
| New replacement tests    | 18 integration tests passed; included above      |
| Rotation apply tests     | 14, including the new rotation-versus-start race |
| Race stability           | Both race suites rerun three times, no failure   |
| Unit and DOM             | 133 files / 1,734 tests passed                   |
| Lint                     | Clean on touched files                           |
| Typecheck                | Clean                                            |
| Production bundle        | Not rerun in this session                        |
| Browser/phone/deployment | Not performed or claimed                         |

Replacement coverage: drafting leaves the current plan live and binds the draft
to the request; the waiting draft is reused unless regeneration is asked for; a
started workout refuses both generation and approval; approval archives and
activates in one step with the old revision snapshotted; replay; approval with
no replacement; a workout started after the intent, an abandoned zero-set
session, a profile change and a plan revision each refuse and close the request;
a damaged replacement rolls the archive back; a concurrent approval and session
start let exactly one win; a forged fingerprint; cancel and its replay; an
applied request cannot be cancelled; the four routes.

One test was reshaped during the session: removing the user's equipment to make
the replacement invalid produced `context_changed`, because the fingerprint
deliberately binds equipment. That refusal is the intended behaviour, so the
rollback test now damages the replacement's own stored plan instead, which only
activation sees.

## Plan progress

Phase 2 checklist: ten of eleven items now have test evidence and are checked.
Item 6 stays open — reset↔start, skip↔start and the abandoned zero-set session
are covered, but simultaneous `edit` has no writer until the Phase 3 proposal
workflow exists. `plan.md` now shows Phase 1 complete and Phase 2 in progress.
`docs/DATA_MODEL.md` and `docs/OFFLINE_SYNC.md` describe the four change
endpoints and the approval invariants.

## Remaining gates

- Today "Take rest today" and Plan "Reset plan" controls, calling
  preview → record → (replacement) → approve, with the availability exception
  surfaced for acknowledgement.
- Client-side gate draining pending cycle operations before a control is
  offered.
- Snapshot, Today and Plan refresh after apply; invalidation of other open
  proposals.
- Production bundle and the default Turbopack worker-bind limitation remain
  untested.

## Unresolved questions

- Should both controls ship in the UI together, or rotation first? The server
  now supports both, so the earlier sequencing question no longer forces a
  choice; it is a product call.
- Should a cancelled reset keep the discarded replacement's `ai_runs` row marked
  as rejected (current behaviour, matching a declined first draft), or should it
  be recorded distinctly as withdrawn?
