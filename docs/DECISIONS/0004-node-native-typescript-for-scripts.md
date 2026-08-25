# 0004 — Run operational scripts with Node's native TypeScript

Date: 2026-08-24 · Phase 1 · Status: accepted

## Decision

`pnpm db:migrate` and `pnpm db:seed` run as `node scripts/<name>.ts`, using
Node 24's built-in type stripping. No `tsx` in the runtime path.

## Why

Migrations run inside the deployed image
(`docker compose run --rm web pnpm db:migrate`, never on boot). The runtime
image ships Next's traced standalone output rather than a full `node_modules`,
so `tsx` is not present — and copying it in from a pnpm store full of symlinks
is fragile in exactly the way a disaster-recovery path should not be.

Node 24 executes `.ts` files directly. The scripts use only type annotations,
which is all type stripping supports, so no build step is involved at all.

## Consequences

- The runtime image needs `drizzle-orm` resolvable for the migrator. Nothing in
  the request path imports it, so `outputFileTracingIncludes` in
  `next.config.ts` pulls in the whole package plus `drizzle/`. It must be the
  whole package: a partial copy loses the `exports` map and Node fails the
  subpath import with `ERR_UNSUPPORTED_DIR_IMPORT`.
- Verified by running `pnpm db:migrate` inside the built image against a real
  Postgres, not by inspection.
- Scripts must stay type-annotation-only — no enums, no namespaces, no
  parameter properties.

## Related

The image also needs `verifyDepsBeforeRun: false` in a `/app/pnpm-workspace.yaml`
(pnpm 11 reads that setting there, not from `.npmrc`). Otherwise pnpm sees a
`node_modules` that does not match the lockfile and tries to `pnpm install`
before running the script — which fails, and which an image should never do at
deploy time anyway.
