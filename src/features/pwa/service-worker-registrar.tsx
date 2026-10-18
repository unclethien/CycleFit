"use client";

import { useEffect, useSyncExternalStore } from "react";

/**
 * What the browser said when this app asked to keep its storage (PWA.md §3).
 *
 * `unknown` until the one request below resolves; `unsupported` where the API
 * is absent (Safari and jsdom both) or the request throws. Nothing gates on
 * this — a denied or unsupported answer still leaves local logging usable — so
 * it is exposed as detail a readiness panel can show, not as a permission.
 */
export type PersistenceStatus = "unknown" | "granted" | "denied" | "unsupported";

let persistenceStatus: PersistenceStatus = "unknown";
const persistenceListeners = new Set<() => void>();

function setPersistenceStatus(next: PersistenceStatus) {
  if (next === persistenceStatus) return;

  persistenceStatus = next;
  for (const listener of persistenceListeners) listener();
}

function subscribeToPersistence(listener: () => void) {
  persistenceListeners.add(listener);
  return () => {
    persistenceListeners.delete(listener);
  };
}

function readPersistenceStatus(): PersistenceStatus {
  return persistenceStatus;
}

/** The server rendered no browser, so it knows nothing — never `unsupported`. */
function readServerPersistenceStatus(): PersistenceStatus {
  return "unknown";
}

/**
 * Reads the outcome of the single `persist()` request the registrar makes.
 *
 * A module store rather than context: the request happens once per document,
 * in the registrar mounted in the root layout, and any subtree may want to
 * describe the answer without being able to ask again. PWA.md §3 is explicit
 * that asking twice buys nothing.
 */
export function usePersistenceStatus(): PersistenceStatus {
  return useSyncExternalStore(
    subscribeToPersistence,
    readPersistenceStatus,
    readServerPersistenceStatus,
  );
}

/**
 * A newer worker has installed and is waiting for a safe moment to take over.
 *
 * Held back on purpose: activating mid-workout swaps the precached chunks under
 * a page that is still running the old ones, and a queue that is not empty is
 * work the old page was about to send. The worker therefore waits until the
 * person says so, between workouts (PWA.md §2); `applyServiceWorkerUpdate` is
 * that word. Kept in a module store beside the persistence status for the same
 * reason: the registration happens once, in the root layout, and any screen
 * may want to offer the update.
 */
let waitingWorker: ServiceWorker | null = null;
let applying = false;
const updateListeners = new Set<() => void>();

function setWaitingWorker(next: ServiceWorker | null) {
  if (next === waitingWorker) return;

  waitingWorker = next;
  for (const listener of updateListeners) listener();
}

function subscribeToUpdates(listener: () => void) {
  updateListeners.add(listener);
  return () => {
    updateListeners.delete(listener);
  };
}

/** Whether an update is installed and waiting to be applied. */
export function useServiceWorkerUpdateReady(): boolean {
  return useSyncExternalStore(
    subscribeToUpdates,
    () => waitingWorker !== null,
    () => false,
  );
}

/**
 * Tells the waiting worker to take over; the page reloads once it has, so the
 * document and the chunks it loads come from the same build. A no-op with no
 * update waiting.
 */
export function applyServiceWorkerUpdate(): void {
  if (waitingWorker === null) return;

  // A worker that was replaced or discarded since it was offered will never
  // take over, so waiting for it would leave the page armed to reload on some
  // later, unrelated change of controller.
  if (waitingWorker.state === "redundant") {
    setWaitingWorker(null);
    return;
  }

  applying = true;
  waitingWorker.postMessage({ type: "SKIP_WAITING" });
}

/**
 * How long a page may stay in the foreground-and-back habit before it asks the
 * server whether a newer build exists. The browser only checks on a navigation,
 * and an installed app that is resumed rather than reopened never makes one, so
 * a phone could run last month's build indefinitely.
 */
export const UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1000;

/**
 * Watches one registration for a worker that installs behind a running one.
 *
 * A first install has no controller and activates by itself, so it is not an
 * update and is never offered as one. The reload on `controllerchange` happens
 * only after `applyServiceWorkerUpdate`: `clientsClaim` also fires it on that
 * first install, where reloading would throw away a page that is working.
 *
 * Also asks for a newer worker when the page returns to the foreground, at most
 * once per `UPDATE_CHECK_INTERVAL_MS`. A check that fails (no signal, a server
 * that is down) does not use up the interval: the next return asks again.
 */
function watchForUpdates(registration: ServiceWorkerRegistration): () => void {
  const container = navigator.serviceWorker;

  const consider = (worker: ServiceWorker | null): void => {
    if (worker !== null && container.controller !== null) setWaitingWorker(worker);
  };

  consider(registration.waiting);

  const onUpdateFound = (): void => {
    const installing = registration.installing;
    if (installing === null) return;

    installing.addEventListener("statechange", () => {
      if (installing.state === "installed") consider(installing);
    });
  };
  registration.addEventListener("updatefound", onUpdateFound);

  const onControllerChange = (): void => {
    if (!applying) return;
    applying = false;
    setWaitingWorker(null);
    window.location.reload();
  };
  container.addEventListener("controllerchange", onControllerChange);

  // Registering is itself a check, so the interval starts now.
  let lastCheckAt = Date.now();
  let checking = false;
  const onVisibility = (): void => {
    if (document.visibilityState !== "visible" || checking) return;
    if (Date.now() - lastCheckAt < UPDATE_CHECK_INTERVAL_MS) return;
    if (typeof registration.update !== "function") return;

    checking = true;
    registration
      .update()
      .then(() => {
        lastCheckAt = Date.now();
      })
      .catch(() => {
        // Offline or the server is down; the next return to the foreground asks.
      })
      .finally(() => {
        checking = false;
      });
  };
  document.addEventListener("visibilitychange", onVisibility);

  return () => {
    registration.removeEventListener("updatefound", onUpdateFound);
    container.removeEventListener("controllerchange", onControllerChange);
    document.removeEventListener("visibilitychange", onVisibility);
  };
}

/**
 * Registers /sw.js in production, and removes any worker everywhere else.
 *
 * Serwist's webpack-plugin mode used to inject the registration automatically.
 * Configurator mode has no bundler hook, so the app registers the worker itself
 * — which is clearer anyway: the registration is visible in the tree rather
 * than injected into an entry point.
 *
 * Outside production the registration is not merely skipped, it is undone. A
 * production run on localhost installs a worker for that origin, and that
 * worker keeps serving its long-lived CacheFirst copies of /_next/static
 * chunks to every later visit. Dev chunk URLs stay the same while their
 * contents change, so the cache outlives the code it cached and the page loads
 * an old chunk beside new ones until something throws. Unregistering on every
 * non-production mount keeps a stale worker from haunting the dev server.
 *
 * Renders nothing.
 */
export function ServiceWorkerRegistrar() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;

    if (process.env.NODE_ENV !== "production") {
      let active = true;
      // An unregistered worker still controls the clients it already claimed
      // until they navigate, so the page in front of the developer would keep
      // its stale chunks. Reload once when this page was controlled and a
      // worker actually went away; afterwards there is no controller, so the
      // reload cannot repeat. A browser that refuses to unregister resolves
      // false, and reloading then would only ask the same question again.
      const wasControlled = navigator.serviceWorker.controller !== null;

      void navigator.serviceWorker
        .getRegistrations()
        .then((registrations) =>
          Promise.all(registrations.map((registration) => registration.unregister())),
        )
        .then((removed) => {
          if (!active || !wasControlled || !removed.some(Boolean)) return;
          window.location.reload();
        })
        .catch(() => {
          // Clearing the worker is a convenience for development; a browser
          // that refuses does not deserve a scary console error.
        });

      return () => {
        active = false;
      };
    }

    let unwatch: (() => void) | null = null;
    let mounted = true;

    const register = () => {
      navigator.serviceWorker
        .register("/sw.js")
        .then((registration) => {
          // An unmounted registrar has nothing left to watch for, and a
          // registration with no events to listen on is not worth a throw.
          if (!mounted || typeof registration?.addEventListener !== "function") return;
          unwatch = watchForUpdates(registration);
        })
        .catch(() => {
          // A failed registration costs offline support, not the app. Logging
          // loudly here would put a scary error in the console of a working app.
        });
    };

    // Registration competes with the first paint for bandwidth; waiting for
    // load keeps it off the critical path.
    if (document.readyState === "complete") {
      register();
    } else {
      window.addEventListener("load", register);
    }

    return () => {
      mounted = false;
      window.removeEventListener("load", register);
      unwatch?.();
    };
  }, []);

  useEffect(() => {
    // PWA.md §3: ask once, never gate on the answer. Safari shows no prompt and
    // the return value is heuristic, so this is a hint to the browser and
    // nothing in the architecture depends on it. The answer is recorded only so
    // a readiness panel can describe it; see `usePersistenceStatus`.
    const storage: StorageManager | undefined = navigator.storage;
    if (typeof storage?.persist !== "function") {
      setPersistenceStatus("unsupported");
      return;
    }

    void storage
      .persist()
      .then((granted) => {
        setPersistenceStatus(granted ? "granted" : "denied");
      })
      .catch(() => {
        setPersistenceStatus("unsupported");
      });
  }, []);

  return null;
}
