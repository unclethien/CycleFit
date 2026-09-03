/**
 * Theme and accent — the two appearance choices stored on the profile.
 *
 * Browser-safe on purpose (no Drizzle, no `server-only`): the pre-paint script,
 * the Settings form and the Route Handler all read these tuples, and the
 * schema's check constraints are built from the same arrays, so the database,
 * the validator and the UI cannot drift apart.
 *
 * The accent names are openGym's (`docs/DESIGN_SYSTEM.md` §1): each one is a
 * `[data-accent]` block in `globals.css` that swaps `--acc`, `--acc-2` and
 * `--on-acc`. Nothing here is a colour value — the CSS owns those.
 */

export const THEMES = ["dark", "light"] as const;
export type Theme = (typeof THEMES)[number];

export const ACCENTS = [
  "lime",
  "sky",
  "orange",
  "violet",
  "pink",
  "red",
  "teal",
  "gold",
] as const;
export type Accent = (typeof ACCENTS)[number];

export const DEFAULT_THEME: Theme = "dark";
export const DEFAULT_ACCENT: Accent = "lime";

export const THEME_LABELS: Record<Theme, string> = {
  dark: "Dark",
  light: "Light",
};

export const ACCENT_LABELS: Record<Accent, string> = {
  lime: "Lime",
  sky: "Sky",
  orange: "Orange",
  violet: "Violet",
  pink: "Pink",
  red: "Red",
  teal: "Teal",
  gold: "Gold",
};

/**
 * What the browser chrome is painted while the app is open (`theme-color`).
 * Matches `--bg` for each theme so the status bar and the page read as one
 * surface on an installed PWA.
 */
export const THEME_COLORS: Record<Theme, string> = {
  dark: "#000000",
  light: "#f2f2f7",
};

export function isTheme(value: unknown): value is Theme {
  return typeof value === "string" && (THEMES as readonly string[]).includes(value);
}

export function isAccent(value: unknown): value is Accent {
  return typeof value === "string" && (ACCENTS as readonly string[]).includes(value);
}
