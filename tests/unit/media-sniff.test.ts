import { describe, expect, it } from "vitest";

import {
  INSPIRATION_MIME_TYPES,
  type InspirationMimeType,
} from "@/lib/inspiration/contract";
import { bytesMatchMime } from "@/server/media/sniff";

/**
 * An upload's declared type is the client's word; these are the bytes that have
 * to back it up. Each fixture is the real signature of its format followed by
 * filler, which is all the check reads.
 */

function bytes(...parts: (number[] | string)[]): Uint8Array {
  return Uint8Array.from(
    parts.flatMap((part) =>
      typeof part === "string" ? [...part].map((c) => c.charCodeAt(0)) : part,
    ),
  );
}

const FILLER = [1, 2, 3, 4, 5, 6, 7, 8];

const SIGNATURES: Record<InspirationMimeType, Uint8Array> = {
  "image/jpeg": bytes([0xff, 0xd8, 0xff, 0xe0], FILLER),
  "image/png": bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], FILLER),
  "image/gif": bytes("GIF89a", FILLER),
  "image/webp": bytes("RIFF", [0, 0, 0, 0], "WEBPVP8 ", FILLER),
  "video/webm": bytes([0x1a, 0x45, 0xdf, 0xa3], FILLER),
  "video/mp4": bytes([0, 0, 0, 24], "ftypisom", FILLER),
  "video/quicktime": bytes([0, 0, 0, 20], "ftypqt  ", FILLER),
};

const MIMES = Object.keys(INSPIRATION_MIME_TYPES) as InspirationMimeType[];

describe("bytesMatchMime", () => {
  it("has a fixture for every type the inbox stores", () => {
    expect(Object.keys(SIGNATURES).sort()).toEqual([...MIMES].sort());
  });

  it.each(MIMES)("accepts a real %s signature", (mime) => {
    expect(bytesMatchMime(SIGNATURES[mime], mime)).toBe(true);
  });

  it("accepts the older GIF signature", () => {
    expect(bytesMatchMime(bytes("GIF87a", FILLER), "image/gif")).toBe(true);
  });

  it("treats mp4 and quicktime as one container family", () => {
    expect(bytesMatchMime(SIGNATURES["video/quicktime"], "video/mp4")).toBe(true);
    expect(bytesMatchMime(SIGNATURES["video/mp4"], "video/quicktime")).toBe(true);
    // A movie that opens with a structural box instead of `ftyp`.
    expect(bytesMatchMime(bytes([0, 0, 0, 8], "wide", FILLER), "video/quicktime")).toBe(
      true,
    );
  });

  it("refuses a text file renamed to any accepted type", () => {
    const text = bytes("#!/bin/sh\nrm -rf /\n", FILLER);

    for (const mime of MIMES) expect(bytesMatchMime(text, mime), mime).toBe(false);
  });

  it("refuses an archive and an HTML page declared as media", () => {
    const zip = bytes([0x50, 0x4b, 0x03, 0x04], FILLER);
    const html = bytes("<!doctype html><html>", FILLER);

    for (const mime of MIMES) {
      expect(bytesMatchMime(zip, mime), `zip as ${mime}`).toBe(false);
      expect(bytesMatchMime(html, mime), `html as ${mime}`).toBe(false);
    }
  });

  it("refuses one real format declared as another", () => {
    expect(bytesMatchMime(SIGNATURES["image/png"], "image/jpeg")).toBe(false);
    expect(bytesMatchMime(SIGNATURES["image/jpeg"], "video/mp4")).toBe(false);
    expect(bytesMatchMime(SIGNATURES["video/webm"], "video/mp4")).toBe(false);
    expect(bytesMatchMime(SIGNATURES["video/mp4"], "video/webm")).toBe(false);
    // RIFF alone is not WebP: a WAV file shares the container.
    expect(
      bytesMatchMime(bytes("RIFF", [0, 0, 0, 0], "WAVEfmt ", FILLER), "image/webp"),
    ).toBe(false);
  });

  it("refuses a file too short to hold its signature, and an empty one", () => {
    expect(bytesMatchMime(bytes([0x89, 0x50]), "image/png")).toBe(false);
    expect(bytesMatchMime(bytes([0, 0, 0, 24], "ftyp"), "video/mp4")).toBe(true);
    expect(bytesMatchMime(bytes([0, 0, 0]), "video/mp4")).toBe(false);

    for (const mime of MIMES)
      expect(bytesMatchMime(new Uint8Array(), mime), mime).toBe(false);
  });
});
