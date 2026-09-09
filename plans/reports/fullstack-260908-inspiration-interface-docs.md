# Inspiration inbox: interface, journeys, docs

Wave B, agent C2. Screens, library entry point, diff chip, DOM tests, the two
browser journeys, the image's ffmpeg line and the documentation.

## What shipped

### Screens

- `src/features/inspiration/status-copy.ts` — the words both screens put on a
  stored enum: status labels and tone, the five failure sentences, rung labels,
  score as whole percent, and the fallback title (title → link host → "Uploaded
  media"). One module because a chip that disagreed with the sentence under it
  is worse than either.
- `src/features/inspiration/inbox-screen.tsx` — URL field or file input, submit
  disabled until one is present, optional title. Status chip per entry, a
  needs-upload prompt with its own file input and its own mutation per card, and
  AI-on / AI-off copy. The list query polls every 3 s only while something is
  claimable, and the screen is the worker: one `postDrain()` per distinct set of
  waiting ids (a ref keyed on the joined ids), so a drain that made progress
  asks again and a drain that changed nothing stops. `needsUpload && pending`
  is excluded from "claimable" because the claim cannot take it — otherwise an
  Instagram link would spin the browser forever.
- `src/features/inspiration/review-screen.tsx` — media preview (`<video>` inside
  `div.exmedia` for a clip, `<img>` for a photo, "no media" otherwise),
  confidence, the raw words the analysis used, the segment in seconds, and per
  candidate: ranked matches with the rung and score, link / create variant /
  create new / reject, taxonomy pickers for both creates, the name form when
  nothing was analysed, failure copy per reason, decided candidates linking into
  the library, and delete behind a confirmation.
- `src/app/(app)/inspiration/page.tsx` — `force-dynamic` Server Component shell:
  `requirePageUser()`, `getInspirationList(user.id)` for the initial list (C1's
  service, the same one the route uses), `env.ENABLE_AI` for the copy.
- `src/app/(app)/inspiration/[id]/page.tsx` — ownership check via
  `findInspiration` (someone else's entry is `notFound()`, matching the routes)
  plus `listExerciseTaxonomy()`. The entry itself is fetched by the client: the
  candidate list carries the matched exercises' names, which the API resolves in
  one pass, and resolving them here would be the same join written twice.

### Entry points and provenance

- `src/features/exercises/library-screen.tsx` — a sparkles icon link to
  `/inspiration` beside "New exercise" (`inspiration-link`).
- `src/features/navigation/bottom-nav.tsx` — the Library tab now
  `owns: ["/inspiration"]`, so the bar is not dark on the inbox.
- `src/features/cycles/plan-diff-panel.tsx` — a "From your inbox" tag on an
  `added` change whose `sourceType` is `inspiration`, and only then.

### Tests (DOM)

- `tests/dom/inbox-screen.test.tsx` — 10 tests: submit refuses an empty
  submission and posts the link once given one; a chosen file posts with the
  title instead; a refused upload names both caps; each status renders in words
  (including "Needs upload" and the host fallback and "1 to review"); the
  needs-upload prompt posts with the entry id; both AI copies; drains once for a
  waiting entry and not twice; does not drain for a link waiting on the reader;
  the empty state.
- `tests/dom/inspiration-review-screen.test.tsx` — 11 tests: the stored media
  and what the model read; ranked matches with rung, score and "Confident"; each
  of the four outcomes posts the exact decision body; create disabled until a
  muscle is chosen (with the unresolved word shown); the name form when nothing
  was analysed; failure copy per reason; a decided candidate keeps its card,
  links into the library and hides the outcome buttons; delete only after
  confirmation, then a push back to the inbox.
- `tests/dom/plan-diff-panel.test.tsx` — one added test: the chip appears only
  for `sourceType: "inspiration"`, not for no source and not for `established`.

The client module is mocked rather than `fetch`, so these assert which call the
screen makes with which argument; the wire shapes are the routes' own tests. The
mock spreads `importOriginal()` so `InspirationError` stays the real class — the
screens branch on it, and a replaced class would test a branch that cannot run.

### Journeys (written, not executed)

- `e2e/inspiration.spec.ts` (`chromium`, AI off) — two tests. A saved link
  becomes an exercise: register → onboard → library → `inspiration-link` →
  AI-off copy → an Instagram reel URL comes back "Needs upload" → attach a PNG →
  "Needs your review" → open → name it `Air Squat Variation 18` → the candidate
  shows "Exact name match" → link → the library page for it; then a second
  upload named `Wall Ball Scoop`, no exact match, pick a muscle, create new,
  land on `/library/wall-ball-scoop` with the custom badge and "Approved from the
  inspiration inbox" as the source. And: deleting an entry empties the inbox.
- `e2e/inspiration-ai.spec.ts` (`chromium-ai`, model stub) — one test: onboard,
  build and activate a cycle, switch the stub to `media_analysis`, upload titled
  `Sandbag Shoulder Carry`, the candidate is named from the caption the app
  sent, create new, the inbox says "Approved"; then log and finish today, age
  the cycle, compute the review — `review-action-introduce_inspiration_exercise`
  is ready — ask the model for the next fortnight, and the diff shows that
  exercise as "Added" with "From your inbox" before activation completes the old
  cycle and starts the new one.
- `playwright.config.ts` — `inspiration-ai.spec.ts` added to the AI project's
  `testMatch` and the plain project's `testIgnore`; the `AI_VIDEO_MODEL` comment
  now says the journey analyses an uploaded image through that role and that
  frames travel as image parts.
- `e2e/support/reset-database.ts` — a documented `INSPIRATION_TABLES` list
  cleared ahead of the identity tables, still `delete from`, never truncate.
- `e2e/support/client-address.ts` — two addresses from the RFC 5737 block for
  the two specs (this file is in nobody's ownership list; the change is two
  constants).

### Image, env, docs

- `Dockerfile` — `ffmpeg` in the runner stage with the reason in a comment: in
  the image rather than a sidecar, and what breaks without it.
- `.env.example` — a comment that the video role must be vision-capable because
  frames are sent as image parts.
- Docs rewritten to what ships:
  - `docs/INSPIRATION_PIPELINE.md` — full rewrite: frames as the model input
    with transcripts and direct video named as deferred and why; per-resolver
    behaviour with the actual timeouts and redirect rule; storage and private
    serving; frame sampling constants; claim-and-drain; the analysis contract
    and the `media-v1` prompt; the matching ladder's real thresholds; the four
    outcomes as one table; the status lifecycle; the AI-off path; how an approval
    enters planning; the test doubles.
  - `docs/PRODUCT_SPEC.md` — §3 differentiator, §16 (when
    `introduce_inspiration_exercise` is unblocked, its two sets and clamped
    reps, and the modality filter), §18 (an inbox exercise is allowed only
    under the offer), §19 rewritten and no longer labelled post-MVP, §25 M5
    marked shipped, §27 journeys 19–21 rewritten.
  - `docs/AI_ARCHITECTURE.md` — the video role as implemented (`media-v1`,
    `exercise_media_analysis_v1`, content parts, vision-capable requirement,
    caption block), the media fallback to `needs_review` with its stored
    reason, the inbox staying open with `ENABLE_AI=false`, the computed
    `analyzeExerciseMedia` fake and its four faults, the stub's
    `media_analysis` scenario.
  - `docs/AI_SAFETY.md` — gate 13 as shipped, the gate 11 and 12 amendments, the
    injection list (caption block, and candidate names reaching a later prompt),
    and a new "Untrusted media" section: mime allowlist, caps, the public-host
    and redirect rules, private serving, `execFile` with a fixed argument list.
  - `docs/DATA_MODEL.md` — "Domain: inspiration" rewritten against the shipped
    schema: the added columns (`resolver`, `needs_upload`, `size_bytes`,
    `position`), the unique media row, nullable `ai_run_id` and why, where each
    status is written, and `plan_drafts.diff` carrying `sourceType`.
  - `docs/ARCHITECTURE.md` "Media" — ffmpeg in the runner stage and why not a
    sidecar; the ownership check and `private` caching for `inspirations/`.
  - `docs/PWA.md` — the private-media exclusion, answering the paragraph that
    already said this feature would have to bring its own strategy.
  - `docs/TRUENAS_DEPLOYMENT.md` — a 60 MB proxy body limit with the nginx
    default named, and the media dataset holding inspiration uploads.
  - `docs/DATA_SOURCES.md` — one `kind='inspiration'` source row per approved
    entry, how it is named and matched, and its attribution string.

## Commands and results

| Command                                                 | Result                                                               |
| ------------------------------------------------------- | -------------------------------------------------------------------- |
| `pnpm vitest run --project dom`                         | 65 files, 657 tests passed                                           |
| `pnpm vitest run --project dom` (the three files above) | 3 files, 33 tests passed                                             |
| `pnpm typecheck`                                        | clean                                                                |
| `pnpm lint`                                             | 1 error, in C1's `tests/unit/inspirations-route.test.ts` — see below |
| `pnpm prettier --check` (my files)                      | clean                                                                |
| `pnpm prettier --check docs`                            | clean                                                                |

Not run, per the brief: the app build, Playwright, the integration project,
`pnpm verify`, Docker, migrations.

## Names and paths this depended on

C1's module had landed by the time the gates ran, and every name below is the
real one rather than an assumption:

- `src/lib/inspiration/client.ts`: `listInspirations(signal?)`,
  `getInspiration(id, signal?)`, `postInspirationUrl(url)`,
  `postInspirationUpload({ file, inspirationId?, title?, notes? })`,
  `postDrain()` (answers `string[]`), `postCandidateName(inspirationId, { name })`,
  `postCandidateDecision(candidateId, decision)`, `deleteInspiration(id)`, and
  the `InspirationError` class with `status` and `reason`.
- `inspirationKeys` in `src/lib/query/keys.ts`: `all` / `lists()` / `list()` /
  `details()` / `detail(id)`.
- Routes: `POST|GET /api/inspirations`, `POST /api/inspirations/upload`,
  `POST /api/inspirations/drain`, `GET|DELETE /api/inspirations/[id]`,
  `POST /api/inspirations/[id]/candidates`,
  `POST /api/inspirations/candidates/[candidateId]/decision`.
- Server: `getInspirationList(userId)` from
  `src/server/services/inspirations.ts` for the initial list.

Two adjustments once the real module was in hand: error copy branches on
`InspirationError.reason` (`too_large`, plus status 413 for a proxy that answers
without a reason) and otherwise renders the server's own sentence from
`refusals.ts`, rather than on `HttpError`; and the inbox page calls
`getInspirationList` instead of mapping repository rows itself, so the first
paint and the first refetch cannot disagree about a shape.

## Deviations and decisions

- **Journey exercise names.** plan.md named "Air Squat Variation 01/02", which
  the seeded e2e catalog does not contain (indices 00–17 are `Bench Variation
NN`, 18–29 `Air Squat Variation NN`). The link path uses `Air Squat Variation
18`; the create paths use invented names (`Wall Ball Scoop`, `Sandbag
Shoulder Carry`) so nothing in the catalog can match them by accident.
- **The AI journey approves as "create new"**, per the task's acceptance
  wording, where plan.md said "link". Creating is the stronger assertion: a
  brand-new exercise reaches the plan and carries the inbox chip.
- **Ordering in the AI journey.** `buildAndActivate` needs the browser on the
  plan screen, so the inbox work sits after it: onboard → build and activate →
  approve → today → finish → age → review. The approval still precedes the
  review, and ageing puts `starts_on` before `decided_at`, so the offer query
  does not exclude it.
- **Unsuffixed control test ids.** plan.md names `candidate-link`,
  `candidate-variant`, `candidate-create` and `candidate-reject` without a
  per-candidate suffix, so they are emitted exactly as written and always
  queried scoped inside the candidate card (`within(...)` in the DOM tests,
  `candidate.getByTestId(...)` in Playwright).
- **The video preview wraps in `div.exmedia`** with inline sizing:
  `globals.css` styles only `img` inside that class, and it is not my file.
- **`MODALITY_LABELS`/`MODALITY_OPTIONS` are duplicated** in the review screen
  rather than lifted out of `custom-exercise-form.tsx`, which is not mine to
  refactor. Worth folding into one module in a later pass.

## Unresolved

- `pnpm lint` fails on **C1's** `tests/unit/inspirations-route.test.ts:25:35`
  (`import()` type annotations are forbidden). Same pattern I hit; the fix is a
  top-level `import type * as X from "…"` and `importOriginal<typeof X>()`. C1
  has been told. Nothing in my files fails lint.
- The two browser journeys are written and never executed, as instructed. They
  are the highest-value thing to run next, in this order: `inspiration.spec.ts`
  first (no model, so a failure is the app's), then `inspiration-ai.spec.ts`.
- `docs/PRODUCT_SPEC.md` §21 still lists an "inspiration analyzed"
  notification as post-MVP opt-in. Correct as written — notifications did not
  ship — but it is the one inbox sentence in the spec that describes something
  that does not exist yet.

Status: DONE_WITH_CONCERNS
Summary: Inbox and review screens, library entry point, diff chip, three DOM
suites (33 tests), both browser journeys, the image's ffmpeg line and nine
documentation files are done; typecheck, the whole dom project and prettier are
clean.
Concerns/Blockers: `pnpm lint` is red on one of C1's test files (reported to
C1); the two journeys have been written but not executed.

## Follow-up: a required movement pattern on both creates

The coordinator's follow-up, in my files only. An exercise created without an
`exercise_movement_patterns` row is invisible to `findPlanningCandidates`, so an
approval could never reach a cycle — the whole point of approving it.

- `src/features/inspiration/review-screen.tsx` — both create forms gained a
  required movement-pattern select (`candidate-pattern`), options from
  `taxonomy.movementPatterns`, prefilled from `normalized.movementPatternSlug`
  when the ladder resolved one and otherwise empty with a "Choose a pattern"
  placeholder that is offered only while nothing is chosen. `canCreate` is now
  `muscleSlugs.length > 0 && pattern !== ""`, so both "Add as a new exercise"
  and "Add as a variant" stay disabled until a pattern is picked, and the
  muscle hint no longer speaks for the pattern's absence. Both decision bodies
  send `movementPatternSlug`. Helper copy: the planner places an exercise in a
  cycle by its pattern.
- `tests/dom/inspiration-review-screen.test.tsx` — the fixture taxonomy gained
  `knee-dominant` and `hip-hinge`, and the candidate's resolved pattern is now
  `knee-dominant` (a slug the catalog really mints; the old `knee-flexion` was
  not one). Both existing create assertions carry the slug; the
  unresolved-taxonomy test picks one; and two new tests: the row reads the
  resolved pattern's name with the create enabled, and with no resolved pattern
  both creates are disabled until one is chosen and the posted body carries it.
- `e2e/inspiration.spec.ts` — the create-new step picks `knee-dominant`.
- `e2e/inspiration-ai.spec.ts` — picks `loaded-carry`: the carry role the
  template plans around, written by `seed-catalog.ts` from
  `TEMPLATE_PATTERN_SLUGS`, on an exercise the stub reports as bodyweight, which
  onboarding's "select all" owns. The stub's analysis proposes no pattern
  (`movementPatternRaw` defaults to null), so this click is load-bearing rather
  than decorative.
- `docs/INSPIRATION_PIPELINE.md` and `docs/PRODUCT_SPEC.md` §19 — one sentence
  each: the pattern is required because the planner places an exercise by it.

C1's `candidateDecisionSchema` already requires `movementPatternSlug` on both
creates, so the bodies match the server as landed. `CandidateDecisionInput` in
`src/lib/inspiration/client.ts` does not list the field yet; the screen still
typechecks (the extra property is structurally assignable) and will match
exactly once C1 adds it — worth a glance at the end of the wave.

| Command                                    | Result                      |
| ------------------------------------------ | --------------------------- |
| `pnpm vitest run --project dom`            | 65 files, 659 tests passed  |
| `pnpm typecheck`                           | clean                       |
| `pnpm lint`                                | clean (C1 fixed their test) |
| `pnpm prettier --check` (my files, `docs`) | clean                       |

Status: DONE
Summary: Both create forms now require a movement pattern, prefilled from the
ladder when it resolved one; DOM tests cover prefill, the disabled gate and the
posted slug; both journeys pick a seeded slug the template plans around; two
docs say why. Typecheck, lint, the whole dom project and prettier are clean.
Concerns/Blockers: the two browser journeys are still written but not executed;
`CandidateDecisionInput` in C1's client does not yet list `movementPatternSlug`
(harmless today, worth reconciling at the end of the wave).
