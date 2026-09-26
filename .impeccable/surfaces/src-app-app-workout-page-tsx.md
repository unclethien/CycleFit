---
version: 1
slug: "src-app-app-workout-page-tsx"
primary_target: "src/app/(app)/workout/page.tsx"
related_targets: ["src/app/(app)/today/page.tsx"]
---

## Scope

Workout logger (`/workout`) and Today (`/today`), the pilot pair of the redesign. Mode: Operate. Both stay force-static shells that work offline.

## Audience and task

The owner and invitees, phone in hand between sets, often with no signal. On Workout: see the current exercise and its target, log a set in one or two taps, start and read the rest, move to the next exercise. On Today: see where you are in the fourteen days, check in, start the day's workout (or take a short or rest day).

Constraints: every test id, role and accessible name kept; 44px targets; 4.5:1 body and 3:1 large contrast in both themes and every accent; reduced motion honoured; nothing new fetched on Workout.

## Direction contract

THESIS: training is a contribution log. Every trained day is a square and every finished set deepens it, so the history is the interface. It refuses the dark gym tracker with a neon accent on black cards, and the dashboard of rings and tiles.

OWN-WORLD: GitHub-like neutral grounds, bordered boxes with 1px lines and 6px corners, a grey box header over its rows, pill labels, underline tabs, tabular numerals in Mona Sans. One four-level green ramp means work done; blue means where you are now (today's square, the current set, focus); red appears only as the old value in the engine's two-line diff. No fourth hue. Each of the eight accents re-tunes the ramp.

STORY: the lifter sees the fortnight as fourteen squares filling, trusts a changed load because it reads as a diff with its reason, and logs the next set without thinking about the screen.

FIRST VIEWPORT: Workout at 375px: header with session name, a done/total count pill and the elapsed clock; an offline label and the fourteen-square cycle strip, today ringed. The finished exercise collapses to one checked row. The current exercise is a box: name and target in the header, the diff (`− 30 kg`, `+ 32.5 kg`, reason), then set rows (set, side, kg, reps, RIR, a 44px check); the current set is outlined blue with its reps stepper directly under it. The rest bar and five tabs are docked at the bottom, Resume as the green pill in the middle. Today: greeting, then the contribution graph with this cycle outlined, then the day's box and a full-width green Start workout.

FORM: the training log drawn as GitHub's contribution graph. User-steered after the round: the standing exit (canon), not a position on the ordered list of seven. Seed key 0f602ebe.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

## Signature interaction and motion

Marking a set done fills its check green and deepens today's square one level: a single 150ms ease-out fill, nothing else moves. The rest bar drains in green. State changes only (150 to 250ms); no entrance or loading choreography; under reduced motion every change is instant.

## Resolved decisions

| Decision         | Value                                                                                                                               |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| World slug       | `contribution-log`                                                                                                                  |
| Namespace prefix | `nx` (no collision in `src/`)                                                                                                       |
| Font             | Mona Sans, one `next/font` variable latin subset if its woff2 is under 100KB, else the system stack                                 |
| Themes           | dark (default) and light                                                                                                            |
| Accents          | each accent is its own four-level ramp; `lime` is the default green; the diff's `+` line follows the ramp                           |
| Icon glyphs      | keep the current paths in `src/components/icon.tsx`; Octicons are not adopted unless NOTICE.md gains the Primer Octicons MIT notice |
| Physical scene   | phone in hand between sets under gym lighting; dark default                                                                         |

## Reference artifacts

- Critique references (code-led, no comp round): `out/density-proof/contrib.html` (Workout), `contrib-today.html` (Today), `contrib-stats.html` and `contrib-stats-first.html` (Stats, Body), each with a `-light` variant; token values live in their `:root` and `[data-theme="light"]` blocks. The same pages and contact sheets are archived in `/Users/thiennguyen/Documents/GitHub/CycleFit/plans/260925-0938-impeccable-frontend-redesign/reports/direction/`.
- No QUALITY BAR board: the world was steered by the user, not dealt from the catalog.
- Decision record (same folder): `payload-round-1.json`, `answer-chat.json` (locked option `contribution-log`, kind canon).
- Density proof at 375px: all seven pages scrollWidth 375, set rows at most 2 lines, no control under 44x44.

## Foundation record

Tokens live in `src/app/world.css` (`--nx-*`, unlayered `:root` blocks; classes in `@layer components.nx`). Until the old layer was removed, `src/app/bridge.css` re-pointed the old surface, label, line, accent and radius properties onto them; the bridge, the old layer and the bridged pairs below are gone, and the world's own pairs are measured in every theme × accent by `e2e/world-stylesheet.spec.ts`.

- **Fallback combinations:** none. Every theme × accent combination cleared its pairs on the bridged palette (the since-deleted `e2e/bridge-contrast.spec.ts`).
- **Dividers:** `--sep`, `--sep-op` and `--nx-border` are decorative hairlines and are held to a 1.3 floor, not 3:1 (the old palette measured 1.3 to 1.7). `--label-4`, whose only old use is the unchecked `.chk` ring, maps to `--nx-faint` and is held to 3:1.
- **Sky accent:** the ramp is blue, so "now" becomes the foreground on a raised ground rather than a second blue.
- **Red accent:** the ramp is red, so the diff's old value turns neutral (muted on raised) and destructive actions take the ramp's text colour.
- **Danger:** `--nx-danger` (the diff's red) colours destructive buttons and field errors. This is a second use of red beyond the diff; changing it is one token.
- **Deleted from `src/app/globals.css`** (line numbers before the edit): token families at 20-38, 41-42, 68-74, 76-80, 94-110, 123-182 and 201-210; the old tab bar at 702-807; `#modal-root`, `.mback`, `.sheet`, `.grab`, `.sheet h3`, `.center` and `#toast` at 2312-2405; `.reauth*` at 2807-2835; the desktop `#tabbar`, `.sheet` and `.center` rules at 3327-3350; the unused keyframes `ping`, `sheetup` and `pop` at 3453-3462 and 3473-3490. The shell keeps the ids `#tabbar`, `#toast` and `#modal-root`, and an old unlayered or `@layer components` rule on those ids would outrank the `components.nx` sublayer, so they could not stay until Phase 10.
