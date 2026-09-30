/**
 * The two ways out to YouTube an exercise offers: its own demonstration videos
 * from the catalog, and a search for its name.
 *
 * Both are links, never embeds or copies: the videos belong to their channels
 * and are never fetched or rehosted (docs/DATA_SOURCES.md).
 */

/** A catalog demonstration, as `exercise_media` stores it. */
export type DemoVideo = { url: string; position: number };

const YOUTUBE_HOSTS = new Set([
  "youtu.be",
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
]);

/**
 * The URL, if it is an https YouTube address; null otherwise.
 *
 * `external_url` is a text column filled by importers, so it is checked before
 * it becomes an `href`: anything but an https YouTube address (a `javascript:`
 * URL above all) is dropped rather than drawn.
 */
export function safeYoutubeUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && YOUTUBE_HOSTS.has(parsed.hostname)
      ? parsed.toString()
      : null;
  } catch {
    return null;
  }
}

/**
 * What a demonstration is, by its catalog position: the workbook's first
 * YouTube column is a short demonstration and its second an in-depth
 * explanation (docs/EXERCISE_IMPORT.md, columns C and D).
 */
export function demoVideoLabel(position: number): string {
  if (position === 1) return "Watch demo";
  if (position === 2) return "Watch in-depth";
  return "Watch video";
}

/**
 * The exercise's demonstrations worth drawing, in catalog order and with
 * unusable or repeated URLs dropped.
 */
export function playableDemoVideos(videos: readonly DemoVideo[]): DemoVideo[] {
  const seen = new Set<string>();
  const playable: DemoVideo[] = [];
  for (const video of [...videos].sort((a, b) => a.position - b.position)) {
    const url = safeYoutubeUrl(video.url);
    if (url === null || seen.has(url)) continue;
    seen.add(url);
    playable.push({ url, position: video.position });
  }
  return playable;
}

/**
 * A YouTube search for an exercise's name, offered beside any demonstration the
 * catalog holds: a workbook link is one video of one coach, and the search is
 * the way to a second opinion on form. "exercise" is appended because a bare
 * movement name ("Bird Dog", "Farmer's Carry") otherwise surfaces unrelated
 * videos.
 */
export function youtubeSearchUrl(exerciseName: string): string {
  const query = `${exerciseName.trim()} exercise`;
  return `https://www.youtube.com/results?${new URLSearchParams({ search_query: query }).toString()}`;
}
