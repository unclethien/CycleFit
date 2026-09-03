import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppearanceSync } from "@/features/ui/appearance-sync";
import { PREPAINT_SCRIPT } from "@/features/ui/prepaint-script";
import {
  ACCENT_STORAGE_KEY,
  THEME_STORAGE_KEY,
  applyAppearance,
  readStoredAppearance,
} from "@/features/ui/theme";
import { ACCENTS, THEMES } from "@/lib/settings/appearance";

/**
 * Three pieces have to agree for a theme to survive a reload without a flash:
 * `applyAppearance` writes the mirror, the inline script reads it before first
 * paint, and `AppearanceSync` reconciles with the account afterwards. Pinned
 * here together, against the same storage keys and attribute names.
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
  it("paints the attributes and the chrome colour, and mirrors the choice", () => {
    applyAppearance({ theme: "light", accent: "sky" });

    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.dataset.accent).toBe("sky");
    expect(meta().content).toBe("#f2f2f7");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");
    expect(localStorage.getItem(ACCENT_STORAGE_KEY)).toBe("sky");
    expect(readStoredAppearance()).toEqual({ theme: "light", accent: "sky" });
  });

  it("previews without touching the mirror when asked", () => {
    applyAppearance({ theme: "light", accent: "sky" });
    applyAppearance({ theme: "dark", accent: "red" }, { mirror: false });

    expect(document.documentElement.dataset.accent).toBe("red");
    expect(readStoredAppearance()).toEqual({ theme: "light", accent: "sky" });
  });

  it("falls back to the defaults for a mirror that names no known theme or accent", () => {
    localStorage.setItem(THEME_STORAGE_KEY, "sepia");
    localStorage.setItem(ACCENT_STORAGE_KEY, "chartreuse");
    expect(readStoredAppearance()).toEqual({ theme: "dark", accent: "lime" });
  });
});

describe("the pre-paint script", () => {
  it("re-applies the mirrored choice before React runs", () => {
    applyAppearance({ theme: "light", accent: "violet" });
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.accent;
    meta().content = "";

    runPrepaint();

    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.dataset.accent).toBe("violet");
    expect(meta().content).toBe("#f2f2f7");
  });

  it("accepts exactly the themes and accents the stylesheet has blocks for", () => {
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
    expect(new TextEncoder().encode(PREPAINT_SCRIPT).length).toBeLessThanOrEqual(350);
  });

  it("paints the defaults, and does not throw, when storage is unavailable", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(() => runPrepaint()).not.toThrow();
    // Nothing was set: the server-rendered defaults on <html> stand.
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });
});

describe("AppearanceSync", () => {
  it("applies the account's choice once the preferences read lands", async () => {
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
  });

  it("leaves the mirrored choice alone when the read fails", async () => {
    applyAppearance({ theme: "light", accent: "sky" });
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
