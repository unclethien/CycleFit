# Phase 3 Slice B — Offline Client Review

Scope: `f1d2b90~1..HEAD` (7 commits), reviewed directly, no sub-agent fan-out.

## Scope

- Files reviewed: `src/lib/offline/{uuid,db,queue,sync-status,sync-engine}.ts`,
  `src/lib/workouts/snapshot.ts`, `vitest.config.ts`, `package.json`,
  `docs/OFFLINE_SYNC.md`, `tests/dom/offline-{db,queue,sync-engine}.test.ts`,
  `tests/unit/{offline-sync-status,workout-snapshot-contract}.test.ts`,
  `tests/integration/offline-drain.test.ts`, `tests/fixtures/offline-operations.ts`.
  Read as authority (unchanged, not part of this diff): `src/lib/workouts/operations.ts`,
  `src/server/services/{workout-ops,workout-snapshot,previous-performance}.ts`,
  `src/server/repositories/{sessions,cycles,operations}.ts`,
  `src/app/api/workouts/{ops,snapshot}/route.ts`, `src/server/http/request.ts`.
- LOC analyzed: ~2,900 (source ~1,270, tests ~1,650).
- Commands run (all VERIFIED, output below each): `npx tsc --noEmit`,
  `npx eslint <changed files>`, `pnpm test`, `pnpm test:integration`,
  `pnpm format:check`, `pnpm build`.
- Updated plans: none. This is a review-only pass; nothing else in
  `plans/` was written or modified.

## Overall Assessment

The offline client matches its plan and doc closely. Every §6 status branch,
the FIFO/backoff/reauth/discard machinery, and the snapshot cache are all
exercised by tests that assert on real interleavings (dual "runtime" markSending,
mid-drain discard, coalesced concurrent `drain()`, real Postgres replay of a lost
reply) rather than on the happy path only. All commands green:

```
npx tsc --noEmit                 -> no output, exit 0
npx eslint <11 changed files>    -> no output, exit 0
pnpm test                        -> 25 files, 266 passed
pnpm test:integration            -> 18 files, 243 passed
pnpm format:check                -> "All matched files use Prettier code style!"
pnpm build                       -> next build + serwist build succeeded
```

Matches the stated baseline exactly (266/243). One real gap found (unhandled
rejections on fire-and-forget drains, §4 below) and one imprecise-but-safe
claim in the reclaim logic (§2 below). Neither loses or duplicates a workout;
the ledger's idempotency is what makes the second one safe by construction,
which is exactly what the doc says is supposed to be doing the safety work.

## Critical Issues

None found.

## High Priority Findings

### H1. `reclaimStuckSends` cannot distinguish "stranded by a crash" from "genuinely in flight in another live runtime" — INFERRED

`src/lib/offline/queue.ts:186-198` unconditionally flips every row with
`status: "sending"` back to `pending`, table-wide, at the start of every
`runOnce()` (`sync-engine.ts:349`). The code comment and
`docs/OFFLINE_SYNC.md` §6 refinements both justify this as: "when a drain
starts, nothing _this runtime_ sent is genuinely in flight, so every `sending`
row is a leftover" — but the reclaim is not scoped to this runtime's own rows;
it is scoped to the whole table.

Concrete interleaving: tab B calls `markSending(X)` and is awaiting
`postOperation(X)` (a real, slow network round trip). Before B's request
settles, tab A (a second window on the same IndexedDB) starts its own drain,
runs `reclaimStuckSends`, and flips `X` back to `pending` — even though B's
request for `X` is genuinely still on the wire, not stranded. A's `drainGroup`
then re-reads `X` as `pending` and sends it a second time, concurrently with
B's still-outstanding request.

This _is_ covered for the case where a second runtime marks something
`sending` **after** the local reclaim ran (`offline-sync-engine.test.ts:671`,
"halts a group rather than sending past an operation another runtime has in
flight" — VERIFIED, passes). It is not covered for a `sending` row that
already existed, genuinely in flight, at the moment the reclaim runs; no test
constructs that ordering.

Consequence, reasoned from the server side (`src/server/repositories/
operations.ts:30-47`, `src/server/services/workout-ops.ts:69-103`): the second
`INSERT ... ON CONFLICT DO NOTHING` blocks on the primary key until the first
transaction commits or aborts, then either finds nothing to claim (replay path)
or observes the committed row — so the two concurrent sends resolve to exactly
one applied write and one replay, never a double-apply, and never a state
where a later op in the group is sent before the earlier one's effect is
durable (the replay's `SELECT` happens after the block clears, under READ
COMMITTED, so it sees the committed result). Net effect is a redundant HTTP
request and, briefly, the same set logged as "saving" in two windows at once
— not a lost or duplicated workout.

I'm reporting this as a documentation/reasoning gap worth tightening (the
comment overclaims what the guard proves) rather than a data-safety bug,
because I could not construct an interleaving that survives the ledger's
transaction and still corrupts state. Verified: `src/lib/offline/
queue.ts:186-198`, `sync-engine.ts:348-349`, `src/server/repositories/
operations.ts:30-47`. Inferred: the specific dual-runtime timing itself is not
exercised by any test in this diff.

## Medium Priority Improvements

### M1. Every fire-and-forget `drain()`/`triggerDrain()` call has no error handler — VERIFIED

`grep -n "void this\.\(drain\|triggerDrain\)" src/lib/offline/sync-engine.ts`
finds six call sites: `start()`'s `onOnline`, `onVisibility`, and the initial
call (lines 182, 184, 190); `discard()` (270); `discardGroup()` (281); and the
armed backoff timer callback in `scheduleRetry()` (541). None has a `.catch`.
`drain()` returns `this.inFlight`, which is `runUntilQuiet()` — if anything
inside `runOnce()`/`drainGroup()` throws outside the one `try/catch` that
wraps `postOperation` (e.g. a Dexie call throwing because the connection was
closed, blocked by a version-change, or hit a quota error), that exception
propagates out of `runUntilQuiet` (the `finally` still clears `inFlight`, but
does not swallow the rejection) and becomes an **unhandled promise rejection**
at every one of those six call sites.

This is not speculative: the test file's own `afterEach`
(`offline-sync-engine.test.ts:104-121`) explicitly works around exactly this —
"a fire-and-forget drain started by `discard`/`start` would otherwise land on
a closed connection and surface as an unhandled rejection inside whichever
unlucky later test happened to be running" — and calls
`engine.drain().catch(() => undefined)` on every engine before closing its db.
Production code has no equivalent. Doesn't lose data (a stuck `sending` row
self-heals via `reclaimStuckSends` on the next successful drain), but an
unhandled rejection is a real production symptom: it fires `window`'s
`unhandledrejection` event, which most error-reporting integrations treat as a
crash report for something that is actually harmless and recoverable.

Fix is mechanical: `.catch(() => {})` (or route through `notify()`/a logged
warning) at each of the six sites, matching the discipline already applied to
`refreshSnapshot()`'s own internal try/catch at `sync-engine.ts:369-376`.

### M2. A 3xx from `postOperation` is misclassified as a network failure — VERIFIED (by reading), low real-world likelihood

`classifyFailure` (`sync-engine.ts:457-487`) only branches inside
`if (error instanceof HttpError)` for `401`/`403`, `>=500` or `408`/`429`, and
`>=400`. `fetchJson` (`src/lib/query/fetch-json.ts:19`) throws `HttpError` for
any `!response.ok`, which includes 3xx. A hypothetical 3xx response from
`/api/workouts/ops` falls through all three inner branches and reaches the
bottom fallthrough, which sets `this.networkFailed = true` and reports
"Offline" — even though the server answered. `POST /api/workouts/ops` does
not currently redirect (verified by reading `src/app/api/workouts/ops/
route.ts` — it only returns `apiError(...)` or `NextResponse.json(...)`, no
redirect), so this path is unreachable today. Flagging only because the
fallthrough silently reclassifies "the server said something I don't
recognize" as "no network" rather than as an explicit unknown-status case.

## Low Priority Suggestions

None beyond what's folded into M1/M2 above — no cosmetic findings met the
"concrete failure" bar for this pass.

## Positive Observations

- **Item 3 (microtask claim in `runUntilQuiet`) is TRUE and load-bearing.**
  Verified by ECMAScript `try/finally` semantics: `return outcome` inside the
  `try` block triggers the `finally` clause before the function's promise
  actually settles, and there is no `await` between the loop's final
  `while (this.rerunRequested)` check (false) and the `finally`'s
  `this.inFlight = null`. Since nothing else can run on the single JS thread
  between two statements with no intervening await/microtask boundary, a
  `drain()` call cannot observe a state where `rerunRequested` was already
  checked-false but `inFlight` is still set — closing exactly the gap the
  comment (`sync-engine.ts:315-326`) says it closes. This is correct and is
  what makes `drain()`'s reentrancy guard actually sound.
- **§6 status-branch coverage is complete and tested against both a scripted
  fake server and a real Route Handler over real Postgres**
  (`offline-drain.test.ts`), including the one scenario that matters most —
  a reply lost after the server committed — asserting exactly one ledger row
  and exactly one new `set_logs` row after a forced resend.
- **The snapshot schema is faithful to the server's shape, field by field.**
  Traced every field of `workoutSnapshotSchema` (`src/lib/workouts/
snapshot.ts`) against `WorkoutSnapshot`/`SnapshotActiveSession`/
  `SnapshotTodayPlan`/`PreviousPerformance` and the underlying repository row
  types (`src/server/repositories/{sessions,cycles}.ts`,
  `src/server/services/{workout-snapshot,previous-performance}.ts`) — every
  field present on one side is present on the other, with matching
  nullability and matching numeric-as-string handling. This is additionally
  compiler-pinned via `tests/unit/workout-snapshot-contract.test.ts`'s
  bidirectional `Extends<A,B>` check, which is a good pattern: a field added
  to either side without updating the other fails `tsc`, not just a runtime
  assertion.
- `writeSnapshot` is a genuine atomic Dexie transaction over all three keys
  (`db.ts:138-147`) — a torn snapshot (plan from after a substitution beside a
  session from before it) cannot reach disk, and `readSnapshot` degrades to
  `null` rather than throwing when any key is missing or fails validation,
  which is the right failure mode for the one screen that has to render with
  no network.
- `vitest.config.ts`'s widened `dom` project `include` was checked against
  the actual directory contents (`ls tests/dom/`) — the only `.test.ts` (not
  `.tsx`) files under `tests/dom/` are the three new offline suites, so no
  pre-existing test's environment silently changed.
- Traced the full import graph of `src/lib/offline/*` and
  `src/lib/workouts/snapshot.ts` (through `@/lib/query/{client,fetch-json}`
  and `@/lib/workouts/operations`) — no `server-only`, no Drizzle, confirmed
  by `pnpm build` succeeding and by direct inspection. Nothing in the app
  currently imports these modules yet (grep across `src/app`, `src/components`
  came back empty), which matches the plan's stated non-goal ("Library only.
  No React hooks, no logger UI, no Today wiring.") — so browser-bundle safety
  here is a property of the code as written, not yet exercised by an actual
  page bundle.
- No `any`, no plan/phase/finding identifiers in code comments, test names,
  or the 7 commit messages in scope (checked by grep).
- All 10 of the plan's acceptance criteria have a corresponding passing test;
  the three documented deviations from a literal §6/§2 reading
  (`queueGroup` vs `sessionId`, reclaim-on-drain-start, 408/429 retryable) are
  each recorded in `docs/OFFLINE_SYNC.md`'s "Three refinements" subsection,
  matching the rule that a deliberate departure gets written down rather than
  silently shipped.

## Recommended Actions

1. Add `.catch` (or equivalent) to the six fire-and-forget `drain()`/
   `triggerDrain()` call sites in `sync-engine.ts` (M1) — mechanical, low
   risk, closes a real production gap the test suite already had to work
   around.
2. Consider whether `classifyFailure`'s fallthrough should explicitly branch
   on "an `HttpError` status this code doesn't recognize" versus "no status
   at all (network error)" (M2) — currently unreachable given today's route
   handler, so this is optional hardening, not urgent.
3. Optional: tighten the comment/doc language around `reclaimStuckSends` (H1)
   to say what it actually guarantees ("safe by construction because of the
   ledger, not because nothing else could be sending") rather than implying
   the reclaim itself is scoped to this runtime. No code change required —
   the current behavior is safe, just for a different reason than stated.

## Metrics

- Type Coverage: `npx tsc --noEmit` clean, 0 errors.
- Test Coverage: 266 unit+dom / 243 integration, all passing; matches stated
  baseline exactly. All 10 plan acceptance criteria mapped to a passing test.
- Linting Issues: 0 (eslint clean on all 11 changed/new source+test files).

## Unresolved Questions

- None. H1 and M2 are reported as findings with their own reasoning rather
  than open questions; M1 has a mechanical fix.
