# 0001 — Pin ESLint 9, not 10

Date: 2026-08-24 · Phase 1 · Status: accepted (revisit when upstream fixes land)

## Decision

`eslint@9.39.5`, not the current `eslint@10.9.1`.

## Why

The stack research flagged ESLint 10 + `eslint-config-next` compatibility as a
risk to smoke-test before pinning. It is a real break, and it has two layers —
both hit by hand during Phase 1:

1. `FlatCompat` / `compat.extends("next/core-web-vitals")` crashes on ESLint 10:
   `TypeError: Converting circular structure to JSON`.
2. Fixing that by importing `eslint-config-next`'s native flat-config exports
   (which v16 ships, so the compatibility layer is unnecessary anyway) gets
   further and then fails inside `eslint-plugin-react@7.37.5`:
   `TypeError: contextOrFilename.getFilename is not a function`.

`7.37.5` is the newest published `eslint-plugin-react`, so no version fixes (2).
ESLint 9 is the only working combination today. `eslint-config-next@16.3.2`
declares `eslint: >=9.0.0`, so 9 is fully supported.

## Consequences

- `eslint.config.mjs` is flat config either way — ESLint 9 supports it natively,
  so nothing about the config style is a workaround.
- The native `eslint-config-next` imports are kept and should NOT be reverted to
  `FlatCompat`: they are the fix for (1) and are correct independent of the
  ESLint major.
- Revisit when `eslint-plugin-react` ships ESLint 10 support.
