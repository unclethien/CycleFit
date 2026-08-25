# CycleFit PWA Offline Stack — Verification Research (Aug 2026)

## 1. Service worker tooling for Next.js App Router

**Finding**: next-pwa is dead — GitHub repo archived (read-only) Aug 18 2023, last publish 2022-08-23. Serwist (`@serwist/next`) is the maintained successor, explicitly built to replace next-pwa. Current versions (npm, verified live): `serwist@9.5.12`, `@serwist/next@9.5.12` (published within last month as of Aug 2026). Recommended in Next.js community docs/guides as the App Router PWA path.

**App Router pattern** (from official Serwist docs, serwist.pages.dev/docs/next/getting-started):

- Wrap `next.config` with `withSerwist`.
- SW source at `app/sw.ts` → compiled to `public/sw.js`.
- Manifest injection point defaults to `self.__SW_MANIFEST`.
- Offline fallback via `fallbacks: { entries: [{ url: '/~offline', matcher({request}) { return request.destination === 'document' } }] }` — this is the app-shell/offline-page pattern: a dedicated `/~offline` route served on failed navigation requests.

**Precache pitfall (build ID)**: Serwist docs recommend passing a `revision`/version string (e.g. `git rev-parse HEAD`) into precache config to prevent stale precached responses across deploys, but flag `git rev-parse HEAD` itself as "not the most efficient" — better to hash each extra precached file individually for granular cache-busting. Practical implication for CycleFit: don't rely on Next's own build ID alone; explicit revisioning of the SW/manifest is needed or stale service workers can persist across deploys (classic Workbox-family footgun, same root lineage as Serwist).

**Recommendation**: Use Serwist (`@serwist/next`) — do not use next-pwa (abandoned). Standard app-shell + `/~offline` document fallback pattern is production-ready for App Router.

Sources: https://serwist.pages.dev/docs/next/getting-started , https://github.com/hariadiarief/next-pwa (mirror noting archive), https://blog.logrocket.com/nextjs-16-pwa-offline-support/ , npm registry (`npm view serwist/@serwist/next version`, live-checked).

## 2. IndexedDB wrapper — idb vs Dexie

**Finding** (npm live-checked): `idb@8.0.3` (last publish 2025-05-07), `dexie@4.4.5` (last publish 2026-08-14 — actively maintained, more recent release). idb has far higher weekly downloads (~20M/wk, mostly transitive via Workbox/other tooling) but Dexie has a much richer feature set: typed tables, compound/multi-indexes, transactions, live queries (`dexie-react-hooks`), schema versioning/migrations. idb is a thin promise wrapper only — no query layer, you build everything (indexes, cursors) by hand.

**Recommendation for CycleFit's use case (pending-op queue + snapshot cache)**: **Dexie**. Reasons: (a) needs schema versioning as the op-queue/schema evolves across app updates — Dexie's `.version().stores()` migration model handles this out of the box, idb requires hand-rolled `onupgradeneeded` logic; (b) queue semantics benefit from Dexie's indexed `.where().sortBy()`/bulk ops for pulling pending ops in insertion order; (c) Dexie is actively released (Aug 2026) vs idb's ~15-month-old last release — lower risk of drift from evolving IndexedDB spec/Safari quirks. idb is fine if you want minimal footprint and are comfortable owning migration code; not recommended here given schema will evolve.

**Gotcha**: Dexie's higher-level abstractions add ~25-30KB more than idb; for a small pending-op queue this is a rounding error next to Next.js bundle size, not a real trade-off.

Sources: https://dexie.org/docs/Dexie.js.html , https://rxdb.info/articles/indexeddb/best-indexeddb-wrapper.html , https://www.pkgpulse.com/guides/dexie-vs-localforage-vs-idb-indexeddb-browser-storage-2026 , npm registry (live version/date check).

## 3. TanStack Query v5 offline patterns

**Finding** (live-checked `@tanstack/react-query@5.102.3`, `@tanstack/query-persist-client-core@5.102.3`):

- `persistQueryClient` (stable, non-experimental) persists the whole QueryClient cache (queries + paused mutations) to storage (localStorage/IndexedDB via adapter) and calls `queryClient.resumePausedMutations()` after successful hydration.
- `experimental_createQueryPersister` (still prefixed `experimental_` — confirmed current, not stabilized) is a newer, per-query lazy persister that wraps `queryFn`; it is **query-only** — does not persist mutations. `setQueryData` optimistic updates are NOT persisted by it (lost on refresh before invalidation) unless you manually call `persistQueryByKey()`.
- `onlineManager` lets you plug custom connectivity detection (needed because default relies on `navigator.onLine`/`online`/`offline` events, which are known-flaky, especially on iOS Safari/WKWebView — should verify manually or via a lightweight ping rather than trusting `navigator.onLine` alone).
- **resumePausedMutations gotcha (confirmed via TanStack docs)**: after page reload/hydration, the component that originally called `useMutation` may be unmounted, so calling `resumePausedMutations()` throws "No mutationFn found" unless you register a **default mutation function** via `queryClient.setMutationDefaults(mutationKey, {...})` before resuming. This is a real, well-documented gotcha, not hypothetical.
- No built-in `experimental_createMutationPersister` shipped as of Aug 2026 — only discussed in GitHub issue threads, not released.

**Is hand-rolled IndexedDB op-queue still recommended over persisted mutations for critical data?** **Yes.** Rationale: TanStack's mutation persistence model (a) serializes only mutation _state_, not full closures — functions can't be serialized, forcing the `setMutationDefaults` indirection which is fragile across app updates/key renames; (b) is designed for "a handful of retryable mutations on reload," not a durable multi-day offline queue with idempotency keys, ordering guarantees, and conflict resolution — CycleFit's requirement (log sets with zero connectivity for a full gym session, sync on reopen potentially days later) exceeds what persistQueryClient's mutation cache is built for. A hand-rolled IndexedDB queue (Dexie table of `{opId (uuidv7), type, payload, createdAt, status}`) gives full control over idempotent op IDs, retry/backoff, and ordering — TanStack Query can then be used purely for _read-side_ caching (snapshot cache) layered on top, not as the durability mechanism for writes.

Sources: https://tanstack.com/query/v5/docs/framework/react/plugins/createPersister , https://tanstack.com/query/v5/docs/framework/react/guides/mutations , https://github.com/TanStack/query/discussions/6439 , https://githits.com/blog/tanstack-query-checkout-outbox-case-study/ , npm registry version check.

## 4. iOS installed-PWA reality check (iOS 18/19/26, Aug 2026)

- **7-day eviction**: Confirmed still real for _browser tab_ usage (Safari applies a 7-day cap on script-writable storage per ITP). Home Screen ("Add to Home Screen") standalone apps run in their own storage context and are the documented exemption per WebKit — this is the correct basis for CycleFit's "installed PWA" reliance, NOT a guarantee for anyone using it as a bookmarked Safari tab. No official Apple doc gives a hard numeric guarantee beyond "Home Screen apps don't have this limitation" — treat as best-effort, not contractual.
- **navigator.storage.persist()**: Confirmed only meaningfully honored for Home-Screen-installed web apps in Safari; in a regular Safari tab it's effectively moot since the 7-day ITP cap applies regardless of the persist() call. Call it anyway on install (no downside) but don't gate architecture on its return value — Safari doesn't give a persistent-storage UI prompt like Chrome; behavior is heuristic/undocumented in detail.
- **IndexedDB reliability/quota**: iOS Safari historically had corruption bugs (WebKit bug history, mostly pre-iOS16) — largely resolved by 2026 but IndexedDB in Safari/WKWebView-based PWA still has smaller effective quota than desktop; cited community figures ~500MB-ish ballpark tied to free disk space, not a fixed number — don't hardcode quota assumptions, use `navigator.storage.estimate()` defensively.
- **WebAuthn/passkeys inside installed PWA**: Works. Apple supports WebAuthn/Face ID/Touch ID inside Home-Screen web apps same as Safari tabs; iCloud Keychain passkey sync applies. No installed-PWA-specific restriction found.
- **Wake Lock API**: Supported in Safari 16.4+ generally, BUT there was a specific bug where Wake Lock did NOT work inside installed (standalone) Home Screen PWAs — fixed in **iOS 18.4**. Since CycleFit targets Aug 2026 (iOS 18.4+ baseline reasonable), Wake Lock should work in the installed PWA, but code defensively (feature-detect + don't rely on it as the sole rest-timer-survival mechanism — see item 6) since exact behavior on iOS 26 wasn't independently confirmed in sources found.
- **Web Push**: Supported since iOS 16.4, only for Home-Screen-installed PWAs (not for a mere Safari tab), requires explicit user permission per app, no silent/background push. Fine for rest-timer/workout-reminder notifications but not for silent background data sync.
- **Background Sync API**: Still unsupported on iOS Safari/WebKit as of Aug 2026 — no change found. This directly validates the plan's approach of foreground-triggered sync-on-reopen/reconnect rather than relying on the Background Sync API.

Sources: https://www.magicbell.com/blog/pwa-ios-limitations-safari-support-complete-guide , https://developer.apple.com/forums/thread/710157 , https://x.com/schickling/status/1753417758518173947 (WebKit persist() behavior, corroborated by MDN StorageManager.persist doc: https://developer.mozilla.org/en-US/docs/Web/API/StorageManager/persist) , https://web.dev/blog/screen-wake-lock-supported-in-all-browsers , https://tips.ojapp.app/en/pwa-ios-2026-complete-guide/ , https://passkeys.dev/docs/reference/ios/ , https://developer.apple.com/guide/iphone/sign-in-with-passkeys-in-safari-iph37306ae67/ios .

**Caveat**: several of these (7-day exemption exact scope, Wake Lock iOS 18.4 fix, exact quota numbers) are corroborated by third-party blogs/community reports, not a single canonical Apple/WebKit changelog entry found in this pass — treat as high-confidence but not 100% Apple-primary-sourced. Recommend a quick runtime smoke test on target iOS version before relying on Wake Lock behavior in production.

## 5. UUIDv7 generation in JS/TS (2026)

**Finding**: `crypto.randomUUID()` (native, Web Crypto) generates v4 only — no native browser API for v7 as of Aug 2026. `uuid` npm package (v9+, confirmed current major `14.0.2` live) added `uuidv7()` export. Dedicated `uuidv7` package (`1.2.1`, live-checked) is a minimal, spec-focused (RFC 9562) implementation. Node.js added native `crypto.randomUUIDv7()` in Node 26.1 (server-side only, irrelevant to browser PWA runtime).

**Recommendation**: Use `uuid` package's `uuidv7()` (since CycleFit likely already needs `uuid` for other purposes, or use the standalone lean `uuidv7` package if minimizing bundle size) for client-generated operation IDs. **Why v7 over v4 for op IDs**: v7 embeds a millisecond timestamp prefix, making IDs lexicographically sortable by creation time — critical for a queue where you need natural creation-order without a separate sequence counter, and useful as IndexedDB/Dexie index key for cheap ordered range-scans of pending ops. v4 gives no ordering, forcing a separate `createdAt` sort key/index.

**Gotcha**: v7 timestamp component reveals creation time (minor privacy consideration, irrelevant for local op-queue IDs); not cryptographically as random as v4 in the time portion (does not matter for non-secret IDs).

Sources: https://www.npmjs.com/package/uuidv7 , https://www.devstoolsbox.dev/tools/blog/javascript-uuid-guide/ , https://uuidv7.org/ , npm registry live version checks for `uuid` and `uuidv7`.

## 6. Timestamp-based timers surviving screen lock (iOS installed PWA)

**Finding**: `setInterval` is throttled/paused when the page is hidden or backgrounded (Page Visibility `hidden`), and on iOS specifically, timers can be fully suspended (not just throttled) when the device locks/screen turns off inside a WKWebView-based standalone PWA — confirmed pattern across multiple sources; exact iOS behavior (full stop vs 1-min throttle) has device/version variance and isn't fully spec-guaranteed.

**Recommendation (standard, verified pattern)**: Never trust elapsed wall-clock time from interval tick-counting. Use the **timestamp-recompute pattern**: store `startTime = Date.now()` (or `performance.timeOrigin + performance.now()`) when timer starts; on every tick AND on `visibilitychange`/`pageshow`/`focus` events, recompute `remaining = duration - (Date.now() - startTime)` rather than decrementing a counter. This is resilient regardless of how many ticks were actually throttled/dropped while backgrounded, because on foreground-return you recompute from absolute timestamps, not accumulated tick count.

**Wake Lock caveat**: Screen Wake Lock (item 4) keeps the _screen_ on (preventing lock in the first place) but is unrelated to timer throttling correctness — even with Wake Lock active, still use the timestamp-recompute pattern as the source of truth (Wake Lock is a UX nicety to avoid the lock screen at all during an active rest timer; timestamp math is the correctness guarantee for when the lock happens anyway, e.g., wake lock release on app backgrounding, other app switch, etc.).

**Gotcha**: run the interval only for UI redraw ticks (e.g., every 250ms-1s) purely for display; the countdown source of truth must always be the recomputed value, not the tick count. Also add a `visibilitychange` listener explicitly (not just relying on interval resume) since re-foregrounding an iOS PWA can restore JS execution before/without a reliable interval fire.

Sources: https://firt.dev/understanding-js-background/ , https://medium.com/@adithyaviswam/overcoming-browser-throttling-of-setinterval-executions-45387853a826 , https://dev.to/wes_goulet/detect-if-a-pwa-is-visible-with-the-page-visibility-api-1k3a , https://developer.apple.com/forums/thread/757606 .

## Unresolved questions

- No single Apple-primary source found stating the exact numeric eviction exemption guarantee for Home Screen PWAs (only WebKit blog inference + community corroboration) — worth a targeted runtime test rather than trusting docs alone.
- Exact iOS 26 (2026) behavior for Wake Lock/timer suspension not independently found beyond iOS 18.4 fix reports; recommend smoke-testing on current target OS before finalizing rest-timer design.
- Whether `@tanstack/query-persist-client-core`'s IndexedDB-adapter examples are compatible with a Dexie-backed store out of the box, or need a custom `AsyncStorage`-shaped adapter, wasn't directly verified — trivial to confirm during implementation.

Status: DONE
Summary: Serwist is the confirmed maintained Next.js App Router SW tool (next-pwa dead since 2023); Dexie recommended over idb for the op-queue; TanStack's mutation persistence is confirmed insufficient for critical offline writes (hand-rolled Dexie/IndexedDB op-queue with uuidv7 op IDs still the right call); iOS installed-PWA storage/Wake Lock/WebAuthn/Push behaviors verified with sources, background sync still unsupported confirming the reconnect-triggered sync design; timestamp-recompute + visibilitychange is the correct rest-timer pattern.
