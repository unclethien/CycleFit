import { describe, expect, it } from "vitest";

import {
  extractShellAssetReferences,
  isShellProbeRequest,
  isShellProbeResult,
  SHELL_PROBE_REQUEST_TYPE,
  SHELL_PROBE_RESULT_TYPE,
  SHELL_PROBE_VERSION,
  shellBuildId,
} from "@/lib/offline/shell-probe-protocol";

/**
 * The half of the shell probe that runs inside the service worker.
 *
 * These functions live in the shared protocol module precisely so they can be
 * exercised without a `ServiceWorkerGlobalScope`: what the worker extracts from
 * a cached document decides which assets it reports on, and a silent drop there
 * would turn a broken shell into a green one.
 */

describe("shell probe message guards", () => {
  it("accepts a request in this protocol", () => {
    expect(
      isShellProbeRequest({
        type: SHELL_PROBE_REQUEST_TYPE,
        version: SHELL_PROBE_VERSION,
        id: "probe-1",
      }),
    ).toBe(true);
  });

  it("rejects another version, another type and a missing id", () => {
    expect(
      isShellProbeRequest({
        type: SHELL_PROBE_REQUEST_TYPE,
        version: SHELL_PROBE_VERSION + 1,
        id: "probe-1",
      }),
    ).toBe(false);
    expect(
      isShellProbeRequest({
        type: "schedule-rest-notification",
        version: SHELL_PROBE_VERSION,
        id: "probe-1",
      }),
    ).toBe(false);
    expect(
      isShellProbeRequest({ type: SHELL_PROBE_REQUEST_TYPE, version: 1, id: "" }),
    ).toBe(false);
    expect(isShellProbeRequest(null)).toBe(false);
  });

  it("accepts a well-formed result and rejects a malformed entry", () => {
    const result = {
      type: SHELL_PROBE_RESULT_TYPE,
      version: SHELL_PROBE_VERSION,
      id: "probe-1",
      buildId: "sha.digest",
      entries: [{ url: "/today", kind: "route", cached: true }],
    };

    expect(isShellProbeResult(result)).toBe(true);
    expect(
      isShellProbeResult({
        ...result,
        entries: [{ url: "/today", kind: "document", cached: true }],
      }),
    ).toBe(false);
    expect(isShellProbeResult({ ...result, entries: "all of them" })).toBe(false);
    expect(isShellProbeResult({ ...result, buildId: 7 })).toBe(false);
  });
});

describe("shellBuildId", () => {
  it("reports the revision of the named shell entry", () => {
    const manifest = [
      { url: "/_next/static/chunks/main.js", revision: null },
      { url: "/today", revision: "abc123.deadbeef" },
    ];

    expect(shellBuildId(manifest, "/today")).toBe("abc123.deadbeef");
  });

  it("says unknown rather than inventing one it cannot read", () => {
    // A development build ships no injected manifest at all.
    expect(shellBuildId(undefined, "/today")).toBe("unknown");
    expect(shellBuildId([{ url: "/workout", revision: "r" }], "/today")).toBe(
      "unknown",
    );
    expect(shellBuildId([{ url: "/today", revision: null }], "/today")).toBe("unknown");
    expect(shellBuildId(["/today"], "/today")).toBe("unknown");
  });
});

describe("extractShellAssetReferences", () => {
  it("collects the scripts, stylesheets and preloads a shell document needs", () => {
    const html = `
      <!DOCTYPE html><html><head>
        <link rel="stylesheet" href="/_next/static/css/app.css"/>
        <link rel="preload" as="script" href="/_next/static/chunks/early.js"/>
        <link rel="preload" as="style" href="/_next/static/css/late.css"/>
        <script type="text/javascript">(function(){})()</script>
      </head><body>
        <script src="/_next/static/chunks/main-app.js" async></script>
        <script src='/_next/static/chunks/webpack.js'></script>
      </body></html>`;

    expect(extractShellAssetReferences(html)).toEqual([
      { url: "/_next/static/css/app.css", kind: "style" },
      { url: "/_next/static/chunks/early.js", kind: "script" },
      { url: "/_next/static/css/late.css", kind: "style" },
      { url: "/_next/static/chunks/main-app.js", kind: "script" },
      { url: "/_next/static/chunks/webpack.js", kind: "script" },
    ]);
  });

  it("ignores anything that is not this build's own static output", () => {
    const html = `
      <link rel="icon" href="/_next/static/media/icon.png"/>
      <link rel="manifest" href="/manifest.webmanifest"/>
      <link rel="preload" as="font" href="/_next/static/media/font.woff2"/>
      <link rel="stylesheet" href="https://cdn.example.com/other.css"/>
      <script src="https://analytics.example.com/a.js"></script>
      <script src="/api/health"></script>`;

    // `rel="icon"` and `as="font"` are not what boots the shell, and nothing
    // cross-origin is this worker's to cache.
    expect(extractShellAssetReferences(html)).toEqual([]);
  });

  it("reports a repeated reference once", () => {
    const html = `
      <link rel="preload" as="script" href="/_next/static/chunks/main.js"/>
      <script src="/_next/static/chunks/main.js"></script>`;

    expect(extractShellAssetReferences(html)).toEqual([
      { url: "/_next/static/chunks/main.js", kind: "script" },
    ]);
  });

  it("returns nothing for a body it could not read", () => {
    expect(extractShellAssetReferences("")).toEqual([]);
  });
});
