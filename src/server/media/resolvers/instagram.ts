import { type MediaResolver } from "./types.ts";

/**
 * Instagram links.
 *
 * No network call at all: the oEmbed endpoint has required an app token since
 * 2020 and the page markup is behind a login wall, so every request would be a
 * guaranteed failure with a latency cost. Asking for the upload immediately is
 * the honest answer, and it is the same downstream path as every other entry.
 */

const INSTAGRAM_HOST_PATTERN = /(?:^|\.)(?:instagram\.com|instagr\.am)$/;

export function isInstagramUrl(url: URL): boolean {
  return INSTAGRAM_HOST_PATTERN.test(url.hostname.toLowerCase());
}

export const instagramResolver: MediaResolver = {
  name: "instagram",
  canHandle: isInstagramUrl,
  resolve: () =>
    Promise.resolve({ kind: "upload_needed", resolver: "instagram", title: null }),
};
