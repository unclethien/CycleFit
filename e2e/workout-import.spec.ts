import { readFileSync } from "node:fs";

import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { signOut } from "./support/auth";
import { forwardedFor } from "./support/client-address";
import { onboard, register, withPool } from "./support/cycle-journey";
import { resetIdentity } from "./support/reset-database";
import { addVirtualAuthenticator } from "./support/virtual-authenticator";

/**
 * PRODUCT_SPEC.md §27 journey 36: a history from another app becomes this one's.
 *
 * The whole point of the feature is that nothing is dropped, so the journey
 * reads the counts off the screen rather than only checking that workouts
 * appeared: thirteen rows in, ten sets, three rows reported, and one exercise
 * name the library has never heard of held back until the person answers it.
 * Answering it releases the workout that was waiting, which is the second half
 * of the promise.
 *
 * The fixture is the same file the unit and integration suites read, so the
 * three layers cannot disagree about what a Strong export says. Two of its
 * exercise names are in the seeded catalog exactly and the third is in nothing,
 * which is what makes exactly one question appear.
 *
 * The later journeys are about finding a run again. A run has one address,
 * `/history/import?run=<id>`, which survives a reload, the list it is reopened
 * from and a trip to the custom-exercise form and back; the form's way back is
 * built from the run id, never from a URL a link supplies; and a run that is
 * someone else's or no longer exists is a plain "not here" that names nothing.
 *
 * Serial, and each test registers its own user: registration is invite-only
 * after the first, so identity is reset before each test.
 */

test.describe.configure({ mode: "serial", timeout: 240_000 });

/**
 * Its own client address, from the RFC 5737 documentation range.
 *
 * Declared here rather than in `client-address.ts` so this file adds no edit to
 * a module every other spec shares. Keep it distinct from the ones registered
 * there — a duplicate silently re-shares a rate-limit bucket.
 */
const IMPORT_CLIENT_ADDRESS = "192.0.2.20";

test.use({
  timezoneId: "America/Chicago",
  extraHTTPHeaders: forwardedFor(IMPORT_CLIENT_ADDRESS),
});

const EXPORT_CSV = readFileSync("tests/fixtures/strong-comma.csv");

/** The name the seeded catalog has never heard of, so one question appears. */
const UNKNOWN_NAME = "Cable Woodchopper Pro";
const UNKNOWN_SLUG = "cable-woodchopper-pro";

/** A catalog row the person can answer that question with. */
const ANSWER_EXERCISE = "Bench Variation 01";

function attachExport() {
  return { name: "strong.csv", mimeType: "text/csv", buffer: EXPORT_CSV };
}

test.beforeEach(async () => {
  await withPool(resetIdentity);
});

/**
 * Registers, onboards, and runs the journey with the credential disposed
 * afterwards, so the next test starts with no passkey of its own.
 */
async function journey(page: Page, work: () => Promise<void>): Promise<void> {
  const authenticator = await addVirtualAuthenticator(page);

  try {
    await register(page, "Import Lifter");
    await onboard(page);
    await work();
  } finally {
    await authenticator.dispose();
  }
}

/** Uploads the fixture and waits for the summary. */
async function uploadExport(page: Page, name = "strong.csv"): Promise<void> {
  await page.goto("/history/import");
  await expect(page.getByTestId("import-file")).toBeVisible();

  await page.getByTestId("import-file").setInputFiles({ ...attachExport(), name });
  // The file states no unit, so the screen's choice is what its numbers mean.
  await page.getByTestId("pick-import-unit-lb").click();
  await page.getByTestId("import-submit").click();

  await expect(page.getByTestId("import-summary")).toBeVisible({ timeout: 30_000 });
}

test.describe("importing a workout history", () => {
  test("a Strong export becomes this history, row for row", async ({ page }) => {
    await journey(page, async () => {
      await uploadExport(page);

      // --- what the import made of the file -------------------------------
      const counts = page.getByTestId("import-counts");
      await expect(counts).toContainText("13 rows read");
      await expect(counts).toContainText("5 imported");
      await expect(counts).toContainText("3 reported");

      // The two workouts whose every name the catalog answered, each labelled:
      // a workout the app never watched happen carries only what the exporting
      // app recorded.
      const written = page
        .getByTestId("import-written")
        .getByTestId(/^import-session-/);
      await expect(written).toHaveCount(2);
      await expect(written.first()).toContainText("Leg Day");
      await expect(page.getByTestId(/^history-imported-/).first()).toBeVisible();

      // The rows that produced no set, by row number and with the reason.
      await expect(page.getByTestId("import-problem-5")).toBeVisible();
      await expect(page.getByTestId("import-problem-11")).toBeVisible();
      await expect(page.getByTestId("import-problem-14")).toBeVisible();

      // --- one question, for the one name nothing resembles ----------------
      const question = page.getByTestId(`import-mapping-${UNKNOWN_SLUG}`);
      await expect(question).toBeVisible();
      await expect(question).toContainText(UNKNOWN_NAME);
      await expect(page.getByTestId(/^import-mapping-/)).toHaveCount(1);

      // Nothing suggested is confident enough to apply, so the person searches
      // the library — the same picker the plan builder uses.
      await page.getByTestId(`import-search-${UNKNOWN_SLUG}`).click();
      await expect(page.getByTestId("exercise-picker")).toBeVisible();
      await page.getByTestId("exercise-search-input").fill(ANSWER_EXERCISE);
      await page
        .getByTestId(/^pick-exercise-/)
        .first()
        .click();

      // --- answering it releases the workout that was waiting --------------
      await expect(page.getByTestId("import-nothing-pending")).toBeVisible({
        timeout: 30_000,
      });
      await expect(page.getByTestId("import-counts")).toContainText("10 imported");
      // The workout that was waiting is now written, so three are listed.
      await expect(written).toHaveCount(3);

      // --- and they are ordinary history -----------------------------------
      await page.goto("/stats?tab=history");

      const rows = page.getByTestId(/^history-session-/);
      await expect(rows).toHaveCount(3);
      // Newest first, and the label is the file's own workout name.
      await expect(rows.first()).toContainText("Conditioning");

      await rows.first().click();
      await expect(page).toHaveURL(/\/history\/[0-9a-f-]+$/);
      await expect(page.getByTestId("detail-exercise-list")).toBeVisible();
      // Its two sets: the bench single, and the sixty-second hold.
      await expect(page.getByTestId(/^detail-set-/)).toHaveCount(2);

      // --- the same file is not imported a second time ---------------------
      await page.goto("/history/import");
      await page.getByTestId("import-file").setInputFiles(attachExport());
      await page.getByTestId("import-submit").click();

      await expect(page.getByTestId("import-error")).toContainText("already imported", {
        timeout: 30_000,
      });
    });
  });

  test("discarding an import takes its workouts out of history", async ({ page }) => {
    await journey(page, async () => {
      await uploadExport(page);

      await page.getByTestId("import-discard").click();
      await page.getByTestId("import-discard-confirmed").click();
      await expect(page.getByTestId("import-summary")).toBeHidden({
        timeout: 30_000,
      });

      await page.goto("/stats?tab=history");
      await expect(page.getByTestId("history-empty")).toBeVisible();
    });
  });
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A well-formed run id nobody has: the database mints v7 ids, this is v4. */
const UNKNOWN_RUN_ID = "3f2c1a4e-9b7d-4c2e-8f1a-6d5e4c3b2a19";

/** The run the address bar names, asserting that it names exactly one. */
function selectedRun(page: Page): string {
  const url = new URL(page.url());
  expect(url.pathname).toBe("/history/import");
  const runs = url.searchParams.getAll("run");
  expect(runs).toHaveLength(1);
  const [runId] = runs;
  expect(runId).toMatch(UUID);
  return runId ?? "";
}

/** The five numbers the counts line states, in its own order. */
async function readCounts(page: Page) {
  const text = (await page.getByTestId("import-counts").innerText()).replace(
    /\s+/g,
    " ",
  );
  const match =
    /(\d+) rows? read · (\d+) imported · (\d+) waiting for an answer · (\d+) already imported · (\d+) reported/.exec(
      text,
    );
  if (match === null) throw new Error(`unreadable counts: ${text}`);
  const [rowsSeen, imported, pending, skipped, failed] = match
    .slice(1)
    .map((value) => Number(value));
  return {
    rowsSeen: rowsSeen ?? NaN,
    imported: imported ?? NaN,
    pending: pending ?? NaN,
    skipped: skipped ?? NaN,
    failed: failed ?? NaN,
  };
}

/**
 * What the database holds for one run — its sessions and their sets — and how
 * many sessions it holds at all. Identity is reset before each test, so the
 * total is this test's account alone: a duplicate written anywhere shows up.
 */
async function writtenFor(runId: string) {
  return withPool(async (pool) => {
    const { rows } = await pool.query<{
      sessions: number;
      sets: number;
      total: number;
    }>(
      `select
         (select count(*)::int from workout_sessions where import_run_id = $1) as sessions,
         (select count(*)::int
            from set_logs s
            join exercise_logs e on e.id = s.exercise_log_id
            join workout_sessions w on w.id = e.session_id
           where w.import_run_id = $1) as sets,
         (select count(*)::int from workout_sessions) as total`,
      [runId],
    );
    const [row] = rows;
    if (row === undefined) throw new Error("no counts were read");
    return row;
  });
}

/** Mints an invite from Settings, as the administrator the first account is. */
async function mintInvite(page: Page): Promise<string> {
  await page.goto("/settings/security");
  await page.getByTestId("create-invite-button").click();
  const fresh = page.getByTestId("fresh-invite");
  await expect(fresh).toContainText("/register?invite=");
  const url = await fresh.locator("code").innerText();
  const token = url.split("invite=")[1]?.trim();
  if (token === undefined || token === "") throw new Error("no invite token was shown");
  return token;
}

test.describe("finding an import again", () => {
  test("a run left waiting is reopened, answered with a new exercise, and finished", async ({
    page,
  }) => {
    await journey(page, async () => {
      await uploadExport(page);

      // --- the upload wrote the run's own address --------------------------
      const runId = selectedRun(page);

      // Every answer sent for this run, the moment the browser sends it. The
      // only one must be the person's press on the offer: an answer sent on
      // arrival would show here before it could show in any count.
      const answers: string[] = [];
      page.on("request", (request) => {
        if (
          request.method() === "POST" &&
          new URL(request.url()).pathname === `/api/imports/${runId}/mappings`
        ) {
          answers.push(request.url());
        }
      });
      await expect(page.getByTestId(`import-mapping-${UNKNOWN_SLUG}`)).toBeVisible();
      const before = await readCounts(page);
      expect(before).toEqual({
        rowsSeen: 13,
        imported: 5,
        pending: 5,
        skipped: 0,
        failed: 3,
      });

      // --- a reload opens the same run -------------------------------------
      await page.reload();
      await expect(page.getByTestId("import-summary")).toBeVisible();
      expect(selectedRun(page)).toBe(runId);
      expect(await readCounts(page)).toEqual(before);
      await expect(page.getByTestId(`import-mapping-${UNKNOWN_SLUG}`)).toBeVisible();

      // --- the list finds it, and back and forward keep the selection -------
      await page.getByTestId("import-all-runs").click();
      await expect(page).toHaveURL(/\/history\/import$/);
      const waiting = page.getByTestId(`import-pending-run-${runId}`);
      await expect(waiting).toContainText("strong.csv");
      await expect(waiting).toContainText("5 waiting for an answer");
      await expect(page.getByTestId(`import-recent-run-${runId}`)).toBeVisible();

      await page.goBack();
      await expect(page.getByTestId("import-summary")).toBeVisible();
      expect(selectedRun(page)).toBe(runId);
      await page.goForward();
      await expect(waiting).toBeVisible();
      await expect(page.getByTestId("import-summary")).toBeHidden();

      await waiting.click();
      await expect(page.getByTestId("import-summary")).toBeVisible();
      expect(selectedRun(page)).toBe(runId);

      // --- a new exercise for the name nothing resembles --------------------
      await page.getByTestId(`import-create-${UNKNOWN_SLUG}`).click();
      await expect(page).toHaveURL(/\/library\/new\?/);
      const form = new URL(page.url());
      expect(form.searchParams.get("importRun")).toBe(runId);
      expect(form.searchParams.get("sourceName")).toBe(UNKNOWN_NAME);
      await expect(page.getByTestId("new-exercise-import-note")).toContainText(
        UNKNOWN_NAME,
      );
      await expect(page.getByTestId("new-exercise-back")).toHaveAttribute(
        "href",
        `/history/import?run=${runId}`,
      );
      await expect(page.getByTestId("exercise-name-input")).toHaveValue(UNKNOWN_NAME);
      await page.getByTestId("pick-muscle-chest").click();
      await page.getByTestId("create-exercise").click();

      // --- back on the same run, with the exercise offered, not applied -----
      await expect(page).toHaveURL(/\/history\/import\?/, { timeout: 20_000 });
      expect(selectedRun(page)).toBe(runId);
      const createdId = new URL(page.url()).searchParams.get("created") ?? "";
      expect(createdId).toMatch(UUID);

      const offer = page.getByTestId(`import-created-${createdId}`);
      await expect(offer).toContainText(UNKNOWN_NAME);
      await expect(offer).toContainText("Just created");
      // Creating the exercise answered nothing: the same rows still wait.
      expect(await readCounts(page)).toEqual(before);
      expect(await writtenFor(runId)).toEqual({ sessions: 2, sets: 5, total: 2 });
      expect(answers).toHaveLength(0);

      // --- the person picks it --------------------------------------------
      await offer.click();
      await expect(page.getByTestId("import-nothing-pending")).toBeVisible({
        timeout: 30_000,
      });
      expect(answers).toHaveLength(1);

      const after = await readCounts(page);
      expect(after).toEqual({
        rowsSeen: 13,
        imported: 10,
        pending: 0,
        skipped: 0,
        failed: 3,
      });
      expect(after.imported + after.pending + after.skipped + after.failed).toBe(
        after.rowsSeen,
      );
      expect(selectedRun(page)).toBe(runId);

      // Every workout once, every set once: the answered one joined the two
      // already written, and nothing was written twice along the way.
      await expect(
        page.getByTestId("import-written").getByTestId(/^import-session-/),
      ).toHaveCount(3);
      expect(await writtenFor(runId)).toEqual({ sessions: 3, sets: 10, total: 3 });

      // --- finished: nothing is waiting any more ----------------------------
      await page.getByTestId("import-all-runs").click();
      await expect(page.getByTestId(`import-recent-run-${runId}`)).toContainText(
        "nothing waiting",
      );
      await expect(page.getByTestId("import-pending-runs")).toBeHidden();

      await page.goto("/stats?tab=history");
      await expect(page.getByTestId(/^history-session-/)).toHaveCount(3);
    });
  });

  test("the way back from the form leads only to the reader's own run", async ({
    page,
  }) => {
    await journey(page, async () => {
      await uploadExport(page, "ann-private-history.csv");
      const runId = selectedRun(page);

      // --- the reader's own run, with a return URL smuggled in ---------------
      await page.goto(
        `/library/new?importRun=${runId}&sourceName=${encodeURIComponent(
          UNKNOWN_NAME,
        )}&returnTo=https%3A%2F%2Fevil.example%2F&next=%2F%2Fevil.example`,
      );
      await expect(page.getByTestId("new-exercise-import-note")).toBeVisible();
      const home = `/history/import?run=${runId}`;
      await expect(page.getByTestId("new-exercise-back")).toHaveAttribute("href", home);
      await expect(page.getByTestId("new-exercise-cancel")).toHaveAttribute(
        "href",
        home,
      );
      await page.getByTestId("new-exercise-cancel").click();
      await expect(page.getByTestId("import-summary")).toBeVisible();
      expect(selectedRun(page)).toBe(runId);

      // --- a run id that is not one, and one nobody has ----------------------
      for (const importRun of ["https%3A%2F%2Fevil.example%2F", UNKNOWN_RUN_ID]) {
        await page.goto(
          `/library/new?importRun=${importRun}&sourceName=Probe&returnTo=https%3A%2F%2Fevil.example%2F`,
        );
        await expect(page.getByTestId("exercise-name-input")).toBeVisible();
        // Exactly the plain form: its own way back, no note, no cancel.
        await expect(page.getByTestId("new-exercise-back")).toHaveAttribute(
          "href",
          "/library",
        );
        await expect(page.getByTestId("new-exercise-import-note")).toBeHidden();
        await expect(page.getByTestId("new-exercise-cancel")).toBeHidden();
        await expect(page.getByTestId("exercise-name-input")).toHaveValue("");
      }

      // Creating from that plain form goes where plain creating always goes.
      await page.getByTestId("exercise-name-input").fill("Redirect Probe");
      await page.getByTestId("pick-muscle-chest").click();
      await page.getByTestId("create-exercise").click();
      // A custom exercise's slug carries a random ending, so a taken name can't
      // reveal another user's private exercise.
      await expect(page).toHaveURL(/\/library\/redirect-probe-[0-9a-f]{6}$/, {
        timeout: 20_000,
      });
      expect(new URL(page.url()).hostname).not.toBe("evil.example");

      // --- the import screen ignores what it does not read ------------------
      await page.goto(
        "/history/import?run=not-a-run&returnTo=https%3A%2F%2Fevil.example",
      );
      await expect(page.getByTestId("import-run-missing")).toBeVisible();
      await page.goto(`/history/import?run=${UNKNOWN_RUN_ID}`);
      await expect(page.getByTestId("import-run-missing")).toBeVisible();
      await page.getByTestId("import-run-missing-back").click();
      await expect(page.getByTestId(`import-recent-run-${runId}`)).toBeVisible();

      // --- someone else's run, by its real id --------------------------------
      const invite = await mintInvite(page);
      await signOut(page);
      await register(page, "Import Borrower", { invite });

      await page.goto(`/history/import?run=${runId}`);
      const missing = page.getByTestId("import-run-missing");
      await expect(missing).toBeVisible();
      await expect(page.getByTestId("import-summary")).toBeHidden();
      expect(await page.content()).not.toContain("ann-private-history");

      await page.goto(
        `/library/new?importRun=${runId}&sourceName=${encodeURIComponent(UNKNOWN_NAME)}`,
      );
      await expect(page.getByTestId("exercise-name-input")).toBeVisible();
      await expect(page.getByTestId("new-exercise-import-note")).toBeHidden();
      await expect(page.getByTestId("new-exercise-back")).toHaveAttribute(
        "href",
        "/library",
      );

      // The borrower's own list is empty: nothing of the other account leaks
      // into it either.
      await page.goto("/history/import");
      await expect(page.getByTestId("import-no-runs")).toBeVisible();
      expect(await page.content()).not.toContain("ann-private-history");
    });
  });

  test("a run discarded in another tab says so, and leads back to the list", async ({
    page,
  }) => {
    await journey(page, async () => {
      await uploadExport(page);
      const runId = selectedRun(page);

      const other = await page.context().newPage();
      await other.goto(`/history/import?run=${runId}`);
      await other.getByTestId("import-discard").click();
      await other.getByTestId("import-discard-confirmed").click();
      await expect(other.getByTestId("import-summary")).toBeHidden({ timeout: 30_000 });
      await other.close();

      // This tab still shows the run it read, and answering it finds it gone.
      await page.getByTestId(`import-search-${UNKNOWN_SLUG}`).click();
      await expect(page.getByTestId("exercise-picker")).toBeVisible();
      await page.getByTestId("exercise-search-input").fill(ANSWER_EXERCISE);
      await page
        .getByTestId(/^pick-exercise-/)
        .first()
        .click();

      await expect(page.getByTestId("import-run-missing")).toBeVisible({
        timeout: 30_000,
      });
      await expect(page.getByTestId("import-summary")).toBeHidden();
      expect(await writtenFor(runId)).toEqual({ sessions: 0, sets: 0, total: 0 });

      await page.getByTestId("import-run-missing-back").click();
      await expect(page).toHaveURL(/\/history\/import$/);
      await expect(page.getByTestId("import-no-runs")).toBeVisible();

      // Its old address stays an honest "not here".
      await page.goto(`/history/import?run=${runId}`);
      await expect(page.getByTestId("import-run-missing")).toBeVisible();
    });
  });
});

/**
 * Two exports of one lift, each stating its weights in kilograms. The older
 * holds a 60 kg bench; the newer beats it at 100 kg, and carries the name the
 * catalog has never heard of, so answering it leaves a remembered mapping.
 */
const OLDER_EXPORT = [
  "Date,Workout Name,Duration,Exercise Name,Set Order,Weight,Reps,Distance,Seconds,Notes,Workout Notes,RPE",
  "2026-07-01 07:00:00,Old Bench,40m,Bench Variation 00,1,60,5,,,,,",
  "",
].join("\n");

const HEAVIER_EXPORT = [
  "Date,Workout Name,Duration,Exercise Name,Set Order,Weight,Reps,Distance,Seconds,Notes,Workout Notes,RPE",
  "2026-08-10 07:00:00,Heavy Bench,45m,Bench Variation 00,1,100,3,,,,,",
  `2026-08-10 07:00:00,Heavy Bench,45m,${UNKNOWN_NAME},1,25,12,,,,,`,
  "",
].join("\n");

/** Uploads one CSV in kilograms and returns the run the address bar names. */
async function uploadKilograms(page: Page, name: string, csv: string): Promise<string> {
  await page.goto("/history/import");
  await page.getByTestId("import-file").setInputFiles({
    name,
    mimeType: "text/csv",
    buffer: Buffer.from(csv),
  });
  await page.getByTestId("pick-import-unit-kg").click();
  await page.getByTestId("import-submit").click();
  await expect(page.getByTestId("import-summary")).toBeVisible({ timeout: 30_000 });
  return selectedRun(page);
}

/**
 * The heaviest-set record of one exercise as the database holds it, and the
 * run whose session holds that set — null for a set logged in the app.
 */
async function heaviestRecord(exerciseName: string) {
  return withPool(async (pool) => {
    const { rows } = await pool.query<{ value: string; run: string | null }>(
      `select pr.value::text as value, w.import_run_id as run
         from personal_records pr
         join exercises x on x.id = pr.exercise_id
         join set_logs s on s.id = pr.set_log_id
         join exercise_logs e on e.id = s.exercise_log_id
         join workout_sessions w on w.id = e.session_id
        where x.name = $1 and pr.category = 'highest_load'`,
      [exerciseName],
    );
    return rows;
  });
}

/** What the person told the importer, by the exercise each name was given. */
async function rememberedMappings() {
  return withPool(async (pool) => {
    const { rows } = await pool.query<{ exercise: string }>(
      `select x.name as exercise
         from exercise_name_mappings m
         join exercises x on x.id = m.exercise_id`,
    );
    return rows.map((row) => row.exercise);
  });
}

test.describe("confirming a discard", () => {
  test("asks first, deletes only the run it names, and gives the older best back", async ({
    page,
  }) => {
    await journey(page, async () => {
      const olderRun = await uploadKilograms(page, "older-bench.csv", OLDER_EXPORT);
      const heavierRun = await uploadKilograms(
        page,
        "heavier-bench.csv",
        HEAVIER_EXPORT,
      );
      expect(heavierRun).not.toBe(olderRun);

      // The new name is answered, so the heavier workout is written and the
      // answer is remembered.
      await page.getByTestId(`import-search-${UNKNOWN_SLUG}`).click();
      await page.getByTestId("exercise-search-input").fill(ANSWER_EXERCISE);
      await page
        .getByTestId(/^pick-exercise-/)
        .first()
        .click();
      await expect(page.getByTestId("import-nothing-pending")).toBeVisible({
        timeout: 30_000,
      });
      expect(await writtenFor(heavierRun)).toEqual({ sessions: 1, sets: 2, total: 2 });
      expect(await rememberedMappings()).toEqual([ANSWER_EXERCISE]);
      expect(await heaviestRecord("Bench Variation 00")).toEqual([
        { value: "100.00", run: heavierRun },
      ]);

      // Every delete of an import the browser sends, and every read of the
      // records, from here on.
      const deletes: string[] = [];
      let recordReads = 0;
      page.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (request.method() === "DELETE" && path.startsWith("/api/imports/")) {
          deletes.push(path);
        }
        if (request.method() === "GET" && path === "/api/stats/records") {
          recordReads += 1;
        }
      });

      // --- the stats as they stand, read once into this tab's cache ---------
      await page.goto("/stats");
      const heaviestBench = page
        .getByTestId(/^record-[0-9a-f-]+$/)
        .filter({ hasText: "Bench Variation 00" })
        .filter({ hasText: "Heaviest set" });
      await expect(heaviestBench).toContainText("100 kg", { timeout: 20_000 });
      const statsReadAt = Date.now();

      // --- to the run, in the app, without reloading ------------------------
      await page.getByTestId("pick-stats-tab-history").click();
      await page.getByTestId("history-import-link").click();
      await page.getByTestId(`import-recent-run-${heavierRun}`).click();
      await expect(page.getByTestId("import-summary")).toBeVisible();

      // --- the first tap asks, and sends nothing ------------------------------
      const trigger = page.getByTestId("import-discard");
      const confirmation = page.getByTestId("import-discard-confirm");
      await trigger.click();
      await expect(confirmation).toBeVisible();
      await expect(page.getByTestId("import-discard-file")).toHaveText(
        "heavier-bench.csv",
      );
      await expect(page.getByTestId("import-discard-counts")).toHaveText(
        "1 workout and 2 sets will be deleted from your history.",
      );
      await expect(confirmation).toContainText("This cannot be undone.");
      await expect(confirmation).toContainText(
        "Records they set go back to your next best.",
      );
      await expect(confirmation).toContainText("Remembered exercise mappings remain.");
      await expect(page.getByTestId("import-discard-cancel")).toBeFocused();

      // --- Cancel and Escape keep it ----------------------------------------
      await page.getByTestId("import-discard-cancel").click();
      await expect(confirmation).toBeHidden();
      await expect(trigger).toBeFocused();

      await trigger.click();
      await expect(confirmation).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(confirmation).toBeHidden();

      expect(deletes).toEqual([]);
      expect(await writtenFor(heavierRun)).toEqual({ sessions: 1, sets: 2, total: 2 });
      await expect(page.getByTestId("import-summary")).toBeVisible();
      expect(selectedRun(page)).toBe(heavierRun);

      // --- confirming deletes that run, and only that run --------------------
      await trigger.click();
      const readsBeforeDiscard = recordReads;
      await page.getByTestId("import-discard-confirmed").click();
      await expect(page.getByTestId("import-summary")).toBeHidden({ timeout: 30_000 });
      await expect(page).toHaveURL(/\/history\/import$/);
      expect(deletes).toEqual([`/api/imports/${heavierRun}`]);

      expect(await writtenFor(heavierRun)).toEqual({ sessions: 0, sets: 0, total: 1 });
      expect(await writtenFor(olderRun)).toEqual({ sessions: 1, sets: 1, total: 1 });
      await expect(page.getByTestId(`import-recent-run-${olderRun}`)).toBeVisible();
      await expect(page.getByTestId(`import-recent-run-${heavierRun}`)).toBeHidden();
      expect(await rememberedMappings()).toEqual([ANSWER_EXERCISE]);

      // The record the discarded set held goes back to the older 60 kg.
      expect(await heaviestRecord("Bench Variation 00")).toEqual([
        { value: "60.00", run: olderRun },
      ]);

      // --- and this tab says so, back through the app ------------------------
      // The records are kept for a minute. Well inside it, the overview reads
      // them again only because the discard said they changed; past it, a
      // stale copy would be read again anyway and prove nothing.
      await page.getByTestId("import-back-link").click();
      await expect(page.getByTestId(/^history-session-/)).toHaveCount(1);
      expect(Date.now() - statsReadAt).toBeLessThan(55_000);
      await page.getByTestId("pick-stats-tab-overview").click();
      await expect(heaviestBench).toContainText("60 kg", { timeout: 20_000 });
      await expect(page.getByTestId("records-timeline")).not.toContainText("100 kg");
      expect(recordReads).toBeGreaterThan(readsBeforeDiscard);
    });
  });

  test("with no connection, fails at once, keeps the run, and never discards it later", async ({
    page,
    context,
  }) => {
    await journey(page, async () => {
      const runId = await uploadKilograms(page, "older-bench.csv", OLDER_EXPORT);
      expect(await writtenFor(runId)).toEqual({ sessions: 1, sets: 1, total: 1 });

      // Every delete of an import the server answered.
      const answered: number[] = [];
      page.on("response", (response) => {
        const request = response.request();
        const path = new URL(request.url()).pathname;
        if (request.method() === "DELETE" && path.startsWith("/api/imports/")) {
          answered.push(response.status());
        }
      });

      const confirmation = page.getByTestId("import-discard-confirm");
      const confirm = page.getByTestId("import-discard-confirmed");
      await page.getByTestId("import-discard").click();
      await expect(confirmation).toBeVisible();

      await context.setOffline(true);
      try {
        await confirm.click();

        const error = page.getByTestId("import-discard-error");
        await expect(error).toHaveText(
          "Discarding an import needs a connection. Reconnect and try again.",
        );
        await expect(error).toHaveAttribute("role", "alert");
        // Nothing waits for the connection: the sheet lets go at once.
        await expect(confirm).toHaveText("Discard import");
        await expect(confirm).toBeEnabled();
        await expect(confirm).toBeFocused();
        await expect(page.getByTestId("import-discard-cancel")).toBeEnabled();
        await page.keyboard.press("Escape");
        await expect(confirmation).toBeHidden();
      } finally {
        await context.setOffline(false);
      }

      // Back online, the refused discard is not sent by itself. The one sent
      // now is the only delete the server ever answers.
      await expect(page.getByTestId("import-summary")).toBeVisible();
      expect(selectedRun(page)).toBe(runId);
      await page.getByTestId("import-discard").click();
      await confirm.click();
      await expect(page.getByTestId("import-summary")).toBeHidden({ timeout: 30_000 });
      await expect(page).toHaveURL(/\/history\/import$/);
      expect(answered).toHaveLength(1);
      expect(answered[0]).toBeLessThan(300);
      expect(await writtenFor(runId)).toEqual({ sessions: 0, sets: 0, total: 0 });
    });
  });
});

/** A seeded exercise the next test marks assisted, and gives back afterwards. */
const ASSISTED_EXERCISE = "Bench Variation 17";
const ASSISTED_SLUG = "bench-variation-17";

const ASSISTED_CSV = [
  "Date,Workout Name,Duration,Exercise Name,Set Order,Weight,Reps,Distance,Seconds,Notes,Workout Notes,RPE",
  `2026-08-03 07:12:00,Pull Day,30m,${ASSISTED_EXERCISE},1,45,8,,,,,`,
  `2026-08-03 07:12:00,Pull Day,30m,${ASSISTED_EXERCISE},2,30,6,,,,,`,
  "",
].join("\n");

async function markAssisted(assisted: boolean): Promise<void> {
  await withPool(async (pool) => {
    const { rowCount } = await pool.query(
      "update exercises set assisted = $2 where name = $1",
      [ASSISTED_EXERCISE, assisted],
    );
    if (rowCount !== 1) throw new Error(`No seeded ${ASSISTED_EXERCISE} to flag`);
  });
}

test.describe("reading an assisted exercise's weight", () => {
  test("the weight waits for an answer, and the answer writes the workout", async ({
    page,
  }) => {
    await markAssisted(true);

    try {
      await journey(page, async () => {
        await page.goto("/history/import");
        await expect(page.getByTestId("import-file")).toBeVisible();
        await page.getByTestId("import-file").setInputFiles({
          name: "assisted.csv",
          mimeType: "text/csv",
          buffer: Buffer.from(ASSISTED_CSV),
        });
        await page.getByTestId("pick-import-unit-lb").click();
        await page.getByTestId("import-submit").click();
        await expect(page.getByTestId("import-summary")).toBeVisible({
          timeout: 30_000,
        });
        const runId = selectedRun(page);

        // --- the name is in the library, so the only wait is the weight ------
        expect(await readCounts(page)).toEqual({
          rowsSeen: 2,
          imported: 0,
          pending: 2,
          skipped: 0,
          failed: 0,
        });
        await expect(page.getByTestId(/^import-mapping-/)).toHaveCount(0);
        const question = page.getByTestId(`import-assisted-${ASSISTED_SLUG}`);
        await expect(question).toBeVisible();
        await expect(question).toContainText("2 sets list a weight, such as 45 lb");
        expect(await writtenFor(runId)).toEqual({ sessions: 0, sets: 0, total: 0 });

        // --- reading it as assistance writes the workout ---------------------
        await page.getByTestId(`import-assisted-help-${ASSISTED_SLUG}`).click();
        await expect(page.getByTestId("import-nothing-pending")).toBeVisible({
          timeout: 30_000,
        });
        expect(await readCounts(page)).toEqual({
          rowsSeen: 2,
          imported: 2,
          pending: 0,
          skipped: 0,
          failed: 0,
        });
        await expect(
          page.getByTestId("import-written").getByTestId(/^import-session-/),
        ).toHaveCount(1);
        expect(await writtenFor(runId)).toEqual({ sessions: 1, sets: 2, total: 1 });

        // The pounds are converted, and none of it is a load.
        const sets = await withPool(async (pool) => {
          const { rows } = await pool.query<{
            load_kg: string | null;
            assisted_load_kg: string | null;
          }>(
            `select s.load_kg, s.assisted_load_kg
               from set_logs s
               join exercise_logs e on e.id = s.exercise_log_id
               join workout_sessions w on w.id = e.session_id
              where w.import_run_id = $1
              order by s.set_number`,
            [runId],
          );
          return rows;
        });
        expect(sets).toEqual([
          { load_kg: null, assisted_load_kg: "20.41" },
          { load_kg: null, assisted_load_kg: "13.61" },
        ]);
      });
    } finally {
      await markAssisted(false);
    }
  });
});
