import { afterEach, describe, expect, it } from "vitest";

import { isIos } from "@/features/pwa/install-guidance";

/**
 * Which install copy a device gets. Getting this wrong is not cosmetic: the
 * wrong branch tells the user to look for a browser menu item that does not
 * exist on their device, and an uninstalled PWA does not get the storage
 * exemptions an offline workout log depends on (PWA.md §3).
 */

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
// Since iPadOS 13, Safari requests desktop sites by default and reports this.
const IPADOS =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15";
const MAC = IPADOS;
const ANDROID =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36";

function stubNavigator(userAgent: string, maxTouchPoints: number): void {
  Object.defineProperty(globalThis, "window", {
    value: { navigator: { userAgent, maxTouchPoints } },
    configurable: true,
    writable: true,
  });
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, "window");
});

describe("isIos", () => {
  it("detects an iPhone from its user agent", () => {
    stubNavigator(IPHONE, 5);
    expect(isIos()).toBe(true);
  });

  it("detects an iPad despite its Macintosh user agent", () => {
    // The UA test alone reports false here, so the iPad was shown the generic
    // "look in your browser menu" copy for a menu Safari does not have.
    stubNavigator(IPADOS, 5);
    expect(isIos()).toBe(true);
  });

  it("does not mistake a real Mac for a touch device", () => {
    // A trackpad is not a touch screen: desktop Safari reports 0.
    stubNavigator(MAC, 0);
    expect(isIos()).toBe(false);
  });

  it("leaves Android on the installable-prompt path", () => {
    stubNavigator(ANDROID, 5);
    expect(isIos()).toBe(false);
  });

  it("is false during server rendering, where there is no window", () => {
    expect(isIos()).toBe(false);
  });
});
