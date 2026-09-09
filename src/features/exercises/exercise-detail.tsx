/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/sheets.jsx, exerciseDetailSheet — the media slot, name, tags
 * and grouped facts), licensed AGPL-3.0-or-later; see NOTICE.md. Adapted: a
 * route rendered on the server rather than a sheet, with the catalog's
 * muscles, equipment, variants, media and licence provenance as grouped rows.
 */
import Link from "next/link";
import type { ReactNode } from "react";

import { Row, Section } from "@/components/controls";
import { Icon } from "@/components/icon";
import { Media, Thumb } from "@/components/media";
import { ExercisePreferenceToggle } from "./exercise-preference-toggle";
import type { ExerciseDetail } from "@/server/repositories/exercises";

/**
 * `/library/[slug]` presentation.
 *
 * A plain server component — no "use client". §1 puts the non-search library
 * detail under Server Components: it is read-only, DB-authoritative and has no
 * offline requirement, so there is nothing for a client bundle to do here.
 *
 * Imported rows have `description === null` — the workbook has no such column
 * (docs/EXERCISE_IMPORT.md) — so the layout is built around the fields that are
 * actually populated rather than around prose that will not be there.
 */

const MUSCLE_ROLE_LABELS: Record<string, string> = {
  target: "Target",
  primary: "Primary",
  secondary: "Secondary",
  tertiary: "Tertiary",
};

const VARIANT_LABELS: Record<string, string> = {
  variation: "Variation",
  progression: "Progression",
  regression: "Regression",
  equipment_swap: "Equipment swap",
};

/**
 * The animation, the still and the attribution that has to travel with them.
 *
 * `exercise.media` mixes two unrelated things: files this app serves, written
 * by the media fetch, and `external_demo_url` links the workbook carried. Only
 * the first kind can be shown, and the second kind still belongs in the
 * Demonstrations list, so they are separated once here.
 */
function localMedia(exercise: ExerciseDetail) {
  const stored = exercise.media.filter((item) => item.storagePath !== null);
  const gif = stored.find((item) => item.kind === "gif") ?? null;
  const image = stored.find((item) => item.kind === "image") ?? null;

  return {
    gifPath: gif?.storagePath ?? null,
    imagePath: image?.storagePath ?? null,
    // docs/DATA_SOURCES.md makes this a per-row obligation, so it is read off
    // the row that is actually being shown rather than from a constant.
    attribution: gif?.attribution ?? image?.attribution ?? null,
    external: exercise.media.filter((item) => item.storagePath === null),
  };
}

export function ExerciseDetailView({
  exercise,
  preference,
}: {
  exercise: ExerciseDetail;
  /** The viewer's own verdict, for the two buttons the page can write. */
  preference: { favorite: boolean; disliked: boolean };
}) {
  const media = localMedia(exercise);

  const facts: { label: string; value: string | null }[] = [
    { label: "Modality", value: exercise.modality },
    { label: "Difficulty", value: exercise.difficulty },
    { label: "Mechanics", value: exercise.mechanics },
    { label: "Laterality", value: exercise.laterality },
    { label: "Category", value: exercise.category },
    { label: "Body region", value: exercise.bodyRegion },
    { label: "Posture", value: exercise.posture },
    { label: "Load type", value: exercise.loadType },
    { label: "Force type", value: exercise.forceType },
  ];

  const populated = facts.filter((fact) => fact.value !== null && fact.value !== "");

  const summary = [exercise.modality, exercise.difficulty, exercise.bodyRegion]
    .filter((value): value is string => Boolean(value))
    .join(" · ");

  return (
    <main className="page">
      <div className="hdr back">
        <Link href="/library" className="iconbtn" aria-label="Back to library">
          <Icon name="chevronLeft" />
        </Link>
        <Thumb imagePath={media.imagePath} />
        <div className="grow">
          <h1 data-testid="exercise-name">{exercise.name}</h1>
          {summary ? <div className="sub">{summary}</div> : null}
        </div>
      </div>

      {exercise.custom || !exercise.active ? (
        <div className="detail-tags">
          {exercise.custom ? (
            <span className="tag acc" data-testid="custom-badge">
              Custom
            </span>
          ) : null}
          {!exercise.active ? (
            <span className="tag warn" data-testid="retired-badge">
              Retired
            </span>
          ) : null}
        </div>
      ) : null}

      {/*
        Above the facts, because it is the one thing on this page the visitor
        can change: what they think of the movement decides whether the next
        review offers to rotate it away.
      */}
      <ExercisePreferenceToggle
        exerciseId={exercise.id}
        favorite={preference.favorite}
        disliked={preference.disliked}
      />

      {exercise.description ? (
        <p className="sect-note">{exercise.description}</p>
      ) : null}

      <Section title="Details">
        {populated.map((fact) => (
          <Row key={fact.label} title={fact.label} value={fact.value} />
        ))}
      </Section>

      {/*
        Above the muscles, which is where openGym puts it: the first question
        someone opening an exercise has is what the movement looks like, and
        every fact below is easier to read once that is answered. Renders
        nothing when the dataset has no animation for this exercise, which is
        the common case.
      */}
      <Media
        gifPath={media.gifPath}
        imagePath={media.imagePath}
        alt={exercise.name}
        testId="detail-animation"
      />
      {media.gifPath !== null && media.attribution !== null ? (
        <p className="exmedia-credit" data-testid="detail-animation-credit">
          {media.attribution}
        </p>
      ) : null}

      {exercise.muscles.length > 0 ? (
        <Section title="Muscles" testId="detail-muscles">
          {exercise.muscles.map((muscle) => (
            <Row
              key={`${muscle.slug}-${muscle.role}`}
              title={muscle.name}
              subtitle={MUSCLE_ROLE_LABELS[muscle.role] ?? muscle.role}
            />
          ))}
        </Section>
      ) : null}

      {exercise.equipment.length > 0 ? (
        <Section title="Equipment" testId="detail-equipment">
          {exercise.equipment.map((item) => (
            <Row
              key={`${item.slug}-${item.role}`}
              title={item.name}
              // Quantity is meaningful here: a pair of dumbbells is not the
              // same kit requirement as one.
              value={item.quantity > 1 ? `× ${String(item.quantity)}` : undefined}
            />
          ))}
        </Section>
      ) : null}

      {exercise.movementPatterns.length > 0 || exercise.planes.length > 0 ? (
        <Section
          title="Movement"
          footer={
            exercise.movementPatterns.length > 0 && exercise.planes.length > 0
              ? exercise.planes.map((plane) => plane.plane).join(" · ")
              : undefined
          }
        >
          {exercise.movementPatterns.length > 0
            ? exercise.movementPatterns.map((pattern) => (
                <Row key={pattern.slug} title={pattern.name} />
              ))
            : exercise.planes.map((plane) => (
                <Row key={plane.plane} title={plane.plane} />
              ))}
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
              // The link is stored once, in one direction, but the page has to
              // read it from whichever side the visitor arrived on — so a
              // progression's page says what it progresses from rather than
              // repeating the word the row carries.
              subtitle={
                variant.inverse
                  ? "Is the base of this"
                  : (VARIANT_LABELS[variant.relationship] ?? variant.relationship)
              }
              accessory="chevron"
            />
          ))}
        </Section>
      ) : null}

      {/* Links out, not the files above: a row reading "gif" next to the
          animation it describes is noise. */}
      {media.external.length > 0 ? (
        <Section title="Demonstrations" testId="detail-media">
          {media.external.map((item) =>
            item.externalUrl ? (
              <ExternalRow
                key={`${item.kind}-${String(item.position)}`}
                href={item.externalUrl}
                title={item.kind}
                subtitle={item.attribution}
              />
            ) : (
              <Row
                key={`${item.kind}-${String(item.position)}`}
                title={item.kind}
                subtitle={item.attribution}
              />
            ),
          )}
        </Section>
      ) : null}

      {/*
        Provenance is not optional decoration. docs/DATA_SOURCES.md makes
        attribution a per-row obligation for the licensed workbook this catalog
        comes from, so a detail page that omits it breaks the licence rather
        than merely looking incomplete.
      */}
      {exercise.source ? (
        <Section
          title="Source"
          testId="detail-source"
          footer={
            exercise.source.license ? `Licence: ${exercise.source.license}` : undefined
          }
        >
          {exercise.source.url ? (
            <ExternalRow
              href={exercise.source.url}
              title={exercise.source.name}
              subtitle={exercise.source.attribution}
              value={
                exercise.source.version ? `v${exercise.source.version}` : undefined
              }
            />
          ) : (
            <Row
              title={exercise.source.name}
              subtitle={exercise.source.attribution}
              value={
                exercise.source.version ? `v${exercise.source.version}` : undefined
              }
            />
          )}
        </Section>
      ) : null}
    </main>
  );
}

/** A row that leaves the app: `Row` only knows internal links. */
function ExternalRow({
  href,
  title,
  subtitle,
  value,
}: {
  href: string;
  title: ReactNode;
  subtitle?: ReactNode;
  value?: ReactNode;
}) {
  return (
    <a href={href} target="_blank" rel="noreferrer noopener" className="lrow tap">
      <span className="lrow-m">
        <span className="lrow-t">{title}</span>
        {subtitle ? <span className="lrow-s">{subtitle}</span> : null}
      </span>
      {value != null ? <span className="lrow-v">{value}</span> : null}
      <Icon name="link" className="lrow-c" />
    </a>
  );
}
