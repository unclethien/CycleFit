import { fetchOembedTitle, type MediaResolver } from "./types.ts";

/**
 * TikTok links: the same deal as YouTube — a title from the public oEmbed
 * endpoint, then an upload prompt. The endpoint answers without a token today
 * and may stop; a null title is already the handled case.
 */

const TIKTOK_OEMBED_ENDPOINT = "https://www.tiktok.com/oembed";

const TIKTOK_HOST_PATTERN = /(?:^|\.)(?:tiktok\.com|tiktokv\.com)$/;

export function isTiktokUrl(url: URL): boolean {
  return TIKTOK_HOST_PATTERN.test(url.hostname.toLowerCase());
}

export const tiktokResolver: MediaResolver = {
  name: "tiktok",
  canHandle: isTiktokUrl,
  resolve: async (url, deps) => ({
    kind: "upload_needed",
    resolver: "tiktok",
    title: await fetchOembedTitle(TIKTOK_OEMBED_ENDPOINT, url, deps),
  }),
};
