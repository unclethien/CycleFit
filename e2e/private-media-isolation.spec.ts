import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { Pool } from "pg";

import { register, signInWithPassword, signOut, usernameFor } from "./support/auth";
import { CLIENT_ADDRESS, forwardedFor } from "./support/client-address";
import { E2E_DATABASE_URL, resetIdentity } from "./support/reset-database";

/**
 * One person's upload, one browser, two accounts.
 *
 * The service worker never stores a private upload, but it is not the only
 * cache on the device. The browser's own HTTP cache sits underneath it — the
 * worker's network fetch goes through it just as the page's does — and it is
 * keyed by URL, not by account. An upload answered with any freshness at all
 * would be handed to the next person who asked for that URL on this browser,
 * and the media route's ownership check would never run. So what is proved
 * here is what reaches the second account: the route's refusal, never the
 * first account's bytes — with the worker controlling the page, and with no
 * worker at all, where the page talks to the HTTP cache directly.
 *
 * The upload is a real one, through the inbox on the instance with no model:
 * the file is stored and the review screen shows it, and nothing needs
 * analysing it. That is also what makes the URL under test the one the
 * upgraded screen actually requests.
 *
 * Serial, and order-dependent: the first test creates both accounts and the
 * upload the later ones sign back in to. Registration is invite-only after the
 * first account, so identity is reset once, before all of them.
 */

test.describe.configure({ mode: "serial", timeout: 180_000 });
test.use({
  timezoneId: "America/Chicago",
  // Its own rate-limiter bucket (see e2e/support/client-address.ts).
  extraHTTPHeaders: forwardedFor(CLIENT_ADDRESS.privateMedia),
});

const ANN = "Ann Uploader";
const BOB = "Bob Borrower";

/**
 * The media volume both e2e servers serve, restated from `MEDIA_STORAGE_PATH`
 * in playwright.config.ts. The public files this spec needs are written
 * straight into it: the exercise catalog the suite seeds carries no media, and
 * the route serves a public path by the file alone.
 */
const MEDIA_ROOT = process.env.E2E_MEDIA_PATH ?? "/tmp/cyclefit-e2e-media";
const PUBLIC_DIRECTORY = "exercises/e2e-private-media-isolation";

/** A 1×1 PNG for the upload, and a GIF standing in for an animation. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
  "base64",
);
const GIF = Buffer.from("R0lGODlhAQABAAAAACw=", "base64");

const PRIVATE_NO_STORE = "private, no-store";

/** What the first test leaves for the others: Ann's entry and its media URL. */
let entryPath = "";
let mediaUrl = "";

test.beforeAll(async () => {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
  try {
    await resetIdentity(pool);
  } finally {
    await pool.end();
  }
  await rm(join(MEDIA_ROOT, PUBLIC_DIRECTORY), { recursive: true, force: true });
});

test.afterAll(async () => {
  await rm(join(MEDIA_ROOT, PUBLIC_DIRECTORY), { recursive: true, force: true });
});

/** Writes a public animation into the volume and returns its URL. */
async function publishAnimation(name: string): Promise<string> {
  await mkdir(join(MEDIA_ROOT, PUBLIC_DIRECTORY), { recursive: true });
  await writeFile(join(MEDIA_ROOT, PUBLIC_DIRECTORY, name), GIF);
  return `/media/${PUBLIC_DIRECTORY}/${name}`;
}

async function unpublishAnimation(name: string): Promise<void> {
  await rm(join(MEDIA_ROOT, PUBLIC_DIRECTORY, name), { force: true });
}

type Fetched = {
  status: number;
  cacheControl: string | null;
  size: number;
  /** Whether the body starts with the PNG signature — Ann's bytes. */
  png: boolean;
  text: string;
};

/**
 * `fetch` from inside the page, with the browser's default cache mode: a
 * fresh HTTP cache entry answers without the server being asked.
 */
async function fetchInPage(
  page: Page,
  url: string,
  cache: RequestCache = "default",
): Promise<Fetched> {
  return page.evaluate(
    async ({ href, mode }) => {
      const response = await fetch(href, { cache: mode });
      const bytes = new Uint8Array(await response.arrayBuffer());
      return {
        status: response.status,
        cacheControl: response.headers.get("cache-control"),
        size: bytes.byteLength,
        png: bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e,
        text: new TextDecoder().decode(bytes),
      };
    },
    { href: url, mode: cache },
  );
}

/** The worker, active and controlling this page. */
async function controlledByWorker(page: Page): Promise<void> {
  await page.evaluate(() => navigator.serviceWorker.ready);
  if (await page.evaluate(() => navigator.serviceWorker.controller === null)) {
    await page.reload();
  }
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
    .toBe(true);
}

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

/**
 * Opens Ann's entry and waits for its image to be on screen, returning the
 * answer the page got for it.
 */
async function viewAnnsUpload(page: Page) {
  const answered = page.waitForResponse((response) =>
    new URL(response.url()).pathname.startsWith("/media/inspirations/"),
  );
  await page.goto(entryPath);
  const image = page.getByTestId("inspiration-media").locator("img");
  await expect(image).toBeVisible({ timeout: 20_000 });
  await expect
    .poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth > 0))
    .toBe(true);
  return { image, response: await answered };
}

/** What the second account must get for Ann's URL, however it asks. */
async function expectRefusedToBob(page: Page): Promise<void> {
  for (const url of [mediaUrl, mediaUrl.replace(/\?.*$/, "")]) {
    const fetched = await fetchInPage(page, url);
    expect({ url, ...fetched }).toMatchObject({
      url,
      status: 404,
      cacheControl: PRIVATE_NO_STORE,
      png: false,
      text: "Not found",
    });
  }

  // Visited, as a person pasting the link would.
  const visited = await page.goto(mediaUrl);
  expect(visited?.status()).toBe(404);
  expect(await visited?.text()).toBe("Not found");
}

test.describe("with the service worker controlling the page", () => {
  test("Ann's upload is never handed to Bob on the same browser", async ({ page }) => {
    // --- Ann uploads a photo and looks at it --------------------------------
    await register(page, ANN);
    await page.goto("/inspiration");
    await controlledByWorker(page);

    await page
      .getByTestId("inspiration-file")
      .setInputFiles({ name: "private.png", mimeType: "image/png", buffer: PNG });
    await page.getByTestId("inspiration-submit").click();

    const card = page.getByTestId(/^inspiration-item-/).first();
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card.getByTestId(/^inspiration-status-/)).toHaveText(
      "Needs your review",
      { timeout: 60_000 },
    );
    await card.getByRole("link", { name: "Open" }).click();
    await expect(page).toHaveURL(/\/inspiration\/[0-9a-f-]{36}$/, { timeout: 20_000 });
    entryPath = new URL(page.url()).pathname;

    const { image, response } = await viewAnnsUpload(page);
    mediaUrl = (await image.getAttribute("src")) ?? "";

    // The upgraded screen asks in the new namespace, and the answer forbids
    // every cache from keeping it — the worker passed it through, not stored it.
    expect(mediaUrl).toMatch(
      /^\/media\/inspirations\/[0-9a-f-]{36}\/[0-9a-f]{16}\.png\?v=2$/,
    );
    expect(response.status()).toBe(200);
    expect(await response.headerValue("cache-control")).toBe(PRIVATE_NO_STORE);
    expect(response.fromServiceWorker()).toBe(true);

    // Hers by either spelling: an older page asks without the query.
    for (const url of [mediaUrl, mediaUrl.replace(/\?.*$/, "")]) {
      expect(await fetchInPage(page, url)).toMatchObject({ status: 200, png: true });
    }

    // --- Bob gets an account and signs in on the same browser --------------
    const invite = await mintInvite(page);
    await signOut(page);
    await register(page, BOB, { invite });
    await controlledByWorker(page);

    await expectRefusedToBob(page);
  });
});

test.describe("with no service worker at all", () => {
  test.use({ serviceWorkers: "block" });

  test("the HTTP cache alone does not hand Ann's upload to Bob", async ({ page }) => {
    await signInWithPassword(page, { username: usernameFor(ANN) });
    expect(await page.evaluate(() => navigator.serviceWorker.controller)).toBeNull();

    /*
     * The control: this context's HTTP cache really does answer a fresh entry
     * without the server. A public animation, fetched once, is still served
     * after its file is gone from the volume — while a request that skips the
     * cache shows the server would now refuse it. Without this, Bob's 404 below
     * could be a cache that was never in play.
     */
    const control = await publishAnimation("http-cache-control.gif");
    expect(await fetchInPage(page, control)).toMatchObject({
      status: 200,
      size: GIF.byteLength,
    });
    await unpublishAnimation("http-cache-control.gif");
    expect(await fetchInPage(page, control, "no-store")).toMatchObject({ status: 404 });
    expect(await fetchInPage(page, control)).toMatchObject({
      status: 200,
      size: GIF.byteLength,
    });

    // --- Ann looks at her upload, straight from the network ----------------
    const { response } = await viewAnnsUpload(page);
    expect(response.status()).toBe(200);
    expect(await response.headerValue("cache-control")).toBe(PRIVATE_NO_STORE);
    expect(response.fromServiceWorker()).toBe(false);
    expect(await fetchInPage(page, mediaUrl)).toMatchObject({ status: 200, png: true });

    // --- and Bob, on the same browser, gets the refusal ---------------------
    await signOut(page);
    await signInWithPassword(page, { username: usernameFor(BOB) });

    await expectRefusedToBob(page);
  });
});

test.describe("public exercise media", () => {
  test("an animation seen once still plays with no network", async ({
    page,
    context,
  }) => {
    await signInWithPassword(page, { username: usernameFor(BOB) });
    await page.goto("/inspiration");
    await controlledByWorker(page);

    const animation = await publishAnimation("offline.gif");
    expect(await fetchInPage(page, animation)).toMatchObject({
      status: 200,
      size: GIF.byteLength,
    });
    await expect
      .poll(() =>
        page.evaluate(
          async (href) =>
            (await caches.match(href, { cacheName: "cyclefit-media" })) !== undefined,
          animation,
        ),
      )
      .toBe(true);

    // Gone from the server and no network at all: only the worker's media
    // cache can answer now.
    await unpublishAnimation("offline.gif");
    await context.setOffline(true);
    try {
      expect(await fetchInPage(page, animation)).toMatchObject({
        status: 200,
        size: GIF.byteLength,
      });
    } finally {
      await context.setOffline(false);
    }
  });
});
