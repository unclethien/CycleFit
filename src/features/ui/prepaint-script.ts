import { USER_COOKIE_NAME } from "@/lib/auth/user-cookie";
import {
  ACCENTS,
  DEFAULT_ACCENT,
  DEFAULT_THEME,
  THEME_COLORS,
} from "@/lib/settings/appearance";

import {
  ACCENT_STORAGE_KEY,
  APPEARANCE_OWNER_STORAGE_KEY,
  THEME_STORAGE_KEY,
} from "./theme";

/**
 * Runs inline in `<head>` before first paint (PWA.md §1): re-applies the theme
 * and accent this browser last saw, so a light-theme user never gets a black
 * flash and a sky user never a lime one. `theme.ts` mirrors every saved choice
 * into the storage keys; the values are validated against the same lists the
 * stylesheet has blocks for. Built from the constants so the script cannot
 * drift from them, and kept to plain ES5 so no browser chokes before React
 * has a chance to. Its size is pinned in `tests/dom/theme.test.tsx`.
 *
 * The mirror is one account's, on a device anyone may sign in to. It is
 * painted only when the companion cookie — the same hint the account provider
 * starts from — names the account that saved it; anyone else, and a signed-out
 * page, gets the defaults until their own profile is read. Storage is read
 * before the cookie is compared, so a browser that refuses storage throws here
 * and leaves the server's defaults on `<html>` untouched.
 */
export const PREPAINT_SCRIPT = [
  "(function(){try{",
  "var d=document,h=d.documentElement,s=localStorage,",
  `t=s[${JSON.stringify(THEME_STORAGE_KEY)}],`,
  `a=s[${JSON.stringify(ACCENT_STORAGE_KEY)}],`,
  `o=s[${JSON.stringify(APPEARANCE_OWNER_STORAGE_KEY)}],`,
  `c=/(?:^|;\\s*)${USER_COOKIE_NAME}=([^;]+)/.exec(d.cookie),`,
  "k=!!c&&decodeURIComponent(c[1])===o,",
  'l=k&&t==="light",',
  "m=d.querySelector('meta[name=theme-color]');",
  `h.dataset.theme=l?"light":${JSON.stringify(DEFAULT_THEME)};`,
  `h.dataset.accent=k&&/^(${ACCENTS.join("|")})$/.test(a)?a:${JSON.stringify(DEFAULT_ACCENT)};`,
  `if(m)m.content=l?${JSON.stringify(THEME_COLORS.light)}:${JSON.stringify(THEME_COLORS.dark)}`,
  "}catch(e){}})()",
].join("");
