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
      /--bottom-nav-height:\s*0(px)?\s*;/,
    );
    const dock = declarations("body:has(:where(.nx-tabbar[hidden])) .nx-restbar");
    expect(dock).toMatch(/bottom:\s*0\b/);
    expect(dock).toMatch(/padding-bottom:\s*var\(--sab\)/);
  });
});

/** The bodies of every `@media (max-height: 480px)` block, braces matched. */
function landscapeBlocks(): string[] {
  const blocks: string[] = [];
  const opener = /@media \(max-height:\s*480px\)\s*\{/g;
  for (let found = opener.exec(CSS); found !== null; found = opener.exec(CSS)) {
    let depth = 1;
    let at = opener.lastIndex;
    while (depth > 0 && at < CSS.length) {
      if (CSS[at] === "{") depth += 1;
      if (CSS[at] === "}") depth -= 1;
      at += 1;
    }
    blocks.push(CSS.slice(opener.lastIndex, at - 1));
  }
  return blocks;
}

/** The declarations of `selector` inside a phone-landscape block. */
function landscape(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const block of landscapeBlocks()) {
    const match = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(block);
    if (match !== null) return match[1]!;
  }
  throw new Error(`No landscape rule for ${selector}`);
}

describe("the logger held sideways", () => {
  it("lets the workout header scroll away, with nothing stuck for a field to clear", () => {
    expect(landscape(".nx-workhdr")).toMatch(/position:\s*static/);
    expect(landscape("html:has(.nx-workhdr)")).toMatch(/--nx-workhdr-height:\s*0px/);
    // Set outright, so a measured height a script left on the root cannot
    // bring back room at the top for a header that no longer sticks.
    expect(landscape("html:has(.nx-workhdr)")).toMatch(
      /scroll-padding-top:\s*var\(--sat\)\s*;/,
    );
  });

  it("keeps a folded card's head buttons inside the card under the tighter head", () => {
    // 4px of padding each side, and buttons that reach 4px past their box:
    // a one-line head is then as tall as its 44px buttons, so the card's
    // clipping edge cuts neither the buttons nor their focus ring.
    expect(landscape(".nx-workout:not(.nx-brief) .nx-ex-head")).toMatch(
      /padding-block:\s*4px/,
    );
    expect(
      landscape(
        ".nx-workout:not(.nx-brief) .nx-ex-head > :is(.nx-iconbtn, .nx-ex-fold)",
      ),
    ).toMatch(/margin-block:\s*-4px/);
  });

  it("collapses the demo to one touch-sized picture without its size control", () => {
    expect(landscape(".nx-workout:not(.nx-brief) .nx-media-play")).toMatch(
      /width:\s*44px/,
    );
    expect(
      landscape(
        ".nx-workout:not(.nx-brief) .nx-media > .nx-btn,\n    .nx-workout:not(.nx-brief) .nx-media-hint",
      ),
    ).toMatch(/display:\s*none/);
  });
});

describe("the compact demo", () => {
  it("puts the picture and its size control on one line", () => {
    expect(declarations('.nx-media[data-size="mini"]')).toMatch(
      /grid-auto-flow:\s*column/,
    );
  });
});

describe("where a toast sits", () => {
  it("clears the tab bar and whatever is docked on it, from the shared properties", () => {
    expect(declarations(".nx-toast")).toMatch(
      /bottom:\s*calc\(\s*var\(--nx-tabbar-clearance\) \+ max\(var\(--nx-dock-clearance\), 32px\) \+ 8px\s*\)/,
    );
  });

  it("sits on the rest dock's own top edge in the logger, or the screen's edge", () => {
    expect(declarations("html:has(.nx-workout:not(.nx-brief)) .nx-toast")).toMatch(
      /bottom:\s*calc\(\s*var\(--nx-tabbar-clearance\) \+ max\(var\(--nx-restbar-height, 0px\) \+ 8px, 40px\)\s*\)/,
    );
  });
});
