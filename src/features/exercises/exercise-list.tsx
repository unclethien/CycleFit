/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/views/Library.jsx, the exercise rows, empty state and "Show
 * more"), licensed AGPL-3.0-or-later; see NOTICE.md. Adapted: rows arrive from
 * the server a page at a time and link to a detail route; there is no
 * best-weight tag and no "Plan" button; drawn in the Contribution log world.
 */
"use client";

import Link from "next/link";
import type { ReactNode } from "react";

import { Icon } from "@/components/icon";
import { Button, Row, Thumb } from "@/components/nx";
import type { ExerciseListRow } from "@/server/repositories/exercises";

/**
 * An exercise as a row in the library's box: its picture, its name, and the
 * two facts a person scanning a list decides on. The whole row is the link to
 * its page; `trailing` sits before the chevron (the semantic search puts its
 * match score there).
 */
export function ExerciseItem({
  row,
  trailing,
}: {
  row: ExerciseListRow;
  trailing?: ReactNode;
}) {
  return (
    <Link
      href={`/library/${row.slug}`}
      className="nx-row nx-exrow"
      data-tappable="true"
      data-testid="exercise-link"
    >
      <Thumb imagePath={row.thumbnailPath} />
      <span className="nx-row-main">
        <span className="nx-row-title">{row.name}</span>
        <span className="nx-row-sub">{summary(row)}</span>
      </span>
      {row.custom ? <span className="nx-label">Custom</span> : null}
      {trailing}
      <Icon name="chevronRight" />
    </Link>
  );
}

/**
 * What it works and what it needs ("Chest · Barbell"). A sparse custom row
 * falls back to its primary muscle, its body region and its modality, so it
 * still says something.
 */
function summary(row: ExerciseListRow): string {
  const works = row.targetMuscles[0] ?? row.primaryMuscles[0] ?? row.bodyRegion;
  const needs = row.equipment[0] ?? row.modality;
  return [works, needs].filter((part): part is string => Boolean(part)).join(" · ");
}

export function ExerciseList({
  rows,
  isPending,
  isError,
  hasMore,
  isLoadingMore,
  onMore,
}: {
  rows: ExerciseListRow[];
  isPending: boolean;
  isError: boolean;
  hasMore: boolean;
  isLoadingMore: boolean;
  onMore: () => void;
}) {
  if (isError) {
    return (
      <p className="nx-note" data-tone="error" role="alert">
        Could not load exercises.
      </p>
    );
  }

  if (isPending) {
    return <p className="nx-note">Loading…</p>;
  }

  if (rows.length === 0) {
    return (
      <div className="nx-box" data-testid="no-exercises">
        <Row icon="magnifier" title="No exercises match." />
      </div>
    );
  }

  return (
    <>
      <div className="nx-box nx-exgrid" data-testid="exercise-list">
        {rows.map((row) => (
          <ExerciseItem key={row.id} row={row} />
        ))}
      </div>
      {/* The next page is a request under the same key, never a slice of
          rows already on the screen. */}
      {hasMore ? (
        <Button
          className="w-full"
          onClick={onMore}
          disabled={isLoadingMore}
          data-testid="load-more"
        >
          {isLoadingMore ? "Loading…" : "Show more"}
        </Button>
      ) : null}
    </>
  );
}
