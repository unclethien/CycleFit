import {
  isShellProbeResult,
  REQUIRED_SHELL_ROUTES,
  SHELL_PROBE_REQUEST_TYPE,
  SHELL_PROBE_VERSION,
  type ShellProbeEntry,
  type ShellProbeRequest,
} from "./shell-probe-protocol";

export { REQUIRED_SHELL_ROUTES };
export type { ShellProbeEntry };

/**
 * Asks the worker that controls this page whether it can still serve the shell.
 *
 * The question is deliberately narrow (docs/PWA.md §2): not "is there a cache
 * somewhere on this origin", but "does the worker controlling this page right
 * now hold, in its own precache, the three shell documents and every static
 * chunk those cached documents reference". Anything wider would answer with a
 * previous deploy's cache; anything that fetched would answer with the network.
 *
 * A `checked` reply is a statement about this moment. The browser may evict any
 * of it afterwards, so nothing here promises a future launch — see the caveat
 * in docs/PWA.md §2.
 */
export type ShellReadiness =
  /** This browser has no service workers at all. */
  | { status: "unsupported" }
  /**
   * Nothing controls this page: a development build (the registrar unregisters
   * workers outside production), or a first visit before the worker activates.
   */
  | { status: "no-controller" }
  /** A worker was asked and did not answer inside the bound. */
  | { status: "timeout" }
  /** Something answered, but not this request, or not in this protocol. */
  | { status: "invalid" }
  | {
      status: "checked";
      buildId: string;
      entries: ShellProbeEntry[];
      missing: string[];
      complete: boolean;
    };

/**
 * Long enough for a worker the browser has to wake first, short enough that a
 * status line does not sit on "checking" while someone waits to start lifting.
 */
const DEFAULT_TIMEOUT_MS = 1500;

export type ShellProbeOptions = {
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Injected by tests; production reads `navigator.serviceWorker`. */
  container?: ServiceWorkerContainer | null;
};

function resolveContainer(
  provided: ServiceWorkerContainer | null | undefined,
): ServiceWorkerContainer | null {
  if (provided !== undefined) return provided;
  if (typeof navigator === "undefined") return null;

  return "serviceWorker" in navigator ? navigator.serviceWorker : null;
}

function probeId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }

  return `shell-probe-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function probeShellReadiness(
  options: ShellProbeOptions = {},
): Promise<ShellReadiness> {
  const container = resolveContainer(options.container);
  if (container === null) return Promise.resolve({ status: "unsupported" });

  const controller = container.controller;
  if (controller === null || controller === undefined) {
    return Promise.resolve({ status: "no-controller" });
  }

  const signal = options.signal;
  /*
   * An aborted probe resolves as `timeout` rather than getting a status of its
   * own: the union is what callers render, and both mean the same renderable
   * thing — this check ended with no answer from the worker, so it may not be
   * shown as availability. Abort happens on unmount and owner switch, where the
   * result is discarded anyway.
   */
  if (signal?.aborted === true) return Promise.resolve({ status: "timeout" });

  return new Promise<ShellReadiness>((resolve) => {
    const channel = new MessageChannel();
    const id = probeId();
    let settled = false;

    const timer = setTimeout(() => {
      finish({ status: "timeout" });
    }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);

    // Declarations rather than consts, so each can name the other regardless of
    // the order the bound needs to be armed in.
    function finish(result: ShellReadiness) {
      if (settled) return;
      settled = true;

      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      channel.port1.onmessage = null;
      // Only this end is closed. `port2` was transferred to the worker with the
      // request and is no longer ours to touch.
      channel.port1.close();

      resolve(result);
    }

    function onAbort() {
      finish({ status: "timeout" });
    }

    channel.port1.onmessage = (event: MessageEvent) => {
      const data: unknown = event.data;

      /*
       * The port is private to this request, so the worker is the only sender
       * and the only correct reply is this one. A different id, a different
       * protocol version or a malformed body is therefore a worker that does
       * not speak this protocol — reported as no evidence, never retried into
       * a success.
       */
      if (!isShellProbeResult(data) || data.id !== id) {
        finish({ status: "invalid" });
        return;
      }

      const entries = data.entries;
      const missing = entries
        .filter((entry) => !entry.cached)
        .map((entry) => entry.url);
      const routes = new Set(
        entries.filter((entry) => entry.kind === "route").map((entry) => entry.url),
      );

      /*
       * The static entries are read out of the cached HTML, so an answer that
       * holds the three documents and no chunk at all is the extractor finding
       * nothing — markup this build does not recognise, an asset prefix that
       * makes the references absolute, a truncated match — not a device whose
       * shell is verified. Requiring at least one non-route entry keeps that
       * failure out of `available`: the routes alone boot to a blank screen if
       * the chunks they pull are gone.
       */
      const boundToAssets = entries.some((entry) => entry.kind !== "route");

      finish({
        status: "checked",
        buildId: data.buildId,
        entries,
        missing,
        // An empty reply is not a complete shell, and neither is one that
        // silently stopped accounting for one of the required documents.
        complete:
          boundToAssets &&
          missing.length === 0 &&
          REQUIRED_SHELL_ROUTES.every((route) => routes.has(route)),
      });
    };

    signal?.addEventListener("abort", onAbort, { once: true });

    const request: ShellProbeRequest = {
      type: SHELL_PROBE_REQUEST_TYPE,
      version: SHELL_PROBE_VERSION,
      id,
    };

    try {
      controller.postMessage(request, [channel.port2]);
    } catch {
      // A controller that is redundant by the time we post throws rather than
      // answering. Same renderable outcome as silence.
      finish({ status: "timeout" });
    }
  });
}
