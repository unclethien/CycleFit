import { expect, test } from "@playwright/test";

import { ACCENTS, THEMES } from "../src/lib/settings/appearance";

/**
 * The world's stylesheet as the browser applies it, on `/~offline`, which needs
 * no account: every text and control pair clears its contrast floor in every
 * theme and accent the pre-paint script can set, the world's classes sit under
 * Tailwind's utilities, every control is at least 44px tall, and the app ships
 * one stylesheet.
 *
 * Colours are resolved by the page itself and composited on a canvas, so a
 * translucent value is measured the way it is painted, over what sits behind
 * it, and `color-mix()` needs no parsing here.
 */

type Pair = {
  fg: string;
  bg: string;
  /** What `bg` is painted over when it is translucent. */
  under?: string;
  min: number;
  why: string;
};

/** Every text and control pair the world draws with. */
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
  { fg: "--nx-faint", bg: "--nx-surface", min: 3, why: "an empty check's outline" },
  { fg: "--nx-faint", bg: "--nx-raised", min: 3, why: "an empty check's outline" },
  {
    fg: "--nx-c4",
    bg: "--nx-c0",
    min: 3,
    why: "the ramp's top square on an empty one",
  },
];

/**
 * A box's border is decoration beside its header and rows, not the boundary
 * that identifies a control, so the 3:1 bar for UI components does not apply.
 * The floor keeps it from vanishing.
 */
const DIVIDER_PAIRS: Pair[] = [
  { fg: "--nx-border", bg: "--nx-bg", min: 1.3, why: "box border" },
];

type Rgba = [number, number, number, number];

test.describe("world stylesheet", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/~offline");
  });

  for (const theme of THEMES) {
    for (const accent of ACCENTS) {
      const combo = `${theme}/${accent}`;
      test(`${combo} clears every pair`, async ({ page }) => {
        const pairs = [...WORLD_PAIRS, ...DIVIDER_PAIRS];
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
        // The base's one ring: 2px of "now" on whatever the keyboard reaches.
        focusRing: (() => {
          const btn = make("<button>focus</button>");
          btn.focus();
          const style = getComputedStyle(btn);
          const now = make('<span style="color: var(--nx-now)"></span>');
          return {
            width: style.outlineWidth,
            style: style.outlineStyle,
            color: style.outlineColor,
            now: getComputedStyle(now).color,
          };
        })(),
        // A page in the signed-in shell gives up the tab bar's strip.
        appShellMain: (() => {
          const shell = make('<div class="app-shell"><main></main></div>');
          const main = shell.querySelector("main") as HTMLElement;
          const bar = make('<div style="height: var(--bottom-nav-height)"></div>');
          return {
            minHeight: parseFloat(getComputedStyle(main).minHeight),
            expected: window.innerHeight - bar.getBoundingClientRect().height,
          };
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
    expect(sizes.focusRing.width).toBe("2px");
    expect(sizes.focusRing.style).toBe("solid");
    expect(sizes.focusRing.color).toBe(sizes.focusRing.now);
    expect(sizes.appShellMain.minHeight).toBeCloseTo(sizes.appShellMain.expected, 0);
  });

  test("a ring inside a clipping container is drawn inside its control", async ({
    page,
  }) => {
    await page.evaluate(() => {
      const holder = document.createElement("div");
      holder.className = "nx-page";
      holder.innerHTML = `
        <div class="nx-box">
          <div class="nx-box-head">Box</div>
          <button class="nx-row" data-testid="row">A row flush in the box</button>
          <div class="nx-stepper"><button data-testid="step">-</button><span>3</span><button>+</button></div>
          <button class="nx-btn" data-variant="primary" data-testid="go">Go</button>
        </div>
        <button class="nx-btn" data-testid="loose">Outside any box</button>`;
      document.body.prepend(holder);
    });
    // A key press first, so a scripted focus shows the keyboard ring.
    await page.keyboard.press("Shift");
    const offsetOf = (testId: string) =>
      page.getByTestId(testId).evaluate((el) => {
        (el as HTMLElement).focus();
        return getComputedStyle(el).outlineOffset;
      });

    expect(await offsetOf("row")).toBe("-2px");
    expect(await offsetOf("step")).toBe("-2px");
    // Blue on the green fill is too faint, so a filled control rings outside.
    expect(await offsetOf("go")).toBe("2px");
    expect(await offsetOf("loose")).toBe("2px");
  });

  test("ships one stylesheet", async ({ page }) => {
    const sheets = await page.locator('link[rel="stylesheet"]').count();
    expect(sheets).toBe(1);
  });
});
