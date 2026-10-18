import { z } from "zod";

import type { InspirationMimeType } from "@/lib/inspiration/contract";

/**
 * The pure half of frame extraction: which timestamps to sample, what to hand
 * ffprobe and ffmpeg, and how to read ffprobe's answer.
 *
 * Kept free of `node:child_process` and the filesystem so the argument lists
 * and the sampling rule can be asserted directly. That matters more than it
 * sounds: "frames span the clip rather than all being frame 0" is the whole
 * reason the model can name a movement at all, and it is one arithmetic
 * mistake away from sampling the same still six times.
 */

export const FFMPEG_BINARY = "ffmpeg";
export const FFPROBE_BINARY = "ffprobe";

/**
 * The only protocol either binary may open, as an input option ahead of the
 * input it governs.
 *
 * Both are handed a stored path, and both will follow a URL instead: as the
 * input itself, through `concat:` or `tcp://`, or from inside a playlist the
 * file turns out to be. The allowlist is inherited by every nested open, so a
 * crafted HLS or concat file can reach nothing but local files either. No call
 * reads stdin or writes stdout through ffmpeg's I/O — ffprobe prints its JSON
 * to the process's stdout, which is not a protocol — so `pipe` is not needed.
 */
const LOCAL_FILES_ONLY = ["-protocol_whitelist", "file"] as const;

/**
 * The ffmpeg demuxer names each accepted type may be opened as.
 *
 * Keyed by the accepted mime types so adding a type forces a decision here. A
 * stored file is sniffed against its declared type before it is ever probed, but
 * a binary polyglot can still pass the sniff and be recognised by ffmpeg as some
 * other container; the whitelist makes that a refusal. It also keeps the
 * text-driven demuxers (HLS playlists, concat lists) out entirely. A still image
 * is read by `image2` or one of the `*_pipe` readers depending on the encoder's
 * ffmpeg build, and an animated PNG by `apng`, so each is listed.
 */
const DEMUXERS_BY_MIME = {
  "video/mp4": ["mov", "mp4"],
  "video/quicktime": ["mov", "mp4"],
  "video/webm": ["matroska", "webm"],
  "image/jpeg": ["image2", "jpeg_pipe"],
  "image/png": ["image2", "png_pipe", "apng"],
  "image/webp": ["image2", "webp_pipe"],
  "image/gif": ["gif"],
} as const satisfies Record<InspirationMimeType, readonly string[]>;

/** The comma-separated list ffmpeg's `-format_whitelist` takes. */
export const ACCEPTED_DEMUXERS = [
  ...new Set(Object.values(DEMUXERS_BY_MIME).flat()),
].join(",");

/**
 * How much of a file either binary may read to work out what it is, as input
 * options ahead of the input they govern.
 *
 * The defaults let some demuxers keep extending the probe while a stream looks
 * incomplete, which a crafted container can use to make a probe read and
 * allocate far past the file's real content. Five seconds of media and five
 * megabytes cover every phone clip and photo the inbox accepts. The format
 * whitelist rides along: it is the same "what may this file be" decision.
 */
export const ANALYZE_DURATION_MICROSECONDS = 5_000_000;
export const PROBE_SIZE_BYTES = 5_000_000;

const BOUNDED_INPUT = [
  "-analyzeduration",
  String(ANALYZE_DURATION_MICROSECONDS),
  "-probesize",
  String(PROBE_SIZE_BYTES),
  "-format_whitelist",
  ACCEPTED_DEMUXERS,
] as const;

/** How many frames a video is sampled at by default. */
export const DEFAULT_FRAME_COUNT = 6;

/** Longest edge of a sampled frame; the model reads these at `detail: "low"`. */
export const FRAME_MAX_WIDTH = 640;

/**
 * The clip's first and last 5 % are skipped: intros, fade-ins and the frame the
 * uploader stopped recording on carry no movement, and a black frame spends a
 * whole image slot to tell the model nothing.
 */
const EDGE_MARGIN = 0.05;

/**
 * Timestamps to sample a clip of `durationSeconds` at.
 *
 * An unknown or zero duration yields `[0]` rather than an error — a still image
 * and a video ffprobe could not measure both have exactly one meaningful frame,
 * and refusing to analyse them would be worse than analysing one frame.
 */
export function frameTimestamps(
  durationSeconds: number | null,
  count = DEFAULT_FRAME_COUNT,
): number[] {
  const wanted = Math.max(1, Math.floor(count));

  if (durationSeconds === null || !Number.isFinite(durationSeconds)) return [0];
  if (durationSeconds <= 0) return [0];

  const start = durationSeconds * EDGE_MARGIN;
  const end = durationSeconds * (1 - EDGE_MARGIN);

  if (wanted === 1) return [round(durationSeconds / 2)];

  const step = (end - start) / (wanted - 1);
  return Array.from({ length: wanted }, (_, index) => round(start + step * index));
}

/** Milliseconds are enough precision for a seek, and keep the args stable. */
function round(seconds: number): number {
  return Math.round(seconds * 1_000) / 1_000;
}

export function ffprobeArgs(path: string): string[] {
  return [
    "-v",
    "error",
    ...LOCAL_FILES_ONLY,
    ...BOUNDED_INPUT,
    "-select_streams",
    "v:0",
    "-show_entries",
    "stream=width,height,duration:format=duration",
    "-print_format",
    "json",
    path,
  ];
}

export type ProbedMedia = {
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
};

/**
 * ffprobe answers numbers as strings, omits what it cannot measure, and writes
 * the literal `"N/A"` when a container has no duration — so every field is
 * optional here and anything unusable becomes null.
 */
const ffprobeOutputSchema = z.object({
  streams: z
    .array(
      z.object({
        width: z.number().optional(),
        height: z.number().optional(),
        duration: z.union([z.string(), z.number()]).optional(),
      }),
    )
    .optional(),
  format: z
    .object({ duration: z.union([z.string(), z.number()]).optional() })
    .optional(),
});

/** ffprobe ran but its output is not media metadata we can use. */
export class MediaProbeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MediaProbeError";
  }
}

function toPositiveNumber(value: string | number | undefined): number | null {
  if (value === undefined) return null;

  const parsed = typeof value === "number" ? value : Number.parseFloat(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function parseFfprobe(stdout: string): ProbedMedia {
  let payload: unknown;

  try {
    payload = JSON.parse(stdout);
  } catch {
    throw new MediaProbeError("ffprobe did not return JSON.");
  }

  const parsed = ffprobeOutputSchema.safeParse(payload);
  if (!parsed.success)
    throw new MediaProbeError("ffprobe output has an unknown shape.");

  const stream = parsed.data.streams?.[0];

  // No video stream at all means the file is not something we can sample: an
  // audio-only upload or a truncated download reaches here.
  if (stream === undefined) throw new MediaProbeError("File has no video stream.");

  return {
    durationSeconds:
      toPositiveNumber(stream.duration) ??
      toPositiveNumber(parsed.data.format?.duration),
    width: toPositiveNumber(stream.width),
    height: toPositiveNumber(stream.height),
  };
}

export type FfmpegFrameArgsInput = {
  input: string;
  atSeconds: number;
  output: string;
  maxWidth?: number;
};

/**
 * One JPEG at one timestamp.
 *
 * `-ss` before `-i` so ffmpeg seeks the container instead of decoding up to the
 * timestamp — six sampled frames of a two-minute clip would otherwise decode
 * the clip six times. Quality 4 is visually clean and keeps a 640 px frame
 * around 60 KB, which is what a request carrying eight of them can afford.
 */
export function ffmpegFrameArgs({
  input,
  atSeconds,
  output,
  maxWidth = FRAME_MAX_WIDTH,
}: FfmpegFrameArgsInput): string[] {
  return [
    "-hide_banner",
    "-nostdin",
    "-loglevel",
    "error",
    "-y",
    // One decode thread: a single frame does not need the host's cores, and an
    // upload's cost should not scale with the machine it lands on.
    "-threads",
    "1",
    ...LOCAL_FILES_ONLY,
    ...BOUNDED_INPUT,
    "-ss",
    String(Math.max(0, atSeconds)),
    "-i",
    input,
    "-frames:v",
    "1",
    // Never upscale: `min(maxWidth, iw)` leaves a small frame alone, and -2
    // keeps the aspect ratio on an even height, which JPEG requires.
    "-vf",
    `scale='min(${String(maxWidth)},iw)':-2`,
    "-q:v",
    "4",
    output,
  ];
}
