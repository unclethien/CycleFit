import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import nextConfig from "../../next.config";

import {
  createMigrationCheck,
  MIGRATION_CHECK_TTL_MS,
  readMigrationJournal,
  shippedMigrationCount,
} from "@/server/db/migration-readiness";

/**
 * Whether the database carries every migration the image ships.
 *
 * Counted rather than compared by content: one row per applied migration
 * against one journal entry per shipped one. The direction matters, so both are
 * pinned: pending migrations are unhealthy, extra ones (an older image on a
 * newer database, as after a rollback) are not.
 */

function journalOf(count: number): string {
  return JSON.stringify({
    version: "7",
    dialect: "postgresql",
    entries: Array.from({ length: count }, (_, idx) => ({ idx, tag: `000${idx}_x` })),
  });
}

function setup(options: { shipped?: number | string; applied?: number } = {}) {
  let clock = 1_000;
  const countApplied = vi.fn(async () => options.applied ?? 0);
  const warn = vi.fn();
  const check = createMigrationCheck({
    readJournal: () =>
      typeof options.shipped === "string"
        ? options.shipped
        : journalOf(options.shipped ?? 0),
    countApplied,
    now: () => clock,
    warn,
  });

  return {
    check,
    countApplied,
    warn,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe("shippedMigrationCount", () => {
  it("counts the journal's entries", () => {
    expect(shippedMigrationCount(() => journalOf(7))).toBe(7);
    expect(shippedMigrationCount(() => journalOf(0))).toBe(0);
  });

  it.each([
    ["text that is not json", "not json"],
    ["json without entries", "{}"],
    ["entries that are not a list", '{"entries": 3}'],
  ])("is null for %s", (_label, text) => {
    expect(shippedMigrationCount(() => text)).toBeNull();
  });

  it("is null for a file that cannot be read", () => {
    expect(
      shippedMigrationCount(() => {
        throw new Error("ENOENT");
      }),
    ).toBeNull();
  });

  it("reads the journal the repository ships, which is not empty", () => {
    // The check is only as good as the file it reads; this is the file the
    // migrator and the image both use.
    expect(shippedMigrationCount(readMigrationJournal)).toBeGreaterThan(0);
  });
});

describe("the migration check", () => {
  it("is current when the database has every shipped migration", async () => {
    const { check } = setup({ shipped: 5, applied: 5 });

    await expect(check()).resolves.toBe(true);
  });

  it("is not current while a shipped migration is pending", async () => {
    const { check } = setup({ shipped: 5, applied: 4 });

    await expect(check()).resolves.toBe(false);
  });

  it("is not current on a database that was never migrated", async () => {
    const { check } = setup({ shipped: 5, applied: 0 });

    await expect(check()).resolves.toBe(false);
  });

  it("stays current when the database is ahead, as after a rollback", async () => {
    const { check } = setup({ shipped: 5, applied: 8 });

    await expect(check()).resolves.toBe(true);
  });

  it("lets a failed query through to the caller", async () => {
    const check = createMigrationCheck({
      readJournal: () => journalOf(3),
      countApplied: () => Promise.reject(new Error('relation "drizzle" is missing')),
    });

    await expect(check()).rejects.toThrow("missing");
  });

  it("asks the database once while a passing answer stands", async () => {
    const { check, countApplied, advance } = setup({ shipped: 5, applied: 5 });

    await check();
    advance(MIGRATION_CHECK_TTL_MS - 1);
    await check();
    expect(countApplied).toHaveBeenCalledTimes(1);

    advance(1);
    await check();
    expect(countApplied).toHaveBeenCalledTimes(2);
  });

  it("asks again every time while a migration is pending", async () => {
    const { check, countApplied } = setup({ shipped: 5, applied: 4 });

    await check();
    await check();
    await check();

    expect(countApplied).toHaveBeenCalledTimes(3);
  });

  it("notices the migration that lands after a refusal", async () => {
    let applied = 4;
    const check = createMigrationCheck({
      readJournal: () => journalOf(5),
      countApplied: async () => applied,
    });

    await expect(check()).resolves.toBe(false);
    applied = 5;
    await expect(check()).resolves.toBe(true);
  });

  it("stands down, once and out loud, when the journal cannot be read", async () => {
    const { check, countApplied, warn } = setup({ shipped: "not json", applied: 0 });

    await expect(check()).resolves.toBe(true);
    await expect(check()).resolves.toBe(true);

    expect(countApplied).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("reads the journal once", async () => {
    const readJournal = vi.fn(() => journalOf(2));
    const check = createMigrationCheck({ readJournal, countApplied: async () => 2 });

    await check();
    await check();

    expect(readJournal).toHaveBeenCalledTimes(1);
  });
});

describe("the journal in the runtime image", () => {
  it("is copied with the migrations the health route's trace includes", () => {
    // The route reads it at run time, where only traced files exist.
    expect(nextConfig.outputFileTracingIncludes?.["/api/health"]).toContain(
      "./drizzle/**/*",
    );
    expect(readFileSync("Dockerfile", "utf8")).toMatch(
      /^COPY .*\/app\/drizzle \.\/drizzle$/m,
    );
  });
});
