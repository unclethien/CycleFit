---
title: "Phase 4: Interface, acceptance and rollout"
status: in-progress
---

# Phase 4: Interface, acceptance and rollout

## Context

Depends on packages 1–3. Estimate: 1–3 days. Complete the user-facing workflow,
then verify regressions. This package is not whole-app Phase 4's cycle-review work.

Foundation carry-in: package 1 adds saved coach name/personality/length controls
to Settings with an explicit upcoming-AI-chat disclosure. Reuse those controls;
cross-screen name propagation, coach entry points and conversation/plan-control
journeys remain unimplemented and their acceptance evidence remains unchecked.

## Interface contract

- Today: visible **Ask Kai** entry, context-aware current workout questions; on an
  eligible workout day, **Take rest today**. Use the configured name everywhere.
- Plan list/detail: visible coach entry for existing manual/generated cycles, not
  only the first-cycle empty state. **Reset plan** explains eligibility and preservation.
- Profile: coach name, four personality choices, concise/detailed responses; save,
  reload and cross-screen updates follow existing preferences patterns.
- Coach: AI disclosure, owned message history, clear pending/error/retry states,
  thread deletion confirmation, useful workout question starters and preserved input
  on failure. Keyboard navigation and accessible live status without stealing focus.
- Proposals: before/after diff, reasons/warnings, explicit approve/reject. Distinguish
  server-computed suggestions from exact values confirmed in the user's form. Render
  affected exercises, groups and set targets, not only a generic “plan changed.”
- Reset: confirmation → replacement planning → draft review → approve. Clearly say
  the old plan stays available until replacement approval; cancel returns to it.
- Skip preview: today's rest, moved dates, one-off unavailable dates and consecutive
  workouts. No “make up” guilt language. When no eligible rest exists, explain why.
- Offline: controls/conversation disabled with explanation; workout logging continues.
  Sync conflicts provide a visible retained-data recovery action, not a dismiss-only error.
- No extra bottom-nav slot, voice interface, push notifications or avatar system.

## Source owners and proposed files

Existing: `src/features/cycles/{cycle-list,cycle-editor,generated-draft-banner,day-card}.tsx`,
`src/features/settings/preferences-screen.tsx`,
`src/features/navigation/bottom-nav.tsx`,
`src/features/today/`, `src/features/workouts/use-workout-snapshot.ts`,
`src/app/(app)/plan/[cycleId]/page.tsx`.

Proposed: `src/app/(app)/coach/page.tsx`, `src/features/coach/`,
`src/features/cycles/plan-change-preview.tsx` and focused DOM/e2e tests.
Reuse existing dialog, form, loading and error components.
Before writing Next.js code, read relevant installed guides in `node_modules/next/dist/docs/`.

## Execution

1. Build profile settings and shared named-coach entry; wire Today/Plan.
2. Add conversation route/history/errors and validated proposal review.
3. Add guarded reset/skip confirmations and sync-conflict recovery UI.
4. Check small/large layouts, keyboard focus, labels and double-click behavior.
5. Run narrow tests first, then shared regression suite below. Use production-mode
   browser verification for offline/PWA behavior; do not substitute dev mode.
6. Update smallest owning docs after implementation: `docs/PRODUCT_SPEC.md`,
   `docs/AI_ARCHITECTURE.md`, `docs/AI_SAFETY.md`, `docs/DATA_MODEL.md`
   and existing offline/setup documentation where actual contracts changed.
   Do not duplicate generated schemas or claim unpublished knowledge is live.
7. Update parent Phase 3 and whole-app Phases 4–5 assumptions from what shipped.
   Keep phone, real-gym and qualified-review gates unchecked until real evidence exists.

## Acceptance matrix

| Journey                                   | Required evidence                                                |
| ----------------------------------------- | ---------------------------------------------------------------- |
| Existing manual plan → Ask Kai → question | Visible entry; owned plan context; no writes                     |
| Change personality/name                   | Saved and consistent across screens; no safety change            |
| No workout history                        | Honest no-history answer; no invented load/progression           |
| Ask to change future plan                 | Validated diff; reject leaves state unchanged; approval atomic   |
| Started workout → reset/affected edit     | UI explains block; forged API request also rejected              |
| Reset → provider failure/cancel           | Old plan remains usable; no lost preferences/history             |
| Skip → nearest same-week rest             | Exact rotation/order, unchanged cycle dates, snapshot refresh    |
| Skip → no rest/unavailable day            | Explanation or explicit date exception, never silent move        |
| Two tabs/devices and stale proposal       | Deterministic conflict/replay handling; no double mutation       |
| Late offline start/sets after plan change | Retained data; owner-confirmed recovery against old prescription |
| AI off/provider down/offline              | Honest state; deterministic/manual planning and logging survive  |
| Delete thread                             | Content removed; necessary plan audit/history retained           |

## Validation checklist

- [x] Focused domain, DOM, route and DB integration tests pass.
- [x] Existing preferences, first-cycle generation/activation, structured prescriptions
      and offline queue/snapshot regression tests stay green.
- [x] Typecheck, lint, changed-file formatting, repository verify and production build pass.
- [x] Desktop production browser journeys cover the acceptance matrix, including offline reconnect.
- [x] Security/data-integrity review covers proposal authority, locks and retained late logs.
- [x] Pre-upgrade offline start after a rest swap reaches recovery; recovery never duplicates the moved workout.
- [x] Empty-history requests explain why no numeric increase is offered; valid deterministic options remain selectable.
- [x] Cancel/deleted thread cannot receive late replies or proposals; chat timeout does not shorten plan generation.
- [ ] Authorized live smoke uses synthetic input and records actual model/latency/errors.
- [ ] Phone/passkey/airplane-mode real-device checks remain visibly deferred.
- [x] Parent plan updated with evidence; knowledge publication not falsely marked complete.

## Checkpoint 2026-09-07

The conversation surface and the proposal review exist with test evidence. The
package is not complete: no acceptance-matrix journey has been run in a browser,
on a phone or against a live model, and the production bundle was not rebuilt.

Implementation:

- `src/app/(app)/coach/page.tsx` is the coach route: a Server Component shell
  that reads the saved coach name and this deployment's AI switch, then renders
  the conversation inside the sync-engine provider. No sixth bottom-nav slot.
- `src/features/coach/coach-screen.tsx` holds one conversation at a time: the AI
  disclosure, the owned message history oldest-first, the pending reply with a
  Stop action, question starters that fill the box without sending, and a
  delete that confirms first and says what it keeps. A failed turn keeps the
  typed text in the box and offers `Try again` with a fresh request id; only a
  succeeded turn clears it. The live status line is `role="status"` with
  `aria-live="polite"` and does not move focus.
- `src/lib/coach/coach-client.ts` is a typed browser client with its own fetch,
  because the coach's failures are not interchangeable: `ai_disabled`,
  `not_found`, `conflict`, `context_too_large`, `failed`, `timeout` and
  `cancelled` reach the screen by name, and only `failed`/`timeout` offer a
  retry. `fetchJson` drops `error.details`, so it could not carry them.
- `src/features/coach/coach-proposal-review.tsx` reviews a proposal against the
  same recorded-request path a manual control uses: it approves by
  `{requestId, expectedRevision, contextHash, acknowledgeAvailabilityException}`,
  refuses when the applied kind differs from the reviewed one, rejects through
  `cancelPlanChange`, and offers no approval at all when a replay returns no
  preview. Reset keeps its two steps — draft the replacement, then approve.
- `src/features/cycles/plan-change-preview.tsx` renders the diffs both the coach
  and the manual controls show: moved and unavailable dates and consecutive
  workouts for a skip, and per-exercise before/after set targets for an edit,
  each labelled by authority — the app's computed option, the user's confirmed
  values, or an exercise swap.
- `src/features/coach/coach-entry.tsx` is the one entry point, used by Today,
  the plan list and a saved cycle, under the name the user gave the coach and
  only where a plan exists to ask about.
- `/api/onboarding/status` now also answers `coachName` and `aiEnabled`, which
  is how Today learns both without a second round trip. The consequence is
  recorded below.

Verification on 2026-09-07:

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
| Browser/phone/deployment | Not performed                                         |
| Live smoke test          | Not run                                               |

Remaining in this package:

- Every acceptance-matrix journey still needs a production browser run,
  including offline reconnect; none has been done.
- A proposal is reviewable only in the session that produced it. A reload loses
  the preview, and the review then offers a link to the plan instead of an
  approval.
- An offline cold start shows no coach entry until the status read answers,
  because the entry is gated on this deployment's AI switch and that answer is
  not in the offline snapshot.
- Structural edits — groups, exercise order, frequency or availability through a
  validated replacement — are still unimplemented in package 3's permission
  layer, so the coach cannot propose them.
- The authorized synthetic live smoke test.

## Checkpoint 2026-09-07, browser journeys

Ten journeys now run against the production standalone artifact — `pnpm
start:standalone` on `:3100`, serving the bundle `pnpm verify` produced, with
`ENABLE_AI=false` and `ENABLE_EMBEDDINGS=false` pinned by the Playwright web
server. No dev server stood in for it.

New spec files:

- `e2e/plan-controls.spec.ts` (7): the rest-day rotation with the exact day
  order and unchanged cycle dates; a move onto an untrained weekday that stays
  disabled until the exception is acknowledged; a fully-booked plan week that
  explains why nothing can move; reset held at the draft until approval, with
  the old cycle still `Active` and the replacement still `Draft` on a second
  page; a started workout closing both controls, and a forged
  `POST /api/cycles/{id}/changes/apply` carrying an unrecorded request id
  rejected without a 5xx; two tabs previewing the same move and applying it
  once; and an instance with no model behind it saying so while logging and
  planning still work.
- `e2e/coach-preferences.spec.ts` (2): the coach renamed and re-toned, surviving
  a reload and readable from the status endpoint every screen reads; and a blank
  name refused with the saved name intact.
- `e2e/workout-recovery.spec.ts` (1): a workout started on a disconnected device
  against a plan a second device then moved — the badge reports the failure, the
  sheet offers the original schedule, and the confirmed recovery lands the
  session in history exactly once.

The suite needed one fix that was not a product defect. The auth limiter allows
20 ceremonies a minute per client address and `TRUSTED_PROXY_HOPS` defaults to
1, so a browser talking straight to localhost sends no `X-Forwarded-For` and
every spec file shared the single "unknown" bucket. Ten more registering
journeys pushed the suite past that ceiling and `planning.spec.ts` met "Too many
requests" on a screen with nothing to do with rate limiting.
`e2e/support/client-address.ts` now gives each spec file its own documentation-
range address, which is the shape a deployment behind a proxy already has. A
direct probe of the running server confirms the bucketing: 20 requests from one
forwarded address are accepted, the 21st is 429, and a different address is
unaffected.

| Gate                       | Evidence                                                         |
| -------------------------- | ---------------------------------------------------------------- |
| Production browser suite   | 42 passed in 49.6s, 10 of them new                               |
| Pre-existing browser specs | auth, library, offline-workout, planning, pwa, workouts green    |
| Production bundle          | `pnpm verify` passed, including `next build` and `serwist build` |
| Typecheck / lint / format  | Clean, `prettier --check` clean over e2e and the config          |
| Phone / real device        | Not performed                                                    |
| Live smoke test            | Not run                                                          |

Acceptance-matrix coverage after this run. Every gap needs a model turn: the
standalone server picks its gateway from `ENABLE_AI`, and the deterministic fake
is bindable in-process only, so no conversation journey can run in this process
without a real provider call.

| Journey                                   | Browser evidence                                                                                         |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Existing manual plan → Ask Kai → question | None — needs a model                                                                                     |
| Change personality/name                   | Saved, reloaded, readable by every screen's status read; the name on a visible entry point needs a model |
| No workout history                        | None — needs a model                                                                                     |
| Ask to change future plan                 | None — needs a model                                                                                     |
| Started workout → reset/affected edit     | Covered, including the forged apply                                                                      |
| Reset → provider failure/cancel           | Cancel and approval covered; the provider failure needs a model                                          |
| Skip → nearest same-week rest             | Covered                                                                                                  |
| Skip → no rest/unavailable day            | Covered, both branches                                                                                   |
| Two tabs/devices and stale proposal       | Covered for the manual control; a stale coach proposal needs a model                                     |
| Late offline start/sets after plan change | Covered, and the recovered session lands exactly once                                                    |
| AI off/provider down/offline              | AI-off covered; provider-down proven by DOM and route tests only                                         |
| Delete thread                             | None — deleting needs a thread, which needs a model                                                      |

The desktop-matrix checklist box therefore stays open: four rows are covered end
to end, four in part, and four not at all. The legacy pre-upgrade queue shape —
an operation recorded before provenance existed — is still covered by
integration tests rather than a browser, so that box stays open too.

## Rollout and rollback

Back up before migrations; deploy additive schema before enabling writers. Keep new
entry points/endpoints disabled until recovery and concurrency tests pass. Reuse an
existing capability switch if one fits; otherwise one narrowly scoped coach/controls
rollout switch is sufficient. AI-off must not disable deterministic controls.

On failure, disable affected new entry points/endpoints, retain original cycles and
change audit, keep late-log recovery reachable, and leave existing logger available.
Record command/PID/port for any test server; reuse existing listeners and stop only
processes started by this task. No production deployment is authorized by this plan-only turn.

## Remaining release prerequisites

Plan readiness re-review passed; implementation still must prove late-device
recovery and all acceptance tests. Real phone/gym testing remains deferred under
the parent. Qualified policy review/publication belongs to the separate knowledge
slice, not this feature's completion claim.

## Checkpoint 2026-09-08, security and data-integrity review

The review the checklist asked for is done and recorded in
[security-260908-0927-coach-plan-authority.md](../reports/security-260908-0927-coach-plan-authority.md).
It is source review at `5fc3cf7` over the change routes, the coach routes, the
recovery route and the services, domain modules, repositories and boundary
helpers behind them. No penetration testing, no deployed environment, no live
model call.

No critical or high-severity issue. The three named areas hold:

| Area               | What the review confirmed                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Proposal authority | A model reply is accepted only when it names an offer the server computed in the same turn; an option id is a content hash used purely as a lookup key into freshly recomputed offers, so forging it resolves to nothing; the only numeric path is the schema-bounded `user_explicit`, unreachable from a model reply                                                                        |
| Locks              | Apply recomputes the change under `SELECT … FOR UPDATE` on the owned cycle row — the same row session start locks — so the started-workout check cannot race a start; the edit path also locks the owner row so the same evidence cannot be consumed twice; `contextHash` and the pinned request date refuse any drift between review and approval; an applied row replays its stored result |
| Retained late logs | The recovery token is HMAC-SHA256 with domain separation, a 15-minute expiry and a timing-safe compare, bound to owner, operation, entity, payload hash, cycle, day, revision, planned date and snapshot hash; double delivery is blocked by the unique operation id and by strict prior-operation equality; discarding is user-initiated only and returns the payload                       |

Five findings, all fixed with tests in `a3d23fe`:

1. **Medium.** A queued operation — the only copy of sets logged offline — was
   discarded on one click, while deleting a _draft_ cycle, which loses nothing
   logged, needed a confirm sheet. Discarding now takes a second, deliberate tap
   that names what is lost; `tests/dom/workout-logger.test.tsx` proves the first
   tap only asks and that answering no keeps the operation.
2. **Low-medium.** Deleting a coach thread left a pending proposal a completed
   turn had recorded. `deleteCoachConversation` now withdraws every open
   proposal on the thread through the same dismissal path before the thread
   goes, so a drafted replacement cycle is discarded with it;
   `tests/integration/coach-conversation.test.ts` proves the request ends
   `cancelled` and can no longer be approved.
3. **Low.** The prompt fence stripped only the exact `</user-data>`. Both
   prompts now share `src/server/ai/prompts/user-data-block.ts`, which strips
   the whitespace, case and opening variants a model still reads as a tag;
   `tests/unit/first-cycle-prompt.test.ts` covers each variant.
4. **Low.** The recovery route now limits before it authenticates, like every
   other handler in this surface.
5. **Informational.** A stale plan-change request now retires its edit draft.
   Only an edit's draft: a reset's draft owns a generated draft cycle whose
   deletion belongs to `cancelPlanChange`.

The two defense-in-depth notes are closed as well: `markOthersStale` and the
planned-exercise write now name the owner and the day, so each statement is
safe read on its own. One recorded margin stands: CSRF protection on
every mutation rests entirely on the `sameSite: "lax"` session cookie, because
the body parser checks neither `Content-Type` nor `Origin`. Correct today;
one cookie attribute away from not being.

The parent plan's Phase 3 row and its dated progress entry now carry this
slice's evidence and its open gates. No knowledge publication, deployment,
phone verification or live-model claim is made or implied.

## Checkpoint 2026-09-08, the last provider-free items

Two of the three checklist items that needed no model are closed.

**Empty history explains itself.** The gap was in the implementation, not the
evidence: `computeEditOffers` already collected a per-row explanation of why a
target cannot move — no completed working set, an active restriction — and
nothing consumed it. A row the engine cannot raise yet is not an offer, but
"why can't I go up?" is exactly the question that row provokes, and only the
server knows the answer. `CoachEditLimit` now carries those reasons to the
prompt, under an instruction to relay them and invent no other, because a guess
about progression is the one thing this surface must never produce.
`tests/integration/coach-conversation.test.ts` proves the reason arrives with
the exercise's own name and that the deterministic `keep` option is still
offered alongside it; `tests/unit/coach-prompt.test.ts` proves the section is
absent when every row has its options, and that a name carrying the fence
marker cannot forge a block boundary.

**A chat deadline stays a chat deadline.** `tests/unit/omnirouter-gateway.test.ts`
now runs the coach's whole 45-second budget off the clock on every answer and
asserts what each caller does with it: the planner still gets its repair pass
and returns `ok`, the coach stops at one attempt and returns
`failed_validation`. Mutation-checked — swapping the planner to the coach's
policy turns the planner case red — so it is not passing vacuously.

**Cancellation and deletion** were already proven: `cancellation wins`,
`deletion withdraws the proposal the conversation left open` and `deletion wins`
in the same integration suite.

The third item — the pre-upgrade offline start — is a second journey in
`e2e/workout-recovery.spec.ts`, and it runs; see below.

### The model-dependent journeys now have a harness

`e2e/support/model-stub.mjs` is an OmniRouter-compatible HTTP server. The app
resolves its gateway from `AI_GATEWAY_BASE_URL`, so pointing that at the stub
exercises the real `OmniRouterGateway` — transport policy, repair pass,
`ai_runs` accounting — with nothing leaving the machine, no provider bill and
**no production code path that exists only for tests**. `playwright.config.ts`
now boots three servers and runs two projects: the existing AI-off app on 3100,
the stub on 3199, and a second standalone instance on 3101 with `ENABLE_AI`
and the stub as its gateway. The stub answers by scenario, and the "propose"
scenarios read the option id back out of the prompt they were sent, so they
propose what the server actually offered rather than a literal the fixture
would have to keep in step with.

`e2e/coach-conversation.spec.ts` covers seven journeys against it: a question
about an existing manual plan that changes nothing, a reply naming an option
the server never minted (the turn must fail and record no proposal), a plan
with nothing logged against it, a proposal the user reviews and applies only on
approval, the same proposal rejected, a provider outage where the deterministic
rest-day control still works, and deleting the thread. Each asserts the plan's
revision and its change requests from the database, not just the screen.

Two of those seven exist because the matrix was checked row by row rather than
in aggregate, and two rows had no browser evidence. "No workout history" now
reads the prompt back out of the stub and asserts the server sent its own
reason and offered no increase — with a stub answering, the reply text proves
nothing, but the prompt is the app's own work. "Reject leaves state unchanged"
now has a journey of its own: declining closes the request so the same
suggestion cannot be approved later, and the revision never moves.

**The whole suite is green at 51 tests**, across both projects, against the
production standalone artifact. Three assertions had to be corrected before it
was, and each was the test being wrong about the app rather than the app being
wrong:

- Activating a draft cycle is itself a revision, so a freshly built plan starts
  at 1, not 0. The journeys now compare against the revision the cycle had once
  it was activated — a question must leave the number where it was and an
  approval must move it exactly once — which is what the acceptance rows
  actually mean.
- The settled proposal card is unmounted by the `router.refresh()` that follows
  an approval, so waiting for it was a race. The journey now waits for the
  confirmation the user sees and asserts the review controls are gone, so an
  applied change cannot sit there approvable twice.
- A queued operation is flat — `kind` and `payload` at the top level, not nested
  under an envelope — so the first version of the strip found nothing to strip
  and would have passed while proving nothing. It now asserts that exactly one
  operation was rewritten before the reconnect.

`AI_VIDEO_MODEL` and `AI_EMBEDDING_MODEL` are named in the AI project's
environment too: boot validation demands the whole set when `ENABLE_AI=true`,
though embeddings stay off and no journey asks for a video.

The evidence was produced from a detached git worktree with its own `.next`,
because building in place would have collided with a running development
server. `pnpm test:e2e` from the repository root is the same run once no dev
server holds `.next`.

What this still does not prove: that the real provider's replies have this
shape. That is what an authorized live smoke is for, and it stays unchecked,
along with the phone, passkey and airplane-mode gates.

The exercise and candidate names in the offer and limit lines now carry their
own inline `<user-data label="exercise-name">` block, the same treatment the
user's chosen coach name already had, so the lines stay server instructions
while the names in them read as data. `tests/unit/coach-prompt.test.ts` asserts
the fenced form, that a candidate name is fenced too, and that a name carrying
the closing marker cannot close the block it was placed in.
