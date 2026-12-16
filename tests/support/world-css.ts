import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** The stylesheet's entry; paths are from the repository root, where tests run. */
const ENTRY = "src/app/world.css";

/** A plain `@import "<relative path>";` line, the only kind the world uses. */
const IMPORT = /^@import\s+"(\.{1,2}\/[^"]+)";[^\n]*$/gm;

/**
 * The world stylesheet as one text, for the tests that match its rules with
 * patterns: the entry file with every file it imports put in place of its
 * `@import` line, in order and recursively, as the bundler inlines them. The
 * entry alone is returned unchanged when it imports nothing.
 */
export function readWorldCss(path: string = ENTRY): string {
  return readFileSync(path, "utf8").replace(IMPORT, (_line, relative: string) =>
    readWorldCss(join(dirname(path), relative)),
  );
}
