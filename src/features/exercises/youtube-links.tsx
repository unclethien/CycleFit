import {
  demoVideoLabel,
  playableDemoVideos,
  youtubeSearchUrl,
  type DemoVideo,
} from "@/lib/exercises/youtube-links";

/**
 * YouTube's own play mark, in its own red.
 *
 * The one place the chrome draws a hue outside the Three Meanings Rule
 * (DESIGN.md): it is a third-party brand mark, recognised at a glance, and
 * confined to the mark itself so the button around it stays a plain box.
 */
export function YoutubeMark() {
  return (
    <svg
      className="nx-yt-mark"
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="1.5" y="5" width="21" height="14" rx="4.2" fill="#FF0000" />
      <path d="M10 8.9v6.2l5.4-3.1Z" fill="#FFFFFF" />
    </svg>
  );
}

/**
 * The exercise's YouTube buttons: each demonstration the catalog holds, then a
 * search for its name, which is offered whether or not a demonstration exists
 * (the workbook's link is one video; the search is the way to another).
 *
 * Every one opens a new tab, so a workout in progress stays where it was.
 */
export function YoutubeLinks({
  exerciseName,
  videos,
  variant = "plain",
  testIdPrefix,
}: {
  exerciseName: string;
  videos: readonly DemoVideo[];
  variant?: "ghost" | "plain";
  /** Test ids become `${prefix}-video-${position}` and `${prefix}-search`. */
  testIdPrefix: string;
}) {
  return (
    <>
      {playableDemoVideos(videos).map((video) => (
        <YoutubeButton
          key={video.url}
          href={video.url}
          label={demoVideoLabel(video.position)}
          variant={variant}
          testId={`${testIdPrefix}-video-${String(video.position)}`}
        />
      ))}
      <YoutubeButton
        href={youtubeSearchUrl(exerciseName)}
        label="Search YouTube"
        variant={variant}
        testId={`${testIdPrefix}-search`}
      />
    </>
  );
}

function YoutubeButton({
  href,
  label,
  variant,
  testId,
}: {
  href: string;
  label: string;
  variant: "ghost" | "plain";
  testId: string;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      className="nx-btn nx-yt"
      data-variant={variant}
      data-size="sm"
      data-testid={testId}
    >
      <YoutubeMark />
      <span>{label}</span>
    </a>
  );
}
