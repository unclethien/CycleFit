import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The type scale is declared once, as `--nx-fs-*` role tokens in the stylesheet's
 * `:root` block, and every rule and component reads a token. This pins the
 * scale's default values (iOS standard: body 17, secondary 15, nothing below
 * 13), that each one follows the system text size from exactly that default,
 * and that nothing sidesteps it with a literal size.
 *
 * Icons are drawn with `font-size` too (`1em` sizing), so their sizes are
 * `--nx-icon-*` tokens: they are not text, sit outside the 13px floor and stay
 * in px.
 */

const CSS = readFileSync("src/app/world.css", "utf8");

function listFiles(dir: string, extension: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return listFiles(path, extension);
    return path.endsWith(extension) ? [path] : [];
  });
}

/** `--nx-icon-md: 18px;` → `{ md: 18 }`, for the given token family. */
function tokens(family: "fs" | "icon"): Record<string, number> {
  const found: Record<string, number> = {};
  for (const match of CSS.matchAll(
    new RegExp(String.raw`--nx-${family}-([a-z0-9-]+):\s*([0-9.]+)px\s*;`, "g"),
  )) {
    found[match[1]!] = Number(match[2]);
  }
  return found;
}

/** A token's value on one line, with no space inside its brackets. */
function flat(value: string): string {
  return value.replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")").trim();
}

/**
 * The size that follows the system text size: its default px over the root's
 * default size, in rem, multiplied first so it lands on a whole px, and capped
 * at that default times `--nx-type-cap`.
 */
const SCALED =
  /^min\(calc\(1rem \* ([0-9.]+) \/ var\(--nx-type-base\)\), calc\(([0-9.]+)px \* var\(--nx-type-cap\)\)\)$/;

/** Every `--nx-fs-*` token as written, flattened. */
const written = new Map(
  [...CSS.matchAll(/--nx-fs-([a-z0-9-]+):\s*([^;]+);/g)].map((match) => [
    match[1]!,
    flat(match[2]!),
  ]),
);

/**
 * `{ body: 17 }`: what each token computes to at the default text size, and
 * whether a text field's floor of 16px holds it. NaN when a token is not in
 * the scaled form.
 */
function scale(): Record<string, { px: number; floor: boolean }> {
  const found: Record<string, { px: number; floor: boolean }> = {};
  for (const [name, value] of written) {
    const floored = /^max\(16px, (.+)\)$/.exec(value);
    const match = SCALED.exec(floored?.[1] ?? value);
    const px = match !== null && match[1] === match[2] ? Number(match[1]) : NaN;
    found[name] = { px, floor: floored !== null };
  }
  return found;
}

const sized = scale();
const fs = Object.fromEntries(
  Object.entries(sized).map(([name, { px }]) => [name, px]),
) as Record<string, number>;
const icon = tokens("icon");

describe("the type scale tokens", () => {
  it("declares the iOS roles at their default sizes", () => {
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
    expect(sized.input?.floor).toBe(true);
  });
});

describe("following the system text size", () => {
  const plain = CSS.replace(/\/\*[\s\S]*?\*\//g, "");

  it("writes every text size as its default over the root's, in rem, with a cap", () => {
    expect(written.size).toBeGreaterThanOrEqual(20);
    const unscaled = Object.entries(fs)
      .filter(([, px]) => Number.isNaN(px))
      .map(([name]) => `--nx-fs-${name}: ${written.get(name) ?? ""}`);
    expect(unscaled).toEqual([]);
  });

  it("divides by a 16px root and caps growth at 135%", () => {
    expect(plain).toMatch(/:root\s*\{[^}]*--nx-type-base:\s*16;/);
    expect(plain).toMatch(/--nx-type-cap:\s*1\.35;/);
  });

  it("leaves the root's size to the system: no pin and no clamp", () => {
    const rootSizes = [
      ...plain.matchAll(/(?:^|[}\s])(html|:root)\s*\{([^{}]*)\}/g),
    ].filter((rule) => /font-size\s*:/.test(rule[2]!));
    expect(rootSizes.map((rule) => rule[0].trim())).toEqual([]);
  });

  it("takes Dynamic Type on iPhone and iPad only, at a base of 17", () => {
    const gate =
      /@supports \(font: -apple-system-body\) and \(-webkit-touch-callout: none\)\s*\{\s*:root\s*\{([^{}]*)\}\s*\}/.exec(
        plain,
      );
    expect(gate).not.toBeNull();
    const block = gate![1]!;
    expect(block).toMatch(/font:\s*-apple-system-body;/);
    // The keyword sets a family and a line height too; both go straight back.
    expect(block).toMatch(
      /font:\s*-apple-system-body;\s*font-family:[^;]+;\s*line-height:/,
    );
    expect(block).toMatch(/--nx-type-base:\s*17;/);
    // Nowhere else: an ungated keyword would reach desktop Safari at 13px.
    expect(plain.match(/-apple-system-body/g)).toHaveLength(2);
  });

  it("keeps everything that is not text in px: rem appears only in the type scale", () => {
    const rems = plain.match(/[0-9.]rem\b/g) ?? [];
    const inScale =
      plain.match(/calc\(1rem \* [0-9.]+ \/ var\(--nx-type-base\)\)/g) ?? [];
    expect(inScale).toHaveLength(written.size);
    expect(rems).toHaveLength(inScale.length);
  });

  it("steps Tailwind's spacing in px", () => {
    expect(plain).toMatch(/@theme\s*\{[^}]*--spacing:\s*4px;/);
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
