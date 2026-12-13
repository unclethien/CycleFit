import { expect, test } from "@playwright/test";
import { Pool } from "pg";

import {
  registerWithPassword,
  signInWithPassword,
  signOut,
  TEST_PASSWORD,
} from "./support/auth";
import { CLIENT_ADDRESS, forwardedFor } from "./support/client-address";
import {
  fillAboutYou,
  fillEquipment,
  fillYourWeek,
  submitOnboarding,
} from "./support/onboarding";
import { E2E_DATABASE_URL, resetIdentity } from "./support/reset-database";
import { addVirtualAuthenticator } from "./support/virtual-authenticator";

/**
 * First-user setup, password sign-in and passkeys
 * (PRODUCT_SPEC.md §27 journey list).
 *
 * Serial, and order-dependent: the first test consumes the instance's
 * first-user bootstrap and leaves the invite the second one needs, and the
 * invite-only tests below only mean anything once a user exists.
 *
 * The first test is one long journey rather than several small ones because
 * Playwright gives each test a fresh browser context — a session established
 * in one test is deliberately not visible in the next, so a journey that spans
 * "stay signed in" has to live in a single test.
 */
test.describe.configure({ mode: "serial" });
test.use({ extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.auth) });

/**
 * The first test needs an instance nobody has registered on yet. Global setup
 * is not enough: spec files share one worker, and any file that runs earlier
 * leaves its own users behind.
 */
test.beforeAll(async () => {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
  try {
    await resetIdentity(pool);
  } finally {
    await pool.end();
  }
});

const FIRST_USER = { username: "dogfood", displayName: "Dogfood User" };

/** Minted by the first test from Settings, spent by the invite-only test below. */
let inviteToken: string | null = null;

test.describe("password and passkey authentication", () => {
  test("first visitor registers with a password, reads the install steps, adds a passkey, and signs in both ways", async ({
    page,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      // --- register -------------------------------------------------------
      // A fresh instance sends its first visitor straight to registration.
      await page.goto("/");
      await expect(page).toHaveURL(/\/register/);
      await expect(
        page.getByRole("heading", { name: "Set up CycleFit" }),
      ).toBeVisible();

      // No invite field during bootstrap — the first user needs no invite.
      await expect(page.getByTestId("invite-input")).toHaveCount(0);

      await registerWithPassword(page, FIRST_USER);

      // --- install walkthrough --------------------------------------------
      // The account is made, and the first thing it meets is how to install.
      await expect(page).toHaveURL(/\/install/, { timeout: 20_000 });
      await expect(
        page.getByRole("heading", { name: "Install CycleFit" }),
      ).toBeVisible();

      await page.getByTestId("install-continue").click();
      await expect(page).toHaveURL(/\/(today|onboarding)/, { timeout: 20_000 });

      // --- session survives a reload, and security settings ---------------
      await page.goto("/settings/security");
      await expect(
        page.getByRole("heading", { name: "Sign-in and security" }),
      ).toBeVisible();
      await page.reload();
      await expect(
        page.getByRole("heading", { name: "Sign-in and security" }),
      ).toBeVisible();

      await expect(page.getByTestId("username-row")).toContainText(FIRST_USER.username);
      await expect(page.getByTestId("password-row")).toContainText("Set");

      // --- add a passkey ---------------------------------------------------
      // Registration no longer performs a WebAuthn ceremony, so the account
      // starts with none and this is where the virtual authenticator earns its
      // place: the add-passkey path runs the same ceremony code the old
      // registration did.
      await expect(page.getByTestId("passkey-row")).toHaveCount(0);
      await page.getByTestId("add-passkey-button").click();
      await expect(page.getByTestId("passkey-row")).toHaveCount(1, {
        timeout: 20_000,
      });

      // --- invites ---------------------------------------------------------
      // The first user is the administrator, so invites are available.
      await page.getByTestId("create-invite-button").click();
      const fresh = page.getByTestId("fresh-invite");
      await expect(fresh).toBeVisible();
      await expect(fresh).toContainText("/register?invite=");

      const inviteUrl = await fresh.locator("code").innerText();
      inviteToken = inviteUrl.split("invite=")[1]?.trim() ?? null;
      expect(inviteToken).not.toBeNull();

      // The licence sheet reads NOTICE.md from disk, so its row appearing here
      // proves the file made it into the server the tests run against.
      await page.goto("/settings");
      await page.getByTestId("licence-row").click();
      await expect(page.getByTestId("licence-text")).toContainText("openGym");
      await page.getByTestId("close-licence").click();

      // --- sign out, then in with the password -----------------------------
      await signOut(page);

      // The root now routes to login rather than register: a user exists.
      await page.goto("/");
      await expect(page).toHaveURL(/\/login/);

      await signInWithPassword(page, { username: FIRST_USER.username });
      await expect(page).toHaveURL(/\/(today|onboarding)/, { timeout: 20_000 });

      // --- and once more with the passkey ----------------------------------
      await signOut(page);
      await page.goto("/login");
      await page.getByTestId("passkey-signin-button").click();
      await expect(page).toHaveURL(/\/(today|onboarding)/, { timeout: 20_000 });

      // --- remove the only passkey -----------------------------------------
      // Allowed because the account has a password: the last-method guard
      // refuses only when the passkey is the sole way in.
      await page.goto("/settings/security");
      await page.getByTestId("passkey-row").click();
      await page.getByTestId("remove-passkey").click();
      await page.getByTestId("confirm-remove-passkey").click();

      await expect(page.getByTestId("passkey-row")).toHaveCount(0, {
        timeout: 20_000,
      });
      await expect(page.getByTestId("security-error")).toHaveCount(0);

      await signOut(page);
    } finally {
      await authenticator.dispose();
    }
  });

  test("registration is invite-only once the first user exists", async ({ page }) => {
    await page.goto("/register");

    await expect(
      page.getByRole("heading", { name: "Create your account" }),
    ).toBeVisible();
    await expect(page.getByTestId("invite-input")).toBeVisible();

    // An empty invite field is refused by the server, which is the only thing
    // that can decide it.
    await registerWithPassword(page, {
      username: "uninvited",
      displayName: "Uninvited Person",
    });
    await expect(page.getByTestId("auth-error")).toBeVisible();
    await expect(page).toHaveURL(/\/register/);

    // So is a token nobody issued.
    await registerWithPassword(page, {
      username: "uninvited",
      displayName: "Uninvited Person",
      invite: "not-a-real-token",
    });
    await expect(page.getByTestId("auth-error")).toContainText(
      /invalid, used, or expired/i,
    );
    await expect(page).toHaveURL(/\/register/);

    // The invite the first user minted does work, and lands on the same
    // install walkthrough.
    expect(inviteToken).not.toBeNull();
    await registerWithPassword(page, {
      username: "invited",
      displayName: "Invited Person",
      ...(inviteToken === null ? {} : { invite: inviteToken }),
    });
    await expect(page).toHaveURL(/\/install/, { timeout: 20_000 });
  });

  test("signing in reaches Today by name, and signing out leaves before the next account", async ({
    page,
  }) => {
    // Sign-in and sign-out each end in the app replacing the document itself;
    // the screens between them are in-app navigations. The account a screen
    // shows has to follow the session across both.
    await signInWithPassword(page, { username: FIRST_USER.username });

    // Today saw the session: it sends an account with no profile on to make one.
    await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
    await expect(page.getByTestId("onboarding-form")).toBeVisible();

    await fillAboutYou(page);
    const today = await page.evaluate(() => new Date().getDay());
    await fillYourWeek(page, { weekdays: new Set([1, 3, 5, today]), minutes: "90" });
    await fillEquipment(page);
    await submitOnboarding(page);
    await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/, { timeout: 30_000 });

    await page.getByTestId("activate-cycle").click();
    await expect(page).toHaveURL(/\/today/, { timeout: 20_000 });
    await expect(page.getByTestId("today-greeting")).toContainText(
      FIRST_USER.displayName,
    );

    // --- sign out from Settings, reached from Today ------------------------
    await page.getByTestId("settings-link").click();
    await page.getByTestId("sign-out").click();
    await page.getByTestId("sign-out-sheet-confirm").click();
    await expect(page).toHaveURL(/\/login/, { timeout: 20_000 });

    // --- and straight back in as the invited account -----------------------
    // The form on the screen sign-out left, not a fresh page. The invited
    // account has no profile, so a Today that still believed the first user
    // was signed in would greet them instead of sending this one to onboard.
    await page.getByTestId("username-input").fill("invited");
    await page.getByTestId("password-input").fill(TEST_PASSWORD);
    await page.getByTestId("signin-button").click();

    await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
    await expect(page.getByTestId("onboarding-form")).toBeVisible();
    await expect(page.getByText(FIRST_USER.displayName)).toHaveCount(0);
  });

  test("a wrong password is refused without saying which half was wrong", async ({
    page,
  }) => {
    await page.goto("/login");
    await page.getByTestId("username-input").fill(FIRST_USER.username);
    await page.getByTestId("password-input").fill(`${TEST_PASSWORD}-wrong`);
    await page.getByTestId("signin-button").click();

    await expect(page.getByTestId("auth-error")).toContainText("Sign-in failed.");
    await expect(page).toHaveURL(/\/login/);
  });

  test("an unknown passkey cannot sign in", async ({ page }) => {
    // A virtual authenticator with no registered credential for this instance:
    // the ceremony must fail rather than authenticate anyone.
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await page.goto("/login");
      await page.getByTestId("passkey-signin-button").click();

      await expect(page.getByTestId("auth-error")).toBeVisible();
      await expect(page).toHaveURL(/\/login/);
    } finally {
      await authenticator.dispose();
    }
  });

  test("empty sign-in fields report errors at each field and focus the first", async ({
    page,
  }) => {
    await page.goto("/login");
    await page.getByTestId("signin-button").click();

    const username = page.getByTestId("username-input");
    const password = page.getByTestId("password-input");
    await expect(page.getByTestId("username-error")).toBeVisible();
    await expect(page.getByTestId("password-error")).toBeVisible();
    await expect(username).toHaveAttribute("aria-invalid", "true");
    await expect(password).toHaveAttribute("aria-invalid", "true");
    await expect(username).toBeFocused();
    await expect(page.getByTestId("auth-error")).toHaveCount(0);

    await username.fill(FIRST_USER.username);
    await page.getByTestId("signin-button").click();
    await expect(page.getByTestId("username-error")).toHaveCount(0);
    await expect(page.getByTestId("password-error")).toBeVisible();
    await expect(password).toBeFocused();
  });

  test("invalid registration fields report all errors at once and focus the first", async ({
    page,
  }) => {
    await page.goto("/register");
    await expect(page.getByTestId("register-button")).toBeEnabled({
      timeout: 20_000,
    });
    await page.getByTestId("register-button").click();

    await expect(page.getByTestId("username-error")).toBeVisible();
    await expect(page.getByTestId("display-name-error")).toBeVisible();
    await expect(page.getByTestId("password-error")).toBeVisible();
    await expect(page.getByTestId("username-input")).toBeFocused();
    await expect(page.getByTestId("auth-error")).toHaveCount(0);
  });
});

test.describe("api surface", () => {
  test("health reports ok", async ({ request }) => {
    const response = await request.get("/api/health");

    expect(response.status()).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
  });

  test("settings endpoints reject anonymous callers with 401, not a redirect", async ({
    request,
  }) => {
    // OFFLINE_SYNC.md's drain logic distinguishes "needs reauth" from "network
    // failed" by status code, so an HTML redirect here would break it.
    const response = await request.get("/api/settings/passkeys");

    expect(response.status()).toBe(401);
    expect(await response.json()).toMatchObject({
      error: { code: "unauthorized" },
    });
  });

  test("adding a passkey requires a session", async ({ request }) => {
    // Accounts are created with a password; the registration ceremony only
    // adds a passkey to an account that already exists.
    const response = await request.post("/api/auth/webauthn/options", {
      headers: { "content-type": "application/json" },
      data: { kind: "registration" },
    });

    expect(response.status()).toBe(401);
    expect(await response.json()).toMatchObject({
      error: { code: "unauthorized" },
    });
  });

  test("oversized request bodies are rejected", async ({ request }) => {
    const response = await request.post("/api/auth/password/login", {
      headers: { "content-type": "application/json" },
      data: { username: "someone", password: "x".repeat(200_000) },
    });

    expect(response.status()).toBe(413);
  });

  test("malformed bodies are rejected with a validation error", async ({ request }) => {
    const response = await request.post("/api/auth/webauthn/options", {
      headers: { "content-type": "application/json" },
      data: { kind: "not-a-real-ceremony" },
    });

    expect(response.status()).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "bad_request" } });
  });
});
