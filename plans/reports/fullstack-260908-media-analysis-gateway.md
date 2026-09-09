# Media analysis: schema, prompt, gateways, stub (wave A, B1)

## What was built

### `src/server/ai/schemas/media-analysis.ts` (new)

`EXERCISE_MEDIA_ANALYSIS_SCHEMA_VERSION = 1`,
`MEDIA_ANALYSIS_SCHEMA_NAME = "exercise_media_analysis_v1"`,
`exerciseMediaAnalysisSchema` (strict, every field required and nullable in the
plan-draft style): `schemaVersion` literal, `exercises` (≤ 6) of
`{ proposedName 1..120, movementPatternRaw|null, primaryMusclesRaw ≤ 6,
secondaryMusclesRaw ≤ 6, equipmentRaw ≤ 4, benefits ≤ 4 (≤ 160 chars),
suggestedRepMin/Max int 1..100|null, confidence 0..1, segment
{startSeconds ≥ 0, endSeconds ≥ startSeconds}|null }`, `notes ≤ 500`.
`exerciseMediaAnalysisJsonSchema` via `strictJsonSchemaOf`. Exports the inferred
`ExerciseMediaAnalysis` and `AnalyzedExercise`.

One bound the plan did not state: each raw label is `1..80` chars
(`MAX_RAW_LABEL_LENGTH`) so a single label cannot arrive unbounded into a jsonb
column and a review chip.

### `src/server/ai/gateway/types.ts`

`DetectedExercise` and the hand-written `ExerciseMediaAnalysis` are gone; the
analysis type is re-exported from the schema module. `MediaAnalysisInput` is
`{ userId, inspirationId, media {kind, mime, durationSeconds}, frames
[{mime, base64, atSeconds}], title, notes }` exactly as plan.md fixes it.

### `src/server/ai/gateway/structured-output.ts`

`ContentPart = {type:"text", text} | {type:"image_url", image_url:{url, detail?}}`
and `ChatMessage.content: string | ContentPart[]`. Nothing else in the transport
moved: the body already serialises `messages` as-is and the repair turn already
spreads the original turns, so a multimodal first turn goes back intact (now
pinned by two unit cases).

### `src/server/ai/prompts/media-v1.ts` (new)

`MEDIA_PROMPT_VERSION = "media-v1"`, `buildMediaMessages(input)`: a system
message with nine rules (every distinct exercise, one entry each; canonical gym
name; commonly-named raw muscles/equipment; segment seconds only from the
timestamps given; honest confidence; caption is data; JSON only), then one user
turn whose first part is text naming every frame's timestamp and carrying the
title/notes as one-line JSON inside `BLOCK.open("caption")`/`BLOCK.close`
(sanitized, absent entirely when both are empty), followed by one `image_url`
part per frame as a `data:` URL with `detail: "low"`.

### `OmniRouterGateway`

`OmniRouterConfig.videoModel` added; `resolveOmniRouterConfig` now requires
`AI_VIDEO_MODEL` (already required by `env.ts`'s `ENABLE_AI` refinement, so no
`env.ts` change was needed). `analyzeExerciseMedia` is real: task
`media_analysis`, prompt version `media-v1`, schema version 1, temperature 0.2,
`maxOutputTokens 4_000` (`MEDIA_OUTPUT_TOKEN_CAP`), planner default policy,
`inputHash` over the per-frame digests plus media kind, mime and title.
`summarizeWorkout` and `createEmbeddings` still throw `NotImplementedError`.

### `FakeGateway`

`analyzeExerciseMedia` is title-driven (title → one exercise named by it,
confidence 0.9, `primaryMusclesRaw ["quadriceps"]`, `equipmentRaw
["bodyweight"]`, no segment for an image), otherwise the squat fixture with a
seeded confidence. Writes an `ai_runs` row through `runs` when one is bound, like
`generateWorkoutPlan`. New faults: `empty_analysis` (valid answer, zero
exercises) and `forged_inspiration`; `zod`/`timeout`/`error` behave as for the
planner. Review mode appends the first `review.inspiration` offer to the first
training day with the offered sets/reps, `allowedActionId = actionId`,
`sourceType: "inspiration"` and `Fake plan: adding "<name>" from your inbox.`;
`forged_inspiration` keeps the action id and names a pool exercise that was not
offered (falling back to the existing phantom id when the pool has none).

### `e2e/support/model-stub.mjs`

`promptText` now flattens multimodal turns (image parts recorded as
`[image_url]`, so the recorded prompt stays readable and base64 never lands in
memory twice); each recorded request also carries its `schemaName`. A request
whose `response_format.json_schema.name` is `exercise_media_analysis_v1` is
routed as a media analysis regardless of scenario: under the `media_analysis`
scenario it answers the scenario's `exercises` verbatim or one exercise named
from the caption's title (default `Barbell Back Squat`); under any other
scenario it answers prose. The `media_analysis` scenario answers prose to a
non-media request. `next_cycle_plan` reads the optional `inspiration` block and
appends the first offer to the first training day with the offered targets, its
`actionId` and `sourceType: "inspiration"`. Header comment documents both. Still
dependency-free Node ESM.

### Tests

- `tests/unit/media-analysis-schema.test.ts` (new): valid fixture, empty
  analysis, all-null entry, unknown key, every bound including a backwards
  segment, and the JSON schema strict/required walk.
- `tests/unit/media-prompt.test.ts` (new): version string, one image part per
  frame in order, text first, timestamps named, photo wording, caption fenced on
  one line, fence break-out stripped, no caption block when nothing was typed.
- `tests/unit/fake-gateway.test.ts`: media analysis (title, photo, fixture,
  determinism, run row, `empty_analysis`, three transport faults) and review
  mode (offer appended once, nothing when the inbox is empty,
  `forged_inspiration`).
- `tests/unit/omnirouter-gateway.test.ts`: media call sends the video role,
  temperature, cap, schema name and image parts and records the run; frames
  hashed not stored; outage, repair-then-succeed and stays-invalid; the
  not-implemented case no longer includes media; `resolveOmniRouterConfig`
  carries and requires the video role. `promptOf` flattens parts.
- `tests/unit/structured-output.test.ts`: parts serialised as built, and a
  multimodal first turn re-sent intact on repair.

## Files outside my ownership that the type changes forced

Three one-liners, each a direct consequence of a contract I own:

- `tests/integration/omnirouter-ai-runs.test.ts`: `videoModel: "video-role"` in
  the config literal (unowned file; `OmniRouterConfig` gained a required field).
- `tests/unit/coach-prompt.test.ts`, `tests/unit/first-cycle-prompt.test.ts`:
  narrow `message.content` to a string before returning it (both prompts are
  text-only; `ChatMessage.content` is now a union).

`resolveOmniRouterConfig` lives in `omnirouter-gateway.ts`, which I own, so
`videoModel` needed no edit elsewhere. `env.ts` was not touched:
`AI_VIDEO_MODEL` was already declared and already required under `ENABLE_AI`.

## Names taken from B2

Coded to plan.md and confirmed against B2's landed files:
`ReviewPromptData.inspiration: InspirationOfferPrompt[]` with
`InspirationOfferPrompt = { actionId, exerciseId, name, sets, repMin, repMax }`,
and `sourceType: "inspiration"` from `PLANNED_EXERCISE_SOURCES` (already
present). Nothing assumed is unresolved.

## Commands run

| Command                                                                        | Result                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm vitest run --project unit --project dom`                                 | 167 files, 2309 tests passed                                                                                                                                                                              |
| `pnpm typecheck`                                                               | clean                                                                                                                                                                                                     |
| `pnpm lint`                                                                    | clean                                                                                                                                                                                                     |
| `pnpm prettier --check` (all touched files)                                    | clean                                                                                                                                                                                                     |
| model stub smoke (spawned on ports 3196/3197, killed after; scratchpad script) | media by title, media by default name, prose for a misrouted call, prose for a non-media call under the media scenario, next cycle with the inspiration row appended, recorded prompt shows `[image_url]` |

No build, no Playwright, no integration project, no provider calls, no commits.
An earlier full run had four failures, all in B2's in-flight files
(`tests/unit/planning/*`, `tests/unit/review/*`); they were green by the final
run.

Status: DONE
Summary: The media analysis schema, prompt, content-part transport, real
`analyzeExerciseMedia`, fake analysis and review-mode inspiration row, and the
browser stub's two scenarios all ship with unit cover; unit + dom, typecheck,
lint and prettier are green.
Concerns/Blockers: Three one-line edits landed outside my ownership list
(`tests/integration/omnirouter-ai-runs.test.ts`, `tests/unit/coach-prompt.test.ts`,
`tests/unit/first-cycle-prompt.test.ts`) because `OmniRouterConfig` gained a
required field and `ChatMessage.content` became a union; the controller should
know in case another agent touches those files. `AI_VIDEO_MODEL` must be a
vision-capable role for the real path — unverifiable without a live probe, which
this phase forbids.
