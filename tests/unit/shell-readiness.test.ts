import { describe, expect, it } from "vitest";

import {
  SHELL_PROBE_RESULT_TYPE,
  SHELL_PROBE_VERSION,
  type ShellProbeEntry,
} from "@/lib/offline/shell-probe-protocol";
import {
  probeShellReadiness,
  REQUIRED_SHELL_ROUTES,
} from "@/lib/offline/shell-readiness";

/**
 * The page's half of the shell probe.
 *
 * Every branch here decides whether someone is told their workout will open
 * without a network, so the rule this file pins is that only a well-formed
 * reply from the worker controlling this page can produce `complete`. Silence,
 * a stray reply, a reply in another version of the protocol and an abandoned
 * check all have to come back as evidence the UI may not render as
 * availability.
 */

const SHELL_ASSET = "/_next/static/chunks/main-app.js";

/** Every required document plus one chunk, all present. */
function completeEntries(): ShellProbeEntry[] {
  return [
    ...REQUIRED_SHELL_ROUTES.map((url): ShellProbeEntry => ({
      url,
      kind: "route",
      cached: true,
    })),
    { url: SHELL_ASSET, kind: "script", cached: true },
  ];
}

type Reply = (request: unknown, port: MessagePort) => void;

/**
 * A `ServiceWorkerContainer` whose controller answers however a test says.
 *
 * The request carries a real `MessageChannel` port, so the correlation, the
 * cleanup and the timeout are exercised against the same port machinery the
 * browser uses rather than against a stub of it.
 */
function containerWithController(reply: Reply | null): ServiceWorkerContainer {
  const controller = {
    postMessage(message: unknown, transfer: unknown[]) {
      const port = transfer[0] as MessagePort;
      reply?.(message, port);
    },
  };

  return { controller } as unknown as ServiceWorkerContainer;
}

/** Replies with `overrides` merged over a correct answer to the request. */
function replying(overrides: Record<string, unknown>, delayMs = 0): Reply {
  return (request, port) => {
    const id = (request as { id: string }).id;
    const send = () => {
      port.postMessage({
        type: SHELL_PROBE_RESULT_TYPE,
        version: SHELL_PROBE_VERSION,
        id,
        buildId: "0538b13.1a2b3c4d",
        entries: completeEntries(),
        ...overrides,
      });
      port.close();
    };

    if (delayMs === 0) {
      send();
      return;
    }
    setTimeout(send, delayMs);
  };
}

describe("probeShellReadiness", () => {
  it("reports a complete shell when the controller accounts for every entry", async () => {
    const readiness = await probeShellReadiness({
      container: containerWithController(replying({})),
      timeoutMs: 200,
    });

    expect(readiness).toEqual({
      status: "checked",
      buildId: "0538b13.1a2b3c4d",
      entries: completeEntries(),
      missing: [],
      complete: true,
    });
  });

  it("names an evicted chunk and refuses to call the shell complete", async () => {
    const entries = completeEntries().map((entry) =>
      entry.url === SHELL_ASSET ? { ...entry, cached: false } : entry,
    );

    const readiness = await probeShellReadiness({
      container: containerWithController(replying({ entries })),
      timeoutMs: 200,
    });

    expect(readiness).toMatchObject({
      status: "checked",
      missing: [SHELL_ASSET],
      complete: false,
    });
  });

  it("refuses to call a shell complete when a required document went unanswered", async () => {
    // Everything the worker DID report is cached; it simply stopped accounting
    // for `/workout`, which is the document a cold start mid-session needs.
    const entries = completeEntries().filter((entry) => entry.url !== "/workout");

    const readiness = await probeShellReadiness({
      container: containerWithController(replying({ entries })),
      timeoutMs: 200,
    });

    expect(readiness).toMatchObject({
      status: "checked",
      missing: [],
      complete: false,
    });
  });

  it("refuses to call a shell complete when no static asset was accounted for", async () => {
    // Every required document is cached and nothing is reported missing, but
    // the chunks those documents pull were never extracted — the parser found
    // no reference it recognised. The routes on their own boot to a blank
    // screen, so this is a failed check, not a verified shell.
    const entries = completeEntries().filter((entry) => entry.kind === "route");

    const readiness = await probeShellReadiness({
      container: containerWithController(replying({ entries })),
      timeoutMs: 200,
    });

    expect(readiness).toMatchObject({
      status: "checked",
      missing: [],
      complete: false,
    });
  });

  it("treats an empty reply as no shell rather than nothing missing", async () => {
    const readiness = await probeShellReadiness({
      container: containerWithController(replying({ entries: [] })),
      timeoutMs: 200,
    });

    expect(readiness).toMatchObject({ status: "checked", complete: false });
  });

  it("times out when the controller never answers", async () => {
    const readiness = await probeShellReadiness({
      container: containerWithController(null),
      timeoutMs: 20,
    });

    expect(readiness).toEqual({ status: "timeout" });
  });

  it("rejects a reply correlated to another request", async () => {
    const readiness = await probeShellReadiness({
      container: containerWithController(replying({ id: "some-other-probe" })),
      timeoutMs: 200,
    });

    expect(readiness).toEqual({ status: "invalid" });
  });

  it("rejects a reply in a protocol version it does not speak", async () => {
    const readiness = await probeShellReadiness({
      container: containerWithController(
        replying({ version: SHELL_PROBE_VERSION + 1 }),
      ),
      timeoutMs: 200,
    });

    expect(readiness).toEqual({ status: "invalid" });
  });

  it("rejects a malformed reply instead of reading it optimistically", async () => {
    const readiness = await probeShellReadiness({
      container: containerWithController(
        replying({ entries: [{ url: "/today", cached: "yes" }] }),
      ),
      timeoutMs: 200,
    });

    expect(readiness).toEqual({ status: "invalid" });
  });

  it("ends an abandoned check without an answer, and ignores the late reply", async () => {
    const controller = new AbortController();
    const readiness = probeShellReadiness({
      container: containerWithController(replying({}, 30)),
      signal: controller.signal,
      timeoutMs: 500,
    });

    controller.abort();

    expect(await readiness).toEqual({ status: "timeout" });

    // The reply lands after the abort; the settled result must not change.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await readiness).toEqual({ status: "timeout" });
  });

  it("does not even ask when the check was abandoned before it started", async () => {
    let asked = false;
    const container = containerWithController(() => {
      asked = true;
    });

    const readiness = await probeShellReadiness({
      container,
      signal: AbortSignal.abort(),
    });

    expect(readiness).toEqual({ status: "timeout" });
    expect(asked).toBe(false);
  });

  it("reports no controller where nothing controls the page", async () => {
    // Development is exactly this: the registrar unregisters the worker, so the
    // page is uncontrolled and there is no evidence to be had.
    const container = { controller: null } as unknown as ServiceWorkerContainer;

    expect(await probeShellReadiness({ container })).toEqual({
      status: "no-controller",
    });
  });

  it("reports unsupported where the browser has no service workers", async () => {
    expect(await probeShellReadiness({ container: null })).toEqual({
      status: "unsupported",
    });
  });

  it("reports timeout when the controller refuses the message outright", async () => {
    // A controller that went redundant between the read and the post throws.
    const container = {
      controller: {
        postMessage() {
          throw new Error("InvalidStateError");
        },
      },
    } as unknown as ServiceWorkerContainer;

    expect(await probeShellReadiness({ container, timeoutMs: 200 })).toEqual({
      status: "timeout",
    });
  });
});
