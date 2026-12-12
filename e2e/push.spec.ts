import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { Pool } from "pg";

import { register, signOut } from "./support/auth";
import { CLIENT_ADDRESS, forwardedFor } from "./support/client-address";
import { withPool } from "./support/cycle-journey";
import {
  fillAboutYou,
  fillEquipment,
  fillYourWeek,
  submitOnboarding,
} from "./support/onboarding";
import { E2E_DATABASE_URL, resetIdentity } from "./support/reset-database";
import { addVirtualAuthenticator } from "./support/virtual-authenticator";

/**
 * Turning notifications on, in a browser (PRODUCT_SPEC.md §27, "Turning
 * notifications on").
 *
 * What this journey proves is everything this side of a push service:
 * permission is asked for on a tap, the browser's subscription reaches the
 * database, consent is stored per topic, and both survive a reload. It does
 * NOT prove that a notification arrives on a phone — that is a real-device
 * check done by hand, and no browser automation can close it.
 *
 * `pushManager.subscribe` is stubbed, and this is the one thing done behind
 * the app's back. Chromium's real implementation registers with Google's push
 * service over the network, which a headless run has no business reaching and
 * CI is not allowed to; the stub returns the same shape the browser would and
 * leaves every other step real — the permission prompt, the served VAPID key,
 * the route, the row, the preference write.
 */

test.describe.configure({ mode: "serial", timeout: 120_000 });
test.use({
  timezoneId: "America/Chicago",
  extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.push),
  // Granted up front so `Notification.requestPermission()` resolves without a
  // prompt no automation can answer. The tap is still what triggers it.
  permissions: ["notifications"],
});

/**
 * The endpoint the stub hands out, which is what should land in the table.
 *
 * On Google's push service because the route stores nothing else, and never
 * sent to: this journey enables two topics and triggers neither — the fresh
 * cycle is nowhere near its end and the instance has no AI to finish a plan.
 */
const STUB_ENDPOINT = "https://fcm.googleapis.com/fcm/send/e2e-notifications";

/**
 * Where the stub remembers that this browser is subscribed.
 *
 * A real subscription belongs to the origin and outlives the document, and the
 * settings screen reads it back on every load to decide whether the master
 * switch is on. An init script, by contrast, is re-evaluated on every
 * navigation — so holding the flag in a closure would make the stubbed browser
 * forget its subscription on reload, which no real browser does.
 * `sessionStorage` survives a reload in the same tab and starts empty in the
 * fresh context each test gets.
 */
const SUBSCRIBED_FLAG = "cyclefit.e2e.push-subscribed";

/**
 * A subscription of the right shape, without a push service behind it.
 *
 * Installed on the prototype rather than on one registration object, because
 * the section reads `pushManager` off whichever registration
 * `getRegistration()` returns.
 */
async function stubPushService(page: Page): Promise<void> {
  await page.addInitScript(
    ([endpoint, flag]: [string, string]) => {
      const subscription = {
        endpoint,
        expirationTime: null,
        options: { userVisibleOnly: true, applicationServerKey: null },
        getKey: () => null,
        toJSON: () => ({
          endpoint,
          expirationTime: null,
          keys: {
            p256dh:
              "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM",
            auth: "tBHItJI5svbpez7KI4CCXg",
          },
        }),
        unsubscribe: () => {
          sessionStorage.removeItem(flag);
          return Promise.resolve(true);
        },
      };

      PushManager.prototype.subscribe = () => {
        sessionStorage.setItem(flag, "1");
        return Promise.resolve(subscription as unknown as PushSubscription);
      };
      PushManager.prototype.getSubscription = () =>
        Promise.resolve(
          sessionStorage.getItem(flag) === null
            ? null
            : (subscription as unknown as PushSubscription),
        );
    },
    [STUB_ENDPOINT, SUBSCRIBED_FLAG] as [string, string],
  );
}

/** The minimum onboarding that leaves a profile behind to open Settings on. */
async function onboard(page: Page): Promise<void> {
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
  await fillAboutYou(page);
  await fillYourWeek(page, { weekdays: [1, 3] });
  await fillEquipment(page);
  await submitOnboarding(page);
  await expect(page).toHaveURL(/\/plan\//, { timeout: 30_000 });
}

async function storedSubscriptions(): Promise<
  { endpoint: string; keys: { p256dh?: string } }[]
> {
  return withPool(async (pool) => {
    const { rows } = await pool.query<{
      endpoint: string;
      keys: { p256dh?: string };
    }>("select endpoint, keys from push_subscriptions");
    return rows;
  });
}

async function storedTopics(): Promise<
  { rest_complete: boolean; cycle_ending: boolean }[]
> {
  return withPool(async (pool) => {
    const { rows } = await pool.query<{
      rest_complete: boolean;
      cycle_ending: boolean;
    }>("select rest_complete, cycle_ending from notification_preferences");
    return rows;
  });
}

test.beforeEach(async () => {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
  try {
    await resetIdentity(pool);
  } finally {
    await pool.end();
  }
});

test.describe("web push", () => {
  test("a tap subscribes this browser, and the topics it chose survive a reload", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await stubPushService(page);
      await register(page, "Notifier");
      await onboard(page);

      // The subscription hangs off a registration, so the worker has to be
      // running before the switch can do anything.
      await page.goto("/today");
      await page.evaluate(() => navigator.serviceWorker.ready);

      await page.goto("/settings");
      await expect(page.getByTestId("notifications")).toBeVisible({ timeout: 20_000 });
      // A desktop browser can subscribe, so neither honest refusal is shown.
      await expect(page.getByTestId("push-unsupported")).toHaveCount(0);
      await expect(page.getByTestId("push-install-first")).toHaveCount(0);

      // --- nothing is on until somebody taps -----------------------------
      expect(await storedSubscriptions()).toEqual([]);
      const master = page.getByTestId("push-enable");
      await expect(master).toHaveAttribute("aria-checked", "false");

      await master.click();

      // --- the browser's endpoint reaches the database --------------------
      await expect(page.getByTestId("push-topic-rest_complete")).toBeVisible({
        timeout: 20_000,
      });
      await expect(master).toHaveAttribute("aria-checked", "true");

      const subscriptions = await storedSubscriptions();
      expect(subscriptions).toHaveLength(1);
      expect(subscriptions[0]?.endpoint).toBe(STUB_ENDPOINT);
      // The encryption keys came with it; a row without them could never be
      // sent to.
      expect(typeof subscriptions[0]?.keys.p256dh).toBe("string");

      // One topic on, and one only: consent is per topic.
      await expect(page.getByTestId("push-topic-rest_complete")).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await expect(page.getByTestId("push-topic-cycle_ending")).toHaveAttribute(
        "aria-checked",
        "false",
      );

      // --- a second topic, chosen deliberately ---------------------------
      await page.getByTestId("push-topic-cycle_ending").click();
      await expect(page.getByTestId("push-topic-cycle_ending")).toHaveAttribute(
        "aria-checked",
        "true",
      );

      await expect
        .poll(async () => (await storedTopics())[0]?.cycle_ending, { timeout: 10_000 })
        .toBe(true);

      // --- and it is still what the screen says after a reload ------------
      await page.reload();
      await expect(page.getByTestId("push-enable")).toHaveAttribute(
        "aria-checked",
        "true",
        { timeout: 20_000 },
      );
      await expect(page.getByTestId("push-topic-cycle_ending")).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await expect(page.getByTestId("push-topic-rest_complete")).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await expect(page.getByTestId("push-topic-ai_plan_ready")).toHaveAttribute(
        "aria-checked",
        "false",
      );

      expect(await storedTopics()).toEqual([
        { rest_complete: true, cycle_ending: true },
      ]);
      // Still one row: the reload re-read the subscription it already had
      // rather than storing a second one for the same browser.
      expect(await storedSubscriptions()).toHaveLength(1);
    } finally {
      await authenticator.dispose();
    }
  });

  test("turning it off forgets this browser and clears every topic", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await stubPushService(page);
      await register(page, "Silencer");
      await onboard(page);

      await page.goto("/today");
      await page.evaluate(() => navigator.serviceWorker.ready);

      await page.goto("/settings");
      const master = page.getByTestId("push-enable");
      await expect(master).toBeVisible({ timeout: 20_000 });

      await master.click();
      await expect(master).toHaveAttribute("aria-checked", "true", { timeout: 20_000 });
      expect(await storedSubscriptions()).toHaveLength(1);

      await master.click();

      await expect(master).toHaveAttribute("aria-checked", "false", {
        timeout: 20_000,
      });
      await expect(page.getByTestId("push-topic-rest_complete")).toHaveCount(0);

      // Off means off everywhere: the endpoint goes, so a topic re-enabled on
      // another device cannot reach this browser.
      await expect
        .poll(async () => (await storedSubscriptions()).length, { timeout: 10_000 })
        .toBe(0);
      expect(await storedTopics()).toEqual([
        { rest_complete: false, cycle_ending: false },
      ]);
    } finally {
      await authenticator.dispose();
    }
  });

  test("signing out forgets this browser and keeps the account's topics", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await stubPushService(page);
      await register(page, "Handover");
      await onboard(page);

      await page.goto("/today");
      await page.evaluate(() => navigator.serviceWorker.ready);

      await page.goto("/settings");
      const master = page.getByTestId("push-enable");
      await expect(master).toBeVisible({ timeout: 20_000 });
      await master.click();
      await expect(master).toHaveAttribute("aria-checked", "true", { timeout: 20_000 });
      await expect(page.getByTestId("push-topic-rest_complete")).toHaveAttribute(
        "aria-checked",
        "true",
      );
      expect((await storedSubscriptions()).map((row) => row.endpoint)).toEqual([
        STUB_ENDPOINT,
      ]);

      // The phone changes hands: the sign-out takes this browser's endpoint
      // with it, so whoever signs in next gets none of this account's
      // notifications.
      await signOut(page);

      expect(await storedSubscriptions()).toEqual([]);
      // The browser let go of it too, once the sign-out was confirmed.
      expect(
        await page.evaluate((flag) => sessionStorage.getItem(flag), SUBSCRIBED_FLAG),
      ).toBeNull();
      // The account's choices are its own and outlive this device: signing back
      // in anywhere and turning notifications on picks them up again.
      expect(await storedTopics()).toEqual([
        { rest_complete: true, cycle_ending: false },
      ]);
    } finally {
      await authenticator.dispose();
    }
  });
});
