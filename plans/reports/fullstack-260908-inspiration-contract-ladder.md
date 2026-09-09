---
title: "Inspiration inbox — shared contract, matching ladder, resolvers, frames"
date: 2026-09-08
agent: A2
status: done
---

# What was built

All files are new; no file outside the A2 ownership list was touched (`normalize.ts`
needed no edit, see below).

## `src/lib/inspiration/contract.ts` (client-safe, zod only)

Every name plan.md lists, unrenamed: `INSPIRATION_STATUSES`, `CANDIDATE_STATUSES`,
`INSPIRATION_RESOLVERS`, `INSPIRATION_MIME_TYPES`, `MAX_VIDEO_UPLOAD_BYTES`,
`MAX_IMAGE_UPLOAD_BYTES`, `MAX_URL_MEDIA_BYTES`, `MAX_CANDIDATES_PER_INSPIRATION`,
`MATCH_RESULTS_SCHEMA_VERSION`, `MATCH_RUNGS`, `matchResultsSchema`,
`normalizedCandidateSchema`, `INSPIRATION_FAILURE_REASONS`,
`inspirationListItemSchema`, `candidateSchema`, `inspirationDetailSchema`
(built with `inspirationListItemSchema.extend`, so `candidates` is the candidate
array on the detail shape and the counts object on the list shape).

Inferred types exported alongside: `InspirationStatus`, `CandidateStatus`,
`InspirationResolver`, `InspirationMimeType`, `MatchRung`, `MatchResults`,
`NormalizedCandidate`, `InspirationFailureReason`, `InspirationMediaKind`,
`InspirationMediaView`, `InspirationListItem`, `InspirationCandidate`,
`InspirationDetail`. Two additions the wire shapes needed:
`INSPIRATION_MEDIA_KINDS` (`["video","image"]`, the media-kind enum A1's schema
also needs) and `inspirationMediaViewSchema` (the `media` object, factored so the
list and detail schemas share it). No server imports.

## `src/domain/exercises/matching.ts` (pure)

`CatalogExercise`, `MatchingTaxonomy`, `RawCandidate`, `VectorMatch`,
`MatchCandidateOptions`, `normalizeCandidate(raw, taxonomy)`,
`matchCandidate(normalized, catalog, { vector })`.

- `normalizeAlias` is imported from `src/server/imports/exercise-database/normalize.ts`
  as plan.md asks. Checked: that module has no `server-only` import and its only
  import is `import type { ParsedRow } from "./parser.ts"`, which is erased, so no
  new pure module was extracted and `normalize.ts` is untouched.
- `normalized.slug` is `normalizeAlias(proposedName)`; `normalized.name` is the same
  text with spaces (readable form). Taxonomy mapping is exact-normalized-name or
  slug first, then a module-local synonym table (quads, glutes, lats, pecs/chest,
  hams, abs/core, bis/tris, traps, delts, calves, dumbbells, kettlebells, barbells,
  bands, cables, body weight/none/no equipment), everything else into `unresolved`
  with the string as written. Slugs are deduped per list.
- Rungs run `exact → alias → fuzzy → structured → vector` with the plan's
  thresholds (exact/alias 1.0; fuzzy Dice over character bigrams, confident 0.85,
  listed 0.6; structured 0.4·pattern + 0.4·Jaccard(primary muscles) +
  0.2·Jaccard(equipment), confident 0.75, listed 0.4; vector confident 0.85), five
  matches per rung, ten in `ranked`. The ladder stops at the first confident rung
  and records the remaining rungs as `{outcome: "skipped", matches: []}`;
  `vector: null` is recorded as skipped wherever it lands. `ranked` merges every
  listed match keeping the best score per exercise with the rung that produced it,
  sorted descending; `confident` is true when any rung hit. Scores are clamped to
  [0,1] and rounded to four decimals. Dice and Jaccard are hand-written; no new
  dependency. Nothing writes.

## `src/server/media/resolvers/`

- `types.ts`: `ResolvedInspirationMedia | InspirationUploadNeeded |
InspirationResolutionRefused` = `InspirationResolution`,
  `RESOLUTION_REFUSAL_REASONS` (`not_http | private_host | unsupported_type |
too_large | unreachable`), `FetchFn`, `LookupFn`, `ResolverDeps`, `MediaResolver`,
  plus the small shared helpers `refuse`, `titleFromUrl`, `cleanTitle` and
  `fetchOembedTitle` (shared by the two oEmbed resolvers; kept here rather than in a
  new file, since the ownership list fixes the file set).
- `public-url.ts`: `parsePublicHttpUrl` (http/https only, no credentials, no literal
  IPv4/IPv6, no `localhost`/`.local`/`.internal`/`.lan`/`.home`/single-label host)
  and `assertPublicAddress(hostname, lookup)` refusing loopback, 10/8, 172.16/12,
  192.168/16, 169.254/16, 100.64/10, 0/8, multicast, `::`/`::1`, fc00::/7,
  fe80::/10, ff00::/8 and IPv4-mapped forms, on _every_ address the name returns.
  Also `isPrivateAddress`.
- `generic.ts`: HEAD then GET, `redirect: "manual"`, at most 3 redirects with the
  address re-checked on every hop and each hop's URL re-run through
  `parsePublicHttpUrl`, 20 s timeout, content type from `INSPIRATION_MIME_TYPES`,
  `Content-Length` and the streamed body both capped at `MAX_URL_MEDIA_BYTES`,
  title from the URL basename. A 405/501 HEAD falls through to the GET (many
  servers only answer GET); the GET's own type/length checks are authoritative.
- `youtube.ts` / `tiktok.ts`: host `canHandle`, public oEmbed title with a 5 s
  timeout, then `upload_needed`; any failure yields a null title, never a refusal.
- `instagram.ts`: `upload_needed` with no network call at all.
- `index.ts`: `resolveInspirationUrl(url, deps)` — URL rules first (so a refused
  host costs not even a DNS lookup), then instagram → tiktok → youtube → generic.
  `fetch` defaults to `globalThis.fetch`, `lookup` to
  `dns.promises.lookup(host, { all: true })`.

## `src/server/media/processing/`

- `frames.ts` (pure): `FFMPEG_BINARY`, `FFPROBE_BINARY`, `DEFAULT_FRAME_COUNT` (6),
  `FRAME_MAX_WIDTH` (640), `frameTimestamps(duration, count = 6)` spreading across
  the middle 90 % (`[0]` for a null/zero/non-finite duration, midpoint for one
  frame), `ffprobeArgs`, `parseFfprobe` (zod → `{durationSeconds, width, height}`,
  container-duration fallback, `"N/A"` → null), `ffmpegFrameArgs({input, atSeconds,
output, maxWidth: 640})` (`-ss` before `-i`, one frame, `scale='min(640,iw)':-2`,
  `-q:v 4`), `MediaProbeError`.
- `ffmpeg.ts`: `FfmpegUnavailableError`, `RunCommand`, `execFileRunner` (promisified
  `execFile`, no shell), `probeMedia(path, run = execFileRunner)`,
  `extractFrames({path, durationSeconds, tmpDir, run, count})`,
  `IMAGE_PASSTHROUGH_MAX_BYTES` (6 MB), `MAX_FRAMES` (8). Every invocation is
  wrapped so an ENOENT from the default _or_ an injected runner becomes
  `FfmpegUnavailableError`. Images ≤ 6 MB pass through as a single frame with their
  own mime and `atSeconds: null`; larger images go through the same single-frame
  ffmpeg path. Temp frames are unlinked as they are read; a timestamp that yields no
  file is skipped, and zero frames raises `MediaProbeError`.

## Tests (all new)

`tests/unit/exercise-matching.test.ts` (16), `tests/unit/inspiration-resolvers.test.ts`
(51), `tests/unit/media-frames.test.ts` (26). Fixture catalog of eight exercises
with aliases plus a five-way taxonomy; one case per rung hitting at that rung and
skipped after it; the no-match case listing low-confidence structured results;
synonym and `unresolved` cases; `ranked` dedupe/order/merge; a "reads the catalog
without touching it" case. Resolver cases cover routing, instagram without a fetch
or lookup call, oEmbed titles and their failures, every refusal reason, redirect
re-checks (lexical and DNS), the redirect budget, the streamed-body cap and the
HEAD-refused fallthrough — no socket is opened. Frame cases cover spread/count,
zero and unknown duration, ffprobe parsing and its refusals, both arg builders,
ENOENT through an injected runner, image pass-through and re-encode, frame cleanup,
and one real-ffmpeg extraction from a `testsrc` clip, `describe.skipIf`-gated on
`ffmpeg -version` and confined to an `mkdtemp` directory that is removed afterwards.

# Commands run

| Command                                                                   | Result                                               |
| ------------------------------------------------------------------------- | ---------------------------------------------------- |
| `pnpm prettier --write` then `--check` on all 14 owned files              | clean                                                |
| `pnpm eslint` on all owned files/dirs                                     | clean, no output                                     |
| `pnpm typecheck` (filtered to owned paths)                                | no errors in owned files                             |
| `pnpm vitest run --project unit tests/unit/exercise-matching.test.ts`     | 16 passed                                            |
| `pnpm vitest run --project unit tests/unit/inspiration-resolvers.test.ts` | 51 passed                                            |
| `pnpm vitest run --project unit tests/unit/media-frames.test.ts`          | 26 passed (real-ffmpeg case ran; ffmpeg 8.x on PATH) |
| `pnpm vitest run --project unit` (whole project)                          | 1671 passed, 1 failed                                |

The whole-project failure is `tests/unit/planning/diff-plan.test.ts` (`added` change
now carrying `sourceType`), which is B2's in-flight work on a file A2 does not own.
`pnpm typecheck` unfiltered also reports errors only in B1/B2 files mid-change
(`gateway/types.ts` `ExerciseMediaAnalysis`, `ReviewPromptData.inspiration`,
`OmniRouterConfig.videoModel`, `ContentPart`). No integration project, no build, no
Playwright, no `pnpm verify` was run.

# Deviations from plan.md

No renames and nothing from the required export list is missing. Additions and
judgement calls worth flagging to the controller:

1. `INSPIRATION_MEDIA_KINDS` and `inspirationMediaViewSchema` added to the contract
   (the wire `media` object needed a kind enum; A1's schema can reuse it).
2. Inferred type names for the wire schemas are `InspirationListItem`,
   `InspirationCandidate`, `InspirationDetail` (plan.md named only the schemas).
3. `extractFrames` decides image-vs-video from the stored file extension (reverse of
   `INSPIRATION_MIME_TYPES`) rather than taking a mime argument, which keeps the
   plan's `{path, durationSeconds, tmpDir, run}` signature; an optional `count` was
   added. Its frame type is `{mime: string; base64: string; atSeconds: number | null}`
   — `mime` is `string` and not the literal `"image/jpeg"` because a passed-through
   image keeps its own type, and this matches `MediaAnalysisInput.frames`.
4. `assertPublicAddress` returns `{ok:false, reason}` instead of throwing (name kept
   as specified); refusing a link is an ordinary answer, not an exception.
5. `parseFfprobe` throws a new `MediaProbeError` for output that is not usable media
   metadata (no video stream, not JSON, unknown shape). The service should map it,
   like an ffprobe non-zero exit, to `failure_reason: media_unreadable`.
6. `parsePublicHttpUrl` also refuses single-label hosts and `.lan`/`.home` suffixes,
   and `isPrivateAddress` also covers 0/8, 100.64/10 and multicast — supersets of the
   plan's list, in the same direction.
7. Credentials in a URL are refused as `not_http` (a URL _shape_ refusal); the five
   refusal reasons are exactly the plan's, so there was no separate code for it.

# Notes for dependent agents

- A1: `matchResultsSchema` / `normalizedCandidateSchema` and
  `INSPIRATION_MEDIA_KINDS` are in place at the planned path.
- C1: mime → media kind is a `startsWith("image/")` test on the keys of
  `INSPIRATION_MIME_TYPES`; `extractFrames` needs the stored path to keep the
  extension from that map (it does, per the storage-path rule).
- C1: the vector rung takes `{ vector: [{exerciseId, score}] | null }`; pass `null`
  whenever `ENABLE_EMBEDDINGS` is off or the embedding config does not resolve.

Status: DONE
Summary: Contract, matching ladder, URL resolvers and frame extraction are in place with 93 passing unit tests; typecheck, lint and prettier are clean for every owned file.
Concerns/Blockers: The full unit project has one unrelated failure (`tests/unit/planning/diff-plan.test.ts`) and the unfiltered typecheck has errors, all in B1/B2 files still mid-change.
