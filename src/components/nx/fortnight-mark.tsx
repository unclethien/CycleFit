/**
 * The app's mark: one fortnight of training, two weeks of seven days, each a
 * square shaded by how much work it held, the way the training graph draws
 * them. It depends on no letter of the name, which may still change.
 *
 * The same pattern is drawn in `assets/icon.svg`, `assets/icon-maskable.svg`
 * and `assets/splash.svg`; change it there too. Here the shades come from the
 * ramp tokens, so the mark follows the account's accent and theme.
 */

/** Level 0 is a rest day; 1 to 4 climb the ramp. Rows are weeks, Sun to Sat. */
export const FORTNIGHT = [
  [0, 3, 4, 0, 2, 4, 0],
  [0, 4, 2, 0, 3, 4, 1],
] as const;

const CELL = 10;
const GAP = 3;
const WIDTH = 7 * CELL + 6 * GAP;
const HEIGHT = 2 * CELL + GAP;

export function FortnightMark({ className }: { className?: string }) {
  return (
    <svg
      className={className ? `nx-mark ${className}` : "nx-mark"}
      // Half a unit of margin so a rest day's outline is not clipped at the edge.
      viewBox={`-0.5 -0.5 ${String(WIDTH + 1)} ${String(HEIGHT + 1)}`}
      aria-hidden="true"
      focusable="false"
    >
      {FORTNIGHT.map((week, row) =>
        week.map((level, day) => (
          <rect
            key={`${String(row)}-${String(day)}`}
            x={day * (CELL + GAP)}
            y={row * (CELL + GAP)}
            width={CELL}
            height={CELL}
            rx={2}
            data-level={level}
          />
        )),
      )}
    </svg>
  );
}
