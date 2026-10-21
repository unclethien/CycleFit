import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

/**
 * What the layout asks the device for, and the two rules the stylesheet keeps
 * for it. The layout's own imports are the font loader and client providers,
 * which have nothing to say here, so they are stubbed.
 */
vi.mock("next/font/google", () => ({
  Mona_Sans: () => ({ variable: "font-mona-sans" }),
}));
vi.mock("@/features/pwa/service-worker-registrar", () => ({
  ServiceWorkerRegistrar: () => null,
}));
vi.mock("@/features/ui/prepaint", () => ({ Prepaint: () => null }));
vi.mock("@/app/providers", () => ({ Providers: () => null }));
vi.mock("@/app/globals.css", () => ({}));

// Comments go first: a rule's comment would otherwise read as part of its
// selector, and one that mentions "input" would pass for a field.
const CSS = readFileSync("src/app/world.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** The declarations of the first rule whose selector is exactly `selector`. */
function declarations(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(CSS);
  if (match === null) throw new Error(`No rule for ${selector}`);
  return match[1]!;
}

describe("the viewport", () => {
  it("lets people pinch-zoom", async () => {
    const { viewport } = await import("@/app/layout");
    expect(viewport).not.toHaveProperty("maximumScale");
    expect(viewport).not.toHaveProperty("userScalable");
    expect(viewport).toMatchObject({ width: "device-width", initialScale: 1 });
  });
});

describe("text fields on a phone", () => {
  /** Every size a rule on a text-entry control resolves to, in px. */
  function fieldSizes(): { selector: string; px: number }[] {
    const tokens = new Map(
      [...CSS.matchAll(/(--nx-fs-[a-z0-9-]+):\s*([0-9.]+)px\s*;/g)].map((match) => [
        match[1]!,
        Number(match[2]),
      ]),
    );
    const sizes: { selector: string; px: number }[] = [];
    for (const rule of CSS.matchAll(/([^{}]+)\{([^{}]*font-size:[^{}]*)\}/g)) {
      const selector = rule[1]!.trim().replace(/\s+/g, " ");
      const isField = selector
        .split(",")
        .some((part) =>
          /(?:^|[\s>])(?:input|textarea|select)\b|\.nx-(?:input|set-input)\b/.test(
            part,
          ),
        );
      if (!isField) continue;
      const token = /font-size:\s*var\((--nx-fs-[a-z0-9-]+)\)/.exec(rule[2]!)?.[1];
      sizes.push({ selector, px: token === undefined ? 0 : (tokens.get(token) ?? 0) });
    }
    return sizes;
  }

  it("never sets a text-entry control under 16px, which makes iOS zoom on focus", () => {
    const sizes = fieldSizes();
    expect(sizes.length).toBeGreaterThanOrEqual(4);
    expect(sizes.filter(({ px }) => px < 16)).toEqual([]);
  });
});

describe("the light theme under the iOS status bar", () => {
  it("draws a dark cap over the top safe-area inset, because the bar's text is white", () => {
    const cap = declarations(':root[data-theme="light"] body::before');
    expect(cap).toMatch(/position:\s*fixed/);
    expect(cap).toMatch(/height:\s*var\(--sat\)/);
    expect(cap).toMatch(/pointer-events:\s*none/);
    expect(cap).toMatch(/background:\s*var\(--nx-statusbar\)/);
  });

  it("keeps the dark theme as it was", () => {
    expect(CSS).not.toMatch(/data-theme="dark"\]\s*body::before/);
    expect(CSS).toMatch(/--nx-statusbar:\s*#[0-9a-f]{6}/i);
  });
});
