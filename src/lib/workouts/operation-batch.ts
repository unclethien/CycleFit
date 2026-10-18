import { z } from "zod";

/**
 * The wire contract of `POST /api/workouts/ops/batch`: several queued
 * operations of one queue group in a single request (docs/OFFLINE_SYNC.md §6).
 *
 * Additive to the single-operation endpoint, which keeps working unchanged. A
 * client that finds this route missing sends the same operations one at a time,
 * and a workout start is never put in a batch — its body can be tens of
 * megabytes and has its own allowance there.
 *
 * Free of `server-only` for the reason `operations.ts` is: the browser parses the
 * answer with the same schema the route builds it from.
 */

/** Operations per request. A whole offline workout of sets fits in one. */
export const MAX_BATCH_OPERATIONS = 50;

/** The most a batch request body may carry. */
export const MAX_BATCH_BODY_BYTES = 1024 * 1024;

/**
 * What the client fills a batch to, leaving the envelope and the whitespace the
 * server counts room under the cap above.
 */
export const BATCH_FILL_BYTES = 768 * 1024;

/**
 * The envelope only. Each entry is validated on its own, as the single route
 * validates its one body, so a bad operation stops the batch at that operation
 * instead of refusing the whole request.
 */
export const operationBatchRequestSchema = z.object({
  operations: z.array(z.unknown()).min(1).max(MAX_BATCH_OPERATIONS),
});

/**
 * The first operation the server did not apply, and why, in the terms the
 * single route would have answered it: the HTTP status and error code the client
 * already branches on.
 */
export const operationBatchStoppedSchema = z.object({
  operationId: z.string(),
  status: z.number().int().min(400).max(599),
  code: z.string().optional(),
  message: z.string(),
});

export const operationBatchResponseSchema = z.object({
  /** The leading operations that are now on the server, in the order sent. */
  applied: z.array(z.object({ operationId: z.string() })),
  /** Null when every operation was applied. Nothing after it was attempted. */
  stopped: operationBatchStoppedSchema.nullable(),
});

export type OperationBatchResponse = z.infer<typeof operationBatchResponseSchema>;
export type OperationBatchStopped = z.infer<typeof operationBatchStoppedSchema>;
