import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { migrationGapMessage } from "../../e2e/support/check-migrations.mjs";

type GapInput = {
  applied: number;
  shipped: number;
  databaseName: string;
  migrateUrl: string;
};
const gap: (input: GapInput) => string | null = migrationGapMessage;

describe("e2e migration preflight", () => {
  const migrateUrl = "postgres://cyclefit:cyclefit@localhost:5433/cyclefit_e2e";

  it("names the counts and the fix when the database lags", () => {
    const message = gap({
      applied: 28,
      shipped: 35,
      databaseName: "cyclefit_e2e",
      migrateUrl,
    });
    expect(message).toContain("cyclefit_e2e has 28 of 35 migrations");
    expect(message).toContain(`DATABASE_URL=${migrateUrl} pnpm db:migrate`);
  });

  it("says nothing when the database is level or ahead", () => {
    expect(gap({ applied: 35, shipped: 35, databaseName: "x", migrateUrl })).toBeNull();
    expect(gap({ applied: 36, shipped: 35, databaseName: "x", migrateUrl })).toBeNull();
  });

  it("runs ahead of both standalone servers, since globalSetup runs after them", () => {
    const config = readFileSync("playwright.config.ts", "utf8");
    expect(config).toContain(
      "node e2e/support/check-migrations.mjs && pnpm start:standalone",
    );
    expect(config.match(/command: STANDALONE_COMMAND,/g)).toHaveLength(2);
  });
});
