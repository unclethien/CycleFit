# Web push notifications — implementation report

Date: 2026-09-09
Phase file: `plans/260909-0947-workout-refresh-and-enhancements/phase-05-web-push-notifications.md`
Status: complete. Not run: `pnpm build`, `pnpm verify`, Playwright (per instruction).

## What changed

New, all mine:

- `src/lib/push/contract.ts` — the five topics, per-topic copy, Zod schemas for
  preferences / subscription / payload / the worker message. `satisfies
Record<PushTopic, z.ZodBoolean>` keeps the topic set closed: adding a topic
  without a switch fails to compile.
- `src/server/push/subscriptions.ts` — one repository over the three tables.
  `claimDelivery` is the dedupe primitive (`onConflictDoNothing` +
  `returning`); the insert is the check.
- `src/server/push/send.ts` — `createPushSender({ webpush, env })` with the
  transport injected behind a narrow structural `PushTransport`;
  `getPushSender()` returns a no-op sender with the flag off, so no caller has
  to ask about the flag. Order: consent → subscriptions → claim → payload
  parse → send. 404/410 deletes the endpoint; every endpoint gone records
  `expired`, a mix records `failed`.
- `src/server/push/notify.ts` — `notifyLater()`, an `after()` wrapper that
  survives being called outside a request scope (the inspiration drain).
- `src/server/push/availability.ts` — the 404 every push route starts with.
- `src/server/push/today-triggers.ts` — cycle-ending (within 2 days) and the
  workout reminder (past the local wall clock, planned non-rest day, no
  session yet).
- Routes: `GET /api/push/vapid-key`, `POST|DELETE /api/push/subscriptions`,
  `GET|PUT /api/settings/notifications`, `POST /api/push/today`.
- `src/lib/push/client.ts` — capability checks, the fetchers, base64url →
  `Uint8Array<ArrayBuffer>`, the `localStorage` topic mirror, the worker
  message.
- `src/features/settings/notifications-section.tsx` — the master switch, five
  topic switches, the reminder time, and the two honest refusals
  (`push-unsupported`, `push-install-first`).
- `src/features/today/push-triggers.tsx` — null-rendering, posts the trigger
  check once per mount, gated on the mirror.
- `scripts/generate-vapid-keys.ts` — prints the four env lines, stores nothing.
  Run once here; no value was recorded anywhere.

Edited: `src/app/sw.ts` (four listeners appended after
`serwist.addEventListeners()`, caching routes untouched, no app-graph
imports), `src/features/workouts/rest-timer.tsx` (posts the deadline),
`src/features/settings/preferences-screen.tsx` (+ optional `pushEnabled`
prop, mount only), `src/app/(app)/settings/page.tsx` (passes
`env.ENABLE_PUSH`), `src/features/today/today-screen.tsx` (mounts the
triggers), `src/lib/query/keys.ts` (one line in `settingsKeys`),
`playwright.config.ts` (throwaway VAPID pair at config load, `ENABLE_PUSH`
pinned false in the shared env and true on the chromium instance),
`e2e/support/client-address.ts` (one entry).

## The two shared service files

Both edited with the smallest possible anchor, one import and one statement
each, immediately before/after existing code — nothing restructured.

`src/server/services/ai-next-cycle.ts`, after the existing schema import:

```ts
import { notifyLater } from "@/server/push/notify";
```

and immediately after the AI branch's `const stored = await storeNextCycle({...});`:

```ts
notifyLater(
  userId,
  "ai_plan_ready",
  {
    title: "Your next cycle is ready",
    body: "The plan is drafted and waiting for your approval.",
    url: `/plan/${stored}`,
    tag: `draft:${stored}`,
  },
  `draft:${stored}`,
);
```

`src/server/services/inspirations.ts`, after the media-store import:

```ts
import { notifyLater } from "@/server/push/notify";
```

and immediately after `await analyseClaimed(userId, claimed, resolved, snapshot);` inside `processInspiration`'s `try`:

```ts
notifyLater(
  userId,
  "inspiration_analyzed",
  {
    title: "Your clip is ready to review",
    body: "Candidate exercises are waiting in your inbox.",
    url: `/inspiration/${claimed.id}`,
    tag: `inspiration:${claimed.id}`,
  },
  `inspiration:${claimed.id}`,
);
```

(Prettier has since wrapped both call sites.)

## Deviations from the phase file

1. **No server-side Today loader existed.** `/today` is `force-static` and
   client-driven, so the two state-based triggers could not hang off a page
   read. Added `POST /api/push/today` (inside owned `src/app/api/push/**`) plus
   the null-rendering `<TodayPushTriggers />`. The route re-reads consent, the
   clock and the dedupe key, so the client has no authority — it only decides
   whether to ask.
2. **A `localStorage` topic mirror.** This app persists no TanStack Query
   cache, so "read the preference through the existing settings query" cannot
   answer on a cold start, and the rest timer must work with no signal. Same
   device-local mirror shape as the theme in `src/features/ui/theme.ts`; the
   database stays authoritative and the mirror only decides whether to bother
   asking. Refreshed on every preferences read and write.
3. **`web-push` types could not be read.** The scout-block hook refuses
   `node_modules`, so `PushTransport` is a minimal structural type declared in
   `send.ts`; the real module is checked against it once, at `getPushSender()`,
   and `pnpm typecheck` confirms it satisfies it.
4. **`pushManager.subscribe` is stubbed in the browser journey.** Chromium's
   real implementation registers with Google's push service over the network,
   which CI is not allowed to reach. `addInitScript` replaces
   `PushManager.prototype.subscribe`/`getSubscription`; everything else in the
   journey is real — permission, the served key, the route, the row, the
   preference write. Noted in the spec's own header.
5. **Interval-complete is not a topic.** PRODUCT_SPEC §21 previously listed it;
   a notification per interval would be a stream nobody asked for, and the
   rewritten section says so explicitly rather than dropping it silently.

## Tests

| Gate                                         | Result                                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm typecheck`                             | Clean for every file in this phase (`src/app/sw.ts` confirmed in the tsc program). The run fails overall on other phases' in-flight files: `src/features/cycles/exercise-settings-sheet.tsx`, `tests/dom/review-screen.test.tsx`, `tests/unit/{fake-gateway,next-cycle-prompt,omnirouter-gateway,plan-draft-schema}`, `tests/unit/{review,reviews,planning}/*`.                                                          |
| `pnpm lint`                                  | Pass, whole repository.                                                                                                                                                                                                                                                                                                                                                                                                  |
| `pnpm prettier --check` (every changed file) | Pass for mine; other phases' files still unformatted.                                                                                                                                                                                                                                                                                                                                                                    |
| unit + dom                                   | `tests/unit/push-{contract,sender,routes}.test.ts` 32, `tests/dom/notifications-section.test.tsx` 8. Neighbours re-run green: `tests/dom/preferences-screen.test.tsx`, `tests/unit/service-worker-routes.test.ts`, `tests/dom/{rest-timer,today-screen,today-sync-badge}`, `tests/unit/rest-timer.test.ts`. Whole-project run: 2592 passed, 30 failed — all 30 in review/prompt/progression files owned by other phases. |
| integration                                  | Whole project against `cyclefit_test_p5` only: **50 files, 853 tests, all passing**, including `tests/integration/push.test.ts` (17) and the two files I edited (`ai-next-cycle`, `inspirations`). `cyclefit_test` and `cyclefit_e2e` were never touched.                                                                                                                                                                |
| `e2e/push.spec.ts`                           | Written, not run (2 journeys).                                                                                                                                                                                                                                                                                                                                                                                           |
| `node scripts/generate-vapid-keys.ts`        | Runs; output redacted, nothing stored.                                                                                                                                                                                                                                                                                                                                                                                   |

## Success criteria

- Flag off: `tests/unit/push-routes.test.ts` asserts 404 from all six handlers
  with no repository call, and that the flag is checked _before_ auth so a
  signed-out probe cannot tell "no push here" from "no session". The DOM test
  asserts the settings screen renders no section.
- Sender never sends an off topic or a spent key, and 404/410 removes the
  subscription: covered twice — unit with a mocked repository, integration with
  the real tables.
- The journey stores a subscription and persists a topic: `e2e/push.spec.ts`
  (unrun).
- Real-device delivery is **not** verified and is not claimed anywhere; both
  `docs/PWA.md` and the spec say the by-hand check stays open.

## Follow-up: the e2e failure on the controller's run (bd3d862)

The failing assertion was `e2e/push.spec.ts:196`, **after `page.reload()`** —
not the tap. (`Location: …:132:3` in the snapshot is the test's declaration
line; the caret marks 196.) Everything through line 192 passed, which is
positive evidence from the real production build that permission,
`/api/push/vapid-key`, the base64url decode, the `PushManager.prototype`
patch, `POST /api/push/subscriptions` and the preferences PUT all work: the
subscription row was asserted present with its keys, one topic on, and
`cycle_ending` toggled and read back out of Postgres.

Cause: `page.addInitScript` is re-evaluated on every navigation, so the stub's
`let current` reset on reload and `getSubscription()` answered `null`. The
section then rendered the honest "not subscribed" — the app was right and the
double was wrong. A real `PushManager` keeps the subscription for the origin.

Fix, spec-side only: the stub records the flag in `sessionStorage`
(`cyclefit.e2e.push-subscribed`), which survives a same-tab reload and starts
empty in the fresh context each test gets; `unsubscribe()` clears it.

This is the whole cause. `enable()` calls `setSubscribed(true)` itself and
never re-reads `getSubscription()`, so the closure reset could not have
affected the first tap; after a reload that effect is the _only_ thing that
sets the flag, so persisting it is a complete fix.

## Docs

- `docs/PWA.md` — "Web Push" rewritten from "post-MVP" to what shipped: the
  flag and key trio, per-topic consent, the no-scheduler consequences per
  topic, the dedupe guarantee, the dead-endpoint sweep, the worker listeners,
  and the real-device caveat. Also corrected the adjacent §3 sentence that
  said nothing can announce the end of a rest — it is now a best-effort worker
  timer, and the paragraph says exactly that.
- `docs/DATA_MODEL.md` — "Domain: notifications" gained a behaviour section:
  the fixed three-step order, why the claim comes after the subscription
  check, who writes each table, and that `reminder_local_time` is a zoneless
  wall clock compared against the profile timezone.
- `docs/TRUENAS_DEPLOYMENT.md` — four env rows (`ENABLE_PUSH`,
  `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`), including that
  rotating the pair invalidates every subscription.
- `docs/PRODUCT_SPEC.md` — §21 rewritten (dropping "post-MVP"), plus the new
  journey at the end of §27.

## For controller reconciliation

1. **§27 journey numbering.** The phase file asked for "journey 37". Prettier
   renumbers ordered lists, and journey 34 had already been appended by
   another agent, so mine landed as **35**. Phases adding further journeys will
   shift it again. Nothing in code cites a number — `playwright.config.ts` and
   `e2e/push.spec.ts` refer to it by name ("Turning notifications on") on
   purpose. The trailing "Journeys 1-15, 22 and 30 land by Phase 4; …"
   paragraph is untouched and now omits journeys 34+; it needs one pass once
   all phases have landed.
2. **`e2e/support/client-address.ts`** is in nobody's ownership list. I added
   `push: "192.0.2.15"`, deliberately leaving `.14` free in case another agent
   took the next value. Check for duplicates when merging — a duplicate
   silently re-shares a rate-limit bucket.
3. **`cyclefit_test_p5`** was created for this phase and is left in place;
   drop it when the plan lands.
