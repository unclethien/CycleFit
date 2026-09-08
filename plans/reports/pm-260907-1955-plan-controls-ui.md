# Plan controls in the interface — 2026-09-07

Status: DONE_WITH_CONCERNS

## Outcome

Both Phase 2 controls are now reachable by a user. **Take rest today** appears
under the Start button on the Today card for a planned workout day; **Reset
plan** appears on an active cycle's page. Each is closed while the device has
anything queued and re-checks that right before approving. After an apply the
live snapshot and cycle queries are invalidated and the route refreshed; a reset
navigates to the replacement. Phase 2 is still not complete — see below — and
nothing has been opened in a browser or on a phone.

## What changed

`src/lib/cycles/plan-change-client.ts` is the one client path to the change
endpoints: preview, record, replacement, approve, cancel. Every response is
parsed with a schema before the interface reads it, and the module owns the
drain gate, `planControlAvailability`, which maps the sync engine's published
state to ready / syncing / offline / reauth / unknown with a sentence for each
closed state. Any queued row closes the gate, not only a failed one.

`rest-today-control.tsx` previews a rotation for the plan's cached revision and
date, lists every move, requires an explicit acknowledgement when a workout
would land on a day the user does not usually train, then records the intent and
approves it under one request id minted per review. `reset-plan-control.tsx`
walks preview → record → draft replacement → review link → approve, with "Keep
current plan" cancelling the recorded request and discarding the draft. Both
re-read the engine right before recording and treat a refusal as the end of the
review: the plan the user saw may no longer be the live one.

Two server-side adjustments fell out of the interface work. `EditableCycle`
carries `revision`, because a reset preview must name the revision it was read
against. And a successful apply marks the cycle's other pending requests stale
in the same transaction — with two devices each holding a reviewed request, the
loser would otherwise sit open until someone tried it.

The cycle editor gained a `resetControl` slot; the page mounts the control
inside `SyncEngineProvider`, which the editor otherwise has no use for.

## Verification

| Gate                     | Evidence                                       |
| ------------------------ | ---------------------------------------------- |
| Full integration         | 40 files / 687 tests passed                    |
| Unit and DOM             | 136 files / 1,751 tests passed                 |
| New DOM tests            | 6 rest control, 5 reset control                |
| New unit tests           | 6 gate cases                                   |
| New integration test     | Other pending requests closed when one applies |
| Lint                     | Clean on touched files                         |
| Typecheck                | Clean                                          |
| Production bundle        | Not rerun; the shell hook refuses the command  |
| Browser/phone/deployment | Not performed or claimed                       |

DOM coverage: the rest control is absent for a cached plan without a revision,
closed while syncing, sends preview → record → approve naming one request id,
refuses to approve an unacknowledged availability exception, stops before
recording when the queue filled during the review, and shows a 409's message
while dropping the stale review. The reset control is closed while syncing,
sends only a preview before the user confirms, drafts against the recorded
request and approves it with navigation to the replacement, cancels through the
recorded request, offers plan-again only with a model, and leaves the user on
the failed step after a refusal.

## Plan progress

Phase 2 steps 1–6 have implementation and test evidence. Checklist item 6 stays
open: simultaneous `edit` has no writer until Phase 3's proposal workflow. Plan
acceptance boxes 4 and 5 are checked on test evidence alone. `plan.md`,
`docs/DATA_MODEL.md` and `docs/OFFLINE_SYNC.md` describe the controls and the
gate.

## Remaining gates

- Production bundle and the default Turbopack worker-bind limitation remain
  untested.
- Phase 4 owns the coach-named copy, the explanation when no rest day is
  eligible (today the server's refusal message is shown), and the acceptance
  pass on a device.
- A reset request whose review the user abandons by navigating away stays
  pending until it is closed by an apply, a cancel or a stale revision; the
  server refuses it correctly but the row lingers.

## Unresolved questions

- Should abandoned pending requests be expired by age, or is closure by the next
  apply enough?
- Should a cancelled reset record the discarded draft as withdrawn rather than
  rejected? Carried from the previous report.
