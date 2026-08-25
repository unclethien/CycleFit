import nextCoreWebVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";
import prettierConfig from "eslint-config-prettier";

/**
 * ESLint 9 flat config.
 *
 * Pinned to ESLint 9, not the current 10.x, and both halves of that were
 * verified by hand on 2026-08-24 (the stack research flagged this as a risk to
 * smoke-test; it is real):
 *
 *   1. `FlatCompat`/`compat.extends()` crashes on ESLint 10 with "Converting
 *      circular structure to JSON". Fixed by the imports below —
 *      eslint-config-next 16 ships native flat-config arrays, so the eslintrc
 *      compatibility layer is not needed at all. Do not reintroduce it.
 *   2. ESLint 10 then fails inside eslint-plugin-react 7.37.5
 *      (`contextOrFilename.getFilename is not a function`). 7.37.5 is the
 *      newest published version, so there is no upgrade that fixes it — the
 *      only working combination today is ESLint 9.
 *
 * Revisit when eslint-plugin-react ships ESLint 10 support.
 */
const config = [
  {
    ignores: [
      "node_modules/**",
      ".next/**",
      "out/**",
      "coverage/**",
      "playwright-report/**",
      "test-results/**",
      "public/sw.js",
      "drizzle/**",
      "next-env.d.ts",
    ],
  },
  ...nextCoreWebVitals,
  ...nextTypescript,
  {
    rules: {
      // ARCHITECTURE.md: strict TS, no `any`. Untrusted boundaries use
      // `unknown` + Zod instead.
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/consistent-type-imports": [
        "error",
        { prefer: "type-imports", fixStyle: "inline-type-imports" },
      ],
    },
  },
  prettierConfig,
];

export default config;
