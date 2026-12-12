# CycleFit PWA

Installable, offline-capable PWA per PRODUCT_SPEC §1/§14 (feels like a native
gym tracker; iOS is the primary dogfood target, PRODUCT_SPEC §25). Stack
verified in `plans/reports/researcher-260824-1805-pwa-offline.md` (cited
inline as "[research]"); durable offline write path is docs/OFFLINE_SYNC.md —
this doc covers install/manifest, service worker, and platform behavior only.

## 1. Manifest

`standalone` display mode (required for the iOS storage/Push/eviction
exemptions in §4). Minimum fields:

- `name` / `short_name`
- `display: "standalone"`
- `start_url` (scoped to app root; consider a query param to distinguish
  installed launches from browser-tab visits for analytics/eviction
  reasoning — not required for MVP)
- `theme_color` / `background_color` matching app shell. Both are the dark
  ground, written out in `src/app/manifest.ts` with the same value as
  `THEME_COLORS.dark` in `src/lib/settings/appearance.ts`; the
  `theme-color` meta is then kept in step with the user's theme by the inline
  pre-paint script in
  `src/app/layout.tsx` and by `applyAppearance` in `src/features/ui/theme.ts`
  (DESIGN_SYSTEM.md §1.2). The script reads only `localStorage` and the
  `cyclefit_user` cookie (to check the mirror is the signed-in account's), so
  `/today` and `/workout` stay static shells.
- `icons`: standard maskable set (192, 512 minimum; add 180 apple-touch-icon
  separately — iOS does not fully honor the manifest icons array the same
  way Chrome does, a plain `<link rel="apple-touch-icon">` is still needed).
  All are rendered from `assets/*.svg` by `scripts/generate-icons.sh`.
- iOS launch image: `appleWebApp.startupImage` in `src/app/layout.tsx`. iOS
  matches a launch image by exact screen size and orientation, so only the
  sizes listed there get one; any other device launches on the manifest
  colour.

## 2. Service worker — Serwist

[research]: `next-pwa` is dead (archived Aug 2023). **Serwist**
(`@serwist/next`, current `9.5.12` as of Aug 2026) is the maintained App
Router successor and the only tool used here.

Pattern (per [research], Serwist docs):

- `next.config` wrapped with `withSerwist`.
- SW source `app/sw.ts` compiles to `public/sw.js`.
- Manifest injection via `self.__SW_MANIFEST`.

### App-shell precache with explicit revisioning

[research] flags a real pitfall: relying on Next's own build ID alone is
insufficient — Serwist's own docs warn `git rev-parse HEAD` as a revision
string is "not the most efficient" and recommend per-file hashing for
granular cache-busting, but the practical floor is: **never ship a SW without
an explicit revision/version string tied to the deploy**, or stale
service-worker-cached shells can persist across deploys (classic
Workbox-family footgun; Serwist shares that lineage [research]). CycleFit
injects the deploy's git SHA into the SW build as the precache revision so every
deploy invalidates the app-shell cache atomically. Production images are built
through `scripts/build-image.sh`, which requires a clean tree and supplies the
full current SHA; the Dockerfile rejects an empty or reusable `dev` revision.
Do not depend on per-asset content hashing alone for the top-level shell entry.

The SHA alone is not enough either, and for the opposite reason: it cannot tell
two builds of the same commit apart. Next's emitted chunk names are a function
of the toolchain as well as the source, so the same commit can produce `/today`
HTML that references different `/_next/static` files. With a bare SHA as the
revision Serwist sees an unchanged shell entry, keeps the cached HTML, precaches
the new chunks beside the old ones, and the offline cold start opens a document
whose chunks are gone. The shell revision is therefore `<sha>.<digest>`, where
the digest covers every emitted asset's URL and revision, sorted — computed in a
`manifestTransforms` callback in `serwist.config.js`, which also emits the three
shell entries so exactly one place produces them. Same commit and same assets
give the same revision and no needless re-download; same commit and different
assets give a new one, so the HTML is re-precached together with the chunks it
references. The SHA stays in front as the trace back to the deploy.

### Updating a running app

A new deploy installs a new worker behind the one running the open page, and the
new worker **waits** (`skipWaiting: false` in `src/app/sw.ts`). Taking over at
once would swap the precached chunks under a page that is mid-workout and
reload it under a queue that is not empty. The registrar
([`service-worker-registrar.tsx`](../src/features/pwa/service-worker-registrar.tsx))
notices a worker that has installed or is already waiting behind a controller
and publishes it; Today's status row then says "Update ready" with an **Update**
action, and only while no workout is open and the queue is empty and saved.
Selecting it posts `{type: "SKIP_WAITING"}` to the waiting worker, which calls
`skipWaiting()`; the page reloads once on the resulting `controllerchange`, so
the document and its chunks come from one build. A first install is not an
update (it has no controller and `clientsClaim` activates it), and a
`controllerchange` nobody asked for reloads nothing. Closing every tab lets the
worker activate on its own, which is the other way an update lands.

The browser looks for a new worker only when the page navigates, and an installed
app is resumed rather than reopened, so the registrar also calls
`registration.update()` when the page returns to the foreground, at most once
every 30 minutes; a check that fails (no signal) does not use up the interval.

### Shell availability probe

The page can ask the worker controlling it whether it can still serve the shell.
One bounded request/reply over a `MessageChannel`, handled in the worker's
existing `message` listener beside the rest notification:

- request `{ type: "cyclefit:shell-probe", version: 1, id }`, posted to
  `navigator.serviceWorker.controller` with one transferred port;
- reply `cyclefit:shell-probe-result` on that port, carrying the same `id`, a
  `buildId`, and one `{ url, kind, cached }` entry per checked URL, where `kind`
  is `route`, `script` or `style`.

The shapes, the guards and the worker's pure helpers live in
`src/lib/offline/shell-probe-protocol.ts` — a module that imports nothing, which
is what lets `src/app/sw.ts` share it without ceasing to be a worker. The page
side is `probeShellReadiness` in `src/lib/offline/shell-readiness.ts`: it
correlates on id and version, times out at 1.5 s, and closes its port on
completion, timeout and abort. No controller (development, where the registrar
unregisters the worker, or a first visit before activation) and no
`navigator.serviceWorker` are reported as their own statuses, never as failure.

The worker answers from its OWN precache, through `serwist.matchPrecache`, which
resolves the revisioned key of this manifest without a network request. Not
`caches.match`, which would search every cache on the origin and answer with a
previous deploy's shell this worker would never serve; and never a fetch, since
the question is what survives with no network at all. `buildId` is the `/today`
entry's revision from `self.__SW_MANIFEST`, so the reply names the build it
describes.

The static entries come from the cached documents, not from the manifest. The
worker reads each cached shell's HTML and collects the `/_next/static`
references in its `<script src>`, `<link rel="stylesheet">` and
`<link rel="preload" as="script"|"style">` tags, then asks the precache for each
one. Asking the manifest whether the manifest's own entries are cached is close
to a tautology — after a rebuild of the same commit every new entry can be
present while the cached HTML still asks for the old ones. Reading the
references out of the document asks what the cold start will ask.

Nothing on this wire is private. The reply carries URLs and booleans: no
response body, no header, nothing about the person using the app.

**What "available" means here.** That this worker, right now, holds the three
shell documents and every chunk they reference. It is not a promise about the
future: the browser may evict any of it afterwards (§3), and an installed iOS
PWA's exemption is from ITP's 7-day cap, not from eviction under storage
pressure. It says nothing about whether the server has a newer plan, and
`navigator.storage.persist()` — asked once by
`src/features/pwa/service-worker-registrar.tsx`, whose answer that file
publishes through `usePersistenceStatus` — is a heuristic hint, not a
retention guarantee. A denied or unsupported answer blocks nothing.

### Offline fallback route

`/~offline` — dedicated route served on failed document (navigation)
requests, matched via `fallbacks: { entries: [{ url: '/~offline',
matcher({request}) { return request.destination === 'document' } }] }`
[research, Serwist docs]. This is the standard app-shell/offline-page
pattern; it is a static page, not a functional replacement for the logger.

The `fallbacks` entry alone is not sufficient. It attaches to the handler of
whichever runtime route matched the request, and Serwist's `defaultCache` (which
this worker once spread into its routes) did not hand it one for a document
navigation, so an uncached route requested offline failed with a browser network
error instead of `/~offline`. CycleFit therefore registers an explicit
`NetworkOnly` route for same-origin navigations ahead of every caching rule.
That route is load-bearing, not a hardening: disable its matcher and the
uncached-route e2e test fails with `net::ERR_FAILED`. `NetworkOnly`
rather than a caching strategy keeps the precached shell as the only offline
document source (see "What is NOT cached").

The precached shells are not excluded from that route and do not need to be: the
precache route is matched before any `runtimeCaching` route, so `/today` and
`/workout` are still served from the cache offline. Both behaviors are asserted
in `e2e/pwa.spec.ts`.

### Offline cold-start of critical routes (MVP-critical)

`/~offline` alone is NOT enough for the core scenario (force-quit → no-internet
gym → cold open). `/today` and `/workout` are **client routes whose shells are
SW-precached** (FRONTEND_DATA_ARCHITECTURE.md §1): the SW serves the cached
shell HTML/JS for these navigations when offline; the shell hydrates from the
Dexie snapshot (OFFLINE_SYNC.md §2) first and reconciles with the network when
available.
Today draws the saved workout as soon as the owner's database has been read,
without waiting for the session check, the onboarding status or the live
snapshot, so a phone with a dead or hung connection still opens onto the
workout (OFFLINE_SYNC.md §2 "Today's load order").

The logger carries no session id in its path. A dynamic route builds as
server-rendered-on-demand and so has no URL to precache — and the id would be
redundant anyway, because one active session is an invariant the data layer
already holds (`findActiveSession` filters `status = 'active'` with `limit(1)`,
and the snapshot carries a single nullable `activeSession`). `/workout` means
"the workout you are in the middle of", which is also what a cold start after a
force-quit needs to resolve with nothing but a cached document. Per-session URLs
live at `/history/[sessionId]`, which is read-only, server-rendered and has no
offline requirement. `/~offline` remains the fallback for every OTHER
document request. The in-app 404 (`src/app/not-found.tsx`,
`src/app/(app)/not-found.tsx`) is an online answer to a link that points at
nothing and is deliberately not precached: offline, that same navigation fails
and gets `/~offline`, which already leads back to Today. e2e gate: cold-open in airplane mode must render today's
workout and allow logging (Phase 3 success criterion).

### Exercise media — `CacheFirst`

`/media/exercises/` GETs are cached first, bounded to 400 entries and 30 days
(`cyclefit-media`). Cache-first is normally the wrong strategy and is right
here for one reason: these bytes never change. Exercise media file names carry
the dataset commit (docs/DATA_SOURCES.md), so a re-fetch at a newer commit
writes a new name rather than new bytes at an old one — there is no such thing
as a stale hit. The route already answers `Cache-Control: public,
max-age=31536000, immutable`; this entry is what makes the second view of an
exercise cost nothing on a phone with no signal.

Bounded, because a full library of animations runs to roughly 140 MB and a
phone's cache quota does not. 400 entries is about 200 exercises, both files
each, least-recently-used first out, `purgeOnQuotaError`.

`/media/` sits outside `/api/` precisely so the rule below stays a rule with no
exceptions. The route is still signed-in only.

One consequence to be deliberate about: a cache hit never reaches the network,
so the route's session check does not run again for a file this browser has
already seen. Signing out does not empty `cyclefit-media`. That is acceptable
for what is in there — dataset exercise animations, the same bytes for every
account, no more private than the exercise names already in the offline
snapshot. It stops being acceptable the moment private per-user media is served
from this route, and that feature has to bring its own strategy: a distinct
path prefix matched ahead of this entry, `NetworkOnly` or at most
`NetworkFirst`, and no `immutable`.

That feature arrived. `/media/inspirations/` is one person's own upload, served
with an ownership check and `Cache-Control: private, no-store`
(docs/INSPIRATION_PIPELINE.md). The worker therefore allowlists the public
prefix instead of naming the private one: only `/media/exercises/` reaches the
media cache, and every other `/media/` path is `NetworkOnly`, matched ahead of
both the media entry above and the static image rule. An allowlist because the
route decides privacy on the percent-decoded first segment while the worker sees
the raw path — `/media/%69nspirations/…` is an upload to the server, and a
denylist tested against the raw string would have cached it. Behind the
matchers, every caching rule (media and static) carries a `cacheWillUpdate`
guard that refuses to store any response that is not a 200 or whose
`Cache-Control` contains `private` or `no-store`. Nothing private is ever stored
in a cache: the check has to run on every view, and it cannot run against a
cache hit. The cost is that inspiration media does not display offline, which
is right — reviewing a clip is an online action anyway.

The worker is not the only cache. The browser's own HTTP cache sits below it —
the worker's `NetworkOnly` fetch goes through it exactly as the page's does —
and it belongs to the browser profile, not to the account, answering a fresh
entry by URL without asking the server. So the route answers every private
upload, and every refusal on any `/media/` path, `private, no-store`: nothing
below the page may keep them, and the ownership check runs on every view with
the worker active or not. The refusals share one status, body and header set,
so someone else's entry, a missing one and a path outside the volume cannot be
told apart. Public dataset media is unchanged, `public, max-age=31536000,
immutable`, and still plays offline from `cyclefit-media`.

The route applies the worker's allowlist too: it serves exactly two first
segments, `exercises` (public) and `inspirations` (private, owner-checked), and
refuses every other spelling with that same 404 before any lookup. Privacy is
decided on the string but the file is opened on a filesystem that may fold
case or drop a trailing dot, so on a case-insensitive volume (macOS, a Docker
Desktop bind mount, an SMB-preset TrueNAS dataset) `/media/Inspirations/…`
would otherwise open the upload itself as public media.

On activation the worker also empties `cyclefit-media` of every entry outside
`/media/exercises/`. The worker before the allowlist excluded the private
prefix by a raw string test, so an oddly spelled upload could have been stored
there; each refused delete is logged and the rest still run.

**Release limitation (accepted 2026-09-23).** Until this release a private
upload was answered `private, max-age=86400`, so a browser that showed one may
still hold it in its HTTP cache, fresh for up to 24 hours after it was fetched,
and on that browser would hand it to anyone who asks by the same URL, the next
account included, without the route running. Nothing in the release can reach
into that cache: the route is never asked, and no `Clear-Site-Data` or other
site-storage wipe is sent. What the release does is move the upgraded screen
off those cache keys: the inbox emits private media URLs with a fixed `?v=2`
query (`PRIVATE_MEDIA_URL_VERSION` in `src/server/services/inspirations.ts`),
and an HTTP cache is keyed by the whole URL, so an upgraded page never matches
an entry stored under the bare one. The route ignores the query and still
serves the bare URL, because stored paths, pages rendered before the upgrade
and saved links carry none, and every such answer is now `no-store` too. An old
client — a tab still showing a page rendered before the release — keeps asking
for the bare URL and can be served an old cached copy until that entry's 24
hours run out; once it is past that window, or once the page is reloaded onto
the upgraded screen, every request reaches the ownership check. Previously
downloaded media is therefore not erased immediately: it stops being served
from the HTTP cache within a day of when it was last fetched, though the bytes
can sit on disk until the browser evicts them.

One older exposure is wider. Before the route allowlisted its two first
segments, a case variant of the private prefix (`/media/Inspirations/…`) on a
case-insensitive media volume skipped the owner check and was answered
`public, max-age=31536000, immutable`. The app never emitted such a URL, so
only a hand-built request could have fetched one, but any copy that was
fetched may be held by that browser, or by a shared cache in front of the
server, for up to a year, and this release cannot reach it either.

### Static assets

`src/app/sw.ts` lists its runtime rules explicitly rather than spreading
Serwist's `defaultCache`. Beyond the precache and the media cache above, it keeps
only the identity-free static rules, under their old cache names: content-hashed
`/_next/static/*.js` cache-first (`next-static-js-assets`), and same-origin
fonts, images, scripts and stylesheets stale-while-revalidate
(`static-font-assets`, `static-image-assets`, `static-js-assets`,
`static-style-assets`). Each matches by path on this origin only, and each
refuses a response marked `private` or `no-store` (see above).

### What is NOT cached

Cache Storage belongs to the origin, not to the account: anything stored there
can be read, and offline served, while someone else is signed in on the same
browser. So:

- API/Route Handler responses beyond the explicit Dexie snapshot in
  OFFLINE_SYNC.md (§2 there: `activeSession`, `todayPlan`,
  `exerciseNames`). The service worker does not blanket-cache `/api/*` —
  offline reads come from Dexie, not from a SW response cache, so there is
  one offline data source to reason about, not two.
- Auth endpoints/responses — never cached, never served stale.
- Page payloads. Same-origin React Server Components requests — prefetch or
  full, recognised by the `RSC` header or the `_rsc` parameter — are
  `NetworkOnly`, ahead of every caching rule. Offline, the router's fetch fails
  and Next falls back to loading the page as a document, which the navigation
  route answers: from the precache for `/today` and `/workout`, with
  `/~offline` for anything else. That is how the tab bar still moves between
  Today and Workout with no network (`e2e/sw-private-cache.spec.ts`).
- HTML outside the three precached shells, and every other same-origin GET no
  static rule matches (a catch-all `NetworkOnly` route).
- Anything cross-origin: no route matches another origin.
- Any response containing user PII beyond what's already in the snapshot.

Caches earlier workers wrote through `defaultCache` (`pages-rsc-prefetch`,
`pages-rsc`, `pages`, `others`, `apis` and the other names in
`RETIRED_CACHE_NAMES`) are deleted when the new worker activates. The precache,
`cyclefit-media` and the static caches above are left alone, and nothing outside
Cache Storage is touched.

## 3. iOS installed-PWA behavior

All items below are [research]-verified against Aug 2026 sources; several are
community-corroborated rather than a single canonical Apple document — treated
as high-confidence, not contractual, per [research]'s own caveat.

### Storage eviction

Safari's 7-day ITP cap on script-writable storage applies to **browser-tab**
usage. Home-Screen-installed ("Add to Home Screen") standalone apps run in a
separate storage context and are the documented exemption [research]. This is
the entire justification for treating "installed PWA" as a requirement, not a
nicety — a bookmarked Safari tab gets no such exemption. No Apple doc gives a
hard numeric guarantee [research] — mitigation: OFFLINE_SYNC.md's queue is
designed for an hours-scale gym session, not multi-week storage, so even a
conservative eviction window does not threaten mid-workout data as long as the
user reopens the installed app to sync within a reasonable window.

`navigator.storage.persist()` called once on install/first-open — no downside,
but [research] confirms Safari gives no persistent-storage UI prompt and
behavior is heuristic; architecture never gates on its return value.

### WebAuthn / Face ID

Works normally inside an installed Home-Screen PWA — no installed-PWA-specific
restriction found [research]. Passkey auth (PRODUCT_SPEC §20) is unaffected by
install status.

### Wake Lock

Screen Wake Lock supported Safari 16.4+, but [research] identifies a specific
bug: Wake Lock did **not** work inside installed standalone PWAs until fixed
in **iOS 18.4**. CycleFit:

- Feature-detects `navigator.wakeLock` before use.
- Exposes it as a user setting (`user_profiles.wake_lock_enabled`, default
  true per DATA_MODEL.md).
- Never blocks logging or timer correctness on Wake Lock success/failure
  (PRODUCT_SPEC §13: "failure never blocks logging"). Wake Lock is a UX
  nicety that reduces how often the screen locks during a rest/work timer; it
  is not the correctness mechanism for the timer itself.

### Timers surviving screen lock

Per [research]: `setInterval` throttles or fully suspends when the page is
hidden/backgrounded, with iOS/WKWebView showing full suspension in some
cases, not just throttling. Rest and work timers (PRODUCT_SPEC §13) MUST use
the **timestamp-recompute pattern**, never tick-counting:

- Store `startTime = Date.now()` when a timer starts.
- On every UI redraw tick (250ms-1s, display only) AND on `visibilitychange`/
  `pageshow`/`focus`, recompute `remaining = duration - (Date.now() -
startTime)`.
- Never decrement a counter — a recomputation from absolute timestamps is
  correct regardless of how many ticks were dropped while backgrounded
  [research].
- This holds even with Wake Lock active/succeeding — Wake Lock only reduces
  how often the lock screen triggers; it does not make interval ticking
  reliable, so timestamp-recompute is the correctness guarantee, Wake Lock is
  the UX nicety, per [research]'s explicit distinction.

A consequence worth stating so it is not filed as a bug during dogfooding:
**the end of a rest cannot be guaranteed to reach a locked screen.** The rest
notification below is a `setTimeout` inside the service worker, which the
operating system may stop before it fires and routinely does on iOS; there is
no background execution to schedule from, and iOS Safari has no Vibration API.
A rest timer here is primarily something the user looks at — which is the other
half of why Wake Lock earns its place despite being unreliable on older iOS.

For the page that is open and looked away from, the logger plays a short sound
and a vibration when a rest ends (`src/lib/workouts/rest-cue.ts`). Audio is
unlocked from the tap that completes a set, which is what iOS requires for every
later sound; vibration is attempted and never relied on. It is a setting on the
Preferences screen, kept on the device and on by default.

### Web Push

Supported iOS 16.4+, installed-PWA only (not a bare Safari tab), explicit
per-app permission, **no silent/background push** [research]. Never usable as a
background data-sync trigger — sync remains reconnect/reopen-triggered (§4
below), never push-triggered.

Off unless the deployment sets `ENABLE_PUSH` with a VAPID trio
(`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` — mint a pair with
`node scripts/generate-vapid-keys.ts`, which prints the four lines and stores
nothing). With the flag off the settings section does not render and no push
route answers 200, so an instance without keys is not an instance with a broken
switch.

**Consent is per topic.** The five topics are `rest_complete`,
`workout_reminder`, `cycle_ending`, `ai_plan_ready` and `inspiration_analyzed`
(`src/lib/push/contract.ts`), every one defaulting to false. The browser
grants permission and then the person chooses topics; one tap on the master
switch subscribes the browser and turns on `rest_complete` alone, because five
from one tap would be consent nobody gave.

**One scheduler, for the workout reminder only.** There is no queue and no
background worker. Every send but the timed reminder is a consequence of a
request that was going to happen anyway, and the reminder's scheduler is a
request too:

- `ai_plan_ready` and `inspiration_analyzed` are sent from `after()` behind the
  response that finished the work.
- `cycle_ending` and `workout_reminder` are evaluated when a signed-in browser
  opens Today, which posts `/api/push/today`, with no upper bound on lateness:
  a reminder not yet sent goes out whenever Today is opened after its time.
- `workout_reminder` is also evaluated by the scheduler. A crontab line on the
  host runs `scripts/push-reminders.sh` every five minutes, which calls
  `POST /api/internal/push/reminders` from inside the web container
  (TRUENAS_DEPLOYMENT.md "Workout reminder scheduler"). The route selects, in
  one bounded batch, the users who turned the reminder on, set a time and have
  a subscription, and asks for each one whether the reminder is due on that
  person's own clock and date (`notifyScheduledReminder` in
  `src/server/push/today-triggers.ts`). It sends at most 60 minutes after the
  set time; past that, that day's reminder is left to the next Today open. It
  never looks at `cycle_ending`, which stays with Today. It is a route rather
  than a script because the send is queued with `after()`, which drops it
  silently outside a request. The route answers 404 unless `CRON_SECRET` is
  set and push is on, 404 to anything carrying Cloudflare's
  `CF-Connecting-IP`, then applies the usual rate limit and cross-site check,
  then requires the secret as a bearer token; its 200 means "evaluated and
  queued", not "delivered". The script requests a heartbeat address after each
  success so the owner is told when the job stops. Without `CRON_SECRET` there
  is no scheduler and reminders wait for Today, as before.
- `rest_complete` never leaves the device: the workout screen posts a deadline
  to the service worker, which shows the notification unless a window is
  visible when it fires. Best effort, as above.

The scheduler and Today claim the same key, `reminder:<user>:<local date>`, so
whichever reaches a day's reminder first sends it and the other finds it taken.
What the scheduler does not promise:

- **At most once.** The day's dedupe row is claimed before the send. If the
  send then fails, or the container restarts before it runs, that day's
  reminder is lost and is not retried. This favours a missed reminder over a
  repeated one.
- **Last minutes of the day.** A reminder set in the last five minutes before
  midnight can be missed, because the next scheduler run falls on the
  following local day.
- **Offline workouts.** A workout started offline is not on the server yet, so
  the reminder can arrive after the person has already begun.
- **Revoked sessions.** A device whose session was ended from another device
  keeps its subscription and keeps receiving reminders (see "Revoking a
  session elsewhere" below).

**Sent once, provably.** `push_deliveries.dedupe_key` is unique, and the insert
IS the check (`claimDelivery`): two devices opening the app in the same second
both reach it and one loses. The key names the event — a draft id, a cycle id,
a user and a date — never the message. It is claimed only after consent and a
live subscription are confirmed, so turning a topic on later still sees the
next event.

**Dead endpoints are swept, not retried.** A 404 or 410 from the push service
is a statement about the endpoint, so its row is deleted whoever owns it; any
other failure is recorded on the delivery and the subscription kept. A
re-subscribe of the same browser updates the row it already has — the unique
key is on the endpoint, so a browser signing in as someone else moves the row
rather than leaving one that would deliver the previous user's notifications.

**Signing out takes this browser's endpoint with it.** Both sign-out buttons
read the browser's subscription before the account transition begins and send
its endpoint with `POST /api/auth/logout`, which deletes that endpoint for the
session's own account and then ends the session, in one request. Only after the
sign-out is confirmed does the browser call `unsubscribe()`, best effort: a
failure there leaves a browser subscription the server no longer knows, which
receives nothing. The account's other devices and its topic choices are
untouched, so turning notifications on again after signing back in picks the
topics up where they were. A sign-out that is refused or made offline changes
nothing: the person is still signed in and still subscribed.

**Revoking a session elsewhere does not silence that device.**
`push_subscriptions` has no link to a session, only to the account, so "Sign
out other devices" ends those sessions but cannot pick out their endpoints. A
device signed out that way keeps receiving the account's notifications, sent
when any of the account's own devices or the reminder scheduler triggers them,
until its subscription
expires at the push service or the account's notifications are turned off.
Changing the password does not clear endpoints either.

**Endpoints are held to the browser push services.** The server POSTs to
whatever endpoint is stored, so the subscribe route stores only HTTPS on the
default port, without userinfo, on `fcm.googleapis.com` (Chrome, Android), a
subdomain of `push.apple.com` (Safari), `updates.push.services.mozilla.com`
(Firefox) or a subdomain of `notify.windows.com` (Edge); anything else is a
400, and that browser cannot turn notifications on. The settings screen shows
only the generic "Request body failed validation.", and the browser stays
subscribed with its push service, so the switch can read "on" after a reload. The host is judged after WHATWG
parsing, and a trailing dot or empty label is refused. The sender checks again
before every send, because a row may predate the check: a stored endpoint that
fails is deleted like a 404/410 and never sent to, and each send goes to the
normalised URL rather than the stored text (`pushServiceEndpoint`,
`src/lib/push/contract.ts`).

**Sent through the pinned transport.** `web-push` only builds the request —
`generateRequestDetails` for the normalised URL: VAPID signature, aes128gcm
payload, the default four-week TTL — and never sends it. The POST goes through
`requestPublicHttp` (INSPIRATION_PIPELINE.md "Resolvers"), which resolves the
push host once, refuses the send if any answer is not public, and connects only
to what it checked, so a rebinding or private answer for a push host cannot
reach the network behind the server. Ten seconds per exchange; the answer is
discarded unread. A 2xx is delivered, a 404 or 410 is the sweep above, and
anything else — another status, a refusal, a timeout — fails the delivery and
keeps the row.

The worker's listeners are appended after the caching routes in
`src/app/sw.ts`: `push` always calls `showNotification` (there is no silent
push to fall back on), `notificationclick` focuses an existing same-origin
window and navigates it rather than opening a second one (the target must be a
path on this origin: a payload URL that resolves elsewhere, such as `//host`,
falls back to `/today`),
`pushsubscriptionchange` re-subscribes with the old application server key and
re-posts the result, and `message` schedules the rest notification (one at a
time: a new deadline replaces it, and `cancel-rest-notification` withdraws it). The worker
imports nothing from the app graph, because it is a separate compilation unit.

Automated coverage stops at the push service: the browser journey stubs
`pushManager.subscribe`, most sender tests double the request builder and the
transport, and one set builds real requests with `web-push`, posts them over
TLS to a loopback server through the pinned transport and decrypts them there,
so **nothing here has been verified against a real device** — that check stays
open and is done by hand on an installed iPhone PWA.

### Background Sync API

Confirmed still unsupported on iOS Safari/WebKit as of Aug 2026 [research].
This is the direct justification for OFFLINE_SYNC.md's reconnect/reopen/
visibilitychange-triggered drain design rather than a Background Sync
registration — there is no cross-platform code path that could rely on it
even as a progressive enhancement on iOS.

## 4. Install UX

Registration ends on `/install`, a walkthrough rather than a nag. The phone
that just created the account is the phone that should hold the icon, and the
user is already paying attention, so the steps are shown once at the moment
they make sense instead of being inferred from a "first visit".

Platform detection picks the steps: iOS gets Share → Add to Home Screen → Add,
Android gets the Chrome menu path, and the other platform stays available in a
collapsed section for anyone reading on the wrong device. Android also gets a
real Install button when the browser fired `beforeinstallprompt`; iOS Safari
never fires it, which is why the instructional screen exists at all. Detection
is `window.matchMedia('(display-mode: standalone)')` plus UA platform checks,
and a browser already running standalone is sent straight to Today — there is
nothing left to install.

iOS users are told the installed app opens signed out, because the Home Screen
web app has its own cookie jar and does not inherit the Safari session. Signing
in there with the username and password is one step, and a password (not only a
passkey) is what makes that step possible at all.

The Today reminder card stays for anyone who skipped or came back later, and
Continue marks it dismissed so the user who just read the steps is not told
again. Dismissal is not the end of the road: Settings → About carries a "How to
install CycleFit" row (`install-help-row`) that opens the same instructions in a
sheet (`src/features/pwa/install-help-sheet.tsx`, sharing
`InstallInstructions` with the Today card), so someone who dismissed the card
months ago, or who signs in on a second phone, can still find the steps. The screen is required reading before the offline guarantees in §3
apply — a non-installed Safari-tab user gets no eviction exemption, no Web
Push, and should be told logging still works locally within a single tab
session but is not eviction-safe.

## 5. Android / desktop

Chrome/Edge/Android support `beforeinstallprompt` (native install prompt) and
Background Sync (not used here for cross-platform consistency — the
reconnect/reopen trigger design in OFFLINE_SYNC.md is deliberately uniform
across platforms rather than branching to a Background-Sync-enhanced path on
Chrome only). Desktop installed PWA gets the admin-style table views
(ARCHITECTURE.md "Table views") at wider viewport; no additional PWA-specific
behavior beyond standard manifest/SW install. Not the primary dogfood target
(PRODUCT_SPEC §25: iPhone).

## 6. Test list

- Manifest validity: Playwright assertions on manifest fields (icons,
  standalone, start_url) + a manual installability checklist (Lighthouse
  removed its PWA category in v12, 2024 — do not cite it).
- Offline cold start: Playwright — install SW, close context, new context with
  `setOffline(true)`, navigate to `/today`, assert workout renders from
  snapshot and a set can be logged to the queue.
- Waiting update: a worker installed behind a running one is offered, not
  applied; the offer is held while a workout is open or changes are queued;
  applying posts `SKIP_WAITING` and reloads once (`tests/dom/service-worker-registrar.test.tsx`,
  `tests/dom/today-status-row.test.tsx`).
- SW revision bump on deploy: build artifact's precache manifest revision
  changes when git SHA changes; stale SW does not serve an old shell after a
  simulated redeploy (Playwright: register SW, deploy new build, reload,
  assert new asset served).
- `/~offline` fallback: Playwright `context.setOffline(true)`, navigate to an
  uncached route, assert offline page renders (not a browser error page).
  ARCHITECTURE.md's e2e offline testing (`context.setOffline`) is the
  execution vehicle.
- Shell probe: Playwright — post the probe from the page, assert the reply
  accounts for all three shell documents plus the chunks they reference, and
  that `buildId` carries both halves of the shell revision. Then delete one
  required asset from the precache and re-probe: the same worker must report it
  missing rather than a whole shell.
- API responses NOT cached: assert `/api/*` requests are not served from the
  SW cache when offline (they should fail/be handled by the app's Dexie
  fallback, not by a stale SW-cached JSON body).
- Private pages NOT cached: after a signed-in visit to Settings, Cache Storage
  holds no flight payload, no page under `/settings` and no HTML outside the
  precache; offline after a cold start, the tab bar moves Today → Workout →
  Today. A worker activating over caches an earlier one wrote deletes them.
- Timer correctness across simulated background: fake-timer test that jumps
  `Date.now()` forward without firing intermediate ticks; assert recomputed
  remaining time is correct (regression test against tick-counting).
- Wake Lock feature-detection: logging flow completes identically with
  `navigator.wakeLock` mocked absent.
- Install walkthrough: reached after registration, shows the iOS steps on
  iOS and the Android steps on Android, and redirects to Today when
  `display-mode: standalone` is already true.
