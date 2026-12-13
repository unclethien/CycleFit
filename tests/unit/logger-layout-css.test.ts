import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The logger's layout promises that only a browser can draw, pinned as the rules
 * that keep them: the open set stays above the rest dock, the exercise
 * animation holds its space, and the rest dock sits on the screen's edge when
 * the tab bar is hidden. jsdom has no layout, so the stylesheet is read as text.
 */

const CSS = readFileSync("src/app/world.css", "utf8");

/** The declarations of the first rule whose selector is exactly `selector`. */
function declarations(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(CSS);
  if (match === null) throw new Error(`No rule for ${selector}`);
  return match[1]!;
}

describe("the exercise animation", () => {
  it("holds a square of its own before the file arrives", () => {
    const box = declarations(".nx-media-play");
    expect(box).toMatch(/aspect-ratio:\s*1\s*\/\s*1/);
    const image = declarations(".nx-media-play img");
    expect(image).toMatch(/height:\s*100%/);
    expect(image).toMatch(/object-fit:\s*contain/);
  });

  it("is drawn smaller in the logger on a short screen, and not in the Start briefing", () => {
    const query =
      /@media \(max-height:\s*700px\)\s*\{\s*\.nx-workout:not\(\.nx-brief\) \.nx-media-play\s*\{([^}]*)\}/.exec(
        CSS,
      );
    expect(query).not.toBeNull();
    expect(query![1]).toMatch(/width:\s*128px/);
  });
});

describe("what the logger scrolls clear of", () => {
  it("computes scroll padding on html from the shared bottom furniture properties", () => {
    const root = declarations("html");
    expect(root).toMatch(
      /--nx-tabbar-clearance:\s*calc\(var\(--bottom-nav-height\) \+ var\(--sab\)\)/,
    );
    expect(root).toMatch(/--nx-dock-clearance:\s*0px/);
    expect(root).toMatch(/--nx-bubble-clearance:\s*0px/);
    expect(root).toMatch(
      /scroll-padding-bottom:\s*calc\(\s*var\(--nx-tabbar-clearance, 0px\) \+ max\(var\(--nx-dock-clearance, 0px\), 8px\) \+\s*var\(--nx-bubble-clearance, 0px\)\s*\)/,
    );
    expect(declarations("html:not(:has(.nx-tabbar))")).toMatch(
      /--nx-tabbar-clearance:\s*var\(--sab\)/,
    );
    expect(declarations("html:has(.nx-workhdr)")).toMatch(
      /scroll-padding-top:\s*calc\(var\(--sat\) \+ var\(--nx-workhdr-height, \d+px\)\)/,
    );
  });

  it("leaves room under a scrolled-to field for the rest dock and the start dock", () => {
    expect(declarations("html:has(.nx-workout)")).toMatch(
      /--nx-dock-clearance:\s*\d+px/,
    );
    expect(declarations("html:has(.nx-brief)")).toMatch(/--nx-dock-clearance:\s*\d+px/);
  });

  it("clears the taller rest dock while it is up, whose open actions are about 107px", () => {
    const rule = declarations("html:has(body.resting .nx-workout)");
    const padding = /--nx-dock-clearance:\s*(\d+)px/.exec(rule);
    expect(padding).not.toBeNull();
    expect(Number(padding![1])).toBeGreaterThanOrEqual(107);
    // The same reserve the page pads for the dock with.
    expect(declarations("body.resting .app-shell")).toContain(`${padding![1]}px`);
  });

  it("gives the bar's height back while it is hidden, and docks the rest timer at the edge", () => {
    expect(declarations(":root:has(:where(.nx-tabbar[hidden]))")).toMatch(
      /--bottom-nav-height:\s*0rem/,
    );
    const dock = declarations("body:has(:where(.nx-tabbar[hidden])) .nx-restbar");
    expect(dock).toMatch(/bottom:\s*0\b/);
    expect(dock).toMatch(/padding-bottom:\s*var\(--sab\)/);
  });
});
