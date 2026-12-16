import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  EDIT_PERMISSION_POLICY_VERSION,
  editPermissionsFor,
  evidenceFingerprintFor,
  type EditPermissionInput,
} from "@/domain/planning/edit-permissions";
import type {
  ExerciseFacts,
  HistorySession,
  HistorySetRow,
} from "@/domain/progression/from-cyclefit";

const OWNER = "0198f000-0000-7000-8000-000000000001";
const CYCLE = "0198f000-0000-7000-8000-000000000002";
const PLANNED = "0198f000-0000-7000-8000-000000000003";
const EXERCISE = "0198f000-0000-7000-8000-000000000004";

const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

function row(overrides: Partial<HistorySetRow> = {}): HistorySetRow {
  return {
    exerciseId: EXERCISE,
    sessionId: "s1",
    startedAt: "2026-09-01T10:00:00.000Z",
    setNumber: 1,
    isWarmup: false,
    completed: true,
    loadKg: "60.00",
    addedLoadKg: null,
    assistedLoadKg: null,
    reps: 5,
    durationSeconds: null,
    painFlag: false,
    ...overrides,
  };
}

function session(
  id: string,
  day: string,
  weightKg: string,
  reps: number[],
): HistorySession {
  return {
    sessionId: id,
    performedAt: day,
    painFlag: false,
    sets: reps.map((r, i) =>
      row({
        sessionId: id,
        startedAt: day,
        setNumber: i + 1,
        loadKg: weightKg,
        reps: r,
      }),
    ),
  };
}

const barbell: ExerciseFacts = { modality: "strength", targetMuscleSlugs: ["legs"] };
const clean = (id: string, day: string, weight: string) =>
  session(id, day, weight, [5, 5, 5]);

function input(overrides: Partial<EditPermissionInput> = {}): EditPermissionInput {
  return {
    ownerId: OWNER,
    cycleId: CYCLE,
    baseRevision: 3,
    dayOffset: 4,
    dayDate: "2026-09-11",
    today: "2026-09-07",
    dayStarted: false,
    planned: {
      id: PLANNED,
      exerciseId: EXERCISE,
      exerciseName: "Back squat",
      sets: 3,
      repMin: 5,
      repMax: 5,
      targetLoad: 60,
      targetDurationSeconds: null,
      progressionStrategy: "linear",
      progressionConfig: null,
      plannedSets: null,
    },
    facts: barbell,
    sessions: [clean("s1", "2026-09-01T10:00:00.000Z", "60.00")],
    unit: "kg",
    restricted: false,
    profileHash: "profile-a",
    hash,
    ...overrides,
  };
}

const okOptions = (permission: ReturnType<typeof editPermissionsFor>) => {
  if (!permission.ok) throw new Error(`refused: ${permission.reason}`);
  return permission;
};

describe("editPermissionsFor: which days may be edited", () => {
  it("refuses today and earlier days", () => {
    expect(editPermissionsFor(input({ dayDate: "2026-09-07" }))).toMatchObject({
      ok: false,
      reason: "past_day",
    });
    expect(editPermissionsFor(input({ dayDate: "2026-09-06" }))).toMatchObject({
      ok: false,
      reason: "past_day",
    });
  });

  it("refuses a day whose workout has started", () => {
    expect(editPermissionsFor(input({ dayStarted: true }))).toMatchObject({
      ok: false,
      reason: "started_day",
    });
  });

  it("refuses a restricted exercise and one missing from the catalog", () => {
    expect(editPermissionsFor(input({ restricted: true }))).toMatchObject({
      ok: false,
      reason: "restricted",
    });
    expect(editPermissionsFor(input({ facts: null }))).toMatchObject({
      ok: false,
      reason: "unknown_exercise",
    });
  });
});

describe("editPermissionsFor: options", () => {
  it("offers keep and the engine's next bundle after a clean session", () => {
    const permission = okOptions(editPermissionsFor(input()));
    expect(permission.missingEvidence).toBeNull();
    expect(permission.options.map((o) => o.mode)).toEqual(["keep", "prescribed"]);

    const [keep, prescribed] = permission.options;
    expect(keep?.bundle).toEqual({
      sets: 3,
      repMin: 5,
      repMax: 5,
      targetLoad: 60,
      targetDurationSeconds: null,
    });
    expect(keep?.prescription).toBeNull();
    expect(prescribed?.bundle).toEqual({
      sets: 3,
      repMin: 5,
      repMax: 5,
      targetLoad: 62.5,
      targetDurationSeconds: null,
    });
    expect(prescribed?.prescription).toMatchObject({ policy: "linear", kind: "up" });
    expect(prescribed?.summary).toBe("3 sets, 5 reps, at 62.5 kg");
    expect(keep?.evidenceFingerprint).toBe(prescribed?.evidenceFingerprint);
  });

  it("offers only keep when no completed working set exists", () => {
    const permission = okOptions(editPermissionsFor(input({ sessions: [] })));
    expect(permission.options.map((o) => o.mode)).toEqual(["keep"]);
    expect(permission.missingEvidence).toMatch(/No completed working set/);

    const incomplete = session("s1", "2026-09-01T10:00:00.000Z", "60.00", [5]);
    incomplete.sets[0] = row({ ...incomplete.sets[0], completed: false });
    expect(
      okOptions(editPermissionsFor(input({ sessions: [incomplete] }))).options,
    ).toHaveLength(1);
  });

  it("keeps the engine's pain hold as a hold, never an increase", () => {
    const sessions = [
      clean("s1", "2026-09-01T10:00:00.000Z", "60.00"),
      { ...clean("s2", "2026-09-03T10:00:00.000Z", "62.50"), painFlag: true },
    ];
    const permission = okOptions(editPermissionsFor(input({ sessions })));
    const prescribed = permission.options.find((o) => o.mode === "prescribed");
    expect(prescribed?.prescription?.kind).toBe("hold");
    expect(prescribed?.bundle.targetLoad).toBe(62.5);
  });

  describe("a target the lifter or Kai chose, under a pain hold", () => {
    const hurt = () => [
      clean("s1", "2026-09-01T10:00:00.000Z", "60.00"),
      { ...clean("s2", "2026-09-03T10:00:00.000Z", "62.50"), painFlag: true },
    ];

    it("never raises a chosen load below the held weight", () => {
      const current = input({ sessions: hurt() });
      current.planned.targetLoad = 52.5;
      current.planned.targetLoadChosen = true;
      const permission = okOptions(editPermissionsFor(current));
      // The engine would hold 62.5, but 52.5 is lower and is what the lifter chose.
      expect(permission.options.map((o) => o.mode)).toEqual(["keep"]);
      expect(permission.missingEvidence).toMatch(
        /already match what the app would set/,
      );
    });

    it("keeps the chosen load inside a bundle that changes something else", () => {
      const current = input({
        sessions: [
          session("s1", "2026-09-01T10:00:00.000Z", "60.00", [10, 10, 10]),
          {
            ...session("s2", "2026-09-03T10:00:00.000Z", "60.00", [10, 10, 10]),
            painFlag: true,
          },
        ],
        planned: {
          ...input().planned,
          repMin: 8,
          repMax: 12,
          progressionStrategy: "double_progression",
          targetLoad: 52.5,
          targetLoadChosen: true,
        },
      });
      const prescribed = okOptions(editPermissionsFor(current)).options.find(
        (o) => o.mode === "prescribed",
      );
      // The held rep aim moves; the weight does not rise from 52.5 to the held 60.
      expect(prescribed?.bundle).toMatchObject({
        repMin: 11,
        repMax: 11,
        targetLoad: 52.5,
      });
      expect(prescribed?.prescription?.kind).toBe("hold");
    });

    it("still offers the hold when the chosen load is above it", () => {
      const current = input({ sessions: hurt() });
      current.planned.targetLoad = 70;
      current.planned.targetLoadChosen = true;
      const prescribed = okOptions(editPermissionsFor(current)).options.find(
        (o) => o.mode === "prescribed",
      );
      expect(prescribed?.bundle.targetLoad).toBe(62.5);
    });

    it("moves a seeded load to the hold, since nobody chose it", () => {
      const current = input({ sessions: hurt() });
      current.planned.targetLoad = 52.5;
      const prescribed = okOptions(editPermissionsFor(current)).options.find(
        (o) => o.mode === "prescribed",
      );
      expect(prescribed?.bundle.targetLoad).toBe(62.5);
    });
  });

  it("offers nothing new when the app would set the current targets", () => {
    const sessions = [
      clean("s1", "2026-09-01T10:00:00.000Z", "60.00"),
      { ...clean("s2", "2026-09-03T10:00:00.000Z", "62.50"), painFlag: true },
    ];
    const current = input({ sessions });
    current.planned.targetLoad = 62.5;
    const permission = okOptions(editPermissionsFor(current));
    expect(permission.options.map((o) => o.mode)).toEqual(["keep"]);
    expect(permission.missingEvidence).toMatch(/already match what the app would set/);
  });

  it("reports the bundle in the user's unit", () => {
    const permission = okOptions(editPermissionsFor(input({ unit: "lb" })));
    const prescribed = permission.options.find((o) => o.mode === "prescribed");
    expect(prescribed?.unit).toBe("lb");
    expect(prescribed?.bundle.targetLoad).toBeGreaterThan(60);
    expect(prescribed?.summary).toMatch(/ lb$/);
    expect(Number.isInteger((prescribed?.bundle.targetLoad ?? 0) * 100)).toBe(true);
  });

  it("does not drive a per-set sequence or a manual strategy", () => {
    const perSet = okOptions(
      editPermissionsFor(
        input({
          planned: {
            ...input().planned,
            plannedSets: {
              version: 1,
              items: [
                {
                  setNumber: 1,
                  role: "working",
                  reps: 8,
                  durationSeconds: null,
                  tempo: null,
                },
                {
                  setNumber: 2,
                  role: "working",
                  reps: 5,
                  durationSeconds: null,
                  tempo: null,
                },
              ],
            },
          },
        }),
      ),
    );
    expect(perSet.options.map((o) => o.mode)).toEqual(["keep"]);
    expect(perSet.missingEvidence).toMatch(/its own target for each set/);

    const manual = okOptions(
      editPermissionsFor(
        input({ planned: { ...input().planned, progressionStrategy: "manual" } }),
      ),
    );
    expect(manual.options.map((o) => o.mode)).toEqual(["keep"]);
    expect(manual.missingEvidence).toMatch(/Progression is off/);
  });

  it("prescribes from a training max the plan states", () => {
    const permission = okOptions(
      editPermissionsFor(
        input({
          planned: {
            ...input().planned,
            progressionStrategy: "training_max",
            trainingMaxKg: 100,
          },
        }),
      ),
    );
    const prescribed = permission.options.find(
      (option) => option.mode === "prescribed",
    );

    // 90 % of a 100 kg training max, one step on from it after a clean
    // session: the whole bundle moves with the reference, and nothing else
    // about the row does.
    expect(prescribed?.prescription).toMatchObject({ policy: "tm", kind: "up" });
    expect(prescribed?.bundle.targetLoad).toBe(92.5);
    expect(prescribed?.bundle.sets).toBe(3);
  });

  it("offers nothing to a percentage rule with no reference recorded", () => {
    const permission = okOptions(
      editPermissionsFor(
        input({
          planned: {
            ...input().planned,
            progressionStrategy: "percentage_based",
          },
        }),
      ),
    );

    expect(permission.options.map((option) => option.mode)).toEqual(["keep"]);
    expect(permission.missingEvidence).toMatch(/first working weight/);
  });

  it("prescribes from the stored estimate when no training max is set", () => {
    const permission = okOptions(
      editPermissionsFor(
        input({
          planned: {
            ...input().planned,
            progressionStrategy: "percentage_based",
            referenceMaxKg: 100,
          },
        }),
      ),
    );
    const prescribed = permission.options.find(
      (option) => option.mode === "prescribed",
    );

    expect(prescribed?.prescription).toMatchObject({
      policy: "percentage",
      kind: "up",
    });
    expect(prescribed?.bundle.targetLoad).toBe(77.5);
  });
});

describe("editPermissionsFor: option ids", () => {
  const prescribedId = (overrides: Partial<EditPermissionInput> = {}) =>
    okOptions(editPermissionsFor(input(overrides))).options.find(
      (o) => o.mode === "prescribed",
    )?.optionId;

  it("is a pure function of its inputs", () => {
    expect(prescribedId()).toBe(prescribedId());
  });

  it("changes when the revision, profile, unit or evidence changes", () => {
    const base = prescribedId();
    expect(prescribedId({ baseRevision: 4 })).not.toBe(base);
    expect(prescribedId({ profileHash: "profile-b" })).not.toBe(base);
    expect(prescribedId({ unit: "lb" })).not.toBe(base);
    expect(
      prescribedId({
        sessions: [
          clean("s0", "2026-08-30T10:00:00.000Z", "57.50"),
          clean("s1", "2026-09-01T10:00:00.000Z", "60.00"),
        ],
      }),
    ).not.toBe(base);
  });

  it("differs between keep and prescribed, and between owners", () => {
    const options = okOptions(editPermissionsFor(input())).options;
    expect(options[0]?.optionId).not.toBe(options[1]?.optionId);
    expect(prescribedId({ ownerId: "0198f000-0000-7000-8000-0000000000ff" })).not.toBe(
      prescribedId(),
    );
  });

  it("binds the policy version into the id", () => {
    const seen: unknown[] = [];
    okOptions(
      editPermissionsFor(
        input({
          hash: (value) => {
            seen.push(value);
            return hash(value);
          },
        }),
      ),
    );
    const ids = seen.filter(
      (v) => typeof v === "object" && v !== null && "policyVersion" in v,
    ) as { policyVersion: string; evidenceFingerprint: string }[];
    expect(ids.length).toBe(2);
    expect(ids.every((v) => v.policyVersion === EDIT_PERMISSION_POLICY_VERSION)).toBe(
      true,
    );
  });
});

describe("evidenceFingerprintFor", () => {
  it("ignores warmup sets and changes with a working set", () => {
    const base = input();
    const withWarmup = {
      ...base,
      sessions: [
        {
          ...base.sessions[0]!,
          sets: [
            row({ setNumber: 0, isWarmup: true, loadKg: "40.00", reps: 8 }),
            ...base.sessions[0]!.sets,
          ],
        },
      ],
    };
    expect(evidenceFingerprintFor(withWarmup)).toBe(evidenceFingerprintFor(base));

    const heavier = {
      ...base,
      sessions: [clean("s1", "2026-09-01T10:00:00.000Z", "62.50")],
    };
    expect(evidenceFingerprintFor(heavier)).not.toBe(evidenceFingerprintFor(base));
  });

  it("differs per exercise and per owner", () => {
    const base = input();
    expect(
      evidenceFingerprintFor({
        ...base,
        planned: { exerciseId: "0198f000-0000-7000-8000-0000000000aa" },
      }),
    ).not.toBe(evidenceFingerprintFor(base));
    expect(evidenceFingerprintFor({ ...base, ownerId: "someone-else" })).not.toBe(
      evidenceFingerprintFor(base),
    );
  });
});
