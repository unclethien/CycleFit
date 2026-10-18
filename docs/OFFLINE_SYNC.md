# CycleFit Offline Sync

Implements PRODUCT_SPEC §14 (offline is MVP-critical — gym has no internet) and
ARCHITECTURE.md's offline data-flow. Scope = active workout, not a DB replica
(PRODUCT_SPEC §14). Stack choices verified in
`plans/reports/researcher-260824-1805-pwa-offline.md` (cited inline as
"[research]").

## 1. Why hand-rolled queue, not TanStack persistence

TanStack Query is READ-CACHE ONLY here. [research] confirms
`persistQueryClient`/`resumePausedMutations` cannot carry CycleFit's durability
requirement: mutation persistence serializes state, not closures, forcing
`queryClient.setMutationDefaults(mutationKey, ...)` registration before
`resumePausedMutations()` — brittle across app-version key renames, and after
reload the mutating component is usually unmounted so a bare
`resumePausedMutations()` throws "No mutationFn found". It's built for "a
handful of retryable mutations on reload," not a multi-day offline queue with
ordering + idempotency [research]. `experimental_createQueryPersister` is
query-only and still `experimental_`-prefixed [research].

Decision: Dexie-backed op queue owns all critical writes end-to-end (enqueue →
persist → drain → confirm). TanStack Query owns reads/snapshot cache only and
never gates on pending mutations for correctness.

## 2. Dexie schema (`lib/offline/db.ts`)

### Knowing whose queue to open, with no network

The database is named per user, so opening it needs the user's id — and offline
that cannot be asked for: the session token is httpOnly and §7's rule keeps
`/api/*` out of the service-worker cache. The server therefore sets a companion
`cyclefit_user` cookie readable by client JavaScript (ARCHITECTURE.md "Auth"),
created and destroyed alongside the session so the two cannot disagree about who
is signed in.

The consequence, accepted as a decision on 2026-08-29 rather than arrived at by
accident: **offline, the app cannot authenticate**, so "signed in" means "this
device was last used by this person". The app renders and logs against that
person's cached workout without verification, because the alternative — refusing
to log until a session can be confirmed — fails the requirement this whole
document exists to serve. Nothing reaching the server is affected: the drain
sends the real session cookie, and an expired one lands on the reauth-required
path in §6. The workout data was already on the device in any case; the id was
never what protected it.

Dexie chosen over `idb` [research]: built-in `.version().stores()` migrations
(the op-queue schema will evolve), indexed `.where().sortBy()` for FIFO drains,
actively maintained (`dexie@4.4.5`, Aug 2026) vs idb's ~15-month-stale release
[research]. ~25-30KB extra size is a rounding error next to the Next bundle
[research].

```ts
class OfflineDb extends Dexie {
  pendingOps!: Table<PendingOp, number, NewPendingOp>; // pk: seq
  snapshot!: Table<SnapshotRow, string>; // pk: key
}
db.version(1).stores({
  pendingOps: "++seq, &opId, createdAt, status, queueGroup",
  snapshot: "key",
});
```

**One database per user, named `cyclefit-offline-<userId>`.** IndexedDB is scoped
to the origin, not to whoever is signed in, and the operation endpoint takes the
user from the session cookie rather than from the operation body (§7). A single
shared store therefore lets one person's queued work be delivered under the next
person's session on the same browser — their check-in and bodyweight filed
against someone else. Naming the database after the user makes that impossible to
express rather than merely guarded against, and it leaves the departing user's
unsynced operations intact for when they sign back in.

Sign-out stops the drain and forgets the connection; it does not close it and it
does not delete the queue. Closing a database while a drain is still unwinding
against it surfaces as an unhandled rejection rather than the storage failure the
engine knows how to handle, and stopping the engine is what actually ends the old
queue's work.

**Implemented as `queueGroup`, not `sessionId`.** `checkin` belongs to no workout
session, and IndexedDB does not index `undefined` — a check-in keyed on a session
would be invisible to the drain's `where(...)` and would never be sent at all.
Every check-in shares one group instead, which also gives them an order they
need: `upsertCheckin` resolves a repeat for the same date by patching it, so the
last one sent has to be the last one made.

**A `checkin` payload is a patch, not a whole form.** The same `(user, date)` row
is written from more than one place — the Today card asks the recovery questions,
the Stats sheet and the logger record a bodyweight — so each recovery field
(`energy`, `soreness`, `sleepQuality`, `notes`) carries one of three things:

| Field state   | Meaning                     | What `upsertCheckin` writes       |
| ------------- | --------------------------- | --------------------------------- |
| Absent        | This submission did not ask | Nothing; the stored answer stands |
| `null`        | Deliberately cleared        | `NULL`, for that field only       |
| A valid value | Answered                    | That value, for that field only   |

`bodyweightKg` is optional but never nullable: absent means "not weighed", and no
client can ask for a reading to be deleted. Its own `(user, measured_on)` row is
written in the same transaction as the check-in.

Operations queued before this contract existed only ever expressed "absent" and
"a value", so they parse to the same canonical payload and the same
`payload_hash` they always did — they simply no longer erase the fields they
never mentioned. An old client cannot express the `null` clear; it goes on
sending values and omissions. Replay is unaffected either way: a duplicate `opId`
is answered from the stored `result` without reapplying anything (§7).

### Reading a day's check-in back

`GET /api/checkins/YYYY-MM-DD` answers what the server stores for the signed-in
user on that date: `{ date, checkin: null | { energy, soreness, sleepQuality,
notes }, bodyweightKg: number | null }`. It is authenticated like every private
route (401 signed out, 403 `account_mismatch` for a request built for another
account), refuses anything but a real `YYYY-MM-DD` date from year one on with a 400
before touching a row (the same rule a queued operation's dates are held to —
Postgres has no year zero, and a date it cannot store would otherwise be a 500
retried forever), reads both tables by owner and date only, and sends
`Cache-Control: private, no-store`. Another owner's day reads as the empty day.
The date is the check-in's own local date as stored; the route applies no
timezone. Contract: `src/lib/checkins/contract.ts`.

The client never shows that answer alone. `projectCheckin`
(`src/lib/checkins/projection.ts`) lays the same date's queued `checkin`
operations over it in `seq` order with the patch semantics above, and reports
each field as `value`, `empty` (known blank) or `unknown` (nothing loaded and
nothing queued says). A queued value is projected but never _confirmed_; each
field carries the most urgent status of the operations touching it
(`failed` > `sending` > `pending`), and work queued behind a parked check-in is
marked blocked, whatever that check-in's date. `useCheckinProjection`
(`src/features/today/use-checkin-projection.ts`) keys the read by owner and date,
keeps it in memory only while an editor is mounted (no durable answer cache), and
treats a baseline requested before a queued check-in left the queue as `unknown`
for that operation's fields until a fresh read lands — asked for once per
departure, so a refused re-read waits for focus or remount instead of repeating. Editors merge it with
`mergeCheckinDraft`, which never replaces a field the person edited and refuses a
projection for another owner or date. Offline with no read, only queued fields
are known, so an editor can offer a partial edit and nothing more.

`++seq` (auto-increment PK) is the **drain sort key** — immune to device-clock
jumps (an NTP correction mid-session could misorder uuidv7 timestamps). `opId`
stays the unique idempotency identity sent to the server; it is never used for
ordering.

**pendingOps** (the durable write queue):

- `opId` (uuidv7, string) — PK, also the idempotency key sent to the server.
- `kind` — matches `client_operations.kind` enum in DATA_MODEL.md
  (`start_session|complete_set|edit_set|add_set|remove_set|
substitute_exercise|finish_session|checkin|flag_pain|abandon_session`).
- `queueGroup` — groups ops for FIFO-per-session draining; the session id for
  session-scoped ops, the constant `checkin` for the standalone check-in stream.
- `payload` — JSON body for the Route Handler.
- `createdAt` — ms epoch; also embedded in the uuidv7 opId itself.
- `status` — `pending | sending | failed`.
- `attempts`, `lastError`, `lastAttemptAt` — retry bookkeeping (in-memory
  backoff state; not authoritative — the ledger row `client_operations` is).

**snapshot** (minimal read cache for offline app-shell, NOT a DB replica):

- `key = 'activeSession'` — current `workout_sessions` + nested
  `exercise_logs`/`set_logs`, refreshed on every successful read while online.
- `key = 'todayPlan'` — today's `workout_day` + `planned_exercises` (from
  active cycle) **including per-planned-exercise previous performance**
  (latest relevant sets, server-embedded into the payload) so prefill works
  in an offline cold start, and `progress` (finished sessions in the cycle,
  week streak) for the Today screen's cycle card. Optional `completedToday`
  (`{sessionId, endedAt} | null`) is the latest finished session of today's plan
  day, whatever edits followed the finish, which is what lets Today say "Done
  today" without the server; `completedSessionId` stays the separate statement
  that the day was trained for another date and has since moved to this one. Optional `catchUp`
  (`{missed: {date, name}[]} | null`) lists the skipped workouts the server would
  bring to today, most recent first, from the same rule the catch-up preview
  applies; it is only an offer, since moving the plan needs a connection and the
  server decides again when asked, and a copy without it offers nothing.
  `progress` carries a Zod
  `.default()` so a snapshot cached before it existed still reads. Optional
  `cycleDayCount` is the active cycle's length (a first cycle runs 13 to 19
  days, 11 to 17 for one stored earlier, PRODUCT_SPEC §12); a snapshot cached
  before it existed reads as 14. Each planned
  exercise also carries `prescription` — the progression engine's next
  prescription (`docs/PROGRESSION_ENGINE.md`), computed server-side from several
  sessions the snapshot does not ship, in the user's unit with the unit
  alongside. Every planned exercise has one (`manual` reads as `kind: "off"`);
  it is nullable AND `.default(null)`, so `null` means only that the snapshot
  predates it, and the logger then reads as before.
  Optional `preparation` is the signed statement a shorter version of the day is
  chosen against, described below; absent on a rest day and on older caches.
  Optional `plannedSets` carries versioned individual reps/seconds, warm-up roles
  and tempo. The reader accepts absence and maps unknown/malformed versions to
  null, preserving scalar fallback. No new snapshot key or operation kind is
  needed. Session materialization copies roles (including both unilateral sides),
  never measurements or completion. Set prefill uses recorded values first,
  supported progression next, individual targets, matching-role previous
  performance, then scalar fallback; tempo stays display-only. Existing queued
  payloads and their replay semantics are unchanged. Keep these tolerant readers
  and the omission-preserving server during rollback; do not clear queues.
- `key = 'exerciseNames'` —
  `{id, name, modality, laterality, substitutionFor, mediaGifPath, mediaImagePath, slug?, demoVideos?, retired?}[]`.
  `modality` picks which controls a set row shows and `laterality` decides
  whether a set is one row or a left/right pair, so both have to be on the device
  before the network goes. The media paths, `slug` and `demoVideos` (the
  catalog's https YouTube demonstration links, `{url, position}`, never the
  videos themselves) feed the exercise preview Today opens from a row before a
  workout starts, and the logger's video buttons. `slug` and `demoVideos` are
  optional because a snapshot cached before them has neither; the preview then
  omits the library link and offers only the YouTube search. `retired` is
  present, and `true`, only for an exercise the library has since retired; a plan
  day may still carry one, the workout starts with it regardless (the server no
  longer refuses a start over it), and the logger notes it on the card and leaves
  the menu's substitute available. Absent reads as not retired.
  Rows cover the exercises today's plan references, the exercises the active
  session references (a substitution puts one in the workout the plan never
  mentioned), and a server-decided shortlist of substitutes — at most twelve per
  exercise in the workout, each row naming the exercises it is offered FOR in
  `substitutionFor`. Never the full library: a picker that browsed 3,240 rows on
  a phone is the replica PRODUCT_SPEC §14 says this is not, and "every exercise
  sharing this one's modality and laterality" is over 1,500 rows for the
  commonest bucket, so the cap is what bounds it rather than the category.
  `laterality` and `substitutionFor` both carry a Zod `.default()`, which is what
  made adding them free under the field-versus-key rule below.
- `key = 'preferences'` — `{unitSystem, effortScale, bodyweightKg,
restTimerDefaultSeconds, wakeLockEnabled, timezone}`. Profile-owned fields come from
  `user_profiles`; `bodyweightKg` is the latest dated `bodyweight_entries`
  measurement and defaults to null for older cached snapshots. The
  logger renders loads in the user's own unit, and a cold start has to get that
  right; `effortScale` stays in the key for older cached snapshots and history,
  but the logger no longer reads it — a feel tap is always saved as an `edit_set`
  carrying `rir` and `effortScale: "rir"`. The only other client path to
  them is `/api/onboarding/status`, which §7 keeps out of the service-worker
  cache. Not derived from `previousPerformance[].entryUnit` (absent for an
  exercise never performed, stale after a preference change) and not a second
  cookie (profile state maintained by code other than the profile's — the drift
  argument that ruled out localStorage for identity above). Both columns are
  `NOT NULL` with defaults, so a missing profile row degrades to those defaults
  rather than to an absent key. The two timer settings are what the rest timer
  falls back to when today's plan names no `restSeconds` for an exercise, and
  whether the logger asks to hold the screen awake at all (`PWA.md` §3).
  `timezone` is the zone `todayPlan.date` was actually computed in — the
  profile's, resolved, falling back to the configured default and then UTC
  rather than shipping a stored value the server did not use — validated on
  the client with [`isValidTimeZone`](../src/lib/profile/timezone.ts). It is what
  lets a device decide whether its saved copy is still for today without a
  network; the device's own zone is a different day for anyone training away
  from home. Optional, like the plan revision: a snapshot cached before it
  existed cannot state a zone, and a default would invent one.

  **The profile zone is the one clock for "today".** Every screen that asks what
  day it is on the device (the plan card, the logger's Start tab, the check-in
  date, the bodyweight date on Today and on Stats, a new plan's first day, the
  ended-cycle test) derives it with
  [`profileToday`](../src/lib/dates/profile-today.ts) from this zone, not from the
  phone's. A phone and a profile on different sides of midnight therefore agree
  with the server; the device's zone answers only when no usable zone is known.
  A saved plan whose date is not today in that zone is shown as "Yesterday's
  plan" with a Refresh, and Start waits for the refresh while the server can be
  reached; offline it stays allowed and names the date it will be logged against.
  A screen left open re-reads the clock at the profile's next midnight and when
  the page returns to the foreground
  ([`use-profile-day.ts`](../src/features/today/use-profile-day.ts)). Optional
  `endedCycleEndsOn` carries the last day of a cycle that ran out with no review
  yet, so an offline phone says the cycle ended and the review needs a
  connection rather than "Nothing planned".

Adding a key is not free: `readSnapshot` requires a row for every key in
`SNAPSHOT_KEYS`, so a snapshot cached by an earlier build reads back as "no
cached workout" until one online refresh rewrites it. Worth doing deliberately,
not incidentally.

Adding a FIELD to an existing key is compatible only if its reader accepts
absence, through an appropriate Zod `.default()` or `.optional()`. The whole
snapshot is parsed as one object, so a newly required
field fails the parse for every snapshot cached by an earlier build — and a
failed parse reads back as "no cached workout", which is what an offline cold
start would then render. `bodyweightKg`, `restTimerDefaultSeconds`, and
`wakeLockEnabled` have meaningful defaults. Provenance must instead remain
optional: defaulting an unknown plan revision would invent historical evidence.

Snapshot is overwritten wholesale on refresh; it is never the source of truth
and never merged with pending ops for display (UI reads pendingOps + snapshot
together at render time, see §7).

### One fenced refresh, three callers

Three places replace the cache — the live query in
[`use-workout-snapshot.ts`](../src/features/workouts/use-workout-snapshot.ts) on
mount, focus and invalidation; `SyncEngine.refreshSnapshot` after each productive
queue group; and the manual control on Today — and all three go through
[`snapshot-refresh.ts`](../src/lib/offline/snapshot-refresh.ts). Two of them
overlapping is ordinary, and a second tab signed in as the same user makes it two
runtimes writing one IndexedDB, so the slower response must never replace the
newer rows.

A refresh takes a numbered turn before it asks the network anything. The fence is
one optional row in the existing `snapshot` store under the reserved key
`__refresh` — `{issuedGeneration, committedGeneration, requestId, outcome}` —
deliberately NOT a member of `SNAPSHOT_KEYS`, so `readSnapshot` never sees it and
no new store or store version is needed. A database without the row reads as all
zeros; the cached workout beside it stays valid.

- Reserve (`rw` on `snapshot`): bump `issuedGeneration`, mint a `requestId`.
- Fetch and validate OUTSIDE any transaction; an IndexedDB transaction that waits
  on a request is committed or aborted under it.
- Commit (one `rw` transaction): re-read the fence, require the same generation
  and request id, `bulkPut` the snapshot keys, read them back, parse, compare,
  then record `committedGeneration`. Any failure throws inside the transaction,
  so the rows and the fence roll back together and the previous copy survives.

A response that lost its turn is discarded as superseded: it is never returned to
the live query as a new snapshot, and the caller resolves from committed disk
state instead. A failed fetch marks only its own request failed and leaves the
previous committed copy and every pending operation untouched. An account switch
mid-request is checked separately, against the database's own name, because the
generations of the previous account's database would still line up. Each commit
notifies same-owner tabs over a `BroadcastChannel` named for the database.

### A day trained twice

A finished day is shown as done, and a second go at it is deliberate. Today
resolves "done" from the queue and the snapshot together
([`resolveCompletionToday`](../src/lib/workouts/active-session.ts)): a queued
`finish_session` whose day is today's plan day is the newest statement and wins,
so a workout finished offline reads as done before any server has heard of it
(and links nowhere, since History is a server render); otherwise
`todayPlan.completedToday` speaks. "Start another" sends an additive
`repeat: true` on `start_session`; the server refuses a second start of a
day finished for the same plan date that does not carry it, however many plan
edits came after the finish, and a client that predates the flag never sends it.
A day finished for another date and since moved here is refused with or without
the flag. A repeated day counts once everywhere
that counts days: the cycle's `sessionsDone` counts distinct plan days, and the
progression history (`findExerciseHistory`, `findRowHistory`) keeps only the
latest finished session of an exercise per plan day and training date (a later
session displaces an earlier one only when it logged a completed working set of
that exercise, so a repeat ended untouched leaves the real workout in place), while
`findPreviousPerformance` was already latest-wins. The training date is the
`original_planned_for` written when the session started, so a repeat that runs
past local midnight is still one day; a session that predates that column falls
back to its start date in its recorded zone, and an unrecognised zone name reads
as UTC rather than failing the snapshot. Both sessions stay in History.

These reads are bounded, so the snapshot's cost does not grow with the whole
history. `findPreviousPerformance` picks the newest session of each exercise
through a per-exercise lateral read; `findExerciseHistory` takes the newest N
sessions of each exercise; `findRowHistory` keeps a session that is inside the
`since` window or among the newest N of its exercise (and, for the same plan day,
of that day). The window is wide enough that the last session of every exercise
is inside it, and the latest-per-day rule above is applied to what remains.
`GET /api/workouts/snapshot` answers with an `ETag` (a digest of the body) and
a `304` for a matching `If-None-Match`, so the focus refetch of an unchanged
snapshot costs a header exchange; `staleTime` and freshness are unchanged. The
substitution shortlist, which depends only on the plan day and the owner's
equipment, is cached for a short time per (plan day, equipment version).

**A refused repeat does not strand the workout.** An unflagged second start is a
409 whose error code is `repeat_not_confirmed`, which `fetchJson` carries on
`HttpError.code` and the engine stores on the parked row (`lastErrorCode`; not
indexed, so no schema bump). That start parks its group like any other refusal,
and the sets and finish behind it wait on it. The failed-change sheet recognises
the code and offers **Keep as a second workout** in place of the original-schedule
review (which has nothing to review: the plan did not change): it rewrites that
one row's payload with `repeat: true`, clears the failure, keeps the operation id,
session id and queue group, and drains. The same ids matter. The sets behind the
start name the session, and the refusal wrote no ledger row, so the flagged start
is a first delivery and the workout, its sets and its finish land together and
count once. **Discard** stays the other way out. Any other refusal of a start
keeps the schedule review.

Today's own Start will not make this refusal on a fresh copy, because a day
already finished shows "Done today". A copy cached before the server reported
`completedToday` (the field absent, as distinct from null) cannot say, so Start
waits for a refresh while the server is reachable and opens as usual offline or
once a refresh fails; if that Start is then refused, the sheet above is the way
through. A plan that is not today's refreshes on its own the first time the
server is reachable, bounded at a few seconds so an unreachable server never
leaves Start disabled, and the manual Refresh remains. A refresh the server
answered is its word that the plan it sent is today's: when that plan still reads
as another day's by this phone's clock, the phone's date is the one that is off,
so Start opens (logged on the plan's own date) and the notice says so, until the
phone's own midnight passes.

When a drain's snapshot refresh fails, the engine's state carries
`snapshotStale` and the Today status row says the plan may be out of date with a
Refresh; the next drain retries even with nothing left to send, and any committed
snapshot clears it.

### Local readiness

[`workout-readiness.ts`](../src/lib/offline/workout-readiness.ts) derives, and
never stores, whether this device can open today's workout:
`checking | available | partial | missing | stale | error | rest`. Its inputs are
the committed snapshot, the fence row, the account the database belongs to, the
worker's own answer about its precached shell
([`shell-readiness.ts`](../src/lib/offline/shell-readiness.ts)) and today's date
in the snapshot's profile zone. `available` requires all of them to agree,
including a complete shell answer from a controlling worker.

What it does not mean: not that the copy matches the server (offline there is
nothing to compare with), not that the copy will still be there later (a browser
may evict it after any check), and not that anyone was authenticated — offline
the app cannot authenticate, and the owner comparison is about which database was
read. A copy for yesterday is stale even when it was read a moment ago, while a
workout already under way stays resumable. A cached copy with no zone cannot
claim the date and reads as partial, and it logs normally. A valid rest day or an
absent plan is neutral, not a missing cache. The hook behind Today's readiness
word ([`offline-readiness.tsx`](../src/features/today/offline-readiness.tsx);
§8 says when the status row speaks it) re-checks
on foreground, profile-zone midnight, owner switch, `controllerchange` and every
committed snapshot write; each check carries an id and re-reads the fence before
publishing, so an out-of-order answer is dropped rather than shown.

### Captured targets and start context

Starting a workout freezes what the logger asked for before any actual values
are entered. The [materializer](../src/lib/workouts/materialize-session.ts)
uses the [shared target resolver](../src/lib/workouts/set-entry.ts) and carries
that evidence through the existing `start_session` operation, queue projection,
ordinary sync and explicit recovery. Server admission validates ownership,
identity and bounded evidence; reconnecting must not replace captured values
with a newer prescription. The [session plan adapter](../src/lib/workouts/planned-exercise.ts)
keeps the name, groups/rest and exercise context stable even when Today changes
or disappears. Frozen display evidence preserves Last time and record comparisons
without changing numeric target authority.

[Shared payload limits](../src/lib/workouts/payload-limits.ts) own the UTF-8
operation budgets, including the larger start allowance and recovery wrapper
budget. Oversized operations fail before local acceptance; never drop target
metadata to fit a request. The [ordinary route](../src/app/api/workouts/ops/route.ts)
and [recovery route](../src/app/api/workouts/recovery/route.ts) must retain those
same bounds.

Roll out additive nullable storage and accepting server/readers before enabling
capture clients. Older operations and cached sessions may omit this evidence;
absence means unknown historical intent, not permission to backfill from Today.
For rollback, disable new capture while retaining columns and accepting
server/readers until queued starts drain. A server that strips captured fields
is not a safe downgrade target. Back up real data using the
[backup runbook](./BACKUP_RESTORE.md); never clear queues or rewrite completed
history to downgrade.

### A shorter version of today's workout

A user with 25 minutes can accept a shorter version of the day, decided on the
device — including offline — and re-decided by the server when the start syncs.

`todayPlan.preparation` carries the server's own signed statement of the day the
choice is made against: the plan's identity and revision, its date, its blocks,
its slots and each slot's movement-pattern role. It is optional and nullable, so
a snapshot cached before it existed reads as "no shorter version on offer" rather
than as a broken cache, and a rest day carries none. The statement contains no
issue time and never expires: a refetch on window focus would otherwise
invalidate the preview a user is reading, and a workout performed offline on
Tuesday and synced on Friday would be refused for having taken too long to
arrive. Two refreshes of the same revision of the same day produce the same
bytes, because it is a pure function of the plan rows.

`start_session` carries the acceptance as start context version 2, which adds one
key — `timeBudget` — and changes the meaning of none. `baseSlots` is still the
whole original day, deferred slots included, with their prescribed working sets
intact; `acceptedSlotIds` is still exactly what the session logs; a deferred slot
names no exercise log, because deferred work is intent and never a performance
nobody performed.

The selection is scored by a duration estimator, and `timeBudget` records which
one (`durationEstimatorVersion`). Versions 1 and 2 are both accepted
([`SUPPORTED_TIME_BUDGET_VERSIONS`](../src/domain/workouts/time-budget-variant.ts)):
version 2 prices setup, warm-up sets and a default rest, version 1 counted work
and stated rest alone
([`estimate-duration.ts`](../src/domain/planning/estimate-duration.ts)). A start
is judged by the estimator its proof was issued under, on the device and on the
server, however long after a newer one shipped, because re-scoring a workout the
user already performed with new constants would turn it into a conflict nobody
can resolve. The device copies the version from the proof it holds rather than
from its own build
([`materialize-session.ts`](../src/lib/workouts/materialize-session.ts)), so a
snapshot cached before version 2 still queues a version 1 start that drains. Any
other version is a conflict. The server's snapshot states today's `estimatedMinutes`
from the current estimator rather than the number stored when the plan was
written, so Today and this chooser read one ruler
([`workout-snapshot.ts`](../src/server/services/workout-snapshot.ts)). A superset or circuit is one indivisible block, contiguous in
the plan or not, and the first block and any pressing, pulling, hinge or
knee-dominant work are never deferred.

The device's answer is never taken on trust. The server verifies the signature,
checks the statement against the plan rows it still holds, and re-runs the same
selection through the same input its own rules use
([selector](../src/domain/workouts/time-budget-variant.ts),
[admission](../src/server/repositories/session-start-validation.ts)). Disagreement is a conflict:
the operation stays queued with the user's intent intact, and is never silently
accepted or stripped back to an ordinary start. The device runs the identical
check against the payload it is about to queue, so drift surfaces before the
workout rather than after it.

Rolling this out is the field-versus-key rule above, in both directions.
`todayPlan.preparation` is additive and optional, so an older client ignores it
and simply never offers a shorter version. Start context version 2 is the other
direction: a client older than the server writes version 1 and is unaffected, but
a context written by a newer client cannot be read by an older one, which reports
the snapshot as missing until it updates. Roll the accepting server out before
the client that produces it, and on rollback keep the accepting server until
queued shorter workouts have drained — a server that cannot read version 2
refuses starts the user already performed. `AUTH_SECRET` signs the statement;
`WORKOUT_PREPARATION_PREVIOUS_KEY` holds the outgoing key across a rotation so
queued acceptances still verify, and it is read by this verifier alone.

### Original-plan provenance

The current snapshot supplies `todayPlan.planRevision`; older cached snapshots
may omit it. A planned start copies the cached revision when known and the plan's
original date into `planRevision`/`plannedFor`. Cache refresh, IndexedDB parsing
and replay must preserve that original payload, even if the workout is started
on a later day. Existing queued operations without provenance stay unknown.
See [snapshot parsing](../src/lib/workouts/snapshot.ts),
[materialization](../src/lib/workouts/materialize-session.ts),
[operation validation](../src/lib/workouts/operations.ts) and the
[end-to-end provenance coverage](../tests/integration/cycle-revision-provenance.test.ts).

The server stores nullable original provenance on the session. Supplied stale
revision/date conflicts retain the start and dependent sets; legacy absence stays
compatible only on the unchanged first-active baseline, not after an active-plan
change. Draft edits before activation are not active-plan mutations. Accepted
ordinary ledger replays keep their original result.

The authenticated [recovery endpoint](../src/app/api/workouts/recovery/route.ts)
and [failed-workout review](../src/features/workouts/workout-recovery.tsx) provide
explicit original-schedule approval without rewriting the queued envelope. The
[recovery service](../src/server/services/workout-recovery.ts) owns exact operation,
payload and immutable-snapshot binding; dependent sets continue through the original
ledger. A lost approval response is not permission to mint replacement IDs.
The [real-route queue test](../tests/integration/workout-recovery-drain.test.ts)
owns this retained-data invariant. Recovery cannot finish another active session.

Recovery stays strict about a retired exercise even though a live start accepts
one: recovered evidence that names a retired exercise remains unresolved, so a
workout started offline against an archived plan revision carrying a retired
exercise cannot be recovered, while a live start of the same plan works. This is
a known gap, left as it is until the recovery review is relaxed on purpose.

Missing historical exercise metadata, deleted/incompatible original identities and
current completed cycles remain visibly unresolved. Old immutable snapshots are
not backfilled with today's catalog semantics. These limits remain release gates
for active plan controls. The snapshot's optional `completedSessionId` protects
recovered workout identity at its moved date; old caches remain readable. See the
[contract/guard tests](../tests/dom/workout-recovery.test.tsx).

A revision cannot reveal a start on another disconnected device. Active plan
mutation still requires explicit retained-data recovery before release. The
[snapshot service](../src/server/services/workout-snapshot.ts) now reads from one
read-only repeatable-read view so revision, schedule, prescriptions and related
workout data describe the same committed state. Preserve this invariant as new
readers or writers are added; the [concurrent-read tests](../tests/integration/workout-snapshot-consistency.test.ts)
own its evidence against rotation, replacement and changed prescription/history.

The online [plan-preview endpoint](../src/app/api/cycles/[cycleId]/changes/preview/route.ts)
does not alter a cycle or queue and does not authorize plan application.
Preview context can become stale after it is read, so
[approval](../src/app/api/cycles/[cycleId]/changes/apply/route.ts) rechecks the
plan, profile, equipment and session state under the cycle's row lock — the same
lock a session start takes — and refuses, marking the request stale, when the
fingerprint the user reviewed no longer matches. A reset additionally refuses if
any session on the cycle counts as training (`countsAsTrained`: a workout
discarded with nothing logged does not), and a replacement that fails activation
rolls the archive back. The [client gate](../src/lib/cycles/plan-change-client.ts) keeps these controls closed
while this device has any queued row — pending, in flight or failed — because a
queued start or set was written against the plan the control would move. The
controls re-read the engine's state right before approving, and after an apply the
live snapshot query is invalidated so Today re-renders from the moved plan.

## 3. Client operation IDs

`uuidv7()` from the pinned `uuidv7` package, wrapped as `newOperationId()` in
`src/lib/offline/uuid.ts` — one seam, so a test can order ids deterministically
and there is one place to change if the generator moves. ([research] suggested
`uuid@14+`, which also exports `uuidv7()`; the dedicated package was already a
dependency from Phase 2. Either way, avoid `crypto.randomUUID()` — v4 only, no
native v7 as of Aug 2026.) Time-sortable IDs match
`client_operations.operation_id` (client-generated UUIDv7 per DATA_MODEL.md).
Generated once at the moment the user action fires, before any network call.

## 4. Write-local-first ordering

Every critical mutation (complete/edit/add/remove set, finish workout,
substitute, flag pain, checkin, start/abandon session; a discard is an abandon,
below):

1. Compute new local state + `opId = uuidv7()`.
2. Write to Dexie `pendingOps` (status `pending`) — **await this before
   returning control to the UI**.
3. Update in-memory/UI state optimistically from the same payload (logger
   reflects the change instantly).
4. Fire sync engine drain attempt (non-blocking; UI already committed).

Network is asked to persist AFTER disk. A crash/close between steps 2 and 4
loses nothing — drain resumes on next app open (§5).

Discarding a workout started by mistake (not the per-entry **Discard** of a failed
queue row, §11) is no operation of its own: it is
`abandon_session` on a session with no completed set, so it queues, works offline
and drains like any other end. The logger words it as "Discard" while nothing is
logged and "Abandon" once a set is; the server then reads the stored session, not
the device's wording, through
[`countsAsTrained`](../src/domain/workouts/trained-session.ts) to decide whether
the day is spent (DATA_MODEL, `workout_sessions`).

A unilateral logical set is two physical operations carrying reciprocal
`siblingSetLogId` metadata. Both operations are validated before one Dexie
transaction writes them, for add and remove alike. Either remaining operation
projects the complete logical pair while queued; a storage failure commits
neither side. Older operations without sibling metadata remain valid.

**Corrections are new operations.** Taking a tick back is an `edit_set` whose
payload is `{completed: false}`; the server clears `completed` and
`completed_at` and leaves the measurements, and the projection does the same, so
ticking the set again is an ordinary `complete_set`. A tap on a ticked set
within a second of its tick is ignored (a double tap, not a change of mind), and a
real untick says "Set unticked" with a "Tick again" action; both the Undo of a
removal and that action are taken down when the workout is finished or abandoned. The wire accepts only
`false` there (an edit never makes a set done) and refuses it beside a
`completedAt`. Undoing a removal is an `add_set` carrying the removed row's own
id and values, queued behind the `remove_set`; the projection ignores an add
whose id is still present, so an undo that outruns its removal is harmless. An
old client that never sends `completed` keeps syncing unchanged.

The reverse direction needs care on rollback. A server that predates the untick
strips the unknown `completed` key from an `edit_set`, and a payload left with no
field to change is refused (`400`), so a queued untick **parks and blocks its
workout's group** on an old server; it is harmless there only when the edit also
carries a measurement, and the untick sends `{completed: false}` alone. Roll the
server out before the client that sends it, and on rollback keep the accepting
server until queued unticks have drained, as for start context version 2.

**Set numbers are unique per exercise log and side** (a unique index on
`set_logs`). `add_set` is idempotent on the set id: a second delivery under
another operation id answers success without a second row. An add whose number
and side are already taken lands on the next number above the highest in use
rather than failing, so a double tap or two devices never refuse a logged set;
the second side of an added left/right pair takes the number its sibling landed
on. An add with no number left (the bound is 100) is refused, and a start whose
payload repeats a number and side is refused as a duplicate set row.

**A time later than the server's clock is pulled back to now, never refused.**
This holds for a start's `startedAt` and for every set's `completedAt` (a
`complete_set`, an `edit_set`, an `add_set`, and a set carried in a start). A
phone whose clock or time zone runs ahead would otherwise have its start refused,
and because the stamp is frozen in the queued payload, nothing on the phone could
repair it and every set behind the start would be blocked. A time in the past is
kept exactly as stamped, so a workout queued offline days ago lands where it
happened. Finish times are bounded the same way.

**A refused start because a workout is open elsewhere does not strand the sets.**
The partial unique index that allows one open workout answers `409` with the
error code `session_already_active`, which the engine stores on the parked row
like `repeat_not_confirmed`. The open workout may be on another device or an
earlier one on this phone whose finish is parked. The sets behind that start name
a session the server never made, so none can land. The failed-change sheet
recognises the code and says so: finishing or abandoning the other workout and
then "Try again" lands this one whole, since the operation ids are unchanged. The
two buttons both end this phone's copy of the workout: "Discard this one and open
the other" also refreshes the snapshot to show the workout that is running, and
"Discard this workout" does not. Everything queued behind the start is listed
first, and any discard of a workout with queued changes asks first and counts
every operation in the group (ticked sets, typed edits, added sets and a queued
finish), because this device holds the only copy. There is no action that
abandons the server's open workout from here.

**The rest-over sound and buzz** is a device-local choice (localStorage, absent
reads as on), not a profile column, so it never travels in the snapshot or the
queue. The audio context is made from the tap that completes a set, because
browsers only let a page play sound after one; the cue plays once when a rest
ends while the page is open and not at all for a rest found long over. Any
audio state but running is resumed, when the page returns to the front and again
when the cue is due, since WebKit parks a context as `interrupted` after a lock or
an app switch; an iPhone's silent switch still mutes it, and the setting says so.
The service worker holds one pending rest announcement: a new deadline replaces
it, and the page sends `cancel-rest-notification` whenever no rest is due (the
set was unticked, or the rest skipped), so a locked phone is not told a rest is
over for a set that is no longer done.

## 5. Sync engine triggers

- `window.addEventListener('online', drain)`
- `document.addEventListener('visibilitychange', () => !document.hidden &&
drain())`
- App open / route mount of `/today` and the logger.
- Manual "Retry sync" tap (surfaced when status = Sync Failed).

No Background Sync API — [research] confirms it remains unsupported on iOS
Safari/WebKit as of Aug 2026, validating a reconnect/reopen-triggered design
rather than a background-sync registration.

`navigator.onLine`/online-offline events are flaky per [research] (esp. iOS
Safari/WKWebView); triggers above are therefore redundant by design — the app
never relies on a single connectivity signal.

`SyncEngine.isDraining()` exists for exactly one caller: Today's manual snapshot
refresh, which defers rather than race a drain that is about to refresh the
snapshot itself. Nothing else consults it — a busy queue is not a reason to stop
reading — and deferring never clears, merges or reorders queued work.

## 6. Drain algorithm

FIFO **per session** (`pendingOps.where('queueGroup').equals(id).sortBy('seq')`
— auto-increment insert order, clock-jump-proof):

```
for op in pending ops (oldest first, per session):
  if op.status == 'sending': skip (already in flight)
  mark op.status = 'sending'
  POST to op's Route Handler with { operationId: op.opId, ...op.payload }
  on 2xx:
    delete op from pendingOps
    merge server-returned result into snapshot (if applicable)
    continue to next op
  on 401/403 (auth expired — NOT a permanent failure of the op):
    keep op.status = 'pending'
    STOP draining, set app state = reauth-required
    UI prompts sign-in again; ordinary triggers remain gated
    resume only after the returned session is verified as the queue owner
  on other 4xx (permanent — validation/conflict/not-found):
    mark op.status = 'failed', store lastError
    STOP draining this session's queue (later ops may depend on this one's
    entity state; do not skip ahead and risk out-of-order writes)
  on network error or 5xx:
    mark op.status = 'pending' (retry-eligible), store lastError, attempts++
    STOP draining (backoff before next trigger fires again)
```

Stopping the queue on first failure (rather than skipping) preserves
per-session ordering guarantees — a later `edit_set` op can depend on an
earlier `complete_set` having applied. A truly independent op kind could
special-case around this later, but MVP treats all failures as
queue-blocking for safety per PRODUCT_SPEC's "never silently modified"
history rule.

Backoff: exponential per session (1s, 2s, 4s... capped ~30s) tracked in
memory only, reset on any trigger event (§5) or explicit retry tap.

### Three refinements the implementation makes

`src/lib/offline/sync-engine.ts` follows the algorithm above with three
departures, each closing a hole a literal reading leaves open, plus one
substitution for the snapshot merge.

**Every `sending` op is reclaimed to `pending` at the start of a drain.** The
status is persisted, so a tab closed or a phone killed with a request open
leaves one behind — and "skip anything already sending" would then step over
that op, and everything queued behind it in its group, on every future drain
forever. The engine coalesces drains behind one in-memory guard, so at the
moment a drain begins nothing _this runtime_ sent is still in flight.

That reclaim is scoped by owner. A row marked `sending` carries the runtime
that is sending it and when it began, and each runtime holds a Web Lock named
for its owner for as long as its document lives
([`sender-liveness.ts`](../src/lib/offline/sender-liveness.ts)). A drain leaves
alone a row a second runtime — a browser tab open beside the installed app — has
a request genuinely open for, because that runtime's lock is still held. It takes
back its own rows, rows whose owner holds no lock (a killed app or a closed tab
releases it the moment it goes, which no stamp in the database could do), rows
with no owner (written before owners existed) and rows open longer than
`STALE_SEND_MS`, which no live request outlasts; a stamp from the future of this
clock counts as stale. Where the browser has no Web Locks API nothing can be
proven alive, so every other runtime's row is taken back, as it was before
owners existed. If a request is reclaimed anyway the worst case is a second
delivery, which is harmless by construction — it meets its own ledger row and is
answered from the stored result rather than applied again (§7) — and
`tests/integration/offline-drain.test.ts` proves that against real Postgres.

A `sending` row encountered _after_ that reclaim is therefore one another
runtime has open, and halts its group rather than being skipped, because
skipping is what breaks order.

**408 and 429 are retryable, not permanent.** §6 maps every 4xx to permanent
failure, which is right for what the appliers actually return: a 404 or a 409
will not resolve itself. These two are the server saying it could not deal
with the request _now_. `POST /api/workouts/ops` is rate limited far above
what a burst drain sends (see ARCHITECTURE.md "Auth"), and a proxy in front of
it may limit too, so a 429 has to be a retry: treating it as permanent would
park a real logged workout as unrecoverable.

**Each op is re-read immediately before it is sent**, rather than trusted from
the listing that opened the group. Sending one op takes as long as a request,
and the queue stays writable throughout: the user can discard an entry from
the sync sheet mid-drain, and another runtime can claim one. Deciding from the
older snapshot means acting on what was true a request ago — and would
re-send work the user had explicitly discarded.

"Merge the server-returned result into the snapshot" is implemented as a
wholesale refresh of the snapshot once a group has fully drained, not as a
per-kind merge. Every id in an op's result was minted by the client, so a
merge would mostly reconstruct what the phone already knows while risking a
snapshot half from before the write and half from after; §2 overwrites the
snapshot wholesale anyway.

The reauthentication gate is enforced by the engine, not only by the prompt.
Online and visibility events cannot reopen delivery after a 401/403; only the
provider's same-user passkey flow calls `markReauthenticated()`. A discoverable
passkey may select a different account, so the provider verifies
`GET /api/auth/session` against the database owner first. A mismatch stops the
old engine and leaves that user's IndexedDB untouched. That client check is not
the authorization boundary: every operation POST carries the immutable queue
owner in `x-cyclefit-queue-owner`, and both the operations and snapshot endpoints
reject the request unless it matches the authenticated user. This closes the
cross-tab windows where another tab changes the shared session cookie after
verification but before delivery or reconciliation.

Who "the signed-in user" is comes from the document's account lifecycle
(`src/lib/auth/account-state.ts`, mounted by `src/features/auth/account-provider.tsx`),
not from a screen's own session read. The engine's owner is that account's owner:
the provider remounts every screen when the owner or its epoch changes, and
`getSyncEngine` is the one place the engine is swapped. Reauthentication asks the
lifecycle to verify; the same user keeps the account and its epoch, and only then
does the prompt call `markReauthenticated()`. Anyone else — the passkey or password
belonged to another account — is a departure: every screen is blocked at once, the
old engine stops as its provider unmounts, and the document is replaced for the
account now signed in. Sign-out is the same transition begun on purpose: it stops
the engine and forgets its database handle before asking the server to end the
session, then leaves for a fresh `/login` document only once the server confirms
nobody is signed in. None of these paths deletes an IndexedDB database or clears
site storage; the departing user's rows stay byte-for-byte as they were, and drain
the next time that user signs in. In memory, the per-account query clients
(`src/lib/query/client.ts`) and the owner-scoped keys for cached snapshots, live
snapshots and pending operations keep one account's workout out of another's
screens; per-user IndexedDB names keep them apart on disk.

## 7. Idempotent Route Handler contract

Every mutation Route Handler (`POST /api/sessions/[id]/sets`, etc.):

```ts
const existing = await db
  .insert(clientOperations)
  .values({ operationId, userId, kind, entityId, payloadHash })
  .onConflictDoNothing({ target: clientOperations.operationId })
  .returning();
if (existing.length === 0) {
  const prior = await db.query.clientOperations.findFirst({
    where: eq(clientOperations.operationId, operationId),
  });
  return Response.json(prior.result); // replay-safe: same response, no re-apply
}
// apply the mutation, then:
await db
  .update(clientOperations)
  .set({ appliedAt: new Date(), result })
  .where(eq(clientOperations.operationId, operationId));
return Response.json(result);
```

Matches `client_operations` table shape in DATA_MODEL.md §"offline sync &
idempotency". `payload_hash` lets a future audit path detect a reused opId
with a different payload (not enforced as a hard block in MVP — logged for
now).

**Implemented as one transaction** (`src/server/services/workout-ops.ts`). The
sketch above is two statements, which leaves a window: a replay arriving while
the first request is still applying reads a row whose `result` is still null and
returns null as though that were the answer. Wrapping the claim, the apply and
the result write in a single transaction closes it — the concurrent replay's
`INSERT ... ON CONFLICT DO NOTHING` blocks on the primary key until the first
transaction commits, then reads the committed result under a fresh statement
snapshot; if the first transaction aborts instead, the row is gone and the
replay applies normally. Consequence worth knowing: a rejected operation leaves
NO ledger row, because the rejection rolls the claim back with it. That is what
lets a manual retry of a permanently-failed operation re-attempt the write
instead of reading back a claimed row with an empty result.

The endpoint is `POST /api/workouts/ops` for every kind, per Phase 3's
architecture — one ledger-backed handler rather than one per entity. It is
rate limited far above a real session, and a 429 is retried; see
ARCHITECTURE.md "Auth".

### Sending a run of operations in one request

`POST /api/workouts/ops/batch` is the same handler applied to a run of operations
(`src/app/api/workouts/ops/batch/route.ts`, contract in
`src/lib/workouts/operation-batch.ts`). The body is `{ operations: [...] }`, at
most 50 entries and 1 MiB; the client fills a request to 768 KiB. Each entry is
the body the single-op endpoint takes, is size-checked against the same 64 KiB
mutation cap, validated, and applied by the same `applyWorkoutOperation`, **one
transaction per operation**, in order, so a rejected operation leaves no ledger
row exactly as it does singly. The first failure stops the run: the answer is
`200 { applied: [{ operationId }], stopped: null | { operationId, status, code?,
message } }`, where `stopped` carries the status and code the single-op endpoint
would have returned, and the operations after it are not tried. `start_session`
is never sent in a batch.

The engine batches the consecutive ready operations of one queue group, in `seq`
order, and treats the answer as the single-op results in sequence: applied ones
are deleted and their group state refreshed once, `stopped` settles the failing
operation as a single failure would (401/403 reauth, other 4xx failed, 5xx or
network retryable) and nothing behind it is touched. A 404, a 405, or any 4xx
other than 401/403/408/429 on the batch route marks batching unavailable for the
engine's lifetime and the same operations are sent one at a time, so a server
that predates the route keeps working; 5xx, network errors and unreadable answers
retry. A phone running a client older than the route keeps posting singly, which
still works. Fifty queued operations drain in two requests.

### Subscribing to the engine without rendering on every change

`SyncEngine.notify` publishes a new state object on every change. The React
bindings split what is stable from what changes: `useSyncHandles()` returns
`{ engine, db, queueOwnerId }` and never re-renders its caller on a state change, and
`useSyncEngine()` is `useSyncHandles()` plus the `state` subscription. Components
that only enqueue or read the queue (the exercise card, set row, the card's write
hook, the failed-operations sheet, the snapshot hooks) use the handles; only the
screen and header that show sync status subscribe to state. The pending-ops
projection is shared structurally between renders, and the engine's listener
hands the queue to the active-session query cache instead of re-reading it.

### Why Route Handlers, not Server Actions

[research]/ARCHITECTURE.md: Next.js Server Action IDs are per-build. A queued
op created before a redeploy would reference an action ID that no longer
exists after the deploy, breaking replay. Route Handlers are stable URLs —
safe to retry across any number of deploys between enqueue and drain.

## 8. Sync status state machine

Per-session (surfaced in the logger header) and aggregate (Today's status row):

```
Saved        -- no pending ops for this entity, last write confirmed by server
Saving       -- op in flight (status='sending')
Offline      -- navigator.onLine=false (or last drain attempt network-failed)
               and pendingOps non-empty
Pending Sync -- pendingOps non-empty, online, waiting for next drain trigger
Sync Failed  -- an op has status='failed' (4xx) — needs user attention/retry
```

Never claim "Saved" for local-only data (PRODUCT_SPEC §14). Today has one status
row at the foot of the screen, not one block per concern. It carries the shared
status with the queue's pending count across all sessions in its words, and says
nothing when everything is saved. Its failed state offers **Review**, which opens
the same retry/discard recovery surface as the logger. Before the first IndexedDB
read completes the row stays silent rather than guess that an unread queue is
empty (its `data-sync` reads `checking`). Logger says it once, in its header, for
the whole workout; a set row carries no status of its own.

The row speaks for one source at a time, most urgent first: a failed sync,
then whether this device can open today's workout offline (§2 "Local
readiness"), then the rest of the sync status above, then a plan that could not
be refreshed after syncing, then the offline line, then a waiting app update
(`PWA.md` §2, offered only between workouts), then the install hint, then the
notification prompt. A readiness problem that is spoken while changes are
still waiting appends their count to its line ("… 3 changes waiting to sync."),
so offline readiness never hides them. A less urgent source waits until the more
urgent one clears. Online, only a lasting
readiness problem is spoken (a partial copy, or a check that failed): a missing
or stale copy is what the next refresh fixes, so it is spoken when offline.
[`pickTodayStatus`](../src/features/today/today-status-row.tsx) owns the order.

The logger's line counts **changes** (DESIGN.md Vocabulary), not sets: every
undelivered `complete_set`, `edit_set`, `add_set`, `remove_set`, `flag_pain` and
`substitute_exercise` of the session that has not failed. Starting and ending
the workout are not changes to it. Precedence on that line mirrors the table
above but loses nothing: a failure is said first ("Sync failed · 1 change"), and
when the phone is also offline the line carries on in the same breath ("Sync
failed · 1 change · Offline · 2 changes on this phone"), so a parked change never
hides that the rest of the workout exists only on the phone.

## 9. Queue survival

Dexie/IndexedDB persists across refresh, PWA close/reopen, and device
reboot — this is standard IndexedDB durability, not a custom mechanism.
`navigator.storage.persist()` requested on install to reduce eviction risk
(see PWA.md for iOS storage caveats); queue design does not depend on it
succeeding.

## 10. 90-day ledger sweep

`client_operations` rows swept after 90 days (DATA_MODEL.md). This is a
server-side ledger cleanup, independent of the client Dexie queue (which is
normally empty within minutes/hours of reconnect). A scheduled job/script
(not yet named — implementation detail) deletes rows older than 90 days;
never sweep before confirming no session references them for audit/history
display purposes beyond that window.

## 11. Failure modes

| Scenario                                                           | Behavior                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Duplicate tap (double-submit same action)                          | Two distinct `opId`s if the client debounces incorrectly — mitigated by disabling the control immediately after enqueue (step 2, §4) before the async Dexie write even resolves for a second tap. If a genuine duplicate opId reaches the server, `ON CONFLICT DO NOTHING` returns the stored result — no double-apply.                                                                            |
| Redeploy mid-queue                                                 | Route Handlers are stable URLs (§7) — queued ops drain normally post-deploy. DB migrations between enqueue and drain must stay additive (DATA_MODEL.md migration policy) so old payload shapes still validate.                                                                                                                                                                                     |
| Partial drain (network drops mid-session)                          | Completed ops already removed from `pendingOps`; remaining ops stay queued with `status='pending'`; next trigger resumes from the first unsent op — FIFO order preserved.                                                                                                                                                                                                                          |
| Clock skew (client clock wrong)                                    | uuidv7 timestamp portion may misorder relative to server wall-clock, but ordering only matters relative to other ops from the SAME device/queue (monotonic device clock during a session is enough); server does not use client timestamp for authorization or business logic — `completed_at`/`started_at` compared only in relative terms within a session. Server records its own `applied_at`. |
| App closed before any drain ever runs                              | Queue persists (§9); drains on next open via app-open trigger.                                                                                                                                                                                                                                                                                                                                     |
| Op fails permanently (4xx)                                         | Session queue halts (§6); status = Sync Failed; user sees retry action; manual retry re-attempts the same op (never regenerates a new opId for the same logical action).                                                                                                                                                                                                                           |
| Auth expired mid-queue (401/403)                                   | Ops stay `pending` (never `failed`); UI enters reauth-required state and prompts sign-in with a password or passkey; drain resumes after auth. Session lifetime is long (60-90d, single user, own hardware — see ARCHITECTURE auth) precisely to make this rare.                                                                                                                                   |
| Genuinely unresolvable op (e.g. conflict that retry can never fix) | Escape hatch: per-op **Discard** action (op removed from queue; its payload is shown to the user and copyable/exportable first — nothing silently lost) and **Abandon session locally** (discards the session's remaining queue the same way). Ops behind the discarded one then drain normally.                                                                                                   |

## 12. Test list

- Dexie schema: version migration from v1→v2 preserves existing pendingOps.
- Enqueue-before-network: mutation resolves locally even with fetch mocked to
  hang forever.
- Drain FIFO ordering: ops inserted out of Promise-resolution order still
  drain in `seq` insert order; simulated backwards clock jump does not reorder.
- 401 handling: expired session → ops remain `pending`, reauth prompt state
  set, drain resumes after simulated re-login, no op marked `failed`.
- Discard escape hatch: discarding a failed op surfaces its payload, removes
  it, and unblocks draining of subsequent ops.
- Drain stop-on-4xx: subsequent queued ops for the same session are not sent
  after a 4xx.
- Drain retry-on-5xx/network error: op remains `pending`, attempts increments,
  next trigger resends the same op.
- Idempotency: two Route Handler calls with the same `operationId` return the
  identical `result` and do not double-write `set_logs`/`workout_sessions`.
- Duplicate-tap: rapid double-invocation of the same UI action produces one
  applied mutation server-side.
- Status derivation: unit tests over the Saved/Saving/Offline/Pending
  Sync/Sync Failed transition table for representative queue states.
- Reload survival: queue populated, simulate reload (new Dexie connection in
  test), queue still present and drains.
- Ledger sweep: rows older than 90 days removed; newer rows untouched.

Where they live: `tests/dom/offline-db.test.ts` (schema, upgrade, reload
survival, snapshot cache), `tests/dom/offline-queue.test.ts` (write-local-first,
FIFO, clock jump, Discard), `tests/dom/offline-sync-engine.test.ts` (every §6
status branch, backoff, triggers, reauth, coalescing),
`tests/unit/offline-sync-status.test.ts` (the §8 table),
`tests/dom/today-status-row.test.tsx` (which source the Today row speaks),
`tests/unit/workout-snapshot-contract.test.ts` (the snapshot schema pinned
against the server's own type), `tests/integration/offline-drain.test.ts` (a
real queue draining into the real Route Handler over real Postgres, including a
delivery whose reply is lost). The idempotency and ledger-sweep items are
covered server-side by `tests/integration/workout-ops-{ledger,route}.test.ts`
and `tests/integration/ledger-sweep.test.ts`.
**The rest-over sound and buzz** is a device-local choice (localStorage, absent
reads as on), not a profile column, so it never travels in the snapshot or the
queue. The audio context is made from the tap that completes a set, because
browsers only let a page play sound after one; the cue plays once when a rest
ends while the page is open and not at all for a rest found long over.

## 5. Sync engine triggers

- `window.addEventListener('online', drain)`
- `document.addEventListener('visibilitychange', () => !document.hidden &&
drain())`
- App open / route mount of `/today` and the logger.
- Manual "Retry sync" tap (surfaced when status = Sync Failed).

No Background Sync API — [research] confirms it remains unsupported on iOS
Safari/WebKit as of Aug 2026, validating a reconnect/reopen-triggered design
rather than a background-sync registration.

`navigator.onLine`/online-offline events are flaky per [research] (esp. iOS
Safari/WKWebView); triggers above are therefore redundant by design — the app
never relies on a single connectivity signal.

`SyncEngine.isDraining()` exists for exactly one caller: Today's manual snapshot
refresh, which defers rather than race a drain that is about to refresh the
snapshot itself. Nothing else consults it — a busy queue is not a reason to stop
reading — and deferring never clears, merges or reorders queued work.

## 6. Drain algorithm

FIFO **per session** (`pendingOps.where('queueGroup').equals(id).sortBy('seq')`
— auto-increment insert order, clock-jump-proof):

```
for op in pending ops (oldest first, per session):
  if op.status == 'sending': skip (already in flight)
  mark op.status = 'sending'
  POST to op's Route Handler with { operationId: op.opId, ...op.payload }
  on 2xx:
    delete op from pendingOps
    merge server-returned result into snapshot (if applicable)
    continue to next op
  on 401/403 (auth expired — NOT a permanent failure of the op):
    keep op.status = 'pending'
    STOP draining, set app state = reauth-required
    UI prompts sign-in again; ordinary triggers remain gated
    resume only after the returned session is verified as the queue owner
  on other 4xx (permanent — validation/conflict/not-found):
    mark op.status = 'failed', store lastError
    STOP draining this session's queue (later ops may depend on this one's
    entity state; do not skip ahead and risk out-of-order writes)
  on network error or 5xx:
    mark op.status = 'pending' (retry-eligible), store lastError, attempts++
    STOP draining (backoff before next trigger fires again)
```

Stopping the queue on first failure (rather than skipping) preserves
per-session ordering guarantees — a later `edit_set` op can depend on an
earlier `complete_set` having applied. A truly independent op kind could
special-case around this later, but MVP treats all failures as
queue-blocking for safety per PRODUCT_SPEC's "never silently modified"
history rule.

Backoff: exponential per session (1s, 2s, 4s... capped ~30s) tracked in
memory only, reset on any trigger event (§5) or explicit retry tap.

### Three refinements the implementation makes

`src/lib/offline/sync-engine.ts` follows the algorithm above with three
departures, each closing a hole a literal reading leaves open, plus one
substitution for the snapshot merge.

**Every `sending` op is reclaimed to `pending` at the start of a drain.** The
status is persisted, so a tab closed or a phone killed with a request open
leaves one behind — and "skip anything already sending" would then step over
that op, and everything queued behind it in its group, on every future drain
forever. The engine coalesces drains behind one in-memory guard, so at the
moment a drain begins nothing _this runtime_ sent is still in flight.

That reclaim is scoped by owner. A row marked `sending` carries the runtime
that is sending it and when it began, and each runtime holds a Web Lock named
for its owner for as long as its document lives
([`sender-liveness.ts`](../src/lib/offline/sender-liveness.ts)). A drain leaves
alone a row a second runtime — a browser tab open beside the installed app — has
a request genuinely open for, because that runtime's lock is still held. It takes
back its own rows, rows whose owner holds no lock (a killed app or a closed tab
releases it the moment it goes, which no stamp in the database could do), rows
with no owner (written before owners existed) and rows open longer than
`STALE_SEND_MS`, which no live request outlasts; a stamp from the future of this
clock counts as stale. Where the browser has no Web Locks API nothing can be
proven alive, so every other runtime's row is taken back, as it was before
owners existed. If a request is reclaimed anyway the worst case is a second
delivery, which is harmless by construction — it meets its own ledger row and is
answered from the stored result rather than applied again (§7) — and
`tests/integration/offline-drain.test.ts` proves that against real Postgres.

A `sending` row encountered _after_ that reclaim is therefore one another
runtime has open, and halts its group rather than being skipped, because
skipping is what breaks order.

**408 and 429 are retryable, not permanent.** §6 maps every 4xx to permanent
failure, which is right for what the appliers actually return: a 404 or a 409
will not resolve itself. These two are the server saying it could not deal
with the request _now_. `POST /api/workouts/ops` is rate limited far above
what a burst drain sends (see ARCHITECTURE.md "Auth"), and a proxy in front of
it may limit too, so a 429 has to be a retry: treating it as permanent would
park a real logged workout as unrecoverable.

**Each op is re-read immediately before it is sent**, rather than trusted from
the listing that opened the group. Sending one op takes as long as a request,
and the queue stays writable throughout: the user can discard an entry from
the sync sheet mid-drain, and another runtime can claim one. Deciding from the
older snapshot means acting on what was true a request ago — and would
re-send work the user had explicitly discarded.

"Merge the server-returned result into the snapshot" is implemented as a
wholesale refresh of the snapshot once a group has fully drained, not as a
per-kind merge. Every id in an op's result was minted by the client, so a
merge would mostly reconstruct what the phone already knows while risking a
snapshot half from before the write and half from after; §2 overwrites the
snapshot wholesale anyway.

The reauthentication gate is enforced by the engine, not only by the prompt.
Online and visibility events cannot reopen delivery after a 401/403; only the
provider's same-user passkey flow calls `markReauthenticated()`. A discoverable
passkey may select a different account, so the provider verifies
`GET /api/auth/session` against the database owner first. A mismatch stops the
old engine and leaves that user's IndexedDB untouched. That client check is not
the authorization boundary: every operation POST carries the immutable queue
owner in `x-cyclefit-queue-owner`, and both the operations and snapshot endpoints
reject the request unless it matches the authenticated user. This closes the
cross-tab windows where another tab changes the shared session cookie after
verification but before delivery or reconciliation.

Who "the signed-in user" is comes from the document's account lifecycle
(`src/lib/auth/account-state.ts`, mounted by `src/features/auth/account-provider.tsx`),
not from a screen's own session read. The engine's owner is that account's owner:
the provider remounts every screen when the owner or its epoch changes, and
`getSyncEngine` is the one place the engine is swapped. Reauthentication asks the
lifecycle to verify; the same user keeps the account and its epoch, and only then
does the prompt call `markReauthenticated()`. Anyone else — the passkey or password
belonged to another account — is a departure: every screen is blocked at once, the
old engine stops as its provider unmounts, and the document is replaced for the
account now signed in. Sign-out is the same transition begun on purpose: it stops
the engine and forgets its database handle before asking the server to end the
session, then leaves for a fresh `/login` document only once the server confirms
nobody is signed in. None of these paths deletes an IndexedDB database or clears
site storage; the departing user's rows stay byte-for-byte as they were, and drain
the next time that user signs in. In memory, the per-account query clients
(`src/lib/query/client.ts`) and the owner-scoped keys for cached snapshots, live
snapshots and pending operations keep one account's workout out of another's
screens; per-user IndexedDB names keep them apart on disk.

## 7. Idempotent Route Handler contract

Every mutation Route Handler (`POST /api/sessions/[id]/sets`, etc.):

```ts
const existing = await db
  .insert(clientOperations)
  .values({ operationId, userId, kind, entityId, payloadHash })
  .onConflictDoNothing({ target: clientOperations.operationId })
  .returning();
if (existing.length === 0) {
  const prior = await db.query.clientOperations.findFirst({
    where: eq(clientOperations.operationId, operationId),
  });
  return Response.json(prior.result); // replay-safe: same response, no re-apply
}
// apply the mutation, then:
await db
  .update(clientOperations)
  .set({ appliedAt: new Date(), result })
  .where(eq(clientOperations.operationId, operationId));
return Response.json(result);
```

Matches `client_operations` table shape in DATA_MODEL.md §"offline sync &
idempotency". `payload_hash` lets a future audit path detect a reused opId
with a different payload (not enforced as a hard block in MVP — logged for
now).

**Implemented as one transaction** (`src/server/services/workout-ops.ts`). The
sketch above is two statements, which leaves a window: a replay arriving while
the first request is still applying reads a row whose `result` is still null and
returns null as though that were the answer. Wrapping the claim, the apply and
the result write in a single transaction closes it — the concurrent replay's
`INSERT ... ON CONFLICT DO NOTHING` blocks on the primary key until the first
transaction commits, then reads the committed result under a fresh statement
snapshot; if the first transaction aborts instead, the row is gone and the
replay applies normally. Consequence worth knowing: a rejected operation leaves
NO ledger row, because the rejection rolls the claim back with it. That is what
lets a manual retry of a permanently-failed operation re-attempt the write
instead of reading back a claimed row with an empty result.

The endpoint is `POST /api/workouts/ops` for every kind, per Phase 3's
architecture — one ledger-backed handler rather than one per entity. It is
rate limited far above a real session, and a 429 is retried; see
ARCHITECTURE.md "Auth".

### Why Route Handlers, not Server Actions

[research]/ARCHITECTURE.md: Next.js Server Action IDs are per-build. A queued
op created before a redeploy would reference an action ID that no longer
exists after the deploy, breaking replay. Route Handlers are stable URLs —
safe to retry across any number of deploys between enqueue and drain.

## 8. Sync status state machine

Per-session (surfaced in the logger header) and aggregate (Today's status row):

```
Saved        -- no pending ops for this entity, last write confirmed by server
Saving       -- op in flight (status='sending')
Offline      -- navigator.onLine=false (or last drain attempt network-failed)
               and pendingOps non-empty
Pending Sync -- pendingOps non-empty, online, waiting for next drain trigger
Sync Failed  -- an op has status='failed' (4xx) — needs user attention/retry
```

Never claim "Saved" for local-only data (PRODUCT_SPEC §14). Today has one status
row at the foot of the screen, not one block per concern. It carries the shared
status with the queue's pending count across all sessions in its words, and says
nothing when everything is saved. Its failed state offers **Review**, which opens
the same retry/discard recovery surface as the logger. Before the first IndexedDB
read completes the row stays silent rather than guess that an unread queue is
empty (its `data-sync` reads `checking`). Logger says it once, in its header, for
the whole workout; a set row carries no status of its own.

The row speaks for one source at a time, most urgent first: a failed sync,
then whether this device can open today's workout offline (§2 "Local
readiness"), then the rest of the sync status above, then a plan that could not
be refreshed after syncing, then the offline line, then a waiting app update
(`PWA.md` §2, offered only between workouts), then the install hint, then the
notification prompt. A readiness problem that is spoken while changes are
still waiting appends their count to its line ("… 3 changes waiting to sync."),
so offline readiness never hides them. A less urgent source waits until the more
urgent one clears. Online, only a lasting
readiness problem is spoken (a partial copy, or a check that failed): a missing
or stale copy is what the next refresh fixes, so it is spoken when offline.
[`pickTodayStatus`](../src/features/today/today-status-row.tsx) owns the order.

The logger's line counts **changes** (DESIGN.md Vocabulary), not sets: every
undelivered `complete_set`, `edit_set`, `add_set`, `remove_set`, `flag_pain` and
`substitute_exercise` of the session that has not failed. Starting and ending
the workout are not changes to it. Precedence on that line mirrors the table
above but loses nothing: a failure is said first ("Sync failed · 1 change"), and
when the phone is also offline the line carries on in the same breath ("Sync
failed · 1 change · Offline · 2 changes on this phone"), so a parked change never
hides that the rest of the workout exists only on the phone.

## 9. Queue survival

Dexie/IndexedDB persists across refresh, PWA close/reopen, and device
reboot — this is standard IndexedDB durability, not a custom mechanism.
`navigator.storage.persist()` requested on install to reduce eviction risk
(see PWA.md for iOS storage caveats); queue design does not depend on it
succeeding.

## 10. 90-day ledger sweep

`client_operations` rows swept after 90 days (DATA_MODEL.md). This is a
server-side ledger cleanup, independent of the client Dexie queue (which is
normally empty within minutes/hours of reconnect). A scheduled job/script
(not yet named — implementation detail) deletes rows older than 90 days;
never sweep before confirming no session references them for audit/history
display purposes beyond that window.

## 11. Failure modes

| Scenario                                                           | Behavior                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Duplicate tap (double-submit same action)                          | Two distinct `opId`s if the client debounces incorrectly — mitigated by disabling the control immediately after enqueue (step 2, §4) before the async Dexie write even resolves for a second tap. If a genuine duplicate opId reaches the server, `ON CONFLICT DO NOTHING` returns the stored result — no double-apply.                                                                            |
| Redeploy mid-queue                                                 | Route Handlers are stable URLs (§7) — queued ops drain normally post-deploy. DB migrations between enqueue and drain must stay additive (DATA_MODEL.md migration policy) so old payload shapes still validate.                                                                                                                                                                                     |
| Partial drain (network drops mid-session)                          | Completed ops already removed from `pendingOps`; remaining ops stay queued with `status='pending'`; next trigger resumes from the first unsent op — FIFO order preserved.                                                                                                                                                                                                                          |
| Clock skew (client clock wrong)                                    | uuidv7 timestamp portion may misorder relative to server wall-clock, but ordering only matters relative to other ops from the SAME device/queue (monotonic device clock during a session is enough); server does not use client timestamp for authorization or business logic — `completed_at`/`started_at` compared only in relative terms within a session. Server records its own `applied_at`. |
| App closed before any drain ever runs                              | Queue persists (§9); drains on next open via app-open trigger.                                                                                                                                                                                                                                                                                                                                     |
| Op fails permanently (4xx)                                         | Session queue halts (§6); status = Sync Failed; user sees retry action; manual retry re-attempts the same op (never regenerates a new opId for the same logical action).                                                                                                                                                                                                                           |
| Auth expired mid-queue (401/403)                                   | Ops stay `pending` (never `failed`); UI enters reauth-required state and prompts sign-in with a password or passkey; drain resumes after auth. Session lifetime is long (60-90d, single user, own hardware — see ARCHITECTURE auth) precisely to make this rare.                                                                                                                                   |
| Genuinely unresolvable op (e.g. conflict that retry can never fix) | Escape hatch: per-op **Discard** action (op removed from queue; its payload is shown to the user and copyable/exportable first — nothing silently lost) and **Abandon session locally** (discards the session's remaining queue the same way). Ops behind the discarded one then drain normally.                                                                                                   |

## 12. Test list

- Dexie schema: version migration from v1→v2 preserves existing pendingOps.
- Enqueue-before-network: mutation resolves locally even with fetch mocked to
  hang forever.
- Drain FIFO ordering: ops inserted out of Promise-resolution order still
  drain in `seq` insert order; simulated backwards clock jump does not reorder.
- 401 handling: expired session → ops remain `pending`, reauth prompt state
  set, drain resumes after simulated re-login, no op marked `failed`.
- Discard escape hatch: discarding a failed op surfaces its payload, removes
  it, and unblocks draining of subsequent ops.
- Drain stop-on-4xx: subsequent queued ops for the same session are not sent
  after a 4xx.
- Drain retry-on-5xx/network error: op remains `pending`, attempts increments,
  next trigger resends the same op.
- Idempotency: two Route Handler calls with the same `operationId` return the
  identical `result` and do not double-write `set_logs`/`workout_sessions`.
- Duplicate-tap: rapid double-invocation of the same UI action produces one
  applied mutation server-side.
- Status derivation: unit tests over the Saved/Saving/Offline/Pending
  Sync/Sync Failed transition table for representative queue states.
- Reload survival: queue populated, simulate reload (new Dexie connection in
  test), queue still present and drains.
- Ledger sweep: rows older than 90 days removed; newer rows untouched.

Where they live: `tests/dom/offline-db.test.ts` (schema, upgrade, reload
survival, snapshot cache), `tests/dom/offline-queue.test.ts` (write-local-first,
FIFO, clock jump, Discard), `tests/dom/offline-sync-engine.test.ts` (every §6
status branch, backoff, triggers, reauth, coalescing),
`tests/unit/offline-sync-status.test.ts` (the §8 table),
`tests/dom/today-status-row.test.tsx` (which source the Today row speaks),
`tests/unit/workout-snapshot-contract.test.ts` (the snapshot schema pinned
against the server's own type), `tests/integration/offline-drain.test.ts` (a
real queue draining into the real Route Handler over real Postgres, including a
delivery whose reply is lost). The idempotency and ledger-sweep items are
covered server-side by `tests/integration/workout-ops-{ledger,route}.test.ts`
and `tests/integration/ledger-sweep.test.ts`.
