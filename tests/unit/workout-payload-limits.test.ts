import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  MAX_START_OPERATION_BYTES,
  MAX_WORKOUT_MUTATION_BYTES,
  MAX_WORKOUT_RECOVERY_BYTES,
  assertWorkoutOperationSize,
  serializedJsonBytes,
  workoutOperationByteLimit,
} from "@/lib/workouts/payload-limits";
import { workoutRecoveryRequestSchema } from "@/lib/workouts/recovery";
import { MAX_PREPARATION_TOKEN_LENGTH } from "@/lib/workouts/workout-preparation";
import { hashPayload } from "@/server/workouts/payload-hash";
import {
  maximumTimeBudgetWorkoutStart,
  maximumWorkoutStart,
} from "../fixtures/maximum-workout-start";

vi.mock("@/server/env", () => ({ env: { TRUSTED_PROXY_HOPS: 0 } }));
import { parseJsonBody } from "@/server/http/request";

describe("workout wire budgets", () => {
  it("fits all 40 × 40 targets and context plus one MiB of preparation proof headroom", () => {
    const operation = maximumWorkoutStart();
    expect(operation.payload.exerciseLogs).toHaveLength(40);
    expect(
      operation.payload.exerciseLogs.every(
        (log) => log.targetSnapshot?.sets.length === 40,
      ),
    ).toBe(true);
    expect(serializedJsonBytes(operation)).toBeGreaterThan(MAX_WORKOUT_MUTATION_BYTES);
    expect(serializedJsonBytes(operation) + 1024 * 1024).toBeLessThan(
      MAX_START_OPERATION_BYTES,
    );
    expect(() => assertWorkoutOperationSize(operation)).not.toThrow();
    // JSON escaping can be larger than multi-byte UTF-8 characters.
    expect(
      serializedJsonBytes(maximumWorkoutStart("\u0001")) + 1024 * 1024,
    ).toBeLessThan(MAX_START_OPERATION_BYTES);
    const recovery = workoutRecoveryRequestSchema.parse({
      action: "recover",
      operation,
      token: "界".repeat(4096),
    });
    expect(recovery.operation).toEqual(operation);
    expect(serializedJsonBytes(recovery)).toBeLessThan(MAX_WORKOUT_RECOVERY_BYTES);
  });

  /**
   * The same maximal day, declared as a shorter workout.
   *
   * A time budget adds a whole signed proof to a payload that was already the
   * largest one the schema admits, so the ceiling has to be re-measured rather
   * than assumed: the proof is bounded separately, and the two bounds only add
   * up if the start limit has room for both. The hash depth is measured on the
   * same object because the ledger hashes every payload it accepts — a payload
   * the schema takes but the hasher refuses is a write that fails after the
   * workout was performed.
   */
  it("fits a maximal day that also carries an accepted shorter version", () => {
    const operation = maximumTimeBudgetWorkoutStart();
    const context = operation.payload.startContext;
    if (context?.version !== 2) throw new Error("fixture produced no time budget");

    expect(context.baseSlots).toHaveLength(40);
    expect(operation.payload.exerciseLogs).toHaveLength(39);
    expect(context.timeBudget.proof.length).toBe(MAX_PREPARATION_TOKEN_LENGTH);
    expect(serializedJsonBytes(operation)).toBeGreaterThan(MAX_WORKOUT_MUTATION_BYTES);
    expect(serializedJsonBytes(operation)).toBeLessThan(MAX_START_OPERATION_BYTES);
    expect(() => assertWorkoutOperationSize(operation)).not.toThrow();
    expect(() =>
      assertWorkoutOperationSize(maximumTimeBudgetWorkoutStart("")),
    ).not.toThrow();
    // The ledger's own canonical hash walks the whole payload, time budget
    // included, and refuses anything nested deeper than it expects.
    expect(hashPayload(operation.payload)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("measures UTF-8 and accepts an exact operation limit while rejecting the next byte", () => {
    expect(serializedJsonBytes({ text: "界" })).toBe(
      Buffer.byteLength(JSON.stringify({ text: "界" })),
    );
    const operation = { kind: "start_session", padding: "" };
    operation.padding = "a".repeat(
      MAX_START_OPERATION_BYTES - serializedJsonBytes(operation),
    );
    expect(() => assertWorkoutOperationSize(operation)).not.toThrow();
    operation.padding += "a";
    expect(() => assertWorkoutOperationSize(operation)).toThrow("too large");
  });

  it.each(["start_session", "edit_set"])(
    "bounds the raw %s HTTP body before stripping keys",
    async (kind) => {
      const limit = workoutOperationByteLimit({ kind });
      const body = JSON.stringify({ kind }).padEnd(limit, " ");
      const parse = (raw: string) =>
        parseJsonBody(
          new Request("http://localhost/api/workouts/ops", {
            method: "POST",
            body: raw,
          }),
          z.object({ kind: z.string() }),
          MAX_START_OPERATION_BYTES,
          workoutOperationByteLimit,
        );
      expect((await parse(body)).ok).toBe(true);
      const oversized = await parse(body + " ");
      expect(oversized.ok).toBe(false);
      if (!oversized.ok) expect(oversized.response.status).toBe(413);
    },
  );
});
