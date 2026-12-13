import { useLayoutEffect, type RefObject } from "react";

/** The least room between two month labels, as the stylesheet checks it. */
export const MONTH_LABEL_GAP_PX = 4;

/**
 * The newest month always keeps its label. In the last two columns that label
 * ends at its column (`data-end`) and so reaches back over the columns before
 * it; when it comes closer than `MONTH_LABEL_GAP_PX` to the label before it,
 * that earlier label gives way (`data-crowded`, hidden by the stylesheet). It
 * is measured, not assumed, so at a width where both fit both show.
 *
 * Works on any grid of `.nx-graph-month` labels: Today's graph and the Stats
 * heatmap draw the same row.
 */
export function fitMonthLabels(grid: HTMLElement): void {
  const labels = Array.from(grid.querySelectorAll<HTMLElement>(".nx-graph-month"));
  for (const label of labels) delete label.dataset.crowded;

  const shown = labels.filter((label) => (label.textContent ?? "") !== "");
  const newest = shown.at(-1);
  const before = shown.at(-2);
  if (newest === undefined || before === undefined) return;
  if (newest.dataset.end === undefined) return;

  const newestBox = textBox(newest);
  const beforeBox = textBox(before);
  if (newestBox === null || beforeBox === null) return;
  if (newestBox.left - beforeBox.right < MONTH_LABEL_GAP_PX) {
    before.dataset.crowded = "true";
  }
}

/**
 * Fits the month labels of the grid in `ref` before it paints, again whenever
 * the grid changes size, once the web font has loaded, and whenever `labels`
 * (the grid's columns) change.
 */
export function useMonthLabelFit(
  ref: RefObject<HTMLElement | null>,
  labels: unknown,
): void {
  useLayoutEffect(() => {
    const grid = ref.current;
    if (grid === null) return;
    const fit = () => fitMonthLabels(grid);
    fit();

    let live = true;
    void document.fonts?.ready.then(() => {
      if (live) fit();
    });
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    observer?.observe(grid);
    return () => {
      live = false;
      observer?.disconnect();
    };
  }, [ref, labels]);
}

/** Where a label's text is drawn, which can be wider than its column. */
function textBox(label: HTMLElement): { left: number; right: number } | null {
  const range = document.createRange();
  range.selectNodeContents(label);
  if (typeof range.getBoundingClientRect !== "function") return null;
  const box = range.getBoundingClientRect();
  return { left: box.left, right: box.right };
}
