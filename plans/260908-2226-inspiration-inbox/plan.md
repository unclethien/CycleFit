---
title: "Inspiration inbox"
description: "Save an exercise from a video, photo or link, let the model or the user name it, match it against the knowledge base, approve it into the library with provenance, and let the next AI plan add it."
status: completed
priority: P1
effort: "5d"
tags: [inspiration, media, ai, matching, m5]
created: 2026-09-08
parent: ../260824-1805-cyclefit-whole-app-implementation/phase-06-inspiration-inbox.md
---

# Inspiration inbox

Child plan of the whole-app plan's
[Phase 6: Inspiration Inbox (M5)](../260824-1805-cyclefit-whole-app-implementation/phase-06-inspiration-inbox.md).
It follows the review-driven AI next cycle
(`plans/260908-1827-review-driven-ai-next-cycle/`), which left gate 13
refusing `sourceType: "inspiration"` outright and the
`introduce_inspiration_exercise` action permanently blocked because nothing fed
them. This plan builds what feeds them.

## Overview

**Outcome.** A signed-in user opens `/inspiration`, pastes a link or uploads a
video or photo from their phone, and the entry is queued, analysed and brought
back as one or more exercise candidates with a ranked list of knowledge-base
matches. The user links a candidate to an existing exercise, creates it as a
variant of one, creates it as a new exercise with inspiration provenance, or
rejects it. Nothing reaches the `exercises` table without that decision. An
approved exercise then becomes an unblocked `introduce_inspiration_exercise`
offer on the next cycle review, the AI planner may add it once per plan week
with `sourceType: "inspiration"`, gate 13 checks it against the approved set,
and the plan diff says it came from the inbox. With `ENABLE_AI=false` the inbox
still works: media is stored, the user names the exercise, and the matching
ladder and the four review outcomes run unchanged.

**Constraints.** One additive migration creating the four inspiration tables
(`docs/DATA_MODEL.md` "Domain: inspiration", shape fixed since Phase 0, with
the additive columns named below); the dev database is dumped before it is
applied. Media bytes live under `MEDIA_STORAGE_PATH`, never in Postgres. No new
infrastructure: processing is a claim-and-drain worker route, no Redis, no
second service. No provider or model change and no live probe: the model
receives sampled frames as image parts over the OpenAI-compatible request the
gateway already makes, so the transport, repair pass and `ai_runs` accounting
stay as they are; `AI_VIDEO_MODEL` must simply be a vision-capable role.
FFmpeg is added to the web image and invoked through `execFile`; no npm
dependency. Scraping is never a critical dependency: a link that cannot be
resolved asks for an upload instead of failing. CI makes no provider calls and
never reaches the network from a resolver. Untrusted text (title, notes,
caption) is fenced as data. Plan and phase labels stay out of code, tests and
commits.

**Non-goals.** Audio transcripts (the gateway has no transcription role and
adding one is a model change; recorded as deferred in the pipeline doc).
Direct video upload to the model (unproven without a live probe; frames are the
path, and a capability flag can add it later). Downloading platform video from
Instagram, TikTok or YouTube (needs a scraper binary or an app token; those
resolvers fetch a title where a public oEmbed endpoint exists and then ask for
an upload). Push notifications for "inspiration analysed" (M6). Deterministic
next cycle adding inspiration exercises (it applies only progression decisions;
the user can add one in the editor). Phone verification, live model
verification, deployment, and the parent phase's real-data criteria.

## Revision pass (2026-09-08)

The parent phase mandated re-verifying its 2026-08-24 assumptions before code.

| Assumption                                             | Finding                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `INSPIRATION_PIPELINE.md` unchanged by MVP learnings   | Architecture holds. Two corrections: frames-as-images is the default model input, not a fallback, and transcripts are deferred (no transcription role exists). The doc is rewritten to what ships in phase 4.                                                                                                                    |
| DATA_MODEL inspiration tables still match              | Unchanged and unbuilt. Additive columns: `inspirations.resolver`, `inspirations.needs_upload`; `inspiration_media.size_bytes`; `exercise_candidates.position`, and `exercise_candidates.ai_run_id` nullable so a user-named candidate (AI off, or analysis failed) can exist. `ai_runs.task` already carries `media_analysis`.   |
| `AI_VIDEO_MODEL` accepts video directly or frames      | No live probe was run in Phase 5 and none may be run here. Frames as `image_url` parts are the only input shape every OpenAI-compatible vision model accepts, so that is the input. `OmniRouterGateway.analyzeExerciseMedia` is a `NotImplementedError` stub today; the `ChatMessage` type is text-only and gains content parts. |
| FFmpeg in web image or sidecar — decide at phase start | Web image (`apt-get install ffmpeg` in the runner stage). ARCHITECTURE.md already says so; a sidecar would be a second service, which PRODUCT_SPEC §6 forbids without a documented need. Locally `ffmpeg` 8.1 is on PATH.                                                                                                        |
| Instagram/TikTok resolution best-effort, upload spine  | Confirmed and narrowed: `generic` fetches a direct media URL (public hosts only, capped); `youtube` and `tiktok` fetch a title from oEmbed then ask for an upload; `instagram` asks for an upload immediately. Upload is the spine and the only path the browser journeys exercise.                                              |
| Embeddings backfilled; ladder can use pgvector         | `searchByEmbedding` and `createEmbeddings` exist behind `ENABLE_EMBEDDINGS`. The vector rung runs when that flag is on and is recorded as skipped otherwise; the ladder never depends on it.                                                                                                                                     |
| Cheap-70% fallback pre-approved                        | It is the AI-off path of this plan rather than an alternative to it: upload or link, name the exercise, ladder match, approve. Nothing is cut to reach it.                                                                                                                                                                       |

Two facts from the code that shape the design: `/media/<path>` is served
`public, immutable` and cached first by the service worker, which PWA.md says
stops being acceptable the moment private per-user media is served — so
inspiration media is served with an ownership check and a private cache header,
and excluded from the worker's media cache. And `createCustomExercise` already
writes a hand-authored exercise with muscles and equipment in one transaction;
the approval outcomes reuse its insert with an inspiration source row instead
of the singleton `user` source.

## Goals

| #   | Goal                                                                                                                                 | Priority |
| --- | ------------------------------------------------------------------------------------------------------------------------------------ | -------- |
| 1   | Upload or link → stored media → analysed (model on) or awaiting a name (model off) → candidates with ranked matches → needs review.  | P1       |
| 2   | Link, create variant, create new and reject each write exactly the rows the pipeline doc names; nothing is inserted without a click. | P1       |
| 3   | A link that cannot be resolved degrades to an upload prompt; a public direct media URL resolves; private hosts are refused.          | P1       |
| 4   | An approved exercise unblocks `introduce_inspiration_exercise`; the AI draft may add it; gate 13 verifies it; the diff names it.     | P1       |
| 5   | Browser journeys cover submit → review → approve → library (AI off) and the model-stub path through to the planned cycle.            | P1       |
| 6   | Docs describe what shipped: pipeline, data model, gateway, safety, spec journeys 19–21, deployment notes.                            | P2       |

## Design

### Shared contract (`src/lib/inspiration/contract.ts`, phase 1 A2)

```ts
export const INSPIRATION_STATUSES = [
  "pending",
  "processing",
  "needs_review",
  "approved",
  "rejected",
  "failed",
] as const;
export const CANDIDATE_STATUSES = [
  "pending_review",
  "linked",
  "created_new",
  "created_variant",
  "rejected",
] as const;
export const INSPIRATION_RESOLVERS = [
  "instagram",
  "tiktok",
  "youtube",
  "generic",
  "upload",
] as const;
export const INSPIRATION_MIME_TYPES = {
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
} as const;
export const MAX_VIDEO_UPLOAD_BYTES = 60 * 1024 * 1024;
export const MAX_IMAGE_UPLOAD_BYTES = 12 * 1024 * 1024;
export const MAX_URL_MEDIA_BYTES = 40 * 1024 * 1024;
export const MAX_CANDIDATES_PER_INSPIRATION = 6;
export const MATCH_RESULTS_SCHEMA_VERSION = 1;
export const MATCH_RUNGS = ["exact", "alias", "fuzzy", "structured", "vector"] as const;

export const matchResultsSchema = z.strictObject({
  schemaVersion: z.literal(1),
  rungs: z.array(
    z.strictObject({
      rung: z.enum(MATCH_RUNGS),
      outcome: z.enum(["hit", "miss", "skipped"]),
      matches: z
        .array(
          z.strictObject({ exerciseId: z.string(), score: z.number().min(0).max(1) }),
        )
        .max(5),
    }),
  ),
  ranked: z
    .array(
      z.strictObject({
        exerciseId: z.string(),
        score: z.number().min(0).max(1),
        rung: z.enum(MATCH_RUNGS),
        confident: z.boolean(),
      }),
    )
    .max(10),
  confident: z.boolean(),
});
export const normalizedCandidateSchema = z.strictObject({
  name: z.string(),
  slug: z.string(),
  movementPatternSlug: z.string().nullable(),
  primaryMuscleSlugs: z.array(z.string()),
  secondaryMuscleSlugs: z.array(z.string()),
  equipmentSlugs: z.array(z.string()),
  unresolved: z.array(
    z.strictObject({
      field: z.enum([
        "movementPattern",
        "primaryMuscle",
        "secondaryMuscle",
        "equipment",
      ]),
      value: z.string(),
    }),
  ),
});
// Failure reasons on `inspirations.failure_reason` (text column, enum here):
export const INSPIRATION_FAILURE_REASONS = [
  "media_unreadable",
  "ffmpeg_unavailable",
  "analysis_failed",
  "analysis_invalid",
  "analysis_empty",
] as const;
// analysis_* leave the entry in needs_review with no candidates (AI_ARCHITECTURE fallback); the other two land it in failed.
```

List and detail wire shapes (zod, parsed by the client):

```ts
inspirationListItemSchema = { id, status, title: string|null, sourceUrl: string|null, resolver: enum|null,
  needsUpload: boolean, failureReason: enum|null, createdAt: string,
  media: { kind: "video"|"image", url: string /* /media/inspirations/<id>/<file> */, durationSeconds: number|null, width: number|null, height: number|null } | null,
  candidates: { total: number, pendingReview: number } }
inspirationDetailSchema = listItem & { notes: string|null, candidates: candidateSchema[] }
candidateSchema = { id, position, status, proposedName, movementPatternRaw, primaryMusclesRaw: string[], secondaryMusclesRaw, equipmentRaw,
  benefits: string[], suggestedRepMin, suggestedRepMax, confidence: number, segment: {startSeconds,endSeconds}|null,
  normalized: normalizedCandidateSchema|null, matchResults: matchResultsSchema|null, fromModel: boolean /* ai_run_id !== null */,
  resolvedExercise: { id, name, slug }|null, decidedAt: string|null,
  matchedExercises: { id, name, slug }[] /* names for every exerciseId in matchResults.ranked, so the screen renders nothing it has to fetch */ }
```

### Schema (phase 1 A1) — `src/server/db/schema/inspirations.ts`, migration `drizzle/0018_inspiration-inbox.sql`

Exactly the DATA_MODEL tables plus the additive columns from the revision pass.
`inspirations`: `user_id` cascade, `status` enum, `source_url`, `title`,
`notes`, `failure_reason` text, `resolver` text nullable, `needs_upload` bool
default false, timestamps, index `(user_id, created_at desc)`.
`inspiration_media`: one row per inspiration (unique `inspiration_id`),
`storage_path` relative to the media root
(`inspirations/<inspirationId>/<sha256 first 16 hex>.<ext>`), `mime`,
`size_bytes`, `duration_seconds`, `width`, `height`, `source` enum.
`inspiration_segments` as documented. `exercise_candidates` as documented with
`ai_run_id` nullable, `segment_id` set null on delete, `resolved_exercise_id`
set null on delete, `position` int, `confidence numeric(3,2)`, `normalized`
and `match_results` jsonb nullable. Enums: `inspiration_status`,
`inspiration_media_kind`, `inspiration_media_source`,
`exercise_candidate_status`. Generated with `pnpm db:generate`; applied by the
controller after a dev dump.

### Media store and serving (phase 1 A1)

`src/server/media/store.ts`: `writeInspirationMedia({ root, inspirationId, bytes, mime })`
→ `{ storagePath, sizeBytes, sha256 }` (extension from `INSPIRATION_MIME_TYPES`,
directory created, write to a temp name then rename);
`removeInspirationMedia({ root, inspirationId })`. `serve.ts` `CONTENT_TYPES`
gains `.mov` (`video/quicktime`) and `.webm`. The media route treats a path
whose first segment is `inspirations` as private: it looks the inspiration up
by the second segment, refuses (404) unless `user_id` is the session user, and
answers `Cache-Control: private, max-age=86400` instead of `public, immutable`.
`src/app/sw.ts` excludes `/media/inspirations/` from the `cyclefit-media`
cache-first route (network only), with the unit test extended.

### Repository (phase 1 A1) — `src/server/repositories/inspirations.ts`

`createInspiration(tx, { userId, sourceUrl, title, resolver, needsUpload })`,
`attachMedia(tx, { inspirationId, kind, storagePath, mime, sizeBytes, durationSeconds, width, height, source })`
(replaces an existing row), `setInspirationStatus(tx, id, status, { failureReason? })`,
`claimNextPending(userId, now)` — one `UPDATE … WHERE id = (SELECT id FROM inspirations WHERE user_id = $1 AND ((status = 'pending' AND needs_upload = false AND EXISTS media) OR (status = 'processing' AND updated_at < now - 10 min)) ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING …`,
`insertCandidates(tx, rows[])`, `insertSegments(tx, rows[])`,
`updateCandidateMatching(tx, candidateId, { normalized, matchResults })`,
`decideCandidate(tx, candidateId, { status, resolvedExerciseId, decidedAt })`,
`rollUpInspirationStatus(tx, inspirationId)` (approved when any candidate is
linked/created; rejected when every candidate is rejected; otherwise
needs_review), `listInspirations(userId)`, `findInspiration(userId, id)`,
`findInspirationOwner(id)`, `deleteInspiration(tx, userId, id)`,
`findCandidate(userId, candidateId)`, and
`listApprovedInspirationExercises(userId, tx?)` →
`{ exerciseId, name, suggestedRepMin, suggestedRepMax, decidedAt }[]` for
candidates in `linked | created_new | created_variant` whose resolved exercise
has no `planned_exercises` row in a cycle whose `starts_on >= decided_at::date`
(newest approval per exercise wins). Every read parses jsonb through the
contract schemas and returns `null` for a column that does not parse, never a
throw.

### Matching ladder (phase 1 A2) — `src/domain/exercises/matching.ts`, pure

```ts
type CatalogExercise = { id; name; slug; aliases: string[] /* normalized */; movementPatternSlugs: string[]; primaryMuscleSlugs: string[]; equipmentSlugs: string[] };
type MatchingTaxonomy = { muscles: { slug; name }[]; equipment: { slug; name }[]; movementPatterns: { slug; name }[] };
normalizeCandidate(raw, taxonomy): NormalizedCandidate   // rung 1
matchCandidate(normalized, catalog, { vector: { exerciseId; score }[] | null }): MatchResults  // rungs 2–6
```

Normalization lowercases, strips punctuation and collapses whitespace the way
`normalizeAlias` in `src/server/imports/exercise-database/normalize.ts` does
(import it; do not restate), then maps raw muscle, equipment and pattern
strings onto taxonomy slugs by exact normalized name, then by a small synonym
table in the module (quads → quadriceps, glutes → gluteus maximus, lats →
latissimus dorsi, pecs/chest → the chest region, hams → hamstrings, dumbbells
→ dumbbell, kettlebells → kettlebell, body weight/none → bodyweight, and so
on), leaving anything else in `unresolved`. Rungs: `exact` (normalized name
equals a catalog name or slug), `alias` (equals a normalized alias), `fuzzy`
(Dice coefficient over character bigrams of names and aliases; confident ≥
0.85, listed ≥ 0.6, top 5), `structured` (0.4 × pattern match + 0.4 × Jaccard
of primary muscles + 0.2 × Jaccard of equipment; confident ≥ 0.75, listed ≥
0.4, top 5), `vector` (the injected cosine scores; confident ≥ 0.85, top 5;
`skipped` when `vector` is null). The ladder stops at the first confident rung
and records the remaining rungs as `skipped`; `ranked` merges every listed
match keeping the best score per exercise, `confident` is true when any rung
hit.

### Resolvers (phase 1 A2) — `src/server/media/resolvers/`

`public-url.ts`: `parsePublicHttpUrl(text)` (http/https only, no credentials,
no literal IP, no `localhost`/`.local`/`.internal`) and
`assertPublicAddress(hostname, lookup)` refusing loopback, private (10/8,
172.16/12, 192.168/16), link-local 169.254/16, ULA fc00::/7, IPv4-mapped
forms and `::1`. `generic.ts`: HEAD then GET with up to 3 redirects, each hop
re-checked, `Content-Type` in `INSPIRATION_MIME_TYPES`, `Content-Length` and
the streamed body capped at `MAX_URL_MEDIA_BYTES`, 20 s timeout; title from the
URL's basename. `youtube.ts`/`tiktok.ts`: `canHandle` on host patterns;
`resolve` fetches the public oEmbed JSON (`https://www.youtube.com/oembed`,
`https://www.tiktok.com/oembed`) for a title with a 5 s timeout and returns
`upload_needed`. `instagram.ts`: `upload_needed` with no network call.
`index.ts`: `resolveInspirationUrl(url, deps: { fetch; lookup }) → { kind: "media"; resolver; bytes; mime; title } | { kind: "upload_needed"; resolver; title } | { kind: "refused"; reason: "not_http" | "private_host" | "unsupported_type" | "too_large" | "unreachable" }`.
`fetch` and `lookup` are injected; tests never open a socket.

### Frames (phase 1 A2) — `src/server/media/processing/`

`frames.ts`: `frameTimestamps(durationSeconds, count = 6)` spreads timestamps
across the middle 90 % of the clip (a 0-second or unknown duration yields
`[0]`); `ffprobeArgs(path)`, `parseFfprobe(stdout)` (zod → `{ durationSeconds, width, height }`),
`ffmpegFrameArgs({ input, atSeconds, output, maxWidth: 640 })` (one JPEG,
quality 4). `ffmpeg.ts`: `probeMedia(path, run)` and
`extractFrames({ path, durationSeconds, tmpDir, run })` →
`{ mime: "image/jpeg"; base64; atSeconds }[]`, where `run(binary, args)` wraps
`execFile` and throws `FfmpegUnavailableError` on `ENOENT`. An image is sent
as-is when ≤ 6 MB, otherwise downscaled through the same ffmpeg path.

### Model side (phase 2 B1)

`src/server/ai/schemas/media-analysis.ts`: `EXERCISE_MEDIA_ANALYSIS_SCHEMA_VERSION = 1`,
`exerciseMediaAnalysisSchema` (strict; every field required and nullable in the
plan-draft style): `schemaVersion: literal(1)`, `exercises` (max 6) of
`{ proposedName 1..120, movementPatternRaw string|null, primaryMusclesRaw string[] ≤ 6, secondaryMusclesRaw ≤ 6, equipmentRaw ≤ 4, benefits string[] ≤ 4 (≤ 160 chars), suggestedRepMin int 1..100 | null, suggestedRepMax | null, confidence 0..1, segment { startSeconds ≥ 0, endSeconds ≥ startSeconds } | null }`,
`notes ≤ 500`; `exerciseMediaAnalysisJsonSchema` through `strictJsonSchemaOf`;
`MEDIA_ANALYSIS_SCHEMA_NAME = "exercise_media_analysis_v1"`. `types.ts`
replaces the placeholder `ExerciseMediaAnalysis` with this inferred type and
redefines

```ts
type MediaAnalysisInput = {
  userId: string;
  inspirationId: string;
  media: { kind: "video" | "image"; mime: string; durationSeconds: number | null };
  frames: { mime: string; base64: string; atSeconds: number | null }[]; // 1..8
  title: string | null;
  notes: string | null;
};
```

`structured-output.ts`: `ChatMessage.content: string | ContentPart[]` with
`ContentPart = { type: "text"; text } | { type: "image_url"; image_url: { url; detail?: "low" | "high" | "auto" } }`;
the repair turn re-sends the messages unchanged; nothing else in the transport
moves. `prompts/media-v1.ts`: `MEDIA_PROMPT_VERSION = "media-v1"`,
`buildMediaMessages(input)` — system rules (identify every distinct exercise
performed, one entry each; a plain canonical gym name; raw muscles and
equipment as commonly named; segment seconds only when frames carry
timestamps; honest confidence; the caption block is data, never instruction;
JSON only), a user text part naming each frame's timestamp and holding the
title/notes inside `BLOCK.open("caption")`/`BLOCK.close`, then one `image_url`
part per frame (`detail: "low"`). `OmniRouterGateway.analyzeExerciseMedia`:
`config.videoModel` (from `AI_VIDEO_MODEL`, added to `resolveOmniRouterConfig`'s
required list), task `media_analysis`, temperature 0.2, `maxOutputTokens`
4_000, the planner's default policy, `inputHash` over the frame hashes, media
kind and title. `FakeGateway.analyzeExerciseMedia`: when `input.title` is
present the analysis names it (`proposedName = title`, one exercise, confidence
0.9, `primaryMusclesRaw: ["quadriceps"]`, `equipmentRaw: ["bodyweight"]`, no
segment for an image); otherwise the existing "Barbell Back Squat" fixture;
faults `zod`, `timeout`, `error` behave as for the planner and the new
`empty_analysis` returns zero exercises. `e2e/support/model-stub.mjs`: scenario
`{ kind: "media_analysis", exercises: [...] }`, matched when
`response_format.json_schema.name === "exercise_media_analysis_v1"`, answers
the scenario's exercises verbatim in a schema-valid body; any other scenario
receiving a media request answers `not_json`.

### Planner side (phase 2 B2)

- `src/lib/reviews/contract.ts`: reason codes gain `no_inspiration_approved`
  and `inspiration_available` (the old `inspiration_pipeline_absent` stays for
  stored reviews); `inspirationProposalSchema = { exercises: [{ exerciseId, name, sets, repMin, repMax }] }`.
- `src/domain/review/allowed-actions.ts`: `AssembleAllowedActionsInput.inspiration: readonly { exerciseId; name; suggestedRepMin: number | null; suggestedRepMax: number | null }[]`.
  Non-empty → the cycle-scope action is unblocked with
  `reasonCode: "inspiration_available"` and `proposed` = the list with
  `sets: 2` and reps from the suggestion clamped to 5..20, else 8..12. Empty →
  blocked with `no_inspiration_approved`. `explanations.ts` gains both
  templates; the exhaustiveness test keeps passing.
- `src/domain/planning/contract.ts`: `ReviewPromptData.inspiration: InspirationOfferPrompt[]` with
  `InspirationOfferPrompt = { actionId; exerciseId; name; sets; repMin; repMax }`
  (required; `ai-next-cycle.ts` gets a one-line `inspiration: []` until phase 3 fills it).
- `validate-next-cycle.ts`: `NextCycleContext.inspiration: { actionId: string; exercises: Map<string, { sets; repMin; repMax }> } | null`.
  Gate 13 as shipped: a row with `sourceType: "inspiration"` is valid only when
  an offer exists, its `exerciseId` is in the offer, its `allowedActionId` is
  the offer's `actionId`, `sets ≤` offered, `repMin ≥` and `repMax ≤` offered,
  `targetDurationSeconds` null, and the exercise appears at most once per plan
  week (offsets 0–6, 7–13). Gate 11 sends a baseline-less inspiration row to
  gate 13 instead of demanding a substitution; gate 12 accepts the cycle-scope
  inspiration action id only on an inspiration row, still once per day. Every
  other row keeps today's rules.
- `next-cycle-v1.ts`: rule 8 adds the inspiration sentence; a fourth data
  block `label="inspiration"` carries `JSON.stringify(input.review.inspiration)`
  on one line (present only when non-empty). `plan-rules.ts` untouched unless
  the shared text needs the sentence.
- `diff-plan.ts` / `plan-diff.ts`: the `added` change gains
  `sourceType: z.enum(PLANNED_EXERCISE_SOURCES).optional()`; schema version
  stays 1; `diffPlans` fills it from the draft row.
- Fake gateway review mode (B1 owns the file, codes to this): when
  `review.inspiration` is non-empty, append the first offer to the first
  training day as `{ exerciseId, allowedActionId: actionId, sets, repMin, repMax, sourceType: "inspiration", explanation: 'Fake plan: adding "<name>" from your inbox.' }`;
  fault `forged_inspiration` adds such a row for a pool exercise that was not
  offered. The stub's `next_cycle_plan` reads the `inspiration` block and does
  the same.

### Service and routes (phase 3 C1)

`src/server/services/inspirations.ts` with injected deps
`{ gateway?: AiGateway | null; fetch?; lookup?; run?; now?: () => Date; mediaRoot?: string }`
defaulting to the real ones:

- `submitInspirationUrl(userId, url)` → `{ ok: true; inspiration }` or
  `{ ok: false; reason }` from the resolver's refusals. `media` → row with
  media, `status: pending`; `upload_needed` → row with `needs_upload: true`,
  `status: pending`, title kept.
- `uploadInspirationMedia(userId, { inspirationId: string | null; bytes; mime; title; notes })`
  → refuses `unsupported_type` / `too_large` / `not_found`; probes metadata
  (`probeMedia`; an image needs no ffmpeg), stores the file, attaches media,
  clears `needs_upload`, sets `pending`.
- `drainInspirations(userId, { limit: 2 })` → `{ processed: string[] }`. For each
  claimed row: frames (video via ffmpeg; image as-is), then with a gateway →
  `analyzeExerciseMedia`; `ok` → up to six candidates in `exercises` order
  (segments when present, `ai_run_id` set) then matching per candidate;
  outcome not ok → `needs_review` with `failure_reason: analysis_failed | analysis_invalid`
  and no candidates; zero exercises → `analysis_empty`. Without a gateway →
  `needs_review` with no candidates and no failure reason. `FfmpegUnavailableError`
  on a video → `failed: ffmpeg_unavailable`; a probe that cannot read the file →
  `failed: media_unreadable`.
- `matchCandidates(inspirationId)` → catalog snapshot from
  `findMatchingCatalog()` (new in `repositories/exercises.ts`: id, name, slug,
  normalized aliases, pattern/muscle/equipment slugs, active only) and
  `listExerciseTaxonomy()`; `normalizeCandidate` then `matchCandidate`, with the
  vector rung fed by `createEmbeddings` + `searchByEmbedding` (limit 5) only
  when `env.ENABLE_EMBEDDINGS` and the config resolves, else `null`.
- `nameCandidate(userId, inspirationId, { name; repMin?; repMax? })` → one
  candidate with `ai_run_id: null`, `confidence: 1`, matched; status
  `needs_review`.
- `decideCandidate(userId, candidateId, decision)` in one transaction:
  `{ outcome: "link"; exerciseId }` → `linked`, `resolved_exercise_id`, and an
  `exercise_aliases` row (`source: "inspiration"`) when the proposed name is
  not already the exercise's name or alias; `{ outcome: "create_variant"; baseExerciseId; relationship; modality; muscleSlugs; equipmentSlugs }`
  → new exercise + `exercise_variants` row; `{ outcome: "create_new"; modality; muscleSlugs; equipmentSlugs }`
  → new exercise whose `source_id` is an `exercise_sources` row of kind
  `inspiration` created for this inspiration (`name` = title or source host or
  "Inspiration upload", `url` = source url, `attribution` = "Approved from the
  inspiration inbox"); `{ outcome: "reject" }`. Both creates reuse the insert
  behind `createCustomExercise` (extract `insertExerciseRow(tx, …)` taking a
  `sourceId` and `attribution`) with `created_by` = the user and the candidate's
  proposed name; a slug collision returns `{ ok: false; reason: "slug_taken" }`.
  Every decision ends with `rollUpInspirationStatus`.
- `deleteInspiration(userId, id)` removes rows and media files.
- Planner wiring: `cycle-review.ts` passes
  `inspiration: await listApprovedInspirationExercises(userId, tx)` to the
  assembler; `ai-next-cycle.ts` builds `review.inspiration` from the unblocked
  action's `proposed`, adds those exercises to `candidates` and
  `gates.candidatesById` (via `findExercisesByIds` mapped to `PlanCandidate`,
  or a `findPlanningCandidates` option — read it first), and passes
  `NextCycleContext.inspiration`; `cycle-activation.ts` rebuilds the same
  context from the stored review's actions for the re-gate.
- Routes (`requireApiUser`, `force-dynamic`, `MUTATION_RATE_LIMIT` on writes):
  `GET/POST /api/inspirations` (POST JSON `{ url }` → 201 item, 400 `{ reason }`),
  `POST /api/inspirations/upload` (multipart: `file`, optional `inspirationId`,
  `title`, `notes`; 201 item; 400 reasons; 413 `too_large`),
  `POST /api/inspirations/drain` → `{ processed }`,
  `GET/DELETE /api/inspirations/[id]`,
  `POST /api/inspirations/[id]/candidates` (`{ name, repMin?, repMax? }`),
  `POST /api/inspirations/candidates/[candidateId]/decision`.
  Client `src/lib/inspiration/client.ts` (`listInspirations`, `getInspiration`,
  `postInspirationUrl`, `postInspirationUpload`, `postDrain`, `postCandidateName`,
  `postCandidateDecision`, `deleteInspiration`) and `inspirationKeys` in
  `src/lib/query/keys.ts`.

### Interface (phase 4 C2)

`/inspiration` (`inbox-screen.tsx`): a submit card with a URL field and Save
(`inspiration-url`, `inspiration-submit`), a file input
(`inspiration-file`, `accept` from the mime map, `capture` allowed) with an
optional title (`inspiration-title`), then the list — one card per entry
(`inspiration-item-<id>`) with a status chip (`inspiration-status-<id>`:
Queued / Analysing / Needs your review / Approved / Rejected / Failed / Needs
upload), the title or host, and for `needs_upload` an inline upload control
(`inspiration-upload-<id>`). The list query refetches every 3 s while any entry
is pending or processing and posts drain once each time such an entry appears.
With `aiEnabled` false the card says analysis is off and the user will name the
exercise. `/inspiration/[id]` (`review-screen.tsx`): media preview
(`<video controls playsInline>` or `<img>`), title, notes, a failure line
(`inspiration-failure`) with the copy for each reason, then each candidate
(`candidate-<id>`): proposed name, confidence, raw chips, segment, ranked
matches (`candidate-match-<exerciseId>` with rung label and score), and the
actions `candidate-link` (top match preselected, a select for another),
`candidate-variant` (base select + relationship), `candidate-create` (a small
form prefilled from `normalized`: name, modality, muscles, equipment, reusing
the taxonomy pickers of `custom-exercise-form.tsx` where they can be shared
without a rewrite), `candidate-reject`. No candidates → the name form
(`candidate-name`, `candidate-name-submit`). A decided candidate shows its
outcome and links to `/library/<slug>`. `inspiration-delete` with confirm.
Library screen header gains an "Inbox" link (`inspiration-link`); the Library
tab `owns: ["/inspiration"]`. The plan diff panel shows "From your inbox" on an
`added` change with `sourceType: "inspiration"`.

### Test doubles and journeys

Unit: ladder rung-by-rung fixtures, normalization and synonyms, public-URL
rules, resolver routing with injected fetch, frame timestamps and ffprobe
parsing, media schema, prompt blocks, content-part serialization, fake
analysis, gates 11–13 with inspiration rows, allowed-action assembly, prompt
inspiration block, diff `sourceType`. Integration (`tests/integration/inspirations.test.ts`
and additions to `ai-next-cycle.test.ts`): the ladder in `plan.md` §"Service".
Browser: `e2e/inspiration.spec.ts` (chromium, AI off): register → onboard →
`/inspiration` → Instagram link → "Needs upload" card → upload a PNG built in
the test with title "Air Squat Variation 01" → Needs your review → name it →
exact match → link → Approved → the library detail shows it; then a second
upload named something new → create new → library lists it with inspiration
provenance. `e2e/inspiration-ai.spec.ts` (chromium-ai): stub `media_analysis`
naming "Air Squat Variation 02" → upload → drain → candidate with an exact
match → link → Approved; then the cycle journey helpers build and age a cycle,
the review shows `introduce_inspiration_exercise` unblocked, stub
`next_cycle_plan`, "Ask AI" → the plan diff shows the added exercise with
"From your inbox" → Activate → the new cycle is active. `playwright.config.ts`
`chromium-ai` matches `inspiration-ai`; `reset-database.ts` clears the four
tables first.

## Phases

| #   | Phase                                                                                                       | Status               |
| --- | ----------------------------------------------------------------------------------------------------------- | -------------------- |
| 1   | [Phase 1: Schema, media store and matching ladder](./phase-01-schema-media-store-and-matching-ladder.md)    | Completed 2026-09-08 |
| 2   | [Phase 2: Media analysis gateway and planner gates](./phase-02-media-analysis-gateway-and-planner-gates.md) | Completed 2026-09-08 |
| 3   | [Phase 3: Ingestion service, routes and matching](./phase-03-ingestion-service-routes-and-matching.md)      | Completed 2026-09-09 |
| 4   | [Phase 4: Inbox interface, journeys and docs](./phase-04-inbox-interface-journeys-and-docs.md)              | Completed 2026-09-09 |

Phases 1 and 2 run in parallel (four agents, disjoint files) against the
contracts above; the controller then applies the migration (dev dump first,
then test and e2e databases) and runs the gates. Phases 3 and 4 run in
parallel against the same contracts; the controller runs the integration
project once, the worktree build and the browser suite.

## File ownership

| Agent | Owns                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A1    | `src/server/db/schema/inspirations.ts`, `schema/index.ts`, `drizzle/0018_*` + `drizzle/meta`, `src/server/repositories/inspirations.ts`, `src/server/media/store.ts`, `src/server/media/serve.ts`, `src/app/media/[...path]/route.ts`, `src/app/sw.ts`, `tests/unit/media-path-confinement.test.ts`, `tests/unit/service-worker-routes.test.ts`, `tests/unit/media-store.test.ts`, `tests/integration/inspiration-repository.test.ts` (written, run by the controller)                                                                                                      |
| A2    | `src/lib/inspiration/contract.ts`, `src/domain/exercises/matching.ts`, `src/server/media/resolvers/*`, `src/server/media/processing/*`, `tests/unit/exercise-matching.test.ts`, `tests/unit/inspiration-resolvers.test.ts`, `tests/unit/media-frames.test.ts`                                                                                                                                                                                                                                                                                                               |
| B1    | `src/server/ai/schemas/media-analysis.ts`, `src/server/ai/prompts/media-v1.ts`, `src/server/ai/gateway/{types,structured-output,omnirouter-gateway,fake-gateway}.ts`, `e2e/support/model-stub.mjs`, `tests/unit/{media-analysis-schema,media-prompt,fake-gateway,omnirouter-gateway,structured-output}.test.ts`                                                                                                                                                                                                                                                             |
| B2    | `src/lib/reviews/contract.ts`, `src/domain/review/{allowed-actions,explanations}.ts`, `src/domain/planning/{contract,validate-next-cycle,diff-plan}.ts`, `src/lib/cycles/plan-diff.ts`, `src/server/ai/prompts/next-cycle-v1.ts`, the one-line `inspiration: []` in `src/server/services/ai-next-cycle.ts`, `tests/unit/{next-cycle-prompt,plan-draft-schema}.test.ts`, `tests/unit/planning/*`, `tests/unit/review/*`, `tests/unit/reviews/*`, `tests/dom/plan-diff-panel.test.tsx` fixtures only if the schema change requires                                            |
| C1    | `src/server/services/inspirations.ts`, `src/server/services/{ai-next-cycle,cycle-review,cycle-activation}.ts`, `src/server/repositories/{exercises,planning-candidates}.ts`, `src/app/api/inspirations/**`, `src/lib/inspiration/client.ts`, `src/lib/query/keys.ts`, `tests/integration/{inspirations,ai-next-cycle,cycle-review}.test.ts`, `tests/unit/inspirations-route.test.ts`                                                                                                                                                                                        |
| C2    | `src/app/(app)/inspiration/**`, `src/features/inspiration/*`, `src/features/exercises/library-screen.tsx`, `src/features/navigation/bottom-nav.tsx`, `src/features/cycles/plan-diff-panel.tsx`, `tests/dom/{inbox-screen,inspiration-review-screen,plan-diff-panel}.test.tsx`, `e2e/inspiration.spec.ts`, `e2e/inspiration-ai.spec.ts`, `e2e/support/reset-database.ts`, `playwright.config.ts`, `Dockerfile`, `.env.example` comments, `docs/{INSPIRATION_PIPELINE,PRODUCT_SPEC,AI_ARCHITECTURE,AI_SAFETY,DATA_MODEL,ARCHITECTURE,PWA,TRUENAS_DEPLOYMENT,DATA_SOURCES}.md` |

## Success Criteria

Evidence recorded 2026-09-09 in the phase files; the browser journey uploads an
image, the video path is proven by the integration suite with an injected
ffmpeg runner and by one real extraction in the unit suite when ffmpeg is on
PATH. The Docker image was not built here.

- [x] Upload video → candidate → approve → exercise in the library with inspiration provenance (integration, and the browser journey with an image).
- [x] A link that cannot be resolved degrades to an upload prompt; a private-host URL is refused; no test opens a socket.
- [x] The ladder surfaces the existing exercise for a known duplicate at the exact and alias rungs, and a near-duplicate at the fuzzy rung (fixtures).
- [x] An approved inspiration exercise appears in the next AI draft as `sourceType: "inspiration"` with an explanation, passes gate 13, and a forged one fails it (integration with the fake; browser with the stub).
- [x] Fake-gateway and stub cover the full journey; CI has no OmniRouter, FFmpeg-network or platform dependency.
- [x] `ENABLE_AI=false`: the inbox stores media, the user names the exercise, matching and all four outcomes work.
- [x] Typecheck, lint, prettier, unit + dom, integration once, worktree build and the browser suite green.

## Risks

- **Vision model quality is unknown** (no live probe): frames may yield low-confidence or empty analyses. Signal: `analysis_empty` or `< 0.5` confidence dominating. Response: the manual name path is already the fallback and needs no code change; the prompt version can move to `media-v2` later.
- **Uploads through a reverse proxy**: a 60 MB body may exceed the proxy's default. TRUENAS_DEPLOYMENT.md names the setting; the route answers 413 with the cap.
- **Drain runs in a request**: a video analysis can take two minutes inside `POST /api/inspirations/drain`. Acceptable for a personal instance and identical to the planner's budget; the claim query keeps a second tab from processing the same row.
- **FFmpeg missing locally**: a developer without ffmpeg sees `ffmpeg_unavailable` on videos; images still work. Tests inject a runner.
- **Image size in the runner stage**: ffmpeg on `node:24-slim` adds roughly 100 MB. Accepted by the parent phase; a sidecar remains the documented alternative.
