/**
 * Takes the logger to the exercise it has just moved to.
 *
 * The units are one stable tree whose visibility moves (`WorkoutExerciseList`),
 * so after Next the old card is `hidden` with the button that had focus inside
 * it, and the page keeps the scroll position of a long card: the new unit would
 * open mid-card with its first set above the fold. This puts the unit's head
 * just under the sticky header and, when focus was lost with the old card, hands
 * it to the new heading, so a keyboard or VoiceOver user lands on the new
 * exercise instead of on the document.
 *
 * When the move came from the focus bar (focus is still on its Previous or Next),
 * the bar is what is kept in view instead: it is not sticky and sits above the
 * list, so putting the unit's head under the header would scroll the very
 * buttons that were just pressed off the screen and leave Next out of reach. And
 * when the head is already comfortably on screen there is nothing to scroll to.
 *
 * Focus that is still somewhere real is left where it is: the bar's Previous
 * and Next buttons stay under the finger that pressed them, and a list sheet
 * hands focus back to the control that opened it as it closes.
 *
 * Called after the render that unhid the unit. Smooth scrolling is a courtesy
 * and is dropped when the phone asks for less motion.
 *
 * `revealOnward` does the same for the way on from an exercise that has just
 * folded, which would otherwise leave focus in the hidden body and the next
 * step off the screen.
 */

/** Space left between the sticky header and the unit's top edge. */
const GAP_PX = 8;

/** A head above this share of the viewport's height is already easy to read. */
const COMFORT_BAND = 0.4;

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

function prefersReducedMotion(): boolean {
  // Older engines (and the test DOM) have no `matchMedia`; they get the smooth default.
  return typeof window.matchMedia === "function"
    ? window.matchMedia(REDUCED_MOTION).matches
    : false;
}

/** Focus is lost when it fell to the document, or sits in the card that was hidden. */
function focusIsLost(): boolean {
  const active = document.activeElement;
  return (
    active === null || active === document.body || active.closest("[hidden]") !== null
  );
}

export function revealUnit(root: HTMLElement): void {
  const unit = root.querySelector<HTMLElement>(".nx-exlist > li:not([hidden])");
  if (unit === null) return;

  // Without letting the browser scroll for it: it would put the heading at the
  // edge of the viewport, under the header.
  if (focusIsLost())
    unit.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });

  const header = stuckHeader(root);
  const headerBottom = header?.getBoundingClientRect().bottom ?? 0;
  const headTop = unit.getBoundingClientRect().top;
  if (headTop >= headerBottom && headTop <= window.innerHeight * COMFORT_BAND) return;

  const bar = root.querySelector<HTMLElement>(".nx-focusbar");
  // Only its Previous and Next: the list button hands focus back to itself when
  // the sheet closes, and a jump from the list is a move to the unit.
  const fromBar =
    bar !== null && document.activeElement?.closest("[data-focus-step]") != null;
  scrollUnder(fromBar ? bar : unit, header);
}

/**
 * Hands the way on from an exercise that has just folded to the lifter: focus
 * goes to the control (Next exercise, or Finish workout on the last one), and
 * when it is not already on screen the folded card's head comes to rest under
 * the header, with the control right below it.
 *
 * Only when focus was lost with the folding body, or is still in `scope` (the
 * folding card): a fold caused by a tick somewhere else, a superset partner's
 * included, must not take focus from that tick. The control may also be the cue to a
 * superset partner, for a partner that folds with no way on of its own.
 */
export function revealOnward(scope: HTMLElement, control: HTMLElement): void {
  const active = document.activeElement;
  if (!focusIsLost() && (active === null || !scope.contains(active))) return;
  const card = control.closest<HTMLElement>(".nx-ex") ?? scope;

  control.focus({ preventScroll: true });

  const header = stuckHeader(document);
  const headerBottom = header?.getBoundingClientRect().bottom ?? 0;
  const bottomClearance =
    parseFloat(getComputedStyle(document.documentElement).scrollPaddingBottom) || 0;
  const { top, bottom } = control.getBoundingClientRect();
  if (top >= headerBottom && bottom <= window.innerHeight - bottomClearance) return;

  scrollUnder(card, header);
}

/**
 * Takes the lifter to a superset partner's next open set, from the cue on the
 * card they just ticked: its first field takes focus, and when the row is not
 * already clear of the header and the dock it comes to rest under the header.
 *
 * Only ever on a tap of the cue. The logger does not scroll by itself after a
 * tick, so a correction to the set just ticked is never moved off the screen.
 */
export function revealSetRow(setId: string): void {
  const row = document.querySelector<HTMLElement>(`[data-testid="set-row-${setId}"]`);
  if (row === null) return;

  row
    .querySelector<HTMLElement>("input:not([disabled]), button:not([disabled])")
    ?.focus({ preventScroll: true });

  const header = stuckHeader(document);
  const headerBottom = header?.getBoundingClientRect().bottom ?? 0;
  const bottomClearance =
    parseFloat(getComputedStyle(document.documentElement).scrollPaddingBottom) || 0;
  const { top, bottom } = row.getBoundingClientRect();
  if (top >= headerBottom && bottom <= window.innerHeight - bottomClearance) return;

  scrollUnder(row, header);
}

/**
 * The workout header, while it covers the top of the screen. On a short screen
 * (a phone held sideways) the stylesheet lets it scroll away with the page, and
 * then nothing covers the top: what is in view is measured from the viewport.
 */
function stuckHeader(root: ParentNode): HTMLElement | null {
  const header = root.querySelector<HTMLElement>(".nx-workhdr");
  return header !== null && getComputedStyle(header).position === "sticky"
    ? header
    : null;
}

/**
 * Scrolls the page so `anchor`'s top edge sits just under the sticky header,
 * or just under the top of the screen when no header is stuck there.
 */
function scrollUnder(anchor: HTMLElement, header: HTMLElement | null): void {
  const anchorTop = anchor.getBoundingClientRect().top;
  const clearance = (header?.getBoundingClientRect().height ?? 0) + GAP_PX;
  const top = Math.max(0, anchorTop + window.scrollY - clearance);
  window.scrollTo({ top, behavior: prefersReducedMotion() ? "auto" : "smooth" });
}
