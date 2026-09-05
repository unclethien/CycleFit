/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/components/BodyMap.jsx), licensed AGPL-3.0-or-later; see
 * NOTICE.md. The geometry it draws comes from MuscleMap by Melih Colpan,
 * licensed MIT; see @/components/body-paths and NOTICE.md.
 *
 * Adapted: the regions are tapped as real buttons rather than click handlers on
 * `<path>`, so the map is reachable from a keyboard and announced by name, and
 * the shared module-level cache is replaced by a component-level dynamic
 * import.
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
 * Front and back views of a body, each region shaded by how hard it was worked.
 *
 * The geometry is ~45 KB and only one screen shows a map, so it is imported on
 * first render rather than riding along in the main bundle. Until it lands the
 * component renders a placeholder that keeps its height, so nothing below jumps
 * when it arrives.
 */

/** Shared across every mounted map, so a second one costs no second fetch. */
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
        // A chunk can go missing for a page that was open across a deploy, and
        // that is transient. Clearing `pending` lets the next mount ask again
        // instead of pinning every future one to this one rejection — and
        // answering null rather than rethrowing keeps a failure that the reader
        // can do nothing about from surfacing as an unhandled rejection.
        pending = null;
        return null;
      },
    );
    // A failed chunk leaves the placeholder up: a body map is a reading, not a
    // control, and there is nothing for the reader to do about it.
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
  label,
  levels,
  selected,
  onRegion,
}: {
  view: BodyView;
  label: string;
  levels: Record<BodyRegion, number>;
  selected: BodyRegion | null;
  onRegion?: (region: BodyRegion) => void;
}) {
  /*
   * `group`, not `img`, once the regions are tappable. An element with
   * `role="img"` is presented as one flattened picture and its subtree is not
   * exposed, so every region button underneath would be announced by nothing at
   * all — reachable by Tab and silent when reached, which is worse than absent.
   */
  return (
    <svg
      className="bm-v"
      viewBox={view.vb}
      role={onRegion ? "group" : "img"}
      aria-label={label}
    >
      {INERT_REGIONS.flatMap((part) =>
        (view.p[part] ?? []).map((d, index) => (
          <path
            key={`${part}${String(index)}`}
            className="bm-sil"
            d={d}
            aria-hidden="true"
          />
        )),
      )}
      {BODY_REGIONS.map((region) => {
        const shapes = view.p[region] ?? [];
        if (shapes.length === 0) return null;
        const level = levels[region];
        const className = `bm-m l${String(level)}${selected === region ? " sel" : ""}`;
        const name = REGION_NAMES[region];

        // One <g role="button"> per region rather than a handler per <path>:
        // several of these regions are three or four disjoint shapes, and a
        // reader should tap "quadriceps" once, not one lobe of it.
        return (
          <g
            key={region}
            role={onRegion ? "button" : undefined}
            tabIndex={onRegion ? 0 : undefined}
            aria-label={onRegion ? name : undefined}
            aria-pressed={onRegion ? selected === region : undefined}
            data-testid={`body-region-${region}`}
            data-level={level}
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
              <path key={index} className={className} d={d} aria-hidden="true" />
            ))}
          </g>
        );
      })}
    </svg>
  );
}

export function BodyMap({
  levels,
  selected = null,
  onRegion,
}: {
  /** 0-4 per region, relative to the hardest-worked one in the same window. */
  levels: Record<BodyRegion, number>;
  selected?: BodyRegion | null;
  onRegion?: (region: BodyRegion) => void;
}) {
  const paths = useBodyPaths();

  return (
    <div className={onRegion ? "bodymap tappable" : "bodymap"} data-testid="body-map">
      {paths ? (
        <>
          <View
            view={paths.front}
            label="Front of the body"
            levels={levels}
            selected={selected}
            {...(onRegion ? { onRegion } : {})}
          />
          <View
            view={paths.back}
            label="Back of the body"
            levels={levels}
            selected={selected}
            {...(onRegion ? { onRegion } : {})}
          />
        </>
      ) : (
        <div className="bm-ph" aria-hidden="true" data-testid="body-map-loading" />
      )}
    </div>
  );
}

/** The same five steps the activity grid uses, spelled out under the figure. */
export function BodyMapLegend() {
  return (
    <div className="hm-legend">
      Less
      <div className="hm-c l0" />
      <div className="hm-c l1" />
      <div className="hm-c l2" />
      <div className="hm-c l3" />
      <div className="hm-c l4" />
      More
    </div>
  );
}
