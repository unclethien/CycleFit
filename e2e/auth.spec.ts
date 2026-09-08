import { expect, test } from "@playwright/test";

import { CLIENT_ADDRESS, forwardedFor } from "./support/client-address";
import { addVirtualAuthenticator } from "./support/virtual-authenticator";

/**
 * Phase 1 journeys: first-user setup and passkey auth
 * (Phase 1 step 9; PRODUCT_SPEC.md §27 journey list).
 *
 * Serial, and order-dependent: the first test consumes the instance's
 * first-user bootstrap, and the invite-only tests below only mean anything
 * once a user exists.
 *
 * The first test is one long journey rather than several small ones because
 * Playwright gives each test a fresh browser context — a session established
 * in one test is deliberately not visible in the next, so a journey that spans
 * "stay signed in" has to live in a single test.
 */
test.describe.configure({ mode: "serial" });
test.use({ extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.auth) });

test.describe("passkey authentication", () => {
  test("first visitor registers, stays signed in, manages passkeys, and signs out", async ({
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

      await page.getByTestId("display-name-input").fill("Dogfood User");
      await page.getByTestId("register-button").click();

      // Registration lands on /today, which sends a user who has not onboarded
      // on to the setup form. This file is about the passkey ceremony, so it
      // only checks that the session took.
      await expect(page).toHaveURL(/\/(today|onboarding)/, { timeout: 20_000 });

      // --- session survives a reload, and security settings ---------------
      await page.goto("/settings/security");
      await expect(page.getByRole("heading", { name: "Security" })).toBeVisible();
      await page.reload();
      await expect(page.getByRole("heading", { name: "Security" })).toBeVisible();

      // Registration created exactly one passkey.
      await expect(page.getByTestId("passkey-row")).toHaveCount(1);

      // The first user is the administrator, so invites are available.
      await page.getByTestId("create-invite-button").click();
      const fresh = page.getByTestId("fresh-invite");
      await expect(fresh).toBeVisible();
      await expect(fresh).toContainText("/register?invite=");

      // The licence sheet reads NOTICE.md from disk, so its row appearing here
      // proves the file made it into the server the tests run against.
      await page.goto("/settings");
      await page.getByTestId("licence-row").click();
      await expect(page.getByTestId("licence-text")).toContainText("openGym");
      await page.getByTestId("close-licence").click();

      // --- sign out --------------------------------------------------------
      await page.goto("/settings/security");
      await page.getByRole("button", { name: "Sign out" }).click();
      await expect(page).toHaveURL(/\/login/);

      // The root now routes to login rather than register: a user exists.
      await page.goto("/");
      await expect(page).toHaveURL(/\/login/);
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

    // Without a token the form cannot be submitted at all.
    await page.getByTestId("display-name-input").fill("Uninvited Person");
    await expect(page.getByTestId("register-button")).toBeDisabled();
  });

  test("a bogus invite token is rejected by the server", async ({ page }) => {
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await page.goto("/register?invite=not-a-real-token");

      await page.getByTestId("display-name-input").fill("Uninvited Person");
      await page.getByTestId("register-button").click();

      await expect(page.getByTestId("auth-error")).toContainText(
        /invalid, used, or expired/i,
      );
      await expect(page).toHaveURL(/\/register/);
    } finally {
      await authenticator.dispose();
    }
  });

  test("an unknown passkey cannot sign in", async ({ page }) => {
    // A virtual authenticator with no registered credential for this instance:
    // the ceremony must fail rather than authenticate anyone.
    const authenticator = await addVirtualAuthenticator(page);

    try {
      await page.goto("/login");
      await page.getByTestId("signin-button").click();

      await expect(page.getByTestId("auth-error")).toBeVisible();
      await expect(page).toHaveURL(/\/login/);
    } finally {
      await authenticator.dispose();
    }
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

  test("oversized request bodies are rejected", async ({ request }) => {
    const response = await request.post("/api/auth/webauthn/options", {
      headers: { "content-type": "application/json" },
      data: { kind: "registration", displayName: "x".repeat(200_000) },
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
