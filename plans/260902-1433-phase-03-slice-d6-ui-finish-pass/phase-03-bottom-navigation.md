---
phase: 3
title: "Bottom navigation"
status: completed
priority: P1
effort: "0.5d"
dependencies: []
---

# Phase 3: Bottom navigation

## Overview

The persistent four-tab bar Phase 3 scoped at line 133 and deferred at line 739
of its phase file. Delivered as an `(app)` route-group layout so every app
screen gets it without touching page logic, while `/today` and `/workout` stay
static, precached shells.

## Requirements

- Functional:
  - Tabs: Today `/today`, Plan `/plan`, Library `/library`, History `/history`.
    Current tab marked (`aria-current="page"`), matched by path prefix so
    `/plan/[cycleId]` lights Plan and `/history/[sessionId]` lights History.
  - Present on `/today`, `/workout`, `/plan/**`, `/library/**`, `/history/**`,
    `/settings/**`. Absent on `/login`, `/register`, `/onboarding`, `/~offline`.
  - Tap targets ≥ 44px (globals.css rule already enforces min-height); bottom
    safe-area inset respected; page content padded so nothing hides behind the
    bar.
  - Today's header loses its History and Library links (the bar has them) and
    keeps a Settings link; the `history-link` and `library-link` test ids move
    to the bar's items so existing specs keep working.
- Non-functional: the layout is a plain server component with no data access;
  the bar is a client component (`usePathname`). No new dependency; no icon
  library (text labels — the icon set is post-MVP slice B).

## Architecture

Route group move (URLs unchanged):

```
src/app/(app)/layout.tsx          ← new: renders {children} + <BottomNav />
src/app/(app)/today/page.tsx      ← moved from src/app/today/
src/app/(app)/workout/page.tsx    ← moved
src/app/(app)/plan/**             ← moved
src/app/(app)/library/**          ← moved
src/app/(app)/history/**          ← moved
src/app/(app)/settings/**         ← moved (security + Phase 2's page)
```

`src/app/layout.tsx`, `(auth)/`, `onboarding/`, `~offline/`, `api/`, `sw.ts`,
`manifest.ts`, `page.tsx` stay where they are.

`src/features/navigation/bottom-nav.tsx` ("use client"):

```tsx
const TABS = [
  { href: "/today", label: "Today", testId: "nav-today" },
  { href: "/plan", label: "Plan", testId: "nav-plan" },
  { href: "/library", label: "Library", testId: "library-link" },
  { href: "/history", label: "History", testId: "history-link" },
] as const;
// <nav aria-label="Primary" className="fixed inset-x-0 bottom-0 ... pb-[env(safe-area-inset-bottom)]">
// active = pathname === href || pathname.startsWith(href + "/")
```

Layout wraps children in a container with bottom padding equal to the bar's
height plus the safe-area inset (a CSS variable `--bottom-nav-height` in
`globals.css`). Body's existing `padding: env(safe-area-inset-*)` stays; the
bar sits inside it.

Why a route group and not a component in every page: five pages already exist
and Phase 2 adds one; a layout is the DRY boundary and is exactly what the
Phase 3 file scoped. Why not a guard in the layout: `/today` and `/workout` are
`force-static`; a layout that read cookies would make them dynamic and break the
offline cold start (PWA.md §2).

## Related Code Files

- Create: `src/app/(app)/layout.tsx`, `src/features/navigation/bottom-nav.tsx`
- Move (git mv, no edits): `src/app/{today,workout,plan,library,history,settings}/**`
  → `src/app/(app)/…`
- Modify: `src/app/globals.css` (`--bottom-nav-height`, content padding helper)
- Modify: `src/features/today/today-screen.tsx` (drop History/Library links and
  the "D6 owns the nav" comment; keep Settings)
- Modify: any import that references a moved page by path (expected: none —
  pages import features, not the reverse; verify with `pnpm typecheck`)
- Create: `tests/dom/bottom-nav.test.tsx`
- Modify: `tests/dom/today-screen.test.tsx` (line 135 asserts `library-link`
  absent in a signed-out render; still true since the bar is not rendered by
  `TodayScreen` — confirm, do not weaken)
- Modify: `e2e/pwa.spec.ts` — add one assertion to "still serves the precached
  shells from the cache when offline": the bar is visible on `/today` offline
  (proves the shell still precaches with the layout in it)

## Implementation Steps

1. `git mv` the six route directories into `src/app/(app)/`. `pnpm typecheck`
   and `pnpm test:e2e` (after `pnpm verify`) must be green with NO other change
   — this isolates "the move broke something" from "the nav broke something".
   Commit the move alone.
2. Add `bottom-nav.tsx` with a DOM test: renders four tabs; active tab by
   exact and prefix match; test ids present.
3. Add `(app)/layout.tsx` and the padding variable. Confirm
   `pnpm verify`'s route table still lists `/today` and `/workout` as static
   (○), and `public/sw.js` still precaches both.
4. Trim Today's header; run `tests/dom/today-screen.test.tsx`.
5. Extend the PWA offline-shell e2e with the bar-visible assertion. Run the
   full e2e. Commit.

## Success Criteria

- [x] Four tabs on every app screen; active tab correct on nested routes.
- [x] No bar on login, register, onboarding, offline page.
- [x] `/today` and `/workout` remain static in the route table and in
      `public/sw.js`; PWA e2e green, including the new bar-visible-offline
      assertion.
- [ ] No content hidden behind the bar on `/workout` with the finish panel open
      (manual check on a phone-width viewport). Not run on 2026-09-02: no
      browser session was available; padding is `--bottom-nav-height` via the
      layout.
- [x] `history-link` / `library-link` test ids resolve on the bar.

## Risk Assessment

- **The layout accidentally makes the shells dynamic** (any `cookies()`,
  `headers()` or `requirePageUser()` in it). Signal: route table shows ƒ for
  `/today`, or the PWA precache test fails. Response: remove the read; the
  guard belongs in pages. Pre-decided, not a replan.
- **Route-group move churns many files.** Mitigation: step 1 is a pure move
  commit verified green before any code change.
- **Bar overlaps the finish panel or the last set row on `/workout`.**
  Mitigation: padding variable; manual check in step 5's e2e run at 390px
  width.
