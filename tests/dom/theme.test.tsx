import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppearanceSync } from "@/features/ui/appearance-sync";
import { PREPAINT_SCRIPT } from "@/features/ui/prepaint-script";
import {
  ACCENT_STORAGE_KEY,
  APPEARANCE_OWNER_STORAGE_KEY,
  THEME_STORAGE_KEY,
  applyAppearance,
  readStoredAppearance,
} from "@/features/ui/theme";
import { ACCENTS, THEMES } from "@/lib/settings/appearance";

import { bindFakeAccount, type FakeAccount } from "../fixtures/fake-account";

/**
 * Three pieces have to agree for a theme to survive a reload without a flash:
 * `applyAppearance` writes the mirror, the inline script reads it before first
 * paint, and `AppearanceSync` reconciles with the account afterwards. Pinned
 * here together, against the same storage keys and attribute names.
 *
 * The mirror is one account's choice on a device others may sign in to, so it
 * records whose it is and the script paints it only under that account's
 * companion cookie.
 */

function meta(): HTMLMetaElement {
  let element = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!element) {
    element = document.createElement("meta");
    element.name = "theme-color";
    document.head.appendChild(element);
  }
  return element;
}

function setCookie(owner: string | null): void {
  document.cookie =
    owner === null
      ? "cyclefit_user=; max-age=0; path=/"
      : `cyclefit_user=${owner}; path=/`;
}

function runPrepaint(): void {
  new Function(PREPAINT_SCRIPT)();
}

beforeEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.accent;
  meta().content = "";
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("applyAppearance", () => {
  it("paints the attributes and the chrome colour, and mirrors the choice for its account", () => {
    applyAppearance({ theme: "light", accent: "sky" }, { mirrorFor: "user-a" });

    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.dataset.accent).toBe("sky");
    expect(meta().content).toBe("#f2f2f7");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");
    expect(localStorage.getItem(ACCENT_STORAGE_KEY)).toBe("sky");
    expect(localStorage.getItem(APPEARANCE_OWNER_STORAGE_KEY)).toBe("user-a");
    expect(readStoredAppearance("user-a")).toEqual({ theme: "light", accent: "sky" });
  });

  it("previews without touching the mirror unless told whose choice it is", () => {
    applyAppearance({ theme: "light", accent: "sky" }, { mirrorFor: "user-a" });
    applyAppearance({ theme: "dark", accent: "red" });
    applyAppearance({ theme: "dark", accent: "teal" }, { mirrorFor: null });

    expect(document.documentElement.dataset.accent).toBe("teal");
    expect(readStoredAppearance("user-a")).toEqual({ theme: "light", accent: "sky" });
  });

  it("falls back to the defaults for a mirror that names no known theme or accent", () => {
    localStorage.setItem(APPEARANCE_OWNER_STORAGE_KEY, "user-a");
    localStorage.setItem(THEME_STORAGE_KEY, "sepia");
    localStorage.setItem(ACCENT_STORAGE_KEY, "chartreuse");
    expect(readStoredAppearance("user-a")).toEqual({ theme: "dark", accent: "lime" });
  });

  it("gives another account, nobody, or an unowned mirror the defaults", () => {
    applyAppearance({ theme: "light", accent: "sky" }, { mirrorFor: "user-a" });

    expect(readStoredAppearance("user-b")).toEqual({ theme: "dark", accent: "lime" });
    expect(readStoredAppearance(null)).toEqual({ theme: "dark", accent: "lime" });

    // A mirror written before it recorded its account could be anyone's.
    localStorage.removeItem(APPEARANCE_OWNER_STORAGE_KEY);
    expect(readStoredAppearance("user-a")).toEqual({ theme: "dark", accent: "lime" });
  });
});

describe("the pre-paint script", () => {
  afterEach(() => {
    setCookie(null);
  });

  it("re-applies the mirrored choice before React runs, for the account that saved it", () => {
    applyAppearance({ theme: "light", accent: "violet" }, { mirrorFor: "user-a" });
    setCookie("user-a");
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.accent;
    meta().content = "";

    runPrepaint();

    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.dataset.accent).toBe("violet");
    expect(meta().content).toBe("#f2f2f7");
  });

  it("paints the defaults when the signed-in account is not the one that saved the mirror", () => {
    applyAppearance({ theme: "light", accent: "violet" }, { mirrorFor: "user-a" });

    setCookie("user-b");
    runPrepaint();
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.dataset.accent).toBe("lime");
    expect(meta().content).toBe("#000000");

    // Signed out: the sign-in page is nobody's, so it is not A's either.
    applyAppearance({ theme: "light", accent: "violet" });
    setCookie(null);
    runPrepaint();
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.dataset.accent).toBe("lime");

    // A mirror from before it recorded its account.
    localStorage.removeItem(APPEARANCE_OWNER_STORAGE_KEY);
    setCookie("user-a");
    runPrepaint();
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("reads an encoded companion cookie the way the app does", () => {
    applyAppearance({ theme: "light", accent: "sky" }, { mirrorFor: "user a+1" });
    document.cookie = `other=1; path=/`;
    document.cookie = `cyclefit_user=${encodeURIComponent("user a+1")}; path=/`;

    runPrepaint();

    expect(document.documentElement.dataset.accent).toBe("sky");
    document.cookie = "other=; max-age=0; path=/";
  });

  it("accepts exactly the themes and accents the stylesheet has blocks for", () => {
    localStorage.setItem(APPEARANCE_OWNER_STORAGE_KEY, "user-a");
    setCookie("user-a");
    for (const accent of ACCENTS) {
      localStorage.setItem(ACCENT_STORAGE_KEY, accent);
      runPrepaint();
      expect(document.documentElement.dataset.accent).toBe(accent);
    }
    for (const theme of THEMES) {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
      runPrepaint();
      expect(document.documentElement.dataset.theme).toBe(theme);
    }

    localStorage.setItem(THEME_STORAGE_KEY, "sepia");
    localStorage.setItem(ACCENT_STORAGE_KEY, "chartreuse");
    runPrepaint();
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.dataset.accent).toBe("lime");
    expect(meta().content).toBe("#000000");
  });

  it("stays small enough to sit inline in every page's head", () => {
    expect(new TextEncoder().encode(PREPAINT_SCRIPT).length).toBeLessThanOrEqual(512);
  });

  it("paints the defaults, and does not throw, when storage is unavailable", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(() => runPrepaint()).not.toThrow();
    // Nothing was set: the server-rendered defaults on <html> stand.
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });
});

describe("AppearanceSync", () => {
  let account: FakeAccount;

  beforeEach(() => {
    account = bindFakeAccount("user-a");
  });

  afterEach(() => {
    account.unbind();
  });

  it("applies the account's choice once the preferences read lands, and mirrors it as that account's", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({ preferences: { theme: "light", accent: "teal" } }),
            {
              status: 200,
              headers: { "content-type": "application/json" },
            },
          ),
        ),
      ),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <AppearanceSync />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(document.documentElement.dataset.theme).toBe("light"));
    expect(document.documentElement.dataset.accent).toBe("teal");
    expect(localStorage.getItem(ACCENT_STORAGE_KEY)).toBe("teal");
    expect(localStorage.getItem(APPEARANCE_OWNER_STORAGE_KEY)).toBe("user-a");
  });

  it("leaves the mirrored choice alone when the read fails", async () => {
    applyAppearance({ theme: "light", accent: "sky" }, { mirrorFor: "user-a" });
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({ error: { code: "unauthorized", message: "no" } }),
            {
              status: 401,
              headers: { "content-type": "application/json" },
            },
          ),
        ),
      ),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <AppearanceSync />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.dataset.accent).toBe("sky");
  });
});
