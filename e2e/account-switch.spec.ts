import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { Pool } from "pg";

import {
  register,
  signInWithPassword,
  signOut,
  TEST_PASSWORD,
  usernameFor,
} from "./support/auth";
import { CLIENT_ADDRESS, forwardedFor } from "./support/client-address";
import {
  fillAboutYou,
  fillEquipment,
  fillYourWeek,
  submitOnboarding,
} from "./support/onboarding";
import { E2E_DATABASE_URL, resetIdentity } from "./support/reset-database";

/**
 * Two people, one browser, one tab: Ann signs out and Bob signs straight in on
 * the login screen her sign-out left.
 *
 * Every step after the journey starts is something a person does — a tap, a
 * typed password — and never `page.goto`: the point is what the app itself
 * shows on the way from one account to the other, and a test that loaded a
 * fresh page between them would hand it a clean slate the app is supposed to
 * produce. Sign-out and sign-in each end in a document replacement of the
 * app's own, which is what is being proved to happen.
 *
 * What Bob must never see: Ann's name, her goal, her plan, or a form seeded
 * with her answers. What Ann must keep: her device queue database, which stays
 * on the device for her to sign back in to.
 *
 * Each test registers its own users: identity is reset before each, and
 * registration is invite-only after the first account, so the invite is minted
 * from Ann's settings the way an administrator would. Not serial mode — the
 * journeys are independent.
 */

test.describe.configure({ timeout: 180_000 });

test.use({
  timezoneId: "America/Chicago",
  // Its own rate-limiter bucket (see e2e/support/client-address.ts).
  extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.accountSwitch),
});

const ANN = { displayName: "Ann Archer", goal: "Ann wants a 200 kg deadlift" };
const BOB = { displayName: "Bob Baker" };

test.beforeEach(async () => {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
  try {
    await resetIdentity(pool);
  } finally {
    await pool.end();
  }
});

/** Mints an invite from Settings, as the administrator Ann is. */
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

/** Ann, onboarded with a goal only she has, and her plan activated. */
async function onboardAnn(page: Page): Promise<void> {
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
  await fillAboutYou(page, { goal: ANN.goal });
  const today = await page.evaluate(() => new Date().getDay());
  await fillYourWeek(page, { weekdays: new Set([1, 3, 5, today]), minutes: "60" });
  await fillEquipment(page);
  await submitOnboarding(page);
  await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 30_000 });
  await page.getByTestId("activate-cycle").click();
  await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });
}

/** The IndexedDB databases this origin holds. */
async function offlineDatabases(page: Page): Promise<string[]> {
  return page.evaluate(async () =>
    (await indexedDB.databases())
      .map((database) => database.name ?? "")
      .filter((name) => name.startsWith("cyclefit-offline")),
  );
}

/** Nothing of Ann's in the page's text or in any field's value. */
async function expectNothingOfAnn(page: Page): Promise<void> {
  await expect(page.getByText(ANN.displayName)).toHaveCount(0);
  await expect(page.getByText(ANN.goal)).toHaveCount(0);
  const values = await page
    .locator("input, textarea")
    .evaluateAll((fields) => fields.map((field) => (field as HTMLInputElement).value));
  expect(values.filter((value) => value.includes(ANN.goal))).toEqual([]);
}

test("Bob signs in where Ann signed out, and sees nothing of hers", async ({
  page,
}) => {
  // --- setup: both accounts exist, Ann is signed in with her data warm -----
  await register(page, ANN.displayName);
  const invite = await mintInvite(page);
  await signOut(page);
  await register(page, BOB.displayName, { invite });
  await signOut(page);

  await signInWithPassword(page, { username: usernameFor(ANN.displayName) });
  await onboardAnn(page);
  await expect(page.getByTestId("today-greeting")).toContainText(ANN.displayName);
  // Her own queue, named by her owner id, not just "some queue that exists":
  // Bob registered in this browser too, so his is already here as well.
  const annsId = (await page.context().cookies()).find(
    (cookie) => cookie.name === "cyclefit_user",
  )?.value;
  expect(annsId).toBeTruthy();
  const annsDatabase = `cyclefit-offline-${decodeURIComponent(annsId!)}`;
  expect(await offlineDatabases(page)).toContain(annsDatabase);

  // --- the journey: taps and typing only from here -------------------------
  await page.getByTestId("settings-link").click();
  await expect(page.getByTestId("preferences-goal")).toHaveValue(ANN.goal, {
    timeout: 20_000,
  });
  await page.getByTestId("sign-out").click();
  await page.getByTestId("sign-out-sheet-confirm").click();

  await expect(page).toHaveURL(/\/login/, { timeout: 20_000 });
  await expectNothingOfAnn(page);

  await page.getByTestId("username-input").fill(usernameFor(BOB.displayName));
  await page.getByTestId("password-input").fill(TEST_PASSWORD);
  await page.getByTestId("signin-button").click();

  // Bob has no profile, so the app sends him to make one — with none of Ann's
  // answers in it — rather than greeting him with her plan.
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
  await expect(page.getByTestId("onboarding-form")).toBeVisible();
  await expectNothingOfAnn(page);

  // Ann's device queue is still here for her.
  expect(await offlineDatabases(page)).toContain(annsDatabase);

  // And Bob's own profile starts from his own answers.
  await fillAboutYou(page, { goal: "Bob wants to run a 5k" });
  await expectNothingOfAnn(page);
});

test("one account's half-finished onboarding draft is not shown to the next account", async ({
  page,
}) => {
  await register(page, ANN.displayName);
  const invite = await mintInvite(page);
  await signOut(page);
  await register(page, BOB.displayName, { invite });
  await signOut(page);

  // Ann signs in, starts onboarding, and refreshes to confirm her own draft restores.
  await signInWithPassword(page, { username: usernameFor(ANN.displayName) });
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
  await fillAboutYou(page, { goal: ANN.goal });
  await expect(page.getByTestId("onboarding-step")).toContainText("Step 2 of 4");

  await page.reload();
  await expect(page.getByTestId("onboarding-step")).toContainText("Step 2 of 4");
  await page.getByTestId("onboarding-back").click();
  await expect(page.getByTestId("goal-input")).toHaveValue(ANN.goal);
  // She leaves it a step in, so Bob opening on Step 1 shows her step was not kept.
  await page.getByTestId("onboarding-next").click();
  await expect(page.getByTestId("onboarding-step")).toContainText("Step 2 of 4");

  // Ann never signs out: her session simply ends, the way an expired cookie
  // does, and the tab keeps its session storage. Bob signs in on the same tab.
  await page.context().clearCookies();
  await signInWithPassword(page, { username: usernameFor(BOB.displayName) });

  await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
  await expect(page.getByTestId("onboarding-step")).toContainText("Step 1 of 4");
  await expect(page.getByTestId("goal-input")).toHaveValue("");
  await expectNothingOfAnn(page);
});
