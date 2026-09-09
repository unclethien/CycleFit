import { mkdir, mkdtemp, realpath, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beforeEach, describe, expect, it } from "vitest";

import {
  contentTypeFor,
  realPathWithinRoot,
  resolveMediaDirectory,
  resolveMediaPath,
} from "@/server/media/serve";

/**
 * Confinement of `/media/<path>` to the media volume.
 *
 * The route hands this whatever the URL contained. The volume holds a person's
 * own uploads next to the exercise animations, and the process can read a great
 * deal more than that, so every refusal case here is a way out of the root: dot
 * segments, separators smuggled inside a segment, an absolute path, a Windows
 * drive, a NUL byte. Percent-encoding is not among them because it cannot
 * arrive: Next decodes catch-all segments before the handler sees them, so
 * `%2e%2e` is already `..` by the time it reaches these rules.
 */

const ROOT = "/app/data/media";

describe("resolveMediaPath", () => {
  it("resolves a file inside the root", () => {
    const result = resolveMediaPath(ROOT, ["exercises", "abc", "7455efa-0001.gif"]);

    expect(result).toEqual({
      ok: true,
      absolutePath: join(ROOT, "exercises", "abc", "7455efa-0001.gif"),
      contentType: "image/gif",
    });
  });

  it("resolves an uploaded clip under the private prefix", () => {
    expect(
      resolveMediaPath(ROOT, ["inspirations", "abc", "0123456789abcdef.mov"]),
    ).toEqual({
      ok: true,
      absolutePath: join(ROOT, "inspirations", "abc", "0123456789abcdef.mov"),
      contentType: "video/quicktime",
    });
  });

  it("resolves the root as given, however it was spelled", () => {
    const result = resolveMediaPath("/app/data/../data/media/", ["a.png"]);

    expect(result).toMatchObject({ ok: true, absolutePath: join(ROOT, "a.png") });
  });

  it.each([
    ["a dot-dot segment", ["..", "..", "etc", "passwd.png"]],
    ["a dot-dot in the middle", ["exercises", "..", "..", "secrets.png"]],
    ["a bare dot", [".", "a.gif"]],
    ["a separator inside a segment", ["../../etc/passwd.png"]],
    ["a backslash inside a segment", ["..\\..\\windows\\win.png"]],
    ["an absolute path", ["/etc/passwd.png"]],
    ["a Windows drive", ["C:", "secret.png"]],
    ["a NUL byte", ["a.gif\u0000.txt"]],
    ["an empty segment", ["exercises", "", "a.gif"]],
  ])("refuses %s", (_label, segments) => {
    expect(resolveMediaPath(ROOT, segments)).toEqual({
      ok: false,
      reason: "bad_segment",
    });
  });

  it("refuses an empty path", () => {
    expect(resolveMediaPath(ROOT, [])).toEqual({ ok: false, reason: "empty" });
  });

  it("refuses a file type it does not serve", () => {
    // Everything the app writes to this volume is media. A .ts, a .env or an
    // extensionless file inside the root is either not ours or not meant to
    // leave the machine, and no default content type makes it safe to hand
    // over. SVG is excluded for the same reason it is excluded from uploads
    // everywhere: it is a document that can run script, not a picture.
    for (const name of ["a.ts", "dump", ".env", "a.svg"]) {
      expect(resolveMediaPath(ROOT, [name])).toEqual({
        ok: false,
        reason: "unsupported_type",
      });
    }
  });
});

describe("contentTypeFor", () => {
  it("names the types the volume actually holds", () => {
    expect(contentTypeFor("a.gif")).toBe("image/gif");
    expect(contentTypeFor("a.JPG")).toBe("image/jpeg");
    expect(contentTypeFor("a.jpeg")).toBe("image/jpeg");
    expect(contentTypeFor("a.png")).toBe("image/png");
    expect(contentTypeFor("a.webp")).toBe("image/webp");
    expect(contentTypeFor("a.mp4")).toBe("video/mp4");
  });

  it("names the recording formats an upload arrives in", () => {
    // A phone camera hands back QuickTime and a browser recorder hands back
    // WebM. Without these two the file would be written and then refused by
    // the route that has to serve it back.
    expect(contentTypeFor("a.mov")).toBe("video/quicktime");
    expect(contentTypeFor("a.MOV")).toBe("video/quicktime");
    expect(contentTypeFor("a.webm")).toBe("video/webm");
  });

  it("returns null rather than guessing", () => {
    expect(contentTypeFor("a.svg")).toBeNull();
    expect(contentTypeFor("a")).toBeNull();
  });
});

/**
 * The same rules without the extension check, for the paths a writer builds.
 *
 * The store creates and deletes a directory per inspiration entry, so this is
 * the check standing between an id out of a request and an `rm -r` on it.
 */
describe("resolveMediaDirectory", () => {
  it("resolves a directory inside the root", () => {
    expect(resolveMediaDirectory(ROOT, ["inspirations", "abc"])).toEqual({
      ok: true,
      absolutePath: join(ROOT, "inspirations", "abc"),
    });
  });

  it("applies the segment rules a file path gets", () => {
    for (const segments of [["inspirations", ".."], ["a/b"], ["inspirations", ""]]) {
      expect(resolveMediaDirectory(ROOT, segments)).toEqual({
        ok: false,
        reason: "bad_segment",
      });
    }

    expect(resolveMediaDirectory(ROOT, [])).toEqual({ ok: false, reason: "empty" });
  });

  it("does not demand an extension, unlike the serving path", () => {
    expect(resolveMediaDirectory(ROOT, ["inspirations"])).toMatchObject({ ok: true });
    expect(resolveMediaPath(ROOT, ["inspirations"])).toEqual({
      ok: false,
      reason: "unsupported_type",
    });
  });
});

/**
 * The half that needs a real filesystem: a name that passes every lexical rule
 * and still points out of the volume.
 *
 * Nothing in this codebase writes a symlink into the media volume today —
 * `fetchExerciseMedia` calls `writeFile` and there is no upload path. That is
 * why this is worth pinning: the confinement must not depend on that staying
 * true, because a restored backup, an extracted archive or a future uploader
 * would each be a way for one to appear.
 */
describe("realPathWithinRoot", () => {
  let root: string;
  let outside: string;

  beforeEach(async () => {
    const base = await mkdtemp(join(tmpdir(), "cyclefit-media-"));
    root = join(base, "media");
    outside = join(base, "outside");
    await mkdir(root, { recursive: true });
    await mkdir(outside, { recursive: true });
    await writeFile(join(root, "real.gif"), "gif");
    await writeFile(join(outside, "secret.gif"), "secret");
  });

  it("returns the path of a file that really is inside", async () => {
    const inside = join(root, "real.gif");

    expect(await realPathWithinRoot(root, inside)).toBe(await realpath(inside));
  });

  it("refuses a symlink that leaves the volume", async () => {
    const link = join(root, "escape.gif");
    await symlink(join(outside, "secret.gif"), link);

    // Lexically this is inside the root, so `resolveMediaPath` says yes.
    expect(resolveMediaPath(root, ["escape.gif"])).toMatchObject({ ok: true });
    expect(await realPathWithinRoot(root, link)).toBeNull();
  });

  it("refuses a symlinked directory that leaves the volume", async () => {
    await symlink(outside, join(root, "elsewhere"));

    expect(
      await realPathWithinRoot(root, join(root, "elsewhere", "secret.gif")),
    ).toBeNull();
  });

  it("allows a root that is itself reached through a symlink", async () => {
    // A volume mounted as `/data` that is really `/mnt/tank/data` is ordinary
    // on the deployment target, and every request would 404 if the root were
    // compared unresolved.
    const alias = join(root, "..", "media-link");
    await symlink(root, alias);

    expect(await realPathWithinRoot(alias, join(alias, "real.gif"))).toBe(
      await realpath(join(root, "real.gif")),
    );
  });

  it("returns null for a file that is not there", async () => {
    expect(await realPathWithinRoot(root, join(root, "missing.gif"))).toBeNull();
  });
});
