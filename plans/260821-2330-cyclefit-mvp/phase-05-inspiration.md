# Phase 5 — Inspiration Inbox

## Context links

- Parent plan: [`plan.md`](plan.md)
- Decision record: [`docs/IMPLEMENTATION_PLAN.md`](../../docs/IMPLEMENTATION_PLAN.md) — D7 (matching ladder), D9 (pg-boss), D10 (upload fallback), plus brief §26–32
- Depends on: Phase 1 (taxonomy + matching ladder), Phase 4 (gateway + untrusted-output discipline)
- Blocks: Phase 6 (approved inspiration exercises feed rotation)

## Overview

- **Date:** 2026-08-21
- **Description:** Save exercises found on social media: submit a URL or upload media, process it on a Postgres-backed queue, analyze it with the video model, normalize against the local taxonomy, match against known exercises, and let the user approve candidates.
- **Priority:** P2
- **Effort:** 20h
- **Implementation status:** pending
- **Review status:** not reviewed

## Key insights

- **A resolver failure is a normal outcome, not an error** (D10). There is no lawful reliable API for Reel or TikTok media; those resolvers will break on the platforms' schedule. So the inspiration is stored with its URL and metadata, marked `needs_upload`, and the UI asks for a file. A resolver failure must **never** fail the job.
- **Long-running work cannot live in a request** — this was the hole in the brief (§29 describes a pipeline with no execution model). `pg-boss` gives retries, backoff, visibility timeouts, and stuck-job recovery on Postgres, with no second datastore and no Redis.
- **`pg_trgm` is the baseline matching rung, not pgvector.** Matching must work with AI entirely off; the vector rung is skipped when no embeddings exist for the configured model.
- **Never auto-create a canonical exercise from AI output** (brief §31). Approval is always a human act; the four outcomes are Link / New variant / New exercise / Reject.
- AI-detected muscles, equipment, and movement patterns are normalized through `resolveTerm` into the existing controlled taxonomy. Unmapped values surface in the review UI as unmapped — they never silently mint terms.
- Captions and transcripts are the highest-risk prompt-injection surface in the product. They reuse Phase 4's fencing helper.
- Polling should be modest: server-provided completion state with a reasonable refetch interval, not a tight poll (brief §26).

## Requirements

1. `inspirations`, `inspiration_media`, `inspiration_segments`, `exercise_candidates`, `exercise_sources`; statuses `pending|processing|needs_review|needs_upload|approved|rejected|failed`.
2. `pg-boss` queue + worker; job types for resolve, extract, analyze, match.
3. `MediaResolver` registry: YouTube (oEmbed), Instagram, TikTok, generic URL, uploaded video, uploaded image — all URL resolvers best-effort, degrading to `needs_upload`.
4. Media storage under `MEDIA_STORAGE_PATH` with size and MIME limits; ffmpeg frame extraction; optional transcript.
5. `analyzeExerciseMedia` → brief §30 structured output, Zod-validated, taxonomy-normalized.
6. Matching ladder per D7 → ranked candidate matches.
7. Candidate review UI (TanStack Table is appropriate here) with Link / New variant / New exercise / Reject.
8. `exercise_variants` relationship table (brief §32) — variants are relationships, not name suffixes.
9. `/inspiration` route with processing state via TanStack Query.
10. `INSPIRATION_PIPELINE.md` grown; ADRs 0009, 0010 finalized.
11. Approved inspiration exercises become plannable.

## Architecture

```
POST /api/inspirations  (URL or upload)
   ↓ insert inspirations(status=pending) + enqueue                       ← pg-boss (D9)
worker (instrumentation.ts)
   ├─ resolve   → MediaResolver registry; failure ⇒ status=needs_upload  ← D10, NOT a job failure
   ├─ extract   → ffmpeg frames (+ optional transcript), metadata
   ├─ analyze   → AiGateway.analyzeExerciseMedia (AI_VIDEO_MODEL)
   │                ↓ Zod → resolveTerm normalization (unmapped kept visible)
   └─ match     → exact → alias → pg_trgm → pgvector(optional)   ← D7
   ↓
exercise_candidates(status=needs_review)
   ↓ user: Link | New variant | New exercise | Reject      ← never automatic (§31)
exercises / exercise_variants
```

## Related code files

| Path | Action | Purpose |
|---|---|---|
| `src/server/db/schema/inspiration.ts` | create | Inspirations, media, segments, candidates, sources |
| `src/server/db/schema/exercise-variants.ts` | create | Variant relationships (brief §32) |
| `src/server/jobs/boss.ts` | create | pg-boss init, shared connection |
| `src/instrumentation.ts` | create | Start worker once per process |
| `src/server/jobs/handlers/{resolve,extract,analyze,match}.ts` | create | Job handlers, each idempotent |
| `src/server/media/resolvers/types.ts` | create | `MediaResolver` interface + registry |
| `src/server/media/resolvers/{youtube,instagram,tiktok,generic,upload}.ts` | create | Best-effort resolvers |
| `src/server/media/processing/{store,frames,metadata,transcript}.ts` | create | Storage, ffmpeg, metadata, optional transcript |
| `src/server/ai/schemas/media-analysis.ts` | create | Zod for brief §30 output |
| `src/server/ai/prompts/media.ts` | create | Prompt + fenced caption/transcript (reuses Phase 4 fence) |
| `src/domain/exercises/match-candidates.ts` | create | Ladder orchestration, pure where possible |
| `src/server/services/inspiration-service.ts` | create | Submit, status, approve/reject |
| `src/app/api/inspirations/route.ts` | create | `POST` submit, `GET` list |
| `src/app/api/inspirations/[id]/route.ts` | create | `GET` status + detail |
| `src/app/api/inspirations/[id]/upload/route.ts` | create | `POST` upload (size/MIME limits) |
| `src/app/api/candidates/[id]/route.ts` | create | `POST` approve/reject with outcome |
| `src/features/inspiration/*` | create | Submit form, status cards, candidate table |
| `src/app/(app)/inspiration/page.tsx` | create | Route |
| `tests/unit/match-candidates.test.ts` | create | Ladder order; trigram works with AI off |
| `tests/unit/media-normalize.test.ts` | create | AI terms → taxonomy; unmapped stay unmapped |
| `tests/integration/resolver-failure.test.ts` | create | Failure ⇒ `needs_upload`, job succeeds |
| `tests/integration/candidate-approval.test.ts` | create | No canonical exercise from AI alone |
| `e2e/inspiration.spec.ts` | create | Flows 13–15 |
| `docs/INSPIRATION_PIPELINE.md` | modify | Grow from stub |
| `docs/DECISIONS/0009-*.md`, `0010-*.md` | modify | Finalize D9, D10 ADRs |

## Implementation steps

1. **Schema.** Inspirations + media + segments + candidates + sources, statuses as `text` + `CHECK` (D2: no enums). `exercise_variants` relationship table.
2. **Queue.** `pg-boss` on the existing Postgres; worker started from `instrumentation.ts` exactly once per process. Every handler idempotent and safe to retry. Document that the worker runs in the `web` container — **no** separate service (brief §7).
3. **Resolver registry.** `canHandle(url)` + `resolve(url)`. YouTube via oEmbed for metadata. Instagram/TikTok best-effort. Generic URL direct fetch with content-type and size checks. **Resolver failure sets `needs_upload` and returns success** — the job did its job.
4. **Storage + extraction.** Store under `MEDIA_STORAGE_PATH` (Compose volume from Phase 0) with enforced size and MIME allowlists and randomized filenames. ffmpeg extracts representative frames; metadata (duration, dimensions); transcript optional and skipped when unavailable.
5. **Analysis.** `analyzeExerciseMedia` using `AI_VIDEO_MODEL`: direct video when the model supports it, otherwise frames + transcript (brief §29). Zod-validate brief §30 output. Caption/transcript go in the fenced data section.
6. **Normalization.** Map detected muscles/equipment/movement patterns through `resolveTerm`. Unmapped values are recorded and shown as unmapped in review — never auto-minted as terms.
7. **Matching.** Ladder per D7: exact name → alias → `pg_trgm` → pgvector when embeddings exist for the configured model. Emit ranked candidates with scores and the rung that matched, so the UI can explain itself.
8. **Review UI.** `/inspiration`: submit form (URL or file), processing-state cards with modest refetch, and a candidate table (TanStack Table is justified here — tabular comparison of many candidates). Four outcomes wired.
9. **Approval.** Link → attach `exercise_sources` row. New variant → create exercise + `exercise_variants` edge to the parent. New exercise → create canonical with `source='inspiration'`. Reject → status `rejected`. All transactional; all user-initiated.
10. **Plannability.** Approved inspiration exercises become selectable by the planner (feeds Phase 6 rotation) and appear in the library with their source.
11. **Docs.** Grow `INSPIRATION_PIPELINE.md` incl. the honest statement that Instagram/TikTok auto-fetch is best-effort and expected to break. Finalize ADRs 0009, 0010.

## Todo list

- [ ] Inspiration schema + `exercise_variants` + statuses as text+CHECK
- [ ] pg-boss + worker from `instrumentation.ts`, idempotent handlers
- [ ] Resolver registry: YouTube oEmbed, Instagram, TikTok, generic, upload
- [ ] Resolver failure ⇒ `needs_upload`, job still succeeds (D10)
- [ ] Media storage with size/MIME limits + ffmpeg frames + metadata
- [ ] `analyzeExerciseMedia` + Zod §30 + fenced caption/transcript
- [ ] Taxonomy normalization; unmapped stay visible, never auto-minted
- [ ] Matching ladder (trgm baseline, vector optional)
- [ ] `/inspiration` UI: submit, status, candidate table (TanStack Table)
- [ ] Four approval outcomes, transactional, user-initiated only
- [ ] Approved inspiration plannable + `INSPIRATION_PIPELINE.md` + ADRs

## Success criteria

- Submitting a YouTube URL yields metadata and reaches `needs_review` (or `needs_upload`, honestly).
- **Every resolver failing still leaves the feature fully usable by upload** — the headline criterion for D10.
- A resolver failure does not mark the job failed and does not surface as an app error.
- Uploading a video produces frames and a candidate set.
- No canonical exercise is ever created from AI output alone (integration test attempts it and fails).
- Detected terms outside the taxonomy appear as unmapped; `taxonomy_terms` gains no AI-minted rows without user approval.
- Matching works with `ENABLE_AI=false` via alias + trigram.
- Approving Link / New variant / New exercise produces the right rows, with `exercise_variants` edges for variants.
- An approved inspiration exercise is selectable by the planner.
- Injected instructions in a caption do not change pipeline behaviour (test).
- e2e flows 13–15 green. `pnpm verify` + `pnpm test:integration` green.

## Risk assessment

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Instagram/TikTok resolvers break | **Near-certain, by design** | Low | Upload fallback is the primary path; failure is a normal outcome; no test depends on live fetch |
| Resolver failure fails the job | Medium | High | Explicit success criterion + integration test |
| ffmpeg missing in the image | Low | High | Installed in Phase 0 runtime stage; smoke-check at worker start |
| Unbounded media growth | Medium | Medium | Size/MIME limits, per-user quota, documented retention in BACKUP_RESTORE |
| Malicious upload (zip bomb, crafted media) | Medium | High | MIME allowlist, size cap, ffmpeg timeouts + resource bounds, never execute uploaded content |
| Video-model output quality poor | Medium | Medium | Confidence scores surfaced; human approval mandatory; low-confidence sorted last |
| Prompt injection via caption/transcript | Medium | High | Reuse Phase 4 fencing; test |
| Worker duplicated across processes | Medium | Medium | Single init in `instrumentation.ts`; pg-boss locking; idempotent handlers |
| pgvector rung silently required | Low | Medium | Ladder skips it when no embeddings exist for the model; trgm test with AI off |

## Security considerations

- Uploads are untrusted binaries: MIME allowlist, size caps, randomized server-side filenames, stored outside the web root, never executed, served only through an authenticated, ownership-checked route.
- ffmpeg runs with timeouts and bounded resources; a crafted file must not hang or exhaust the worker.
- URL resolvers fetch remote content — **SSRF risk**. Block private/loopback/link-local ranges and cloud metadata endpoints, cap redirects, cap response size, enforce timeouts.
- Captions and transcripts are data, never instructions (§52); reuse the tested fencing helper.
- AI output is `unknown` until Zod-parsed; no returned string is used as an id or a path.
- Media paths are never user-controlled; no path traversal reachable from any request field.
- Inspirations are user-scoped; another user's inspiration or candidate id returns 404.
- Rate-limit submissions and uploads to bound queue and storage abuse.

## Next steps

Phase 6 — [Exercise refresh](phase-06-exercise-refresh.md). Consumes approved inspiration exercises as
rotation candidates.
