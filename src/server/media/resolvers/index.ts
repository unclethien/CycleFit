import { requestPublicHttp, resolveAllAddresses } from "../public-http.ts";
import { genericResolver } from "./generic.ts";
import { instagramResolver } from "./instagram.ts";
import { parsePublicHttpUrl } from "./public-url.ts";
import { tiktokResolver } from "./tiktok.ts";
import {
  refuse,
  type InspirationResolution,
  type LookupFn,
  type MediaResolver,
  type PublicHttp,
} from "./types.ts";
import { youtubeResolver } from "./youtube.ts";

/**
 * One URL in, one resolution out.
 *
 * The order matters: the platform resolvers claim their hosts first so a
 * TikTok link is never downloaded as a generic file, and `generic` — which
 * claims everything — is last. The public-URL rules run before any resolver is
 * chosen, so a refused host costs no request, not even a DNS lookup.
 *
 * Every request after that goes through the pinned transport. Production
 * always gets `requestPublicHttp` and the system resolver; `http` and `lookup`
 * are there for tests, which hand in the transport's test-only entry point.
 */

const RESOLVERS: readonly MediaResolver[] = [
  instagramResolver,
  tiktokResolver,
  youtubeResolver,
  genericResolver,
];

export type ResolveInspirationUrlDeps = {
  http?: PublicHttp;
  lookup?: LookupFn;
};

export async function resolveInspirationUrl(
  url: string,
  deps: ResolveInspirationUrlDeps = {},
): Promise<InspirationResolution> {
  const checked = parsePublicHttpUrl(url);
  if (!checked.ok) return refuse(checked.reason);

  const resolved = {
    http: deps.http ?? requestPublicHttp,
    lookup: deps.lookup ?? resolveAllAddresses,
  };

  const resolver = RESOLVERS.find((entry) => entry.canHandle(checked.url));

  // Unreachable while `generic` claims everything, and kept because that is a
  // property of one line in this file rather than of the type.
  if (resolver === undefined) {
    return { kind: "upload_needed", resolver: "upload", title: null };
  }

  return resolver.resolve(checked.url, resolved);
}

export { isPrivateAddress, parsePublicHttpUrl } from "./public-url.ts";
export { genericResolver, instagramResolver, tiktokResolver, youtubeResolver };
export type {
  InspirationResolution,
  LookupFn,
  MediaResolver,
  PublicHttp,
  ResolvedInspirationMedia,
} from "./types.ts";
