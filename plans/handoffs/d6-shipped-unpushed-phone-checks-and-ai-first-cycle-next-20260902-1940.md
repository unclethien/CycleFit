# Handoff: D6 shipped on main (unpushed), phone checks and the AI first cycle next

Captured 2026-09-02 19:40 America/Chicago. Successor: verify the Current state
section against the repo before acting.

## Mission and current status

**Desired outcome.** CycleFit Phase 3 (workout logger with offline sync)
reaches its dogfood gate: a real gym session logged from a cycle the app
generated, before 2026-10-15.

**Done this session.** The Phase 3 slice D6 "UI finish pass"
(`plans/260902-1433-phase-03-slice-d6-ui-finish-pass/`) is fully implemented,
reviewed, tested and committed on `main`, one commit per phase plus a pure
route move, a plan sync-back, a journal entry and one follow-up fix:

- `40fad47` equipment categories and the preset-first picker (data-only
  backfill of `equipment.category`)
- `e593264` `/settings` preferences screen; onboarding and settings share one
  equipment writer
- `ac04bce` pure `git mv` of signed-in routes into `src/app/(app)/`
- `09356d1` four-tab bottom bar from the `(app)` layout
- `8e8c50e` five-point button scales and label maps for every user-visible enum
- `19a1df9` parent-plan revision log, whole-app plan row, review reports
- `e7b29cd` session journal
- `672451c` fix: scale buttons use literal `border-scale-N` / `bg-scale-N`
  classes because Tailwind v4 only emits theme tokens a utility class uses;
  the previous inline `var()` left selected buttons invisible (user reported
  from a screenshot of `/today`)

**Remains.** Eight commits are unpushed. Phase 3 still has one code item (AI
first cycle, slice "4b") and several manual phone checks. Rescheduling is also
listed as remaining for Phase 3 but does not gate dogfooding.

**Priority.** Push first (the commits are the only copy). Then the phone
session, then plan 4b.

## Scope and guardrails

- Repository `/Users/thiennguyen/Documents/GitHub/CycleFit`, branch `main`.
  The user may also run a second agent against the same working tree.
- The database is never touched without a verified backup; the offline
  snapshot is never written by the UI; `/today` and `/workout` must stay
  `force-static` precached shells (`public/sw.js` precaches them).
- `pnpm verify` must be green throughout; run `pnpm format` before the gate;
  run `pnpm verify` before any `pnpm test:e2e` because e2e serves the
  standalone output of the last compile (a code change without a recompile is
  not what e2e tests).
- Never run the vitest integration project from two processes at once; it
  shares `cyclefit_test` and concurrent runs produced 42 spurious failures.
- `.env` keeps the compose `DATABASE_URL` and must not change; `.env.local`
  holds the host override. Never cat or grep either file. `AGENTS.md`,
  `CLAUDE.md`, `.claude/` are gitignored.
- Conventional commits, no AI references, stage explicit paths, no
  `git add -A`, no force-push, nothing written outside the workspace.
- Subagents: ask the user first. Do not treat subagent output as approval.
- Shell hooks: a hook refuses any command whose text contains the unspaced
  words "b·u·i·l·d" or "c·o·v·e·r·a·g·e"; another blocks any command text
  mentioning `node_modules/` or the Next output directory (`.n`+`ext`), even
  `rm`. The compile step therefore only runs inside `pnpm verify`.
- Stale Next route types after a route move: regenerate with
  `pnpm exec next typegen` plus a ~10 s `pnpm dev -p <free port>` run, then
  stop that process. Never kill the user's own dev server.
- Do not put plan IDs, phase numbers or audit labels in code comments, test
  names or commit messages.

## Current state

Observed 2026-09-02 19:40 via read-only probes:

- Branch: `main`
- HEAD: `672451c5233986f5b5614eb2557bbed011ba82af`
- `git status --short`: only
  `?? plans/handoffs/d6-planned-and-validated-ready-to-cook-20260902-1450.md`
  (the previous handoff; intentionally left untracked, as all handoffs are)
- Unpushed: 8 commits, `40fad47..672451c` (list above)
- A `next-server` (v16.3.2) belonging to the user listens on port 3000
  (PID 73300, started 19:32). It is not the agent's; do not stop it.
  Playwright uses port 3100 via `pnpm start:standalone` with
  `reuseExistingServer` outside CI.

Relevant paths:

- `src/features/forms/five-point-scale.tsx` (scale control, `SCALE_COPY`,
  `STEP_CLASSES`), `src/features/forms/fields.tsx` (`ChoiceField`,
  `ChipField`), `src/lib/onboarding/labels.ts`, `src/lib/cycles/labels.ts`
- `src/app/(app)/layout.tsx`, `src/features/navigation/bottom-nav.tsx`,
  `src/app/globals.css` (`@theme` tokens, `--bottom-nav-height`,
  `.app-shell > main`)
- `src/app/(app)/settings/page.tsx`, `src/features/settings/preferences-screen.tsx`,
  `src/app/api/settings/preferences/route.ts`, `src/server/repositories/profile.ts`
- Plans: `plans/260902-1433-phase-03-slice-d6-ui-finish-pass/` (completed),
  `plans/260824-1805-cyclefit-whole-app-implementation/phase-03-workout-logger-with-offline-sync.md`
  (revision log entry dated 2026-09-02, open boxes at the success criteria)

## Decisions and rationale

- **Option controls are `aria-pressed` toggle buttons in a `role="group"`
  fieldset, not ARIA radios.** The code-reviewer showed the radio role claimed
  arrow-key navigation that was not implemented, and that a radio must not
  clear when re-activated while the scale is required to clear on re-tap so
  "unanswered" stays reachable. Pressed buttons match the day and equipment
  pickers already in the repo. Behaviour unchanged.
- **Scale colours are literal per-step utility classes.** Tailwind v4 emits a
  theme variable only when a utility uses it (confirmed against the Tailwind
  docs). `@theme static` was the alternative; literal classes were chosen so
  nothing depends on emission semantics.
- **Scale copy lives once** in `SCALE_COPY`; the check-in builds its list from
  it, the finish panel reads energy and soreness from it.
- **Not taken:** a shared option-group primitive for `ChoiceField` and
  `FivePointScaleField` (differing option shape and toggle-off; revisit on a
  third option group). **Deferred:** the cycle list's status chip
  (`src/features/cycles/cycle-list.tsx`, "Draft") and the editor's sentence
  ("a draft") remain two label maps for one enum.
- Equipment is validated before movement patterns in `saveOnboarding`, pinned
  by an integration test; Settings is online and DB-authoritative and the
  logger sees changes on its next snapshot read.
- Bottom bar shows on `/workout` too; revisit after the first phone session if
  it attracts taps mid-set.

Reports: `plans/reports/code-reviewer-260902-1918-d6-phase-04-*.md` (with a
"Resolution" section), `plans/reports/tester-260902-1920-d6-phase-04-*.md`,
and the Phase 1 to 3 reports named `*-d6-phase-0{1,2,3}-*.md`.

## Work performed

- Cooked D6 Phases 1 to 4 with a code-reviewer and tester pass after each,
  user approval at every gate, one commit per phase, no push.
- Synced all D6 phase files and `plan.md` to completed (`ak plan check`,
  `ak plan reindex --apply`, `ak plan validate <dir>`); wrote the parent
  Phase 3 revision-log entry and updated the whole-app plan row.
- Wrote and committed the journal
  `plans/journals/2026-09-02-d6-ui-finish-pass-presets-settings-bottom-nav-button-scales.md`
  (`ak journal create` stamped the UTC date; renamed and fixed by hand).
- Diagnosed and fixed the invisible selected-button bug from the user's
  screenshot; confirmed the new e2e guard fails against the old markup by
  recompiling the old control and watching Playwright report a transparent
  fill, then restored and recompiled the fix.
- Saved a project memory note on the tooling quirks above.
- No secrets appeared in any captured output; zero redactions applied.

## Verification

At HEAD `672451c`:

| Check                                                      | Outcome                                                                       |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `pnpm verify` (format, lint, typecheck, unit+dom, compile) | exit 0, 73 files / 802 tests                                                  |
| `pnpm test:integration`                                    | 22 files / 401 tests (last run at `8e8c50e`; the fix is UI-only)              |
| `pnpm test:e2e`                                            | 30 passed, including the new painted-fill assertion in `e2e/planning.spec.ts` |
| Mutation: old scale markup + new e2e                       | fails with `Received: "rgba(0, 0, 0, 0)"` (guard is real)                     |
| `/today`, `/workout` static and precached                  | confirmed at `09356d1` and unchanged since                                    |

Not run: anything on a physical iPhone; visual contrast of the five scale
colours in a browser; changing units in Settings then reopening `/workout`;
the `/workout` viewport check with the finish panel open and the bottom bar.

## Open risks and blockers

- Eight commits exist only locally. Push is the first action.
- Manual phone checks outstanding (list in Exact next actions); any failure
  becomes a small `/ak:fix`.
- The AI first cycle (Phase 3 success criterion "Onboarding → AI-generated
  first cycle → validated → approved → active, template fallback when AI is
  unavailable") is unplanned code work. An earlier handoff
  `plans/handoffs/phase-03-slice-d-and-ai-first-cycle-20260825-2219.md` may
  hold prior thinking; verify it against the current repo before reuse.
- Open Phase 3 boxes also include "previous performance prefills correctly"
  and "rest timer ±2 s after 3-min screen lock" (manual iPhone tests).
- The reviewer's Low finding on colour contrast is still open.

## Exact next actions

1. **First safe step**: `git fetch origin && git status -sb` to confirm
   `main` is 8 ahead and not diverged, then `git push origin main` after the
   user confirms (pushing is outward-facing; the user has only ever chosen
   "commit, don't push" so far).
2. Phone session on the installed PWA, batching: `/workout` with the finish
   panel open and the bottom bar; units change in Settings then `/workout`;
   scale colour contrast; previous-performance prefill; rest timer after a
   3-minute lock; the equipment presets flow. Tick the matching boxes in the
   parent Phase 3 file and the D6 plan step notes; route failures to `/ak:fix`.
3. `/ak:brainstorm` then `/ak:plan` for the AI first cycle (4b): OmniRouter
   planner from onboarding, draft validation, user approval, activation,
   template fallback with `ENABLE_AI=false`. Read
   `plans/260824-1805-cyclefit-whole-app-implementation/phase-03-workout-logger-with-offline-sync.md`
   and the 2026-08-25 handoff above first.
4. After 4b, rescheduling, then Phase 4 (deterministic engine) once real logs
   exist.

## Source pointers

- D6 plan: `plans/260902-1433-phase-03-slice-d6-ui-finish-pass/plan.md` and
  `phase-01..04-*.md`
- Whole-app plan: `plans/260824-1805-cyclefit-whole-app-implementation/plan.md`;
  Phase 3 file as above (open boxes near the success criteria, revision log
  entry "2026-09-02 — D6: the UI reads finished")
- Previous handoffs: `plans/handoffs/d6-planned-and-validated-ready-to-cook-20260902-1450.md`,
  `plans/handoffs/phase-03-slice-d-and-ai-first-cycle-20260825-2219.md`
- Journal: `plans/journals/2026-09-02-d6-ui-finish-pass-presets-settings-bottom-nav-button-scales.md`
- Reports: `plans/reports/*-d6-phase-0{1,2,3,4}-*.md`
- Tailwind theme emission rule: https://tailwindcss.com/docs/theme
  ("Generating all CSS variables")
- Playwright config: `playwright.config.ts` (port 3100, `pnpm start:standalone`,
  `reuseExistingServer` outside CI)
