import { expect, test } from "@playwright/test";

import { ACCENTS, THEMES } from "../src/lib/settings/appearance";

/**
 * The palette the app actually ships, measured in the browser.
 *
 * Screens not yet rebuilt draw with the old layer's custom properties, which
 * bridge.css re-points at the Contribution log world's tokens. Every pair
 * below crosses families (a label on a surface, text on the accent), so no
 * family can be judged alone: this checks each pair in every theme × accent
 * combination the pre-paint script can set.
 *
 * Colours are resolved by the page itself and composited on a canvas, so a
 * translucent value (`--acc-soft`) is measured the way it is painted, over
 * what sits behind it, and `color-mix()` needs no parsing here.
 *
 * A combination that failed would get its complete old palette back in
 * bridge.css, never a tuned value, and would be listed in FALLBACK below; the
 * spec then asserts the old values verbatim for it. None does.
 */

type Pair = {
  fg: string;
  bg: string;
  /** What `bg` is painted over when it is translucent. */
  under?: string;
  min: number;
  why: string;
};

const TEXT_GROUNDS = ["--bg", "--bg-el", "--surface", "--surface-2"];

const BRIDGE_PAIRS: Pair[] = [
  ...["--label", "--label-2", "--label-3"].flatMap((fg) =>
    TEXT_GROUNDS.map((bg) => ({ fg, bg, min: 4.5, why: "body text" })),
  ),
  { fg: "--on-acc", bg: "--acc", min: 3, why: "17px/600 button label" },
  { fg: "--acc", bg: "--bg", min: 4.5, why: "accent text" },
  { fg: "--acc", bg: "--surface", min: 4.5, why: "accent text" },
  {
    fg: "--label",
    bg: "--acc-soft",
    under: "--surface",
    min: 4.5,
    why: "text on a tint",
  },
  { fg: "--acc", bg: "--acc-soft", under: "--surface", min: 3, why: "icon on a tint" },
];

/** The world's own pairs, which the rebuilt screens draw with. */
const WORLD_PAIRS: Pair[] = [
  ...["--nx-fg", "--nx-muted"].flatMap((fg) =>
    ["--nx-bg", "--nx-surface", "--nx-raised"].map((bg) => ({
      fg,
      bg,
      min: 4.5,
      why: "body text",
    })),
  ),
  { fg: "--nx-on-ok", bg: "--nx-ok", min: 4.5, why: "14px button label" },
  { fg: "--nx-ok-fg", bg: "--nx-bg", min: 4.5, why: "ramp text" },
  { fg: "--nx-ok-fg", bg: "--nx-surface", min: 4.5, why: "ramp text" },
  { fg: "--nx-fg", bg: "--nx-add-bg", min: 4.5, why: "diff new line" },
  { fg: "--nx-add-fg", bg: "--nx-add-bg", min: 4.5, why: "diff + sign" },
  { fg: "--nx-fg", bg: "--nx-del-bg", min: 4.5, why: "diff old line" },
  { fg: "--nx-del-fg", bg: "--nx-del-bg", min: 4.5, why: "diff − sign" },
  { fg: "--nx-fg", bg: "--nx-now-tint", min: 4.5, why: "text on the current set" },
  { fg: "--nx-now", bg: "--nx-bg", min: 3, why: "focus ring, current square" },
  { fg: "--nx-faint", bg: "--nx-bg", min: 3, why: "an empty check's outline" },
  {
    fg: "--nx-c4",
    bg: "--nx-c0",
    min: 3,
    why: "the ramp's top square on an empty one",
  },
];

/** The old checkbox ring identifies an unchecked control, so it takes 3:1. */
const RING_PAIRS: Pair[] = [
  { fg: "--label-4", bg: "--surface", min: 3, why: "an unchecked .chk ring" },
  { fg: "--label-4", bg: "--surface-2", min: 3, why: "an unchecked .chk ring" },
];

/**
 * Hairlines between rows. They are decoration, not the boundary that
 * identifies a control, so the 3:1 bar for UI components does not apply; the
 * old palette measured 1.3 to 1.7 here. The floor keeps them from vanishing.
 */
const DIVIDER_PAIRS: Pair[] = [
  { fg: "--sep", bg: "--surface", min: 1.3, why: "row hairline" },
  { fg: "--nx-border", bg: "--nx-bg", min: 1.3, why: "box border" },
];

/**
 * Combinations shipped with the complete old palette, as `theme/accent`.
 * Listing one fails its test until an assertion of the old values, verbatim,
 * is written for it here.
 */
const FALLBACK: readonly string[] = [];

type Rgba = [number, number, number, number];

test.describe("bridge contrast", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/~offline");
  });

  for (const theme of THEMES) {
    for (const accent of ACCENTS) {
      const combo = `${theme}/${accent}`;
      test(`${combo} clears every pair`, async ({ page }) => {
        expect(FALLBACK).not.toContain(combo);
        const pairs = [
          ...BRIDGE_PAIRS,
          ...WORLD_PAIRS,
          ...RING_PAIRS,
          ...DIVIDER_PAIRS,
        ];
        const measured = await page.evaluate(
          ({ theme, accent, pairs }) => {
            const root = document.documentElement;
            root.dataset.theme = theme;
            root.dataset.accent = accent;

            const probe = document.createElement("div");
            document.body.append(probe);
            const canvas = document.createElement("canvas");
            canvas.width = canvas.height = 1;
            const ctx = canvas.getContext("2d", { willReadFrequently: true })!;

            const resolve = (name: string) => {
              probe.style.color = `var(${name})`;
              return getComputedStyle(probe).color;
            };
            /** Paints the layers bottom-up on a transparent pixel and reads it back. */
            const paint = (layers: string[]): Rgba => {
              ctx.clearRect(0, 0, 1, 1);
              for (const layer of layers) {
                ctx.fillStyle = layer;
                ctx.fillRect(0, 0, 1, 1);
              }
              const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
              return [r!, g!, b!, a!];
            };
            const channel = (c: number) => {
              const s = c / 255;
              return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
            };
            const luminance = ([r, g, b]: Rgba) =>
              0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);

            const result = pairs.map((pair) => {
              const ground = [pair.under, pair.bg]
                .filter(Boolean)
                .map((n) => resolve(n!));
              const back = paint(ground);
              const front = paint([...ground, resolve(pair.fg)]);
              const [hi, lo] = [luminance(front), luminance(back)].sort(
                (x, y) => y - x,
              );
              return {
                ...pair,
                opaque: back[3] === 255,
                ratio: Math.round(((hi! + 0.05) / (lo! + 0.05)) * 100) / 100,
              };
            });
            probe.remove();
            return result;
          },
          { theme, accent, pairs },
        );

        // A ground that is not opaque means a property resolved to nothing.
        expect(measured.filter((m) => !m.opaque).map((m) => m.bg)).toEqual([]);
        const failing = measured
          .filter((m) => m.ratio < m.min)
          .map((m) => `${m.fg} on ${m.bg}: ${m.ratio} < ${m.min} (${m.why})`);
        expect(failing).toEqual([]);
      });
    }
  }

  test("the world's layer applies, under the utilities", async ({ page }) => {
    const sizes = await page.evaluate(() => {
      const make = (html: string) => {
        const holder = document.createElement("div");
        holder.innerHTML = html;
        document.body.append(holder);
        return holder.firstElementChild as HTMLElement;
      };
      const measure = (html: string) => {
        const el = make(html);
        const box = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return { h: box.height, w: box.width, radius: style.borderTopLeftRadius };
      };
      return {
        button: measure('<button class="nx-btn" data-size="xs">x</button>'),
        check: measure('<button class="nx-check" role="checkbox"></button>'),
        switch: measure('<button class="nx-switch" role="switch"></button>'),
        stepper: measure(
          '<div class="nx-stepper"><button>-</button><span></span><button>+</button></div>',
        ),
        tab: measure('<a class="nx-tab" href="#">x</a>'),
        // `p-3` is a utility the source already uses. The world pads a box head
        // 10px on top; the utility's 12px has to win.
        padded: (() => {
          const el = make('<div class="nx-box-head p-3">x</div>');
          return getComputedStyle(el).paddingTop;
        })(),
      };
    });

    expect(sizes.button.h).toBeGreaterThanOrEqual(44);
    expect(sizes.button.radius).toBe("6px");
    expect(sizes.check.h).toBeGreaterThanOrEqual(44);
    expect(sizes.check.w).toBeGreaterThanOrEqual(44);
    expect(sizes.switch.h).toBeGreaterThanOrEqual(44);
    expect(sizes.stepper.h).toBeGreaterThanOrEqual(44);
    expect(sizes.tab.h).toBeGreaterThanOrEqual(44);
    expect(sizes.padded).toBe("12px");
  });

  test("ships one stylesheet", async ({ page }) => {
    const sheets = await page.locator('link[rel="stylesheet"]').count();
    expect(sheets).toBe(1);
  });
});
