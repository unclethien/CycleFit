---
phase: 6
title: "Inspiration Inbox (M5 — post-MVP)"
status: completed
priority: P2
effort: "2.5w"
dependencies: [2, 5]
---

# Phase 6: Inspiration Inbox (M5 — post-MVP)

## Overview

URL/upload → media resolution → AI video analysis (FFmpeg fallback) →
exercise candidates → matching ladder → user review → Knowledge Base.
Post-MVP by user decision; architecture and tables fixed since Phase 0 docs.

## Assumptions

**(Revision-pass magnets — re-verify all at phase start; written 2026-08-24
with 4 completed phases of learnings pending.)**

- docs/INSPIRATION_PIPELINE.md design unchanged by MVP learnings.
- DATA_MODEL inspiration tables (inspirations, inspiration_media,
  inspiration_segments, exercise_candidates) still match; additive changes ok.
- AI_VIDEO_MODEL via OmniRouter accepts video input directly OR frames —
  Phase 5's live probe results say which; FFmpeg fallback assumed needed for
  at least some sources. FFmpeg added to web image (size hit accepted) or a
  compose-profile sidecar — decide at phase start.
- Instagram/TikTok URL resolution is best-effort and may be blocked; upload
  path is the reliable spine (spec: scraping never a critical dependency).
- Embeddings from Phase 2 backfilled; matching ladder can use pgvector.
- Cheap-70% fallback pre-approved (decision report): URL + manual title →
  embedding match → approval, if video analysis proves low-value or brittle.

## Requirements

- Functional: `/inspiration` route (paste URL, upload video/image, status
  list); resolver chain (Instagram/TikTok/YouTube/Generic/Upload) with
  graceful URL-failure → upload prompt; persistent media under
  MEDIA_STORAGE_PATH; processing pipeline with status transitions
  (pending→processing→needs_review/failed); ExerciseMediaAnalysis via
  AI_VIDEO_MODEL (Zod, untrusted); candidate records with segments; matching
  ladder (normalize → exact → alias → fuzzy → structured → pgvector) with
  ranked match_results; review UI (link existing / create variant / create
  new / reject) — approval writes to exercises + exercise_sources
  (kind inspiration) + aliases/variants as chosen; approved exercises become
  eligible for allowed-action `introduce_inspiration_exercise` (Phase 5 gate
  already validates eligibility).
- Non-functional: processing async (in-process queue table poll or simple
  worker route — NO new infra like Redis); uploads size-limited; media never
  in Postgres.

## Architecture

Per docs/INSPIRATION_PIPELINE.md. Processing runs server-side triggered on
submission + a drain endpoint; status polled by TanStack Query. analyzeExerciseMedia
lands in both gateways (Fake returns fixture analyses for tests/e2e).

## Related Code Files (revised 2026-09-08 — see the child plan for ownership)

- Create: `src/server/db/schema/inspirations.ts`, `drizzle/0018_inspiration-inbox.sql`
- Create: `src/lib/inspiration/contract.ts` (statuses, caps, match results,
  wire schemas), `src/lib/inspiration/client.ts`
- Create: `src/server/media/store.ts`,
  `src/server/media/resolvers/{types,public-url,generic,youtube,tiktok,instagram,index}.ts`,
  `src/server/media/processing/{frames,ffmpeg}.ts` (no transcript module —
  deferred, see Revision Log)
- Create: `src/server/ai/schemas/media-analysis.ts`, prompts `media-v1.ts`
- Create: `src/server/repositories/inspirations.ts`,
  `src/server/services/inspirations.ts` (matching lives in the service; no
  separate `candidate-matching.ts`)
- Create: `src/domain/exercises/matching.ts` (ladder scoring, pure) + tests
- Create: `src/app/(app)/inspiration/*`, `src/features/inspiration/*`
- Create: `src/app/api/inspirations/*` routes
- Modify: OmniRouterGateway + FakeGateway — implement `analyzeExerciseMedia`;
  `structured-output.ts` content parts; `e2e/support/model-stub.mjs`
- Modify: `allowed-actions.ts`, `validate-next-cycle.ts` (gate 13),
  `next-cycle-v1.ts`, `diff-plan.ts`, `cycle-review.ts`, `ai-next-cycle.ts`,
  `cycle-activation.ts`, `repositories/exercises.ts`
- Modify: `src/app/media/[...path]/route.ts`, `src/server/media/serve.ts`,
  `src/app/sw.ts`, `Dockerfile`, `playwright.config.ts`,
  `e2e/support/reset-database.ts`

## Implementation Steps

1. Revision pass first (mandated): re-verify every assumption above against
   shipped Phases 1-5; update this file before coding.
2. Tables + upload path + media store + `/inspiration` list UI (upload-only
   spine working end-to-end with Fake analysis).
3. Resolver chain (YouTube/Generic first — most reliable; Instagram/TikTok
   best-effort last).
4. FFmpeg fallback (frames + transcript when direct video unsupported).
5. Real AI analysis via AI_VIDEO_MODEL; segments + candidates.
6. Matching ladder + review UI + approval writes (never auto-insert).
7. Wire approved inspiration into Phase 5 planner input (approved list) +
   allowed-actions eligibility.
8. Tests: resolver fallback, pipeline status machine, matching ladder
   (fixtures for each rung), approval writes, injection resistance (malicious
   caption text in fixture), e2e submit→review→approve→appears-in-library.

## Success Criteria

- [x] Upload video → candidate → approve → exercise in KB with provenance (kind inspiration) — integration (`tests/integration/inspirations.test.ts`, injected ffmpeg runner) and the browser journey with an image; one real ffmpeg extraction in the unit suite when ffmpeg is installed.
- [x] URL failure degrades to upload prompt (no hard dependency on scraping) — resolver unit tests, integration, `e2e/inspiration.spec.ts`.
- [x] Matching surfaces correct existing exercise for a known duplicate (fixture) — `tests/unit/exercise-matching.test.ts`, and the link outcome in the browser.
- [x] Approved inspiration exercise appears in next AI plan draft as sourceType "inspiration" with explanation — `tests/integration/ai-next-cycle.test.ts`, gate 13 cross-check, `e2e/inspiration-ai.spec.ts` ("From your inbox").
- [x] Fake-gateway e2e covers the full journey; CI has no OmniRouter/FFmpeg-network dependency — stub-backed `chromium-ai` project; tests inject fetch, DNS and the ffmpeg runner.
- [x] `pnpm verify` green — its components run individually on `10be360`: format:check, lint, typecheck, unit + dom, integration, and the Next build in a throwaway worktree (the repository itself hosts the user's `next dev`).

## Risk Assessment

- **Video AI quality/cost unknown**: signal = low-confidence candidates
  dominate; response = cheap-70% fallback path (pre-approved) — manual title +
  embedding match; keep pipeline, skip video analysis.
- **Resolver brittleness**: Instagram/TikTok breakage expected; upload spine
  means feature stays useful; never let resolver failures block review of
  already-stored media.
- **FFmpeg image bloat**: signal = image size complaint on TrueNAS; response =
  compose profile sidecar.

## Revision Log

### 2026-09-08 — revision pass; child plan opened

Every assumption above was re-checked against the shipped Phases 1–5 and the
result recorded in the child plan
[`260908-2226-inspiration-inbox`](../260908-2226-inspiration-inbox/plan.md)
(four phases, two parallel waves). What changed:

- **Model input is frames, not video.** No live probe of `AI_VIDEO_MODEL` was
  run in Phase 5 (the live smoke test is the user's to run), so the pipeline
  sends up to six ffmpeg-extracted frames as image content parts through the
  existing `callForJson` path. Direct video input can be added behind the same
  `analyzeExerciseMedia` signature later.
- **Transcript extraction is deferred.** It needs a speech model the gateway
  does not expose; the plan records it as a follow-up instead of a stub.
- **ffmpeg ships in the web image** (`apt-get` in the runner stage); the
  sidecar profile stays the documented fallback for image-size complaints.
- **Resolvers are narrowed to what can be honest without scraping:**
  generic public URL (fetch with size and type caps, private hosts refused),
  YouTube (oEmbed title, then upload prompt), TikTok and Instagram (upload
  prompt). Failure always degrades to `needs_upload`.
- **Tables match DATA_MODEL with additive columns** (`resolver`,
  `needs_upload`, `size_bytes`, `position`, nullable `ai_run_id`); enums added
  for the statuses. Migration `0018`, applied only after a dev dump.
- **Processing is claim-and-drain from a signed-in route**, matching the
  existing workout-ops pattern; no worker process.
- **AI off** yields a `needs_review` row with no candidates; the user names the
  exercise and the ladder matches it — this is the pre-approved cheap-70%
  fallback, so it is the baseline path rather than a contingency.
- **Private media serving:** inspiration uploads are served with an ownership
  check and `private` caching, excluded from the service worker's media cache.
- `plannedExerciseSource` already includes `inspiration` and gate 13 already
  refuses it; the child plan turns the refusal into a real check against the
  approved offer.

### 2026-09-09 — child plan shipped

Commits `c0561c4` (schema, migration 0018, gateway, gates) and `10be360`
(service, routes, screens, journeys, docs), plus the e2e reset fix that
followed. Every criterion above is ticked from the child plan's evidence.
Deliberately not done: transcript extraction, direct video input to the model,
Instagram/TikTok media fetching (upload prompt instead), a Docker image build,
and a Docker image run. The vision role was probed later the same day through
the real `analyzeExerciseMedia` path against OmniRouter: `agy/gemini-3.8-flash-medium`
and `-low` both returned a strict-schema Barbell Bench Press analysis (30 s and
65 s); `.env.local` now names the medium variant as `AI_VIDEO_MODEL`. Created exercises need a movement pattern chosen at approval so the
planner can place them; the review offer lists rep-based modalities only.
