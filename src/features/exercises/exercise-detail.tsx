import Link from "next/link";
import type { ReactNode } from "react";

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

export function ExerciseDetailView({ exercise }: { exercise: ExerciseDetail }) {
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

  return (
    <main className="mx-auto flex min-h-dvh max-w-3xl flex-col gap-6 px-4 py-8 sm:px-6">
      <header className="flex flex-col gap-2">
        <Link
          href="/library"
          className="text-sm text-[var(--color-ink-muted)] underline"
        >
          ← Library
        </Link>
        <h1 className="text-2xl font-semibold" data-testid="exercise-name">
          {exercise.name}
        </h1>
        <div className="flex flex-wrap gap-2 text-sm text-[var(--color-ink-muted)]">
          {exercise.custom ? <span data-testid="custom-badge">Custom</span> : null}
          {!exercise.active ? <span data-testid="retired-badge">Retired</span> : null}
        </div>
      </header>

      {exercise.description ? <p>{exercise.description}</p> : null}

      <Panel title="Details">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3">
          {populated.map((fact) => (
            <div key={fact.label}>
              <dt className="text-[var(--color-ink-muted)]">{fact.label}</dt>
              <dd>{fact.value}</dd>
            </div>
          ))}
        </dl>
      </Panel>

      {exercise.muscles.length > 0 ? (
        <Panel title="Muscles">
          <ul className="flex flex-col gap-1 text-sm" data-testid="detail-muscles">
            {exercise.muscles.map((muscle) => (
              <li key={`${muscle.slug}-${muscle.role}`}>
                <span className="text-[var(--color-ink-muted)]">
                  {MUSCLE_ROLE_LABELS[muscle.role] ?? muscle.role}
                </span>{" "}
                {muscle.name}
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}

      {exercise.equipment.length > 0 ? (
        <Panel title="Equipment">
          <ul className="flex flex-col gap-1 text-sm" data-testid="detail-equipment">
            {exercise.equipment.map((item) => (
              <li key={`${item.slug}-${item.role}`}>
                {item.name}
                {/* Quantity is meaningful here: a pair of dumbbells is not the
                    same kit requirement as one. */}
                {item.quantity > 1 ? ` × ${String(item.quantity)}` : ""}
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}

      {exercise.movementPatterns.length > 0 || exercise.planes.length > 0 ? (
        <Panel title="Movement">
          {exercise.movementPatterns.length > 0 ? (
            <p className="text-sm">
              {exercise.movementPatterns.map((pattern) => pattern.name).join(" · ")}
            </p>
          ) : null}
          {exercise.planes.length > 0 ? (
            <p className="text-sm text-[var(--color-ink-muted)]">
              {exercise.planes.map((plane) => plane.plane).join(" · ")}
            </p>
          ) : null}
        </Panel>
      ) : null}

      {exercise.aliases.length > 0 ? (
        <Panel title="Also known as">
          <p className="text-sm">{exercise.aliases.join(", ")}</p>
        </Panel>
      ) : null}

      {exercise.variants.length > 0 ? (
        <Panel title="Related">
          <ul className="flex flex-col gap-1 text-sm" data-testid="detail-variants">
            {exercise.variants.map((variant) => (
              <li key={`${variant.slug}-${String(variant.inverse)}`}>
                <Link href={`/library/${variant.slug}`} className="underline">
                  {variant.name}
                </Link>{" "}
                <span className="text-[var(--color-ink-muted)]">
                  {/* The link is stored once, in one direction, but the page
                      has to read it from whichever side the visitor arrived
                      on — so a progression's page says what it progresses
                      from rather than repeating the word the row carries. */}
                  {variant.inverse
                    ? "is the base of this"
                    : (VARIANT_LABELS[variant.relationship] ?? variant.relationship)}
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}

      {exercise.media.length > 0 ? (
        <Panel title="Demonstrations">
          <ul className="flex flex-col gap-1 text-sm" data-testid="detail-media">
            {exercise.media.map((item) => (
              <li key={`${item.kind}-${String(item.position)}`}>
                {item.externalUrl ? (
                  <a
                    href={item.externalUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="underline"
                  >
                    {item.kind}
                  </a>
                ) : (
                  item.kind
                )}
                {item.attribution ? (
                  <span className="text-[var(--color-ink-muted)]">
                    {" "}
                    — {item.attribution}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}

      {/*
        Provenance is not optional decoration. docs/DATA_SOURCES.md makes
        attribution a per-row obligation for the licensed workbook this catalog
        comes from, so a detail page that omits it breaks the licence rather
        than merely looking incomplete.
      */}
      {exercise.source ? (
        <Panel title="Source">
          <p className="text-sm" data-testid="detail-source">
            {exercise.source.url ? (
              <a
                href={exercise.source.url}
                target="_blank"
                rel="noreferrer noopener"
                className="underline"
              >
                {exercise.source.name}
              </a>
            ) : (
              exercise.source.name
            )}
            {exercise.source.version ? ` (v${exercise.source.version})` : ""}
          </p>
          {exercise.source.attribution ? (
            <p className="text-sm text-[var(--color-ink-muted)]">
              {exercise.source.attribution}
            </p>
          ) : null}
          {exercise.source.license ? (
            <p className="text-sm text-[var(--color-ink-muted)]">
              Licence: {exercise.source.license}
            </p>
          ) : null}
        </Panel>
      ) : null}
    </main>
  );
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-4 py-4">
      <h2 className="mb-2 text-lg font-medium">{title}</h2>
      {children}
    </section>
  );
}
