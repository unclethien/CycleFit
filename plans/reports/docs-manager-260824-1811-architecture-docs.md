# Report: PWA/Offline/Frontend-Data architecture docs

Task: write docs/OFFLINE_SYNC.md, docs/PWA.md, docs/FRONTEND_DATA_ARCHITECTURE.md.
No commit/push performed (per instruction).

## Authority surfaces

- Created: `docs/OFFLINE_SYNC.md` (239 lines)
- Created: `docs/PWA.md` (191 lines)
- Created: `docs/FRONTEND_DATA_ARCHITECTURE.md` (194 lines)

All ≤ 800 lines. All reference (never restate wholesale) PRODUCT_SPEC.md,
DATA_MODEL.md, ARCHITECTURE.md, and cite
`plans/reports/researcher-260824-1805-pwa-offline.md` inline as "[research]"
for every verified library/platform claim (Serwist vs dead next-pwa, Dexie vs
idb, TanStack persistence insufficiency + setMutationDefaults gotcha,
uuidv7() via `uuid` package, iOS eviction/Wake Lock/Push/Background-Sync
behavior, timestamp-recompute timer pattern).

## Key claims and evidence class

- Current decisions (design, not yet built — greenfield repo, no `src/`
  exists yet): Dexie schema shape, drain algorithm, idempotent Route Handler
  contract, sync status state machine, Serwist precache revisioning, query-key
  factory shape, optimistic-update scope, table server-ops pattern. These
  mirror the declarative present-tense style already used in ARCHITECTURE.md/
  DATA_MODEL.md for the same not-yet-implemented system.
- Verified/cited evidence: all library choices and platform behavior claims
  trace to the researcher report; enums/table shapes trace to DATA_MODEL.md
  (`client_operations`, `set_logs`, etc.); mechanism choices (Route Handlers
  over Server Actions, TanStack Query read-only) trace to ARCHITECTURE.md.
- No invented APIs beyond what the research report or existing docs
  established (Dexie `.version().stores()`, `uuidv7()` from `uuid`, Serwist
  `withSerwist`/`fallbacks`, Drizzle `onConflictDoNothing` pattern matching
  DATA_MODEL.md's stated `ON CONFLICT DO NOTHING` ledger semantics).

## Validation run

- `wc -l` confirms all three files under the 800-line cap.
- Cross-read against all four source docs for contradiction — none found;
  each doc explicitly defers naming/versioning/deployment details already
  owned by ARCHITECTURE.md/DATA_MODEL.md rather than duplicating them.
- Secret scan (`grep -i` for api key/secret/password/token/private-key
  patterns) — none found.
- `git status --short docs/` confirms files are untracked only; no commit or
  push executed.

## Docs impact

Three new authority surfaces filling gaps referenced-but-not-yet-written by
PRODUCT_SPEC.md §14 ("Details: docs/OFFLINE_SYNC.md") and ARCHITECTURE.md
("see OFFLINE_SYNC.md" / PWA service-worker mention). No existing docs edited.

## Unresolved questions

- None blocking. Minor forward-reference: AI_ARCHITECTURE.md,
  TRUENAS_DEPLOYMENT.md, BACKUP_RESTORE.md, DATA_SOURCES.md, docs/DECISIONS/
  are referenced by PRODUCT_SPEC.md/ARCHITECTURE.md/DATA_MODEL.md but don't
  exist yet in `docs/` (pre-existing gap, not introduced by this task — not
  referenced by the three new docs either).

Status: DONE
Summary: Wrote docs/OFFLINE_SYNC.md, docs/PWA.md, docs/FRONTEND_DATA_ARCHITECTURE.md — all under 800 lines, consistent with PRODUCT_SPEC/DATA_MODEL/ARCHITECTURE, every library/platform claim cited to the researcher report, include test-coverage lists, no secrets, nothing committed.
