import type { InspirationMimeType } from "@/lib/inspiration/contract";

/**
 * Whether a file's first bytes are what its declared type says they are.
 *
 * An upload's `Content-Type` is whatever the client wrote. It picks the
 * extension the file is stored under and the cap it is held to, and the stored
 * file is then handed to ffprobe and ffmpeg, so a text file or an archive
 * declared as `video/mp4` would reach a media parser that never agreed to
 * read it. The leading bytes cannot be set independently of the format, so they
 * are the check: this only ever answers for the seven types the inbox stores.
 *
 * Deliberately a signature check and not a validator. A file with the right
 * first bytes and a broken body still fails later, where the probe and the
 * analysis already report an unreadable clip.
 */

function startsWith(
  bytes: Uint8Array,
  signature: readonly number[],
  offset = 0,
): boolean {
  if (bytes.byteLength < offset + signature.length) return false;
  return signature.every((value, index) => bytes[offset + index] === value);
}

function ascii(text: string): number[] {
  return [...text].map((character) => character.charCodeAt(0));
}

/**
 * ISO base media and QuickTime files are a sequence of boxes: four bytes of
 * size, then the box type. A file normally opens with `ftyp`, but QuickTime
 * movies from older cameras and some editors open with another structural box.
 */
const BOX_TYPES = ["ftyp", "moov", "mdat", "wide", "free", "skip"].map(ascii);

function isIsoBox(bytes: Uint8Array): boolean {
  return BOX_TYPES.some((type) => startsWith(bytes, type, 4));
}

export function bytesMatchMime(bytes: Uint8Array, mime: InspirationMimeType): boolean {
  switch (mime) {
    case "image/jpeg":
      return startsWith(bytes, [0xff, 0xd8, 0xff]);
    case "image/png":
      return startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case "image/gif":
      return startsWith(bytes, ascii("GIF87a")) || startsWith(bytes, ascii("GIF89a"));
    case "image/webp":
      return startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WEBP"), 8);
    case "video/webm":
      // The EBML header every Matroska-family file opens with.
      return startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3]);
    case "video/mp4":
    case "video/quicktime":
      // Phones label the same container either way, so the two are one family.
      return isIsoBox(bytes);
  }
}
