/**
 * Theme and accent — the two appearance choices stored on the profile.
 *
 * Browser-safe on purpose (no Drizzle, no `server-only`): the pre-paint script,
 * the Settings form and the Route Handler all read these tuples, and the
 * schema's check constraints are built from the same arrays, so the database,
 * the validator and the UI cannot drift apart.
 *
 * Each accent is a `[data-accent]` block in `world.css` that re-tunes the
 * contribution ramp; the names are stored on profiles and kept as they are.
 * The CSS owns the colour values, except the browser chrome's below.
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
 * Matches the world's ground (`--nx-bg`) for each theme so the status bar and
 * the page read as one surface on an installed PWA.
 */
export const THEME_COLORS: Record<Theme, string> = {
  dark: "#0d1117",
  light: "#fcfcfd",
};

export function isTheme(value: unknown): value is Theme {
  return typeof value === "string" && (THEMES as readonly string[]).includes(value);
}

export function isAccent(value: unknown): value is Accent {
  return typeof value === "string" && (ACCENTS as readonly string[]).includes(value);
}
