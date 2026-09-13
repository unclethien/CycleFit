import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import { DISMISSED_KEY } from "@/features/pwa/install-guidance";
import { InstallWalkthrough } from "@/features/pwa/install-walkthrough";

/**
 * The install screen a new account lands on.
 *
 * What is worth pinning is the branching, because every branch is a promise
 * about a device: an iPhone is told about the Share sheet and that the Home
 * Screen app opens signed out, an Android is offered the browser's own prompt
 * only when the browser actually handed one over, and the installed app never
 * sees the screen at all.
 */

const router = { push: vi.fn(), replace: vi.fn() };

vi.mock("next/navigation", () => ({ useRouter: () => router }));

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const ANDROID =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36";
const DESKTOP =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

/**
 * jsdom's own `navigator`, put back after each test.
 *
 * Deleting the stub is not enough: jsdom defines `navigator` as an own
 * property of the window, so a delete leaves the window without one and the
 * next `userEvent.setup()` — which reads `navigator.clipboard` — throws.
 */
const realNavigator = Object.getOwnPropertyDescriptor(window, "navigator");

function stubDevice(userAgent: string, options: { standalone?: boolean } = {}): void {
  Object.defineProperty(window, "navigator", {
    value: { userAgent, maxTouchPoints: userAgent === DESKTOP ? 0 : 5 },
    configurable: true,
  });

  // jsdom has no matchMedia, and the standalone check goes through one.
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: options.standalone === true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
}

/** Chrome offering the page its install prompt, with a spy behind it. */
function fireInstallPrompt(): Mock {
  const prompt = vi.fn().mockResolvedValue(undefined);
  const event = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
    prompt,
  });

  act(() => {
    window.dispatchEvent(event);
  });

  return prompt;
}

beforeEach(() => {
  router.push.mockClear();
  router.replace.mockClear();
  window.localStorage.clear();
});

afterEach(() => {
  if (realNavigator) Object.defineProperty(window, "navigator", realNavigator);
  vi.unstubAllGlobals();
});

describe("install walkthrough", () => {
  it("gives an iPhone the Share-sheet steps and the signed-out warning", () => {
    stubDevice(IPHONE);
    render(<InstallWalkthrough />);

    expect(screen.getByTestId("install-steps-ios")).toBeDefined();
    expect(screen.queryByTestId("install-steps-android")).toBeNull();
    expect(screen.getByText(/Add to Home Screen/)).toBeDefined();
    expect(screen.getByText(/The Home Screen app opens signed out/)).toBeDefined();

    // iOS never fires `beforeinstallprompt`, so a button that claims to install
    // would be a button that does nothing.
    expect(screen.queryByTestId("install-native-button")).toBeNull();
  });

  it("gives Android the menu steps until the browser offers its own prompt", async () => {
    const user = userEvent.setup();
    stubDevice(ANDROID);
    render(<InstallWalkthrough />);

    expect(screen.getByTestId("install-steps-android")).toBeDefined();
    expect(screen.queryByTestId("install-steps-ios")).toBeNull();
    expect(screen.getByText(/Install app/)).toBeDefined();
    expect(screen.queryByTestId("install-native-button")).toBeNull();

    const prompt = fireInstallPrompt();

    const install = screen.getByTestId("install-native-button");
    await user.click(install);

    expect(prompt).toHaveBeenCalledTimes(1);
  });

  it("shows a desktop browser both lists, folded, under a note", () => {
    stubDevice(DESKTOP);
    render(<InstallWalkthrough />);

    expect(screen.getByTestId("install-phone-note")).toBeDefined();

    for (const testId of ["install-steps-ios", "install-steps-android"]) {
      const section = screen.getByTestId(testId);
      expect(section.tagName).toBe("DETAILS");
      expect(section.hasAttribute("open")).toBe(false);
    }
  });

  it("sends the installed app straight to Today instead of rendering", () => {
    stubDevice(IPHONE, { standalone: true });
    render(<InstallWalkthrough />);

    expect(router.replace).toHaveBeenCalledWith("/today");
    expect(screen.queryByTestId("install-steps-ios")).toBeNull();
    expect(screen.queryByTestId("install-continue")).toBeNull();
  });

  it("continues to Today and leaves the Today card dismissed", async () => {
    const user = userEvent.setup();
    stubDevice(IPHONE);
    render(<InstallWalkthrough />);

    await user.click(screen.getByTestId("install-continue"));

    // The card is the reminder; someone who just read the steps needs no
    // reminding.
    expect(window.localStorage.getItem(DISMISSED_KEY)).toBe("1");
    expect(router.push).toHaveBeenCalledWith("/today");
  });
});
