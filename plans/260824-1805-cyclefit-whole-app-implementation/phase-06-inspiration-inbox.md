---
phase: 6
title: "Inspiration Inbox (M5 — post-MVP)"
status: pending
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

## Related Code Files (indicative — confirm at revision pass)

- Create: migration for inspiration tables (shapes from DATA_MODEL.md)
- Create: `src/server/media/resolvers/*` (interface + 5 resolvers),
  `src/server/media/processing/{ffmpeg.ts,frames.ts,transcript.ts,store.ts}`
- Create: `src/server/ai/schemas/media-analysis.ts`, prompts `media-v1.ts`
- Create: `src/server/services/{inspirations.ts,candidate-matching.ts}`
- Create: `src/domain/exercises/matching.ts` (ladder scoring, pure) + tests
- Create: `src/app/(app)/inspiration/*`, `src/features/inspiration/*`
- Create: `src/app/api/inspirations/*` routes
- Modify: OmniRouterGateway + FakeGateway — implement analyzeExerciseMedia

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

- [ ] Upload video → candidate → approve → exercise in KB with provenance (kind inspiration)
- [ ] URL failure degrades to upload prompt (no hard dependency on scraping)
- [ ] Matching surfaces correct existing exercise for a known duplicate (fixture)
- [ ] Approved inspiration exercise appears in next AI plan draft as sourceType "inspiration" with explanation
- [ ] Fake-gateway e2e covers the full journey; CI has no OmniRouter/FFmpeg-network dependency
- [ ] `pnpm verify` green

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

(empty)
