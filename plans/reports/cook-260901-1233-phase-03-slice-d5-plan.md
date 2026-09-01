# Phase 3 slice D5 — finishing a workout, and reading one back

Written 2026-09-01. Predecessor: `cook-260901-0844-phase-03-slice-d4-3-plan.md`.
Phase file: `plans/260824-1805-cyclefit-whole-app-implementation/phase-03-workout-logger-with-offline-sync.md`
(steps 7, 8, 9). Authorities: `docs/PRODUCT_SPEC.md` §13 (navigation, history
routes), §14 (offline scope), §17 (history is never silently modified), §27
(journeys 12, 13, 14, 22); `docs/OFFLINE_SYNC.md` §§2, 4, 6, 8.

## Outcome

A workout can be ended — finished or abandoned — with no network, and what was
performed can be read back afterwards at `/history` and `/history/[sessionId]`.
The offline cold-start journey is covered end to end by an e2e test.

## Non-goals

- Progression, cycle review, or anything reading the pain flag (Phase 4).
- History filters, search, pagination beyond a bounded recent list.
- Editing a finished session. §17 makes history immutable to anything but the
  user's own deliberate act, and no such act is in scope here.
- Offline history. See decision 2.
- The bottom nav bar as §13 describes it in full (Today/Plan/Library/
  Inspiration/History) — D6 owns the nav, and `/inspiration` would open an empty
  screen before Phase 6. D5 adds a History link where the existing links are.

## Decisions

### 1 — The end kinds are deliberately absent from `PROJECTED_OPERATION_KINDS`

`resolveActiveSession` resolves the base session before it projects anything, and
`resolveBaseSession` returns `null` when a queued `finish_session` or
`abandon_session` names the session — both for the server's copy
(`active-session.ts:61`) and for one begun on this device
(`active-session.ts:72`). `projectPendingOps` therefore never runs for an ended
session, and an applier registered for either kind would be unreachable.

The end state is owned by the resolver, not by the projection. The set of
projected kinds gets a comment saying so, because the omission looks like an
oversight and the obvious "fix" adds dead code that implies the opposite
ownership.

### 2 — History is a server read, not a snapshot key

`docs/PRODUCT_SPEC.md` §14: "Offline scope = active workout, not a DB replica."
Adding a `history` key to the snapshot would also invalidate every snapshot
cached by an earlier build (`snapshot.ts:269`) — a user who force-quits into
airplane mode before their next online refresh opens the app to nothing. That
cost has been paid once already and is not worth paying for a screen nobody reads
in a gym basement.

So `/history` follows `/plan`: `force-dynamic`, `requirePageUser()`, a repository
read.

**The consequence that must be handled rather than accepted.** A workout finished
with no network is queued and not yet on the server, so a server-rendered history
omits it — and a user who finishes a workout and then sees an empty history has
been shown, as far as they can tell, that their workout was lost. §8 forbids
claiming server persistence for local-only data; the mirror obligation is not to
deny local data either. `/history` therefore carries one client island that reads
the queue and names the count of sessions on this device that have not drained.

### 3 — Finish routes to `/today`, never to `/history/[sessionId]`

The natural "here is what you just did" destination is a server render of a
session the server may not have heard of yet. `/today` is precached (PWA.md §2)
and correct in every network state, and the workout card already handles a
resolved-null session by offering today's plan again.

### 4 — The five-point scales reuse the check-in's control

`finish_session`'s payload carries `energy` and `soreness`
(`operations.ts:182-183`) — the same 1-5 scales `checkin` carries, rendered
today as a `<select>` in `checkin-form.tsx:146-167`. That control is extracted to
`src/features/forms/five-point-scale.tsx` and used by both, so D6's button-row
pass changes one component rather than three.

### 5 — Abandoning asks first; finishing does not

Both are reversible in the sense that the logs survive — `abandonSession` leaves
every `exercise_log` and `set_log` in place, by design
(`sessions.ts:434`). What is not reversible is the session's status, and there
is no un-abandon operation. Abandon is therefore two taps with the consequence
named ("what you logged is kept"); finish is one, because finishing is the
expected end of a workout and a confirmation on the happy path is friction.

### 6 — The finish form's fields are omitted when unanswered, never sent as zero

Same rule as the check-in (`toCheckinPayload`) and for a sharper reason here:
`finishSession` passes its optional fields through `stripUndefined`
(`sessions.ts:415`), so an absent `energy` leaves the column alone — and
`start_session` may already have recorded one. Sending `null` or `0` for a
question the user skipped at the end of the workout would erase what they
answered at the start of it.

## Files

New:

- `src/features/workouts/session-operations.ts` — `finishWorkout`,
  `abandonWorkout`. Peer of `exercise-operations.ts`; these target a
  `workout_sessions` row.
- `src/lib/workouts/finish-form.ts` — the form contract and
  `toFinishPayload`, peer of `checkin-form.ts`.
- `src/features/forms/five-point-scale.tsx` — the extracted control.
- `src/features/workouts/finish-workout.tsx` — the finish/abandon panel.
- `src/server/repositories/session-history.ts` — `listRecentSessions`,
  `findSessionDetail`.
- `src/features/history/history-list.tsx`, `history-detail.tsx`,
  `unsynced-sessions.tsx` (the client island of decision 2).
- `src/app/history/page.tsx`, `src/app/history/[sessionId]/page.tsx`.
- `e2e/offline-workout.spec.ts` — journeys 12, 13, 14, 22.

Changed:

- `src/lib/workouts/active-session.ts` — the comment of decision 1 only.
- `src/features/today/checkin-form.tsx` — uses the extracted control.
- `src/features/workouts/workout-screen.tsx` — mounts the finish panel.
- `src/features/today/today-screen.tsx` — a History link.
- `src/lib/query/keys.ts` — `sessionKeys`.

Not changed: `src/lib/offline/` (guardrail), `src/lib/workouts/snapshot.ts`
(decision 2), `src/lib/workouts/operations.ts` (both payloads already exist),
`src/server/repositories/sessions.ts` (both appliers already exist).

## Steps

1. The extracted scale control, with the check-in moved onto it. No behaviour
   change; the existing check-in tests must stay green untouched.
2. `finish-form.ts` + `session-operations.ts` + unit tests, including the
   omit-when-unanswered rule of decision 6.
3. The finish panel, mounted in the logger, with DOM tests: finishing queues one
   operation and the logger stops showing a workout; abandoning needs the
   confirm; neither claims "Saved" before a drain.
4. The comment of decision 1, plus a unit test pinning that an end operation
   makes `resolveActiveSession` return null even with set operations queued
   behind it — the case that would break if someone registered an applier and
   moved ownership.
5. `session-history.ts` + integration tests: a finished session reads back with
   its logs; another user's session is not visible; an active session is not
   listed as history.
6. The two routes and their screens, plus the unsynced island.
7. e2e: journey 13 (finish), 14 (history), 12 (resume), 22 (cold start —
   offline, force-quit, reopen, log).
8. Full sweep: `pnpm verify`, `pnpm test:integration`, `pnpm test:e2e`.

## Risks

1. **The cold-start e2e encodes device assumptions nothing has observed.**
   Carried forward from the handoff, unchanged and unresolved: no offline
   behaviour has ever run on hardware. Chromium's IndexedDB and cache
   persistence are not Safari's. The mitigation in scope is to name the
   assumptions in ONE place in the spec file rather than scatter them through
   assertions, so the first real phone session can revise them cheaply.
2. **`/history` is the first screen that can be genuinely stale.** Everything
   before it renders from the queue and the snapshot together. Decision 2's
   island is the whole of the answer, and it counts queue groups rather than
   trying to render a queued workout as history — which would be the merge §2
   forbids, one screen further along.
3. **A finished session that fails to drain permanently.** The parked-operation
   surface (`failed-operations.tsx`) already covers it, and shows over every
   group precisely so a workout whose end operation was refused can still be
   recovered. D5 adds no new escape hatch; it must not remove that one from the
   path a finish takes.

---

## Outcome (2026-09-01)

Delivered: the finish/abandon client half, `/history` and `/history/[sessionId]`,
the shared display helpers, and the first e2e journey to drive the logger.
`pnpm verify` exit 0 (56 files, 676 tests), `pnpm test:integration` exit 0
(21 files, 320 tests), `pnpm test:e2e` exit 0 (28 tests).

Decisions 1-6 all held. Decision 1 was confirmed empirically rather than by
reading: registering the two end kinds in `PROJECTED_OPERATION_KINDS` leaves all
636 tests green, because the code path is unreachable — which is the evidence
that the resolver, not the projection, owns the end state.

### What the sweep found

Two defects on the MVP-critical path, both pre-existing (D1/D2 code), both fixed
in `6143bbd` after the user chose to fix rather than defer:

1. **The drain gap discarded a set being entered.** When `start_session` drains
   out of the queue, the snapshot has not yet been refreshed, so the resolver
   answered "no session" about a workout in progress. The logger replaced its
   whole tree with "No workout in progress", every set row unmounted, and each
   remounted row re-seeded its draft from the plan — so a typed load and reps
   were discarded and the next Complete enqueued the prefill. Probed: rows
   unmount and remount with identical ids; the stored set carried `reps=5` and no
   load while the boxes showed 8 and 60.
2. **A set completed offline never appeared.** react-query's default
   `networkMode` pauses an invalidated query while `navigator.onLine` is false,
   so the queue read never refetched. The operation was durably on disk and the
   row still read "Complete" with no sync indicator until a reload. Data was
   never at risk; the display was simply wrong, which on this screen means a user
   taps Complete in a gym and sees nothing happen. Measured: never within 30s,
   against 63ms after.

**Why nothing caught either.** No e2e journey drove the logger until this slice —
exactly as the handoff said. And neither is expressible in jsdom: RTL wraps
`userEvent` and `fireEvent` in `act`, committing a render between interactions,
and `navigator.onLine` is true there. This was verified by reintroducing a
related bug and watching all 18 logger DOM tests stay green. A DOM test written
for these would pass with and without the fix, so none was added; the e2e is the
only honest guard and says so at both fix sites.

### Open gap — CLOSED 2026-09-01, after the slice

**Navigating to a non-precached route offline no longer fails.** Fixed by giving
the fallback a handler to attach to; see the section below this one for the
original write-up, which stands as the diagnosis.

`fallbacks` can only fire for a request some runtime route matched, and
`defaultCache` never matches a navigation — its page rule tests
`request.headers.get("Content-Type")`, a response header no navigation request
carries. `sw.ts` now registers an explicit `NetworkOnly` route for same-origin
navigations ahead of `defaultCache`. `NetworkOnly` keeps the precached shell as
the only offline document source (PWA.md §2's own argument about stale JSON,
applied to HTML).

A first attempt also excluded the precached paths from that route, derived from
the manifest. Removed: making the exclusion ineffective left all ten PWA e2e
tests green, because the precache route is matched before any runtime route
anyway. It was fifteen lines that no test could distinguish, which is the
"asserts nothing" problem in code form. The behaviour is guarded instead by an
e2e test that the shells still serve from cache offline — that one does
discriminate, and would fail if route precedence ever changed.

Also fixed: **the D5 journey was flaky, about one run in five, and it was my
test's fault.** It waited for the logger to report no workout before reading
history — but the resolver honours a queued end operation, so that is true
before the server has been told. History then rendered "Still open · 3 sets". It
now waits for the unsynced notice to clear, which means the operation actually
left the queue, and then re-fetches the server-rendered list. Six consecutive
full e2e runs green.

### Original write-up of that gap

**Navigating to a non-precached route offline fails outright rather than serving
`/~offline`.** `/history` is the first such route, so this surfaced now.
`src/app/sw.ts` configures the fallback for `request.destination === "document"`
and PWA.md §2 says it is "served for document requests the service worker cannot
fulfil" — so a hard failure contradicts the documented design. Out of scope here
(offline history is explicitly not a requirement, §14), and deliberately NOT
asserted in the e2e; the spec records it at the point where it would have been.

### Remaining in D5's original scope

- The rest timer through a screen lock, and previous-performance prefill, are
  still unasserted end to end. Both need a device (§ risk 1) or a longer journey.
- "Expired session mid-queue → reauth prompt, drain resumes" has no e2e.
