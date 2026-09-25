import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

/**
 * The lint rule that keeps the transport's test-only entry point out of the app.
 *
 * Nothing else fails when one of its selectors is dropped — every other test
 * and `eslint .` stay green — so each selector is pinned here by a form only
 * it catches.
 */

const RULE_MESSAGE = "createTestOnlyPublicHttp is for tests only";
const eslint = new ESLint({ cwd: fileURLToPath(new URL("../..", import.meta.url)) });

async function flagged(
  code: string,
  filePath = "src/server/probe.ts",
): Promise<boolean> {
  const [result] = await eslint.lintText(code, { filePath });
  return (result?.messages ?? []).some((message) =>
    message.message.startsWith(RULE_MESSAGE),
  );
}

describe("test-only transport lint rule", () => {
  it.each([
    [
      "a named import",
      'import { createTestOnlyPublicHttp } from "@/server/media/public-http";',
    ],
    [
      "a computed string key",
      'import * as ns from "@/server/media/public-http";\nns["createTestOnlyPublicHttp"];',
    ],
    [
      "a template key",
      'import * as ns from "@/server/media/public-http";\nns[`createTestOnlyPublicHttp`];',
    ],
    ["export * of the module", 'export * from "@/server/media/public-http";'],
    ["export * with a .js suffix", 'export * from "./public-http.js";'],
  ])("flags %s in app code", async (_label, code) => {
    await expect(flagged(code)).resolves.toBe(true);
  });

  it("lets app code use the production transport", async () => {
    await expect(
      flagged(
        'import { requestPublicHttp } from "@/server/media/public-http";\nvoid requestPublicHttp;',
      ),
    ).resolves.toBe(false);
  });

  it("leaves tests free to use the test-only entry point", async () => {
    await expect(
      flagged(
        'import { createTestOnlyPublicHttp } from "@/server/media/public-http";\nvoid createTestOnlyPublicHttp;',
        "tests/unit/probe.test.ts",
      ),
    ).resolves.toBe(false);
  });
});
