# Read-only plan previews checkpoint

Date: 2026-09-07. Scope: partial [package 2](../260907-1605-ai-coach-and-plan-controls/phase-02-plan-controls.md).

## Outcome and boundary

The real authenticated preview endpoint computes reset eligibility and same-week
rest rotation without writing intent, schedules or approvals. Snapshot reads now
share one read-only repeatable-read view across revision, plan tree and related
workout data. Owning source and concurrency-test links replace the former
separate-read warning in [OFFLINE_SYNC](../../docs/OFFLINE_SYNC.md); the
[data model](../../docs/DATA_MODEL.md) distinguishes read-only preview access from
unavailable plan-change application.

Active apply, replacement approval, active-baseline recovery and UI are unfinished.
No current preview hash is an authorization token. The foundation is committed
as `aee063f` and `227abfd`; this checkpoint is uncommitted and not deployed.

## Evidence

- Controller: 1,705 unit/DOM tests passed. The 42 pure rotation cases are included
  in that total; they cover both weeks/positions, frequency bounds, identity/order,
  unavailable dates and consecutive runs across the week boundary.
- Full integration: 36 files / 619 tests passed; combined with unit/DOM, 2,324
  tests passed. The preview suite contains 44 cases. The post-serialization
  affected-suite rerun passed 94 tests with no PostgreSQL warnings. Focused
  counts are subsets, not additional tests.
- Independent [review](./code-reviewer-260907-plan-previews.md): no blocking defect
  in this checkpoint. Malformed route UUID expectation was aligned to 404. Its
  58-test focused unit run is a subset, not extra full-suite coverage.
- Follow-up source inspection: snapshot assembly and `getPrescriptions` now await
  each read sequentially on the same transaction handle. No changed data contract
  or weakened consistency found. This addresses the PostgreSQL client warning;
  the final 94-test rerun supplies post-change evidence.
- Controller: full lint/typecheck passed. A fresh
  `pnpm exec next build --webpack && pnpm exec serwist build` passed and includes
  the preview route. Serwist's update-notifier config-permission warning was
  nonfatal. The prior default Turbopack worker-bind `EPERM` was not retested;
  no successful default `pnpm build` is claimed.
- No e2e, browser, phone or live-model result is implied. Owned test/build
  processes ended; the user's existing development server was preserved.

## Full-plan sync and next work

Swept all four phase files. Phase 1 remains completed through its seven CLI-checked
criteria; phase 2 has partial implementation evidence, while phase 3 conversation
and phase 4 interface acceptance remain pending. Their existing carry-in notes still
apply; no later journey was completed by a read-only endpoint.

Live `ak plan check --help` confirms it checks every item in a phase, so it was not
used on unfinished phase 2. CLI-derived progress remains 1/4 phases, 7/42 criteria;
legacy Pending table/frontmatter labels are a known display limitation and were
not hand-edited. Partial evidence is recorded in phase 2 rather than falsely
marking the entire phase done.

Next: implement locked apply/replacement and explicit retained-data recovery,
preserving the first active baseline distinction. Replacement approval must bind
all relevant planning preferences (`effortScale`, `noveltyPreference`, onboarding
state included) or use the full planning-context fingerprint. This read-only
checkpoint does not reduce those accepted safety requirements. No new estimate
or completion-date promise is inferred from partial test progress.

Status: DONE_WITH_CONCERNS

Summary: Owning documentation and active-plan evidence updated for the verified
read-only checkpoint. Unit/DOM, integration, affected-suite, lint/typecheck and
webpack/Serwist build checks passed. Phase 2 remains incomplete; its remaining
application/recovery/UI work stays within the accepted scope.

Unresolved questions: none. Remaining work: complete the phase's application,
replacement, recovery and user-facing workflows, with their acceptance evidence.
