# Inspiration Pipeline

Post-MVP (M5, PRODUCT_SPEC §25) — feature ships after M0-M4. Architecture is
fixed now (this doc + DATA_MODEL "Domain: inspiration" tables, shape frozen
per DATA_MODEL migration policy) so M5 doesn't force a breaking migration on
tables other phases already depend on (`exercise_embeddings`, `exercises`).
Route: `/inspiration` (PRODUCT_SPEC §19). Code lives under
`src/server/media/(resolvers/ processing/)` and `src/features/inspiration/`
(ARCHITECTURE repository layout).

## Why a resolver abstraction

Source platforms (Instagram/TikTok/YouTube) change markup/APIs and rate-limit
scraping without notice. Scraping must never be a hard dependency of the
feature — a resolver failing degrades to "ask the user to upload the video
directly," never a stuck/broken inspiration entry.

```ts
interface MediaResolver {
  readonly name: "instagram" | "tiktok" | "youtube" | "generic" | "upload";
  canHandle(url: string): boolean;
  resolve(url: string): Promise<ResolvedMedia>;
}

type ResolvedMedia = {
  kind: "video" | "image";
  sourceBuffer: Buffer | NodeJS.ReadableStream;
  mime: string;
  durationSeconds?: number;
  width?: number;
  height?: number;
  title?: string;
};
```

Resolver list, checked in order via `canHandle`: Instagram, TikTok, YouTube,
Generic (any direct media URL / oEmbed-style page), Upload (not URL-based —
invoked directly when the user attaches a file, or as the fallback path
below).

**Scraping is never a critical dependency.** If every URL resolver's
`resolve()` throws or `canHandle()` matches nothing, the inspiration entry is
NOT marked `failed` outright — the UI prompts the user to upload the media
directly instead (`inspiration_media.source = "upload"`), reusing the same
downstream pipeline from that point on. `failed` status is for a genuine
processing failure after media is in hand (e.g. corrupt file, AI failure with
no usable fallback), not for a resolver being blocked by a platform.

## Processing pipeline

```
resolver.resolve(url)  OR  direct upload
  → persist to disk under MEDIA_STORAGE_PATH (never Postgres — DATA_MODEL
    exercise_media convention applies here too), row in inspiration_media
  → extract metadata (duration, dimensions, mime) → inspiration_media columns
  → AI analysis:
      IF AI_VIDEO_MODEL role supports direct video input (checked via
        AiGateway capability, not hardcoded per-provider logic)
        → AiGateway.analyzeExerciseMedia(video) directly
      ELSE
        → FFmpeg extracts representative frames (sampled across the clip,
          not just frame 0) + audio track
        → audio → transcript (fast/video-model-adjacent step, still through
          AiGateway, never a bespoke inline call)
        → AiGateway.analyzeExerciseMedia(frames + transcript) — frames
          carry the primary signal, transcript is a fallback/supplement when
          visual signal is ambiguous (e.g. exercise named aloud but hard to
          see)
  → ExerciseMediaAnalysis (Zod-validated, untrusted — AI_ARCHITECTURE
    structured-output strategy applies identically here) → exercise_candidates
    row(s), one per detected exercise / segment
  → status → needs_review
```

FFmpeg runs in the `web` image (ARCHITECTURE "Media" section) — no separate
media-processing service (PRODUCT_SPEC §6 forbids a second service without a
documented requirement).

## ExerciseMediaAnalysis schema (untrusted)

```ts
const ExerciseMediaAnalysisSchema = z.object({
  schemaVersion: z.number(),
  exercises: z.array(
    z.object({
      proposedName: z.string(),
      movementPatternRaw: z.string().nullable(),
      primaryMusclesRaw: z.array(z.string()),
      secondaryMusclesRaw: z.array(z.string()),
      equipmentRaw: z.array(z.string()),
      benefits: z.array(z.string()),
      suggestedRepMin: z.number().int().nullable(),
      suggestedRepMax: z.number().int().nullable(),
      confidence: z.number().min(0).max(1),
      segment: z
        .object({ startSeconds: z.number(), endSeconds: z.number() })
        .nullable(),
    }),
  ),
});
```

Maps directly to `exercise_candidates` columns (DATA_MODEL) — `*_raw` fields
are stored verbatim (pre-normalization) alongside the `normalized` jsonb
column filled in by the matching step below. Raw AI muscle/movement strings
never create new taxonomy rows themselves (PRODUCT_SPEC §10) — normalization
maps them onto existing `muscles`/`movement_patterns` or leaves them
unresolved for human review.

## Candidate matching ladder

Run once per `exercise_candidates` row, in order, stopping at first
confident hit; every step's result recorded in `match_results` (ranked list)
for review-UI transparency:

1. **Taxonomy normalization** — map `*_raw` strings onto controlled
   `muscles`/`equipment`/`movement_patterns` vocab (fuzzy string match against
   canonical names + `exercise_aliases`); populates `normalized`.
2. **Exact match** — normalized proposed name equals an existing
   `exercises.name` or `slug`.
3. **Alias match** — normalized name matches an `exercise_aliases
.normalized_alias`.
4. **Fuzzy match** — trigram/edit-distance over exercise names/aliases above
   a confidence floor.
5. **Structured similarity** — score over movement pattern + primary muscles
   - equipment overlap against KB exercises (non-vector, deterministic
     scoring).
6. **pgvector similarity** — `createEmbeddings` on the candidate's
   normalized description → cosine search against `exercise_embeddings`
   filtered to `embedding_model = AI_EMBEDDING_MODEL` (never cross-model,
   AI_ARCHITECTURE).
7. **User review** — ranked results from 2-6 presented; ladder never
   auto-resolves past this point.

**AI/matching never auto-inserts a canonical `exercises` row.** Every
candidate reaches `exercise_candidates.status = pending_review` (or better)
and requires an explicit user decision before anything is written to the
canonical exercise table.

## Review UX outcomes

User acts on a candidate in `/inspiration` review UI, each mapping to a
`exercise_candidates.status` + effect:

| Outcome        | status            | Effect                                                                                                                                                                            |
| -------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Link existing  | `linked`          | `resolved_exercise_id` set to chosen existing exercise; no new row                                                                                                                |
| Create variant | `created_variant` | New `exercises` row + `exercise_variants` relationship to the base exercise the user selected                                                                                     |
| Create new     | `created_new`     | New standalone `exercises` row, `source_id` referencing an `exercise_sources` row of kind `inspiration`, provenance fields filled (name/URL/attribution per DATA_SOURCES pattern) |
| Reject         | `rejected`        | No exercise row; candidate kept for audit, never resurfaced                                                                                                                       |

All four are direct user-triggered writes through normal repository code —
never something AI or the matching ladder performs on its own.

## Status lifecycle

```
pending → processing → needs_review → approved | rejected
                     ↘ failed (processing error, no usable candidate)
```

`inspirations.status` (entry-level) tracks the overall item; each
`exercise_candidates.status` tracks per-detected-exercise resolution
independently — one inspiration video can yield multiple candidates in
different states. `inspirations.status = approved` requires at least one
candidate resolved to `linked`/`created_new`/`created_variant`; an
inspiration with all candidates `rejected` settles at `rejected`.
`failure_reason` captures why `failed` was reached (resolver exhaustion is
NOT a failure reason per the scraping rule above — that path re-routes to
upload, not to `failed`).

## Entering future planning

Once an inspiration candidate resolves to a real `exercises` row (any of the
three approve outcomes), that exercise is usable by the deterministic engine
and planner exactly like any KB exercise, with one traceability difference:
the planner allowed-action `introduce_inspiration_exercise` (PRODUCT_SPEC
§16, DATA_MODEL `allowed_actions.action` enum) is what the deterministic
review step emits to make a _recently-approved_ inspiration exercise eligible
for the next cycle — plain KB presence isn't enough for AI to pull it in as
"inspiration flavored" variety.

When the AI planner uses it, the resulting `planned_exercises.source_type` is
set to `"inspiration"` (DATA_MODEL enum: `established | progression |
inspiration`) — this is how the plan-review diff UI and future analytics
distinguish "AI picked something novel from your inbox" from ordinary
established/progression picks. AI_SAFETY gate 13 governs eligibility: a
`sourceType: "inspiration"` exercise in a plan draft is valid only if a
corresponding approved `exercise_candidates` row exists for this user.

## Test list

- MediaResolver: `canHandle` routing picks the right resolver per URL shape;
  unmatched/failing URL → upload-prompt path, never `failed` directly.
- Processing: metadata extraction populates `inspiration_media` correctly for
  both video and image kinds.
- Direct-video vs FFmpeg-fallback branch selection based on `AI_VIDEO_MODEL`
  capability flag (FakeGateway scenario for each branch).
- FFmpeg frame sampling: representative frames span the clip, not just the
  first frame (fixture clip, assert frame timestamps spread).
- ExerciseMediaAnalysis: valid fixture passes Zod; malformed fixture triggers
  the AI_ARCHITECTURE repair path; still-invalid fixture routes to
  `needs_review` with no candidate per the documented fallback.
- Matching ladder: one test per step producing a confident hit at that step
  and not earlier (exact vs alias vs fuzzy vs structured vs vector);
  no-match case falls through to step 7 with a non-empty but low-confidence
  `match_results`.
- No-auto-insert invariant: full pipeline run on a fixture never writes an
  `exercises` row without a simulated user decision.
- Review UX: each of the four outcomes writes exactly the DB rows described
  in the table above, verified against a fresh `exercise_candidates` fixture
  row.
- Status lifecycle: multi-candidate inspiration reaches `approved` only when
  at least one candidate is linked/created; all-rejected → `rejected`.
- Planning integration: approved inspiration exercise appears as an eligible
  `introduce_inspiration_exercise` allowed-action in the next cycle review,
  and a plan draft using it sets `planned_exercises.source_type =
"inspiration"`; a plan draft referencing an inspiration exercise WITHOUT an
  approved candidate fails AI_SAFETY gate 13.
