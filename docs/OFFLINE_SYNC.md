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
need: `upsertCheckin` resolves a repeat for the same date by replacing it, so the
last one sent has to be the last one made.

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
  week streak) for the Today screen's cycle card. `progress` carries a Zod
  `.default()` so a snapshot cached before it existed still reads. Each planned
  exercise also carries `prescription` — the progression engine's next
  prescription (`docs/PROGRESSION_ENGINE.md`), computed server-side from several
  sessions the snapshot does not ship, in the user's unit with the unit
  alongside. Every planned exercise has one (`manual` reads as `kind: "off"`);
  it is nullable AND `.default(null)`, so `null` means only that the snapshot
  predates it, and the logger then reads as before.
  Optional `plannedSets` carries versioned individual reps/seconds, warm-up roles
  and tempo. The reader accepts absence and maps unknown/malformed versions to
  null, preserving scalar fallback. No new snapshot key or operation kind is
  needed. Session materialization copies roles (including both unilateral sides),
  never measurements or completion. Set prefill uses recorded values first,
  supported progression next, individual targets, matching-role previous
  performance, then scalar fallback; tempo stays display-only. Existing queued
  payloads and their replay semantics are unchanged. Keep these tolerant readers
  and the omission-preserving server during rollback; do not clear queues.
- `key = 'exerciseNames'` — `{id, name, modality, laterality, substitutionFor}[]`.
  `modality` picks which controls a set row shows and `laterality` decides
  whether a set is one row or a left/right pair, so both have to be on the device
  before the network goes.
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
restTimerDefaultSeconds, wakeLockEnabled}`. Profile-owned fields come from
  `user_profiles`; `bodyweightKg` is the latest dated `bodyweight_entries`
  measurement and defaults to null for older cached snapshots. The
  logger renders loads in the user's own unit and records RIR or RPE as they
  chose, and a cold start has to get both right; the only other client path to
  them is `/api/onboarding/status`, which §7 keeps out of the service-worker
  cache. Not derived from `previousPerformance[].entryUnit` (absent for an
  exercise never performed, stale after a preference change) and not a second
  cookie (profile state maintained by code other than the profile's — the drift
  argument that ruled out localStorage for identity above). Both columns are
  `NOT NULL` with defaults, so a missing profile row degrades to those defaults
  rather than to an absent key. The two timer settings are what the rest timer
  falls back to when today's plan names no `restSeconds` for an exercise, and
  whether the logger asks to hold the screen awake at all (`PWA.md` §3).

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
any session exists on the cycle, and a replacement that fails activation rolls
the archive back. The [client gate](../src/lib/cycles/plan-change-client.ts) keeps both controls closed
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
substitute, flag pain, checkin, start/abandon session):

1. Compute new local state + `opId = uuidv7()`.
2. Write to Dexie `pendingOps` (status `pending`) — **await this before
   returning control to the UI**.
3. Update in-memory/UI state optimistically from the same payload (logger
   reflects the change instantly).
4. Fire sync engine drain attempt (non-blocking; UI already committed).

Network is asked to persist AFTER disk. A crash/close between steps 2 and 4
loses nothing — drain resumes on next app open (§5).

A unilateral logical set is two physical operations carrying reciprocal
`siblingSetLogId` metadata. Both operations are validated before one Dexie
transaction writes them, for add and remove alike. Either remaining operation
projects the complete logical pair while queued; a storage failure commits
neither side. Older operations without sibling metadata remain valid.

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
    UI prompts passkey re-login; ordinary triggers remain gated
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

That reclaim is deliberately table-wide, so it also resets a row that a second
runtime — a browser tab open beside the installed app — has a request genuinely
open for. Both then send it. Accepted rather than worked around, because the
alternatives are worse: an owner stamp is precisely what a killed app never gets
to clear, and a staleness timeout means guessing how long a request may
legitimately take, where guessing short strands the work this mechanism exists
to rescue. The duplicate is harmless by construction — the second delivery meets
its own ledger row and is answered from the stored result rather than applied
again (§7) — and `tests/integration/offline-drain.test.ts` proves that against
real Postgres.

A `sending` row encountered _after_ that reclaim was therefore claimed by
another runtime during this very drain, and halts its group rather than being
skipped, because skipping is what breaks order.

**408 and 429 are retryable, not permanent.** §6 maps every 4xx to permanent
failure, which is right for what the appliers actually return: a 404 or a 409
will not resolve itself. These two are the server saying it could not deal
with the request _now_. `POST /api/workouts/ops` is deliberately not rate
limited (see ARCHITECTURE.md) precisely so a burst drain cannot meet a 429,
but the day a limit appears anywhere in front of it, treating that as
permanent would park a real logged workout as unrecoverable.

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

The in-memory TanStack Query keys for cached snapshots, live snapshots, and
pending operations include that same owner id. Per-user IndexedDB names prevent
disk crossover; owner-scoped query keys prevent a shared QueryClient from
briefly serving the previous account's workout after an account switch.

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
deliberately not rate-limited; see ARCHITECTURE.md "Auth".

### Why Route Handlers, not Server Actions

[research]/ARCHITECTURE.md: Next.js Server Action IDs are per-build. A queued
op created before a redeploy would reference an action ID that no longer
exists after the deploy, breaking replay. Route Handlers are stable URLs —
safe to retry across any number of deploys between enqueue and drain.

## 8. Sync status state machine

Per-session (surfaced in the logger header) and aggregate (Today badge):

```
Saved        -- no pending ops for this entity, last write confirmed by server
Saving       -- op in flight (status='sending')
Offline      -- navigator.onLine=false (or last drain attempt network-failed)
               and pendingOps non-empty
Pending Sync -- pendingOps non-empty, online, waiting for next drain trigger
Sync Failed  -- an op has status='failed' (4xx) — needs user attention/retry
```

Never claim "Saved" for local-only data (PRODUCT_SPEC §14). Today screen shows
the shared status and an unsynced-count badge = `pendingOps.count()` across all
sessions. Its failed state opens the same retry/discard recovery surface as the
logger. Before the first IndexedDB read completes, Today reports "Checking sync"
rather than guessing that an unread queue is empty. Logger shows per-set/per-op
status inline where the interaction happened.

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
| Auth expired mid-queue (401/403)                                   | Ops stay `pending` (never `failed`); UI enters reauth-required state and prompts passkey login; drain resumes after auth. Session lifetime is long (60-90d, single user, own hardware — see ARCHITECTURE auth) precisely to make this rare.                                                                                                                                                        |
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
`tests/unit/workout-snapshot-contract.test.ts` (the snapshot schema pinned
against the server's own type), `tests/integration/offline-drain.test.ts` (a
real queue draining into the real Route Handler over real Postgres, including a
delivery whose reply is lost). The idempotency and ledger-sweep items are
covered server-side by `tests/integration/workout-ops-{ledger,route}.test.ts`
and `tests/integration/ledger-sweep.test.ts`.
