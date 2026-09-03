import {
  ACCENTS,
  DEFAULT_ACCENT,
  DEFAULT_THEME,
  THEME_COLORS,
} from "@/lib/settings/appearance";

import { ACCENT_STORAGE_KEY, THEME_STORAGE_KEY } from "./theme";

/**
 * Runs inline in `<head>` before first paint (PWA.md §1): re-applies the theme
 * and accent this browser last saw, so a light-theme user never gets a black
 * flash and a sky user never a lime one. `theme.ts` mirrors every saved choice
 * into the two storage keys; the values are validated against the same lists
 * the stylesheet has blocks for. Built from the constants so the script cannot
 * drift from them, and kept to plain ES5 so no browser chokes before React
 * has a chance to. Its size is pinned in `tests/dom/theme.test.tsx`.
 */
export const PREPAINT_SCRIPT = [
  "(function(){try{",
  "var d=document,h=d.documentElement,s=localStorage,",
  `l=s[${JSON.stringify(THEME_STORAGE_KEY)}]==="light",`,
  `a=s[${JSON.stringify(ACCENT_STORAGE_KEY)}],`,
  "m=d.querySelector('meta[name=theme-color]');",
  `h.dataset.theme=l?"light":${JSON.stringify(DEFAULT_THEME)};`,
  `h.dataset.accent=/^(${ACCENTS.join("|")})$/.test(a)?a:${JSON.stringify(DEFAULT_ACCENT)};`,
  `if(m)m.content=l?${JSON.stringify(THEME_COLORS.light)}:${JSON.stringify(THEME_COLORS.dark)}`,
  "}catch(e){}})()",
].join("");
