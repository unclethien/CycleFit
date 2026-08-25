# 0002 — Build the service worker in Serwist configurator mode

Date: 2026-08-24 · Phase 1 · Status: accepted

## Decision

Build `public/sw.js` with a separate `serwist build` step driven by
`serwist.config.js`, rather than wrapping `next.config.ts` in `@serwist/next`'s
`withSerwist`.

`package.json`: `"build": "next build && serwist build"`.

## Why

Next.js 16 builds with Turbopack by default. `withSerwist` injects a **webpack**
config, and Turbopack refuses to run alongside one:

```
ERROR: This build is using Turbopack, with a `webpack` config and no `turbopack` config.
```

Three options existed:

| Option                 | Verdict                                                                                                                                                                                           |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `next build --webpack` | Works, but opts the whole app out of the default (and future) bundler to accommodate one build step.                                                                                              |
| `@serwist/turbopack`   | Explicitly experimental, and changes the SW URL and app wiring (`SerwistProvider`, a route handler). The offline guarantee is the product thesis — not the place for an experimental integration. |
| **Configurator mode**  | Bundler-agnostic by design, ships in the installed `@serwist/next@9.5.12` (`./config` export), and runs _after_ prerendering. Chosen.                                                             |

Configurator mode also removes the original webpack-lifecycle limitation: because
it runs after `next build`, it can see prerendered routes.

## Consequences

- `@serwist/cli` is a devDependency; `serwist build` is part of `pnpm build`.
- Serwist no longer injects service-worker registration into the bundle, so the
  app registers `/sw.js` itself
  (`src/features/pwa/service-worker-registrar.tsx`). This is more explicit and
  is not a workaround.
- `precachePrerendered` is `false` and `/today` + `/~offline` are listed
  explicitly with the deploy's git SHA as their revision, because PWA.md §2
  requires the top-level shell to be invalidated per deploy rather than by
  content hashing alone.
