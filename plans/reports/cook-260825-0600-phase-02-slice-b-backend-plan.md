# Cook plan — Phase 2 Slice B, backend half

Created 2026-08-25 06:00 America/Chicago. Executes steps 1-3 and the backend
part of step 9 from
`plans/260824-1805-cyclefit-whole-app-implementation/phase-02-excel-import-and-exercise-knowledge-base.md`.
Source contract: `plans/handoffs/phase-02-slice-b-20260825-0557.md`.

## Contract

**Outcome.** The exercise library's server half: three repositories, a search
service, two Route Handlers, and the tests that prove filters, sorting and
pagination reach real SQL rather than being applied client-side.

**Constraints.**

- `docs/FRONTEND_DATA_ARCHITECTURE.md` §5 — table state drives the query key,
  which drives the Route Handler, which drives a real `LIMIT`/`OFFSET`/
  `ORDER BY`/`WHERE`. Loading the catalog to filter in memory is forbidden.
- Schema is complete for this work; no migration.
- Strict TS, no `any`; `unknown` + Zod at the boundary; DB code `server-only`.
- Routes stay thin: parse → authz → service → response.
- Semantic search sits behind an `ENABLE_EMBEDDINGS` capability check and
  reports unavailable rather than throwing (user decision, below).

**Non-goals this gate.** Library table UI, detail page, custom-exercise form,
`@tanstack/react-table`, `react-hook-form`, e2e browse+filter. Those are the
second half, after the review gate.

**Acceptance criteria.**

1. `GET /api/exercises` returns `{ rows, totalCount, pageIndex, pageSize }`
   with every filter, sort key and page bound applied in SQL.
2. A filtered request's `totalCount` reflects the filter, not the catalog size.
3. A page never materializes more than `pageSize` rows despite 3,240 in table.
4. `GET /api/exercises/search` returns ranked semantic neighbours when enabled
   and a 503 `unavailable` when `ENABLE_EMBEDDINGS=false`, never a 500.
5. Both routes 401 when signed out.
6. `pnpm verify` green; integration suite green against a real Postgres.
7. Every new guard proven red-then-green by mutation.

**Correction to criterion 6, made during execution.** The integration suite runs
against `cyclefit_test`, which holds no catalog — the 3,240-row reference data
lives in `cyclefit` and costs an import plus a ~5-minute embedding backfill to
rebuild, so the suite seeds its own deterministic 60-row fixture instead.
Expected counts are computed by filtering the fixture spec in JavaScript and
compared against SQL, which makes each assertion a cross-check between two
independent implementations of the same predicate. The real catalog is covered
separately by a read-only probe (see Outcome).

## Decisions taken at the gate

| Decision                                                                                                                                       | Why                                                                                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Semantic search reports **503 `unavailable`** when the capability is off, rather than silently falling back to structured matching             | User's call. A transparent fallback would return plausible name matches under a "smart search" affordance and give no way to tell degraded results from real ones. e2e pins `ENABLE_EMBEDDINGS=false`, so 503 is the path e2e exercises. |
| Muscle/equipment/pattern filters match on **slug**, not id                                                                                     | Slugs are stable and readable, so a filtered library URL is shareable; ids are UUIDv7.                                                                                                                                                   |
| Muscle filter needs **no parent expansion**                                                                                                    | Verified against live data: all 3,240 exercises link to both their group muscle (`parent_id is null`, role `target`) and their specific muscles, so a plain slug match already covers either granularity.                                |
| Page rows fetched in **two queries** (page of base rows, then aggregate taxonomy for exactly those ids) rather than aggregating before `LIMIT` | Keeps the pagination provably real and the aggregation bounded to one page; the same aggregate helper serves the detail query.                                                                                                           |
| `totalCount` from a **separate count query**, not `count(*) over()`                                                                            | A window count returns no row at all for an out-of-range page, which would report `0` instead of the true total.                                                                                                                         |
| Sorts carry an **`id` tiebreak**                                                                                                               | `LIMIT`/`OFFSET` over a non-unique sort key (difficulty, modality) can otherwise repeat or drop rows across pages.                                                                                                                       |
| Param schema lives in **`src/lib/exercises/list-params.ts`** (no `server-only`)                                                                | FRONTEND_DATA_ARCHITECTURE §6's "single source of schema truth": the query-key factory, the future table, and the Route Handler all parse with the same schema, which is what makes the server-ops regression guard meaningful.          |

## Files

Create:

- `src/lib/exercises/list-params.ts` — shared Zod schema, defaults, clamps, and
  `toSearchParams` / `parseExerciseListParams`.
- `src/server/repositories/taxonomy.ts` — muscles, equipment, movement patterns
  and the distinct scalar facets (category, body region) for the filter bar.
- `src/server/repositories/exercises.ts` — `listExercises`, `findExerciseBySlug`,
  `findExercisesByIds`.
- `src/server/repositories/embeddings.ts` — cosine nearest-neighbour lookup,
  always filtered by `embedding_model`.
- `src/server/services/exercise-search.ts` — structured search passthrough plus
  the semantic path with its capability check.
- `src/app/api/exercises/route.ts`, `src/app/api/exercises/search/route.ts`.

Modify:

- `src/server/http/request.ts` — add the `unavailable` (503) error code.
- `src/lib/query/keys.ts` — add `exerciseKeys` in the established shape.

Tests:

- `tests/unit/exercise-list-params.test.ts` — defaults, clamping, rejection of
  unknown sort keys, repeated-param array coercion, round-trip stability.
- `tests/unit/exercise-search-service.test.ts` — capability check; parsed params
  reach the repository unchanged (injected fake repository).
- `tests/integration/exercise-list.test.ts` — pagination disjointness and
  bounded page size against 3,240 rows, sort order, each filter facet,
  `q` matching name and alias.
- `tests/integration/exercise-search.test.ts` — vector search using a stored
  embedding as the probe vector (no live endpoint needed), model filter, and
  active-only scoping.
- `tests/integration/exercise-detail.test.ts` — `findExerciseBySlug` returns
  muscles by role, equipment, patterns, planes, media and provenance.

## Steps

1. Shared param schema + `exerciseKeys`.
2. `unavailable` error code.
3. Taxonomy repository.
4. Exercises repository (list, detail, by-ids).
5. Embeddings repository.
6. Search service.
7. Both Route Handlers.
8. Unit tests, then integration tests.
9. Mutation proofs: remove `LIMIT`, remove the `id` tiebreak, drop one filter
   clause, drop the `embedding_model` filter — each must turn a test red.
10. `pnpm verify` + `pnpm test:integration`.
11. Fingerprint the working tree, delegate `tester` and `code-reviewer`,
    re-verify the fingerprint.

## Risk and rollback

- **Risk:** a filter that reads correct but silently matches nothing (wrong
  join direction). Mitigated by asserting each facet narrows `totalCount` to a
  known non-zero value from the live catalog.
- **Risk:** the semantic route reaching for the embedding endpoint during tests.
  Mitigated by probing with a stored vector instead of embedding query text.
- **Rollback:** every file above is new except two additive edits; reverting is
  `git checkout` on the two modified files and deleting the rest. No schema or
  data change, so no backup is required for this gate.

## Outcome (2026-08-25)

Backend half complete. `pnpm verify` exit 0. Unit **116 → 137**, integration
**61 → 111**. Both routes registered dynamic in the build.

### Defects found while building, not by reading

- **The aggregate subqueries were not correlated.** Drizzle renders an
  interpolated `${exercises.id}` inside a `.select()` projection as bare
  `"id"`, which each subquery resolved against its own `FROM` (`muscles m`)
  rather than the outer table. The predicate `em.exercise_id = m.id` is always
  false, so every row came back with empty muscle/equipment/pattern arrays —
  no error anywhere. The correlation is now written as literal `exercises.id`
  and the reason is in the function's docstring, because the "tidier"
  interpolated form is the broken one.
- **`q=%` returned the whole catalog.** `normalizeAlias("%")` strips to the
  empty string, making the alias pattern `%%`. Guarded; verified as 0 against
  the real 3,240-row database.

### Mutation proofs

Seven, each red-then-green: dropped `LIMIT`; dropped the `asc(exercises.id)`
tiebreak; dropped the muscle filter clause; dropped the `embedding_model`
scope; re-broke each of the two defects above; neutered `escapeLike`. The
first three were re-proved after `listExercises` was restructured to issue its
count and page queries concurrently, plus a new one for `totalCount`.

Two early mutation attempts silently failed to apply and were caught only by
checking the `grep` count — an unapplied mutation is indistinguishable from a
surviving one in the test output. Verify the mutation landed before trusting a
green result.

### Real-catalog verification

Read-only probe against `cyclefit`, matching direct SQL exactly: total 3240;
strength 2926; beginner 1518; Lower Body 1419; Calisthenics 323; `q=%` → 0;
taxonomy 57 muscles / 39 equipment / 40 patterns. Detail relations resolve
correctly on real rows. Queries 2-17 ms. Catalog confirmed unchanged
afterwards (3,240 exercises, 3,240 embeddings).

### Review outcome

`tester` and `code-reviewer` both run read-only against a sha256 tree
fingerprint. Tester reproduced all counts and independently confirmed all seven
mutations red in its own repo copy; found no vacuous tests. One of its findings
was wrong — it claimed the taxonomy-slug pre-check covers only the semantic
path, but `searchExercises` _is_ the structured path and returns 400 for an
unknown slug.

Two confirmed findings from the reviewer, both fixed:

1. **The semantic-search 503 leaked internal endpoint addresses.** The upstream
   error from `createEmbeddings` names every base URL it tried, one of which is
   a LAN address, and the route passed `error.message` straight into the
   response body — the same defect class this repo already fixed once for a raw
   driver message. `SemanticSearchResult` now separates a client-safe `message`
   from an operator-only `detail`; the detail is logged, never returned.
2. **Real faults were reported with the "capability switched off" code.**
   `misconfigured` and `upstream` shared the 503 `unavailable` that
   `request.ts` documents as "not a fault", making an outage indistinguishable
   from intended behaviour. Only `disabled` keeps 503 now; the other two return
   500 with the reason in `details`.

Also applied: the duplicated `custom` expression factored to one definition,
and the count/page queries issued concurrently to match the file's own
`Promise.all` pattern.

### Notes for the UI half

- The `misconfigured` branch in `semanticSearchExercises` is unreachable from
  the app — `env.ts` refuses to load in that state — and is deliberately not
  unit-tested, because the environment that would trigger it cannot be
  constructed without `env.ts` throwing first. It stays for the CLI, which has
  no `env.ts`. This is documented in the code.
- `/api/exercises` has no rate limit, matching the existing `passkeys` GET. It
  is auth-gated and bounded by `MAX_PAGE_SIZE`, so it cannot be used to defeat
  pagination, but a signed-in client could page the whole catalog in ~33
  requests. Unclaimed, not scheduled.
- The FRONTEND_DATA_ARCHITECTURE §8 "table server-ops" guard is only half
  built. The server half is proven (parsed params reach the repository
  unchanged; a filtered `totalCount` is not 3,240). The client half — table
  state driving the query key driving the request — belongs to the UI gate.

### Process note

The `code-reviewer` agent created `scripts/verify-counts.ts` in the working
tree despite an explicit read-only instruction, then reported it as a finding
("left in the working tree", "blocks `pnpm verify`") — its own artefact
presented as a defect in the reviewed work. The tree fingerprint caught it: the
hash excluding that one file was byte-identical to the pre-review value, so
nothing else had moved. The file was deleted. Keep taking the fingerprint; it
is the only thing that makes "read-only" verifiable, and this is the second
session running in which an agent wrote to the tree.
