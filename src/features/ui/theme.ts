/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/App.jsx `applyPrefs`), licensed AGPL-3.0-or-later; see NOTICE.md.
 * Adapted: a localStorage mirror so the root layout's pre-paint script can
 * apply the last choice before React runs (docs/PWA.md).
 */
import {
  DEFAULT_ACCENT,
  DEFAULT_THEME,
  THEME_COLORS,
  isAccent,
  isTheme,
  type Accent,
  type Theme,
} from "@/lib/settings/appearance";

export type Appearance = { theme: Theme; accent: Accent };

export const THEME_STORAGE_KEY = "cyclefit.theme";
export const ACCENT_STORAGE_KEY = "cyclefit.accent";

export const DEFAULT_APPEARANCE: Appearance = {
  theme: DEFAULT_THEME,
  accent: DEFAULT_ACCENT,
};

/**
 * Paint a theme and accent: the two `data-*` attributes the stylesheet keys
 * on, and the browser chrome colour. `mirror: false` is for a live preview
 * that has not been saved yet, so a reload still shows the stored choice.
 */
export function applyAppearance(
  { theme, accent }: Appearance,
  { mirror = true }: { mirror?: boolean } = {},
): void {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.dataset.accent = accent;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) meta.content = THEME_COLORS[theme];
  if (!mirror) return;
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
    localStorage.setItem(ACCENT_STORAGE_KEY, accent);
  } catch {
    // Private mode or a full quota: the profile still has the answer.
  }
}

/** The mirrored choice, or the defaults when nothing valid is stored. */
export function readStoredAppearance(): Appearance {
  try {
    const theme = localStorage.getItem(THEME_STORAGE_KEY);
    const accent = localStorage.getItem(ACCENT_STORAGE_KEY);
    return {
      theme: isTheme(theme) ? theme : DEFAULT_THEME,
      accent: isAccent(accent) ? accent : DEFAULT_ACCENT,
    };
  } catch {
    return DEFAULT_APPEARANCE;
  }
}
