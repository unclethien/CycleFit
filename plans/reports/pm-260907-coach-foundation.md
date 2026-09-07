# Coach foundation closeout

Date: 2026-09-07. Active plan: [AI coach and plan controls](../260907-1605-ai-coach-and-plan-controls/plan.md).

## Delivered boundary

Package 1 implementation covers saved coach preferences, owned private conversation
storage, versioned plan-request intent, immutable cycle history and original
snapshot/queued-start/session provenance. It does not expose conversation or plan
controls, call a coach model, apply a requested plan change or resolve a late-device
start. Profile controls disclose upcoming AI chat.

The full phase sweep found no completed later-package acceptance journey. Package 2
now explicitly requires consistent snapshot metadata/tree reads and admission based
on the first active-plan baseline, not `revision > 0`; pre-activation edits already
advance the counter. Packages 3–4 record the delivered storage/settings work as
carry-in while preserving their unimplemented runtime and interface scope.

## Verification and local operations

Controller-reported evidence:

- Verified readable development/test dump listings in
  `/private/tmp/cyclefit-coach-backup-e9u3R7` (approximately 63 MB/127 KB).
  `pg_restore --list` passed; no full restore rehearsal is claimed.
- Additive migrations `0015` and `0016` applied to local development/test databases.
  No production migration, deployment or restore.
- Unit/DOM: 1,663 passed. Focused provenance integration: 85 passed. Coach
  persistence integration: 29 passed. Lint and typecheck passed.
- Full integration: **572 passed across 34 files**, confirmed by the
  [tester report](./tester-260907-1649-coach-storage.md). Focused counts above are
  subsets of these full totals. Package 1's functional checklist is complete.
- Default `pnpm build`: failed because the Turbopack CSS worker could not bind
  a port (`EPERM`), including the escalated attempt.
- Fallback `pnpm exec next build --webpack && pnpm exec serwist build`: passed;
  89 precache URLs. Default-build success, browser/PWA journeys and device testing
  are not implied by this fallback.

The [independent foundation review](./code-reviewer-260907-coach-foundation.md)
found no blocking defect in contracts/storage/revisions/provenance; it excluded
preferences authored by the same reviewer. The separate
[preference review](./debugger-260907-preference-compatibility.md) passed without
findings; the controller confirmed integrated lint/typecheck and schema alignment.
Later source inspection confirms
the message reader now expires overdue pending turns and bounds recent history;
the earlier persistence expiry concern is resolved without claiming upstream
model cancellation.

## Documentation and estimates

Updated [data model](../../docs/DATA_MODEL.md) and
[offline contract](../../docs/OFFLINE_SYNC.md) with preference omission semantics,
private-message retention/no analytics or training use, revision history, nullable
original provenance and retained conflict boundaries. Private thread deletion
removes message content/optional links but retains the separate minimal applied
plan audit; account deletion removes owner data. No new chat/control endpoints
are described as available.

Remaining work is provisionally **8–13 engineering days**: controls/recovery 3–4,
conversation/permissions 4–6, interface/acceptance 1–3. The 2026-10-15 dogfood target
is unchanged. This is a scope estimate, not an observed productivity forecast.
Recovery, consistent reads, numeric-edit permissions and bounded transport remain
the main uncertainties. Reassess after package 2's recovery acceptance gate.

Status: DONE_WITH_CONCERNS

Summary: Docs and all four phase records reconciled; package 1's seven validation
criteria were checked through `ak plan check` after full-suite/review confirmation.
No later acceptance journey is complete. The default Turbopack build remains an
environment limitation; the webpack/Serwist fallback passed.

Plan-tool gap: `ak plan parse` derives 1/4 phases done and 7/42 phase criteria
complete. The CLI check operation only rewrites checkbox state, leaving the old
Markdown table and phase frontmatter saying Pending. Those text fields were not
manually changed because the implementation workflow requires CLI-only status
edits. Index mutation first hit the sandbox boundary, then escalated phase-close
attempts returned plan-not-found for the IDs accepted by files-first discovery.
A final `ak plan reindex --apply` succeeded and revealed the actual store ID
`CycleFit/260907-2120`; it synchronized the index from canonical files without
rewriting the legacy labels. Overall plan status remains in-progress; package 2
is the next work. This legacy-display discrepancy is not an implementation blocker.

Unresolved questions: none. Remaining product evidence belongs to packages 2–4,
including retained-data recovery, consistent snapshot reads, conversation transport
and desktop/device acceptance.
