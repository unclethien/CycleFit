# Coach conversation interface — 2026-09-07

Status: DONE_WITH_CONCERNS

## Outcome

The coach is reachable and usable. A user opens it from Today, the plan list or
a saved cycle under the name they gave it, asks a question, sees the reply
arrive, and — when the coach proposes a change — reviews the exact before/after
targets and approves or rejects it through the same recorded-request path a
manual control uses. Nothing has been opened in a browser or on a phone, the
production bundle was not rebuilt, no deployment happened, and the authorized
live smoke test has not been run. Every claim below rests on unit, DOM and
route tests.

## What changed

**The route.** `src/app/(app)/coach/page.tsx` is a Server Component shell that
resolves the saved coach name and this deployment's AI switch, then mounts the
conversation inside the sync-engine provider so a proposal can be gated on the
queue exactly like the manual controls. There is no sixth bottom-nav slot: the
coach is entered from the screens it can talk about.

**The conversation.** `coach-screen.tsx` shows one conversation at a time — the
newest thread — with the AI disclosure on screen, the owned history oldest
first, and a pending reply that offers Stop. The pending assistant row is
claimed in the database before the model is called, so the screen refetches the
thread the moment it issues the send and derives the pending row (and the id
Stop needs) from that read rather than from a response that has not arrived.
Failures are named, not generic: `ai_disabled`, `not_found`, `conflict`,
`context_too_large`, `failed`, `timeout` and `cancelled` each say what happened,
and only `failed` and `timeout` offer a retry. The typed question stays in the
box until a turn succeeds, so a failure never loses it and `Try again` re-sends
under a fresh request id. Question starters fill the composer and focus it
without sending. Deleting a thread confirms first and says what deletion keeps.
The status line is `role="status"` with `aria-live="polite"` and never moves
focus.

**The client.** `src/lib/coach/coach-client.ts` has its own fetch because
`fetchJson` discards `error.details`, and the coach's failure reasons are the
difference between offering a retry and lying about one. It parses the reason
and the pending message id, and exposes `retryable` as a property of the error
rather than a judgment the screen re-derives.

**The proposal review.** `coach-proposal-review.tsx` refuses to offer approval
without a diff. It approves by `{requestId, expectedRevision, contextHash,
acknowledgeAvailabilityException}` — the recorded request the turn already
wrote, never a second one — refreshes the sync state immediately beforehand,
refuses when the applied kind differs from the kind that was reviewed, rejects
through `cancelPlanChange` and says the plan is unchanged. A reset keeps its two
steps: draft the replacement, review it, then approve, with the old plan
available until then. A replayed turn that returns no preview offers a link to
the plan instead of an approval.

**The diffs.** `src/features/cycles/plan-change-preview.tsx` is shared by the
coach and the manual controls: moved dates, one-off unavailable dates and
consecutive workouts for a skip; per-exercise before/after sets, reps, load and
duration for an edit. Each edit row is labelled by authority — the app's
computed option, the user's confirmed values, or an exercise swap — so a number
the app computed never reads as one the user typed. The existing rest-day
control now renders the same component instead of its own copy.

**The entry points.** `coach-entry.tsx` is one component used by all three
screens, so the coach is called the same thing everywhere. Today learns the name
and the AI switch from `/api/onboarding/status`, which it already reads —
following that route's own precedent for `unitSystem` rather than extending the
offline snapshot's schema and cold-start contract.

## Verification

| Gate                     | Evidence                                              |
| ------------------------ | ----------------------------------------------------- |
| Typecheck                | Clean                                                 |
| Lint                     | Clean on every touched file                           |
| Formatting               | `prettier --check` clean over src, tests, docs, plans |
| Unit                     | 83 files / 1,267 tests passed                         |
| DOM                      | 59 files / 575 tests passed                           |
| Integration              | 42 files / 716 tests passed                           |
| New DOM tests            | 24 (conversation 9, proposal review 10, entries 5)    |
| New integration tests    | 3 (status route coach name and AI switch)             |
| Production bundle        | Not rerun; the shell hook refuses the command         |
| Live smoke test          | Not run                                               |
| Browser/phone/deployment | Not performed or claimed                              |

The conversation cases: the disclosure is on screen; asking clears the box only
after the reply lands; a timeout keeps the typed text and offers a retry;
`ai_disabled` offers none; Stop cancels a reply that is still pending; deleting
confirms before it deletes; a starter fills the box without sending; AI-off and
offline are honest closed states, and offline says workout logging continues.

The review cases: the diff shows the real values and labels their authority;
approval sends exactly the recorded request and records nothing new; a
mismatched applied kind is an error, not a silent success; rejecting says the
plan is unchanged; a skip needs its availability acknowledgement; a reset drafts
then approves and lands on the replacement cycle; a device with queued work
cannot approve; a preview-less replay offers no approval; a substitution shows
the swap with no load.

The entry cases: Today offers the coach under the saved name and links to
`/coach`; with no model behind the deployment it offers nothing; the plan list
offers it above existing plans; a saved cycle offers it and a cycle being
written does not.

## Plan progress

Package 4 moves to in progress with a checkpoint listing what shipped and what
remains; its phase-wide validation boxes stay unchecked because the production
build and the browser journeys have not run. Package 3's checkpoint no longer
says no interface exists. The plan index checks the two acceptance boxes for
Today/Plan exposure and for read-only questions requiring approval, on test
evidence only. `docs/AI_SAFETY.md`, `docs/AI_ARCHITECTURE.md`,
`docs/FRONTEND_DATA_ARCHITECTURE.md`, `docs/PRODUCT_SPEC.md` and
`docs/DESIGN_SYSTEM.md` describe the conversation surface, its client, its route
in the data architecture, its place in navigation and its screen grammar.

## Remaining gates

- No acceptance-matrix journey has been run in a production browser, including
  offline reconnect. The AI-disabled, provider-down and offline paths are proven
  by DOM and route tests alone.
- A proposal is reviewable only in the session that produced it. A reload loses
  the preview, and the review then offers a link to the plan instead of an
  approval.
- An offline cold start shows no coach entry until the status read answers,
  because the entry is gated on the AI switch and that answer is not in the
  offline snapshot.
- Structural edits — groups, exercise order, frequency or availability through a
  validated replacement — are unimplemented in the permission layer, so the
  coach cannot propose them.
- The production bundle and the authorized synthetic live smoke test.

## Unresolved questions

- Should a proposal survive a reload — re-previewed from its recorded request —
  or is a proposal correctly a session-scoped offer that a user must ask for
  again?
- Should the coach entry appear offline as a disabled row that explains itself,
  rather than being absent until the status read answers?
