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

  const header = root.querySelector<HTMLElement>(".nx-workhdr");
  const headerBottom = header?.getBoundingClientRect().bottom ?? 0;
  const headTop = unit.getBoundingClientRect().top;
  if (headTop >= headerBottom && headTop <= window.innerHeight * COMFORT_BAND) return;

  const bar = root.querySelector<HTMLElement>(".nx-focusbar");
  // Only its Previous and Next: the list button hands focus back to itself when
  // the sheet closes, and a jump from the list is a move to the unit.
  const fromBar =
    bar !== null && document.activeElement?.closest("[data-focus-step]") != null;
  const anchorTop = (fromBar ? bar : unit).getBoundingClientRect().top;
  const clearance = (header?.getBoundingClientRect().height ?? 0) + GAP_PX;
  const top = Math.max(0, anchorTop + window.scrollY - clearance);
  window.scrollTo({ top, behavior: prefersReducedMotion() ? "auto" : "smooth" });
}
