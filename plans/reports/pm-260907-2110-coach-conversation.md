# Coach conversation and validated proposals — 2026-09-07

Status: DONE_WITH_CONCERNS

## Outcome

A coach turn now runs end to end on the server. A question is answered from the
user's real plan and log, and anything the coach proposes is one of the actions
the server had already decided was possible — a rest-day move, a reset, a
computed target bundle or a substitution — recorded as pending intent the
existing approval path decides on. Editing a live plan gained its own
deterministic permission layer, so no number in a plan ever originates from a
model. Package 3 is not complete: there is no interface for any of this, and
nothing has been opened in a browser or on a phone. No deployment happened and
the authorized live smoke test has not been run.

## What changed

**Transport.** `callForJson` accepts a policy: an output cap, a total deadline,
whether a failed POST may be replayed, whether one repair is allowed, and a
caller abort signal. The coach's policy is 45 seconds for both the request and
the whole turn, no replay of a failed POST, and one repair bounded by whatever
time is left. Planner defaults are untouched.

**Gateway.** `coachReply` on both implementations, under the `fast` role, with a
strict `coach_response_v1` schema whose proposal variants are a closed set. The
run row's input hash follows the message and the conversation without storing
either text. `FakeGateway` computes its reply from the real context — the
planned exercise count, what the log actually holds — and carries a
`forged_action` fault so the offer check has something real to refuse.

**Conversation.** The turn is claimed in the database before any model call, so
a retry or a second device finds it rather than starting another.
`assembleCoachContext` builds the allowlisted context; offers come from the plan
controls' own read-only previews plus the edit permissions. A proposal that does
not name an available offer fails the turn and writes no request row.
Cancellation and thread deletion win: completion only writes to a turn that is
still pending and whose thread still exists.

**Edit permissions.** `editPermissionsFor` is pure and offers whole bundles, not
mixable ceilings. A prescribed bundle exists only when the engine has something
new to say from at least one completed working set. The option id hashes the
policy version, owner, cycle, revision, day, planned exercise, exercise, unit,
profile fingerprint, the bundle, the prescription's policy and kind, and a
fingerprint of the working sets it read — so a forged id names nothing and a
stale one stops resolving. Applying a prescribed bundle spends its evidence key,
recorded in the request's result, so asking twice cannot compound the same
increase.

**Apply.** `applyPlanChange` now dispatches the `edit` kind into the same locked
transaction shape the other controls use: load the context under the cycle's
lock, compare the context fingerprint, recompute the options, snapshot the
revision, write, advance, mark the draft approved and the request applied. A
user's own confirmed values travel as a distinct item mode that a coach-sourced
envelope is refused for carrying.

## Verification

| Gate                     | Evidence                                      |
| ------------------------ | --------------------------------------------- |
| Typecheck                | Clean                                         |
| Lint                     | Clean on every touched file                   |
| Unit                     | 83 files / 1,267 tests passed                 |
| DOM                      | 57 files / 551 tests passed                   |
| Integration              | 42 files / 716 tests passed                   |
| New unit tests           | 24 permission and envelope cases              |
| New integration tests    | 15 offer, draft, apply and coach-path cases   |
| Production bundle        | Not rerun; the shell hook refuses the command |
| Live smoke test          | Not run                                       |
| Browser/phone/deployment | Not performed or claimed                      |

Integration coverage for the edits: offers appear only for future untouched
days; a cycle another account owns yields none; a prescribed bundle applies once
and spends its evidence; approval refuses when that evidence was consumed
elsewhere or when a new session arrived after the draft; a forged option id
records nothing; today's workout and a started day are refused; another
account's planned exercise and cycle never resolve; a stale revision is refused;
a substitution clears the load and keeps the slot; user-entered values apply
within bounds with a warning and out of bounds not at all; cancelling withdraws
the draft with the request; and a coach-picked option becomes a coach-sourced
edit the shared apply path decides on.

## Plan progress

Phase 3's twelve step boxes have implementation and test evidence and are
checked. The phase file carries a checkpoint listing what remains. The plan
index moves package 3 to in progress and checks the acceptance box for invalid,
stale or unapproved proposals on test evidence alone. Package 2's last open
item, a writer for simultaneous edits, is closed by this work.
`docs/AI_ARCHITECTURE.md`, `docs/AI_SAFETY.md` and `docs/DATA_MODEL.md` describe
the coach turn, its budgets, the permission layer and the new authority mode.

## Remaining gates

- No interface: the conversation surface, the proposal review with its diff and
  warnings, pending and cancel states, and the honest AI-disabled message are
  all still package 4's or this package's unfinished interface work.
- Structural edits the requirements list are unimplemented: groups, exercise
  order, and frequency or availability through a validated replacement.
- A pending turn is expired by its deadline on read and by the abort timer in
  the process that started it. A process that dies mid-turn leaves the row
  pending until a read expires it.
- The production bundle and the authorized synthetic live smoke test.

## Unresolved questions

- Should a substitution offer be ranked by anything beyond the candidate pool's
  own ordering, or is the pool's order the product answer?
- Should a spent evidence key ever be released — for example when the applied
  edit is itself superseded by a later revision — or does it stay spent for the
  life of the log?
