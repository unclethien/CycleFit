/**
 * Test stub for the `server-only` package (aliased in vitest.config.ts).
 *
 * The real package's client build throws on import, which is exactly what
 * should happen if a server module leaks into a client bundle — but under
 * Vitest it makes every server module untestable. This empty module restores
 * that; `next build` still enforces the real boundary.
 */
export {};
