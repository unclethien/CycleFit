import Link from "next/link";
import type { ReactNode } from "react";

import { Icon } from "@/components/icon";
import { Media, Row, Section, Thumb } from "@/components/nx";
import { YoutubeMark } from "@/features/exercises/youtube-links";
import {
  demoVideoLabel,
  safeYoutubeUrl,
  youtubeSearchUrl,
} from "@/lib/exercises/youtube-links";
import { ExercisePreferenceToggle } from "./exercise-preference-toggle";
import type { ExerciseDetail } from "@/server/repositories/exercises";

/**
 * `/library/[slug]`: one exercise, as boxes of facts.
 *
 * A Server Component (FRONTEND_DATA_ARCHITECTURE.md §1): the page is a
 * read-only render of the catalog with nothing to do offline, and the one
 * control on it that writes is its own client island.
 *
 * Built around the fields the catalog actually fills. Prose is optional: a
 * description and step-by-step instructions are drawn when the row has them
 * and leave no gap when it does not, so the page never waits on text that will
 * not come. Both are third-party or user text, rendered as plain text only.
 */

const MUSCLE_ROLES: Record<string, string> = {
  target: "Target",
  primary: "Primary",
  secondary: "Secondary",
  tertiary: "Tertiary",
};

const RELATIONSHIPS: Record<string, string> = {
  variation: "Variation",
  progression: "Progression",
  regression: "Regression",
  equipment_swap: "Equipment swap",
};

/**
 * `exercise.media` holds two kinds of thing: files this app stores and
 * serves, and demonstration links the workbook carried. Only the first can be
 * shown on the page; the second is listed under Demonstrations.
 */
function splitMedia(exercise: ExerciseDetail) {
  const stored = exercise.media.filter((item) => item.storagePath !== null);
  const gif = stored.find((item) => item.kind === "gif");
  const still = stored.find((item) => item.kind === "image");
  return {
    gifPath: gif?.storagePath ?? null,
    imagePath: still?.storagePath ?? null,
    // Credit is owed per file (docs/DATA_SOURCES.md), so it is read from the
    // file on the page, not from a constant.
    credit: gif?.attribution ?? still?.attribution ?? null,
    links: exercise.media.filter((item) => item.storagePath === null),
  };
}

export function ExerciseDetailView({
  exercise,
  preference,
}: {
  exercise: ExerciseDetail;
  /** The viewer's own verdict, which the page's two toggles write. */
  preference: { favorite: boolean; disliked: boolean };
}) {
  const media = splitMedia(exercise);

  const facts = [
    ["Type", exercise.modality],
    ["Difficulty", exercise.difficulty],
    ["Mechanics", exercise.mechanics],
    ["Sides", exercise.laterality],
    ["Category", exercise.category],
    ["Body region", exercise.bodyRegion],
    ["Posture", exercise.posture],
    ["Load type", exercise.loadType],
    ["Force type", exercise.forceType],
  ].filter((fact): fact is [string, string] => Boolean(fact[1]));

  const summary = [exercise.modality, exercise.difficulty, exercise.bodyRegion]
    .filter((part): part is string => Boolean(part))
    .join(" · ");

  const patterns = exercise.movementPatterns;
  const planes = exercise.planes.map((plane) => plane.plane);
  const version = exercise.source?.version ? `v${exercise.source.version}` : undefined;

  return (
    <main className="nx-page">
      <header className="nx-pagehdr nx-exhdr">
        <Link href="/library" className="nx-iconbtn" aria-label="Back to library">
          <Icon name="chevronLeft" />
        </Link>
        <Thumb imagePath={media.imagePath} />
        <div>
          <h1 data-testid="exercise-name">{exercise.name}</h1>
          {summary ? <p className="nx-pagehdr-sub">{summary}</p> : null}
        </div>
      </header>

      <div className="grid gap-4">
        {exercise.custom || !exercise.active ? (
          <div className="flex flex-wrap gap-2">
            {exercise.custom ? (
              <span className="nx-label" data-testid="custom-badge">
                Custom
              </span>
            ) : null}
            {!exercise.active ? (
              <span className="nx-label" data-tone="warn" data-testid="retired-badge">
                Retired
              </span>
            ) : null}
          </div>
        ) : null}

        {/* What the movement looks like answers the first question, and makes
            the muscles below easier to read, so the page opens with it. Most
            exercises have no animation, and then nothing renders here at all. */}
        {media.gifPath !== null ? (
          <figure className="nx-exfigure">
            <Media
              gifPath={media.gifPath}
              imagePath={media.imagePath}
              alt={exercise.name}
              testId="detail-animation"
            />
            {media.credit !== null ? (
              <figcaption data-testid="detail-animation-credit">
                {media.credit}
              </figcaption>
            ) : null}
          </figure>
        ) : null}

        {exercise.muscles.length > 0 ? (
          <Section title="Muscles" testId="detail-muscles">
            {exercise.muscles.map((muscle) => (
              <Row
                key={`${muscle.slug}-${muscle.role}`}
                title={muscle.name}
                subtitle={MUSCLE_ROLES[muscle.role] ?? muscle.role}
              />
            ))}
          </Section>
        ) : null}

        {/* After the demo and the muscles, which answer what the reader came
            for. The one thing here the reader can change, and it decides
            whether the next review offers to rotate the movement out. */}
        <ExercisePreferenceToggle
          exerciseId={exercise.id}
          favorite={preference.favorite}
          disliked={preference.disliked}
        />

        {exercise.description ? (
          <p className="nx-exnote">{exercise.description}</p>
        ) : null}

        {/* One step per line in the stored text, so the line breaks are kept. */}
        {exercise.instructions?.trim() ? (
          <p
            className="nx-exnote whitespace-pre-line"
            data-testid="detail-instructions"
          >
            {exercise.instructions.trim()}
          </p>
        ) : null}

        {exercise.equipment.length > 0 ? (
          <Section title="Equipment" testId="detail-equipment">
            {exercise.equipment.map((item) => (
              <Row
                key={`${item.slug}-${item.role}`}
                title={item.name}
                // A pair of dumbbells is a different kit list from one.
                value={item.quantity > 1 ? `× ${String(item.quantity)}` : undefined}
              />
            ))}
          </Section>
        ) : null}

        {patterns.length > 0 || planes.length > 0 ? (
          <Section
            title="Movement"
            footer={
              patterns.length > 0 && planes.length > 0 ? planes.join(" · ") : undefined
            }
          >
            {patterns.length > 0
              ? patterns.map((pattern) => (
                  <Row key={pattern.slug} title={pattern.name} />
                ))
              : planes.map((plane) => <Row key={plane} title={plane} />)}
          </Section>
        ) : null}

        {exercise.aliases.length > 0 ? (
          <Section title="Also known as">
            <Row title={exercise.aliases.join(", ")} />
          </Section>
        ) : null}

        {exercise.variants.length > 0 ? (
          <Section title="Related" testId="detail-variants">
            {exercise.variants.map((variant) => (
              <Row
                key={`${variant.slug}-${String(variant.inverse)}`}
                href={`/library/${variant.slug}`}
                title={variant.name}
                // The link is stored once, one way round. Read from the other
                // end it says what this exercise is to that one.
                subtitle={
                  variant.inverse
                    ? "Is the base of this"
                    : (RELATIONSHIPS[variant.relationship] ?? variant.relationship)
                }
                accessory="chevron"
              />
            ))}
          </Section>
        ) : null}

        {/* Always drawn: past the workbook's own links, a search is always
            there to offer. */}
        <Section title="Demonstrations" testId="detail-media">
          {media.links.map((item) => {
            const key = `${item.kind}-${String(item.position)}`;
            // A YouTube demonstration reads as what it is, under YouTube's mark;
            // a URL that is not an https YouTube address is not drawn as one.
            const video =
              item.kind === "external_demo_url" && item.externalUrl
                ? safeYoutubeUrl(item.externalUrl)
                : null;
            if (video !== null) {
              return (
                <OutboundRow
                  key={key}
                  href={video}
                  leading={<YoutubeMark />}
                  title={demoVideoLabel(item.position)}
                  subtitle={item.attribution}
                  testId={`detail-youtube-video-${String(item.position)}`}
                />
              );
            }
            return item.externalUrl ? (
              <OutboundRow
                key={key}
                href={item.externalUrl}
                title={item.kind}
                subtitle={item.attribution}
              />
            ) : (
              <Row key={key} title={item.kind} subtitle={item.attribution} />
            );
          })}
          <OutboundRow
            href={youtubeSearchUrl(exercise.name)}
            leading={<YoutubeMark />}
            title="Search YouTube"
            subtitle="More videos of this movement"
            testId="detail-youtube-search"
          />
        </Section>

        {/* The catalogue's taxonomy, for whoever asks: folded and closed, so
            it never stands between the reader and the movement. */}
        {facts.length > 0 ? (
          <details className="nx-box nx-fold" data-testid="detail-facts">
            <summary className="nx-box-head">Details</summary>
            {facts.map(([label, value]) => (
              <Row key={label} title={label} value={value} />
            ))}
          </details>
        ) : null}

        {/* The workbook's licence asks for attribution on every row that came
            from it (docs/DATA_SOURCES.md): leaving this out breaks the licence. */}
        {exercise.source ? (
          <Section
            title="Source"
            testId="detail-source"
            footer={
              exercise.source.license
                ? `Licence: ${withoutRepoPath(exercise.source.license)}`
                : undefined
            }
          >
            {exercise.source.url ? (
              <OutboundRow
                href={exercise.source.url}
                title={exercise.source.name}
                subtitle={exercise.source.attribution}
                value={version}
              />
            ) : (
              <Row
                title={exercise.source.name}
                subtitle={exercise.source.attribution}
                value={version}
              />
            )}
          </Section>
        ) : null}
      </div>
    </main>
  );
}

/** A row that opens another site in a new tab; `Row` links inside the app only. */
function OutboundRow({
  href,
  title,
  subtitle,
  value,
  leading,
  testId,
}: {
  href: string;
  /** A mark before the title, such as the YouTube logo on a video row. */
  leading?: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  value?: ReactNode;
  testId?: string;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      className="nx-row"
      data-tappable="true"
      data-testid={testId}
    >
      {leading}
      <span className="nx-row-main">
        <span className="nx-row-title">{title}</span>
        {subtitle ? <span className="nx-row-sub">{subtitle}</span> : null}
      </span>
      {value != null ? <span className="nx-row-value">{value}</span> : null}
      <Icon name="link" />
    </a>
  );
}

/**
 * The imported licence names a file in this repository ("see docs/…") for the
 * people who run the app. A lifter cannot open it, so the page leaves it off.
 */
function withoutRepoPath(license: string): string {
  return license.replace(/\s*[—–-]\s*see docs\/\S+$/u, "");
}
