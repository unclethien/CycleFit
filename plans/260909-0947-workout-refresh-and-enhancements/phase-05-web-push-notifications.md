---
title: "Phase 5: Web Push notifications"
status: completed
---

# Phase 5: Web Push notifications

## Overview

Opt-in Web Push for an installed PWA, behind `ENABLE_PUSH`, with five topics
and in-process triggers only. Contracts in `plan.md` §"Design contracts ›
Push". Schema and env from phase 1. One agent in wave B.

## Requirements

- `src/lib/push/contract.ts`: `PUSH_TOPICS`, `pushPayloadSchema`,
  `notificationPreferencesSchema` (booleans per topic, `reminderLocalTime`
  `HH:MM` nullable), `pushSubscriptionSchema` (endpoint, keys, expirationTime).
- `src/server/push/send.ts`: `createPushSender({ webpush, env, now })` with
  `sendToUser(userId, topic, payload, dedupeKey)` per `plan.md`;
  `getPushSender()` returns a no-op when `ENABLE_PUSH` is false so callers
  never branch. `src/server/push/subscriptions.ts` repository. Unit tests
  with an injected `webpush` double (`tests/unit/push-sender.test.ts`: topic
  off → not sent, duplicate key → not sent, 410 → subscription removed,
  failure → delivery row failed).
- Routes: `GET /api/push/vapid-key` (public key, 404 when off);
  `POST`/`DELETE /api/push/subscriptions`; `GET`/`PUT /api/settings/notifications`.
  `requireApiUser`, `enforceRateLimit`, `parseJsonBody`.
- Service worker `src/app/sw.ts`: `push` (parse payload, `showNotification`
  with `tag` and `data.url`), `notificationclick` (focus a matching client or
  `openWindow`), `pushsubscriptionchange` (POST the new subscription), and a
  `message` handler `{ type: "schedule-rest-notification", at, title }` that
  sets a timer to `showNotification` when the page is hidden at the deadline
  (a best-effort local notification; document that iOS may suspend it).
  Keep the existing caching routes untouched; read `docs/PWA.md` §2 first.
- Client: `src/features/settings/notifications-section.tsx` per `plan.md`
  (capability detection, permission on tap, subscribe with
  `applicationServerKey` from the served key, topic switches, turn-off
  unsubscribes locally and remotely), mounted from `preferences-screen.tsx`
  behind an `pushEnabled` prop the page passes from `env.ENABLE_PUSH`.
  `src/lib/push/client.ts` for the fetches, `settingsKeys.notifications`.
  `rest-timer.tsx` posts the schedule message to the active worker when a
  rest starts and the topic is on (read the preference through the existing
  settings query; no new fetch on the workout screen).
- Triggers: `ai-next-cycle.ts` after a stored draft → `ai_plan_ready`
  (dedupe `draft:<id>`); `inspirations.ts` when `processInspiration` lands on
  `needs_review` → `inspiration_analyzed` (dedupe `inspiration:<id>`); the
  Today page loader → `cycle_ending` when the active cycle ends within two
  days (dedupe `cycle-ending:<cycleId>`) and `workout_reminder` when today is a
  planned day past `reminderLocalTime` with no session (dedupe
  `reminder:<userId>:<date>`). Each is one `after(() => sender.sendToUser(...))`
  line at the end of the existing function; add, never restructure —
  phase 2 edits the same two service files.
- `scripts/generate-vapid-keys.ts` prints the three variables' names with
  fresh values (never commit output). `playwright.config.ts`: the `chromium`
  web server gets `ENABLE_PUSH=true` and a key pair generated at config load
  with `web-push`'s `generateVAPIDKeys()` so nothing is stored.
- Tests: unit (sender, contract, route status codes), DOM
  (`tests/dom/notifications-section.test.tsx`: unsupported browser copy,
  flag off → not rendered, enable flow posts the subscription with a stubbed
  `PushManager`, topic toggle PUTs), integration
  `tests/integration/push.test.ts` (subscription upsert by endpoint,
  preferences round-trip, delivery dedupe) against `cyclefit_test_p5` only.
- e2e `e2e/push.spec.ts` (chromium, written not run): `context.grantPermissions(["notifications"])`,
  register, open settings, tap `push-enable`, assert a `push_subscriptions`
  row exists for the user (via `withPool`), toggle `push-topic-cycle_ending`,
  reload, assert it persisted. Chromium accepts a subscription against the
  served key without a network push service round-trip being required for
  the assertion; if `pushManager.subscribe` needs a reachable push service
  in headless mode, stub it with `addInitScript` and note that in the spec.
- Docs: `docs/PWA.md` "Web Push" rewritten to what ships (the flag, topics,
  iOS installed-only, no scheduler, the reminder's foreground condition, the
  rest notification's best-effort nature); `docs/DATA_MODEL.md` "Domain:
  notifications" behaviour; `docs/TRUENAS_DEPLOYMENT.md` env table rows;
  `docs/PRODUCT_SPEC.md` §21 and journey 35; `.env.example` comments are
  phase 1's — leave them.

## Implementation Steps

1. Read `plan.md`, `src/app/sw.ts`, `docs/PWA.md` §2–3, `src/server/env.ts`
   (phase 1's flag), `preferences-screen.tsx`, `api/settings/preferences/route.ts`,
   `rest-timer.tsx`, `services/ai-next-cycle.ts` `storeNextCycle` call site,
   `services/inspirations.ts` `processInspiration` end, the Today page loader
   and `e2e/pwa.spec.ts`. Read `node_modules/web-push` docs with the Read
   tool (never in a Bash command) for `sendNotification` and `setVapidDetails`.
2. Contract, sender and repository with tests; routes; worker; section and
   client; triggers; scripts and config; journey; docs.
3. `pnpm typecheck`, `pnpm lint`, prettier, unit + dom, integration once
   against your own database. No build: the worker is compiled by the
   controller's worktree build.

## Todo

- [x] Sender, subscriptions, preferences and deliveries with dedupe under test.
- [x] Worker listeners and rest scheduling; settings section and enable flow.
- [x] Five triggers added without restructuring; config, script, journey, docs.

## Evidence (2026-09-09)

- Report: `plans/reports/fullstack-260909-web-push.md`; commits `bd3d862`, `519946a`.
- Unit and integration: sender skips a topic that is off and a repeated dedupe key, removes a subscription on 410, records failed deliveries; subscription upsert by endpoint and preference round-trip on `cyclefit_test_p5`.
- Browser (`e2e/push.spec.ts`, 2 journeys, `ENABLE_PUSH=true` with a key pair generated at config load, `pushManager` stubbed): a tap stores a subscription row and a topic survives a reload; turning it off forgets the browser and clears every topic.
- Follow-up fix in `519946a`: the stub lost its subscription across reload because an init script re-runs per navigation; it now persists in `sessionStorage`. No app change.
- Not verified here: a real device or push service round-trip.
- Controller gates on `519946a`: format:check, lint, typecheck clean; unit + dom 190 files / 2720 tests; integration 53 files / 923 tests on `cyclefit_test`; Next build in a throwaway worktree; full Playwright suite 68 passed (`chromium` + `chromium-ai`) against that build.

## Success Criteria

- With the flag off nothing renders, no route answers 200 for push, and every existing test passes unchanged.
- With the flag on, the journey stores a subscription and persists a topic; the sender never sends a topic that is off or a key already delivered.
