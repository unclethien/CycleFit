/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/App.jsx `applyPrefs`), licensed AGPL-3.0-or-later; see NOTICE.md.
 * Adapted: a localStorage mirror so the root layout's pre-paint script can
 * apply the last choice before React runs (docs/PWA.md), kept for one account.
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
/**
 * Whose choice the mirror holds. A device is shared by whoever signs in to it,
 * and the mirror is painted before anyone is asked who that is, so it is
 * painted only when the companion cookie names the account that saved it.
 */
export const APPEARANCE_OWNER_STORAGE_KEY = "cyclefit.appearance-owner";

export const DEFAULT_APPEARANCE: Appearance = {
  theme: DEFAULT_THEME,
  accent: DEFAULT_ACCENT,
};

/**
 * Paint a theme and accent: the two `data-*` attributes the stylesheet keys
 * on, and the browser chrome colour.
 *
 * Mirrored for the pre-paint script only when `mirrorFor` names the account
 * whose saved choice this is. Without it — a live preview that has not been
 * saved, or a repaint of what is already stored — a reload still shows the
 * stored choice.
 */
export function applyAppearance(
  { theme, accent }: Appearance,
  { mirrorFor = null }: { mirrorFor?: string | null } = {},
): void {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.dataset.accent = accent;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) meta.content = THEME_COLORS[theme];
  if (mirrorFor === null || mirrorFor === "") return;
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
    localStorage.setItem(ACCENT_STORAGE_KEY, accent);
    localStorage.setItem(APPEARANCE_OWNER_STORAGE_KEY, mirrorFor);
  } catch {
    // Private mode or a full quota: the profile still has the answer.
  }
}

/**
 * The mirrored choice when it is `ownerId`'s, or the defaults: for nobody, for
 * another account, for a mirror that records no account, and when nothing
 * valid is stored.
 */
export function readStoredAppearance(ownerId: string | null): Appearance {
  if (ownerId === null) return DEFAULT_APPEARANCE;
  try {
    if (localStorage.getItem(APPEARANCE_OWNER_STORAGE_KEY) !== ownerId) {
      return DEFAULT_APPEARANCE;
    }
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
