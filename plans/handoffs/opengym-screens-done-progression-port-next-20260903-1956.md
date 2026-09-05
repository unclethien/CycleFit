# Handoff — openGym screens shipped, progression port next

## Mission and current status

Rebuild CycleFit's Next.js frontend in openGym's design language while keeping
the server, offline and AI layers intact. Plan:
`plans/260903-0934-opengym-look-on-cyclefit/plan.md`.

Done — three of seven phases, all committed:

- Phase 1, licence and inventory (`8fe34d2`)
- Phase 2, design foundation: tokens, icons, controls, sheet stack, tab bar
  (`3b7f2c3`)
- Phase 3, the gym screens: Today (`4bf4b03`), Workout (`38dd708`), Plan
  (`831b61c`), plus close-out records (`4788c6c`, `e6e7764`)

Remaining — four phases, none started:

| Phase                                         | File                            | Depends on |
| --------------------------------------------- | ------------------------------- | ---------- |
| 4 progression engine port and workout prefill | `phase-04-progression-port.md`  | 3          |
| 5 Library, Settings, Login, onboarding        | `phase-05-remaining-screens.md` | 2          |
| 6 Stats: heatmap, muscle map, 1RM, history    | `phase-06-stats.md`             | 4, 5       |
| 7 exercise media pipeline                     | `phase-07-exercise-media.md`    | 3, 5       |

Cook order recorded in the plan: 4 comes after the AI first cycle plan's own
Phase 4. Phase 7 is P3 and the first thing dropped at the 2026-09-26 timebox.

No urgency was stated. Nothing is half-finished in the working tree — the last
slice ended on a green gate and a commit.

## Scope and guardrails

Constraints the user set, all still binding:

- **Never `git add -A`.** Stage explicit paths only.
- **Never touch another agent's uncommitted work.** A second agent shares this
  working tree. Its eight untracked paths are listed under Current state — do
  not stage, revert, stash, format or delete any of them.
- Run `pnpm format` only over your own paths.
- **Never run integration, verify or e2e from two processes at once.** They
  share the `cyclefit_test` database; concurrent runs produced 42 spurious
  failures. Tell subagents this explicitly.
- Run `pnpm verify` before `pnpm test:e2e`.
- Back up the database before any migration.
- No plan ids, phase numbers or audit labels in code, tests or commit messages.
- No AI references and no `Co-Authored-By` / `Claude-Session` trailer in
  commits. This overrides the harness attribution default.
- Do not print credentials. The two local test URLs are documented and safe to
  name; everything else stays redacted.
- Do not create Markdown outside `plans/` or `docs/`.
- Temporary `e2e/zz-*.spec.ts` files must be deleted after use.

Workflow guardrails from the plan: keep the server, offline queue and AI layers
untouched while porting UI; every file derived from openGym carries an origin
header naming the project, the pinned commit
`c42ba6b98e3776af5981f20c05ba392238799670`, a `frontend/src/...` path and
`AGPL-3.0`. `tests/unit/derived-file-headers.test.ts` enforces this.

## Current state

Observed by probe at 2026-09-03 19:56 America/Chicago:

- Repository: `/Users/thiennguyen/Documents/GitHub/CycleFit`
- Branch: `main`
- HEAD: `e6e7764ee7592d70b63279028295acb1ca66a511`
- **Ahead of `origin/main` by 7 commits — nothing is pushed.** Those are every
  commit of this plan, `8fe34d2` through `e6e7764`.
- No tracked file is modified. No work of mine is uncommitted.

Untracked, and **not mine — leave alone**:

```text
plans/260902-2007-fix-d6-review-findings/
plans/handoffs/d6-planned-and-validated-ready-to-cook-20260902-1450.md
plans/handoffs/d6-shipped-unpushed-phone-checks-and-ai-first-cycle-next-20260902-1940.md
plans/journals/2026-09-02-planning-the-ai-first-cycle-brainstorm-plan-validation.md
plans/journals/2026-09-03-pivoting-the-frontend-to-opengyms-look-and-planning-it.md
plans/reports/brainstorm-260902-1943-ai-first-cycle.md
plans/reports/researcher-260902-1959-equipment-data-locks.md
plans/reports/researcher-260902-1959-picker-state-labels.md
```

A `next dev` process (pid 30787, started ~4 h before this handoff) is running
and is not mine. Port 3100, used by the e2e standalone server, is clear.

Paths that matter for the next phase:

- `src/features/cycles/` — cycle list, editor, day card, the three sheets
- `src/features/workouts/` — logger, timers, finish, substitution
- `src/components/controls/` — the ported primitives, behind `index.ts`
- `src/features/ui/sheet-store.ts` — sheet stack; `<Sheets/>` and `<Toast/>`
  mount in `(app)/layout.tsx` **outside** the screens' providers
- `src/lib/cycles/describe.ts` — the shared phrasing for a cycle
- `src/app/globals.css` — plain CSS cascade layers, not Tailwind utilities
- `src/domain/` — **does not exist yet**; Phase 4 creates it

## Decisions and rationale

- **Sheets, not inline expansion, for every target edit.** The day card is a
  list of rows so that fourteen days stay legible on a phone. Cost: sheet
  content renders outside the screen's provider tree, so `form`, `engine` and
  `db` are passed as props, never pulled from context. Recorded in
  `docs/DESIGN_SYSTEM.md` §4 as validation rule V3 — input flows are sheets,
  detail pages stay routes.
- **Comparison against openGym's source, not its demo.** The demo no longer
  resolves, so Phase 3's visual check is class-by-class against the markup and
  stylesheet at the pinned commit. See
  `plans/260903-0934-opengym-look-on-cyclefit/reports/screens-phase-03/comparison.md`.
- **Locale of the cycle date range left as-is.** `formatDateRange` runs in a
  Server Component, so month names follow the server's locale. There is no
  per-user locale to thread down and nothing re-renders the list on the client.
  Recorded, not fixed; revisit when a second locale must be served.
- **Two success criteria deliberately left unticked** in `plan.md`: the
  screenshot criterion (Library, Settings and Login shots ship with Phase 5)
  and the "gates green after every phase" criterion (it spans phases 4-7,
  which have not run). Do not tick either without the underlying work.
- **`Stepper` gained `nullable`.** An emptied optional target must reach the
  schema as `null`, not snap to `0` — those say different things about a
  target. Documented in the primitives table.

## Work performed

This session finished Phase 3's Plan slice and closed the phase out.

Implementation: rewrote `cycle-list.tsx` as a Server Component grouping cycles
under Active / Drafts / Done; rewrote `cycle-editor.tsx` and `day-card.tsx` into
openGym's `RoutineEdit` grammar; added `exercise-settings-sheet.tsx` and
`group-settings-sheet.tsx`; rewrote `exercise-picker.tsx` against `SearchField`;
added `src/lib/cycles/describe.ts` so the server list and the client editor
print a cycle identically. Tests added: `tests/dom/exercise-settings-sheet.test.tsx`
(8), `tests/dom/cycle-list.test.tsx` (6), `tests/unit/cycle-describe.test.ts`
(10), plus rewrites in `tests/dom/cycle-editor.test.tsx`. `e2e/planning.spec.ts`
and `e2e/offline-workout.spec.ts` were updated to drive targets through the
settings sheet.

Three defects fixed during the work, each worth knowing about:

1. `DescribedExercise` failed to typecheck against react-hook-form's input
   type, which makes every planned-exercise field optional. Every field on the
   type had to become optional too.
2. RHF files an array-level error under `exercises.message`, not
   `exercises.root.message`, when the rows are not registered inputs — and
   after the sheet move they are not. `day-card.tsx` now reads
   `exercises.root.message ?? exercises.message ?? root.message`.
3. `.exrow .ss-label { min-height: 28px }` was overriding the global 44px
   tap-target floor, making the superset bracket too small to hit. The margins
   openGym paints around it became padding instead.

**Both required review subagents (`code-reviewer`, `tester`) were killed by an
API rate limit mid-run.** The review was performed in-session instead and that
is stated plainly in `plans/reports/review-260903-1900-plan-slice.md` — it is
not delegated work. Finding 3 above came out of that self-review.

A `project-manager` subagent then swept the plan files; its report is
`plans/reports/project-manager-260903-1900-opengym-plan-sync.md`. Its claims
were re-checked against `git show` before the commit. Two of its edits were
rewritten: a progress note that recorded the agent's own missing shell access
as if it were project history, and a sentence duplicating the overview.

No secrets were encountered; no redactions were applied to this artifact.

## Verification

Run at `831b61c`, the last code commit:

| Check                                      | Result                                                         |
| ------------------------------------------ | -------------------------------------------------------------- |
| `pnpm test`                                | 900 passed, 85 files                                           |
| `pnpm verify`                              | exit 0; `/today` and `/workout` still `○` static, `/plan*` `ƒ` |
| `pnpm test:integration`                    | 406 passed, 22 files                                           |
| `pnpm test:e2e`                            | 30 passed; port 3100 clear afterwards                          |
| eslint, tsc                                | clean                                                          |
| prettier over touched `plans/` and `docs/` | clean                                                          |

Phase 3's fifth criterion — the offline queue path untouched — was proved by
`git diff 3b7f2c3..831b61c -- src/lib/offline/ src/features/workouts/set-operations.ts src/features/workouts/session-operations.ts`
returning empty.

Not run since: the two docs commits (`4788c6c`, `e6e7764`) touch only Markdown,
so no suite was re-run after `831b61c`. `pnpm verify` does run
`prettier --check` over `plans/`, and every file in both commits was checked
individually.

Known trap, seen earlier on 2026-09-03: a backgrounded `pnpm verify` can stop
at `prettier --check` and never reach the production build, after which the e2e
`webServer` silently serves the previous standalone build — so CSS fixes do not
appear in screenshots. Read the log head, not only the exit code.

## Open risks and blockers

- **Seven commits are unpushed.** Nothing is lost, but nothing is backed up
  off-machine either. Decide whether to push before starting Phase 4.
- **Phases 4-7 are unstarted and were never authorised.** The sync-back agent
  suggested continuing straight through all four; that is the progression
  engine port, four screens, stats and a media pipeline. It needs the user's
  go-ahead, not an agent's suggestion.
- **`docs/PROGRESSION_ENGINE.md` does not mention the port.** Grepped, no hits.
  The plan's last success criterion expects it to point at the port; that
  rewrite is Phase 4 work and is still outstanding.
- Two subagent types were rate-limited earlier this evening. If they fail
  again, do the work in-session and say so rather than presenting it as
  delegated.
- `src/features/forms/fields.tsx` and `five-point-scale.tsx` are still alive
  and were meant to be removed by Phase 5.

## Exact next actions

**First safe step** — read
`plans/260903-0934-opengym-look-on-cyclefit/plan.md` and then
`phase-04-progression-port.md`, and confirm the Current state section above
still matches `git status` and `git rev-parse HEAD`. Nothing else is safe to
assume after a gap.

Then, in order:

1. Ask the user whether to push the seven commits on `main`, and whether Phase 4
   is authorised at all. Do not start implementing on the strength of the
   sync-back agent's suggestion.
2. If Phase 4 is authorised: confirm the cook order first. The plan says the AI
   first cycle plan's own Phase 4 comes before this one, and another agent has
   in-flight work on that plan (see its untracked reports). Resolve the
   sequencing with the user before writing code.
3. Scout openGym's `progression.js`, `onerm.js` and their tests at the pinned
   commit in the cache described under Source pointers, then create
   `src/domain/` per `phase-04-progression-port.md`. Every ported file needs
   the origin header or `tests/unit/derived-file-headers.test.ts` fails.
4. Verify with the narrow suite first (`pnpm test` for the ported unit tests),
   then `pnpm verify`, then `pnpm test:integration`, then `pnpm test:e2e` —
   never two at once.
5. Commit per slice with explicit paths and no trailers; sync the phase file's
   steps and criteria as you go rather than at the end.

## Source pointers

- Plan index: `plans/260903-0934-opengym-look-on-cyclefit/plan.md`
- Next phase: `plans/260903-0934-opengym-look-on-cyclefit/phase-04-progression-port.md`
- Phase 3 record, with per-step notes and evidence:
  `plans/260903-0934-opengym-look-on-cyclefit/phase-03-gym-screens.md`
- Visual comparison and 23 screenshots:
  `plans/260903-0934-opengym-look-on-cyclefit/reports/screens-phase-03/`
- Self-review of the Plan slice, including the rate-limit note:
  `plans/reports/review-260903-1900-plan-slice.md`
- Plan sync-back report:
  `plans/reports/project-manager-260903-1900-opengym-plan-sync.md`
- Session journal:
  `plans/journals/2026-09-03-rebuilding-the-plan-screens-as-day-cards-and-reviewing-my-ow.md`
- Design system, the authority for tokens, primitives, sheets and screen
  grammar: `docs/DESIGN_SYSTEM.md`
- Derivation and licence: `NOTICE.md`, `LICENSE`
- openGym upstream: `arvids-unavailable/openGym` at
  `c42ba6b98e3776af5981f20c05ba392238799670`. A local clone was cached under
  the session scratchpad at `.../scratchpad/opengym/`; scratchpad contents do
  not survive a new session, so re-clone at that exact commit if needed.
