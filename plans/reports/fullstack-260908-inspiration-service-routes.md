# Inspiration inbox — ingestion service, routes, client, planner wiring

Wave B agent C1. Phase 3 of `plans/260908-2226-inspiration-inbox/`.
Built on wave A (`c0561c4`): schema/migration 0018, repository, media store,
contract, matching ladder, resolvers, frame extraction, media-analysis gateway,
planner gates.

## What was built

### `src/server/services/inspirations.ts` (new, ~1090 lines)

Dependencies are injected through one optional bag on every entry point —
`{ gateway, fetch, lookup, run, now, mediaRoot }` — resolved once per call and
idempotent, so the drain resolves once for a whole queue. `gateway: undefined`
asks the boot binding, `gateway: null` is "this deployment has no model".

- `submitInspirationUrl(userId, url, deps)` — resolver refusals are returned
  values (`not_http | private_host | unsupported_type | too_large |
unreachable`); `upload_needed` is a stored entry with `needs_upload`, not an
  error. Bytes that arrived are stored with media source `url_resolved`.
- `uploadInspirationMedia(userId, input, deps)` — type and size decided before
  anything is written; refusals `unsupported_type | too_large | not_found`. For
  an entry that asked for a file it updates title/notes (blank does not erase a
  resolver's title), stores, `clearNeedsUpload`, back to `pending`.
- `uploadCapFor(mime)` / `isInspirationMime(mime)` — exported so the route can
  refuse from the part's metadata.
- `drainInspirations(userId, { limit = 2 }, deps)` → `{ processed: string[] }`.
  One `matchingSnapshot()` per call (catalog + taxonomy read at most once,
  lazily), `claimNextPending` per iteration, `processInspiration` per claimed
  row.
- `processInspiration(userId, claimed, deps, snapshot)` — `FfmpegUnavailableError`
  → `failed: ffmpeg_unavailable`; any other throw → `failed: media_unreadable`,
  so nothing is left in `processing`. Gateway null → `needs_review`, no
  candidates, no reason. `failed_validation` → `needs_review + analysis_invalid`;
  other transport failures → `analysis_failed`; zero exercises →
  `analysis_empty`. Segments and candidates are written in one transaction, both
  carrying the gateway's `runId` in `ai_run_id`.
- `matchCandidates(userId, inspirationId, snapshot?)` — `normalizeCandidate` +
  `matchCandidate` per `pending_review` candidate, vector rung retried only when
  the cheaper rungs were not confident. Writes through `updateCandidateMatching`;
  never writes `resolved_exercise_id`.
- `nameCandidate(userId, inspirationId, { name, repMin?, repMax? })` —
  `ai_run_id: null`, confidence 1, then the same ladder. Refusals `not_found |
too_many_candidates`.
- `decideCandidate(userId, candidateId, decision, deps)` — one transaction per
  decision. `link` → alias row (`source: "inspiration"`, only when the words
  differ from the exercise's own name) + `linked`. `create_variant` /
  `create_new` → taxonomy pre-check, an `exercise_sources` row per inspiration
  (kind `inspiration`, matched on URL or name), `insertExerciseRow` with
  `created_by = userId`, plus an `exercise_variants` row for a variant. Refusals
  `not_found | already_decided | slug_taken | unknown_taxonomy`. Entry status is
  rolled up from its candidates afterwards.
- `deleteInspiration(userId, id, deps)` — rows first, then the file tree.
- `getInspirationList(userId)` / `getInspirationDetail(userId, id)` — parsed
  through the wire schemas in `contract.ts`; the detail resolves names for every
  ranked match and for a decided candidate's exercise.
- `listOfferableApprovals(approvals, tx)` — narrows approvals to rep-based
  modalities (`strength`, `bodyweight`) with the comment the brief asked for.
- `inspirationOfferOf(actions)` / `inspirationGateOffer(offer)` — pure helpers
  turning a stored review's unblocked `introduce_inspiration_exercise` into the
  planner's `NextCycleContext.inspiration`.

### Planner wiring

- `cycle-review.ts` — passes `listOfferableApprovals(await
listApprovedInspirationExercises(userId, tx), tx)` as the assembler's
  `inspiration` input, inside the same transaction.
- `ai-next-cycle.ts` — the offer is read from the stored review's actions; the
  AI attempt runs against a _copy_ of the planning context with the offered
  exercises added to `planning.pool.candidates` and `planning.gates.candidatesById`
  (via `findPlanningCandidatesByIds`, because `findPlanningCandidates` caps and
  filters). `reviewPromptData` fills `review.inspiration`; the gate context
  carries `inspiration: inspirationGateOffer(offer)`. The deterministic fallback
  still runs against the untouched context.
- `cycle-activation.ts` — `revalidateStoredCycle` and `stillEnactsItsReview` both
  receive gates augmented from the plan's own `sourceType === "inspiration"`
  rows, and the re-gate's offer is rebuilt from the **stored review**, not from
  the inbox (the draft's own planned row would otherwise make the exercise
  "already planned" and refuse every activation).
- `planned_exercises.source_type = 'inspiration'` needs no new write: it flows
  draft payload → `cyclePlanSchema` → `createCycle`.

### Repositories (additions)

- `exercises.ts`: `findExerciseNamesByIds` (id, name, slug, modality, active),
  `findMatchingCatalog()` (the ladder's catalog), `deriveExerciseSlug` (was the
  private `customExerciseSlug`), and `insertExerciseRow(tx, input)` extracted
  from `insertCustomExercise`, which now calls it. `createCustomExercise` and
  `insertCustomExercise` keep their behaviour.
- `planning-candidates.ts`: `findPlanningCandidatesByIds(userId, ids, tx)` —
  same joins as `findPlanningCandidates`, no capping.
- `inspirations.ts` (minimal, as allowed): `updateInspirationDetails(tx, id,
{ title?, notes? })`, which sets only the fields given.
- `src/domain/review/index.ts`: re-export of `type InspirationApproval` only.

## Routes

All are `export const dynamic = "force-dynamic"`, all use `requireApiUser`,
all mutations use `enforceRateLimit(request, scope, MUTATION_RATE_LIMIT)`, and
all JSON bodies go through `parseJsonBody`. Refusals answer
`{ reason, error: { code, message } }` with the status taken from `apiError`
(`src/app/api/inspirations/refusals.ts`): `too_large` → **413**, `slug_taken`,
`already_decided`, `too_many_candidates` → **409**, `not_found` → **404**,
everything else → **400**. Another user's row is a 404, never a 403.

| Method | Path                                                  | Request                                                            | Success                                                              |
| ------ | ----------------------------------------------------- | ------------------------------------------------------------------ | -------------------------------------------------------------------- |
| GET    | `/api/inspirations`                                   | —                                                                  | 200 `{ inspirations: InspirationListItem[] }`                        |
| POST   | `/api/inspirations`                                   | `{ url: string }`                                                  | 201 `{ inspiration: InspirationListItem }`                           |
| POST   | `/api/inspirations/upload`                            | multipart: `file` (required), `inspirationId?`, `title?`, `notes?` | 201 `{ inspiration: InspirationListItem }`                           |
| POST   | `/api/inspirations/drain`                             | —                                                                  | 200 `{ processed: string[] }`                                        |
| GET    | `/api/inspirations/[id]`                              | —                                                                  | 200 `{ inspiration: InspirationDetail }`                             |
| DELETE | `/api/inspirations/[id]`                              | —                                                                  | 204, no body                                                         |
| POST   | `/api/inspirations/[id]/candidates`                   | `{ name, repMin?, repMax? }`                                       | 201 `{ inspiration: InspirationDetail }`                             |
| POST   | `/api/inspirations/candidates/[candidateId]/decision` | see below                                                          | 200 `{ inspiration: InspirationDetail, exerciseId: string \| null }` |

Decision body (discriminated on `outcome`):

- `{ outcome: "link", exerciseId }`
- `{ outcome: "create_variant", baseExerciseId, relationship: "variation" \| "progression" \| "regression" \| "equipment_swap", modality, muscleSlugs (1–6), equipmentSlugs (≤4) }`
- `{ outcome: "create_new", modality, muscleSlugs (1–6), equipmentSlugs (≤4) }`
- `{ outcome: "reject" }`

`modality` is one of `strength | bodyweight | timed | distance | cardio |
isometric`. The upload endpoint refuses a type or an oversized part from the
part's own metadata, before `arrayBuffer()` is called.

## Client module (what C2's screens call)

`src/lib/inspiration/client.ts` — browser-safe, responses parsed against the
wire schemas, refusals thrown as `InspirationError { status, message, reason }`
(`reason` is null for failures that are not the inbox's own):

`listInspirations(signal?)`, `getInspiration(id, signal?)`,
`postInspirationUrl(url)`,
`postInspirationUpload({ file, inspirationId?, title?, notes? })`,
`postDrain()` → `string[]`, `postCandidateName(inspirationId, { name, repMin?,
repMax? })`, `postCandidateDecision(candidateId, decision)` →
`{ inspiration, exerciseId }`, `deleteInspiration(id)`.
`inspirationKeys { all, lists(), list(), details(), detail(id) }` in
`src/lib/query/keys.ts`.

C2 confirmed mid-wave that its screens bind to exactly these names, plus
`InspirationError` and the `refusals.ts` messages, with no changes needed on
this side. No difference from `plan.md` to report.

## Tests

- `tests/unit/inspirations-route.test.ts` — 22 tests. The service is mocked over
  the real module (so the real zod schemas and the real `isInspirationMime` /
  `uploadCapFor` are exercised) with `@/server/env` and `@/server/db/client`
  stubbed so no pool is built. Covers every status above, that a 61 MB part is
  refused without its bytes being read, and that an unexpected service throw is
  not dressed up as a refusal.
- `tests/integration/inspirations.test.ts` — 20 tests, real Postgres, temp media
  root, injected `fetch`/`lookup`/runner/gateway; no socket, no subprocess.
  Photo → drain → `needs_review` + one candidate + exact match + one
  `media_analysis` run; claim-once and the per-call limit; Instagram link →
  `needs_upload` with nothing fetched, then the file makes it claimable; a
  fetchable link → bytes on the volume with source `url_resolved`; private host
  → refused with no row; gateway null → name it → exact match; link → `linked` +
  `approved`; the alias row; `create_new` → `exercises` row with `created_by`,
  an `inspiration` source citing the link, decision taxonomy; `create_variant` →
  `exercise_variants` row; `slug_taken`, `unknown_taxonomy`, `already_decided`;
  all rejected → `rejected`; another user's rows; `zod` → `analysis_invalid`,
  `timeout` → `analysis_failed`, `empty_analysis` → `analysis_empty`; an
  unreadable video → `failed: ffmpeg_unavailable`; unsupported type; delete
  removes rows and files and keeps the ledger.
- `tests/integration/ai-next-cycle.test.ts` — 4 added tests: the offer is
  unblocked and states the exercise, sets and reps; the model's row survives the
  gates and activation with `source_type = 'inspiration'`; `forged_inspiration`
  → `invalid` draft plus the deterministic fallback with `failed_gates`; an
  exercise a plan now carries stops being offered. `planOf` also selects
  `source_type`.
- `tests/integration/cycle-review.test.ts` — 1 added test: the action is offered
  blocked with `no_inspiration_approved` and `proposed: null` when the inbox has
  nothing approved.

## Commands and results

| Command                                                                                                                                                                                                             | Result                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `pnpm typecheck`                                                                                                                                                                                                    | clean                                                                       |
| `pnpm lint`                                                                                                                                                                                                         | clean                                                                       |
| `pnpm prettier --check <15 owned files/globs>`                                                                                                                                                                      | "All matched files use Prettier code style!" (after `--write` on 6 of them) |
| `pnpm vitest run --project unit`                                                                                                                                                                                    | 105 files, 1699 tests, all passed                                           |
| `pnpm vitest run --project integration tests/integration/{inspirations,ai-next-cycle,cycle-review,deterministic-next-cycle,first-cycle-generation,plan-replacement,exercise-create,inspiration-repository}.test.ts` | 8 files, 132 tests, all passed — run **once**                               |

No build, no Playwright, no `pnpm verify`, no migration. No commits, no staging.
The user's `next dev` was left alone.

## Deviations from the plan

1. `findMatchingCatalog()` issues four concurrent reads (base + rank-1 pattern,
   aliases, primary muscles, primary equipment); the plan suggested two or three.
2. `matchCandidates` takes `userId` as its first argument (ownership is checked
   before anything is read).
3. Extra service refusals beyond the plan's list: `already_decided`,
   `unknown_taxonomy`, `too_many_candidates` — each has a distinct status and a
   distinct sentence for the user.
4. The vector rung reuses `semanticSearchExercises` rather than re-wiring
   `createEmbeddings` + `searchByEmbedding`; it is skipped entirely unless
   `ENABLE_EMBEDDINGS` is on.
5. `insertCustomExercise` now takes the shared `ensureUserSource` before the slug
   pre-check (it previously checked the slug first). Behaviour is unchanged;
   `exercise-create` integration tests still pass.
6. The `zod` fault records `analysis_invalid`, not the `analysis_failed` the
   phase file names: the contract has both reasons, and the implementation keeps
   "the model answered with something that is not an analysis" separate from "the
   model could not be reached". The integration test asserts both, `zod` →
   `analysis_invalid` and `timeout` → `analysis_failed`.
7. New exports in owned repositories, listed above; the single addition to
   `src/server/repositories/inspirations.ts` is `updateInspirationDetails`.

## Known limitation

An exercise created through `create_new` / `create_variant` gets no
`exercise_movement_patterns` row, so it cannot enter the planner's candidate
pool and the AI planner cannot add it to a cycle. `link` decisions — catalog
exercises, which is the path the browser journeys and the offer use — are
unaffected. Giving a created exercise a pattern needs a movement-pattern choice
in the decision payload and in C2's review screen, which is outside this phase's
scope.

Status: DONE
Summary: Ingestion service, eight route handlers, the typed client module and
the full planner wiring are in place; typecheck, lint, prettier, the unit
project (1699 tests) and the named integration files (132 tests, one run) are
all green.
Concerns/Blockers: An exercise created from a candidate has no movement pattern
and so cannot be planned yet — linked catalog exercises can. The `zod` fault
records `analysis_invalid` rather than the phase file's `analysis_failed`, which
is the more precise of the two contract reasons.

---

## Follow-up: a created exercise is now plannable

The known limitation above is fixed at the cause — a create decision names the
movement pattern, so the row lands in the planner's pool.

### Changes

1. `candidateDecisionSchema` (`src/server/services/inspirations.ts`):
   `create_new` and `create_variant` both require
   `movementPatternSlug: z.string().min(1).max(80)`. `link` and `reject` are
   unchanged.
2. `taxonomyExists` now takes a named object
   `{ movementPatternSlug, muscleSlugs, equipmentSlugs }` and verifies the slug
   against `movement_patterns.slug`; an unknown one is `unknown_taxonomy`
   (**400**), checked before anything is written. Its three lookups now run one
   after another rather than through `Promise.all`: they execute on the
   decision's transaction, which is a single connection, and overlapping queries
   on it are deprecated in `pg` — the earlier concurrent version emitted a
   driver warning on every create.
3. `insertExerciseRow` (`src/server/repositories/exercises.ts`) takes an
   optional `movementPatternSlug?: string | null` and, when present, writes one
   `exercise_movement_patterns` row with `rank: 1`. A slug the taxonomy does not
   hold throws, matching how the shared write already treats an unknown muscle
   slug. `insertCustomExercise` / `createCustomExercise` pass nothing and behave
   exactly as before, so the custom-exercise form still creates a library-only
   exercise.
4. The create path passes the decision's slug through. Nothing else changes on
   the wire: `CandidateDecisionInput` in `src/lib/inspiration/client.ts` gained
   the same required field for both create outcomes, and the candidate detail
   already exposes `normalized.movementPatternSlug` for the form to prefill.

### Tests

- `tests/integration/inspirations.test.ts`: the `create_new` case now asserts
  the `exercise_movement_patterns` row (`slug: "squat"`, `rank: 1`) and that,
  once the user owns the equipment, `findPlanningCandidatesByIds` returns the
  created exercise as a full `PlanCandidate`. A new case refuses
  `movementPatternSlug: "levitation"` as `unknown_taxonomy`, writes no exercise
  and leaves the candidate `pending_review`. Every existing create case names a
  pattern. 21 tests in the file.
- `tests/unit/inspirations-route.test.ts`: the conflict case sends the new field,
  and a new case proves a create body without it is a 400 that never reaches the
  service. 23 tests in the file.

### Commands and results

| Command                                                                                                                     | Result                            |
| --------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| `pnpm typecheck`                                                                                                            | clean                             |
| `pnpm lint`                                                                                                                 | clean                             |
| `pnpm prettier --check <touched files>`                                                                                     | clean                             |
| `pnpm vitest run --project unit`                                                                                            | 105 files, 1700 tests, all passed |
| `pnpm vitest run --project integration tests/integration/{inspirations,exercise-create,ai-next-cycle,cycle-review}.test.ts` | 4 files, 64 tests, all passed     |

### Intended behaviour, recorded

The `zod` gateway fault maps to `needs_review` with `analysis_invalid`, not
`analysis_failed`. Both are contract reasons and the distinction is deliberate:
`analysis_invalid` is "the model answered with something that is not an
analysis", `analysis_failed` is "the model could not be reached". No change.

Status: DONE
Summary: Create decisions now carry a required `movementPatternSlug`, validated
against `movement_patterns` and written as the rank-1 pattern row, so an
exercise approved from the inbox reaches the planner's candidate pool; typecheck,
lint, prettier, the unit project (1700 tests) and the four integration files (64
tests) all pass.
Concerns/Blockers: None. C2's form must send `movementPatternSlug` for both
create outcomes — a create without it is a 400.
