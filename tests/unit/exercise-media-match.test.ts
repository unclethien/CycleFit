import { describe, expect, it } from "vitest";

import {
  matchExerciseMedia,
  wordKey,
  type CatalogExercise,
  type DatasetRecord,
} from "@/server/imports/exercise-media/match";

/**
 * Matching catalog exercises to the media dataset.
 *
 * The asymmetry that shapes every case here: a missed match costs a placeholder
 * glyph, and a wrong match shows someone a different movement than the one they
 * are about to perform. So the cases below are weighted towards proving that
 * the matcher REFUSES — that a name it cannot place lands in a report rather
 * than on the nearest row it could find.
 */

const record = (over: Partial<DatasetRecord> = {}): DatasetRecord => ({
  id: "0001",
  name: "barbell bench press",
  equipment: "barbell",
  image: "images/0001-abc.jpg",
  gif_url: "videos/0001-abc.gif",
  attribution: "© Gym visual — https://gymvisual.com/",
  ...over,
});

const exercise = (over: Partial<CatalogExercise> = {}): CatalogExercise => ({
  id: "11111111-1111-4111-8111-111111111111",
  name: "Barbell Bench Press",
  equipment: ["Barbell"],
  aliases: [],
  ...over,
});

describe("wordKey", () => {
  it("forgives word order and plurals", () => {
    expect(wordKey("Single Arm Dumbbell Row")).toBe(wordKey("dumbbell single arm row"));
    expect(wordKey("Barbell Curls")).toBe(wordKey("barbell curl"));
  });

  it("drops the words that describe the recording rather than the lift", () => {
    // The dataset ships the same lift several times over; those variants have
    // to collapse onto one key or every common lift lands in the ambiguous pile.
    expect(wordKey("barbell squat (female)")).toBe(wordKey("Barbell Squat"));
    expect(wordKey("barbell split squat v. 2")).toBe(wordKey("Barbell Split Squat"));
  });

  it("keeps two different lifts apart", () => {
    // Nothing here is a distance measure: one extra meaningful word is a
    // different exercise, however similar the strings look.
    expect(wordKey("Barbell Close Grip Bench Press")).not.toBe(
      wordKey("barbell incline close grip bench press"),
    );
  });
});

describe("matchExerciseMedia", () => {
  it("matches a name the two catalogs spell the same way", () => {
    const report = matchExerciseMedia([exercise()], [record()]);

    expect(report.matched).toHaveLength(1);
    expect(report.matched[0]).toMatchObject({
      exerciseName: "Barbell Bench Press",
      via: "name",
      byEquipment: false,
    });
    expect(report.ambiguous).toEqual([]);
  });

  it("matches through an alias when the catalog name does not agree", () => {
    const report = matchExerciseMedia(
      [exercise({ name: "Barbell Supine Press", aliases: ["Barbell Bench Press"] })],
      [record()],
    );

    expect(report.matched[0]?.via).toBe("alias");
  });

  it("matches across word order once the exact spellings miss", () => {
    const report = matchExerciseMedia(
      [exercise({ name: "Single Arm Dumbbell Row" })],
      [record({ name: "dumbbell single arm row", equipment: "dumbbell" })],
    );

    expect(report.matched[0]?.via).toBe("words");
  });

  it("settles two candidates by what the lift is performed with", () => {
    const report = matchExerciseMedia(
      [
        exercise({ id: "bar", name: "Bench Press", equipment: ["Barbell"] }),
        exercise({ id: "db", name: "Bench Press", equipment: ["Dumbbell"] }),
      ],
      [record({ name: "bench press", equipment: "dumbbell" })],
    );

    expect(report.matched).toHaveLength(1);
    expect(report.matched[0]).toMatchObject({ exerciseId: "db", byEquipment: true });
  });

  it("reports rather than guesses when equipment cannot settle it", () => {
    // Two barbell rows and a dataset row that is equally either. Picking one
    // would put the wrong animation on the other.
    const report = matchExerciseMedia(
      [
        exercise({ id: "a", name: "Bench Press", equipment: ["Barbell"] }),
        exercise({ id: "b", name: "Bench Press", equipment: ["Barbell"] }),
      ],
      [record({ name: "bench press", equipment: "barbell" })],
    );

    expect(report.matched).toEqual([]);
    expect(report.ambiguous).toEqual([
      { datasetName: "bench press", candidates: ["Bench Press", "Bench Press"] },
    ]);
  });

  it("reports an equipment word it has never been taught rather than tie-breaking on it", () => {
    // "smith machine" has no catalog counterpart. An unmapped value must fail
    // the tie-break, not fall through to one of the candidates.
    const report = matchExerciseMedia(
      [
        exercise({ id: "a", name: "Squat", equipment: ["Barbell"] }),
        exercise({ id: "b", name: "Squat", equipment: ["Bodyweight"] }),
      ],
      [record({ name: "squat", equipment: "smith machine" })],
    );

    expect(report.matched).toEqual([]);
    expect(report.ambiguous).toHaveLength(1);
  });

  it("knows the two catalogs spell the same equipment differently", () => {
    const report = matchExerciseMedia(
      [
        exercise({ id: "a", name: "Curl", equipment: ["Barbell"] }),
        exercise({ id: "b", name: "Curl", equipment: ["EZ Bar"] }),
      ],
      [record({ name: "curl", equipment: "ez barbell" })],
    );

    expect(report.matched[0]).toMatchObject({ exerciseId: "b", byEquipment: true });
  });

  it("gives an exercise one animation when the dataset filmed it twice", () => {
    const report = matchExerciseMedia(
      [exercise()],
      [
        record({ id: "0002", name: "barbell bench press (female)" }),
        record({ id: "0001", name: "barbell bench press" }),
      ],
    );

    // The exact-name row wins over the parenthetical one, and the loser is
    // reported rather than silently dropped.
    expect(report.matched).toHaveLength(1);
    expect(report.matched[0]?.record.id).toBe("0001");
    expect(report.duplicates).toEqual([
      {
        datasetName: "barbell bench press (female)",
        exerciseName: "Barbell Bench Press",
      },
    ]);
  });

  it("picks the same winner however the dataset is ordered", () => {
    const one = record({ id: "0009", name: "barbell bench press (female)" });
    const two = record({ id: "0004", name: "barbell bench press v. 2" });

    const forward = matchExerciseMedia([exercise()], [one, two]);
    const backward = matchExerciseMedia([exercise()], [two, one]);

    // Both route through `words`, so the dataset id breaks the tie. A matcher
    // that answered differently on a reordered file would make every re-run a
    // fresh set of downloads.
    expect(forward.matched[0]?.record.id).toBe("0004");
    expect(backward.matched[0]?.record.id).toBe("0004");
  });

  it("reports a dataset row the catalog has never heard of", () => {
    const report = matchExerciseMedia(
      [exercise()],
      [record({ name: "sled hack squat", equipment: "sled machine" })],
    );

    expect(report.matched).toEqual([]);
    expect(report.unmatchedDataset).toEqual(["sled hack squat"]);
  });

  it("leaves an exercise the dataset does not carry with no media at all", () => {
    const report = matchExerciseMedia(
      [exercise({ name: "Macebell Order Alternating Russian Step Up" })],
      [record()],
    );

    expect(report.matched).toEqual([]);
    expect(report.catalogSize).toBe(1);
    expect(report.datasetSize).toBe(1);
  });
});
