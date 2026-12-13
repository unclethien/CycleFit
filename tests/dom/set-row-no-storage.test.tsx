import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { SetRow } from "@/features/workouts/set-row";
import { setVariantFor } from "@/lib/workouts/modality";
import type { SnapshotActiveSessionPayload } from "@/lib/workouts/snapshot";

/**
 * Recording a set needs this browser's own database. When it has none the row
 * says that, and not that the connection is the problem: a set is saved here
 * first and sent later, so being offline never stops one.
 */

vi.mock("@/features/offline/sync-engine-provider", () => ({
  useSyncHandles: () => ({ engine: null, db: null, queueOwnerId: null }),
}));

type SetLog = SnapshotActiveSessionPayload["exerciseLogs"][number]["setLogs"][number];

const SET: SetLog = {
  id: "01936b3c-0000-7000-8000-0000000000a1",
  exerciseLogId: "01936b3c-0000-7000-8000-0000000000a2",
  setNumber: 1,
  isWarmup: false,
  completed: false,
  side: "both",
  loadKg: "60.00",
  addedLoadKg: null,
  assistedLoadKg: null,
  bodyweightKg: null,
  reps: 5,
  durationSeconds: null,
  distanceM: null,
  speedKmh: null,
  inclinePct: null,
  rir: null,
  rpe: null,
  effortScale: null,
  entryUnit: null,
  completedAt: null,
};

describe("a set row on a browser with no storage", () => {
  it("blames the browser's storage, not the connection", async () => {
    render(
      <SetRow
        set={SET}
        siblings={[SET]}
        exerciseId="01936b3c-0000-7000-8000-0000000000a4"
        planned={null}
        variant={setVariantFor({ modality: "strength" })}
        compact
        sessionId="01936b3c-0000-7000-8000-0000000000a3"
        exerciseName="Back Squat"
        unitSystem="metric"
        unit="kg"
        bodyweightKg={null}
        recordThresholdKg={null}
        loadHistoryKg={null}
        timing={false}
        stoppedWork={null}
        onStartWork={() => {}}
        onStopWork={() => {}}
      />,
    );

    await userEvent.click(screen.getByTestId(`complete-set-${SET.id}`));

    const message = (await screen.findByTestId(`set-error-${SET.id}`)).textContent;
    expect(message).toMatch(/this browser cannot save workouts on this device/i);
    expect(message).not.toMatch(/offline/i);
  });
});
