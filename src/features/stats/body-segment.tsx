"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { BodyMap, BodyMapLegend } from "@/components/body-map";
import { Button, Row, Segmented } from "@/components/nx";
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

/** The three windows the plan asks for. The route accepts 1 to 365. */
const RANGES = [
  { value: "7", label: "Week" },
  { value: "14", label: "14d" },
  { value: "28", label: "28d" },
];

/** Cells in a ranked bar: the hardest-worked region fills all ten. */
const BAR_CELLS = 10;

/**
 * Body: what the scale says, where the training went, and whether there is
 * more of it than there was.
 *
 * The map is shaded relative to the hardest-worked region in the window, so it
 * reads as a balance rather than a score, and the regions nothing reached are
 * the point of it. The volume trend below answers what one window cannot:
 * more or less than a month ago. A balance is read over days and a trend over
 * weeks, so they are two boxes with two windows.
 */
export function BodySegment({ unit }: { unit: EntryUnit }) {
  const [days, setDays] = useState("14");
  // The region last opened, from the figure or from its row: shown on both, so
  // a reader who tapped one can find it on the other.
  const [selected, setSelected] = useState<BodyRegion | null>(null);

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
    setSelected(region);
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
      {/* First: the fastest reading on the tab, and the only box with an
          action. */}
      <BodyweightTrend unit={unit} />

      <section className="nx-box" data-testid="body-segment">
        <h2 className="nx-box-head">
          Muscle balance <span className="nx-head-aside">· by sets worked</span>
        </h2>

        <Segmented
          className="nx-range"
          options={RANGES}
          value={days}
          onChange={setDays}
          aria-label="Body map range"
          testId="body-range"
        />

        {muscles.isPending ? <p className="nx-box-text">Loading…</p> : null}

        {muscles.isError ? (
          <p className="nx-box-text" data-testid="body-error">
            Could not load your training. This reading needs a connection.
          </p>
        ) : null}

        {muscles.isSuccess ? (
          <>
            <BodyMap levels={levels} selected={selected} onRegion={openRegion} />
            <BodyMapLegend />

            {worked.length === 0 ? (
              <p className="nx-box-text" data-testid="body-empty">
                No completed sets in this period yet.
              </p>
            ) : (
              <div className="nx-ranks">
                {/* Every worked region, not a top few: the row is the
                    full-size way in to a region the figure draws small. */}
                {worked.map((region) => {
                  const sets = load[region] ?? 0;
                  // At least one cell: a region in the ranking was worked.
                  const filled = Math.max(1, Math.round((sets / hardest) * BAR_CELLS));
                  return (
                    // The same press as the region on the figure, at a size a
                    // thumb can hit: some regions there are a few pixels tall.
                    <button
                      type="button"
                      className="nx-rank"
                      key={region}
                      aria-pressed={selected === region}
                      onClick={() => openRegion(region)}
                      data-testid={`body-row-${region}`}
                    >
                      <span>{REGION_NAMES[region]}</span>
                      <span className="nx-rank-bar" aria-hidden="true">
                        {Array.from({ length: BAR_CELLS }, (_, cell) => (
                          <i
                            key={cell}
                            data-level={cell < filled ? levels[region] : undefined}
                          />
                        ))}
                      </span>
                      <span>{setsLabel(sets)}</span>
                    </button>
                  );
                })}
              </div>
            )}

            {worked.length > 0 && missed.length > 0 ? (
              <div className="nx-missed">
                <h3>Not trained in this period</h3>
                <div data-testid="body-missed">
                  {missed.map((region) => (
                    <span className="nx-label" key={region}>
                      {REGION_NAMES[region]}
                    </span>
                  ))}
                </div>
              </div>
            ) : null}

            {worked.length > 0 && missed.length === 0 ? (
              <p className="nx-box-text">Every region got some work in this period.</p>
            ) : null}
          </>
        ) : null}
      </section>

      <VolumeTrend unit={unit} />
    </>
  );
}

/** What put the colour in one region: the answer behind the picture. */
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
    <div className="grid gap-4" data-testid={`region-sheet-${region}`}>
      <div>
        <h3>{REGION_NAMES[region]}</h3>
        <p className="nx-sheet-sub">{setsLabel(sets)} in this period</p>
      </div>

      {contributors.length === 0 ? (
        <p className="nx-sheet-note">Nothing you logged in this period worked it.</p>
      ) : (
        <div className="nx-box">
          {contributors.map((exercise) => (
            <Row
              key={exercise.exerciseId}
              testId={`region-exercise-${exercise.exerciseId}`}
              title={exercise.exerciseName}
              value={<span className="tabular-nums">{setsLabel(exercise.sets)}</span>}
            />
          ))}
        </div>
      )}

      <Button className="w-full" onClick={close}>
        Done
      </Button>
    </div>
  );
}

/**
 * Effective sets, to one decimal. A supporting muscle is worth 0.4 of a set,
 * so whole numbers would report three sets of work as two.
 */
function setsLabel(sets: number): string {
  const rounded = Math.round(sets * 10) / 10;
  return rounded === 1 ? "1 set" : `${String(rounded)} sets`;
}
