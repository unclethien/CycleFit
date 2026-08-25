# 2026-08-24 — Phase 1 (M0 Foundation) shipped

Greenfield → deployable, installable, passkey-authenticated app in one session.
`pnpm verify` green; 27 unit / 18 integration / 15 e2e tests; compose stack
healthy with verified persistence, backup, and restore.

## What actually cost the time

Not the code. The code was mostly transcription from unusually good docs. The
time went into integration surfaces where the plan's assumptions met reality.

**Next 16 defaults to Turbopack, and `@serwist/next` injects a webpack config.**
Turbopack refuses to run alongside one, so the documented PWA approach simply
did not build. This was not in the research report. Three ways out: force
webpack for the whole app, adopt the experimental `@serwist/turbopack`, or use
Serwist's configurator mode — a separate `serwist build` step after `next build`.
Took configurator mode. Offline is the product thesis; it is the wrong place to
carry an experimental integration, and the wrong reason to opt the whole app out
of its default bundler.

**The ESLint risk the research flagged was real, and worse than described.**
Two layers, not one: `FlatCompat` crashes on ESLint 10, and fixing that properly
(eslint-config-next 16 ships native flat configs — the compat layer was never
needed) surfaces a second break inside `eslint-plugin-react@7.37.5`, which is
the newest published version. No upgrade exists. Fell back to ESLint 9 exactly
as the phase's risk section said to. Satisfying to have the plan's contingency
be the right answer.

**Nothing about the container was free.** Corepack downloading pnpm at runtime
into a non-writable home; pnpm 11 trying to `pnpm install` before running any
script (and reading that setting from `pnpm-workspace.yaml`, not `.npmrc`);
`drizzle-orm` needing a *whole-package* trace include because a partial copy
loses the `exports` map. Every one of these was found by running the thing, not
by reading it. The Dockerfile would have looked correct in review and failed on
first deploy.

## Two bugs worth remembering

**Empty-string env vars.** compose writes `${VAR:-}` as `""`, and Zod's
`.optional()` only accepts `undefined`. So the first real compose boot died with
`AI_GATEWAY_BASE_URL must be an absolute URL` — with `ENABLE_AI=false`. The
fail-fast design worked perfectly and told the truth about a lie the config was
telling it. Fixed at the source (drop empty values), with a regression test,
because this will recur for every optional variable added later.

**A vacuous test, caught by accident.** Review found a real hole: `isFirstUser`
was computed in the route handler and trusted inside the registration
transaction, so two registrations racing during the setup window on a public
origin could both self-grant admin with no invite. Fixed with
`pg_advisory_xact_lock` inside the transaction. Then — almost as an
afterthought — I removed the lock to check the new test would fail.

It passed. The three transactions happened to serialise on this machine, so the
test proved nothing. Added a deliberate pause to hold the read-then-write window
open; now it produces 3 admins without the lock and 1 with it.

That is the part I want to keep: a green test is not evidence until you have
watched it go red for the right reason. I nearly shipped a security fix whose
only proof was a test that would have passed without the fix.

## Judgement calls

- **Did not cut credential-management UI.** The phase pre-authorised cutting it
  on overrun; the overrun did not happen, so the full scope shipped.
- **TypeScript 5.9, not 7.0.** TS 7 is `latest` and unvalidated against Next 16.
  A compiler swap during a foundation phase buys confusing failures.
- **Documented an honest gap** rather than papering it: the break-glass recovery
  path cannot re-attach a passkey to an existing *populated* account without the
  post-MVP admin-reset UI. Restore-from-backup is the answer until then. Better
  written down than discovered during an actual lockout.

## Open

One success criterion is deliberately unchecked: **Face ID on a real iPhone**.
The Playwright CDP virtual authenticator covers the full ceremony, but it is not
an iPhone, and claiming otherwise would be a lie in a checklist that matters.
Same for TrueNAS itself — the compose stack is verified on Docker 29.4, not on
SCALE. Both need the real hardware.

Next: Phase 2 (Excel import → Exercise Knowledge Base). pgvector 0.8.6 is
already installed and registered, so the embedding-dimension probe is unblocked.
