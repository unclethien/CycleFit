import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { Pool } from "pg";

import { register } from "./support/auth";
import { CLIENT_ADDRESS, forwardedFor } from "./support/client-address";
import { E2E_DATABASE_URL, resetIdentity } from "./support/reset-database";

/**
 * The security headers, and proof that the policy they carry does not break
 * the app.
 *
 * The content policy is static: the offline shells are prerendered and cached
 * by the service worker, so there is no per-request nonce to put in it. That
 * makes the risk a policy that is too tight for something the app really
 * loads, which would show up on the installed phone as a blank screen. So the
 * second half of this file walks the signed-in app and fails on any violation
 * the browser reports.
 */

test.describe.configure({ mode: "serial" });
test.use({ extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.securityHeaders) });

test.beforeAll(async () => {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
  try {
    await resetIdentity(pool);
  } finally {
    await pool.end();
  }
});

const REQUIRED_DIRECTIVES = [
  "default-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "frame-src 'none'",
  "worker-src 'self'",
  "manifest-src 'self'",
];

/** Collects what the browser reports, so a journey can assert on none of it. */
function watchForViolations(page: Page): string[] {
  const found: string[] = [];

  page.on("console", (message) => {
    const text = message.text();
    if (
      message.type() === "error" &&
      (/Content Security Policy/i.test(text) || /^Refused to /i.test(text))
    ) {
      found.push(text);
    }
    if (text.startsWith("csp-violation ")) found.push(text);
  });
  page.on("pageerror", (error) => {
    if (/Content Security Policy|unsafe-eval/i.test(error.message)) {
      found.push(error.message);
    }
  });

  return found;
}

async function reportViolations(page: Page): Promise<void> {
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => {
      console.error(
        `csp-violation ${event.violatedDirective} ${event.blockedURI} ${event.sourceFile}`,
      );
    });
  });
}

test.describe("security headers", () => {
  test("every kind of response carries them", async ({ request }) => {
    for (const path of [
      "/login",
      "/today",
      "/~offline",
      "/api/health",
      "/manifest.webmanifest",
    ]) {
      const response = await request.get(path);
      const headers = response.headers();

      expect(response.status(), path).toBeLessThan(500);
      expect(headers["x-content-type-options"], path).toBe("nosniff");
      expect(headers["x-frame-options"], path).toBe("DENY");
      expect(headers["referrer-policy"], path).toBe("same-origin");
      expect(headers["permissions-policy"], path).toContain("camera=()");
      expect(headers["strict-transport-security"], path).toMatch(/max-age=\d+/);
      // An unconfigured host must not be pinned to HTTPS for its subdomains.
      expect(headers["strict-transport-security"], path).not.toContain(
        "includeSubDomains",
      );

      const csp = headers["content-security-policy"] ?? "";
      for (const directive of REQUIRED_DIRECTIVES) {
        expect(csp, `${path}: ${directive}`).toContain(directive);
      }
      expect(csp, path).not.toContain("unsafe-eval");
    }
  });

  test("the policy names no origin other than the app's own", async ({ request }) => {
    const csp =
      (await request.get("/login")).headers()["content-security-policy"] ?? "";

    expect(csp).not.toMatch(/https?:\/\//);
    expect(csp).not.toContain("*");
  });
});

test.describe("the app under the policy", () => {
  test("loads every main screen without a policy violation", async ({ page }) => {
    await reportViolations(page);
    const violations = watchForViolations(page);

    await page.goto("/login");
    await expect(page.getByTestId("signin-button")).toBeVisible();

    await register(page, "Header Walker");
    await expect(page).toHaveURL(/\/(today|onboarding)/, { timeout: 20_000 });

    for (const path of [
      "/today",
      "/workout",
      "/plan",
      "/library",
      "/stats",
      "/history",
      "/coach",
      "/inspiration",
      "/settings",
      "/settings/security",
      "/install",
    ]) {
      await page.goto(path);
      await page.waitForLoadState("load");
      // Late scripts, fonts and the worker registration land after load.
      await page.waitForTimeout(400);
    }

    // An exercise detail page, which loads media and the body map.
    await page.goto("/library");
    const first = page
      .locator('a[href^="/library/"]:not([href="/library/new"])')
      .first();
    await expect(first).toBeVisible({ timeout: 20_000 });
    await first.click();
    await expect(page).toHaveURL(/\/library\/[^/]+$/);
    await page.waitForTimeout(400);

    // The worker registers under `worker-src 'self'`.
    const controlled = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      return registration.active !== null;
    });
    expect(controlled).toBe(true);

    expect(violations).toEqual([]);
  });

  test("a write from another site is refused, one from the app is not", async ({
    page,
  }) => {
    await page.goto("/login");
    const body = JSON.stringify({ displayName: "Header Walker" });

    const foreignOrigin = await page.request.put("/api/onboarding", {
      data: body,
      headers: {
        "content-type": "application/json",
        origin: "https://evil.example.net",
      },
    });
    expect(foreignOrigin.status()).toBe(403);

    const crossSite = await page.request.put("/api/onboarding", {
      data: body,
      headers: { "content-type": "application/json", "sec-fetch-site": "cross-site" },
    });
    expect(crossSite.status()).toBe(403);

    const formPost = await page.request.put("/api/onboarding", {
      data: "displayName=x",
      headers: { "content-type": "application/x-www-form-urlencoded" },
    });
    expect(formPost.status()).toBe(415);

    const plainPost = await page.request.put("/api/onboarding", {
      data: body,
      headers: { "content-type": "text/plain" },
    });
    expect(plainPost.status()).toBe(415);

    // The app's own write gets past the edge checks; with no session, what
    // answers is the auth guard.
    const sameOrigin = await page.request.put("/api/onboarding", {
      data: body,
      headers: {
        "content-type": "application/json",
        origin: new URL(page.url()).origin,
        "sec-fetch-site": "same-origin",
      },
    });
    expect([400, 401]).toContain(sameOrigin.status());
  });
});
