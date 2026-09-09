# Inspiration inbox — storage, media store, private serving (A1)

Wave A, agent A1. Storage layer only: no service, no route besides `/media`, no
model call.

## What was built

### Schema — `src/server/db/schema/inspirations.ts` (new), `schema/index.ts` (export added)

Four tables, four enums, exactly the DATA_MODEL shape plus the revision pass's
additive columns.

- `inspirations`: `user_id` cascade, `status` enum default `pending`,
  `source_url`, `title`, `notes`, `failure_reason` text (`$type` =
  `InspirationFailureReason`), `resolver` text nullable (`$type` =
  `InspirationResolver`), `needs_upload` bool default false, `created_at`,
  `updated_at`; index `inspirations_user_created_at_idx (user_id, created_at desc)`.
- `inspiration_media`: unique `inspiration_id` (cascade), `kind`,
  `storage_path`, `mime`, `size_bytes`, `duration_seconds`, `width`, `height`,
  `source`, `created_at`.
- `inspiration_segments`: `inspiration_media_id` cascade, `start_seconds` /
  `end_seconds` `numeric(7,2)`, `ai_run_id` set null; index on the media id.
  No `created_at` — the doc does not list one.
- `exercise_candidates`: `inspiration_id` cascade, `segment_id` set null,
  `ai_run_id` **nullable** set null, `proposed_name`, `movement_pattern_raw`,
  the four jsonb string arrays (not null, default `[]`), `suggested_rep_min/max`,
  `confidence numeric(3,2)`, `normalized` / `match_results` jsonb nullable,
  `status` enum default `pending_review`, `resolved_exercise_id` set null,
  `position` int, `decided_at`, `created_at`; indexes on
  `(inspiration_id, position)`, `resolved_exercise_id`, `ai_run_id`.

Enums are built from the contract's tuples (`INSPIRATION_STATUSES`,
`CANDIDATE_STATUSES`, `INSPIRATION_MEDIA_KINDS`), following the `reviews.ts`
precedent, so the DB values and the client's parse cannot drift.
`inspiration_media_source` is declared locally — the contract has no tuple for
it.

### Migration — `drizzle/0018_inspiration-inbox.sql`, `drizzle/meta/0018_snapshot.json`, `_journal.json`

Generated with `pnpm db:generate` (emitted `0018_complete_preak.sql`), renamed
to `0018_inspiration-inbox.sql`, journal tag updated to
`"0018_inspiration-inbox"`. The snapshot file name is index-based and carries no
tag, so nothing else needed renaming. The diff contains only the four inspiration
tables, their enums, FKs and indexes — no incidental DDL.

**Not applied anywhere.** No `pnpm db:migrate`, no psql. The controller applies
it after the dump.

### Repository — `src/server/repositories/inspirations.ts` (new)

Every function `plan.md` §"Repository" names:
`createInspiration`, `attachMedia`, `setInspirationStatus`, `claimNextPending`,
`insertCandidates`, `insertSegments`, `updateCandidateMatching`,
`decideCandidate`, `rollUpInspirationStatus`, `listInspirations`,
`findInspiration`, `findInspirationOwner`, `deleteInspiration`, `findCandidate`,
`listApprovedInspirationExercises`.

Notes for the agents that code against it:

- `claimNextPending(userId, now)` is one statement:
  `UPDATE inspirations SET status='processing', updated_at=$now WHERE id = (SELECT … FOR UPDATE SKIP LOCKED) RETURNING …`
  — plan.md's shape (`WHERE id = (SELECT …)`) rather than `UPDATE … FROM`. It
  claims a `pending` row that has media and is not `needs_upload`, or reclaims a
  `processing` row whose `updated_at` is older than `PROCESSING_RECLAIM_MINUTES`
  (exported, 10). Returns `InspirationRecord | null`; media is not in the
  `RETURNING`, so read it with `findInspiration`.
- `listApprovedInspirationExercises(userId, tx = db)` is **one** drizzle query
  with two `NOT EXISTS` clauses: "no later approval of this exercise" (newest
  approval wins, id breaks a tie) and "no `planned_exercises` row in a cycle of
  this user with `starts_on >= decided_at::date`". Also requires
  `exercises.active`. Written with the query builder rather than raw SQL on
  purpose: `TransactionRunner` does not expose `execute`, so a raw statement
  would have forced C1's `cycle-review.ts` (whose tx is typed
  `TransactionRunner`) to widen its own signature.
- `attachMedia` is delete-then-insert, so replacing the file cascades the old
  segments away; candidates keep `segment_id = null`.
- `setInspirationStatus` always writes `failure_reason` (null when not given),
  so an entry leaving `failed` stops explaining a failure it recovered from.
- **One function beyond the plan's list**: `clearNeedsUpload(tx, id)`. The
  service step "clears `needs_upload`" had no repository call to do it and C1
  does not own this file.
- `rollUpInspirationStatus` returns the new status. Zero candidates →
  `needs_review`.
- Every jsonb read goes through `matchResultsSchema` / `normalizedCandidateSchema`
  `safeParse` and yields `null` on failure, never a throw. The raw string arrays
  are filtered to strings rather than parsed-or-nulled (display copy).
- Types: status/candidate-status/resolver/failure-reason/media-kind are imported
  from the contract, not re-declared. The detail type is
  `InspirationWithCandidates` (not `InspirationDetail`) so it does not collide
  with the contract's wire type of that name in a file importing both.

### Media store — `src/server/media/store.ts` (new)

`writeInspirationMedia({ root, inspirationId, bytes, mime })` →
`{ storagePath, sizeBytes, sha256 }`. Path
`inspirations/<inspirationId>/<sha256[0..16]>.<ext>`, extension from
`INSPIRATION_MIME_TYPES`, directory created, write to `<name>.tmp` then
`rename` (temp removed if the rename fails). `storagePath` is joined with `/`
because it is stored in the DB and served as a URL tail.
`removeInspirationMedia({ root, inspirationId })` removes the whole directory
(`force`, so a fileless entry is not an error). Refusals throw
`MediaStoreError` with `reason: "unsupported_type" | "bad_path"`.

### Serving — `src/server/media/serve.ts`, `src/app/media/[...path]/route.ts`, `src/app/sw.ts`

- `CONTENT_TYPES` gains `.mov` → `video/quicktime` and `.webm` → `video/webm`.
- New export `resolveMediaDirectory(root, segments)`: the segment-safety and
  containment half of `resolveMediaPath`, without the extension check, because
  the store creates and `rm -r`s a directory. `resolveMediaPath` now delegates
  to it and adds the content-type check — no rule duplicated.
- The route treats a first segment of `inspirations` as private: the second
  segment is shape-checked with `z.uuid()` (a non-uuid would raise a driver
  error where a 404 belongs), the owner is resolved with `findInspirationOwner`,
  and anything but the session user answers 404. Header
  `Cache-Control: private, max-age=86400` for private paths, unchanged
  `public, max-age=31536000, immutable` for everything else. `nosniff` on both.
- `sw.ts`: `PRIVATE_MEDIA_PREFIX = "/media/inspirations/"` with a `NetworkOnly`
  route ahead of both the `cyclefit-media` cache-first route and
  `...defaultCache` (which has its own opinion about images and video), and the
  media matcher additionally excludes the prefix so a reordering cannot start
  caching private uploads.

### Tests

- `tests/unit/media-store.test.ts` (new): hash naming and reported digest/size,
  extension per mime (all seven), idempotent retry, no `.tmp` left behind, a
  stale `.tmp` from a crashed write overwritten, unsupported mime refused with
  nothing written, four traversing ids refused, directory removal including
  orphaned files, removal of a fileless entry, traversing id refused on delete.
- `tests/unit/media-path-confinement.test.ts`: `.mov`/`.webm` content types,
  a private `.mov` path resolved, and a `resolveMediaDirectory` block (inside
  the root, same segment rules, no extension demanded).
- `tests/unit/service-worker-routes.test.ts`: private uploads excluded from
  every cache (constant present, `NetworkOnly`, ahead of the media route and
  `defaultCache`) and the matcher-level exclusion.
- `tests/integration/inspiration-repository.test.ts` (new, **not run**):
  create → attach → claim; no-media entry not claimable; second claim null;
  `needs_upload` skipped until cleared; reclaim at 9 vs 11 minutes; oldest
  first and never another user's; candidates in position order with segment and
  matching; unparseable jsonb read as null; the three roll-up rules;
  failure-reason cleared; list ordering and counts; owner scoping for
  `findInspiration`/`findCandidate`/`deleteInspiration`; `findInspirationOwner`;
  and five `listApprovedInspirationExercises` cases including "planned after
  approval excludes", "planned before approval does not", another user's cycle
  ignored, and newest-approval-wins.

## Commands run

| Command                               | Result                                                      |
| ------------------------------------- | ----------------------------------------------------------- |
| `pnpm db:generate`                    | migration emitted, then renamed to `0018_inspiration-inbox` |
| `pnpm typecheck`                      | clean                                                       |
| `pnpm lint`                           | clean                                                       |
| `pnpm vitest run --project unit`      | 104 files, 1675 tests passed                                |
| `pnpm prettier --check <owned files>` | clean (after `--write` on the same list)                    |

Not run, by instruction: `db:migrate`, the integration project, the app build,
Playwright, `pnpm verify`. The user's `next dev` on port 3000 was left alone.

## Files touched (all within A1 ownership)

New: `src/server/db/schema/inspirations.ts`,
`src/server/repositories/inspirations.ts`, `src/server/media/store.ts`,
`drizzle/0018_inspiration-inbox.sql`, `drizzle/meta/0018_snapshot.json`,
`tests/unit/media-store.test.ts`,
`tests/integration/inspiration-repository.test.ts`.

Modified: `src/server/db/schema/index.ts` (one export line),
`src/server/media/serve.ts`, `src/app/media/[...path]/route.ts`,
`src/app/sw.ts`, `drizzle/meta/_journal.json` (tag),
`tests/unit/media-path-confinement.test.ts`,
`tests/unit/service-worker-routes.test.ts`.

## Unresolved / for the controller

1. **No unresolved imports.** `src/lib/inspiration/contract.ts` landed while I
   worked; every name I import exists (`matchResultsSchema`,
   `normalizedCandidateSchema`, `INSPIRATION_STATUSES`, `CANDIDATE_STATUSES`,
   `INSPIRATION_MEDIA_KINDS`, `INSPIRATION_MIME_TYPES`, `MatchResults`,
   `NormalizedCandidate`, and the four status/resolver/failure-reason types).
2. **AGENTS.md route-handler guide could not be read.** The scout hook blocks
   every path containing `node_modules` for both Read and Bash, so
   `next/dist/docs/` was unreachable. The media route change is confined to
   ownership checks and one header; the existing handler shape
   (`params: Promise<{ path: string[] }>`, `export const dynamic`) is untouched.
3. **`clearNeedsUpload` is an addition to the repository API** (see above). C1
   should use it in `uploadInspirationMedia`.
4. **`listApprovedInspirationExercises` filters on `exercises.active`** — not
   stated in plan.md; a retired exercise is not offered. Flagging in case B2/C1
   assumed otherwise.
5. The migration is unapplied, so the integration file has never executed. Two
   things in it are worth watching on the controller's first run: the claim
   statement's `$1::timestamptz - '10 minutes'::interval` parameter casts, and
   the `starts_on >= decided_at::date` comparison (session-timezone dependent
   by design, per plan.md).

```
Status: DONE
Summary: Four inspiration tables with their unapplied 0018 migration, the full repository (single-statement claim with SKIP LOCKED and single-query approved-exercise offer), the hash-named temp-then-rename media store, and private ownership-checked media serving excluded from the service-worker cache. Typecheck, lint, prettier and the unit project are green; the integration file is written and deliberately unrun.
Concerns/Blockers: One repository function beyond plan.md's list (`clearNeedsUpload`) and an `exercises.active` filter in `listApprovedInspirationExercises`; the Next route-handler doc under node_modules is unreadable behind the scout hook.
```
