import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Where the coach bubble floats is a promise only a browser can draw, so the
 * rule that keeps it is read as text: jsdom has no layout.
 */

const CSS = readFileSync("src/app/world.css", "utf8");

function declarations(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(CSS);
  if (match === null) throw new Error(`No rule for ${selector}`);
  return match[1]!;
}

describe("the coach bubble", () => {
  it("rides above a dock on the bar, by the height the dock publishes", () => {
    const bottom = /bottom:\s*calc\(([^;]*)\);/.exec(declarations("#coach-bubble"));
    expect(bottom).not.toBeNull();
    expect(bottom![1]).toContain("var(--bottom-nav-height)");
    // With no dock the property is unset and the bubble keeps its place.
    expect(bottom![1]).toContain("var(--nx-dock-clearance, 0px)");
  });

  it("asks a page with the bubble on it to scroll clear of it", () => {
    expect(declarations("html:has(#coach-bubble:not([hidden]))")).toMatch(
      /--nx-bubble-clearance:\s*84px/,
    );
  });

  it("is cleared once, by the page column: the shell pads nothing more for it", () => {
    expect(declarations(".nx-page")).toContain("var(--nx-bubble-clearance)");
    expect(CSS).not.toMatch(/#coach-bubble[^{}]*\.app-shell\s*\{/);
  });
});
