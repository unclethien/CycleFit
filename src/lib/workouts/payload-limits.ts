/** Shared UTF-8 wire budgets; starts include immutable target/context evidence. */
export const MAX_WORKOUT_MUTATION_BYTES = 64 * 1024;
// Includes 40 slots × 40 targets, bounded original performance/Why display
// evidence, and signed preparation facts. See the maximum-workout-start fixture.
export const MAX_START_OPERATION_BYTES = 24 * 1024 * 1024;
// Covers the wrapper and the maximum 4,096-character JSON-escaped recovery token.
export const MAX_WORKOUT_RECOVERY_BYTES = MAX_START_OPERATION_BYTES + 32 * 1024;

export function workoutOperationByteLimit(value: unknown): number {
  return typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    value.kind === "start_session"
    ? MAX_START_OPERATION_BYTES
    : MAX_WORKOUT_MUTATION_BYTES;
}

export function serializedJsonBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

export function assertWorkoutOperationSize(value: unknown): void {
  if (serializedJsonBytes(value) > workoutOperationByteLimit(value)) {
    throw new Error("This workout change is too large to save. Nothing was recorded.");
  }
}
