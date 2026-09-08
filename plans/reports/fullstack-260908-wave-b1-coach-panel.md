# Wave B1: coach bubble, panel and conversation extraction

Phase: `plans/260907-1605-ai-coach-and-plan-controls/phase-05-coach-bubble-and-panel.md`
Scope: coach features, CSS and DOM tests. No `e2e/`, no `docs/`, no layout, no
server or provider code.

## Files changed

| File                                              | Change                                                                                    |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `src/features/coach/coach-conversation.tsx` (new) | The whole conversation body, state included, as `CoachConversation({…, host})`            |
| `src/features/coach/coach-screen.tsx`             | Now `main.page` + `.hdr` + `<CoachConversation host="route" />` only (451 → 39 lines)     |
| `src/features/coach/coach-panel-store.ts` (new)   | `useSyncExternalStore` store: open, cycleId, pendingProposal; `sessionStorage` for `open` |
| `src/features/coach/coach-dock.tsx`               | Stub replaced by the real bubble + always-mounted panel                                   |
| `src/features/coach/coach-entry.tsx`              | `<button>` calling `openCoach(cycleId)`; same markup, classes and test ids                |
| `src/app/(app)/plan/[cycleId]/page.tsx`           | One added prop: `cycleId={cycle.id}` on `CoachEntry`                                      |
| `src/app/globals.css`                             | `#coach-bubble` / `#coach-panel` blocks after the rest-timer block, plus a `48rem` query  |
| `tests/dom/coach-panel.test.tsx` (new)            | 12 cases: eligibility, open/focus, minimize, navigation, pending label, Escape, SSR       |
| `tests/dom/today-screen.test.tsx`                 | One assertion: the entry is a `BUTTON`, not an `href="/coach"` link                       |
| `tests/dom/cycle-list.test.tsx`                   | The same one assertion                                                                    |

`src/app/(app)/coach/page.tsx` is untouched: `CoachScreen`'s props did not
change.

The two test edits outside the listed ownership were forced by the entry card
becoming a button — both files asserted `getAttribute("href") === "/coach"` and
would otherwise fail the DOM project, which acceptance requires green. Nothing
else in either file was touched.

## Design notes worth knowing

- **Lazy first mount, then never unmounted.** The panel element is always
  rendered (hidden when minimized); `CoachConversation` inside it mounts on the
  first open and stays mounted from then on. Without the delay, every signed-in
  AI screen would read `/api/coach/threads` for a conversation nobody asked
  for; with it, the state the phase cares about (draft, in-flight reply,
  pending review) still survives minimize and client navigation. The
  `open → mounted` latch is a render-phase state adjustment, not an effect, so
  the composer exists when the focus effect looks for it.
- **The bubble stays mounted while the panel is open** (`.tucked`:
  `opacity: 0; pointer-events: none`) because it is the element focus returns
  to on minimize, and a detached node cannot take focus back. `aria-expanded`
  is on it as the contract requires.
- **`#coach-panel[hidden] { display: none }`** is explicit: the base rule's
  `display: flex` beats the user agent's `[hidden]` rule.
- **Pending-review reporting is panel-only.** `CoachConversation` calls
  `setCoachProposalPending` only for `host="panel"`; the `/coach` route has no
  bubble to inform and must not overwrite what a panel published.
- **`openCoach()` with no cycle keeps the last context** rather than clearing
  it — reopening from the bubble is the same conversation.
- Storage access is wrapped in `try/catch` (private-mode Safari throws), only
  `open` is persisted, and the server snapshot is closed.
- Next.js: `usePathname` in a layout-mounted client component is exactly what
  `bottom-nav.tsx` already does, and `cacheComponents` is not enabled in
  `next.config.ts`, so no `Suspense` boundary is required. The dock reads the
  user cookie through `useSyncExternalStore` with a null server snapshot, so it
  renders `null` on the server and on the hydration pass and fills in after —
  the same pattern as `AppSyncProvider` and the nav.

## Commands run

| Command                                       | Result                               |
| --------------------------------------------- | ------------------------------------ |
| `pnpm exec tsc --noEmit` (`pnpm typecheck`)   | clean, no output                     |
| `pnpm lint`                                   | clean, no output                     |
| `pnpm exec vitest run --project unit --dom`   | 147 files, 1900 tests, all pass      |
| `pnpm exec vitest run --project dom` (final)  | 61 files, 601 tests, all pass        |
| `pnpm exec prettier --check` on changed files | all matched files use Prettier style |

Not run, by instruction: the vitest `integration` project, `pnpm verify`,
`pnpm build`, Playwright. No servers or processes started or stopped.

## Journey check, id by id

Against `e2e/coach-conversation.spec.ts` lines 360–434 (the new journey) and
`askFromPlan` (lines 223–229):

| Spec step                                                   | Markup that satisfies it                                                                                                               |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `plan-coach-entry` / `cycle-coach-entry` click, no URL wait | `CoachEntry` is a `<button type="button">` calling `openCoach(cycleId)`; nothing navigates, so `/plan/<id>` stays the URL              |
| `coach-panel` visible                                       | `<section id="coach-panel" data-testid="coach-panel" role="dialog" aria-modal="false" aria-label="Kai">`, `hidden` only when minimized |
| `coach-input` fill, `coach-send` click                      | unchanged ids, rendered by `CoachConversation` inside `#coach-panel > .bd`                                                             |
| `panel.getByTestId("coach-proposal")` visible               | `CoachProposalReview` renders `data-testid="coach-proposal"` and is a child of the panel body — a descendant match holds               |
| `coach-panel-minimize` click                                | `<button data-testid="coach-panel-minimize" aria-label="Minimize Kai">` → `minimizeCoach()`, no navigation                             |
| `expect(panel).toBeHidden()`                                | `hidden` attribute plus `#coach-panel[hidden] { display: none }`; the element and its React state stay in the DOM                      |
| URL still `/plan/<cycleId>$`                                | nothing in the dock or the entry pushes a route                                                                                        |
| `day-card-2` visible                                        | the panel is `position: fixed` over the page, and minimized it is `display: none`                                                      |
| `coach-bubble` `aria-label` matches `/1 change waiting/`    | `Ask Kai, 1 change waiting` while `pendingProposal`, which the panel's conversation sets from its own `proposal !== null`              |
| `nav-today` click, then `coach-bubble` click                | the dock is mounted by the `(app)` layout, which a client navigation does not remount; the bubble is `.tucked` only while open         |
| same `coach-proposal` still there, one pending request      | the conversation was never unmounted, so `proposal` is the same React state and nothing re-asks the model                              |
| `coach-proposal-approve` → "Plan updated" toast             | `CoachProposalReview` unchanged; the toast is the layout's `#toast` at `z-index: 200`, above the panel's 55                            |
| `coach-proposal-review` count 0                             | `onSettled` clears `proposal`, so the `fieldset` and the card's controls unmount                                                       |
| `plan-controls.spec.ts`: `coach-bubble` count 0 with AI off | the dock returns `null` unless `status.aiEnabled === true`; `/coach` still renders `coach-unavailable` through `CoachScreen`           |

Not verified in a browser: no Playwright run from here (per instruction). Every
row above is an id/attribute reading of the markup, not an execution claim.

## Open concerns

1. **Phone keyboard and `position: fixed`** — unchanged from the phase's own
   risk list: the composer may be covered when the iOS software keyboard opens
   in the standalone PWA. Not verified, not claimed.
2. **The bubble is `opacity: 0` while the panel is open.** It keeps
   `aria-expanded="true"` and the tab order, which is what makes focus restore
   work, but a screen-reader user could reach a control they cannot see. The
   alternative (unmounting it) loses the focus-restore target, so this is the
   deliberate trade. If it proves wrong, the fix is to restore focus to the
   panel's own opener element instead and drop the bubble while open.
3. **`/coach` and `/workout` unmount the panel**, so a draft or a pending
   review made in the panel is lost by navigating to those two routes. That is
   the contract's own eligibility rule ("absent otherwise"), and the phase's
   non-goals accept losing a pending proposal on reload for the same reason.
4. **`max-height: min(70dvh, 640px)` with no `min-height`.** A panel shorter
   than ~68px would leave the tucked bubble's top edge peeking out from under
   it. With the disclosure card, the log and the composer inside, the real
   panel is far taller; if a future variant is short, give it a `min-height`.
5. The `48rem` breakpoint is the first in `globals.css` (the file otherwise
   jumps straight to `1000px`), so the desktop tab-bar/timer block at `1000px`
   and this one now both apply on wide screens. They touch disjoint selectors.
