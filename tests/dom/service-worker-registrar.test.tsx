import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ServiceWorkerRegistrar,
  usePersistenceStatus,
} from "@/features/pwa/service-worker-registrar";

/**
 * The two halves of the registrar's contract.
 *
 * Production registers the worker; anything else removes whatever worker is
 * installed for this origin, because a production run on localhost leaves one
 * behind whose cached chunks outlive the dev code they were cached from. The
 * reload matters as much as the unregister: a worker that has been unregistered
 * still controls the open page until it navigates, so a controlled page has to
 * be sent back to the network once.
 */

/** Installs a fake `navigator.serviceWorker`; jsdom ships none. */
function stubServiceWorker(options: { controlled: boolean; registrations: number }) {
  const unregister = vi.fn(() => Promise.resolve(true));
  const register = vi.fn(() => Promise.resolve());
  const getRegistrations = vi.fn(() =>
    Promise.resolve(
      Array.from({ length: options.registrations }, () => ({ unregister })),
    ),
  );

  Object.defineProperty(navigator, "serviceWorker", {
    value: {
      controller: options.controlled ? {} : null,
      getRegistrations,
      register,
    },
    configurable: true,
  });

  return { getRegistrations, register, unregister };
}

/** jsdom's own `location` is unforgeable, so the whole global is replaced. */
function stubReload() {
  const reload = vi.fn();
  vi.stubGlobal("location", { href: window.location.href, reload });
  return reload;
}

/** Lets the unregister chain finish before asserting nothing followed it. */
function settle() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** jsdom ships no `navigator.storage`, which is itself one of the cases. */
function stubStorage(persist: () => Promise<boolean>) {
  Object.defineProperty(navigator, "storage", {
    value: { persist },
    configurable: true,
  });
}

function PersistenceReadout() {
  return <span data-testid="persistence">{usePersistenceStatus()}</span>;
}

afterEach(() => {
  Reflect.deleteProperty(navigator, "serviceWorker");
  Reflect.deleteProperty(navigator, "storage");
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("ServiceWorkerRegistrar", () => {
  it("unregisters a leftover worker and reloads the page it still controls", async () => {
    const { register, unregister } = stubServiceWorker({
      controlled: true,
      registrations: 1,
    });
    const reload = stubReload();

    render(<ServiceWorkerRegistrar />);

    await waitFor(() => expect(unregister).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(register).not.toHaveBeenCalled();
  });

  it("leaves a browser with no worker installed alone", async () => {
    const { getRegistrations, register } = stubServiceWorker({
      controlled: false,
      registrations: 0,
    });
    const reload = stubReload();

    render(<ServiceWorkerRegistrar />);

    await waitFor(() => expect(getRegistrations).toHaveBeenCalledTimes(1));
    await settle();
    expect(register).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it("unregisters without reloading when no worker controls the page", async () => {
    const { unregister } = stubServiceWorker({
      controlled: false,
      registrations: 1,
    });
    const reload = stubReload();

    render(<ServiceWorkerRegistrar />);

    await waitFor(() => expect(unregister).toHaveBeenCalledTimes(1));
    await settle();
    expect(reload).not.toHaveBeenCalled();
  });

  it("registers /sw.js in production and removes nothing", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const { getRegistrations, register } = stubServiceWorker({
      controlled: true,
      registrations: 1,
    });

    render(<ServiceWorkerRegistrar />);
    if (document.readyState !== "complete") {
      window.dispatchEvent(new Event("load"));
    }

    await waitFor(() => expect(register).toHaveBeenCalledWith("/sw.js"));
    expect(getRegistrations).not.toHaveBeenCalled();
  });

  it("renders nothing where the browser has no service workers at all", () => {
    const { container } = render(<ServiceWorkerRegistrar />);

    expect(container.innerHTML).toBe("");
  });
});

/**
 * The persistence answer, published rather than discarded.
 *
 * PWA.md §3: the app asks once and nothing gates on the reply — a denied or
 * unsupported answer still leaves local logging usable. What changes here is
 * only that the answer is readable, so a readiness panel can describe the
 * storage this device actually promised rather than implying a guarantee.
 *
 * The store is one per document, as the request is. Each case below therefore
 * asserts a transition away from the previous case's value; none repeats the
 * one before it.
 */
describe("usePersistenceStatus", () => {
  function renderAndRead(): HTMLElement {
    render(
      <>
        <ServiceWorkerRegistrar />
        <PersistenceReadout />
      </>,
    );

    return screen.getByTestId("persistence");
  }

  it("reports unsupported where the browser offers no storage manager", async () => {
    const readout = renderAndRead();

    await waitFor(() => expect(readout.textContent).toBe("unsupported"));
  });

  it("reports what the browser granted", async () => {
    stubStorage(() => Promise.resolve(true));

    const readout = renderAndRead();

    await waitFor(() => expect(readout.textContent).toBe("granted"));
  });

  it("reports a refusal as denied, which blocks nothing", async () => {
    stubStorage(() => Promise.resolve(false));

    const readout = renderAndRead();

    await waitFor(() => expect(readout.textContent).toBe("denied"));
  });

  it("treats a throwing storage manager as unsupported, not as a failure", async () => {
    stubStorage(() => Promise.reject(new Error("no")));

    const readout = renderAndRead();

    await waitFor(() => expect(readout.textContent).toBe("unsupported"));
  });
});
