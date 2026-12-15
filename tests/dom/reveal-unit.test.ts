import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { revealOnward, revealSetRow } from "@/features/workouts/reveal-unit";

/**
 * The workout header covers the top of the screen only while it sticks. On a
 * short screen (a phone held sideways) it scrolls away with the page, and the
 * reveals must then measure from the viewport's own top edge.
 */

const HEADER_HEIGHT = 96;

let headerStyle: HTMLStyleElement;
let rects: Map<Element, { top: number; height: number }>;
let scrollTo: ReturnType<typeof vi.fn>;

function place(element: Element, top: number, height: number): void {
  rects.set(element, { top, height });
}

function header(position: "sticky" | "static", top: number): HTMLElement {
  headerStyle.textContent = `.nx-workhdr { position: ${position}; }`;
  const element = document.createElement("header");
  element.className = "nx-workhdr";
  document.body.append(element);
  place(element, top, HEADER_HEIGHT);
  return element;
}

function setRow(setId: string, top: number): HTMLElement {
  const row = document.createElement("li");
  row.dataset.testid = `set-row-${setId}`;
  const input = document.createElement("input");
  row.append(input);
  document.body.append(row);
  place(row, top, 80);
  return row;
}

beforeEach(() => {
  rects = new Map();
  headerStyle = document.createElement("style");
  document.head.append(headerStyle);
  vi.stubGlobal("innerHeight", 390);
  vi.stubGlobal("scrollY", 1000);
  scrollTo = vi.fn();
  vi.stubGlobal("scrollTo", scrollTo);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
    this: Element,
  ) {
    const rect = rects.get(this) ?? { top: 0, height: 0 };
    return {
      top: rect.top,
      height: rect.height,
      bottom: rect.top + rect.height,
    } as DOMRect;
  });
});

afterEach(() => {
  document.body.replaceChildren();
  headerStyle.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("taking the lifter to a partner's open set", () => {
  it("scrolls a row clipped at the top edge into view when the header has scrolled away", () => {
    header("static", -150);
    const row = setRow("a", -60);

    revealSetRow("a");

    expect(document.activeElement).toBe(row.querySelector("input"));
    // Only the gap is kept: no header covers the top of the screen.
    expect(scrollTo).toHaveBeenCalledWith(
      expect.objectContaining({ top: 1000 - 60 - 8 }),
    );
  });

  it("leaves a row alone when it is on screen under a header that has scrolled away", () => {
    header("static", -150);
    setRow("a", 20);

    revealSetRow("a");

    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("brings a row out from under the header while the header sticks", () => {
    header("sticky", 0);
    setRow("a", 40);

    revealSetRow("a");

    expect(scrollTo).toHaveBeenCalledWith(
      expect.objectContaining({ top: 1000 + 40 - HEADER_HEIGHT - 8 }),
    );
  });
});

describe("handing on the way on from a folded card", () => {
  it("measures from the top of the screen when the header has scrolled away", () => {
    header("static", -150);
    const card = document.createElement("li");
    card.className = "nx-ex";
    const control = document.createElement("button");
    card.append(control);
    document.body.append(card);
    place(card, -100, 60);
    place(control, -50, 40);

    revealOnward(card, control);

    expect(document.activeElement).toBe(control);
    expect(scrollTo).toHaveBeenCalledWith(
      expect.objectContaining({ top: 1000 - 100 - 8 }),
    );
  });
});
