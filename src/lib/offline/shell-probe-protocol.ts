/**
 * The wire between the page and the service worker that controls it.
 *
 * This module imports nothing, deliberately. `src/app/sw.ts` is a separate
 * compilation unit that stays a worker rather than becoming a second copy of
 * the client, so the only thing it is allowed to share with the app is a file
 * with no dependencies of its own: the message shapes both sides must agree on,
 * the checks that prove an arriving message has one of them, and the two pure
 * functions the worker needs to answer (kept here so they can be unit-tested
 * without a `ServiceWorkerGlobalScope`).
 *
 * Nothing on this wire carries a response body, a header or anything else read
 * out of a cached document beyond the URLs of the app's own static chunks. The
 * reply says which of a known list of URLs this worker has in its own precache,
 * and nothing else.
 */

/** The page asking. */
export const SHELL_PROBE_REQUEST_TYPE = "cyclefit:shell-probe";

/** The worker answering. */
export const SHELL_PROBE_RESULT_TYPE = "cyclefit:shell-probe-result";

/**
 * Bumped when the shape below changes.
 *
 * A deploy can leave a new worker controlling a page running older code, or the
 * reverse, so both sides check the version and a mismatch is reported as no
 * evidence rather than misread.
 */
export const SHELL_PROBE_VERSION = 1;

/**
 * The documents an offline cold start needs (docs/PWA.md §2).
 *
 * `/today` and `/workout` are the two shells a force-quit → airplane mode →
 * cold open has to render; `/~offline` is the fallback document every other
 * navigation falls back to. A reply that does not account for all three cannot
 * be read as a complete shell.
 */
export const REQUIRED_SHELL_ROUTES = ["/today", "/workout", "/~offline"] as const;

export type ShellProbeEntryKind = "route" | "script" | "style";

/** One URL this worker was asked about, and whether its own precache holds it. */
export type ShellProbeEntry = {
  url: string;
  kind: ShellProbeEntryKind;
  cached: boolean;
};

export type ShellProbeRequest = {
  type: typeof SHELL_PROBE_REQUEST_TYPE;
  version: typeof SHELL_PROBE_VERSION;
  id: string;
};

export type ShellProbeResult = {
  type: typeof SHELL_PROBE_RESULT_TYPE;
  version: typeof SHELL_PROBE_VERSION;
  id: string;
  buildId: string;
  entries: ShellProbeEntry[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function isShellProbeRequest(value: unknown): value is ShellProbeRequest {
  if (!isRecord(value)) return false;

  return (
    value.type === SHELL_PROBE_REQUEST_TYPE &&
    value.version === SHELL_PROBE_VERSION &&
    typeof value.id === "string" &&
    value.id !== ""
  );
}

function isShellProbeEntry(value: unknown): value is ShellProbeEntry {
  if (!isRecord(value)) return false;

  return (
    typeof value.url === "string" &&
    (value.kind === "route" || value.kind === "script" || value.kind === "style") &&
    typeof value.cached === "boolean"
  );
}

export function isShellProbeResult(value: unknown): value is ShellProbeResult {
  if (!isRecord(value)) return false;

  return (
    value.type === SHELL_PROBE_RESULT_TYPE &&
    value.version === SHELL_PROBE_VERSION &&
    typeof value.id === "string" &&
    typeof value.buildId === "string" &&
    Array.isArray(value.entries) &&
    value.entries.every(isShellProbeEntry)
  );
}

/* -------------------------------------------------------------------------- */
/* Worker-side pure helpers                                                   */
/* -------------------------------------------------------------------------- */

/**
 * A precache manifest entry, described structurally.
 *
 * Serwist's own `PrecacheEntry` would be an import, and this file may not have
 * one. The two fields below are all the worker reads.
 */
export type ShellManifestEntry = { url: string; revision?: string | null };

/**
 * The build identity this worker will report, read from its own manifest.
 *
 * The `/today` entry's revision is the whole shell's identity: `serwist.config`
 * gives the three shell documents a revision derived from the emitted static
 * assets they reference, so two builds of the same commit that emitted
 * different chunks are two different values here. A worker built without one —
 * a development build has no injected manifest at all — says `unknown` rather
 * than inventing a build it cannot name.
 */
export function shellBuildId(
  manifest: readonly (ShellManifestEntry | string)[] | undefined,
  url: string,
): string {
  if (manifest === undefined) return "unknown";

  for (const entry of manifest) {
    if (typeof entry === "string" || entry.url !== url) continue;
    return typeof entry.revision === "string" && entry.revision !== ""
      ? entry.revision
      : "unknown";
  }

  return "unknown";
}

/** A static asset one cached shell document asks the browser to load. */
export type ShellAssetReference = { url: string; kind: "script" | "style" };

const SHELL_ASSET_PREFIX = "/_next/static/";

const TAG_PATTERN = /<(script|link)\b([^>]*)>/gi;

function attribute(attributes: string, name: string): string | null {
  const match = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i").exec(
    attributes,
  );
  if (match === null) return null;

  return match[2] ?? match[3] ?? null;
}

/**
 * The chunks a cached shell document actually references.
 *
 * This is what binds the answer to the document rather than to the manifest. A
 * worker that only checked "is every entry in my manifest cached" would report
 * a complete shell after a rebuild of the same commit that emitted new chunk
 * names: the new manifest and the new chunks agree with each other, while the
 * cached HTML still asks for the old ones. Reading the references out of the
 * cached HTML asks the question the cold start will ask.
 *
 * Only root-relative `/_next/static/` URLs are collected. Those are the app's
 * own immutable build output — the only thing precached besides the documents
 * themselves — and anything cross-origin is not this worker's to cache.
 */
export function extractShellAssetReferences(html: string): ShellAssetReference[] {
  const references: ShellAssetReference[] = [];
  const seen = new Set<string>();

  for (const match of html.matchAll(TAG_PATTERN)) {
    const tag = (match[1] ?? "").toLowerCase();
    const attributes = match[2] ?? "";

    let url: string | null = null;
    let kind: "script" | "style" | null = null;

    if (tag === "script") {
      url = attribute(attributes, "src");
      kind = "script";
    } else {
      const rel = attribute(attributes, "rel")?.toLowerCase() ?? "";
      const as = attribute(attributes, "as")?.toLowerCase() ?? "";

      if (rel === "stylesheet") {
        url = attribute(attributes, "href");
        kind = "style";
      } else if (rel === "preload" && (as === "script" || as === "style")) {
        url = attribute(attributes, "href");
        kind = as;
      }
    }

    if (url === null || kind === null) continue;
    if (!url.startsWith(SHELL_ASSET_PREFIX)) continue;
    if (seen.has(url)) continue;

    seen.add(url);
    references.push({ url, kind });
  }

  return references;
}
