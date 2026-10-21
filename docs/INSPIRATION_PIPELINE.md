# Inspiration Pipeline

How an exercise you saw somewhere becomes an exercise in your library. Route:
`/inspiration` (PRODUCT_SPEC §19). Code lives in `src/server/media/`
(`resolvers/`, `processing/`, `store.ts`), `src/server/services/inspirations.ts`,
`src/domain/exercises/matching.ts`, `src/lib/inspiration/` and
`src/features/inspiration/`; the tables are DATA_MODEL "Domain: inspiration".

Two invariants hold everywhere below. **Nothing reaches the `exercises` table
without a click** — the model and the matching ladder only ever write
`exercise_candidates` rows. And **scraping is never a critical dependency**: a
link that cannot be downloaded asks for an upload instead of failing.

## What the model is asked, and what it is not

The vision role (`AI_VIDEO_MODEL`) is sent **sampled frames as image parts**
over the same OpenAI-compatible request the planner uses. That is the input
shape, not a fallback: it is the only one every vision-capable model accepts,
and no live probe has been run against a provider to establish anything else.
`.env.example` says the role must be vision-capable for this reason.

Two things are deliberately **not** in the pipeline:

- **Audio transcripts.** The gateway has no transcription role, and adding one
  is a model change. Deferred; nothing in the code refers to a transcript.
- **Direct video upload to the model.** Unproven without a live probe. A
  capability flag could add it later without changing anything downstream,
  because the analysis contract is about frames-in, candidates-out.

## Resolvers

`resolveInspirationUrl(url, { http, lookup })` in
`src/server/media/resolvers/index.ts` returns one of three things:

| Kind            | Meaning                                                     |
| --------------- | ----------------------------------------------------------- |
| `media`         | Bytes in hand, with the mime and a title guess.             |
| `upload_needed` | The link is understood; the file has to come from the user. |
| `refused`       | A URL the app will not touch at all, with a reason.         |

`parsePublicHttpUrl` runs **before** any resolver is chosen, so a refusal costs
no request and not even a DNS lookup: http/https only, no credentials in the
URL, no IP literal, no `localhost`/`.local`/`.internal`/`.home.arpa` (every
trailing dot stripped before those checks). Then every request — the first,
each redirect hop, the HEAD and the GET, and the oEmbed calls — goes through
the pinned transport below, which resolves every address behind the name and
refuses the whole answer if any one address is not public: a split-horizon
answer cannot slip past because the lookup (`resolveAllAddresses`, the only
default) is called with `{ all: true }`.

"Public" is `isPublicAddress` in `src/server/media/resolvers/public-url.ts`,
judged by Node's own parser (`net.isIP`) and CIDR matcher (`net.BlockList`),
one list per family, so the check and the socket read an address the same way:

- IPv4 is refused in 0/8, 10/8, 100.64/10, 127/8, 169.254/16, 172.16/12,
  192.0.0/24, 192.0.2/24, 192.88.99/24, 192.168/16, 198.18/15, 198.51.100/24,
  203.0.113/24, 224/4 and 240/4 (which holds 255.255.255.255).
- IPv6 is allowed only in global unicast `2000::/3`, minus 2001::/23 (Teredo
  and the protocol assignments), 2001:db8::/32, 2002::/16 (6to4), 3fff::/20 and
  5f00::/16. That refuses `::`, `::1`, ULA, link-local, multicast, NAT64
  (`64:ff9b::/96`, `64:ff9b:1::/48`) and the IPv4-compatible and IPv4-mapped
  forms as classes — a mapped address is never unwrapped, even when its IPv4
  half is public.
- Anything the parser does not accept is refused: legacy spellings (`127.1`,
  `0x7f.1`, octal, integer), a zone ID (`%eth0`), and an answer whose family
  does not match its address. Nothing is public by default. Each answer is
  read once, from plain data, so the address checked is the address used.

`src/server/media/public-http.ts` is the pinned transport for the fetch
itself. `requestPublicHttp` resolves the name once, applies the same policy to
every answer, and connects through a socket `lookup` that can only return
those checked answers, so a second DNS answer (rebinding) has no lookup to win.
The URL keeps its hostname: `Host`, TLS SNI and certificate verification all
use the name, never the number (SNI without a trailing dot, per RFC 6066;
`Host` as the URL spells it). Verification is pinned on in the request, so
`NODE_TLS_REJECT_UNAUTHORIZED=0` cannot switch it off; the process trust store
(`NODE_EXTRA_CA_CERTS`) still applies. Each request has its own agent, so neither
`NODE_USE_ENV_PROXY` nor a replaced global agent can route it through a
proxy — this deployment has no outbound proxy, and one would move the lookup
out of reach. Redirects are returned, not followed, one deadline covers the
whole exchange, and the body is read with a byte cap that destroys the socket
at the first chunk past it; a framed response (a `Content-Length` or chunked
body) that breaks after its headers — even on junk past the end of a complete
body — reads as `unreachable`, never as a short body. A body with neither ends
where the server closes the connection, so a truncated one of those cannot be
told from a complete one. Malformed input (a header Node would not send, a limit that is not
a whole number, a resolver answer that is not a list, a body on HEAD or GET)
is a refusal, not a throw. It also carries the push sender's POST (PWA.md "Web
Push"): the body is copied once, sent with its own `Content-Length`, and a
caller's `Content-Length` or `Transfer-Encoding` is dropped. Its production entry point takes no policy; tests
reach loopback fixtures only through `createTestOnlyPublicHttp`, which admits
exactly `127.0.0.1`/`::1` and throws outside `NODE_ENV=test`. The resolvers
always get `requestPublicHttp` in production. Under `src/` (except
`public-http.ts`, which declares it), an ESLint `no-restricted-syntax` rule
refuses `createTestOnlyPublicHttp` written as an identifier — an import, a
re-export, a member, a destructured key — or as a string or template literal,
such as a string-named import or a computed key, and refuses `export *` from
the module. A name assembled at run time is beyond a lint rule; the
`NODE_ENV=test` guard is the backstop for that.

The resolvers send `user-agent: node` (what Node's `fetch` sent before them,
measured on Node 24), the `accept` they always sent, and no `accept-encoding`;
fetch's other request headers are not copied. There is no decompression step
to bound, so a response that comes back with any `Content-Encoding` other
than `identity` anyway is discarded unread: `unreachable` for a media GET, no
title for oEmbed.
Redirects are followed by hand — at most three, on 301, 302, 303, 307 and
308, each hop a new transport call — and every redirect, HEAD and refused
response is discarded rather than read, which closes its connection at once.
The HEAD is never read at all: a declared length past the cap would read as
`too_large` even on a HEAD the server refused. A body with no `Content-Length`
and no chunking, ended by the server's close, is accepted as `fetch` accepted
it; see the transport's limit on those above.

Resolvers are tried in order, and `generic` claims everything, so it is last:

| Resolver    | Behaviour                                                                                                                              |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `instagram` | `upload_needed` with no network call at all.                                                                                           |
| `tiktok`    | Fetches the public oEmbed JSON for a title (5 s for every hop together, at most 64 KiB, up to 3 redirects), then `upload_needed`.      |
| `youtube`   | The same, against `https://www.youtube.com/oembed`.                                                                                    |
| `generic`   | HEAD then GET, up to 3 redirects with every hop re-checked; `Content-Type` must be in the mime allowlist; body capped; 20 s a request. |
| `upload`    | Not URL-based. What a file attached by hand is recorded as, including after one of the above asked for one.                            |

Downloading platform video from Instagram, TikTok or YouTube is a non-goal: it
needs a scraper binary or an app token. Refusal reasons (`not_http`,
`private_host`, `unsupported_type`, `too_large`, `unreachable`) are answered to
the client with the reason and never stored — the entry is not created.

The resolver tests (`tests/unit/inspiration-resolvers.test.ts`) and the
transport's (`tests/unit/public-http.test.ts`) open real sockets to fixture
servers on loopback only (`tests/support/loopback-http.ts`), through
`createTestOnlyPublicHttp` with an injected resolver; lookup and connection
are never stubbed apart, and `fetch` is a trap in the resolver tests. Their
CA and certificates are minted in memory on every run
(`tests/support/test-certificates.ts`); no key is committed.

## Storage

Bytes live under `MEDIA_STORAGE_PATH`, never in Postgres.
`writeInspirationMedia` writes `inspirations/<inspirationId>/<first 16 hex of
sha256>.<ext>` — extension from the mime allowlist, so a type that is not on
the list has nowhere to be written and nothing to be served as — to a `.tmp`
name and then renames it. Caps: 60 MB video, 12 MB image on upload, 40 MB for
a URL fetch (`src/lib/inspiration/contract.ts`). The upload route enforces its
caps while the form streams (ARCHITECTURE.md "Auth"). The declared type picks
the cap before a byte is kept, the first chunk past it gets a 413, and the rest
of the body is never read, so a client still uploading may see the connection
reset instead. The form carries only `file`, `inspirationId`, `title` and
`notes`, each at most once; the text fields are capped at 64 B, 1 KiB and 8 KiB
as they arrive, before the character limits apply.

The declared type is the client's word, so the file's first bytes must agree
with it (`src/server/media/sniff.ts`: JPEG, PNG, GIF, WebP, WebM, and the
MP4/QuickTime box family) before anything is written or handed to ffprobe. A
text file or archive renamed to an accepted type is refused as
`unsupported_type`, for a URL fetch as well as an upload. It is a signature
check, not validation: a file with the right header and a broken body still
fails later, in the probe or the analysis.

Inspiration media is **private**. `GET /media/inspirations/<id>/<file>` requires
a session, looks the entry's owner up and 404s unless it is the person asking,
and answers `Cache-Control: private, no-store` (docs/PWA.md "Exercise media") rather than the
`public, immutable` dataset animations get. The service worker is told not to
cache that prefix at all (`src/app/sw.ts`), because a cache hit would answer
without a request and the ownership check would stop running — PWA.md
"Exercise media" says so directly.

## Frames

`src/server/media/processing/`. `ffprobe` reads duration, width and height;
`frameTimestamps` spreads six timestamps across the middle 90 % of the clip
(unknown or zero duration yields `[0]`); `ffmpeg` writes one 640 px-wide JPEG
per timestamp, at most eight. An image is sent as-is when it is 6 MB or less
and downscaled through the same ffmpeg path otherwise.

`run(binary, args)` wraps `execFile` and is injected, so the unit tests cover
every branch without a binary. The real runner starts each child with an
environment of `PATH` only — an uploaded file's decoder never sees
`AUTH_SECRET`, `DATABASE_URL` or the gateway key — closes its stdin, ends it
with `SIGKILL` at the 120 s deadline, and ffmpeg runs `-nostdin` on one decode
thread. Both binaries are held to local files by
`-protocol_whitelist file` ahead of the input (AI_SAFETY.md), may analyse at most
five seconds and five megabytes to identify a file (`-analyzeduration`,
`-probesize`), and may only open the demuxers the seven accepted types use
(`-format_whitelist`, built from the accepted mime types), so a playlist or
concat list that passes the byte sniff is still refused. The tests that
really run ffmpeg — one synthesises its own clip, one points a URL, a
`concat:` input and crafted HLS and concat files at a loopback listener and
expects no connection — skip themselves when ffmpeg is not on PATH. A missing
binary raises `FfmpegUnavailableError`, an unreadable file `MediaProbeError`,
and the service turns those into the two `failed` reasons below.

FFmpeg is installed in the web image's runner stage (`Dockerfile`,
ARCHITECTURE "Media") — not a sidecar, which PRODUCT_SPEC §6 forbids without a
documented need.

## Processing: claim and drain

There is no daemon, no queue service and no cron. `POST /api/inspirations/drain`
claims work with one statement — `FOR UPDATE SKIP LOCKED` over this user's
entries that are `pending` with media attached and not awaiting an upload, plus
any `processing` row older than ten minutes — and processes at most one, the
unit the analysis quota charges. The inbox screen posts one drain per set of
waiting entries while it is open and re-reads the list every three seconds; that
is the whole worker. A second tab cannot claim the same row, and a drain that
changes nothing is not retried.

The model call has its own total deadline (240 seconds, retries and the repair
included), well inside the ten-minute reclaim, so a slow analysis has ended
before another drain may take its entry. Attaching a file to an entry that is
`processing` is refused (`409`, reason `processing`), checked again under the
entry's row lock. Only the step that turns the file into frames can land an
entry in `failed`; a model or write failure after it leaves the entry in
`needs_review` (`analysis_failed`), and a failure while scoring candidates keeps
them, unscored.

Per claimed entry:

```
frames (ffmpeg for video, the image itself for a photo)
  → AiGateway.analyzeExerciseMedia(frames, title, notes)   [when ENABLE_AI]
      ok            → up to 6 exercise_candidates rows in the model's order,
                      ai_run_id set, segments stored where the analysis gave one
                      → matching ladder per candidate → needs_review
      not ok        → needs_review, no candidates,
                      failure_reason analysis_failed | analysis_invalid
      zero exercises→ needs_review, no candidates, failure_reason analysis_empty
  → without a gateway (ENABLE_AI=false)
      → needs_review, no candidates, no failure reason
```

`FfmpegUnavailableError` on a video lands the entry in `failed` with
`ffmpeg_unavailable`; a probe that cannot read the file lands in `failed` with
`media_unreadable`. Those two are the only reasons that mean "there is nothing
to review". Every `analysis_*` reason leaves the entry in `needs_review` so the
user can still name the exercise — the AI_ARCHITECTURE fallback.

A video analysis can take a couple of minutes inside the drain request. That is
accepted for a single-user instance and is the same budget the planner already
has.

## The analysis contract (untrusted)

`src/server/ai/schemas/media-analysis.ts`. Strict, every field required and
nullable in the plan-draft style, schema name `exercise_media_analysis_v1`:

```ts
exerciseMediaAnalysisSchema = {
  schemaVersion: 1,
  exercises: [                       // at most 6
    {
      proposedName,                  // 1..120
      movementPatternRaw: string | null,
      primaryMusclesRaw: string[],   // ≤ 6
      secondaryMusclesRaw: string[], // ≤ 6
      equipmentRaw: string[],        // ≤ 4
      benefits: string[],            // ≤ 4, ≤ 160 chars each
      suggestedRepMin: int | null,   // 1..100
      suggestedRepMax: int | null,
      confidence: number,            // 0..1
      segment: { startSeconds, endSeconds } | null,
    },
  ],
  notes: string | null,              // ≤ 500
}
```

The prompt is `media-v1` (`src/server/ai/prompts/media-v1.ts`): system rules,
one text part naming each frame's timestamp so a segment can be expressed in
seconds, the title and notes fenced inside a `caption` block as data, then one
`image_url` part per frame at `detail: "low"`. Untrusted text is never
instruction — AI_SAFETY lists the caption block with the other fenced inputs.
`*_raw` fields are stored verbatim beside the `normalized` column, and raw
strings never create taxonomy rows (PRODUCT_SPEC §10).

The transport is unchanged from the planner's: `ChatMessage.content` gained a
content-part union, the repair turn re-sends the messages intact, and the run
is accounted in `ai_runs` with `task = "media_analysis"` and
`prompt_version = "media-v1"`.

## Candidate matching ladder

`src/domain/exercises/matching.ts`, pure — it returns scores and never writes.
Run per candidate, stopping at the first confident rung; the remaining rungs are
recorded as `skipped`, and everything is stored in `match_results` so the review
screen can say _why_ an exercise is being offered.

1. **Normalization** (`normalizeCandidate`) — lowercase, strip punctuation,
   collapse whitespace using the importer's own `normalizeAlias`, then map raw
   muscle, equipment and pattern strings onto taxonomy slugs by exact
   normalized name and then by a small synonym table (quads → quadriceps, lats
   → latissimus dorsi, body weight → bodyweight, and so on). Anything left over
   goes in `unresolved` and is shown to the user; nothing is invented.
2. **Exact** — the normalized name equals a catalog name or slug.
3. **Alias** — it equals a normalized `exercise_aliases` row.
4. **Fuzzy** — Dice coefficient over character bigrams of names and aliases;
   confident ≥ 0.85, listed ≥ 0.6, top 5.
5. **Structured** — 0.4 × movement-pattern match + 0.4 × Jaccard of primary
   muscles + 0.2 × Jaccard of equipment; confident ≥ 0.75, listed ≥ 0.4, top 5.
6. **Vector** — cosine search over `exercise_embeddings` for the current
   embedding model, injected into the ladder rather than fetched by it;
   confident ≥ 0.85, top 5. Recorded as `skipped` when `ENABLE_EMBEDDINGS` is
   off, and the ladder never depends on it.
7. **The user** — `ranked` merges every listed match, best score per exercise,
   and the review screen renders it with the rung and the score. The ladder
   never resolves past this point.

## Review outcomes

Four outcomes, each a direct user-triggered write in one transaction, each
ending with `rollUpInspirationStatus`:

| Outcome        | `exercise_candidates.status` | Effect                                                                                                                                                                                                                                  |
| -------------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Link existing  | `linked`                     | `resolved_exercise_id` set; an `exercise_aliases` row (`source: "inspiration"`, `owner_id` = the linking user) added when the proposed name is not already that exercise's name or alias; only that user's search and matching read it. |
| Create variant | `created_variant`            | A new `exercises` row plus an `exercise_variants` relationship to the base the user chose.                                                                                                                                              |
| Create new     | `created_new`                | A new `exercises` row whose `source_id` is an `exercise_sources` row of kind `inspiration` for this entry (attribution "Approved from the inspiration inbox").                                                                          |
| Reject         | `rejected`                   | No exercise row. The candidate is kept as the record of the decision.                                                                                                                                                                   |

Both creates require a `movement_patterns` slug alongside the modality, muscles
and equipment: `findPlanningCandidates` joins an exercise's rank-1 pattern, so
one created without that row is invisible to planning and could never be added
to a cycle — which is the reason for approving it. The review screen prefills
the pattern the ladder resolved and refuses to submit until one is chosen.

Both creates reuse the insert behind `createCustomExercise`, so an approved
exercise is the same kind of row as a hand-authored one — `created_by` is the
user, and the library shows it as custom with the inbox named as its source. A
name the user can already see (their own exercises and the built-in catalog) is
refused with `slug_taken` rather than resolved by guessing; another user's
private exercise never counts, and its slug is never returned. The slug itself
always carries a short random suffix, so it is unique across users without
revealing whether a name is taken.

The `exercise_sources` row is private to the user (`owner_id`): two users who
approve clips from the same link each get their own row. Linking a candidate to,
or basing a variant on, an exercise the user cannot see answers `not_found`.

A decision is written once: the candidate row is locked, then its status update
is guarded on `pending_review`, so two simultaneous decisions cannot both create
an exercise.

Deleting an entry removes its rows and its media file. Exercises already
approved from it stay in the library; `resolved_exercise_id` is
`ON DELETE SET NULL` in the other direction.

## Status lifecycle

```
pending → processing → needs_review → approved | rejected
                     ↘ failed (media_unreadable | ffmpeg_unavailable)
```

`inspirations.status` is the entry; each `exercise_candidates.status` resolves
independently, so one clip can hold candidates in different states. `approved`
requires at least one candidate `linked`/`created_new`/`created_variant`; all
candidates rejected settles at `rejected`; anything else stays
`needs_review`. `needs_upload` is a separate boolean rather than a status: the
entry is `pending`, and the inbox card says "Needs upload" and offers a file
input. A resolver that could not download is never a failure.

## With no model

`ENABLE_AI=false` is a supported configuration of this feature, not a degraded
one. The link or the upload is stored, the drain leaves the entry in
`needs_review` with no candidates and no failure reason, and the review screen
offers the name form. Naming the exercise creates one candidate with
`ai_run_id: null` and `confidence: 1`, runs the same matching ladder, and
offers the same four outcomes. The browser journey `e2e/inspiration.spec.ts`
covers exactly that path end to end.

## Entering future planning

An approved exercise is an ordinary `exercises` row and the deterministic
engine treats it as one. The traceable difference is the offer:

- `listApprovedInspirationExercises` returns the exercises approved from the
  inbox that are not already planned in a cycle starting on or after their
  approval date, newest approval per exercise.
- The cycle review's `introduce_inspiration_exercise` action is unblocked with
  `reasonCode: "inspiration_available"` and proposes those exercises at **two
  sets** and the analysis's rep suggestion clamped to 5..20 (8..12 with no
  suggestion). With nothing approved it is offered **blocked** with
  `no_inspiration_approved`, because "why can I not add an exercise I saw?" is a
  question the review has to answer too.
- Because the offer is stated in sets and reps, an approved exercise whose
  modality is timed, isometric, distance or cardio is filtered out of it: such a
  row could not pass the planner's own modality gate. Those exercises are still
  approved into the library and can be added to a cycle by hand.
- The AI planner may add an offered exercise as
  `planned_exercises.source_type = "inspiration"`. AI_SAFETY gate 13 checks
  every such row against the offer: an offer must exist, the exercise must be
  in it, `allowedActionId` must be the offer's action, sets and reps must be
  within it, no duration target, and the exercise at most once per plan week.
  The deterministic engine never adds one — it applies progression decisions
  only.
- The plan diff carries `sourceType` on an `added` change, and the panel shows
  "From your inbox" for it, so a reader can tell an exercise they approved from
  a substitution the engine chose. `e2e/inspiration-ai.spec.ts` walks that from
  the upload to an activated cycle against the model stub.

## Test doubles

- `FakeGateway.analyzeExerciseMedia` names the exercise from the title when one
  was typed and otherwise returns a "Barbell Back Squat" fixture; faults `zod`,
  `timeout`, `error` and `empty_analysis` drive the four failure paths.
- `e2e/support/model-stub.mjs` recognises a media request by
  `response_format.json_schema.name === "exercise_media_analysis_v1"` — never
  by guessing from the prompt — and answers the `media_analysis` scenario. Any
  other scenario answers a media request with prose, so a misrouted call fails
  loudly.
- CI makes no provider call, opens no resolver socket beyond loopback, and
  needs no ffmpeg on PATH: the tests that would need any of the three inject a
  gateway, the test-only transport with a `lookup`, or a command runner
  instead, and the real-ffmpeg tests skip themselves when the binary is
  missing.
