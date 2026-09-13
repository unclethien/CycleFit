"use client";

import { useEffect } from "react";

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

    const register = () => {
      navigator.serviceWorker.register("/sw.js").catch(() => {
        // A failed registration costs offline support, not the app. Logging
        // loudly here would put a scary error in the console of a working app.
      });
    };

    // Registration competes with the first paint for bandwidth; waiting for
    // load keeps it off the critical path.
    if (document.readyState === "complete") {
      register();
      return;
    }

    window.addEventListener("load", register);
    return () => window.removeEventListener("load", register);
  }, []);

  useEffect(() => {
    // PWA.md §3: ask once, never gate on the answer. Safari shows no prompt and
    // the return value is heuristic, so this is a hint to the browser and
    // nothing in the architecture depends on it.
    void navigator.storage?.persist?.().catch(() => undefined);
  }, []);

  return null;
}
