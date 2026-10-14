import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The type scale is declared once, as `--nx-fs-*` role tokens in the stylesheet's
 * `:root` block, and every rule and component reads a token. This pins the
 * scale's values (iOS standard: body 17, secondary 15, nothing below 13) and
 * that nothing sidesteps it with a literal size.
 *
 * Icons are drawn with `font-size` too (`1em` sizing), so their sizes are
 * `--nx-icon-*` tokens: they are not text and sit outside the 13px floor.
 */

const CSS = readFileSync("src/app/world.css", "utf8");

function listFiles(dir: string, extension: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return listFiles(path, extension);
    return path.endsWith(extension) ? [path] : [];
  });
}

/** `--nx-fs-body: 17px;` → `{ body: 17 }`, for the given token family. */
function tokens(family: "fs" | "icon"): Record<string, number> {
  const found: Record<string, number> = {};
  for (const match of CSS.matchAll(
    new RegExp(String.raw`--nx-${family}-([a-z0-9-]+):\s*([0-9.]+)px\s*;`, "g"),
  )) {
    found[match[1]!] = Number(match[2]);
  }
  return found;
}

const fs = tokens("fs");
const icon = tokens("icon");

describe("the type scale tokens", () => {
  it("declares the iOS roles at their sizes", () => {
    expect(fs).toMatchObject({
      body: 17,
      title: 17,
      "row-title": 17,
      input: 17,
      button: 17,
      secondary: 15,
      "box-head": 15,
      "button-sm": 15,
      label: 13,
      caption: 13,
      tab: 13,
      "button-xs": 13,
    });
  });

  it("keeps every text token at 13px or more", () => {
    const below = Object.entries(fs).filter(([, size]) => size < 13);
    expect(below).toEqual([]);
  });

  it("sizes the set numeral for a thumb, 20px or more", () => {
    expect(fs.numeral).toBeGreaterThanOrEqual(20);
  });

  it("keeps text fields at 16px or more so iOS does not zoom on focus", () => {
    expect(fs.input).toBeGreaterThanOrEqual(16);
  });
});

describe("the stylesheet", () => {
  const declarations = [...CSS.matchAll(/font-size:\s*([^;]+);/g)].map((m) =>
    m[1]!.trim(),
  );

  it("sizes every rule from a token, never a literal", () => {
    expect(declarations.length).toBeGreaterThan(100);
    const literal = declarations.filter(
      (value) => !/^var\(--nx-(fs|icon)-[a-z0-9-]+\)$/.test(value),
    );
    expect(literal).toEqual([]);
  });

  it("only reads tokens that are declared", () => {
    const declared = new Set([
      ...Object.keys(fs).map((name) => `--nx-fs-${name}`),
      ...Object.keys(icon).map((name) => `--nx-icon-${name}`),
    ]);
    const missing = declarations
      .map((value) => /var\((--nx-(?:fs|icon)-[a-z0-9-]+)\)/.exec(value)?.[1])
      .filter((name): name is string => name !== undefined && !declared.has(name));
    expect(missing).toEqual([]);
  });
});

describe("components", () => {
  const arbitrarySize = /\btext-\[([0-9.]+)px\]/g;
  const files = listFiles("src", ".tsx");

  it("use no inline text size under 13px", () => {
    const small = files.flatMap((file) =>
      [...readFileSync(file, "utf8").matchAll(arbitrarySize)]
        .filter((match) => Number(match[1]) < 13)
        .map((match) => `${file}: ${match[0]}`),
    );
    expect(small).toEqual([]);
  });

  it("use no inline size between the roles (14px is not a role)", () => {
    const stray = files.flatMap((file) =>
      [...readFileSync(file, "utf8").matchAll(arbitrarySize)]
        .filter((match) => Number(match[1]) === 14)
        .map((match) => `${file}: ${match[0]}`),
    );
    expect(stray).toEqual([]);
  });
});
