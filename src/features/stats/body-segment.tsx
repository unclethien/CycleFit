/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/views/Stats.jsx `MuscleBalance` — the range Segmented, the
 * figure, the ranked bars and the "not trained" chips), licensed
 * AGPL-3.0-or-later; see NOTICE.md. Adapted: the load comes from a server
 * aggregate rather than a local store, and tapping a region opens a sheet
 * naming the exercises behind it instead of swapping one row inline.
 */
"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { BodyMap, BodyMapLegend } from "@/components/body-map";
import { Segmented } from "@/components/controls";
import {
  levelsOf,
  rankRegions,
  REGION_NAMES,
  type BodyRegion,
  type RegionContributor,
  type RegionLoad,
} from "@/domain/muscles/body-regions";
import { BodyweightTrend } from "@/features/stats/bodyweight-trend";
import { VolumeTrend } from "@/features/stats/volume-trend";
import { openSheet } from "@/features/ui/sheet-store";
import { fetchJson } from "@/lib/query/fetch-json";
import { statsKeys } from "@/lib/query/keys";
import type { EntryUnit } from "@/lib/workouts/load-units";

type MusclesResponse = {
  days: number;
  since: string;
  load: RegionLoad;
  contributors: Partial<Record<BodyRegion, RegionContributor[]>>;
};

/** The three windows the plan asks for. The route accepts 1-365. */
const RANGES = [
  { value: "7", label: "Week" },
  { value: "14", label: "14d" },
  { value: "28", label: "28d" },
];

/** How many ranked bars sit under the figure before it becomes a list. */
const TOP_ROWS = 5;

/**
 * Body — where the training actually went, and where it keeps not going.
 *
 * The shading is relative to the hardest-worked region inside the selected
 * window, so the map reads as a balance rather than as a score. That is also
 * why the "not trained" chips are the point of the card: a dark shoulder is
 * only interesting next to a region that has no colour at all.
 *
 * The volume trend under it answers the question the map cannot: the map is one
 * window's distribution, and whether there is more work in it than there was a
 * month ago is a comparison between windows. They are two cards and two
 * windows on purpose — a balance is read over days and a trend over weeks.
 */
export function BodySegment({ unit }: { unit: EntryUnit }) {
  const [days, setDays] = useState("14");

  const muscles = useQuery({
    queryKey: statsKeys.muscles(Number(days)),
    queryFn: () => fetchJson<MusclesResponse>(`/api/stats/muscles?days=${days}`),
    retry: false,
  });

  const load = muscles.data?.load ?? {};
  const contributors = muscles.data?.contributors ?? {};
  const levels = levelsOf(load);
  const { worked, missed } = rankRegions(load);
  const hardest = worked[0] === undefined ? 0 : (load[worked[0]] ?? 0);

  const openRegion = (region: BodyRegion) => {
    openSheet((close) => (
      <RegionSheet
        region={region}
        sets={load[region] ?? 0}
        contributors={contributors[region] ?? []}
        close={close}
      />
    ));
  };

  return (
    <>
      {/* First on the tab: it is the fastest reading here and the only card
          that holds an action. The balance and the trend follow. */}
      <BodyweightTrend unit={unit} />

      <div className="card" data-testid="body-segment">
        <h2>
          Muscle balance{" "}
          <span className="dim" style={{ textTransform: "none", letterSpacing: 0 }}>
            · by sets worked
          </span>
        </h2>

        <Segmented
          className="seg-range"
          options={RANGES}
          value={days}
          onChange={setDays}
          aria-label="Body map range"
          testId="body-range"
        />

        {muscles.isPending ? <p className="muted small">Loading…</p> : null}

        {muscles.isError ? (
          <p className="muted small" data-testid="body-error">
            Could not load your training. This reading needs a connection.
          </p>
        ) : null}

        {muscles.isSuccess ? (
          <>
            <BodyMap levels={levels} onRegion={openRegion} />
            <BodyMapLegend />

            {worked.length === 0 ? (
              <p className="muted small" data-testid="body-empty">
                No completed sets in this period yet.
              </p>
            ) : (
              worked.slice(0, TOP_ROWS).map((region) => (
                <div className="mrow" key={region} data-testid={`body-row-${region}`}>
                  <span className="nm">{REGION_NAMES[region]}</span>
                  <span className="bar">
                    <i
                      style={{
                        width: `${String(Math.round(((load[region] ?? 0) / hardest) * 100))}%`,
                      }}
                    />
                  </span>
                  <span className="v">{setsLabel(load[region] ?? 0)}</span>
                </div>
              ))
            )}

            {worked.length > 0 && missed.length > 0 ? (
              <>
                <h4 className="sec" style={{ marginTop: 12 }}>
                  Not trained in this period
                </h4>
                <div className="mchips" data-testid="body-missed">
                  {missed.map((region) => (
                    <span className="mchip miss" key={region}>
                      {REGION_NAMES[region]}
                    </span>
                  ))}
                </div>
              </>
            ) : null}

            {worked.length > 0 && missed.length === 0 ? (
              <p className="muted small" style={{ marginTop: 10 }}>
                Every region got some work in this period.
              </p>
            ) : null}
          </>
        ) : null}
      </div>

      <VolumeTrend unit={unit} />
    </>
  );
}

/** What put the colour in one region — the answer behind the picture. */
function RegionSheet({
  region,
  sets,
  contributors,
  close,
}: {
  region: BodyRegion;
  sets: number;
  contributors: readonly RegionContributor[];
  close: () => void;
}) {
  return (
    <div data-testid={`region-sheet-${region}`}>
      <h3>{REGION_NAMES[region]}</h3>
      <div className="small dim sheet-sub">{setsLabel(sets)} in this period</div>

      {contributors.length === 0 ? (
        <p className="muted small">Nothing you logged in this period worked it.</p>
      ) : (
        <div className="sect-b">
          {contributors.map((exercise) => (
            <div
              className="mrow"
              key={exercise.exerciseId}
              data-testid={`region-exercise-${exercise.exerciseId}`}
            >
              <span className="nm">{exercise.exerciseName}</span>
              <span className="v">{setsLabel(exercise.sets)}</span>
            </div>
          ))}
        </div>
      )}

      <button type="button" className="btn" onClick={close}>
        Done
      </button>
    </div>
  );
}

/**
 * Effective sets, to one decimal.
 *
 * A supporting muscle is worth 0.4 of a set, so these are rarely whole numbers
 * and rounding them to integers would report three sets of work as two.
 */
function setsLabel(sets: number): string {
  const rounded = Math.round(sets * 10) / 10;
  return rounded === 1 ? "1 set" : `${String(rounded)} sets`;
}
