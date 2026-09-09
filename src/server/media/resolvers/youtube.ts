import { fetchOembedTitle, type MediaResolver } from "./types.ts";

/**
 * YouTube links.
 *
 * Downloading the video would need a scraper binary or an API token, and
 * PRODUCT_SPEC forbids taking on either for this. So the resolver does the one
 * thing a public endpoint allows — reads the title so the entry is recognisable
 * in the inbox — and then asks for an upload, which is the spine of the feature
 * anyway.
 */

const YOUTUBE_OEMBED_ENDPOINT = "https://www.youtube.com/oembed";

const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
  "www.youtu.be",
]);

export function isYoutubeUrl(url: URL): boolean {
  return YOUTUBE_HOSTS.has(url.hostname.toLowerCase());
}

export const youtubeResolver: MediaResolver = {
  name: "youtube",
  canHandle: isYoutubeUrl,
  resolve: async (url, deps) => ({
    kind: "upload_needed",
    resolver: "youtube",
    title: await fetchOembedTitle(YOUTUBE_OEMBED_ENDPOINT, url, deps),
  }),
};
