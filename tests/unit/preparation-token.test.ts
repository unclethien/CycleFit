import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";

import {
  serializePreparationFacts,
  workoutPreparationFactsSchema,
  MAX_PREPARATION_TOKEN_LENGTH,
  type WorkoutPreparationFacts,
} from "@/lib/workouts/workout-preparation";

/**
 * The signed half of the preparation proof, and the one rotation key that
 * exists for it.
 *
 * `src/server/env.ts` validates once at module evaluation, so every case that
 * needs a different key loads the modules again against a different process
 * environment — which is also what a real rotation is: the same code, a
 * different secret, and queued work that has to survive the change.
 */

const CURRENT_KEY = "current-auth-secret-0123456789abcdefghij";
const PREVIOUS_KEY = "previous-auth-secret-0123456789abcdefghij";

const id = (suffix: string) => `018f0000-0000-7000-8000-0000000${suffix}`;

function facts(
  overrides: Partial<WorkoutPreparationFacts> = {},
): WorkoutPreparationFacts {
  return workoutPreparationFactsSchema.parse({
    version: 1,
    userId: id("00000"),
    cycleId: id("00001"),
    workoutDayId: id("00002"),
    planRevision: 4,
    plannedFor: "2026-09-13",
    selectorVersion: 1,
    protectionPolicyVersion: 1,
    durationEstimatorVersion: 1,
    groups: [{ id: id("00003"), kind: "superset", restSecondsAfter: 90, position: 0 }],
    slots: [
      {
        id: id("00010"),
        exerciseId: id("00020"),
        position: 0,
        groupId: id("00003"),
        patternBucket: "knee",
      },
      {
        id: id("00011"),
        exerciseId: id("00021"),
        position: 1,
        groupId: null,
        patternBucket: null,
      },
    ],
    ...overrides,
  });
}

/** Every slot and every group the schema allows, to size the real ceiling. */
function maximalFacts(): WorkoutPreparationFacts {
  return workoutPreparationFactsSchema.parse({
    ...facts(),
    groups: Array.from({ length: 40 }, (_unused, index) => ({
      id: id(String(20_000 + index)),
      kind: "circuit" as const,
      restSecondsAfter: 3600,
      position: index,
    })),
    slots: Array.from({ length: 40 }, (_unused, index) => ({
      id: id(String(30_000 + index)),
      exerciseId: id(String(40_000 + index)),
      position: index,
      groupId: id(String(20_000 + index)),
      patternBucket: "hinge" as const,
    })),
  });
}

import type * as PreparationTokenModule from "@/server/workouts/preparation-token";
import type * as RecoveryTokenModule from "@/server/workouts/recovery-token";

type TokenModule = typeof PreparationTokenModule;
type RecoveryModule = typeof RecoveryTokenModule;

async function load(input: {
  authSecret: string;
  previousKey?: string | undefined;
}): Promise<{ preparation: TokenModule; recovery: RecoveryModule }> {
  vi.resetModules();
  process.env.APP_URL = "http://localhost:3000";
  process.env.PASSKEY_RP_ID = "localhost";
  process.env.PASSKEY_ORIGIN = "http://localhost:3000";
  process.env.DATABASE_URL =
    "postgres://cyclefit:cyclefit@localhost:5433/cyclefit_test";
  process.env.AUTH_SECRET = input.authSecret;
  if (input.previousKey === undefined)
    delete process.env.WORKOUT_PREPARATION_PREVIOUS_KEY;
  else process.env.WORKOUT_PREPARATION_PREVIOUS_KEY = input.previousKey;

  return {
    preparation: await import("@/server/workouts/preparation-token"),
    recovery: await import("@/server/workouts/recovery-token"),
  };
}

const originalEnv = { ...process.env };

afterEach(() => {
  vi.useRealTimers();
  process.env = { ...originalEnv };
});

describe("a proof signed with the current key", () => {
  let preparation: TokenModule;

  beforeEach(async () => {
    ({ preparation } = await load({ authSecret: CURRENT_KEY }));
  });

  it("verifies back to exactly the facts it was given", () => {
    const token = preparation.signPreparationProof(facts());
    expect(preparation.verifyPreparationProof(token)).toEqual(facts());
  });

  it("signs the same plan state to the same bytes, every time", () => {
    expect(preparation.signPreparationProof(facts())).toBe(
      preparation.signPreparationProof(facts()),
    );
    expect(
      preparation.signPreparationProof(facts({ slots: [...facts().slots].reverse() })),
    ).toBe(preparation.signPreparationProof(facts()));
  });

  it("is still accepted a year later, because a workout may sync late", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-13T12:00:00Z"));
    const token = preparation.signPreparationProof(facts());
    vi.setSystemTime(new Date("2027-12-31T12:00:00Z"));
    expect(preparation.verifyPreparationProof(token)).toEqual(facts());
  });

  it("rejects a tampered body", () => {
    const token = preparation.signPreparationProof(facts());
    const [body, signature] = token.split(".");
    const forged = Buffer.from(
      serializePreparationFacts(facts({ planRevision: 5 })),
      "utf8",
    ).toString("base64url");
    expect(preparation.verifyPreparationProof(`${forged}.${signature!}`)).toBeNull();
    expect(preparation.verifyPreparationProof(`${body!}.${forged}`)).toBeNull();
  });

  it("rejects a signature made under another domain with the same key", () => {
    const body = Buffer.from(serializePreparationFacts(facts()), "utf8").toString(
      "base64url",
    );
    const wrongDomain = createHmac("sha256", CURRENT_KEY)
      .update("cyclefit/workout-recovery/v1\n")
      .update(body)
      .digest("base64url");
    expect(preparation.verifyPreparationProof(`${body}.${wrongDomain}`)).toBeNull();
  });

  it.each([
    ["malformed", "no-dot-here"],
    ["empty", ""],
    ["padded with a third part", "aaa.bbb.ccc"],
    ["oversized", `${"a".repeat(MAX_PREPARATION_TOKEN_LENGTH)}.aaa`],
  ])("rejects a %s token", (_label, token) => {
    expect(preparation.verifyPreparationProof(token)).toBeNull();
  });

  it("rejects a correctly signed body that states an unknown version", () => {
    const body = Buffer.from(
      JSON.stringify({ ...facts(), version: 9 }),
      "utf8",
    ).toString("base64url");
    const signature = createHmac("sha256", CURRENT_KEY)
      .update("cyclefit/workout-preparation/v1\n")
      .update(body)
      .digest("base64url");
    expect(preparation.verifyPreparationProof(`${body}.${signature}`)).toBeNull();
  });

  it("offers no proof at all for a day larger than one may describe", () => {
    // One slot past the schema's ceiling. Today's refresh still answers with
    // the whole plan; only the shorter version is unavailable.
    const oversized = {
      ...maximalFacts(),
      slots: [
        ...maximalFacts().slots,
        {
          id: id("50000"),
          exerciseId: id("50001"),
          position: 41,
          groupId: null,
          patternBucket: "carry" as const,
        },
      ],
    };

    expect(preparation.preparationProofFor(oversized)).toBeNull();
    expect(preparation.preparationProofFor({ version: 1 })).toBeNull();
    expect(preparation.preparationProofFor(facts())).toBe(
      preparation.signPreparationProof(facts()),
    );
  });

  it("fits the maximum plan the schema allows well inside the wire bound", () => {
    const token = preparation.signPreparationProof(maximalFacts());
    expect(token.length).toBeLessThan(MAX_PREPARATION_TOKEN_LENGTH);
    expect(preparation.verifyPreparationProof(token)).toEqual(maximalFacts());
  });
});

describe("across a key rotation", () => {
  it("still verifies a proof queued under the previous key", async () => {
    const before = await load({ authSecret: PREVIOUS_KEY });
    const queued = before.preparation.signPreparationProof(facts());

    const after = await load({
      authSecret: CURRENT_KEY,
      previousKey: PREVIOUS_KEY,
    });
    expect(after.preparation.verifyPreparationProof(queued)).toEqual(facts());
    // And the new key is what it signs with from now on.
    expect(after.preparation.signPreparationProof(facts())).not.toBe(queued);
    expect(
      after.preparation.verifyPreparationProof(
        after.preparation.signPreparationProof(facts()),
      ),
    ).toEqual(facts());
  });

  it("refuses the old proof once the previous key is removed", async () => {
    const before = await load({ authSecret: PREVIOUS_KEY });
    const queued = before.preparation.signPreparationProof(facts());

    const after = await load({ authSecret: CURRENT_KEY });
    expect(after.preparation.verifyPreparationProof(queued)).toBeNull();
  });

  it("never lets the preparation rotation key confirm a workout recovery", async () => {
    const before = await load({ authSecret: PREVIOUS_KEY });
    const oldRecovery = before.recovery.signRecoveryToken({
      userId: id("00000"),
      operationId: id("00005"),
      entityId: id("00006"),
      payloadHash: "a".repeat(64),
      cycleId: id("00001"),
      workoutDayId: id("00002"),
      revision: 4,
      plannedFor: "2026-09-13",
      snapshotHash: "b".repeat(64),
    });
    const oldProof = before.preparation.signPreparationProof(facts());

    const after = await load({
      authSecret: CURRENT_KEY,
      previousKey: PREVIOUS_KEY,
    });
    // The rotation key exists for one verifier and one only. A recovery
    // confirmation signed with it is as good as unsigned.
    expect(after.recovery.verifyRecoveryToken(oldRecovery)).toBeNull();
    expect(after.recovery.verifyRecoveryToken(oldRecovery, true)).toBeNull();
    expect(after.preparation.verifyPreparationProof(oldProof)).toEqual(facts());
  });

  it("refuses to boot with a rotation key too short to have been a secret", async () => {
    await expect(
      load({ authSecret: CURRENT_KEY, previousKey: "too-short" }),
    ).rejects.toThrow(/WORKOUT_PREPARATION_PREVIOUS_KEY/);
  });

  it("treats an empty rotation key as absent, the way compose writes it", async () => {
    const { preparation } = await load({ authSecret: CURRENT_KEY, previousKey: "" });
    expect(
      preparation.verifyPreparationProof(preparation.signPreparationProof(facts())),
    ).toEqual(facts());
  });
});
