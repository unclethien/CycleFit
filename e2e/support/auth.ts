import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";

/**
 * Creating an account and signing into it, the way a person does.
 *
 * Every account is made with a username and a password; a passkey is added
 * afterwards from Settings, and only auth.spec.ts is about that ceremony. The
 * other journeys need a signed-in user and nothing more, so they share these
 * helpers rather than each carrying a copy of the form.
 *
 * Registration now lands on the install walkthrough, so `register` walks
 * through it: a journey that skipped it by navigating directly would stop
 * proving that the screen a new user actually meets lets them past.
 */

/** Long enough for the shared rule, and never equal to a username derived below. */
export const TEST_PASSWORD = "cyclefit-test-passphrase";

export type NewAccount = {
  username: string;
  displayName: string;
  password?: string;
  /** The token from an invite link, when the instance is past its first user. */
  invite?: string;
};

/**
 * A username for a journey that only cares about having a user.
 *
 * Derived from the display name so a failure screenshot shows a name that
 * matches the person the journey is about, and kept inside the stored rule:
 * lower-case `[a-z0-9._-]`, three characters or more.
 */
export function usernameFor(displayName: string): string {
  const slug = displayName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);

  return slug.length >= 3 ? slug : `user-${slug}`;
}

/** Fills the registration form and submits it, without waiting for where it lands. */
export async function registerWithPassword(
  page: Page,
  account: NewAccount,
): Promise<void> {
  await page.goto(
    account.invite === undefined
      ? "/register"
      : `/register?invite=${encodeURIComponent(account.invite)}`,
  );

  await page.getByTestId("username-input").fill(account.username);
  await page.getByTestId("display-name-input").fill(account.displayName);
  await page.getByTestId("password-input").fill(account.password ?? TEST_PASSWORD);
  await page.getByTestId("register-button").click();
}

/** Reads the install walkthrough and continues into the app. */
export async function continueThroughInstall(page: Page): Promise<void> {
  await expect(page).toHaveURL(/\/install/, { timeout: 20_000 });
  await page.getByTestId("install-continue").click();
}

/**
 * A registered, signed-in user, standing wherever the app puts a new account —
 * `/today`, or `/onboarding` if it has nothing to show yet.
 */
export async function register(
  page: Page,
  displayName: string,
  options: { password?: string; invite?: string } = {},
): Promise<void> {
  await registerWithPassword(page, {
    username: usernameFor(displayName),
    displayName,
    ...options,
  });

  await continueThroughInstall(page);
}

/** Signs an existing account in with its password. */
export async function signInWithPassword(
  page: Page,
  credentials: { username: string; password?: string },
): Promise<void> {
  await page.goto("/login");
  await page.getByTestId("username-input").fill(credentials.username);
  await page.getByTestId("password-input").fill(credentials.password ?? TEST_PASSWORD);
  await page.getByTestId("signin-button").click();

  await expect(page).not.toHaveURL(/\/login/, { timeout: 20_000 });
}

/** Signs out from Settings, leaving the browser on the login screen. */
export async function signOut(page: Page): Promise<void> {
  await page.goto("/settings/security");
  await page.getByTestId("sign-out").click();
  await page.getByTestId("sign-out-sheet-confirm").click();
  await expect(page).toHaveURL(/\/login/, { timeout: 20_000 });
}
