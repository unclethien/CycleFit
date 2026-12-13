import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * A layout promise of Today's graph that only a browser can draw, pinned as
 * the rule that keeps it. jsdom has no layout, so the stylesheet is read as
 * text.
 */

const CSS = readFileSync("src/app/world.css", "utf8");

/** The declarations of the first rule whose selector is exactly `selector`. */
function declarations(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(CSS);
  if (match === null) throw new Error(`No rule for ${selector}`);
  return match[1]!;
}

describe("the graph heading's trailing items", () => {
  it("never break inside, so the flame stays on its streak's line", () => {
    expect(declarations(".nx-graph-title-more")).toMatch(/white-space:\s*nowrap/);
    // The global icon rule makes every icon a block, which is what broke the
    // line around the flame.
    expect(declarations(".nx-graph-title-more .icn")).toMatch(
      /display:\s*inline-block/,
    );
  });
});
