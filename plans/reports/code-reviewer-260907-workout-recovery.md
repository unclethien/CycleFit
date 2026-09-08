# Original-workout recovery review — 2026-09-07

Status: DONE_WITH_CONCERNS

Reviewed the recovery endpoint, signed approval, historical session validation and
materialization, queue recovery sheet, Today owner propagation and completed-workout
guard against the [accepted recovery contract](../260907-1605-ai-coach-and-plan-controls/phase-02-plan-controls.md).
This is a recovery checkpoint, not completion of the remaining plan controls.

## Findings

No unresolved blocking defect identified in the reviewed implementation.

Resolved medium-priority UI race: an approval initially disabled sheet buttons but
left Escape/backdrop/swipe dismissal available. Reopening could expose conflicting
retry/discard actions while the original request was still running. The controller
now propagates the existing sheet handle's lock through
[failed operations](../../src/features/workouts/failed-operations.tsx), locks it
while busy and unlocks in `finally`. The recovery request is also abort-bounded;
timeout retains the original queue and permits another explicit review. DOM tests
verify Escape/backdrop locking, post-failure dismissal and timeout recovery.

Re-preview now clears the previous selection immediately, before the asynchronous
queue reread. Its test verifies that the old Confirm action disappears immediately
and that a fresh candidate is not preselected.

Resolved backend label defect discovered by integration testing: the
[legacy insert triggers](../../drizzle/0008_preserve-null-day-and-legacy-writers.sql)
overwrote explicitly supplied historical labels with live labels. Independently
reviewed the correction: only successfully inserted recovery session/log IDs are
updated, within their creation transaction; snapshot-only columns do not activate
the triggers' `UPDATE OF` foreign-key paths. Existing history cannot be selected
by these predicates. An explicit completed/abandoned history preservation test was
added by the backend tester and is included in its pending full-suite run.

## Verified boundaries

- [The route](../../src/app/api/workouts/recovery/route.ts) authenticates, checks the
  original queue owner header, rate-limits, strictly validates the action envelope
  and returns non-cacheable results. Preview never calls the applying branch.
- [The service](../../src/server/services/workout-recovery.ts) only considers owned
  immutable snapshots that were active. Supplied revision/date constrain candidates;
  legacy missing provenance is not silently invented. Current cycle/day identity,
  retained planned/canonical references and shape are revalidated on confirmation.
- [The signed token](../../src/server/workouts/recovery-token.ts) binds owner,
  operation ID, session ID, canonical payload hash, original cycle/day, revision/date
  and snapshot hash. Tampering fails verification. Expiry relaxation is confined to
  an exact committed replay; a different historical selection cannot masquerade as
  the recorded recovery.
- Ledger claim, cycle lock and canonical row locks retain ordinary start ordering.
  Session tree creation and the original operation result share one transaction;
  rejection rolls back the claim. The active-session uniqueness constraint remains
  authoritative. No path auto-finishes another workout or mutates the current plan.
- [Historical validation](../../src/server/repositories/sessions.ts) checks saved
  exercise semantics against retained canonical identities and uses original
  prescriptions. Dependent set context resolves the original assisted target.
  Materialization preserves submitted session/exercise/set IDs and historical labels.
- [The UI](../../src/features/workouts/workout-recovery.tsx) requires explicit radio
  selection even for one candidate, rereads the original queue before confirmation,
  checks returned session identity, and only retries the original group. It neither
  discards nor rebuilds operations. Failed responses retain data and show inline
  feedback; 401/403 expose the original-account sign-in action.
- Completed recovered identity is carried by the snapshot, shown by Today and
  rejected by the local start helper before enqueue. The server's completed-session
  guard remains required for stale clients; local display is not authorization.

## Verification

Added [16 DOM tests](../../tests/dom/workout-recovery.test.tsx) and
[13 contract tests](../../tests/unit/workout-recovery-contract.test.ts). DOM tests
exercise the actual IndexedDB queue and Today-to-sheet flow with a controlled HTTP
boundary; they do not replace queue methods with mocks. Coverage includes single
selection, original owner headers, unchanged IDs/payload/order, group isolation,
401/403, network/token/result errors, changed or removed queued starts, in-flight
locking, timeout, refreshed selection, already-applied replay and completed-start
protection. Contract tests cover strict action envelopes, token bounds, legacy
omission and the optional completed marker.

- Fresh full unit/DOM suite: **133 files / 1,734 tests passed**.
- Subsequent affected-suite run after the latest selection-clear change:
  **7 files / 96 tests passed**, including all 29 new tests.
- Fresh full TypeScript check, focused ESLint and owned-test Prettier checks passed.
- Initial test failures were a success fixture missing newly required result fields,
  a realm-specific DOMException message assumption and an asynchronous stale-radio
  assertion. These were resolved without changing retention/approval expectations;
  the controller additionally strengthened immediate selection invalidation.
- Backend tester reports **34 focused recovery/drain tests passed**, followed by
  **236 tests in nine affected suites passed**. The full integration run remains
  pending. Its source tests cover original assisted targets,
  immutable metadata, exact replay, expired/tampered tokens, original queue drain,
  moved completion, active-session collision and concurrent confirmation.
- Controller reports fresh full lint/typecheck and webpack + Serwist production
  build passed after the last UI changes. Default Turbopack was not retested.

No coverage percentage, browser/phone exercise, deployment or default-build success
is claimed here. This reviewer started no server or database process.

## Remaining acceptance boundaries

Older immutable snapshots lack historical canonical metadata and deliberately stay
unrecoverable rather than being rewritten or interpreted through changed catalog
semantics. Missing/deleted/reparented identities, incompatible canonical semantics
and current completed cycles likewise remain unresolved. Current active and archived
cycles are the implemented eligible states. Preserve these limits visibly; the full
late-device recovery acceptance gate must be resolved before enabling plan controls.

The existing ledger records accepted operations, not historical rejection events.
Therefore server recovery establishes current eligibility and an exact approved
original envelope; it does **not** prove that a client previously received a failed
start response. The UI never converts a planned start to ad-hoc or rewrites its IDs.

Active plan apply/replacement and their UI remain pending within the accepted scope.
No new scope flag or fake control was introduced.
