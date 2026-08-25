# Phase 3 Slice B — the offline client

Plan of record for the Dexie schema, the durable operation queue and the sync
engine. Successor to `cook-260825-1320-phase-03-slice-a-plan.md`, whose backend
this drains into.

Authority: `docs/OFFLINE_SYNC.md` §2-§9, §11, §12, read against
`docs/FRONTEND_DATA_ARCHITECTURE.md` §1, §4, §6 and the phase file's step 3.

## Outcome

`src/lib/offline/` exists and is proven: a workout mutation is durable on the
phone before any network call, drains FIFO per group into the real
`POST /api/workouts/ops`, branches correctly on 401 / other-4xx / 5xx / network
error, backs off, offers the Discard escape hatch, and reports the five sync
states §8 names.

Library only. No React hooks, no logger UI, no Today wiring.

## Non-goals

- Any UI. The logger, the Today badge and the reauth prompt are Slice D.
- The `/workout/[sessionId]` precache decision (handoff risk 3) — Slice D.
- Conflict resolution beyond last-write-wins per operation. Single user.
- A generalized sync framework. This is the phase's named biggest risk
  ("offline machinery scope creep"); the boundary is active-workout operations
  and nothing else.

## Acceptance criteria

The client-side half of §12's list, each an executable test:

1. Enqueue resolves locally with `fetch` mocked to hang forever.
2. Operations inserted out of promise-resolution order drain in `seq` order; a
   simulated backwards clock jump does not reorder them.
3. A 401 leaves every operation `pending`, sets reauth-required, marks nothing
   `failed`, and drains after a simulated re-login.
4. A non-retryable 4xx parks that operation `failed` and stops that group; a
   different group still drains.
5. A 5xx or network error leaves the operation `pending`, increments `attempts`,
   and the next trigger resends the same `opId`.
6. Discarding a failed operation returns its payload, removes it, and unblocks
   the operations behind it.
7. The status derivation table over representative queue states.
8. A queue survives a new Dexie connection to the same database and drains.
9. A v1 database's rows survive an upgrade to a v2 schema.
10. A real queue drains into the real Route Handler over real Postgres, and the
    ledger holds exactly one row per operation.

## Files

**Create**

| File                                           | Contents                                                                                      |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `src/lib/offline/uuid.ts`                      | `newOperationId()` — uuidv7, one seam so tests can order ids deterministically                |
| `src/lib/offline/db.ts`                        | Dexie subclass, `PendingOp`/`SnapshotRow` types, `version(1).stores(...)`, snapshot accessors |
| `src/lib/offline/queue.ts`                     | enqueue (write-local-first), status transitions, FIFO reads, counts, Discard                  |
| `src/lib/offline/sync-status.ts`               | the §8 state machine as a pure derivation                                                     |
| `src/lib/offline/sync-engine.ts`               | the §6 drain, §5 triggers, backoff, reauth state, snapshot refresh                            |
| `src/lib/workouts/snapshot.ts`                 | browser-safe Zod contract for `GET /api/workouts/snapshot`                                    |
| `tests/dom/offline-db.test.ts`                 | schema, reload survival, v1→v2 upgrade, snapshot accessors                                    |
| `tests/dom/offline-queue.test.ts`              | enqueue-before-network, FIFO, clock jump, Discard, counts                                     |
| `tests/dom/offline-sync-engine.test.ts`        | every drain branch, backoff, triggers, reauth, coalescing                                     |
| `tests/unit/offline-sync-status.test.ts`       | the derivation table                                                                          |
| `tests/unit/workout-snapshot-contract.test.ts` | the client schema pinned against the server's `WorkoutSnapshot`                               |
| `tests/integration/offline-drain.test.ts`      | a real queue draining into the real handler                                                   |

**Modify**

| File                   | Change                                                                       |
| ---------------------- | ---------------------------------------------------------------------------- |
| `package.json`         | `dexie@4.4.5`, `fake-indexeddb@6.2.5` (dev), both pinned exactly             |
| `vitest.config.ts`     | the `dom` project also collects `*.test.ts` — browser-environment, not React |
| `docs/OFFLINE_SYNC.md` | record the three deviations below                                            |

## Design

### Storage (§2)

```
pendingOps: "++seq, &opId, createdAt, status, queueGroup"
snapshot:   "key"
```

`++seq` is the drain sort key, immune to a device-clock jump. `opId` is the
idempotency identity sent to the server and never used for ordering.

`db.ts` exports a `createOfflineDb(name)` factory beside the lazy singleton, so
a test can hold an isolated database and can reopen one by name — which is what
makes "survives a reload" and "survives an upgrade" testable at all.

### Deviations from a literal reading of the doc

Each follows the precedent §7 already set: fix the code, then say so in the doc.

| Deviation                                                      | Why                                                                                                                                                                                                                             |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The FIFO index is `queueGroup`, not `sessionId`                | `checkin` is not session-scoped. IndexedDB does not index `undefined`, so a check-in would be invisible to `where('sessionId')` and would silently never drain. Check-ins share one group, preserving their same-day order.     |
| A `sending` operation is reclaimed to `pending` at drain start | That status is persisted; §6's "skip" would park a crash-interrupted set of logged work forever. One in-memory guard coalesces drains, so nothing is truly in flight at drain start, and re-sending is what the ledger absorbs. |
| 408 and 429 are retryable, not permanent                       | Handoff risk 2, owned by this slice. §6 maps every 4xx to permanent failure, so a rate limit added later would park real workout data as `failed`. Both statuses mean "try again" by definition.                                |

### Enqueue (§4)

`enqueueOperation(db, {operation, queueGroup})` parses the operation through
`workoutOperationSchema` before writing, then awaits the Dexie put before
returning. Parsing first because an invalid payload that reaches disk becomes a
400 on drain, which §6 parks permanently — a malformed operation has to fail
while the user is still looking at it. The parsed (unknown-keys-stripped) object
is what is stored, so the drain posts exactly what was validated.

`entityId` is kind-dependent and is _not_ the group key, so the caller supplies
the group: the session id for session-scoped operations, a constant for the
check-in stream.

### Drain (§6)

Injected dependencies — `post`, `now`, `isOnline` — so the engine is testable
and the integration test can point `post` at the real Route Handler. The default
`post` is `fetchJson` against `/api/workouts/ops`, whose `HttpError` already
carries the status the branches need.

Per group, oldest `seq` first, stopping that group on the first failure:

- 2xx → delete the operation, continue.
- 401/403 → leave `pending`, set reauth-required, stop **everything** (auth is
  global, not per group).
- 408/429/5xx/network → leave `pending`, `attempts++`, record the error, arm
  backoff, stop this group.
- any other 4xx → `failed` with the error, stop this group.
- an already-`failed` operation at the head stops the group without a request.

Groups are independent: a parked operation in one session does not block
another. §6's stop-on-failure is about ordering within a session, where a later
`edit_set` can depend on an earlier `complete_set`.

Backoff is `min(1000 * 2^(attempts-1), 30_000)` per group, in memory only, and
a trigger event or an explicit retry cancels the timer, resets the counters and
drains at once — §5 and §6 as written. One in-flight guard coalesces concurrent
triggers into a single drain.

### Snapshot

§6's "merge server-returned result into snapshot" is satisfied by refreshing the
snapshot wholesale from the server once a group has fully drained, rather than by
a per-kind merge. The result detail carries only ids the client itself minted, so
a merge would reconstruct what the client already knows while risking a torn
state; the server is authoritative and §2 says the snapshot is overwritten
wholesale anyway.

`src/lib/workouts/snapshot.ts` gives the response a browser-safe Zod schema, so
nothing unvalidated is persisted into the one cache an offline cold start
renders. A unit test pins it against the server's `WorkoutSnapshot` type, the
same way the operation enums are pinned against the Postgres enums.

### Sync status (§8)

A pure derivation over the queue rows, in precedence order: any `failed` →
Sync Failed; any `sending` → Saving; non-empty and unreachable → Offline;
non-empty → Pending Sync; empty → Saved. "Unreachable" folds both signals §8
names, `navigator.onLine` and a network-failed last attempt, because the doc
treats them as one condition and iOS Safari makes neither trustworthy alone.

### Discard (§11)

`discardOperation` returns the removed row and `discardQueueGroup` returns all
of them, which is how "its payload is shown to the user and copyable first —
nothing silently lost" is satisfied without this layer knowing anything about
UI. Both reset the group's backoff so the operations behind drain immediately.

## Verification plan

- `pnpm verify` green at every commit; `pnpm test:integration` for the drain
  test; `pnpm test:e2e` unchanged (no UI in this slice).
- Mutation proofs for each new guard, with the edit confirmed applied by grep
  count _before_ the result is believed — handoff risk 8.
- Review gate: `tester` and `code-reviewer`, each told to work directly and not
  fan out (handoff risk 7). Tree fingerprinted before and after. `pnpm format`
  before the gate afterwards (handoff risk 9).

## Risks

| Risk                                                                       | Response                                                                                                                                     |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Scope creep into a general sync framework — the phase's biggest named risk | The non-goals above are the boundary. Signal: sync-engine work exceeding a week. Response: online-first with a local draft and manual retry. |
| Backoff resetting on every trigger lets a flapping phone re-drain often    | Doc-mandated (§6) and bounded by the in-flight guard; single user on own hardware. Noted, not changed.                                       |
| `fake-indexeddb` is not Safari                                             | It proves the queue's logic, not WebKit's storage. The iOS eviction question stays where the phase file put it: dogfooding.                  |
