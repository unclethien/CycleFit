/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/views/Library.jsx, the exercise rows, empty state and "Show
 * more"), licensed AGPL-3.0-or-later; see NOTICE.md. Adapted: rows arrive from
 * the server a page at a time and link to a detail route; there is no
 * best-weight tag and no "Plan" button.
 */
"use client";

import Link from "next/link";
import type { ReactNode } from "react";

import { Button } from "@/components/controls";
import { Icon } from "@/components/icon";
import { Thumb } from "@/components/media";
import type { ExerciseListRow } from "@/server/repositories/exercises";

/**
 * One exercise row. The square on the left is the still from the exercise
 * dataset where there is one, and openGym's dumbbell glyph where there is not —
 * which is most rows, so the glyph is the ordinary case rather than a fallback.
 */
export function ExerciseItem({
  row,
  trailing,
}: {
  row: ExerciseListRow;
  trailing?: ReactNode;
}) {
  return (
    <Link href={`/library/${row.slug}`} className="item" data-testid="exercise-link">
      <Thumb imagePath={row.thumbnailPath} />
      <div className="grow">
        <div className="tt">{row.name}</div>
        <div className="ss">{describeRow(row)}</div>
      </div>
      {row.custom ? <span className="tag acc">Custom</span> : null}
      {trailing}
      <Icon name="chevronRight" className="chev" />
    </Link>
  );
}

/**
 * "Chest · Barbell": the muscle the exercise is for and what it needs, the two
 * things a person scanning a list decides on. Falls back through the primary
 * muscle and body region to the modality so a sparse custom row still says
 * something.
 */
function describeRow(row: ExerciseListRow): string {
  const muscle = row.targetMuscles[0] ?? row.primaryMuscles[0] ?? row.bodyRegion;
  const gear = row.equipment[0] ?? row.modality;
  return [muscle, gear].filter((part): part is string => Boolean(part)).join(" · ");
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
      <p className="small err" role="alert">
        Could not load exercises.
      </p>
    );
  }

  if (isPending) {
    return <p className="small dim">Loading…</p>;
  }

  if (rows.length === 0) {
    return (
      <div className="empty" data-testid="no-exercises">
        <div className="ico">
          <Icon name="magnifier" />
        </div>
        No exercises match.
      </div>
    );
  }

  return (
    <>
      <div className="list" data-testid="exercise-list">
        {rows.map((row) => (
          <ExerciseItem key={row.id} row={row} />
        ))}
      </div>
      {/* Paging is a server round-trip: the next page is fetched, never
          sliced from rows already here. */}
      {hasMore ? (
        <Button
          variant="tinted"
          className="more"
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
