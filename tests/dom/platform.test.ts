import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  isAndroid,
  isStandalone,
  useDisplayMode,
  usePlatform,
} from "@/features/pwa/platform";

/**
 * The browser facts the install screens branch on.
 *
 * Getting one wrong is not cosmetic: the wrong branch tells a person to find a
 * menu item their browser does not have, and a missed standalone check shows
 * install steps inside the installed app.
 *
 * `isIos` keeps its own coverage in tests/unit — it is pure, and the iPad case
 * it exists for needs no DOM.
 */

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const ANDROID =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36";
const DESKTOP =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

/** jsdom defines `navigator` on the window itself, so the stub is put back, not deleted. */
const realNavigator = Object.getOwnPropertyDescriptor(window, "navigator");

function stubNavigator(userAgent: string, extra: Record<string, unknown> = {}): void {
  Object.defineProperty(window, "navigator", {
    value: { userAgent, maxTouchPoints: 5, ...extra },
    configurable: true,
  });
}

/** jsdom has no matchMedia, and every check here goes through one. */
function stubDisplayMode(standalone: boolean): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: standalone,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
}

afterEach(() => {
  if (realNavigator) Object.defineProperty(window, "navigator", realNavigator);
  vi.unstubAllGlobals();
});

describe("isAndroid", () => {
  it("detects Android from its user agent", () => {
    stubNavigator(ANDROID);
    expect(isAndroid()).toBe(true);
  });

  it("leaves an iPhone to the Share-sheet path", () => {
    stubNavigator(IPHONE);
    expect(isAndroid()).toBe(false);
  });
});

describe("isStandalone", () => {
  it("is true when the display-mode query matches", () => {
    stubNavigator(ANDROID);
    stubDisplayMode(true);
    expect(isStandalone()).toBe(true);
  });

  it("is true for the non-standard iOS flag, which predates the query", () => {
    stubNavigator(IPHONE, { standalone: true });
    stubDisplayMode(false);
    expect(isStandalone()).toBe(true);
  });

  it("is false in an ordinary browser tab", () => {
    stubNavigator(IPHONE, { standalone: false });
    stubDisplayMode(false);
    expect(isStandalone()).toBe(false);
  });
});

describe("useDisplayMode", () => {
  it("reports the installed app", () => {
    stubNavigator(ANDROID);
    stubDisplayMode(true);

    const { result } = renderHook(() => useDisplayMode());

    expect(result.current).toBe("standalone");
  });

  it("reports a browser tab", () => {
    stubNavigator(ANDROID);
    stubDisplayMode(false);

    const { result } = renderHook(() => useDisplayMode());

    expect(result.current).toBe("browser");
  });
});

describe("usePlatform", () => {
  it("names the device family the steps are written for", () => {
    stubNavigator(IPHONE);
    stubDisplayMode(false);

    expect(renderHook(() => usePlatform()).result.current).toBe("ios");

    stubNavigator(ANDROID);
    expect(renderHook(() => usePlatform()).result.current).toBe("android");

    stubNavigator(DESKTOP, { maxTouchPoints: 0 });
    expect(renderHook(() => usePlatform()).result.current).toBe("other");
  });
});
