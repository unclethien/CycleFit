import type { PlanProblem } from "@/domain/workouts/planned-targets";
import { accountFetch } from "@/lib/query/account-fetch";
import { HttpError } from "@/lib/query/client";

/**
 * A save or start of a plan the server refused, with every row it named.
 *
 * `fetchJson` keeps only the message, which names the first problem; the plan
 * screen needs the whole list to point at each row, so these two requests read
 * the refusal's details as well.
 */
export class PlanRefusedError extends HttpError {
  readonly problems: PlanProblem[];

  constructor(
    status: number,
    message: string,
    code: string | undefined,
    problems: PlanProblem[],
  ) {
    super(status, message, code);
    this.name = "PlanRefusedError";
    this.problems = problems;
  }
}

function isProblem(value: unknown): value is PlanProblem {
  if (typeof value !== "object" || value === null) return false;
  const problem = value as Record<string, unknown>;
  const nullableString = (field: unknown) =>
    field === null || typeof field === "string";
  return (
    (problem["dayIndex"] === null || typeof problem["dayIndex"] === "number") &&
    nullableString(problem["dayName"]) &&
    nullableString(problem["plannedExerciseId"]) &&
    nullableString(problem["exerciseName"]) &&
    typeof problem["reason"] === "string"
  );
}

/** The problems a refusal carries, or none when it carries something else. */
export function problemsOf(body: unknown): PlanProblem[] {
  if (typeof body !== "object" || body === null || !("error" in body)) return [];
  const error = body.error;
  if (typeof error !== "object" || error === null || !("details" in error)) return [];
  const details = error.details;
  if (typeof details !== "object" || details === null || !("problems" in details))
    return [];
  return Array.isArray(details.problems) ? details.problems.filter(isProblem) : [];
}

/** `fetchJson` for the plan's save and start, keeping a refusal's problems. */
export async function planRequest<T>(input: string, init: RequestInit): Promise<T> {
  const response = await accountFetch(input, {
    ...init,
    headers: { "content-type": "application/json", ...init.headers },
  });
  if (response.ok) return (await response.json()) as T;

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Non-JSON error body (a proxy's HTML 502, say) — the status is enough.
  }
  const error =
    typeof body === "object" && body !== null && "error" in body
      ? (body.error as Record<string, unknown> | null)
      : null;
  const message =
    typeof error?.["message"] === "string"
      ? error["message"]
      : `Request failed (${String(response.status)})`;
  const code = typeof error?.["code"] === "string" ? error["code"] : undefined;
  const problems = problemsOf(body);
  if (problems.length > 0)
    throw new PlanRefusedError(response.status, message, code, problems);
  throw new HttpError(response.status, message, code);
}
