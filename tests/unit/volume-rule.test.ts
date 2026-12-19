import { describe, expect, it } from "vitest";

import {
  countsTowardVolume,
  setVolumeKg,
  volumeOfSets,
  type VolumeSet,
} from "@/domain/stats/volume";

/** The one volume rule every figure reads, asserted without a database. */

const set = (overrides: Partial<VolumeSet>): VolumeSet => ({
  completed: true,
  isWarmup: false,
  reps: null,
  loadKg: null,
  addedLoadKg: null,
  ...overrides,
});

describe("countsTowardVolume", () => {
  it("counts a finished workout and nothing still open or abandoned", () => {
    expect(countsTowardVolume("completed")).toBe(true);
    expect(countsTowardVolume("active")).toBe(false);
    expect(countsTowardVolume("abandoned")).toBe(false);
  });
});

describe("setVolumeKg", () => {
  it("adds the load and the added load, times the reps", () => {
    expect(setVolumeKg(set({ loadKg: "100.00", reps: 5 }))).toBe(500);
    expect(setVolumeKg(set({ addedLoadKg: 10, reps: 5 }))).toBe(50);
  });

  it("adds nothing for a warm-up, a set not done or a set without reps", () => {
    expect(setVolumeKg(set({ loadKg: 60, reps: 5, isWarmup: true }))).toBe(0);
    expect(setVolumeKg(set({ loadKg: 60, reps: 5, completed: false }))).toBe(0);
    expect(setVolumeKg(set({ loadKg: 60, reps: null }))).toBe(0);
  });

  it("adds nothing for a plain bodyweight set", () => {
    expect(setVolumeKg(set({ reps: 10 }))).toBe(0);
  });

  it("adds nothing for a hold, with or without added weight", () => {
    // A hold logs seconds and no reps, so a plate on the back adds no volume.
    expect(setVolumeKg(set({ addedLoadKg: "10.00", reps: null }))).toBe(0);
    expect(setVolumeKg(set({ reps: null }))).toBe(0);
  });
});

describe("volumeOfSets", () => {
  it("sums the counted sets to the hundredth", () => {
    expect(
      volumeOfSets([
        set({ loadKg: "22.68", reps: 3 }),
        set({ loadKg: 40, reps: 8, isWarmup: true }),
        set({ addedLoadKg: "2.50", reps: 10 }),
      ]),
    ).toBe(93.04);
  });
});
