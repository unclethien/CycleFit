import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  applyServiceWorkerUpdate,
  ServiceWorkerRegistrar,
  UPDATE_CHECK_INTERVAL_MS,
  usePersistenceStatus,
  useServiceWorkerUpdateReady,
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

/**
 * A newer worker waiting behind a running one.
 *
 * It is never activated on its own: that swaps the precached chunks under a
 * page that is mid-workout. The page learns an update is waiting, offers it,
 * and only the person's word (`applyServiceWorkerUpdate`) lets it take over,
 * after which the page reloads once so the document and its chunks agree.
 */
describe("a waiting service worker", () => {
  function UpdateReadout() {
    return <span data-testid="update">{String(useServiceWorkerUpdateReady())}</span>;
  }

  /** A worker, a registration and a container that can be driven from a test. */
  function stubUpdateWorld(options: { controlled: boolean; waiting: boolean }) {
    const worker = Object.assign(new EventTarget(), {
      state: "installed",
      postMessage: vi.fn(),
    });
    const registration = Object.assign(new EventTarget(), {
      waiting: options.waiting ? worker : null,
      installing: null as unknown,
    });
    const container = Object.assign(new EventTarget(), {
      controller: options.controlled ? {} : null,
      register: vi.fn(() => Promise.resolve(registration)),
      getRegistrations: vi.fn(() => Promise.resolve([])),
    });
    Object.defineProperty(navigator, "serviceWorker", {
      value: container,
      configurable: true,
    });
    return { worker, registration, container };
  }

  function renderRegistrar(): HTMLElement {
    vi.stubEnv("NODE_ENV", "production");
    render(
      <>
        <ServiceWorkerRegistrar />
        <UpdateReadout />
      </>,
    );
    if (document.readyState !== "complete") window.dispatchEvent(new Event("load"));
    return screen.getByTestId("update");
  }

  it("is offered, not applied, and the page keeps running until told", async () => {
    const { worker, container } = stubUpdateWorld({ controlled: true, waiting: true });
    const reload = stubReload();

    const readout = renderRegistrar();

    await waitFor(() => expect(readout.textContent).toBe("true"));
    // A controller change nobody asked for (another tab applied it) is not a
    // reason to reload a page that may be mid-workout.
    container.dispatchEvent(new Event("controllerchange"));
    expect(reload).not.toHaveBeenCalled();
    expect(worker.postMessage).not.toHaveBeenCalled();

    act(() => applyServiceWorkerUpdate());
    expect(worker.postMessage).toHaveBeenCalledWith({ type: "SKIP_WAITING" });
    // Still waiting for the worker to actually take over.
    expect(reload).not.toHaveBeenCalled();

    container.dispatchEvent(new Event("controllerchange"));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(readout.textContent).toBe("false"));
  });

  it("reloads once for an applied update, however many times the controller changes after", async () => {
    const { container } = stubUpdateWorld({ controlled: true, waiting: true });
    const reload = stubReload();
    const readout = renderRegistrar();
    await waitFor(() => expect(readout.textContent).toBe("true"));

    act(() => applyServiceWorkerUpdate());
    container.dispatchEvent(new Event("controllerchange"));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));

    // Another tab's update, or a worker claiming clients again: nobody asked.
    container.dispatchEvent(new Event("controllerchange"));
    container.dispatchEvent(new Event("controllerchange"));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("drops an offered worker that was discarded before it could be applied", async () => {
    const { worker, container } = stubUpdateWorld({ controlled: true, waiting: true });
    const reload = stubReload();
    const readout = renderRegistrar();
    await waitFor(() => expect(readout.textContent).toBe("true"));

    worker.state = "redundant";
    act(() => applyServiceWorkerUpdate());

    expect(worker.postMessage).not.toHaveBeenCalled();
    await waitFor(() => expect(readout.textContent).toBe("false"));
    // Nothing is armed, so a later unrelated change of controller reloads nothing.
    container.dispatchEvent(new Event("controllerchange"));
    expect(reload).not.toHaveBeenCalled();
  });

  it("notices a worker that finishes installing while the page is open", async () => {
    const { worker, registration, container } = stubUpdateWorld({
      controlled: true,
      waiting: false,
    });
    const reload = stubReload();
    const readout = renderRegistrar();
    await settle();
    expect(readout.textContent).toBe("false");

    registration.installing = worker;
    act(() => {
      registration.dispatchEvent(new Event("updatefound"));
      worker.dispatchEvent(new Event("statechange"));
    });

    await waitFor(() => expect(readout.textContent).toBe("true"));

    act(() => applyServiceWorkerUpdate());
    container.dispatchEvent(new Event("controllerchange"));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  });

  it("does not call a first install an update, and does not reload for it", async () => {
    const { container } = stubUpdateWorld({ controlled: false, waiting: true });
    const reload = stubReload();

    const readout = renderRegistrar();
    await settle();

    expect(readout.textContent).toBe("false");
    // clientsClaim fires this on a first install, on a page that is working.
    container.dispatchEvent(new Event("controllerchange"));
    expect(reload).not.toHaveBeenCalled();
  });
});

/**
 * Finding a new build without a navigation.
 *
 * An installed app is resumed, not reopened, so the browser's own check on
 * navigation never runs. Returning to the foreground asks instead, rarely enough
 * not to cost a request on every glance at the phone.
 */
describe("checking for a newer build", () => {
  function stubWorld() {
    const update = vi.fn(() => Promise.resolve());
    const registration = Object.assign(new EventTarget(), {
      waiting: null,
      installing: null,
      update,
    });
    const container = Object.assign(new EventTarget(), {
      controller: {},
      register: vi.fn(() => Promise.resolve(registration)),
      getRegistrations: vi.fn(() => Promise.resolve([])),
    });
    Object.defineProperty(navigator, "serviceWorker", {
      value: container,
      configurable: true,
    });
    return { update, register: container.register };
  }

  function setVisibility(state: "visible" | "hidden") {
    Object.defineProperty(document, "visibilityState", {
      value: state,
      configurable: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  }

  async function mountRegistered(register: ReturnType<typeof vi.fn>) {
    vi.stubEnv("NODE_ENV", "production");
    const view = render(<ServiceWorkerRegistrar />);
    if (document.readyState !== "complete") window.dispatchEvent(new Event("load"));
    await waitFor(() => expect(register).toHaveBeenCalled());
    await settle();
    return view;
  }

  afterEach(() => {
    vi.useRealTimers();
    Reflect.deleteProperty(document, "visibilityState");
  });

  it("asks for a newer worker when the page returns after the interval", async () => {
    const { update, register } = stubWorld();
    await mountRegistered(register);

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + UPDATE_CHECK_INTERVAL_MS + 1_000);
    act(() => setVisibility("visible"));

    expect(update).toHaveBeenCalledTimes(1);
  });

  it("does not ask again until another interval has passed", async () => {
    const { update, register } = stubWorld();
    await mountRegistered(register);
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = Date.now();

    vi.setSystemTime(start + UPDATE_CHECK_INTERVAL_MS + 1_000);
    act(() => setVisibility("visible"));
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    await settle();

    vi.setSystemTime(start + UPDATE_CHECK_INTERVAL_MS + 60_000);
    act(() => setVisibility("visible"));
    expect(update).toHaveBeenCalledTimes(1);

    vi.setSystemTime(start + 2 * UPDATE_CHECK_INTERVAL_MS + 5_000);
    act(() => setVisibility("visible"));
    expect(update).toHaveBeenCalledTimes(2);
  });

  it("does not ask on a quick glance, or when the page goes to the background", async () => {
    const { update, register } = stubWorld();
    await mountRegistered(register);

    act(() => setVisibility("visible"));
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + UPDATE_CHECK_INTERVAL_MS + 1_000);
    act(() => setVisibility("hidden"));

    expect(update).not.toHaveBeenCalled();
  });

  it("asks again on the next return when the check could not reach the server", async () => {
    const { update, register } = stubWorld();
    update.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await mountRegistered(register);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + UPDATE_CHECK_INTERVAL_MS + 1_000);

    act(() => setVisibility("visible"));
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    await settle();
    act(() => setVisibility("visible"));

    expect(update).toHaveBeenCalledTimes(2);
  });

  it("stops listening once the registrar unmounts", async () => {
    const { update, register } = stubWorld();
    const view = await mountRegistered(register);
    view.unmount();

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + UPDATE_CHECK_INTERVAL_MS + 1_000);
    act(() => setVisibility("visible"));

    expect(update).not.toHaveBeenCalled();
  });
});
