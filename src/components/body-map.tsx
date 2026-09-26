/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/components/BodyMap.jsx), licensed AGPL-3.0-or-later; see
 * NOTICE.md. The geometry it draws comes from MuscleMap by Melih Colpan,
 * licensed MIT; see @/components/body-paths and NOTICE.md.
 *
 * Adapted: the regions are tapped as real buttons rather than click handlers on
 * `<path>`, so the map is reachable from a keyboard and announced by name; the
 * shared module-level cache is replaced by a component-level dynamic import;
 * and the figure is drawn in the Contribution log world's ramp.
 */
"use client";

import { useEffect, useState } from "react";

import type { BodyPaths, BodyView } from "@/components/body-paths";
import {
  BODY_REGIONS,
  INERT_REGIONS,
  REGION_NAMES,
  type BodyRegion,
} from "@/domain/muscles/body-regions";

/**
 * Front and back of a body, each region shaded on the training ramp by how
 * hard it was worked.
 *
 * The geometry is about 45 KB and one screen draws it, so it is imported on
 * first render instead of riding in the main bundle. Until it lands a
 * placeholder holds the map's height, so nothing below it moves.
 */

/** Shared by every mounted map, so a second one costs no second fetch. */
let cache: BodyPaths | null = null;
let pending: Promise<BodyPaths | null> | null = null;

function useBodyPaths(): BodyPaths | null {
  const [paths, setPaths] = useState<BodyPaths | null>(cache);

  useEffect(() => {
    if (cache) return;
    let alive = true;
    pending ??= import("@/components/body-paths").then(
      (module) => {
        cache = module.default;
        return cache;
      },
      () => {
        // A chunk can go missing from a page left open across a deploy. That
        // is transient, so the next mount asks again; answering null keeps a
        // failure the reader can do nothing about from surfacing as an
        // unhandled rejection.
        pending = null;
        return null;
      },
    );
    // A failed chunk leaves the placeholder up: the map is a reading, and
    // there is nothing for the reader to do about it.
    void pending.then((loaded) => {
      if (alive && loaded) setPaths(loaded);
    });
    return () => {
      alive = false;
    };
  }, []);

  return paths;
}

function View({
  view,
  caption,
  label,
  levels,
  selected,
  onRegion,
}: {
  view: BodyView;
  caption: string;
  label: string;
  levels: Record<BodyRegion, number>;
  selected: BodyRegion | null;
  onRegion?: (region: BodyRegion) => void;
}) {
  /*
   * A group, not an image, once the regions can be pressed: `role="img"`
   * flattens its subtree, and every region button under it would be reached
   * by Tab and announced as nothing.
   */
  return (
    <figure>
      <svg viewBox={view.vb} role={onRegion ? "group" : "img"} aria-label={label}>
        {INERT_REGIONS.flatMap((part) =>
          (view.p[part] ?? []).map((d, index) => (
            <path
              key={`${part}${String(index)}`}
              d={d}
              data-inert=""
              aria-hidden="true"
            />
          )),
        )}
        {BODY_REGIONS.map((region) => {
          const shapes = view.p[region] ?? [];
          if (shapes.length === 0) return null;
          const level = levels[region];
          const name = REGION_NAMES[region];

          // One group per region, not a handler per path: a region can be
          // three or four separate shapes, and it is pressed once by name.
          return (
            <g
              key={region}
              role={onRegion ? "button" : undefined}
              tabIndex={onRegion ? 0 : undefined}
              aria-label={onRegion ? name : undefined}
              aria-pressed={onRegion ? selected === region : undefined}
              data-testid={`body-region-${region}`}
              data-level={level}
              data-selected={selected === region || undefined}
              onClick={onRegion ? () => onRegion(region) : undefined}
              onKeyDown={
                onRegion
                  ? (event) => {
                      if (event.key !== "Enter" && event.key !== " ") return;
                      event.preventDefault();
                      onRegion(region);
                    }
                  : undefined
              }
            >
              <title>{name}</title>
              {shapes.map((d, index) => (
                <path key={index} d={d} data-level={level} aria-hidden="true" />
              ))}
            </g>
          );
        })}
      </svg>
      <figcaption aria-hidden="true">{caption}</figcaption>
    </figure>
  );
}

export function BodyMap({
  levels,
  selected = null,
  onRegion,
}: {
  /** 0 to 4 per region, relative to the hardest-worked one in the same window. */
  levels: Record<BodyRegion, number>;
  selected?: BodyRegion | null;
  onRegion?: (region: BodyRegion) => void;
}) {
  const paths = useBodyPaths();
  const shared = { levels, selected, ...(onRegion ? { onRegion } : {}) };

  return (
    <div className="nx-bodymap" data-testid="body-map">
      {paths ? (
        <>
          <View
            view={paths.front}
            caption="Front"
            label="Front of the body"
            {...shared}
          />
          <View view={paths.back} caption="Back" label="Back of the body" {...shared} />
        </>
      ) : (
        <div
          className="nx-bodymap-ph"
          aria-hidden="true"
          data-testid="body-map-loading"
        />
      )}
    </div>
  );
}

/** The ramp the map is shaded on, from an untrained region to the hardest. */
export function BodyMapLegend() {
  return (
    <div className="nx-balance-legend">
      <span className="nx-graph-legend" aria-hidden="true">
        Less
        <i data-level="body" />
        {[1, 2, 3, 4].map((level) => (
          <i key={level} data-level={level} />
        ))}
        More
      </span>
    </div>
  );
}
