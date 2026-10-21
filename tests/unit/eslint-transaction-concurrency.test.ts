import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

/**
 * The lint rule that keeps queries on one transaction from running together.
 *
 * A transaction holds a single connection. node-postgres 8 quietly queues a
 * second concurrent query on it; node-postgres 9 throws. Nothing else fails
 * while the pool is on 8, so the rule is pinned here by the forms it must catch
 * and the look-alikes it must leave alone (property names, and the parameter of
 * a callback that opens its own transaction).
 */

const RULE_MESSAGE = "A transaction has one connection";
const eslint = new ESLint({ cwd: fileURLToPath(new URL("../..", import.meta.url)) });

async function flagged(
  code: string,
  filePath = "src/server/services/probe.ts",
): Promise<boolean> {
  const [result] = await eslint.lintText(code, { filePath });
  return (result?.messages ?? []).some((message) =>
    message.message.startsWith(RULE_MESSAGE),
  );
}

describe("transaction concurrency lint rule", () => {
  it.each([
    [
      "Promise.all over two queries on tx",
      "async function f(tx: T) { return Promise.all([tx.select(), tx.select()]); }",
    ],
    [
      "Promise.all over a helper given tx",
      "async function f(tx: T) { return Promise.all([read(1, tx), read(2, tx)]); }",
    ],
    [
      "Promise.all with tx nested in a ternary",
      "async function f(tx: T, ok: boolean) { return Promise.all([ok ? tx.select() : Promise.resolve([]), read(tx)]); }",
    ],
    [
      "Promise.all over a mapped fan-out on tx",
      "async function f(tx: T, ids: string[]) { return Promise.all(ids.map((id) => read(id, tx))); }",
    ],
    [
      "Promise.allSettled on tx",
      "async function f(tx: T) { return Promise.allSettled([tx.select()]); }",
    ],
    [
      "Promise.all over a runner parameter",
      "async function f(runner: T) { return Promise.all([runner.select(), runner.select()]); }",
    ],
  ])("flags %s", async (_label, code) => {
    await expect(flagged(code)).resolves.toBe(true);
  });

  it.each([
    [
      "Promise.all with the outer tx used in a mapped callback and beside it",
      "async function f(tx: T, ids: string[]) { return Promise.all([read(tx), ...ids.map((id) => tx.select(id))]); }",
    ],
  ])("flags %s", async (_label, code) => {
    await expect(flagged(code)).resolves.toBe(true);
  });

  it.each([
    [
      "property names that look like handles",
      "async function f(o: O, x: X) { return Promise.all([o.runner(), o.executor(), x.tx]); }",
    ],
    [
      "a transaction opened by each mapped callback",
      "async function f(db: D, ids: string[]) { return Promise.all(ids.map((id) => db.transaction(async (tx) => { const a = await tx.select(id); return [a, await tx.select(id)]; }))); }",
    ],
    [
      "a transaction opened inside an array element",
      "async function f(db: D) { return Promise.all([db.transaction(async (tx) => tx.select()), db.select()]); }",
    ],
    [
      "Promise.all over pool queries",
      "async function f() { return Promise.all([db.select(), db.select()]); }",
    ],
    [
      "sequential awaits on tx",
      "async function f(tx: T) { const a = await tx.select(); const b = await tx.select(); return [a, b]; }",
    ],
  ])("leaves %s alone", async (_label, code) => {
    await expect(flagged(code)).resolves.toBe(false);
  });
});
