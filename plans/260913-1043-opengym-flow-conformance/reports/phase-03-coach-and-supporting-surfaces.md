# Phase 3 — Coach and supporting surfaces

Implementation record for
[phase 3](../phase-03-coach-and-supporting-surfaces.md). Baseline for every
"before" claim below is `main@57c76e8`; every "after" claim was read from the
working tree, the DOM suites or the production compile named at the end.

## 1. What was wrong

`CoachConversation` had two mounts — `coach-dock.tsx` and `coach-screen.tsx` —
and every piece of conversation state lived inside it. Opening the panel and
then expanding it to `/coach` therefore produced a second, empty conversation
beside the first:

- the composer's unsent text, the thread the panel had selected, a reply still
  being generated and an unapproved proposal all belonged to the panel's copy
  and were not on the route's;
- both copies were live senders and both could approve. Two thread-list queries,
  two `sendCoachMessage` paths and two `CoachProposalReview` subtrees existed for
  one account, and which one the user was talking to depended on which was
  visible;
- `coachKeys` carried no account, so the two copies shared one cache with the
  next person to sign in on the same browser.

## 2. The single controller

`src/features/coach/coach-host.tsx` (new) is mounted once by the `(app)` layout,
beneath `AppSyncProvider`. It owns the account, the mount decision, the
presentation and exactly one `CoachConversation`.

`coach-dock.tsx` is now chrome only: the bubble and the one frame, taking the
conversation as `children`. Panel and full screen are the _same_ `<section
id="coach-panel">` with different classes, visibility and semantics —
`role="dialog" aria-modal="false"` as a panel, `role="main"` with the screen's
`h1` as the route. The element, its `.bd` and the subtree inside it keep their
React identity across the change; nothing is re-keyed, unmounted or moved
between containers. The DOM suite asserts this by element identity rather than
by content, because a restored copy would pass a content check.

`coach-screen.tsx` is now a route bridge. It hands the host the three facts only
the server had — the account `requirePageUser()` verified, the coach's name and
whether this deployment has a model — through the panel store, and renders a
`<main>` with the header and "Opening your conversation…" until the host has
them. Only one of the two is ever on screen, so the route keeps one main
landmark and one `h1`.

Mounting stays lazy: the first panel opening or a verified route entry. After
that the conversation is retained while minimized, while hidden on `/workout`,
and when the `/api/onboarding/status` refetch fails — the deployment's answer is
remembered in the host rather than re-read, so losing the network cannot read as
"this deployment has no coach" and unmount a review mid-approval.

## 3. Account safety

`coachKeys` now carries the user: `owner(userId)` is the whole of one account's
coach cache, with `lists`, `threads` and `thread` beneath it. All nine external
references — two queries and seven invalidation/removal calls, all in
`coach-conversation.tsx`, matching the plan's inventory at `57c76e8` — were
threaded through; re-running the inventory against the diff finds no unscoped
call left.

On an identity change the host, in the same render, drops the generation
(`key={owner}`), unmounts the conversation and forgets the deployment's answer;
its effect cleanup then cancels and removes `coachKeys.owner(previous)` and
resets the panel context. A panel the previous account left open is explicitly
not treated as an invitation from the next one, so the incoming account never
gets a commit with someone else's coach on screen and never asks for a thread
list nobody requested. A reply in flight across the switch resolves into an
unmounted tree and writes to a cache key nothing reads.

Identity is watched rather than sampled. The cookie read keeps its hydration-safe
`useSyncExternalStore` shape, but the two signals that actually announce a change
are observed: the `authKeys.session()` cache entry, which reauthentication writes
the verified session into, and the route bridge's registration. The offline queue
is deliberately untouched — it is one database per user and holds work that
person has not synced.

## 4. Supporting surfaces — disposition

Both were inspected against the rendered design language; only one kind of
mismatch was concrete enough to act on.

| Surface                                                  | Finding                                                                                                                                                   | Disposition                                 |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `src/app/~offline/page.tsx` — copy, hierarchy, palette   | `--color-*` aliases all resolve to openGym tokens; one centred column; the recovery action and the "logging still works offline" promise are both present | **Keep**                                    |
| `src/app/~offline/page.tsx` — the action                 | Hand-built button at `rounded-lg` (8px) where `.btn` uses `--r`; the one control an offline user has was the one control not from the system              | **Improve**: `className="btn primary"`      |
| `src/features/history/unsynced-sessions.tsx` — behaviour | Count, `role="status"`, the one-shot history refresh and the refusal to render queued work as history are unchanged                                       | **Keep**                                    |
| `src/features/history/unsynced-sessions.tsx` — surface   | Utility-built card at `rounded-lg` (8px) directly above `.item` rows at `--r-card` (14px): two radius systems on one screen                               | **Improve**: `className="card small muted"` |
| Failed-operation recovery, reauthentication prompt       | Unchanged by this phase; already `.card`/`Button`/`Section` with safe recovery visible                                                                    | **Keep**                                    |

No data operation, no copy change and no behaviour change on either. Layout
utilities were left alone where they are only layout, per the phase's own rule.

## 5. Evidence

Commands run in this working tree, exit statuses read rather than assumed:

| Command                                                                                                                                                 | Result                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `pnpm exec vitest run --project dom tests/dom/coach-panel.test.tsx`                                                                                     | 18 passed                                                                          |
| `pnpm exec vitest run --project dom tests/dom/coach-screen.test.tsx`                                                                                    | 11 passed                                                                          |
| `pnpm exec vitest run --project dom tests/dom/coach-proposal-review.test.tsx tests/dom/history-unsynced.test.tsx tests/dom/offline-cold-start.test.tsx` | passed                                                                             |
| `pnpm exec tsc --noEmit`                                                                                                                                | clean                                                                              |
| `pnpm lint`                                                                                                                                             | clean                                                                              |
| `pnpm format:check`                                                                                                                                     | clean                                                                              |
| `pnpm test` (unit + dom)                                                                                                                                | **204 files, 2863 tests passed**                                                   |
| `pnpm build:next`                                                                                                                                       | compiled; `○ /today` and `○ /workout` still prerendered static, `ƒ /coach` dynamic |

The build line is the phase's own static-shell criterion: moving the coach into
a single layout-level host did not make the precached offline shells dynamic,
because nothing added to the layout reads `cookies()` or `headers()`.

New and changed assertions, by what they protect:

- panel → full screen → panel with an unsent question, a stored reply and an
  unapproved proposal: same composer element, same review subtree, **one**
  `POST …/messages` and **one** `POST …/changes/apply` across the round trip;
- a send still in flight across two view changes: still one send, and the reply
  lands once;
- the presentation swap itself: `dialog` → `main`, `full` class on, bubble out of
  the way, one main landmark, and back again;
- a direct `/coach` address with no previous panel opening;
- an account switch: no composer, panel closed, previous account's `coachKeys`
  gone, the next account's list under its own key;
- a reply arriving after the switch: nothing on screen, no review offered, the
  previous account's thread cache still absent;
- a failed status refetch leaving an open conversation alone;
- the route bridge's own server render carrying a header and an explanation.

## 6. Deferred, and named rather than ticked

- **Captures** (open panel, full screen, minimized with a pending proposal,
  error, disabled AI, offline, history with pending work) are not taken here.
  This environment has no browser; phase 4 owns every capture in this plan,
  including the phase 1 baseline that was re-scoped to it.
- **Browser journeys** (`e2e/coach-conversation.spec.ts`,
  `workout-recovery.spec.ts`, `offline-workout.spec.ts`, and the AI-disabled
  `/coach` case in `plan-controls.spec.ts`) need a server and the shared test
  database; phase 4 owns them. Every `data-testid` those specs select on
  (`coach-bubble`, `coach-panel`, `coach-panel-minimize`, `coach-input`,
  `coach-send`, `coach-empty`, `coach-failure`, `coach-reply`, `coach-delete*`,
  `coach-proposal*`, `coach-entry`) is unchanged, and the AI-disabled route
  still renders the disclosure, the unavailable card, a disabled composer and
  the "off on this deployment" status.
