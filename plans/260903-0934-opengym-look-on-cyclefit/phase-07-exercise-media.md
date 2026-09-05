---
phase: 7
title: "Exercise media: openGym's GIF pipeline for matched exercises"
status: completed
priority: P3
effort: "3d"
dependencies: [3, 5]
completed: 2026-09-05
---

# Phase 7: Exercise media: openGym's GIF pipeline for matched exercises

## Overview

Give Library rows, the exercise detail route and the Workout exercise card
the same animated exercise media openGym shows, using the dataset openGym
uses (`hasaneyldrm/exercises-dataset`, 1,324 exercises, 180×180 GIF and
JPEG per exercise). A one-shot server-side script matches knowledge-base
exercises to the dataset and fetches only the matched files into the
existing media volume; a `/media/` route serves them; the ported openGym
`Media` and `Thumb` components display them. Added by validation decision
(2026-09-03); the licence position below is the constraint that shaped it.

## Requirements

- Functional:
  - **Licence position (verified 2026-09-03).** The dataset's code, data and
    instruction text are MIT. Its media is © Gym visual, redistributed in
    that repository with the rights holder's permission at 180×180, and its
    `LICENSE` says cloning does not grant a licence to the media and that
    reuse follows Gym visual's terms. openGym handles this by never shipping
    the media: `scripts/fetch-media.sh` downloads it onto the self-hoster's
    machine on first run. CycleFit does the same and no more: the files are
    fetched by the operator into `MEDIA_STORAGE_PATH`, never committed, never
    baked into an image, never pushed to a registry, always shown with the
    `© Gym visual — https://gymvisual.com/` attribution, and recorded in
    `docs/DATA_SOURCES.md` as personal-use media alongside the workbook's
    existing personal-use flag. Anyone redistributing CycleFit with media
    inside must license it from Gym visual first (same sentence as openGym's
    README).
  - **Matching** `src/server/imports/exercise-media/match.ts`: load the
    dataset's `data/` JSON at a pinned commit (verify the filename in step
    1; fields as in openGym's `EXDB`: `id`, `n` name, `bp` body part, `eq`
    equipment, `tg` target, `mg`/`sm` muscles, `img`, `gif`). Match KB
    exercises by `normalizeAlias(name)` against dataset names, then against
    KB aliases, tie-broken by equipment; unmatched or ambiguous rows go to a
    report, nothing is guessed. Expect roughly the openGym overlap (order of
    1,000 matches out of 3,240); the count is reported, not assumed.
  - **Fetch** `scripts/fetch-exercise-media.ts` (Node 24 type stripping,
    same conventions as `scripts/import-exercises.ts`: injected DB handle,
    explicit `.ts` imports, no `server-only` import): for each match,
    download `images/<img>` and `videos/<gif>` from
    `raw.githubusercontent.com/hasaneyldrm/exercises-dataset/<sha>/` with
    bounded concurrency (8), skip files already present (resumable), write
    under `MEDIA_STORAGE_PATH/exercises/<kb-exercise-id>/`, then upsert one
    `exercise_sources` row (`kind: dataset`, name, url, version = commit
    sha, license text, attribution) and two `exercise_media` rows per match
    (`kind: image` and `gif`, `storagePath`, `mime`, `license`,
    `attribution`, `sourceId`, positions 1 and 2). `--dry-run` prints the
    match report only. Idempotent: re-running updates nothing that already
    exists. No git or tar required in the runtime image.
  - **Serving** `src/app/media/[...path]/route.ts` (outside `/api/`
    so the "API never cached" rule in `docs/PWA.md` stays true): signed-in
    users only, path confined to `MEDIA_STORAGE_PATH` (reject `..` and
    absolute segments), `Cache-Control: public, max-age=31536000, immutable`
    (file names carry the dataset hash), correct `Content-Type`, streamed.
    `src/app/sw.ts` gains one `runtimeCaching` entry: `CacheFirst` for
    same-origin `/media/` GETs, max 400 entries, 30 days. The precache list
    is untouched.
  - **UI** `src/components/media.tsx` ported from openGym `Media.jsx` and
    `Thumb` (origin header): autoplaying GIF, tap toggles to the still frame,
    `compact` for grouped cards, `minimizable` in Workout with the chosen size
    kept in `localStorage` (`cyclefit.gifSize`, device preference like the
    install-guidance dismissal; no profile column). Library rows show the
    thumbnail in the slot Phase 5 left; the `/library/[id]` detail route shows
    the animation above the muscles; the Workout `ExerciseCard` shows it
    minimizable. Exercises without media render the openGym placeholder
    glyph. Attribution line "© Gym visual" in the detail route's media
    section, from the `exercise_media.attribution` column.
  - **Docs**: `docs/DATA_SOURCES.md` new section (dataset, commit, MIT for
    data, media terms, what is and is not done); `docs/EXERCISE_IMPORT.md`
    "Media" section for the command; `docs/TRUENAS_DEPLOYMENT.md` sizing note
    (~140 MB for the full set, less for matched only) and the first-run
    command; `docs/PWA.md` runtime cache entry; `NOTICE.md` full entry
    replacing Phase 1's planned one.
- Non-functional: the script runs inside the compose `web` container
  (`docker compose exec web node scripts/fetch-exercise-media.ts`) and on the
  host; unit tests for matching and path confinement; integration test for
  the upserts; DOM tests for `Media`/`Thumb`; e2e `library.spec.ts` still
  green with no media present (the seed has none).

## Architecture

```
dataset data/*.json (pinned sha) ──▶ match.ts ──▶ report (matched / unmatched / ambiguous)
                                        │
scripts/fetch-exercise-media.ts ◀───────┘  fetch images/ + videos/ for matches
        │ writes MEDIA_STORAGE_PATH/exercises/<id>/{img,gif}
        └ upserts exercise_sources (dataset) + exercise_media (image, gif)
GET /media/exercises/<id>/<file>  ◀── components/media.tsx (Media, Thumb)
        │ auth, path confinement, immutable cache
        └ sw.ts CacheFirst for /media/
```

`exercise_media` already carries `storagePath`, `mime`, `license`,
`attribution`, `sourceId`; the exercise detail repository already returns
media rows (`src/server/repositories/exercises.ts:426`). The list query
gains the first `image` row's path for the thumbnail.

## Related Code Files

- Create: `src/server/imports/exercise-media/match.ts`,
  `src/server/imports/exercise-media/fetch.ts`,
  `scripts/fetch-exercise-media.ts`,
  `src/app/media/[...path]/route.ts`,
  `src/server/media/serve.ts` (path confinement + content types),
  `src/components/media.tsx`
- Create tests: `tests/unit/exercise-media-match.test.ts`,
  `tests/unit/media-path-confinement.test.ts`,
  `tests/integration/exercise-media-upsert.test.ts`,
  `tests/dom/media.test.tsx`
- Modify: `src/server/repositories/exercises.ts` (thumbnail in list rows),
  `src/features/exercises/exercise-cards.tsx`,
  `src/features/exercises/exercise-detail.tsx`,
  `src/features/workouts/exercise-card.tsx`, `src/app/sw.ts`,
  `tests/unit/service-worker-routes.test.ts`, `package.json` (script
  `media:fetch`), `NOTICE.md`, `docs/DATA_SOURCES.md`,
  `docs/EXERCISE_IMPORT.md`, `docs/TRUENAS_DEPLOYMENT.md`, `docs/PWA.md`,
  `docs/ARCHITECTURE.md` (Media section)
- Delete: nothing

## Implementation Steps

1. Pin the dataset commit (`gh api repos/hasaneyldrm/exercises-dataset/commits`),
   read its `data/` layout and `NOTICE.md`; write the `DATA_SOURCES.md`
   section first so the licence position is on record before any file is
   fetched.
2. `match.ts` + unit tests with a small fixture (exact name, alias, equipment
   tie-break, ambiguous → unmatched). Run `--dry-run` against the dev DB and
   save the report to the plan's `reports/`.
3. `fetch.ts` + script: resumable download, upserts, integration test with a
   stubbed fetch. Back up the dev DB (data rows only, but the rule is the
   rule), run it for real, note the counts.
4. Serving route + confinement tests; `sw.ts` entry + route test update.
5. `media.tsx` port + DOM tests; wire into Library rows, detail route and
   Workout card; screenshots into `reports/screens-phase-07/`.
6. Docs, `NOTICE.md`; `pnpm verify`, integration, e2e. Commits:
   `feat(media): match knowledge-base exercises to the exercise dataset and
fetch their media`, `feat(media): serve and show exercise animations`.

## Success Criteria

- [x] `pnpm media:fetch --dry-run` reports matched / unmatched / ambiguous
      counts; the real run fills `exercise_media` for every match and is
      idempotent.
      Met: dry-run report `reports/media-match-260905.md` — catalog 3,240,
      dataset 1,324, matched 45, ambiguous 0, duplicates 1, no candidate
      1,278. Real run backed by `backups/cyclefit-dev-20260905T134039.dump`,
      wrote 90 media files (~4.6 MB) for the 45 matches and is idempotent on
      re-run (`tests/integration/exercise-media-upsert.test.ts`, 6 tests incl.
      an idempotency assertion).
- [x] Library rows, detail route and Workout card show the animation for a
      matched exercise and the placeholder glyph otherwise; attribution
      visible in the detail media section.
      Met: `src/components/media.tsx` (`Media`/`Thumb`, ported from openGym)
      wired into `src/features/exercises/exercise-list.tsx` (plan named
      `exercise-cards.tsx` — real file differs, see Deviations),
      `/library/[slug]` detail route (plan named `/library/[id]`), and
      `src/features/workouts/exercise-card.tsx` (minimizable, size kept in
      `localStorage`). 8 phone-width both-theme screenshots in
      `reports/screens-phase-07/` (library, library-detail, workout,
      workout-mini × dark/light). `tests/dom/media.test.tsx` (10 tests) covers
      the placeholder-glyph fallback and attribution rendering.
- [x] `/media/` is auth-guarded, path-confined (tests), immutable-cached and
      cache-first in the service worker; `/api/` caching rule unchanged.
      Met: `src/app/media/[...path]/route.ts` calls `requireApiUser()` before
      path resolution (401 anonymous, before any handler runs);
      `src/server/media/serve.ts` confines to `MEDIA_STORAGE_PATH`
      (`tests/unit/media-path-confinement.test.ts`, 15 tests) plus a
      review-driven `realPathWithinRoot` symlink-resolution check added after
      code review (not in this file's original design — see Deviations);
      `Cache-Control: public, max-age=31536000, immutable`; `sw.ts` gained a
      `CacheFirst` entry (`cyclefit-media`, 400 entries, 30 days,
      `tests/unit/service-worker-routes.test.ts`, 6 tests); `/api/*` stays
      excluded from the worker cache. Production build lists
      `/media/[...path]` as dynamic (ƒ), required for the per-request
      auth/confinement check.
- [x] No media file in git, in the image, or in any registry push;
      `DATA_SOURCES.md`, `NOTICE.md`, `TRUENAS_DEPLOYMENT.md` updated.
      Met: the pre-existing broad `/data/` ignore in `.gitignore` and
      `.dockerignore` already covers `data/media` — no new ignore pattern
      needed and none added (confirmed by code review). `docs/DATA_SOURCES.md`
      (pinned commit `7455efae41b330c265e7cd4b78dfa848e7ce5ebd`, the two-licence
      table), `NOTICE.md`, `docs/TRUENAS_DEPLOYMENT.md` (~140 MB sizing note),
      plus `docs/EXERCISE_IMPORT.md` and `docs/PWA.md` all updated and
      mutually consistent (same sha, same 45-match count, same attribution
      string).

## Delivered (2026-09-05)

Full pipeline shipped: match → fetch → serve → display. Three commits:
`4222fb9` (match and fetch), `0090aeb` (serve and show), `f5c7c6c` (docs and
`NOTICE.md`), pushed to `origin/main` on 2026-09-05.

Verified: `pnpm verify` (format, lint, typecheck, 1,314 unit+dom tests,
production build with `/media/[...path]` dynamic in the route table, SW
precaching 45 URLs / 1.67 MB) green; `pnpm test:integration` 444 across 26
files; `pnpm test:e2e` 31 passed. Two reports:
`plans/260903-0934-opengym-look-on-cyclefit/reports/code-reviewer-260905-phase-07-media.md`
(DONE_WITH_CONCERNS),
`plans/260903-0934-opengym-look-on-cyclefit/reports/tester-260905-phase-07-media.md`
(DONE).

Reviewer findings applied before the commits: the `realPathWithinRoot`
symlink check was implemented in `src/server/media/serve.ts` with unit tests
(High #1); a "do not run concurrently" caveat went into
`docs/EXERCISE_IMPORT.md` for the read-then-write `exercise_media` upsert
(High #2, no DB unique constraint, accepted as a one-shot-operator-script
risk); the licence-constant comment was corrected to match the
always-overwrite behaviour (Medium #4); the overclaiming e2e traversal
assertion was rewritten to pin that an encoded traversal is normalized away
and 404s before any handler, with the confinement proof left in the unit
tests where it belongs (Medium #3).

Not acted on, recorded as a follow-up: the addendum's finding #6
(`src/app/media/[...path]/route.ts` cache-first `CacheFirst` entry doesn't
invalidate on sign-out; assessed low severity since the cached bytes are
non-user-specific stock exercise animations, becomes relevant only if a
private-media type is ever routed through `/media/`).

## Deviations from this file's plan text (reality wins, not rewritten away)

(a) **Match count.** This file predicted "order of 1,000 matches out of
3,240" and the Risk Assessment's "Match quality" trigger was "far below
~800". The real overlap is **45**. Cause: openGym's catalog _is_
`hasaneyldrm/exercises-dataset` (every exercise it knows about came from that
file), while CycleFit's Knowledge Base is a functional-fitness catalog full
of clubbell, macebell and sandbag work the dataset has never heard of — two
different populations of exercise, not a matching-quality gap. Three
independent measurements (exact name, word-set, loosest-defensible token
overlap) agreed no deterministic normalization closes it, and fuzzy matching
was ruled out by decision (an exercise showing the wrong movement's animation
is worse than no animation). The user was asked and chose to ship the
pipeline and report the real count rather than add the curated alias file
the risk's response named. See "Match quality" fired below and
`reports/media-match-260905.md` for the full breakdown.
(b) **Dataset layout.** This file guessed openGym's `EXDB` short field names
(`n`, `bp`, `eq`, `tg`, `mg`, `sm`, `img`, `gif`) spread across several
`data/` files. The real dataset is one `data/exercises.json` array of 1,324
records with long field names: `id`, `name`, `category`, `body_part`,
`equipment`, `instructions`, `muscle_group`, `secondary_muscles`, `target`,
`media_id`, `image`, `gif_url`, `attribution` (`docs/DATA_SOURCES.md`).
(c) **File and route names.** This file names
`src/features/exercises/exercise-cards.tsx`; the real file is
`src/features/exercises/exercise-list.tsx`. It names the detail route
`/library/[id]`; the real route is `/library/[slug]`.
(d) **Symlink confinement not in the original design.** Code review's High
#1 found `resolveMediaPath` was purely lexical (no `fs.realpath`), not
exploitable today (the only writer is `fetchExerciseMedia`'s plain
`writeFile`) but a real gap the day an upload path exists. A
`realPathWithinRoot` check plus unit tests were added to
`src/server/media/serve.ts` before commit — this file's Related Code Files
listed `serve.ts` only for "path confinement + content types," not symlink
resolution.

## Follow-ups (not done, deliberately — carry into a later phase or backlog)

- Cache-first auth bypass after sign-out on `/media/` (addendum finding #6,
  low severity today — see Delivered above).
- Race-unsafe `exercise_media` upsert (no DB unique constraint on
  `(exerciseId, kind, sourceId)`) — documented as a "do not run concurrently"
  caveat rather than fixed; fine for a one-shot operator script, would need a
  real constraint if this ever runs from a scheduler.
- Eight findings from the parallel `/code-review` skill pass are in files
  **outside** this phase's diff — not phase 7 work, recorded here only so
  they aren't lost: `src/lib/workouts/workout-summary.ts:89`,
  `src/features/workouts/set-row.tsx:441`,
  `src/server/stats/repository.ts:96,153`,
  `src/domain/progression/from-cyclefit.ts:92`,
  `src/domain/progression/next-prescription.ts:160,397`,
  `src/features/workouts/exercise-card.tsx:260`,
  `src/features/workouts/failed-operations.tsx:166`.

## Risk Assessment

- **Media licence.** Gym visual's terms govern reuse, and the dataset's
  LICENSE says cloning grants no media licence. This phase copies openGym's
  posture exactly (operator fetches, nothing redistributed) and records it
  as personal use. Signal that it broke: any plan to publish the repo,
  images or a hosted demo. Response: strip media from that artefact or
  license it from Gym visual first.
- **Match quality — fired.** KB names come from a different vocabulary than
  the dataset. Assumption: exact normalized name plus aliases matches most of
  the overlap. Signal: dry-run match count far below ~800. **It fired**: 45
  matches, not ~800+. Response taken: not the curated-alias-file response
  this risk named — the user was asked and chose to ship the pipeline as-is
  and report the real count, because the gap is a different exercise
  vocabulary (functional-fitness vs. gym-machine), not a matcher weakness a
  few aliases would close. See Deviations (a).
- **Dataset disappears or moves.** Pinned sha; files already fetched stay in
  the volume. Response: switch the base URL, no code change elsewhere.
- **Serving from the app container.** Streaming ~1 MB GIFs through Next.js
  route handlers is fine for one user; the immutable cache and the service
  worker mean each file is fetched once per device.
