import { afterEach, describe, expect, it, vi } from "vitest";

import { fitMonthLabels } from "@/lib/stats/month-label-fit";

/**
 * Which month label gives way when the newest one crowds it. jsdom lays
 * nothing out, so each label's text is given the box a browser would measure.
 */

type Box = { left: number; right: number };

function grid(labels: { text: string; end?: boolean; box: Box }[]): HTMLElement {
  const root = document.createElement("div");
  const boxes = new Map<Node, Box>();
  for (const { text, end, box } of labels) {
    const label = document.createElement("span");
    label.className = "nx-graph-month";
    label.textContent = text;
    if (end) label.dataset.end = "true";
    root.append(label, ...Array.from({ length: 7 }, () => document.createElement("i")));
    boxes.set(label, box);
  }
  vi.spyOn(document, "createRange").mockImplementation(() => {
    let target: Node | null = null;
    return {
      selectNodeContents(node: Node) {
        target = node;
      },
      getBoundingClientRect() {
        const box = boxes.get(target!) ?? { left: 0, right: 0 };
        return { ...box, width: box.right - box.left } as DOMRect;
      },
    } as unknown as Range;
  });
  document.body.append(root);
  return root;
}

const crowded = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLElement>(".nx-graph-month")]
    .filter((label) => label.dataset.crowded !== undefined)
    .map((label) => label.textContent);

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("fitting the month labels", () => {
  it("lets the label before the newest give way when the two would come closer than 4 px", () => {
    const root = grid([
      { text: "Oct", box: { left: 100, right: 122 } },
      { text: "", box: { left: 0, right: 0 } },
      { text: "Nov", box: { left: 136, right: 160 } },
      { text: "Dec", end: true, box: { left: 163, right: 186 } },
    ]);

    fitMonthLabels(root);

    expect(crowded(root)).toEqual(["Nov"]);
  });

  it("shows both where both fit", () => {
    const root = grid([
      { text: "Nov", box: { left: 136, right: 160 } },
      { text: "Dec", end: true, box: { left: 164, right: 186 } },
    ]);

    fitMonthLabels(root);

    expect(crowded(root)).toEqual([]);
  });

  it("measures again, and shows the earlier label once there is room", () => {
    const dec = { left: 150, right: 173 };
    const root = grid([
      { text: "Nov", box: { left: 136, right: 160 } },
      { text: "Dec", end: true, box: dec },
    ]);
    fitMonthLabels(root);
    expect(crowded(root)).toEqual(["Nov"]);

    // The same labels at a wider width, where they no longer crowd.
    Object.assign(dec, { left: 180, right: 203 });
    fitMonthLabels(root);

    expect(crowded(root)).toEqual([]);
  });

  it("leaves labels alone when the newest runs on to the right", () => {
    const root = grid([
      { text: "Nov", box: { left: 136, right: 160 } },
      { text: "Dec", box: { left: 150, right: 173 } },
    ]);

    fitMonthLabels(root);

    expect(crowded(root)).toEqual([]);
  });
});
