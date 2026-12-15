import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { ACCENTS, THEMES } from "../src/lib/settings/appearance";
import { CLIENT_ADDRESS, forwardedFor } from "./support/client-address";
import { onboard, register, withPool } from "./support/cycle-journey";
import { resetIdentity } from "./support/reset-database";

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

  test("inputs, selects and textareas draw neutral 3:1 outlines thinner than the focus ring", async ({
    page,
  }) => {
    for (const theme of THEMES) {
      const checked = await page.evaluate((nextTheme) => {
        document.documentElement.dataset.theme = nextTheme;
        const holder = document.createElement("div");
        holder.innerHTML = `
          <input class="nx-input" data-field="input" />
          <select class="nx-input" data-field="select"><option>A</option></select>
          <textarea class="nx-input" data-field="textarea"></textarea>
          <span data-probe="faint" style="color: var(--nx-faint)"></span>`;
        document.body.append(holder);
        const faint = getComputedStyle(
          holder.querySelector('[data-probe="faint"]')!,
        ).color;
        const fields = ["input", "select", "textarea"].map((name) => {
          const el = holder.querySelector(`[data-field="${name}"]`) as HTMLElement;
          const style = getComputedStyle(el);
          return {
            name,
            borderColor: style.borderTopColor,
            borderWidth: Number.parseFloat(style.borderTopWidth),
          };
        });
        holder.remove();
        return { faint, fields };
      }, theme);

      for (const field of checked.fields) {
        expect(field.borderColor, `${theme} ${field.name}`).toBe(checked.faint);
        expect(field.borderWidth, `${theme} ${field.name}`).toBe(1);
      }
    }
  });

  test("tab labels align on one baseline at 320, 375 and 430 px, and hit areas reach 44px", async ({
    page,
  }) => {
    for (const width of [320, 375, 430]) {
      await page.setViewportSize({ width, height: 812 });
      const labels = await page.evaluate(() => {
        const nav = document.createElement("nav");
        nav.className = "nx-tabbar";
        nav.innerHTML = `
          <div class="nx-tabbar-row">
            <a class="nx-tab" href="#"><svg class="icn" viewBox="0 0 24 24"></svg><span>Today</span></a>
            <a class="nx-tab" href="#"><svg class="icn" viewBox="0 0 24 24"></svg><span>Plan</span></a>
            <a class="nx-tab" href="#"><span class="nx-tab-pill"><svg class="icn" viewBox="0 0 24 24"></svg></span><span>Start</span></a>
            <a class="nx-tab" href="#"><svg class="icn" viewBox="0 0 24 24"></svg><span>Stats</span></a>
            <a class="nx-tab" href="#"><svg class="icn" viewBox="0 0 24 24"></svg><span>Library</span></a>
          </div>`;
        document.body.append(nav);
        const rects = Array.from(nav.querySelectorAll(".nx-tab > span:last-child")).map(
          (el) => {
            const box = el.getBoundingClientRect();
            return { text: el.textContent, top: box.top, bottom: box.bottom };
          },
        );
        nav.remove();
        return rects;
      });
      const baseline = labels[0]!;
      for (const label of labels) {
        expect(
          Math.abs(label.bottom - baseline.bottom),
          `${String(width)}px ${label.text ?? ""}`,
        ).toBeLessThanOrEqual(0.5);
      }
    }

    // 360px is the narrowest common phone; seven days in one row cannot all
    // be 44px wide below it.
    for (const width of [375, 360]) {
      await page.setViewportSize({ width, height: 812 });
      const targets = await page.evaluate(() => {
        const pageEl = document.createElement("div");
        pageEl.className = "nx-page";
        pageEl.innerHTML = `
        <div class="nx-box">
          <button type="button" class="nx-dayedit-group">Superset Arms</button>
        </div>
        <div class="nx-facets">
          <button type="button" class="nx-facet">All</button>
        </div>
        <div class="nx-box">
          <div class="nx-weekpick">
            ${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
              .map(
                (day) =>
                  `<button type="button" class="nx-weekpick-day"><span>${day}</span></button>`,
              )
              .join("")}
          </div>
        </div>`;
        document.body.append(pageEl);
        const group = pageEl
          .querySelector(".nx-dayedit-group")!
          .getBoundingClientRect();
        const facetAll = pageEl.querySelector(".nx-facet")!.getBoundingClientRect();
        const days = Array.from(pageEl.querySelectorAll(".nx-weekpick-day")).map(
          (el) => {
            const box = el.getBoundingClientRect();
            return { w: box.width, h: box.height };
          },
        );
        pageEl.remove();
        return {
          groupH: group.height,
          allW: facetAll.width,
          allH: facetAll.height,
          days,
        };
      });

      expect(targets.groupH).toBeGreaterThanOrEqual(44);
      expect(targets.allW).toBeGreaterThanOrEqual(44);
      expect(targets.allH).toBeGreaterThanOrEqual(44);
      for (const day of targets.days) {
        expect(day.w).toBeGreaterThanOrEqual(44);
        expect(day.h).toBeGreaterThanOrEqual(44);
      }
    }
  });

  test("a tab or Settings button that needs a connection reads quieter, its label at 4.5:1 and its icon at 3:1 in every theme", async ({
    page,
  }) => {
    const measured = await page.evaluate(
      ({ themes, accents }) => {
        const nav = document.createElement("nav");
        nav.className = "nx-tabbar";
        nav.innerHTML = `
          <div class="nx-tabbar-row">
            <a class="nx-tab" href="#"><svg class="icn" viewBox="0 0 24 24"></svg><span>Today</span></a>
            <a class="nx-tab" href="#" data-needs-connection="true"><svg class="icn" viewBox="0 0 24 24"></svg><span>Plan</span></a>
            <a class="nx-tab" href="#" aria-current="page" data-needs-connection="true"><svg class="icn" viewBox="0 0 24 24"></svg><span>Stats</span></a>
          </div>`;
        document.body.append(nav);
        const header = document.createElement("header");
        header.className = "nx-todayhdr";
        header.innerHTML = `<a class="nx-iconbtn" href="#" data-needs-connection="true"><svg class="icn" viewBox="0 0 24 24"></svg></a>`;
        document.body.append(header);
        const gear = header.querySelector<HTMLElement>(".nx-iconbtn")!;
        gear.style.transition = "none";
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
        const paint = (layers: string[]) => {
          ctx.clearRect(0, 0, 1, 1);
          for (const layer of layers) {
            ctx.fillStyle = layer;
            ctx.fillRect(0, 0, 1, 1);
          }
          return [...ctx.getImageData(0, 0, 1, 1).data];
        };
        const channel = (c: number) => {
          const v = c / 255;
          return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
        };
        const luminance = ([r, g, b]: number[]) =>
          0.2126 * channel(r!) + 0.7152 * channel(g!) + 0.0722 * channel(b!);
        const ratio = (fg: string, bg: string) => {
          const back = paint([bg]);
          const front = paint([bg, fg]);
          const [hi, lo] = [luminance(front), luminance(back)].sort((x, y) => y - x);
          return (hi! + 0.05) / (lo! + 0.05);
        };

        const root = document.documentElement;
        const tabs = [...nav.querySelectorAll<HTMLElement>(".nx-tab")];
        // A tab eases its colour; read the settled value, not one mid-change.
        for (const tab of tabs) tab.style.transition = "none";
        const result: { combo: string; label: string; ratio: number }[] = [];
        const louder: string[] = [];
        // Quieter, but still a mark that can be seen: WCAG's 3:1 for graphics.
        const faint: string[] = [];
        for (const theme of themes) {
          for (const accent of accents) {
            root.dataset.theme = theme;
            root.dataset.accent = accent;
            const ground = getComputedStyle(nav).backgroundColor;
            for (const tab of tabs.slice(1)) {
              const label = tab.querySelector("span")!;
              result.push({
                combo: `${theme}/${accent}`,
                label: label.textContent ?? "",
                ratio:
                  Math.round(ratio(getComputedStyle(label).color, ground) * 100) / 100,
              });
            }
            // Quieter: the marked tab's icon is drawn fainter than an unmarked one's.
            const plain = getComputedStyle(tabs[0]!.querySelector("svg")!).color;
            const marked = getComputedStyle(tabs[1]!.querySelector("svg")!).color;
            if (ratio(marked, ground) >= ratio(plain, ground)) {
              louder.push(`${theme}/${accent}: ${marked} vs ${plain} on ${ground}`);
            }
            if (ratio(marked, ground) < 3) {
              faint.push(`${theme}/${accent} tab: ${marked} on ${ground}`);
            }
            const page = getComputedStyle(document.body).backgroundColor;
            const gearColor = getComputedStyle(gear).color;
            if (ratio(gearColor, page) < 3) {
              faint.push(`${theme}/${accent} Settings: ${gearColor} on ${page}`);
            }
          }
        }
        nav.remove();
        header.remove();
        return { result, louder, faint };
      },
      { themes: [...THEMES], accents: [...ACCENTS] },
    );

    expect(measured.louder).toEqual([]);
    expect(measured.faint).toEqual([]);
    expect(
      measured.result
        .filter((m) => m.ratio < 4.5)
        .map((m) => `${m.combo} ${m.label}: ${String(m.ratio)}`),
    ).toEqual([]);
  });

  test("the words saying a link needs a connection read at 4.5:1 on the page and inside every kind of button, in every theme", async ({
    page,
  }) => {
    const VARIANTS = ["", "primary", "tinted", "danger", "ghost"];
    const low = await page.evaluate(
      ({ themes, accents, variants }) => {
        const host = document.createElement("main");
        host.className = "nx-page";
        host.innerHTML = [
          `<p><a href="#">Plan <span class="nx-needs-connection">Needs connection</span></a></p>`,
          ...variants.map(
            (variant) =>
              `<a class="nx-btn" href="#"${variant === "" ? "" : ` data-variant="${variant}"`}>Review this cycle <span class="nx-needs-connection">Needs connection</span></a>`,
          ),
        ].join("");
        document.body.append(host);
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
        const paint = (layers: string[]) => {
          ctx.clearRect(0, 0, 1, 1);
          for (const layer of layers) {
            ctx.fillStyle = layer;
            ctx.fillRect(0, 0, 1, 1);
          }
          return [...ctx.getImageData(0, 0, 1, 1).data];
        };
        const channel = (c: number) => {
          const v = c / 255;
          return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
        };
        const luminance = ([r, g, b]: number[]) =>
          0.2126 * channel(r!) + 0.7152 * channel(g!) + 0.0722 * channel(b!);
        // Every fill from the page up to the mark, painted in order, so a
        // translucent tint is read over what it sits on.
        const grounds = (el: Element) => {
          const layers: string[] = [];
          for (let at: Element | null = el; at !== null; at = at.parentElement) {
            layers.unshift(getComputedStyle(at).backgroundColor);
          }
          return ["#fff", ...layers];
        };
        const ratio = (mark: Element) => {
          const under = grounds(mark.parentElement!);
          const back = paint(under);
          const front = paint([...under, getComputedStyle(mark).color]);
          const [hi, lo] = [luminance(front), luminance(back)].sort((x, y) => y - x);
          return (hi! + 0.05) / (lo! + 0.05);
        };

        const root = document.documentElement;
        const marks = [...host.querySelectorAll(".nx-needs-connection")];
        for (const link of host.querySelectorAll<HTMLElement>("a")) {
          link.style.transition = "none";
        }
        const where = ["page", ...variants.map((variant) => variant || "plain")];
        const result: string[] = [];
        for (const theme of themes) {
          for (const accent of accents) {
            root.dataset.theme = theme;
            root.dataset.accent = accent;
            marks.forEach((mark, index) => {
              const measured = ratio(mark);
              if (measured < 4.5) {
                result.push(
                  `${theme}/${accent} ${where[index] ?? ""}: ${measured.toFixed(2)}`,
                );
              }
            });
          }
        }
        host.remove();
        return result;
      },
      { themes: [...THEMES], accents: [...ACCENTS], variants: VARIANTS },
    );

    expect(low).toEqual([]);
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

  test("the graph's month labels stay clear of each other and inside the box at 320 and 375 px", async ({
    page,
  }) => {
    for (const width of [320, 375]) {
      await page.setViewportSize({ width, height: 812 });
      const layout = await page.evaluate(() => {
        const MONTHS = [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug",
          "Sep",
          "Oct",
          "Nov",
          "Dec",
        ];
        const COLUMNS = 26;
        // A label reads on to the right from any column up to three from the
        // end, and months open four or five columns apart. In the last two
        // columns a label ends at its column instead, and the one before it
        // gives way where they would crowd: the narrow-phone journey on
        // Today checks that, as it is measured in the page.
        const LAST_LABELLED = COLUMNS - 3;
        const holder = document.createElement("div");
        holder.className = "nx-page";
        const column = '<span class="nx-graph-month"></span>' + "<i></i>".repeat(7);
        holder.innerHTML = `
          <section class="nx-graph">
            <div class="nx-graph-box">
              <div class="nx-graph-grid">
                <span></span>${'<span class="nx-graph-day"></span>'.repeat(7)}
                ${column.repeat(COLUMNS)}
              </div>
            </div>
          </section>`;
        document.body.prepend(holder);
        const labels = Array.from(
          holder.querySelectorAll<HTMLElement>(".nx-graph-month"),
        );
        const box = holder.querySelector<HTMLElement>(".nx-graph-box")!;
        const inside =
          box.getBoundingClientRect().right -
          Number.parseFloat(getComputedStyle(box).borderRightWidth);
        const textBox = (el: HTMLElement) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return range.getBoundingClientRect();
        };
        const widest = MONTHS.reduce(
          (wide, month) => {
            labels[0]!.textContent = month;
            const w = textBox(labels[0]!).width;
            labels[0]!.textContent = wide.month;
            return w > textBox(labels[0]!).width ? { month } : wide;
          },
          { month: MONTHS[0]! },
        ).month;

        let tightest = Infinity;
        let furthest = -Infinity;
        for (let later = 4; later <= LAST_LABELLED; later++) {
          for (const apart of [4, 5]) {
            if (later - apart < 0) continue;
            labels.forEach((el) => (el.textContent = ""));
            labels[later - apart]!.textContent = widest;
            labels[later]!.textContent = widest;
            const earlier = textBox(labels[later - apart]!);
            const next = textBox(labels[later]!);
            tightest = Math.min(tightest, next.left - earlier.right);
            furthest = Math.max(furthest, next.right);
          }
        }
        holder.remove();
        return { widest, tightest, roomAtEnd: inside - furthest };
      });

      expect(
        layout.tightest,
        `${layout.widest} beside ${layout.widest} at ${String(width)} px`,
      ).toBeGreaterThanOrEqual(4);
      expect(
        layout.roomAtEnd,
        `the last label's room inside the border at ${String(width)} px`,
      ).toBeGreaterThanOrEqual(2);
    }
  });

  test("ships one stylesheet", async ({ page }) => {
    const sheets = await page.locator('link[rel="stylesheet"]').count();
    expect(sheets).toBe(1);
  });
});

/**
 * The iOS type scale as the stylesheet applies it: each role at its size, the
 * set row and its check big enough for a sweaty thumb.
 */
test.describe("type scale", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test("each role is drawn at its size", async ({ page }) => {
    await page.goto("/~offline");
    const sizes = await page.evaluate(() => {
      const holder = document.createElement("div");
      holder.className = "nx-page";
      holder.innerHTML = `
        <p class="nx-row-title" data-role="row-title">Row</p>
        <p class="nx-row-sub" data-role="secondary">Sub</p>
        <span class="nx-label" data-role="label">Label</span>
        <button class="nx-btn" data-role="button">Go</button>
        <button class="nx-btn" data-size="sm" data-role="button-sm">Go</button>
        <button class="nx-btn" data-size="xs" data-role="button-xs">Go</button>
        <input class="nx-input" data-role="input" />
        <a class="nx-tab" href="#" data-role="tab">Today</a>
        <ul>
          <li class="nx-set" data-role="set">
            <div class="nx-set-line">
              <span class="nx-set-cells">
                <span class="nx-set-cell"><input class="nx-set-input" data-role="numeral" /></span>
              </span>
              <button class="nx-check nx-set-check" data-role="check"><span class="nx-check-box"></span></button>
            </div>
          </li>
        </ul>`;
      document.body.append(holder);
      const measure = (role: string) => {
        const el = holder.querySelector(`[data-role="${role}"]`) as HTMLElement;
        const box = el.getBoundingClientRect();
        return {
          font: parseFloat(getComputedStyle(el).fontSize),
          w: box.width,
          h: box.height,
        };
      };
      const line = holder.querySelector(".nx-set-line") as HTMLElement;
      return {
        body: parseFloat(getComputedStyle(document.body).fontSize),
        rowTitle: measure("row-title"),
        secondary: measure("secondary"),
        label: measure("label"),
        button: measure("button"),
        buttonSm: measure("button-sm"),
        buttonXs: measure("button-xs"),
        input: measure("input"),
        tab: measure("tab"),
        numeral: measure("numeral"),
        check: measure("check"),
        setRowHeight: line.getBoundingClientRect().height,
      };
    });

    expect(sizes.body).toBe(17);
    expect(sizes.rowTitle.font).toBe(17);
    expect(sizes.secondary.font).toBe(15);
    expect(sizes.label.font).toBe(13);
    expect(sizes.button.font).toBe(17);
    expect(sizes.buttonSm.font).toBe(15);
    expect(sizes.buttonXs.font).toBe(13);
    expect(sizes.input.font).toBeGreaterThanOrEqual(16);
    expect(sizes.tab.font).toBe(13);
    expect(sizes.numeral.font).toBeGreaterThanOrEqual(20);
    expect(sizes.check.w).toBeGreaterThanOrEqual(48);
    expect(sizes.check.h).toBeGreaterThanOrEqual(48);
    expect(sizes.setRowHeight).toBeGreaterThanOrEqual(56);
    // The 44px target holds at every button size.
    for (const button of [sizes.button, sizes.buttonSm, sizes.buttonXs]) {
      expect(button.h).toBeGreaterThanOrEqual(44);
    }
  });

  test("the roles follow the system text size, up to 135%, and nothing else does", async ({
    page,
  }) => {
    await page.goto("/~offline");
    // The root's size stands in for the system's: Chromium has no Dynamic Type.
    const at = (rootPx: string | null) =>
      page.evaluate((size) => {
        const root = document.documentElement;
        if (size === null) root.style.removeProperty("font-size");
        else root.style.fontSize = size;
        const holder = document.createElement("div");
        holder.className = "nx-page";
        holder.innerHTML = `
          <p class="nx-row-sub" data-role="secondary">Sub</p>
          <span class="nx-label" data-role="label">Label</span>
          <input class="nx-input" data-role="input" />
          <div class="p-4" data-role="spaced">Spaced</div>`;
        document.body.append(holder);
        const font = (role: string) =>
          parseFloat(
            getComputedStyle(holder.querySelector(`[data-role="${role}"]`)!).fontSize,
          );
        const spaced = holder.querySelector('[data-role="spaced"]')!;
        const result = {
          root: parseFloat(getComputedStyle(root).fontSize),
          body: parseFloat(getComputedStyle(document.body).fontSize),
          secondary: font("secondary"),
          label: font("label"),
          input: font("input"),
          padding: parseFloat(getComputedStyle(spaced).paddingTop),
          navHeight: getComputedStyle(root)
            .getPropertyValue("--bottom-nav-height")
            .trim(),
        };
        holder.remove();
        return result;
      }, rootPx);

    // The default: nothing on the root pins it, and every role is its px.
    const base = await at(null);
    expect(base).toMatchObject({
      root: 16,
      body: 17,
      secondary: 15,
      label: 13,
      input: 17,
    });
    expect(base.padding).toBe(16);

    // 125%: every role grows by the same factor, exactly.
    const larger = await at("20px");
    expect(larger.body).toBeCloseTo(17 * 1.25, 2);
    expect(larger.secondary).toBeCloseTo(15 * 1.25, 2);
    expect(larger.label).toBeCloseTo(13 * 1.25, 2);

    // 200%: each role stops at 135% of its own default.
    const largest = await at("32px");
    expect(largest.body).toBeCloseTo(17 * 1.35, 2);
    expect(largest.label).toBeCloseTo(13 * 1.35, 2);
    // Spacing and the bars stay in px.
    expect(largest.padding).toBe(16);
    expect(largest.navHeight).toBe("56px");

    // Smaller: the text follows, a field never drops under 16px.
    const smaller = await at("12px");
    expect(smaller.body).toBeCloseTo(17 * 0.75, 2);
    expect(smaller.input).toBe(16);
  });

  test.describe("on live screens", () => {
    let page: Page;

    test.beforeAll(async ({ browser }) => {
      await withPool(resetIdentity);
      page = await browser.newPage({
        viewport: { width: 375, height: 812 },
        timezoneId: "America/Chicago",
        extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.designCapture),
      });
      await register(page, "Scale");
      await onboard(page);
      await page.getByTestId("activate-cycle").click();
      await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });
    });

    test.afterAll(async () => {
      await page.close();
    });

    /** Every visible text node's computed size, under 13px, and how many were read. */
    async function textUnderFloor(): Promise<{ found: string[]; seen: number }> {
      return page.evaluate(() => {
        const found: string[] = [];
        let seen = 0;
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const text = node.textContent?.trim();
          const parent = node.parentElement;
          if (!text || !parent) continue;
          if (parent.closest("script, style, noscript, [hidden]")) continue;
          const style = getComputedStyle(parent);
          if (style.display === "none" || style.visibility === "hidden") continue;
          const box = parent.getBoundingClientRect();
          // Screen-reader-only text is clipped to a pixel.
          if (box.width <= 1 || box.height <= 1) continue;
          seen += 1;
          const size = parseFloat(style.fontSize);
          if (size < 13) found.push(`${size}px "${text.slice(0, 40)}"`);
        }
        return { found, seen };
      });
    }

    test("Today has no text under 13px", async () => {
      await page.goto("/today");
      await expect(page.getByTestId("bottom-nav")).toBeVisible({ timeout: 20_000 });
      const text = await textUnderFloor();
      expect(text.seen).toBeGreaterThan(10);
      expect(text.found).toEqual([]);
    });

    test("the workout has no text under 13px and a thumb-sized set row", async () => {
      await page.goto("/today");
      await page.getByTestId("start-workout").click();
      await expect(page.getByTestId("workout-header")).toBeVisible({ timeout: 20_000 });
      const row = page.getByTestId(/^set-row-/).first();
      await expect(row).toBeVisible({ timeout: 20_000 });

      const text = await textUnderFloor();
      expect(text.seen).toBeGreaterThan(10);
      expect(text.found).toEqual([]);

      const line = await row.locator(".nx-set-line").boundingBox();
      expect(line!.height).toBeGreaterThanOrEqual(56);
      const check = await row.getByTestId(/^complete-set-/).boundingBox();
      expect(check!.width).toBeGreaterThanOrEqual(48);
      expect(check!.height).toBeGreaterThanOrEqual(48);
      const numeral = await row
        .locator(".nx-set-input")
        .first()
        .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
      expect(numeral).toBeGreaterThanOrEqual(20);
    });
  });
});
