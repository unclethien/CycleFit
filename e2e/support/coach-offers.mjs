/**
 * The target options a coach prompt offered, read back out of the prompt.
 *
 * The coach prompt (src/server/ai/prompts/coach-v1.ts, `offerSection`) states
 * the offers as one compact JSON object on the line after their legend:
 * `rows` holds one entry per planned exercise, and a row's `t` lists its
 * target options as `[optionId, mode, text key]`. The model stub proposes the
 * first of those so a journey approves what the server actually offered rather
 * than a literal kept in step with a fixture.
 *
 * Plain JavaScript that imports nothing from `src/`, because the stub runs as a
 * plain Node process outside the app; tests/unit/coach-offers.test.ts holds it
 * to a prompt built by the real builder, so a change to the format fails there.
 *
 * Every way of not finding an option throws. A stub that answered with an
 * ordinary reply instead would turn "the prompt format moved" into a journey
 * waiting a minute for a proposal card, which is how this parser went stale
 * once already.
 */

/** The first line of the offers legend, which the offers object follows. */
export const OFFER_LEGEND_START = "Offered actions, as one object.";

/** The line the prompt writes when there is nothing to offer. */
const NO_OFFERS = "Offered actions: none.";

/**
 * The first target-option id the prompt offered; throws when there is none.
 *
 * `mode` narrows it to options of that mode ("keep" or "prescribed"), for a
 * journey that needs a real change rather than an option that keeps every
 * value; it throws when no option of that mode was offered.
 */
export function offeredTargetOptionId(prompt, mode) {
  const rows = offeredRows(prompt);

  for (const row of rows) {
    if (row === null || typeof row !== "object")
      throw new Error(`coach offers: a row is not an object: ${JSON.stringify(row)}`);
    if (row.t === undefined) continue;
    if (!Array.isArray(row.t))
      throw new Error(`coach offers: row ${String(row.p)} has a non-array t`);

    for (const option of row.t) {
      if (
        !Array.isArray(option) ||
        option.length !== 3 ||
        !option.every((field) => typeof field === "string" && field !== "")
      )
        throw new Error(
          `coach offers: row ${String(row.p)} has a malformed target option: ${JSON.stringify(option)}`,
        );
      if (mode === undefined || option[1] === mode) return option[0];
    }
  }

  throw new Error(
    mode === undefined
      ? "coach offers: the prompt offered no target option to propose"
      : `coach offers: the prompt offered no ${String(mode)} target option to propose`,
  );
}

/**
 * The dates a reschedule may name, in calendar order: the dates the prompt
 * offered from today on that are not blocked.
 *
 * A reschedule shares the swap's date list when both are offered, and carries
 * its own otherwise (`offerSection` in the prompt builder), so this reads
 * whichever the prompt wrote. Throws when there is no reschedule offer, when it
 * is not available, or when the prompt states no today to compare against.
 */
export function offeredRescheduleDates(prompt) {
  const actions = offeredActions(prompt);
  const reschedule = actions.reschedule;
  if (reschedule === null || typeof reschedule !== "object")
    throw new Error("coach offers: the prompt offered no reschedule");
  if (reschedule.available !== true)
    throw new Error("coach offers: the reschedule was offered as unavailable");

  const today = /^Today is (\d{4}-\d{2}-\d{2})\./m.exec(prompt)?.[1];
  if (today === undefined)
    throw new Error("coach offers: the prompt does not say what today is");

  const listed = reschedule.dates ?? actions.swap?.dates;
  if (!Array.isArray(listed))
    throw new Error("coach offers: the reschedule has no dates to name");
  const blocked = new Set([
    ...(reschedule.blocked ?? []),
    ...(actions.swap?.blocked ?? []),
  ]);
  return listed.filter((date) => date >= today && !blocked.has(date)).sort();
}

/**
 * The skipped workout a catch-up offer lists first (the most recent), as the
 * date the coach names.
 *
 * Throws when the prompt offers no catch-up, when it is not available, or when
 * it lists no day, so a client that never claimed the capability fails on the
 * stub instead of waiting for a card.
 */
export function offeredCatchUpDate(prompt) {
  const catchUp = offeredActions(prompt).catchUp;
  if (catchUp === undefined || catchUp === null || typeof catchUp !== "object")
    throw new Error("coach offers: the prompt offered no catch-up");
  if (catchUp.available !== true)
    throw new Error("coach offers: the catch-up was offered as unavailable");
  const first = Array.isArray(catchUp.missed) ? catchUp.missed[0] : undefined;
  if (!Array.isArray(first) || typeof first[0] !== "string")
    throw new Error("coach offers: the catch-up lists no skipped day");
  return first[0];
}

/** The `rows` of the offers object; throws when the object is absent or malformed. */
function offeredRows(prompt) {
  const offers = offeredActions(prompt);
  if (!Array.isArray(offers?.rows))
    throw new Error("coach offers: the offers object has no rows array");
  return offers.rows;
}

/** The offers object the prompt carries; throws when it is absent or not JSON. */
function offeredActions(prompt) {
  const lines = prompt.split("\n");
  const legend = lines.findIndex((line) => line.startsWith(OFFER_LEGEND_START));
  // Only without a legend is "none" the builder's own line; with one, the same
  // words further on can only be something a user wrote.
  if (legend === -1) {
    if (lines.includes(NO_OFFERS))
      throw new Error("coach offers: the prompt says it offered no actions at all");
    throw new Error(
      `coach offers: no line starting "${OFFER_LEGEND_START}" — the prompt format changed`,
    );
  }

  const line = lines.slice(legend + 1).find((candidate) => candidate.startsWith("{"));
  if (line === undefined)
    throw new Error("coach offers: nothing follows the offers legend");

  let offers;
  try {
    offers = JSON.parse(line);
  } catch (error) {
    throw new Error(
      `coach offers: the offers object is not JSON (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  return offers;
}

/**
 * An exercise a day-edit offer lets the coach add, and the day it may go on.
 *
 * The first day in `add` that has a candidate, and for it the first candidate
 * the day does not already hold: a candidate named by a row on that day is
 * skipped, and so is any pool that belongs to a row the offer does not let the
 * coach change sets and reps on (a timed, grouped or written-sets row), because
 * what substitutes for a row like that may not take reps. The name is what the
 * candidate's key resolves to in the exercise-names block. Throws when the
 * prompt offers no addition, so a client that never claimed the capability
 * fails on the stub instead of waiting for a card.
 */
export function offeredAddition(prompt) {
  const actions = offeredActions(prompt);
  const days = Array.isArray(actions.add) ? actions.add : [];
  if (days.length === 0 || days.some((day) => typeof day !== "number"))
    throw new Error("coach offers: the prompt offered no day to add an exercise to");

  const names = untrustedBlock(prompt, "exercise-names");
  if (names === null || typeof names !== "object")
    throw new Error("coach offers: the prompt has no exercise-names block");
  const rows = Array.isArray(actions.rows) ? actions.rows : [];
  const pools = actions.pools ?? {};

  for (const dayOffset of days) {
    const held = new Set(
      rows.filter((row) => row.d === dayOffset).map((row) => names[row.n]),
    );
    for (const row of rows) {
      if (typeof row.e !== "string" || !row.e.includes("s") || !row.e.includes("t"))
        continue;
      const pool = pools[row.s];
      if (!Array.isArray(pool)) continue;
      for (const candidate of pool) {
        const name = Array.isArray(candidate) ? names[candidate[1]] : undefined;
        if (
          typeof candidate[0] === "string" &&
          typeof name === "string" &&
          !held.has(name)
        )
          return { dayOffset, exerciseId: candidate[0], name };
      }
    }
  }
  throw new Error("coach offers: the prompt offered no exercise to add");
}

/** The JSON inside one fenced `user-data` block of the prompt, or null. */
function untrustedBlock(prompt, label) {
  const open = `<user-data label="${label}">`;
  const start = prompt.indexOf(open);
  if (start === -1) return null;
  const end = prompt.indexOf("</user-data>", start);
  if (end === -1) return null;
  try {
    return JSON.parse(prompt.slice(start + open.length, end));
  } catch {
    return null;
  }
}
