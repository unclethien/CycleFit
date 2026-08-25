# 0003 — Pin TypeScript 5.9, not 7.0

Date: 2026-08-24 · Phase 1 · Status: accepted (revisit once Next validates TS 7)

## Decision

`typescript@5.9.3`, although `typescript@7.0.2` is the current `latest`.

## Why

TypeScript 7 (the native-port compiler) became `latest` shortly before this
phase. Next.js 16.3.2 does not declare TypeScript in its peer dependencies, so
there is no published compatibility signal either way, and `next build` runs its
own type check against whatever is installed.

The whole codebase is strict-mode TypeScript with `exactOptionalPropertyTypes`
and `noUncheckedIndexedAccess`; a compiler swap is exactly the kind of change
that produces confusing, unrelated failures during a foundation phase. 5.9 is
the last 5.x, is what the ecosystem currently targets, and costs nothing to move
off later.

## Consequences

- Revisit once Next.js documents TS 7 support. The upgrade should be mechanical
  — nothing in the codebase depends on 5.x-specific behaviour.
