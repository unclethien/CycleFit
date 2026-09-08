---
title: "Phase 5: Coach bubble and panel"
status: completed
---

# Phase 5: Coach bubble and panel

## Context

Decided 2026-09-08 from a UX brainstorm. Today the coach is a full route
(`/coach`) reached from cards on Today, the plan list and the cycle page. When
Kai proposes a plan change, the review card lives in `CoachScreen`'s local
state, so checking the plan means leaving the route and losing the card: the
conversation read (`GET /api/coach/threads/:id`) carries only `proposalId`, the
server's `recordedProposalView` returns `preview: null`, and a card without a
preview offers only an "Open the plan" link. The user asked to stop switching
screens to check and confirm a change.

Three directions were compared (proposal rendered on the plan page; a modal
sheet; a persistent panel). The user chose the persistent panel: the
conversation is mounted once in the app layout, minimizes to a floating bubble,
and expands on any screen. Because the layout survives client navigation, the
pending proposal survives too, with no new server work.

Depends on phases 1–4 (conversation, proposals, controls all shipped). This is
interface work only; no schema, prompt, model or provider change.

## Requirements

Outcome: from any app screen, one tap opens Kai; a proposal made there can be
checked against the plan and approved without leaving the screen or losing it.

- A floating bubble named after the coach is visible on every `(app)` screen
  when AI is enabled and the user is signed in, except `/coach` (the panel would
  duplicate the page) and `/workout` (the rest-timer bar owns that corner and
  mid-set coaching is not in scope). It is absent on AI-disabled deployments,
  on onboarding (own layout) and before sign-in.
- Tapping the bubble opens a non-modal panel anchored above the bottom nav.
  Minimizing returns to the bubble. The conversation component stays mounted
  while minimized, so the draft, the in-flight reply and a pending proposal are
  all still there when it reopens, on whatever route the user has moved to.
- The existing entry cards on Today, the plan list and the cycle page keep their
  test ids and copy but open the panel instead of navigating. The cycle-page
  entry passes its `cycleId` as thread context, as it does now.
- The panel hosts the same conversation the route hosts: disclosure, status,
  history, starters, composer, failure/retry, delete confirmation and the
  proposal review card with approve/reject. `/coach` stays as the full-screen
  route (deep link, AI-off explanation, desktop fallback); a header control in
  the panel opens it.
- Phone: panel spans the width, `max-height: min(70dvh, 640px)`, sits on
  `bottom: calc(var(--bottom-nav-height) + var(--sab))`. From `48rem` up: a
  card of `min(26rem, 100vw - 2rem)` at the right edge, so the plan stays
  visible beside it. Bubble: 52px circle, `right: 16px`, 16px above the nav.
- Stacking: bubble and panel at `z-index: 55`, above the tab bar (50), below
  the rest-timer bar (60), sheets (`#modal-root`, 100) and toast (200). Sheets
  and confirmations opened from the panel keep working unchanged.
- Non-modal accessibility: `role="dialog"` with `aria-modal="false"` and an
  `aria-label` of the coach's name; focus moves to the panel on open and back to
  the opener on minimize; no Tab trap, no body scroll lock; Escape while focus is
  inside minimizes. The bubble is a `<button>` with an `aria-label` ("Ask Kai",
  "Ask Kai, 1 change waiting" when a proposal is pending) and
  `aria-expanded`. The slide transition honours `prefers-reduced-motion`.
- Open/minimized state persists in `sessionStorage` so a reload keeps the panel
  where it was. Conversation state is not persisted (see Risks).
- One sync-engine lifetime. `SyncEngine.start()` is not reference-counted and
  the bottom nav already documents that a second `SyncEngineProvider` must not
  be mounted, so the provider is lifted into the app layout (a client wrapper
  that reads the user cookie through `useSyncExternalStore` with a null server
  snapshot, exactly as the nav does) and the five per-screen mounts are removed.
  `useSyncEngine()` keeps its contract; screens rendering without a signed-in
  user see the same null engine they see today.

Non-goals: no sixth bottom-nav slot; no proposal restore after a full reload
(server-side pending-proposal previews stay a follow-up); no change to prompts,
approval rules, plan-control services or the model contract; no phone or
deployment verification claims; no live smoke test.

## Design

Files, by owner. Wave A must land before wave B; B1 and B2 run in parallel.

Wave A, providers and layout:

- Create `src/features/offline/app-sync-provider.tsx`: client component,
  cookie-derived `userId`; renders `<SyncEngineProvider>` when present,
  children bare otherwise.
- Modify `src/app/(app)/layout.tsx`: wrap children, nav and hosts in the new
  provider and mount `<CoachDock />` next to `<Sheets />` (B1 supplies the
  component; A mounts a stub export so the file is touched once).
- Modify `src/features/today/today-screen.tsx`, `src/features/workouts/workout-screen.tsx`,
  `src/features/stats/history-segment.tsx`, `src/app/(app)/plan/[cycleId]/page.tsx`,
  `src/app/(app)/coach/page.tsx`: remove the per-screen `SyncEngineProvider`.
- Modify `src/features/navigation/bottom-nav.tsx`: update the comment that
  explains why it reads Dexie directly (the provider is now above it; reading
  the tables directly is still fine and stays).
- Tests: existing DOM tests that render these screens must wrap with the
  provider where they relied on the screen's own; `tests/dom/today-screen.test.tsx`
  static-shell assertion still holds (the wrapper renders null on the server).

Wave B1, coach features and CSS:

- Split `src/features/coach/coach-screen.tsx`: the body becomes
  `coach-conversation.tsx` (`CoachConversation({ coachName, aiEnabled, cycleId?, host: "route" | "panel" })`),
  `CoachScreen` keeps `main.page` and `.hdr` and renders it. The `.hdr` Today
  link stays on the route only.
- Create `src/features/coach/coach-panel-store.ts` (`useSyncExternalStore`,
  same shape as `sheet-store.ts`): `{ open: boolean; cycleId: string | null }`,
  `openCoach(cycleId?)`, `minimizeCoach()`, `useCoachPanel()`, sessionStorage
  read on first client snapshot, null server snapshot.
- Create `src/features/coach/coach-dock.tsx`: reads `onboardingKeys.status()`
  (already returns `coachName` and `aiEnabled`) and `usePathname()`; renders
  nothing when AI is off, signed out or on `/coach` and `/workout`; otherwise
  the bubble (`data-testid="coach-bubble"`) and the panel
  (`data-testid="coach-panel"`, minimize button `coach-panel-minimize`, route
  link `coach-panel-expand`) with `CoachConversation` inside, hidden via the
  `hidden` attribute while minimized so it stays mounted.
- Modify `src/features/coach/coach-entry.tsx`: `<button>` calling
  `openCoach(cycleId)`; same markup, `.item` class and test ids. Add optional
  `cycleId` prop; `src/app/(app)/plan/[cycleId]/page.tsx` passes it (A owns
  that file; B1 edits only the `CoachEntry` props line after A lands).
- Modify `src/app/globals.css`: `#coach-bubble`, `#coach-panel` blocks after the
  rest-timer block, using `--surface`, `--hair`, `--sep-op`, the blur recipe
  from `#tabbar`, and the `48rem` breakpoint. Pending-proposal dot on the bubble.
- Tests: `tests/dom/coach-panel.test.tsx` (absent when AI off or signed out;
  hidden on `/coach` and `/workout`; open, type, minimize, reopen keeps the
  draft; proposal card survives minimize; Escape minimizes and returns focus;
  `CoachEntry` opens with `cycleId`); `tests/dom/coach-screen.test.tsx` keeps
  passing against the route host.

Wave B2, journeys and docs:

- Modify `e2e/coach-conversation.spec.ts`: `askFromPlan` clicks the entry and
  waits for `coach-panel` instead of the URL. Add the journey the decision was
  made for: from `/plan/<id>` ask for a change, the proposal card renders in the
  panel, minimize, the URL is still `/plan/<id>` and the plan is visible, tap
  the Today tab, reopen from the bubble, the same proposal is still there,
  approve, the revision advanced and Today reflects it. Reuse `planState`,
  `buildAndActivate` and the stub scripts already in the file.
- Modify `e2e/plan-controls.spec.ts` (AI-off journey around line 486): also
  assert `coach-bubble` has count 0, and the `/coach` route still explains.
- Modify `docs/PRODUCT_SPEC.md` §13 navigation bullet (coach is a floating
  panel on every app screen; `/coach` remains the full-screen route) and §27
  (journey 31: ask, minimize, check the plan, approve without leaving it).
- Modify `docs/DESIGN_SYSTEM.md` §4: the coach panel is the single non-modal
  floating layer, never traps focus or locks scroll, `z-index: 55` between the
  tab bar and the rest timer; sheets still stack above it. Rule V3 unchanged.
- Modify `docs/ARCHITECTURE.md` only if it names per-screen sync providers.

Before writing Next.js code, read the installed guides in `node_modules/next/dist/docs/`
(layouts, `usePathname`, client/server boundaries). No `pnpm build` in the repo
while `next dev` runs; browser evidence comes from the worktree build.

## Implementation Steps

1. Wave A: lift the sync provider, mount the dock stub, drop the five mounts,
   run `pnpm test:dom` and typecheck, commit.
2. Wave B1 and B2 in parallel on the files above; B2 writes specs against the
   test ids listed here.
3. Verify: unit and DOM, integration once, then the browser suite from a
   worktree build (one Playwright run at a time), including a phone-viewport
   screenshot of the panel over the plan for the report.
4. Docs and plan evidence; commit per wave with conventional subjects.

## Todo

- [x] Wave A: one `SyncEngineProvider` in the app layout; per-screen mounts removed; DOM suite green.
- [x] `CoachConversation` extracted; `/coach` renders it unchanged (existing coach-screen DOM tests pass).
- [x] Panel store, dock, bubble and panel CSS; hidden on `/coach` and `/workout`; absent with AI off or signed out.
- [x] Entry cards open the panel with the right `cycleId`; test ids unchanged.
- [x] Minimize keeps draft, in-flight reply and pending proposal; Escape minimizes and restores focus.
- [x] Browser journey: propose from the cycle page, minimize, check the plan, move to Today, approve from the bubble.
- [x] AI-off journey asserts no bubble; `/coach` still explains.
- [x] PRODUCT_SPEC §13/§27 and DESIGN_SYSTEM §4 updated; parent plan rows updated with evidence.

## Success Criteria

- On a phone-sized viewport, the plan behind the panel is reachable by
  minimizing, and the proposal is still present after navigating between
  Today and Plan; approving from the panel advances the revision.
- No second sync engine: `SyncEngine.start()` is called once per signed-in
  page load (assert via a DOM test that counts provider mounts, or a spy).
- Typecheck, lint, unit, DOM, integration and the browser suite pass; the
  static `/today` and `/workout` shells still render without a clock or user.
- No phone, deployment or live-model claims; the phase file records exactly
  what ran.

## Risks

- Reload loses a pending proposal, as today. Signal: user reports a vanished
  card after a reload. Response: the follow-up is a pending-proposals read
  with re-derived previews (`previewPlanControl` for skip/reset, draft
  re-resolution for edits, excluding requests whose base revision moved).
- iOS keyboard and `position: fixed`: the composer may be covered when the
  software keyboard opens in the standalone PWA. Signal: phone check. Response:
  scroll the composer into view on focus, or switch the panel to
  `visualViewport`-driven bottom offset; recorded as a deferred phone check,
  not claimed.
- Lifting the provider changes when the engine starts on `/today` (cookie
  presence instead of the session query). Signal: the offline cold-start
  journey or recovery integration tests change behaviour. Response: keep the
  cookie read identical to the nav's and rerun the offline journeys before
  merging wave A.
- The panel covers the lower part of the plan on phones by design; the user
  accepted this trade-off in the brainstorm ("on a phone the panel still covers
  the plan"). If it proves too tall in dogfooding, lower `max-height` first.

## Checkpoint 2026-09-08

Shipped in three commits: `f5a9021` (one `SyncEngineProvider` in the app layout,
cookie-derived, per-screen mounts removed), `fbd6d67` (conversation extracted to
`coach-conversation.tsx`, panel store, dock with bubble and always-mounted panel,
entry cards as buttons, CSS, journeys, spec and design-system updates) and the
plan update. Reports: [wave A](../reports/fullstack-260908-wave-a-sync-provider.md),
[wave B1](../reports/fullstack-260908-wave-b1-coach-panel.md),
[wave B2](../reports/fullstack-260908-wave-b2-journeys-docs.md).

Two decisions beyond the design above: the conversation mounts on the first open
(idle screens make no coach requests) and stays mounted afterwards; on `/coach`
and `/workout` the dock hides with the `hidden` attribute instead of unmounting,
so a proposal made before tapping Start is still there afterwards. The tucked
bubble keeps `opacity: 0` with `tabIndex=-1` while the panel is open because it
is the focus-restore target.

Evidence, all local: typecheck, lint and prettier clean; unit and DOM projects
147 files / 1900 tests; integration once, 43 files / 736 tests; browser suite from
a worktree build of `fbd6d67`, 53 journeys including the new panel journey
(propose from the cycle page, minimize, plan still visible, Today, reopen from the
bubble, approve) and the AI-off journey asserting no bubble. No phone-viewport
screenshot was captured; the journey asserts the plan card is visible under the
minimized panel instead. Reload still loses a pending proposal, as recorded in
Risks. No phone, deployment or live-model check ran.
