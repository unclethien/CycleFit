---
version: 1
slug: "src-app-app-inspiration-page-tsx"
primary_target: "src/app/(app)/inspiration/page.tsx"
related_targets: ["src/app/(app)/inspiration/[id]/page.tsx"]
---

## Scope

The Inspiration inbox, `/inspiration` (`InboxScreen`): adding a clip, photo or link, and the list of what was saved and what became of it. The per-entry review, `/inspiration/[id]`, extends this surface in the same world. Mode: Operate. Used seated, usually right after saving something from another app.

## Audience and task

The owner and invitees, turning a video, a photo or a link into an exercise in their library. Save it, see it being analysed, upload the file when a link cannot be fetched, open an entry to review what was found, and see which entries are settled or failed.

Constraints:

- Every test id, role and accessible name is kept: `inspiration-screen`, `inspiration-url`, `inspiration-file`, `inspiration-title`, `inspiration-submit`, `inspiration-submit-error`, `inspiration-ai-note`, `inspiration-ai-off`, `inspiration-item-<id>`, `inspiration-status-<id>`, `inspiration-upload-<id>`, `inspiration-empty`, `inspiration-load-error`.
- The seven status words stay exactly as `status-copy.ts` says them (Queued, Analysing, Needs upload, Needs your review, Approved, Rejected, Failed); the found line stays (`2 exercises found, 1 to review`, `No exercises found yet`).
- Polling, draining and upload behaviour are unchanged. Media privacy unchanged (`private-media-isolation.spec.ts`).
- 44px targets; 4.5:1 text contrast in both themes and every accent; the status icon is never the only carrier of a status, its word is always beside it.

## Direction contract

THESIS: each saved clip is a run, as in GitHub Actions. A status icon says queued, working, done or failed, and the line under the title says the step it is on, so the inbox reads as a run history, not a pile of cards.

OWN-WORLD: the contribution-log world as recorded in `src-app-app-workout-page-tsx.md`: neutral grounds, 1px bordered boxes with grey heads, pill labels, Mona Sans with tabular numerals, green for work done, blue for now, amber for "needs you", red only for failure.

STRUCTURE (locked 2026-09-25, surface round key d1b7fe89, card `runs`):

- **Header:** back to Library, `Inspiration`, the line `Save an exercise from a video, a photo or a link`.
- **Add box** first: head `Add something`; the link field with its help line, the file picker, the optional title, the AI note (or AI-off note), errors, and `Save` as the primary.
- **Runs:** newest first, grouped under day headings (`Today`, `Yesterday`, `Tue Sep 23`) in one bordered box per day. Each run is a ruled row:
  - A 16px status icon in a fixed column: hollow circle for Queued, a blue ring for Analysing (turning, still under reduced motion), an amber triangle for Needs upload and Needs your review, a green check for Approved, a muted slash for Rejected, a red cross for Failed.
  - The title (`entryTitle`), then the status as a label pill (`inspiration-status-<id>`), then the step line (the found line) small and muted.
  - A Needs-upload row carries its upload control inline under the step line.
  - The whole row is the link to `/inspiration/[id]`; the upload control sits outside the link.
- **Empty and error:** a line in a bordered box.
- **Review page (`/inspiration/[id]`, extension):** a run page: header with the entry's status icon and word, the media, the failure reason as an error box when failed, then each candidate as a ruled row with its match rung, and the approve or name-it-yourself actions as the box's footer.

FIRST VIEWPORT: at 375px: header, the add box with Save visible, and the first day heading with its first run.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance.

## Signature interaction and motion

The Analysing ring turns (1s linear) while an entry is being worked on and stops the moment the poll brings a new status; under reduced motion it is a static ring. No other motion.

## Reference artifacts

- Decision record: `/Users/thiennguyen/Documents/GitHub/CycleFit/plans/260925-0938-impeccable-frontend-redesign/reports/direction/payload-inspiration-round-1.json`, answer `runs`, code-led. Round keys in `surface-rounds.md` beside it.
