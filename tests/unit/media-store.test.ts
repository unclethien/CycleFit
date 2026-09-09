import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beforeEach, describe, expect, it } from "vitest";

import {
  MediaStoreError,
  removeInspirationMedia,
  writeInspirationMedia,
} from "@/server/media/store";

/**
 * Writing a person's uploaded media to the media volume.
 *
 * Three claims are worth a test each. The name is derived from the bytes, so a
 * retried upload cannot leave two copies of one clip. The path is confined to
 * the root even though it is assembled from a value the caller supplied, since
 * the only thing standing between an id and `rm -r` is that check. And the file
 * appears whole: the serving route streams whatever is at the final name, and a
 * name that pointed at a half-written video would serve a broken one.
 */

const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
const INSPIRATION_ID = "0199a1b2-c3d4-7000-8000-000000000001";

function digestOf(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "cyclefit-store-"));
});

describe("writeInspirationMedia", () => {
  it("names the file from the content hash and reports both", async () => {
    const stored = await writeInspirationMedia({
      root,
      inspirationId: INSPIRATION_ID,
      bytes: PNG,
      mime: "image/png",
    });

    const sha256 = digestOf(PNG);

    expect(stored.sha256).toBe(sha256);
    expect(stored.sizeBytes).toBe(PNG.byteLength);
    // Forward slashes whatever the platform: this string is stored in the
    // database and handed to the browser as the tail of a `/media/` URL.
    expect(stored.storagePath).toBe(
      `inspirations/${INSPIRATION_ID}/${sha256.slice(0, 16)}.png`,
    );

    const written = await readFile(join(root, ...stored.storagePath.split("/")));
    expect(new Uint8Array(written)).toEqual(PNG);
  });

  it.each([
    ["video/mp4", "mp4"],
    ["video/quicktime", "mov"],
    ["video/webm", "webm"],
    ["image/jpeg", "jpg"],
    ["image/png", "png"],
    ["image/webp", "webp"],
    ["image/gif", "gif"],
  ])("stores %s under .%s", async (mime, extension) => {
    const stored = await writeInspirationMedia({
      root,
      inspirationId: INSPIRATION_ID,
      bytes: PNG,
      mime,
    });

    expect(stored.storagePath.endsWith(`.${extension}`)).toBe(true);
  });

  it("writes the same bytes to the same path, so a retry is not a second file", async () => {
    const first = await writeInspirationMedia({
      root,
      inspirationId: INSPIRATION_ID,
      bytes: PNG,
      mime: "image/png",
    });
    const second = await writeInspirationMedia({
      root,
      inspirationId: INSPIRATION_ID,
      bytes: PNG,
      mime: "image/png",
    });

    expect(second.storagePath).toBe(first.storagePath);
    expect(await readdir(join(root, "inspirations", INSPIRATION_ID))).toEqual([
      `${digestOf(PNG).slice(0, 16)}.png`,
    ]);
  });

  it("leaves no temporary file behind for the serving route to trip over", async () => {
    const stored = await writeInspirationMedia({
      root,
      inspirationId: INSPIRATION_ID,
      bytes: PNG,
      mime: "image/png",
    });

    const entries = await readdir(join(root, "inspirations", INSPIRATION_ID));

    expect(entries).toHaveLength(1);
    expect(entries.some((entry) => entry.endsWith(".tmp"))).toBe(false);
    // The final name holds the whole file, which is the point of renaming onto
    // it rather than writing into it.
    const info = await stat(join(root, ...stored.storagePath.split("/")));
    expect(info.size).toBe(PNG.byteLength);
  });

  it("overwrites a temporary file a crashed earlier write left", async () => {
    const directory = join(root, "inspirations", INSPIRATION_ID);
    await mkdir(directory, { recursive: true });
    const name = `${digestOf(PNG).slice(0, 16)}.png`;
    await writeFile(join(directory, `${name}.tmp`), "half a video");

    const stored = await writeInspirationMedia({
      root,
      inspirationId: INSPIRATION_ID,
      bytes: PNG,
      mime: "image/png",
    });

    expect(
      new Uint8Array(await readFile(join(root, ...stored.storagePath.split("/")))),
    ).toEqual(PNG);
    expect(await readdir(directory)).toEqual([name]);
  });

  it("refuses a mime the inbox does not accept", async () => {
    // SVG is a document that can run script, which is why it is not in the map
    // and why no default extension may stand in for it.
    await expect(
      writeInspirationMedia({
        root,
        inspirationId: INSPIRATION_ID,
        bytes: PNG,
        mime: "image/svg+xml",
      }),
    ).rejects.toMatchObject({ name: "MediaStoreError", reason: "unsupported_type" });

    await expect(readdir(join(root, "inspirations"))).rejects.toThrow();
  });

  it.each([["../escape"], ["a/b"], [".."], [""]])(
    "refuses %j as an entry id rather than writing outside the root",
    async (inspirationId) => {
      await expect(
        writeInspirationMedia({ root, inspirationId, bytes: PNG, mime: "image/png" }),
      ).rejects.toBeInstanceOf(MediaStoreError);
    },
  );
});

describe("removeInspirationMedia", () => {
  it("removes the whole directory, including files no row points at", async () => {
    await writeInspirationMedia({
      root,
      inspirationId: INSPIRATION_ID,
      bytes: PNG,
      mime: "image/png",
    });
    // A re-upload of different bytes leaves the previous name behind, so
    // deleting only the current row's path would keep the volume growing.
    await writeInspirationMedia({
      root,
      inspirationId: INSPIRATION_ID,
      bytes: new Uint8Array([9, 9, 9]),
      mime: "image/png",
    });

    await removeInspirationMedia({ root, inspirationId: INSPIRATION_ID });

    await expect(readdir(join(root, "inspirations", INSPIRATION_ID))).rejects.toThrow();
  });

  it("is not an error for an entry that never got a file", async () => {
    await expect(
      removeInspirationMedia({ root, inspirationId: INSPIRATION_ID }),
    ).resolves.toBeUndefined();
  });

  it("refuses an id that would delete outside the root", async () => {
    await mkdir(join(root, "exercises"), { recursive: true });

    await expect(
      removeInspirationMedia({ root, inspirationId: ".." }),
    ).rejects.toMatchObject({ name: "MediaStoreError", reason: "bad_path" });

    expect(await readdir(root)).toContain("exercises");
  });
});
