# Wave A — one sync provider in the `(app)` layout

Phase: `plans/260907-1605-ai-coach-and-plan-controls/phase-05-coach-bubble-and-panel.md`,
wave A. Status: done, working tree only (nothing staged or committed).

## What changed

`SyncEngineProvider` is now mounted exactly once, by a client wrapper in the
`(app)` layout that derives the user from the companion cookie. The five
per-screen mounts are gone, and a `CoachDock` stub is mounted next to `Sheets`
so the layout file is touched once.

`grep -rn "<SyncEngineProvider" src` → one hit,
`src/features/offline/app-sync-provider.tsx:39`.

### Created

- `src/features/offline/app-sync-provider.tsx` — `AppSyncProvider`: cookie via
  `useSyncExternalStore(subscribeToNothing, readUserIdCookie, noUser)` (the
  tab bar's read, null server snapshot); renders `SyncEngineProvider` when the
  cookie names someone, the bare children otherwise.
- `src/features/coach/coach-dock.tsx` — `CoachDock()` returning `null`. No
  `"use client"`: it has no hooks yet, so it stays in the server graph until the
  panel lands.
- `tests/dom/app-sync-provider.test.tsx` — children bare with no cookie
  (`no owner · no engine`), engine for the cookie's user when it is set, and
  `renderToStaticMarkup` output identical to the children alone even with a
  cookie present.

### Modified

- `src/app/(app)/layout.tsx` — shell, `BottomNav`, `Sheets`, `CoachDock`,
  `Toast` and `AppearanceSync` inside `AppSyncProvider`; doc comment records the
  one-engine invariant and that the layout still reads no cookies or headers.
- `src/app/(app)/coach/page.tsx`, `src/app/(app)/plan/[cycleId]/page.tsx`,
  `src/features/today/today-screen.tsx` (provider → fragment, same render
  condition), `src/features/workouts/workout-screen.tsx`,
  `src/features/stats/history-segment.tsx` — provider mounts removed, comments
  that explained them re-pointed at the layout.
- `src/features/navigation/bottom-nav.tsx` — the comment no longer claims a
  second provider must not be mounted there; it still reads the cookie and the
  Dexie tables directly, unchanged.
- Tests: eleven `WorkoutScreen` harnesses wrapped in `AppSyncProvider` (they
  already set `cyclefit_user` in `beforeEach`, so the wrapper mirrors the
  layout, including `offline-cold-start`'s cleared-cookie case);
  `tests/dom/today-screen.test.tsx` and `tests/dom/history-unsynced.test.tsx`
  wrapped in `SyncEngineProvider` with an explicit id, so the screens' own
  signed-in branches are still what those tests exercise.

### Ripple beyond the listed files

`HistorySegment`'s `userId` prop existed only to feed its provider. Left in
place it is an unused destructured prop, which fails `pnpm lint`, so it was
removed — and with it the pass-through in `src/features/stats/stats-screen.tsx`,
`src/app/(app)/stats/page.tsx` and `tests/dom/stats-screen.test.tsx`. No other
agent's wave touches stats.

## Commands

| Command                                                                | Result                                      |
| ---------------------------------------------------------------------- | ------------------------------------------- |
| `pnpm exec vitest run --project dom`                                   | pass — 60 files, 589 tests                  |
| `pnpm exec vitest run --project unit`                                  | pass — 86 files, 1299 tests                 |
| `pnpm exec vitest run --project dom --project unit` (after formatting) | pass — 146 files, 1888 tests                |
| `pnpm typecheck`                                                       | pass                                        |
| `pnpm lint`                                                            | pass                                        |
| `pnpm exec prettier --check <touched files>`                           | pass after `--write` on the two stats files |

Not run, by instruction: the integration project, `pnpm verify`, `pnpm build`,
Playwright.

## What a reviewer must know

- **Hydration.** The wrapper's server snapshot is null, so the prerendered
  `/today` and `/workout` shells contain the children alone; the new DOM test
  asserts that byte-for-byte. The provider itself adds no DOM on mount:
  `SyncReauthentication` renders `ReauthenticationPrompt`, which returns `null`
  unless `required` (`src/features/offline/reauthentication-prompt.tsx:22`).
  `today-screen.test.tsx`'s static-shell assertion is untouched and green.
- **The owner is now the cookie alone**, where `today-screen` and
  `workout-screen` used `session.data?.user?.id ?? readUserIdCookie()`. The two
  cannot drift: `src/server/auth/session.ts` sets, refreshes and deletes the
  user cookie beside the session cookie with the same TTL (lines 86–107,
  158–168, 172–180). The offline cold start therefore still gets an engine from
  the cookie alone — `tests/dom/offline-cold-start.test.tsx` passes through the
  wrapper, including the case where the cookie is cleared and the logger asks
  for a sign-in. The screens still compute their own `userId` for what to
  render; only the engine's owner moved.
- **When the engine starts on `/today` widened.** It used to wait for
  `(onboarded ?? offline) && userId !== null`; it now starts whenever the cookie
  is present, so a signed-in user who has not onboarded opens their (empty)
  queue. Accepted by the phase requirement ("cookie presence instead of the
  session query"); the recovery and offline journeys still need one integration
  run to confirm nothing else keyed off that timing.
- **Three comments elsewhere are now stale**, because the `Sheets` host sits
  inside the provider rather than outside every screen's:
  `src/features/today/checkin-form.tsx:48`,
  `src/features/workouts/finish-workout.tsx:62`,
  `src/features/workouts/substitute-picker.tsx:36` still say sheets render
  outside the screen's `SyncEngineProvider`. Behaviour is unchanged — the engine
  and the store are still passed as props — and those files are outside this
  wave's ownership, so they were left alone.
- `docs/*` and `e2e/*` in `git status` are another agent's wave, not this one's.
