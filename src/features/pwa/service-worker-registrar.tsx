"use client";

import { useEffect } from "react";

/**
 * Registers /sw.js.
 *
 * Serwist's webpack-plugin mode used to inject this automatically. Configurator
 * mode has no bundler hook, so the app registers the worker itself — which is
 * clearer anyway: the registration is visible in the tree rather than injected
 * into an entry point.
 *
 * Renders nothing.
 */
export function ServiceWorkerRegistrar() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;

    // The dev build produces no service worker; registering would 404.
    if (process.env.NODE_ENV !== "production") return;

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
