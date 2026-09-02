import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const ENV_PREFIX = "node --env-file-if-exists=.env --env-file-if-exists=.env.local ";

describe("host-side Node command environment", () => {
  it("loads the documented env files before every database-backed command", () => {
    const packageJson = JSON.parse(readFileSync("package.json", "utf8")) as {
      scripts: Record<string, string>;
    };

    for (const name of [
      "db:migrate",
      "db:seed",
      "import:exercises",
      "backfill:embeddings",
      "sweep:ledger",
    ]) {
      expect(packageJson.scripts[name], name).toMatch(
        new RegExp(`^${ENV_PREFIX.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`),
      );
    }
  });
});
