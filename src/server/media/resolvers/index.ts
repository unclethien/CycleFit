import { lookup as dnsLookup } from "node:dns/promises";

import { genericResolver } from "./generic.ts";
import { instagramResolver } from "./instagram.ts";
import { parsePublicHttpUrl } from "./public-url.ts";
import { tiktokResolver } from "./tiktok.ts";
import {
  refuse,
  type FetchFn,
  type InspirationResolution,
  type LookupFn,
  type MediaResolver,
} from "./types.ts";
import { youtubeResolver } from "./youtube.ts";

/**
 * One URL in, one resolution out.
 *
 * The order matters: the platform resolvers claim their hosts first so a
 * TikTok link is never downloaded as a generic file, and `generic` — which
 * claims everything — is last. The public-URL rules run before any resolver is
 * chosen, so a refused host costs no request, not even a DNS lookup.
 */

const RESOLVERS: readonly MediaResolver[] = [
  instagramResolver,
  tiktokResolver,
  youtubeResolver,
  genericResolver,
];

/** Every address behind the name, so a split-horizon answer cannot slip past. */
const defaultLookup: LookupFn = (hostname) => dnsLookup(hostname, { all: true });

export type ResolveInspirationUrlDeps = {
  fetch?: FetchFn;
  lookup?: LookupFn;
};

export async function resolveInspirationUrl(
  url: string,
  deps: ResolveInspirationUrlDeps = {},
): Promise<InspirationResolution> {
  const checked = parsePublicHttpUrl(url);
  if (!checked.ok) return refuse(checked.reason);

  const resolved = {
    fetch: deps.fetch ?? ((input, init) => globalThis.fetch(input, init)),
    lookup: deps.lookup ?? defaultLookup,
  };

  const resolver = RESOLVERS.find((entry) => entry.canHandle(checked.url));

  // Unreachable while `generic` claims everything, and kept because that is a
  // property of one line in this file rather than of the type.
  if (resolver === undefined) {
    return { kind: "upload_needed", resolver: "upload", title: null };
  }

  return resolver.resolve(checked.url, resolved);
}

export {
  assertPublicAddress,
  isPrivateAddress,
  parsePublicHttpUrl,
} from "./public-url.ts";
export { genericResolver, instagramResolver, tiktokResolver, youtubeResolver };
export type {
  FetchFn,
  InspirationResolution,
  LookupFn,
  MediaResolver,
  ResolvedInspirationMedia,
} from "./types.ts";
