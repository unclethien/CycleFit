# Phase 2 Slice B — UI half: plan

Session 2026-08-25 07:43 America/Chicago. Continues
`plans/handoffs/phase-02-slice-b-ui-20260825-0739.md` from `main` @ `372639a`.
Backend contract and its decisions:
`plans/reports/cook-260825-0600-phase-02-slice-b-backend-plan.md`.

## Outcome

The exercise library is usable end to end: browse and filter 3,240 exercises
with every operation executed by the server, open any exercise's detail page
with its provenance, and create a custom exercise that Phase 3's timed /
distance / cardio logging will have something to log.

## Acceptance criteria

1. `/library` renders a TanStack Table on desktop and a card/list UI on phone
   (FRONTEND_DATA_ARCHITECTURE.md §5 screen table), both driven by the same
   server-side params.
2. Sort, page and every filter are `manual*` — no second client-side filter
   layer anywhere. Proven by mutation: making the table refilter client-side
   turns the §8 guard red.
3. `/library/[slug]` is a Server Component, 404s on an unknown slug, and
   renders provenance (docs/DATA_SOURCES.md makes attribution per-row).
4. `/library/new` creates a custom exercise with `created_by` set and a
   `kind='user'` source row; the row is therefore protected by the importer's
   conflict guard (`07fc9ec`).
5. The semantic-search affordance hides itself on 503 `unavailable` and does
   not present the capability as broken.
6. e2e journeys 4 (browsing) and 5 (filtering) pass against the standalone
   build.
7. `pnpm verify` exit 0; unit ≥ 137 + new; integration ≥ 111 + new; e2e ≥ 16 + new.

## Non-goals

- No schema migration. The UI half needs none.
- No design pass — Phase 1 screens' styling and tokens (standing user decision).
- No exercise _editing_; step 7b says create-only.
- No TanStack Virtual (§7: server pagination already bounds render size).
- No rate limit added to `GET /api/exercises` (open question 12, unclaimed).

## Decisions taken with the user, this session

| Decision                                                                                                                          | Rationale                                                                                                                                                                                                                                                     | Rejected                                                                 |
| --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Add `jsdom` + `@testing-library/react` + `@testing-library/user-event`, plus a third vitest project `dom` folded into `pnpm test` | §8's guard is "changing table state ⇒ the mocked Route Handler receives the expected params". A pure-function test of the state→params mapping stays green when the component refilters client-side, which is the exact regression the guard exists to catch. | Extracting `tableStateToListParams()` and testing it in the node project |
| Include the minimal semantic-search UI                                                                                            | Phase step 8 is "endpoint + minimal UI" and the endpoint alone leaves the step half-done.                                                                                                                                                                     | Deferring it; it is absent from the handoff's remaining list             |
| `tester` + `code-reviewer` at the review gate, read-only, sha256 tree fingerprint before and after                                | An agent wrote to the tree in each of the last two sessions; the fingerprint is what made that verifiable.                                                                                                                                                    | Reviewing solo                                                           |

## Decisions taken from evidence

| Decision                                                                                                         | Rationale                                                                                                                                                                                                                                                                | Rejected                                                                          |
| ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| Routes are flat: `src/app/library/{page.tsx,[slug]/page.tsx,new/page.tsx}`                                       | The phase file's `src/app/(app)/library/...` predates the built convention; the repo has no `(app)` group and both existing screens are flat. The URL is `/library` either way, and a route group for one route with no shared layout adds a directory and nothing else. | Creating an `(app)` group to match the phase file's path literally                |
| `ExerciseListParams` is the screen's single state object; table state is derived from it, not mirrored beside it | Two stores of "what is being shown" is how a client-side filter layer gets reintroduced by accident. The query key takes the whole object (§2), so the object had better be the truth.                                                                                   | Holding `sorting`/`pagination`/`columnFilters` in the table and mapping both ways |
| The e2e database gets its own seeded catalog                                                                     | `cyclefit_e2e` holds 0 exercises and 0 muscles today, so journeys 4 and 5 have nothing to browse. Seeded with raw `pg` in `globalSetup`, matching `reset-database.ts` — which uses the driver directly precisely to avoid loading `env.ts`.                              | Pointing e2e at `cyclefit` (a reset would destroy the reference catalog)          |
| A duplicate slug is a 409, not a silently suffixed `-2`                                                          | The user typed a name that already exists; renaming it behind their back produces a row they did not ask for and cannot find.                                                                                                                                            | Auto-suffixing to satisfy the unique index                                        |
| One shared `kind='user'` source row, created on demand                                                           | Provenance is satisfied by "a person typed this in"; a row per user adds no attribution information.                                                                                                                                                                     | A source row per user, or per exercise                                            |

## Files

**Create**

- `src/lib/exercises/custom-exercise.ts` — shared Zod schema (client + Route Handler), no `server-only`, no Drizzle import. §6's single source of schema truth.
- `src/app/library/page.tsx` — Server Component shell: `requirePageUser()`, `listExerciseTaxonomy()`, props into the client screen. Avoids a second endpoint for filter options.
- `src/app/library/[slug]/page.tsx` — Server Component detail, `notFound()` on null (§1: "Exercise library detail (non-search) → Server Component").
- `src/app/library/new/page.tsx` — Server Component shell for the create form.
- `src/features/exercises/library-screen.tsx` — client. Owns params, runs the list query, renders search + filters + the two viewport UIs.
- `src/features/exercises/exercise-table.tsx` — desktop TanStack Table, `manualPagination`/`manualSorting`/`manualFiltering`.
- `src/features/exercises/exercise-cards.tsx` — phone card/list UI.
- `src/features/exercises/exercise-filter-bar.tsx` — filter chips + tri-state active.
- `src/features/exercises/semantic-search.tsx` — smart search; hides on 503 `disabled`.
- `src/features/exercises/exercise-detail.tsx` — detail presentation incl. provenance.
- `src/features/exercises/custom-exercise-form.tsx` — RHF + Zod, shared schema.
- `tests/dom/exercise-table-server-ops.test.tsx` — §8 client half.
- `tests/dom/custom-exercise-form.test.tsx` — client half of §8's form-validation parity.
- `tests/integration/exercise-create.test.ts` — server half: `created_by`, source kind, 409, unknown slug 400.
- `e2e/support/seed-catalog.ts` — deterministic e2e catalog.
- `e2e/library.spec.ts` — PRODUCT_SPEC §27 journeys 4 and 5.

**Modify (additive)**

- `package.json` — deps `@tanstack/react-table`, `react-hook-form`, `@hookform/resolvers`; devDeps `jsdom`, `@testing-library/react`, `@testing-library/user-event`; `test` script runs the `dom` project too.
- `vitest.config.ts` — third project `dom` (jsdom, hermetic, no database).
- `src/server/repositories/exercises.ts` — `createCustomExercise()`.
- `src/app/api/exercises/route.ts` — `POST`, rate-limited, shared schema, unknown-slug pre-check.
- `src/features/today/today-screen.tsx` — one `Library` link, so the screen is reachable.
- `e2e/support/reset-database.ts` — call the catalog seed after the identity reset.
- Phase file Revision Log — at finalize.

## Steps

1. Install the six packages. Confirm `@hookform/resolvers` resolves Zod 4.
2. `vitest.config.ts` + `test` script; land one trivial jsdom test and prove the project actually runs before writing anything that depends on it.
3. `custom-exercise.ts` schema.
4. `createCustomExercise()` + `POST /api/exercises` + `tests/integration/exercise-create.test.ts`.
5. `library-screen.tsx` + table + cards + filter bar + the Server Component shell.
6. `tests/dom/exercise-table-server-ops.test.tsx`, then the client-side-refilter mutation.
7. Detail page + presentation, provenance rendered. Imported rows have `description === null` — the layout must not assume otherwise.
8. `semantic-search.tsx` against the real 503 shape.
9. `custom-exercise-form.tsx` + its dom test.
10. e2e seed + `library.spec.ts`.
11. Full gate; mutation proofs; `tester` + `code-reviewer` behind a tree fingerprint.

## Mutation proofs to run

| Guard                | Mutation                                                   | Expected |
| -------------------- | ---------------------------------------------------------- | -------- |
| §8 server-ops        | Table sorts/filters its own rows instead of sending params | red      |
| §8 server-ops        | Drop `pageIndex` from the query key                        | red      |
| `created_by`         | Omit it in `createCustomExercise`                          | red      |
| Unknown slug on POST | Skip the `countKnownSlugs` pre-check                       | red      |
| Semantic 503         | Render the affordance regardless of status                 | red      |
| Provenance           | Remove the source block from the detail page               | red      |

Every mutation is confirmed applied (grep count) before its result is believed —
two silently failed to apply last session.

## Risks

- **`@hookform/resolvers` × Zod 4.** Resolver packages lagged the Zod 4 release. If the installed version cannot resolve a Zod 4 schema, wire RHF's `resolver` by hand around `schema.safeParse` rather than downgrading Zod, which the whole codebase depends on.
- **jsdom + React 19 + Vitest 4.** No component test has ever run in this repo. Step 2 exists to fail fast rather than discover it inside a real test.
- **e2e seed drift.** The seed is a second definition of a catalog next to `tests/fixtures/exercise-catalog.ts`. It stays deliberately small and its assertions are computed from the seed array, not hard-coded.
- **`GET /api/exercises` still has no rate limit** (handoff question 12). Unchanged and unclaimed.

---

# Outcome

Delivered. Phase 2 is complete; its seven success criteria are ticked in the
phase file with evidence in the Revision Log.

## Verification

| Check             | Command                                      | Before | After      |
| ----------------- | -------------------------------------------- | ------ | ---------- |
| Full gate         | `pnpm verify`                                | exit 0 | **exit 0** |
| Unit + component  | `pnpm test`                                  | 137    | **159**    |
| Integration       | `pnpm test:integration`                      | 111    | **125**    |
| e2e               | `pnpm test:e2e`                              | 16     | **23**     |
| Reference catalog | `psql -tAc "select count(*) from exercises"` | 3,240  | **3,240**  |

Real-catalog read-only probe of the fixed filter path, matching direct SQL
exactly: `muscle=abdominals` 432, `equipment=barbell` 279,
`muscle=abdominals & modality=strength` 299, unknown slug rejected.

## Twelve mutation proofs

Each confirmed applied by grep count before its result was believed, then
reverted. Two mutations silently failed to apply last session, and one failed to
apply here too — caught by the count, not by the green result.

| Mutation                                                                          | Red           |
| --------------------------------------------------------------------------------- | ------------- |
| Table sorts client-side (`createSortedRowModel`, no `manualSorting`, local state) | 3 dom         |
| Screen fetches unfiltered and filters rows in the browser                         | 2 dom         |
| `pageIndex` stripped from `exerciseKeys.list`                                     | 2 dom         |
| Phone card list stops writing sort/page into params                               | 1 dom         |
| `created_by` omitted from the insert                                              | 1 integration |
| Transaction replaced with a plain async call                                      | 1 integration |
| Semantic search hides on any error, not only 503                                  | 1 dom         |
| Broken `= any(${slugs})` binding restored                                         | 6 integration |
| Unique-violation catch removed                                                    | 1 integration |
| Empty page rendered instead of `notFound()`                                       | 1 e2e         |
| POST auth guard bypassed                                                          | 1 e2e         |
| (harness) `dom` project proven before anything depended on it                     | —             |

## The defect this slice uncovered

`countKnownSlugs` (shipped last session) used
``sql`${target.slug} = any(${slugs})` ``. Drizzle expands an array interpolated
into a raw `sql` template as a parameter LIST, so one slug rendered
`= any(($1))` with `$1` bound to the bare string — Postgres rejects that as a
malformed array literal (22P02). **Every muscle, equipment and movement-pattern
filter on `/api/exercises` answered 500 in a real build.**

It shipped green because `countKnownSlugs` was mocked in the only test covering
its caller, so its SQL had never once been executed. Neither the unit nor the
integration suite could have caught it; the e2e journey did, on its first run.
Fixed with `inArray`, covered by `tests/integration/taxonomy-slug-check.test.ts`,
and no sibling raw-`sql` array interpolation exists anywhere in `src/`.

The general lesson, recorded because it will recur: a mocked collaborator proves
the caller's logic and nothing about the collaborator. Where the collaborator IS
the SQL, that is most of the risk.

## Review outcome

`tester` and `code-reviewer`, both read-only behind a sha256 tree fingerprint
that matched afterwards — no agent wrote to the tree this time.

**Accepted and fixed:**

1. _(code-reviewer)_ TOCTOU race in `createCustomExercise`: read-then-insert
   under READ COMMITTED lets two concurrent creates of the same name both pass
   the check, and the loser surfaced the unique-index violation as a 500 where
   the caller expects 409. Now catches `isUniqueViolation` around the
   transaction, matching the passkey registration path. A concurrent test goes
   red without it — the race reproduces deterministically.
2. _(tester)_ The detail page's `notFound()` was untested. Now an e2e assertion.
3. _(tester)_ The phone card list was never proven to drive the same server
   params as the desktop table, despite that being acceptance criterion 1. Now a
   dom test.
4. _(tester)_ The POST endpoint's auth guard was only exercised by the signed-in
   happy path. Now an anonymous e2e POST asserting 401.
5. _(code-reviewer, minor)_ Commented why the form's `.catch(() => undefined)`
   is not lost error handling.

**Declined, with reasons:**

- _Route-level rate-limit wiring is untested._ True, and true for every route in
  the repo — auth, invites, passkeys. The limiter itself is unit-tested and the
  wiring is uniform. This slice did not introduce the gap and fixing it here
  would be a repo-wide change nobody asked for.
- _The e2e seed's counts could drift from the spec assertions._ They cannot:
  `spec()` partitions on `CHEST_COUNT` and `E2E_SEED_SUMMARY` derives from the
  same constant. A test would be the fixture checking itself.
- _dom tests mock `next/navigation` and `next/link`, so they could pass while
  the real build is broken._ True in isolation, which is why e2e runs against
  the real standalone artifact — and it is what caught the `any()` defect.

## Deviations from the plan

- Routes are flat rather than under an `(app)` group (see Decisions).
- `manualFiltering: true` is absent. TanStack Table v9 only offers the option
  once `columnFilteringFeature` is registered; not registering the feature means
  there is no client-side filter path to disable, which is the stronger form of
  §5's rule. Recorded in `docs/FRONTEND_DATA_ARCHITECTURE.md` §5.
- `@hookform/resolvers` 5.9.1 resolves the Zod 4 schema with no adapter; the
  planned fallback was not needed.

## Docs updated

- `docs/FRONTEND_DATA_ARCHITECTURE.md` §5 — the v8→v9 option-name note above.
- `docs/ARCHITECTURE.md` — `pnpm verify` now includes the component project.
- `README.md` — `pnpm test` covers unit and component tests.
- Phase file Revision Log + all seven success criteria ticked; plan index marks
  Phase 2 completed.

## Unresolved questions

1. **`GET /api/exercises` still has no rate limit** (carried from the backend
   slice, question 12). Auth-gated and bounded by `MAX_PAGE_SIZE`, so it cannot
   defeat pagination, but a signed-in client can page the whole catalog in ~33
   requests. Unclaimed.
2. **Route-level rate-limit wiring is untested across the whole repo.** Now
   written down rather than rediscovered per slice.
3. **14 commits are unpushed** and this slice is not yet committed; the user
   has not reviewed the diff.
4. **`scripts/backup.sh` is production-only** and fails against the dev stack.
   Unclaimed, unchanged.
