# Phase 4 — Visual and journey acceptance

Acceptance record for
[phase 4](../phase-04-visual-and-journey-acceptance.md). Every "before" claim is
read from a build of `main@57c76e8` in an isolated worktree; every "after" claim
is read from the working tree. Nothing below is inherited from an earlier run.

## 1. What was run, and what it returned

| Command                                                             | Where                                | Outcome                                                                                                                                        |
| ------------------------------------------------------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm verify` (format:check → lint → typecheck → unit+DOM → build)  | working tree                         | **exit 0**. 204 test files, 2863 tests passed. Build kept `○ /today`, `○ /workout`, `○ /history`, `○ /~offline` static and `ƒ /coach` dynamic. |
| focused DOM suites (11 files)                                       | working tree                         | **162 tests passed**                                                                                                                           |
| `pnpm test:e2e`                                                     | working tree                         | **69 passed, exit 0, 2.7 m**, `retries: 0`, no flakes                                                                                          |
| `pnpm build` (`next build && serwist build`)                        | `.claude/worktrees/baseline-57c76e8` | **exit 0**, service worker precaching 51 URLs / 1.78 MB                                                                                        |
| capture suites (`visual-acceptance`, `captures/coach-conversation`) | working tree                         | **8 passed, exit 0**                                                                                                                           |
| `interaction-audit`                                                 | working tree                         | **1 passed, exit 0**                                                                                                                           |
| `visual-baseline`                                                   | baseline worktree                    | **4 passed, exit 0**                                                                                                                           |

`pnpm verify` failed once, on `format:check`, for
`reports/phase-03-coach-and-supporting-surfaces.md`. Prettier formats `plans/`
too; `pnpm exec prettier --write` on that one file fixed it and the re-run was
clean. No source file was involved.

No initial-navigation failure occurred in any run. The four capture failures
that did occur were assertion errors in the temporary capture specs, not
product faults, and each is recorded with its cause in §6.

### Evidence on disk

- `captures/before/{375,1280}-{dark,light}/` — 21 screens each, from
  `main@57c76e8`.
- `captures/after/{375,1280}-{dark,light}/` — 47 screens each (39 app + 8 coach).
- `captures/interaction-audit-375.json` — hit areas, contrast, keyboard
  submission, reduced motion.

## 2. Per-screen disposition

Functional column = what the browser proved. Rendered column = the judgement of
the capture against the representative workout's design language (primary
action, hierarchy, density, navigation, empty/loading/error feedback). A pass in
one never implies the other.

### Mapped screens this plan changed

| Screen                                        | Functional                                                             | Rendered                                                                                                                                                                                                                       | Disposition                                                                         |
| --------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| Login (`01`)                                  | Enter in the password field submits, pointer never used (audit)        | Pixel-identical to baseline; heading 21:1, primary action 10.39:1                                                                                                                                                              | **Keep.** Intentional difference is behavioural only.                               |
| Register (`02`)                               | Same, proven separately                                                | Pixel-identical to baseline                                                                                                                                                                                                    | **Keep.**                                                                           |
| Settings (`33`)                               | Both new rows render and open                                          | Two new `.lrow`s — "Open training setup" in _Training schedule_, "How to install CycleFit" in _About_ — use the existing icon/title/subtitle/chevron grammar. Baseline had neither.                                            | **Improve, done.** Discoverability was the gap; the rows carry no new grammar.      |
| Settings → install help (`34`)                | Sheet opens, `Close` dismisses                                         | Standard bottom sheet, same copy component as the Today card                                                                                                                                                                   | **Keep.**                                                                           |
| Plan editor, edited draft (`13`)              | `activate-cycle` disabled while `activate-needs-save` is shown         | Baseline offered an enabled "Start this cycle" over an unsaved edit. After: the control is dimmed with the reason above it — "Save your changes first. Starting now would use the last plan you saved, not the one on screen." | **Improve, done.** The strongest single fix in the plan.                            |
| Workout, idle (`16`)                          | `/workout` with nothing in progress renders today's card and starts it | Baseline was a dead end: an icon, "No workout in progress.", "Back to today". After: the exact Today card — day line, three exercises with prescriptions, `Start`, "Take rest today".                                          | **Improve, done.**                                                                  |
| Workout, focused (`17`)                       | Focus is the default view; prev/next enabled; drafts survive switching | New: "Exercise 1 of 3 / 0-2 sets", a Focus·Overview `Segmented`, chevron steppers. One exercise card on screen instead of three.                                                                                               | **Improve, done.** One decision per screen, which is the journey the plan is about. |
| Workout, overview (`18`)                      | The segmented control returns the whole-workout list                   | Baseline's active-workout layout, plus a per-exercise chevron that jumps into focus.                                                                                                                                           | **Intentional difference.** The old view is preserved as a mode, not deleted.       |
| Workout, rest timer (`19`)                    | `rest-timer` visible after the first completed set                     | The bar sits above the tab bar: "Rest 2:00", −15s / +15s / Restart / Skip. Set 1 shows `60 / 8` with "Saving" beneath it.                                                                                                      | **Keep.**                                                                           |
| Workout, finish (`21`)                        | Finish sheet opens with the session summary                            | Duration / Volume / Sets / PRs tiles, energy and soreness scales, notes, `Finish workout`, `Keep going`.                                                                                                                       | **Keep.**                                                                           |
| Today (`14`, `22`)                            | Unchanged                                                              | Pixel-identical to baseline apart from the account name.                                                                                                                                                                       | **Keep, unchanged.**                                                                |
| Today, offline (`24`)                         | Notice renders with the queue count                                    | "Offline — showing what this device last saved", `Offline · 8 pending`, rest control dimmed, "Plan changes need a connection. Your workouts still log offline."                                                                | **Keep.**                                                                           |
| History, unsynced (`23`)                      | Notice renders while `/api/workouts/ops` is blocked                    | Now a `.card` on the same surface and 14px radius as the rows beneath it; it read as a bolted-on banner before.                                                                                                                | **Improve, done.**                                                                  |
| Coach, panel (`41`, `42`)                     | One conversation, opened over the screen the question was asked from   | Disclosure card, right-aligned question bubble, reply, composer, `Ask` + `Delete conversation`.                                                                                                                                | **Keep.**                                                                           |
| Coach, full screen (`43`)                     | Same conversation, same composer, after `coach-panel-expand`           | `/coach` shows the identical transcript with a house button; nothing is re-asked or lost.                                                                                                                                      | **Improve, done.** This is the continuity the phase existed for.                    |
| Coach, proposal (`44`)                        | Proposal recorded, not applied                                         | The review card sits in the panel's own scroll. At 375 the card is taller than the panel's visible conversation area, so approve/reject need a scroll — see §4.                                                                | **Keep, with a noted limit.**                                                       |
| Coach, minimized with a change waiting (`45`) | Bubble carries `aria-label` "…1 change waiting"                        | The pending review survives minimizing.                                                                                                                                                                                        | **Keep.**                                                                           |
| Coach, model down (`46`)                      | Stub returns 503; `coach-failure` renders                              | Failure is said in the conversation with a retry, not hidden.                                                                                                                                                                  | **Keep.**                                                                           |
| Coach, offline (`47`)                         | Panel still opens on `/today`'s precached shell                        | Offline notice and the panel coexist.                                                                                                                                                                                          | **Keep.**                                                                           |
| Coach route with AI off (`36`)                | `/coach` renders the disclosure and the unavailable card               | Baseline and after are the same screen plus one hairline above the composer.                                                                                                                                                   | **Keep.** The AI-off deployment is unharmed by the single-host change.              |
| Offline fallback (`03`)                       | Renders without a connection                                           | One `btn primary` back to Today; body copy 6.36:1.                                                                                                                                                                             | **Keep.**                                                                           |
| Install walkthrough (`04`)                    | `install-continue` advances to onboarding                              | Identical to baseline. The two platform disclosures still paint the native `<details>` triangle rather than the `.item` chevron — pre-existing, unchanged here.                                                                | **Keep; finding recorded (§4).**                                                    |

### Supplemental screens, enumerated as separate states

| State                                        | Capture                | Rendered assessment                                                                                                                                                                                        | Disposition                  |
| -------------------------------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| Onboarding                                   | `05`                   | Unchanged from baseline.                                                                                                                                                                                   | Keep.                        |
| Plan, generated draft                        | `06`                   | Unchanged.                                                                                                                                                                                                 | Keep.                        |
| Plan, no cycles                              | `07`                   | Unchanged.                                                                                                                                                                                                 | Keep.                        |
| Plan editor, empty / filled / saved / active | `08`, `11`, `12`, `15` | Unchanged apart from the activation gate above.                                                                                                                                                            | Keep.                        |
| Exercise picker                              | `09`                   | Sheet, unchanged.                                                                                                                                                                                          | Keep.                        |
| Exercise settings                            | `10`                   | Sheet, unchanged.                                                                                                                                                                                          | Keep.                        |
| Workout weigh-in                             | `17a`                  | Bodyweight sheet still gates the logger when the day has a bodyweight lift.                                                                                                                                | Keep.                        |
| Workout, all sets logged                     | `20`                   | Unchanged.                                                                                                                                                                                                 | Keep.                        |
| Stats overview / body / exercises            | `28-*`                 | Unchanged.                                                                                                                                                                                                 | Keep.                        |
| Stats history                                | `25`                   | Unchanged.                                                                                                                                                                                                 | Keep.                        |
| **History detail**                           | `26`                   | Route, `.hdr.back` + one card per exercise, every set listed with reps and load. Reads correctly.                                                                                                          | Keep.                        |
| **History import**                           | `27`                   | The file control is the browser's raw `<input type="file">` ("Choose File No file chosen") inside a `.sect-b`, beside styled controls. The unit helper text is `.small.dim` — measured at **2.65:1** (§4). | Keep; two findings recorded. |
| Library list / detail                        | `29`, `30`             | Unchanged.                                                                                                                                                                                                 | Keep.                        |
| **Library new**                              | `31`                   | At 375 the `Measured as` row title wraps to two lines beside its value; legible, no clipping, but tight. Field labels measure 5.95:1.                                                                      | Keep; finding recorded.      |
| **Inspiration inbox**                        | `32`                   | Same raw `<input type="file">`; the "Your inbox / Nothing saved yet" empty state sits outside a card while everything above it is carded.                                                                  | Keep; finding recorded.      |
| Settings security                            | `35`                   | Username, Password `Set`, passkeys, invites, sign out. Renders correctly; the reauthentication work of phase 1 is exercised by the DOM suite and the e2e recovery journey, not by a still capture.         | Keep.                        |

## 3. Journeys confirmed in a browser

- **Focused-mode draft retention** — switching Focus↔Overview and stepping
  between exercises keeps row drafts and the timer; `tests/dom/workout-focus.*`
  plus the `18`/`19` captures taken either side of the switch.
- **Owner-safe recovery** — password reauthentication verifies queue ownership
  before the drain resumes (`e2e/workout-recovery.spec.ts`, in the 69-test run).
- **Saved-only activation** — `13`, above.
- **Direct Start** — `16`, above; `/workout` idle now starts today's workout.
- **Coach continuity** — `40`→`47`: ask in the panel, expand to the route, walk
  back to `/today`, minimize with a proposal still waiting, meet a provider
  failure, then go offline. One conversation throughout, no duplicate sends.

## 4. Interaction audit (measured, 375 × 812, dark)

`captures/interaction-audit-375.json`.

**Keyboard.** Enter in the password field submits both `/register` and `/login`
with no pointer event anywhere in the run. This is the phase-1 repair, proven
rather than asserted.

**Reduced motion.** Probed on two classes that actually move:

| Class        | Default             | `prefers-reduced-motion: reduce` |
| ------------ | ------------------- | -------------------------------- |
| `.sheet`     | `animation: 0.34s`  | `0s`                             |
| `.today-row` | `transition: 0.14s` | `0s`                             |

The blanket rule at `globals.css:297` does what it claims.

**Touch targets.** 106 controls measured; 32 fall under 44 px in one dimension.
Every one is a pre-existing shared control, none introduced or resized by this
plan:

- `Segmented` cells paint 28 px and expand to a 42 px hit area (`pick-theme-*`,
  `pick-unit-system-*`, `pick-effort-scale-*`, `pick-coach-response-length-*`) —
  2 px short of the stated 44, by the stylesheet's own `::before` inset;
- steppers `Decrease`/`Increase` are 36 × 44 — short on width only;
- the numeric fields inside them (`max-minutes-input-value`,
  `preferences-rest-seconds-value`) are ~22 px tall, but they are typed into,
  not tapped, and the stepper buttons flank them;
- `password-input-toggle` is 32.5 × 44. `git diff` shows `password-field.tsx`
  gained only an `aria-describedby` prop in this plan; its metrics are untouched;
- tab-bar slots measure 43.9 px — a sub-pixel rounding of 44, not a real gap;
- inline text links (`a`, 16-18 px tall) are the genuine misses.

**Contrast.** The probe was rewritten during this phase: it read the _stated_
colour and ignored its alpha, which scored a 32 %-opacity grey as near-white.
It now composites the text over the surface actually painted behind it. Numbers
below are from the corrected probe.

| Screen                      | Element                              | Painted            | On               | Ratio               |
| --------------------------- | ------------------------------------ | ------------------ | ---------------- | ------------------- |
| register / login            | heading                              | `rgb(255,255,255)` | `rgb(0,0,0)`     | 21                  |
| register / login / offline  | primary action                       | `rgb(0,0,0)`       | `rgb(48,209,88)` | 10.39               |
| settings                    | row title                            | `rgb(255,255,255)` | `rgb(28,28,30)`  | 17.01               |
| offline / settings / import | `--label-2` muted text               | `rgb(141,141,147)` | `rgb(0,0,0)`     | 6.36                |
| library-new                 | `--label-2` on a card                | `rgb(152,152,159)` | `rgb(28,28,30)`  | 5.95                |
| history-import              | **`--label-3` helper text (`.dim`)** | `rgb(94,94,99)`    | `rgb(28,28,30)`  | **2.65 — fails AA** |

### Findings recorded

Findings 1-3 were brought back for a decision and then acted on; §9 records what
changed and what it measures now. Findings 4-5 stand as recorded.

1. **`--label-3` fails WCAG AA as body text.** _Fixed — see §9._ Dark: `rgba(235,235,245,0.32)`
   over `--surface` measures 2.65:1 against a 4.5:1 requirement. Light states
   `rgba(60,60,67,0.3)` over `#ffffff`, which is lower still; the audit runs in
   one theme, so only the dark figure is measured. `.dim` is used 106 times
   across `src/`, and `--label-3` is referenced at 13 places in `globals.css`.
   Raising the alpha is a design-system decision affecting every screen, so it
   is brought back rather than taken: **this needs your call.**
2. **Raw `<input type="file">` on `/history/import` and the Inspiration inbox.**
   _Fixed — see §9._
   The browser's own "Choose File No file chosen" sits inside a `.sect-b` beside
   fully styled controls. Both screens are outside this plan's touched files.
3. **`Measured as` row title wraps at 375 px** on `/library/new`. `.lrow-v`
   already ellipsises and `.lrow-m` already shrinks, so nothing is clipped or
   overlapped; the row is merely tight. Cosmetic.
4. **Install walkthrough uses native `<details>` markers**, not the `.item`
   chevron grammar. Identical at baseline.
5. **A coach proposal is taller than the panel's conversation area at 375 px.**
   Approve/reject are reachable by scrolling inside the panel, and the
   full-screen presentation is one tap away, which is the design's own answer.

## 5. Capture method, and one artifact to know about

Theme is set twice so no screen is photographed mid-flip: an init script seeds
`localStorage["cyclefit.theme"]` for the pre-profile screens, then the profile
preference is saved through the Settings UI once a profile exists (after that
`AppearanceSync` is the authority).

The unsynced-history state is held still by aborting `**/api/workouts/ops`
only. Going offline instead would take `/stats` with it, since history is a
server read.

**Artifact:** `fullPage: true` paints `position: fixed` chrome — the tab bar,
the rest-timer bar, the coach panel — partway down a document taller than the
window, instead of over it. The seven overlay states (`09`, `10`, `17a`, `19`,
`21`, `27`, `34`) and the five panel states (`41`, `42`, `44`, `46`, `47`) are
therefore captured at viewport size; the rest stay full-page so whole-page
layout is visible. Where a full-page capture shows the tab bar mid-scroll, that
is the screenshot, not the app.

## 6. Capture failures and their causes

| Failure                                                 | Cause                                                                                        | Resolution                                                                                                            |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `activate-cycle` click hung for the whole action budget | `activationBlocked` also sets `disabled`, so the click waited forever for actionability      | Assert `activate-needs-save` visible and the button disabled; added `actionTimeout: 20_000` to every capture describe |
| `toHaveURL(/\/workout\//)` got `/workout`               | The active logger has no `/[sessionId]` segment                                              | Wait for `workout-focus-bar` instead                                                                                  |
| overview click intercepted by `.mback`                  | A bodyweight lift on the day opens the weigh-in sheet first                                  | Capture it as `17a`, then skip it                                                                                     |
| `set-load` fill timed out on row 5                      | A bodyweight set has no load box                                                             | `fillIfPresent` helper                                                                                                |
| coach captures: `/plan` instead of `/plan/<id>`         | The spec navigated away from onboarding's draft before the helper that deletes it            | Go straight from onboarding; move the theme save after the build                                                      |
| coach captures: bubble click intercepted by the panel   | Leaving `/coach` keeps the conversation open as a panel — the continuity being tested        | `openPanel()` clicks only when `aria-expanded` is `false`                                                             |
| coach captures: no `coach-proposal`                     | The shared builder plans one day; an engine option needs the same exercise on a _future_ day | Local builder puts the exercise on day 0 and day 2                                                                    |
| baseline captures: no `coach-panel` on `/coach`         | At `57c76e8` the route built its own conversation                                            | Wait for `coach-disclosure`                                                                                           |

## 7. Diff review

- 28 tracked files changed (+2272 / −452) plus 8 new files, all under `src/`,
  `tests/` and `public/sw.js` (a build output). Nothing outside the plan's
  surfaces.
- No secrets, tokens, keys, dotenv content or personal data. Every `password`
  match in the diff is a form field, a label, an `autoComplete` value or the
  reauthentication flow.
- Attribution: no upstream openGym source was copied in this phase, so
  `NOTICE.md` and the derived-file headers are unchanged and still accurate.
- Baseline commit: `57c76e8`. **The work is uncommitted** — no commit was made
  in this phase; the tree is the deliverable for your review.

### Manual device tests NOT performed

Named, not ticked. None can be done from a headless Chromium:

- installing to a real iPhone Home Screen and cold-starting it offline;
- Face ID / platform-authenticator passkey registration and sign-in on a device
  (e2e uses a virtual authenticator);
- a real push notification delivered to a device;
- iOS Safari standalone-mode display and safe-area insets.

## 8. Processes and cleanup

Ports 3100 / 3101 / 3199 were inventoried before each run and released after
it; `lsof` confirms none is held now. Only processes started here were stopped.
The `cyclefit_e2e` database was dumped before the first run
(`backups/cyclefit_e2e-before-0020.dump`) even though the suite resets it by
design. The three temporary capture specs and the baseline worktree are removed
in the finalize step; the evidence they produced stays in `captures/`.

## 9. Follow-up round: the three findings, decided and fixed

All three were put back to you and all three were taken. Every number below is
measured against a real build at 375 px in **both** themes, not computed:
`captures/label-contrast-recheck-375.txt`.

### The label tiers

Raising `--label-3` alone was not possible. In light, `--label-2` is itself only
3.44:1 on white, so lifting `--label-3` to a passing alpha would have put the
quieter tier above the louder one. Both moved; `--label-4` did not, because it
draws a hairline and a track, never text.

| Token       | Was (openGym)           | Now                     |
| ----------- | ----------------------- | ----------------------- |
| `--label-2` | `rgba(235,235,245,.6)`  | `rgba(235,235,245,.72)` |
| `--label-3` | `rgba(235,235,245,.32)` | `rgba(235,235,245,.55)` |
| `--label-2` | `rgba(60,60,67,.6)`     | `rgba(60,60,67,.88)`    |
| `--label-3` | `rgba(60,60,67,.3)`     | `rgba(60,60,67,.75)`    |

The alphas are the point at which the **darkest surface each tier actually lands
on** clears 4.5:1 — `--surface-2` for both — with the gap between the tiers kept
wide enough to still read as two levels. `--surface-3` is excluded for
`--label-3` on evidence, not convenience: every rule that sets
`color: var(--label-3)` (`.dim`, the tab bar, placeholders, `.searchf .lead`,
`.exmedia-credit`, `.sethead`, `.today-row .lbl2`, `.scale-ends`, `.hm-months
span`, `.hm-legend`) lands on `--bg`, `--bg-el`, `--surface` or `--surface-2`.
The segmented track is the one `--surface-3` text surface and it uses
`--label-2`, which is measured on it below.

`Now` is measured. `Was` is the old alpha over the same measured background,
computed — only the dark helper row (2.65) was measured before the change, and
it is the figure §4 reports.

| Theme | Element                            | Painted       | On            | Was      | Now      |
| ----- | ---------------------------------- | ------------- | ------------- | -------- | -------- |
| dark  | helper text (`--label-3`)          | `142,142,148` | `28,28,30`    | **2.65** | **5.22** |
| dark  | unselected segmented (`--label-2`) | `185,185,193` | `58,58,60`    | 4.59     | 5.85     |
| dark  | inactive tab (`--label-3`)         | `129,129,135` | `0,0,0`       | **2.42** | 5.44     |
| light | helper text (`--label-3`)          | `109,109,114` | `255,255,255` | **1.73** | **5.16** |
| light | unselected segmented (`--label-2`) | `81,81,88`    | `239,239,240` | **3.26** | 6.78     |
| light | inactive tab (`--label-3`)         | `107,107,113` | `247,247,250` | **1.72** | 4.98     |

Five of the six were below the floor before, and the three light rows were the
worst — the audit ran in dark, so none of them had been seen.

### The 42 px segmented cell

The full-width cell paints 30 px and `-7px` takes it to exactly 44. The inline
variant paints 28, so the same inset landed at 42. It now carries its own:
`.seg-inline button::before { inset: -8px 0 }` → **44.0 px measured**, painted
shape unchanged.

### The file inputs

`.field[type="file"]` and `::file-selector-button` restate the native control as
the tinted small button used elsewhere for a secondary action — `--acc-soft`
fill, `--acc` text, `--r-sm` radius, 34 px tall inside a 50 px field. One rule
covers all three call sites (`/history/import` and both Inspiration pickers).
Measured `50.0 px` tall; the computed `::file-selector-button` reports
`background: --acc-soft`, `color: rgb(48,209,88)` dark / `rgb(52,199,89)` light,
`border-radius: 8px`.

### Verification

- `pnpm verify` (format, lint, types, 204 test files / 2863 tests, build):
  exit 0.
- The re-measurement spec was temporary and is deleted; its output is kept at
  `captures/label-contrast-recheck-375.txt`.
- Two probe defects were found and fixed while re-measuring, and are worth
  knowing if this is ever re-run: `behind()` must composite a **stack** of
  translucent backgrounds, not stop at the first one with any alpha (it was
  scoring the segmented track's own `rgba(118,118,128,0.12)` as if it were
  opaque); and a theme swap must be given `--fast` to finish, or the tab bar is
  measured mid-`transition: color` at a colour belonging to neither theme.
- `captures/interaction-audit-375.json` is **not** re-generated. It is the
  record of what was measured before these fixes; the table above is the record
  of what the same elements measure after.
- **`captures/after/` predates this round.** Those 47 screens were taken before
  the label tiers moved, so muted text in them is the old alpha. They remain
  correct for everything else they were taken for — layout, the new flows, the
  before/after comparison against `57c76e8`. Anything read off them about the
  weight of `.dim` or `.muted` text is stale by one change.
