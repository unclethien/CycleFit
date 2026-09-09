---
title: "Phase 4: Inbox interface, journeys and docs"
status: completed
---

# Phase 4: Inbox interface, journeys and docs

## Overview

What the user sees and what the docs say: the inbox and review screens, the
library entry point, the diff chip, the two browser journeys, the Dockerfile
line, and every document that describes the pipeline. One agent, in parallel
with phase 3, coding against the wire schemas in
`src/lib/inspiration/contract.ts` and the client names in `plan.md`
§"Service and routes" (stub them locally if phase 3 has not landed; the
controller reconciles).

## Requirements

- Pages: `src/app/(app)/inspiration/page.tsx` (force-dynamic,
  `requirePageUser`, `aiEnabled={env.ENABLE_AI}`, initial list from
  `listInspirations`) and `src/app/(app)/inspiration/[id]/page.tsx`
  (detail + `listExerciseTaxonomy()` for the create forms; 404 via
  `notFound()` for another user's row).
- `src/features/inspiration/inbox-screen.tsx` and `review-screen.tsx` per
  `plan.md` §"Interface", every test id as written there. TanStack Query for
  the list and detail (`inspirationKeys`); mutations invalidate them. Upload
  posts `FormData`; a 413 shows the cap in the inline error. Copy follows
  DESIGN_SYSTEM §1–3 and the existing screens' components
  (`src/components/controls`, sheets, chips); no new UI library.
- `library-screen.tsx` header link to `/inspiration` (`inspiration-link`);
  `bottom-nav.tsx` Library tab `owns: ["/inspiration"]`.
- `plan-diff-panel.tsx`: "From your inbox" chip on an `added` change with
  `sourceType: "inspiration"`.
- DOM tests: `tests/dom/inbox-screen.test.tsx` (submit disabled until a URL or
  file, status chips per status, needs-upload prompt, AI-off copy, drain posted
  once for a pending entry), `tests/dom/inspiration-review-screen.test.tsx`
  (matches render with rung and score, each outcome control posts the right
  decision, the name form appears with no candidates, failure copy per
  reason, decided candidate links to the library),
  `tests/dom/plan-diff-panel.test.tsx` (the chip). No jest-dom matchers.
- Journeys per `plan.md` §"Test doubles and journeys": `e2e/inspiration.spec.ts`
  (chromium) and `e2e/inspiration-ai.spec.ts` (chromium-ai). Build the PNG in
  the test (`Buffer.from(<1×1 PNG base64>)`) and pass it with
  `setInputFiles({ name, mimeType, buffer })`. Reuse `e2e/support/cycle-journey.ts`
  and the scenario helper pattern from `coach-conversation.spec.ts`.
  `playwright.config.ts`: `chromium-ai` `testMatch` adds `inspiration-ai`.
  `e2e/support/reset-database.ts`: `exercise_candidates`,
  `inspiration_segments`, `inspiration_media`, `inspirations` before the
  identity tables. Written, not executed: the controller runs them from a
  worktree build.
- `Dockerfile`: `apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*`
  in the runner stage, with a comment naming why. Do not run a Docker
  build. `.env.example`: a comment on `AI_VIDEO_MODEL` that the role must be
  vision-capable (frames are sent as images).
- Docs (read each section before editing; change only the owning paragraphs):
  `docs/INSPIRATION_PIPELINE.md` rewritten to what ships (frames as the
  model input, transcript deferred and why, resolver behaviour per platform,
  claim-and-drain processing, the AI-off path, the `media_analysis` stub, the
  planner integration as gate 13 now reads);
  `docs/PRODUCT_SPEC.md` §16 (when `introduce_inspiration_exercise` is
  unblocked), §18 (inspiration rows allowed under the offer), §19, §27
  journeys 19–21 rewritten to the shipped flow and the phase line;
  `docs/AI_ARCHITECTURE.md` (`analyzeExerciseMedia` implemented, `media-v1`,
  content parts, the stub scenario, fallback to `needs_review`);
  `docs/AI_SAFETY.md` (gate 13 as shipped, gates 11–12 amendments, caption
  block in the injection list, upload and URL validation: mime allowlist,
  size caps, public-host rule, private serving);
  `docs/DATA_MODEL.md` "Domain: inspiration" (the additive columns and
  nullable `ai_run_id`, when each status is written, `plan_drafts.diff`
  `sourceType`); `docs/ARCHITECTURE.md` "Media" (ffmpeg in the image; private
  inspiration media served with an ownership check and not cached by the
  worker); `docs/PWA.md` "Exercise media" (the exclusion); `docs/TRUENAS_DEPLOYMENT.md`
  (reverse-proxy body size for uploads, media dataset holds inspiration
  uploads); `docs/DATA_SOURCES.md` (an inspiration source row per approved
  inspiration).

## Implementation Steps

1. Read `plan.md`, `src/lib/inspiration/contract.ts`, `library-screen.tsx`,
   `custom-exercise-form.tsx`, `review-screen.tsx` (reviews), `cycle-editor.tsx`,
   `plan-diff-panel.tsx`, `bottom-nav.tsx`, `src/lib/query/keys.ts`,
   `e2e/cycle-review.spec.ts`, `e2e/ai-next-cycle.spec.ts`,
   `e2e/coach-conversation.spec.ts`, `e2e/support/*`, `playwright.config.ts`,
   `docs/DESIGN_SYSTEM.md` §1–3, and every doc section named above.
2. Screens and DOM tests, then wiring, then journeys (written), then
   Dockerfile and docs.
3. `pnpm typecheck`, `pnpm lint`, prettier on touched files (docs included),
   `pnpm vitest run --project unit --project dom`. No build, no Playwright, no
   integration, no Docker.

## Todo

- [x] Inbox and review screens with every outcome, the name form and polling.
- [x] Library link, nav ownership, diff chip; DOM tests green.
- [x] Two journeys written; config and reset updated.
- [x] Dockerfile ffmpeg; docs rewritten to what ships.

## Evidence (2026-09-09)

- Report: `plans/reports/fullstack-260908-inspiration-interface-docs.md`.
- Follow-up during the wave: both create forms require a movement pattern
  (`candidate-pattern`), prefilled from the ladder's normalized slug; both
  journeys choose a seeded slug before creating.
- Controller fix in `e2e/support/reset-database.ts`: the per-file reset also
  removes exercises whose source kind is `user` or `inspiration`, because the
  AI-off journey's created exercise otherwise survived into `library.spec.ts`
  and put the seeded count off by one (first run: 52 passed, 1 failed, 7 did
  not run).
- Worktree build of `10be360` (Next build + service worker), then the full
  Playwright suite: 60 passed in both projects, including
  `inspiration.spec.ts` (chromium) and `inspiration-ai.spec.ts` (chromium-ai).
  Worktree removed afterwards; no `public/sw.js` in the repository.
- DOM project: 65 files / 659 tests. Docker image not built here; the ffmpeg
  line is reviewed, not exercised.

## Success Criteria

- DOM tests, typecheck, lint and prettier green; both journeys pass on the controller's worktree run after phase 3 lands.
- Every sentence in the docs traces to shipped code or a named deferral; nothing describes transcripts or direct video as present.
