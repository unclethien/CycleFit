---
title: "openGym flow conformance: four phases, then a contrast measurement that was lying"
date: 2026-09-13
summary: "Implemented the four-phase openGym conformance plan and closed it with a real before/after capture run; the interaction audit's contrast maths had to be rewritten to composite alpha before its numbers meant anything."
---

# openGym flow conformance: four phases, then a contrast measurement that was lying

## What happened

Executed `plans/260913-1043-opengym-flow-conformance` end to end. Phases 1-3 changed
behaviour: native form submission on Login/Register, password reauthentication with
owner verification, Settings rows for training setup and install help, an actionable
Start destination on the idle `/workout` screen, an activation gate that refuses a draft
with unsaved edits, focused workout mode with a Focus/Overview bar, and `CoachHost` —
one `CoachConversation` mounted by the `(app)` layout, so `/coach` is the same
`<section id="coach-panel">` with `.full` and `role="main"` rather than a second
conversation.

Phase 4 was the acceptance run. The "before" half is a real build of `main@57c76e8` in an
isolated worktree, not remembered screenshots: 21 screens x 4 viewport/theme combinations.
The "after" half is 47 screens x 4. Plus a scripted interaction audit at 375px covering
106 controls, keyboard traversal and reduced motion.

Three things cost real time:

- **The contrast numbers were wrong.** `luminance()` read the element's _stated_ `color`
  and ignored its alpha, so `--label-3` (`rgba(235,235,245,0.32)`) scored as if it were
  near-white — "muted body 17.73:1". Rewritten to composite the foreground over the
  background behind it before computing luminance. `--label-3` then measured **2.65:1**;
  a hand computation gave 2.64:1. Every earlier pass of this audit was reassuring for
  the wrong reason.
- **`fullPage` screenshots lie about `position: fixed`.** Sheets, pickers and the rest
  timer paint somewhere in the middle of a tall document instead of over the viewport.
  That is a picture of the capture, not of the state. Added a viewport-only shot for the
  seven overlay states rather than filing the artefact as a defect.
- **The baseline worktree would not build.** pnpm 11 wanted to purge the symlinked
  `node_modules` (`ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY`), and once past that
  Turbopack rejected the symlink as pointing out of the filesystem root. Fix: delete the
  top-level symlink, `pnpm install --frozen-lockfile` (3s), build clean.

Final gate: `pnpm verify` — 204 test files, 2863 tests, exit 0.

## Decision

Did **not** change `--label-3`. It has 106 `.dim` call sites and 13 references in
`globals.css`; raising its alpha is a system-wide design decision, not a conformance fix.
Recorded as an open question with a concrete recommendation (~0.55 dark / ~0.5 light
clears 4.5:1 on `--surface`) rather than decided unilaterally.

Same reasoning for the two other measured-but-unfixed findings: the `Segmented` cell hit
area is 42px against the stylesheet's own stated 44px minimum, and `/history/import` plus
the Inspiration inbox use a raw `<input type="file">`.

## Next steps

- Decide `--label-3`: raise alpha, restrict `.dim` to non-essential text, or accept.
- Decide the `Segmented` 42px hit area and the raw file inputs.
- The work is uncommitted at `57c76e8` + 42 changed paths; the tree is the deliverable.
- Evidence: `plans/260913-1043-opengym-flow-conformance/reports/phase-04-visual-and-journey-acceptance.md`
  and `captures/{before,after}/` + `captures/interaction-audit-375.json`.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
