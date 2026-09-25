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
import { workoutOperationSchema } from "@/lib/workouts/operations";
import { workoutRecoveryRequestSchema } from "@/lib/workouts/recovery";
import { MAX_PREPARATION_TOKEN_LENGTH } from "@/lib/workouts/workout-preparation";
import { hashPayload } from "@/server/workouts/payload-hash";
import {
  maximumTimeBudgetWorkoutStart,
  maximumWorkoutStart,
} from "../fixtures/maximum-workout-start";
import {
  countingStream,
  settle,
  streamedRequest,
  utf8Chunks,
} from "../fixtures/counting-stream";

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

  /**
   * The largest legitimate bodies, delivered the way a socket delivers them.
   *
   * 64 KiB chunks rather than one string, so the reader has to reassemble a
   * 20-odd MiB body — and the multi-byte text in these fixtures lands across
   * chunk boundaries — before the schema sees a single field.
   */
  it("accepts the largest captured-target start and its recovery as a chunked stream", async () => {
    const operation = maximumWorkoutStart();
    const start = countingStream(utf8Chunks(JSON.stringify(operation), 64 * 1024));
    const parsedStart = await parseJsonBody(
      streamedRequest(start.stream, {}, "http://localhost/api/workouts/ops"),
      workoutOperationSchema,
      MAX_START_OPERATION_BYTES,
      workoutOperationByteLimit,
    );
    expect(parsedStart.ok).toBe(true);
    if (parsedStart.ok) expect(parsedStart.data).toEqual(operation);
    expect(start.state.cancelled).toBe(false);

    const timed = maximumTimeBudgetWorkoutStart();
    const timedStart = countingStream(utf8Chunks(JSON.stringify(timed), 64 * 1024));
    const parsedTimed = await parseJsonBody(
      streamedRequest(timedStart.stream),
      workoutOperationSchema,
      MAX_START_OPERATION_BYTES,
      workoutOperationByteLimit,
    );
    expect(parsedTimed.ok).toBe(true);

    const recovery = { action: "recover", operation, token: "界".repeat(4096) };
    const recover = countingStream(utf8Chunks(JSON.stringify(recovery), 64 * 1024));
    const parsedRecovery = await parseJsonBody(
      streamedRequest(recover.stream, {}, "http://localhost/api/workouts/recovery"),
      workoutRecoveryRequestSchema,
      MAX_WORKOUT_RECOVERY_BYTES,
    );
    expect(parsedRecovery.ok).toBe(true);
    if (parsedRecovery.ok) expect(parsedRecovery.data.operation).toEqual(operation);
  });

  /**
   * What the mixed endpoint can and cannot promise an ordinary operation.
   *
   * The kind that decides between 64 KiB and the start allowance is a field
   * inside the JSON, and a key can appear anywhere in an object, so nothing
   * short of parsing the whole body says which limit applies. The stream is
   * therefore cut at the start allowance for every kind; the 64 KiB limit is
   * applied to the same wire bytes once the body parses. An oversized edit is
   * still refused — but only after up to the start allowance has been read.
   */
  it("cuts every kind off at the start allowance and ordinary kinds at 64 KiB after parsing", async () => {
    const chunk = 1024 * 1024;
    const chunkCount = MAX_START_OPERATION_BYTES / chunk + 16;
    const prefix = new TextEncoder().encode('{"kind":"edit_set","padding":"');
    const { stream, state } = countingStream([
      prefix,
      ...Array.from({ length: chunkCount }, () => new Uint8Array(chunk).fill(0x61)),
    ]);

    const refused = await parseJsonBody(
      streamedRequest(stream),
      z.unknown(),
      MAX_START_OPERATION_BYTES,
      workoutOperationByteLimit,
    );

    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.response.status).toBe(413);
    await settle();
    expect(state.cancelled).toBe(true);
    // The prefix, the 23 whole chunks that fit beside it, and the 24th, which
    // crosses. The 16 after it are never asked for.
    expect(state.pulls).toBe(1 + MAX_START_OPERATION_BYTES / chunk);
    expect(state.pulls).toBeLessThan(chunkCount);
  });
});
