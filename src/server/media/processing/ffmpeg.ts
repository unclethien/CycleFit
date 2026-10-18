import { execFile } from "node:child_process";
import { readFile, stat, unlink } from "node:fs/promises";
import { extname, join } from "node:path";
import { promisify } from "node:util";

import { INSPIRATION_MIME_TYPES } from "@/lib/inspiration/contract";

import {
  DEFAULT_FRAME_COUNT,
  FFMPEG_BINARY,
  FFPROBE_BINARY,
  ffmpegFrameArgs,
  ffprobeArgs,
  frameTimestamps,
  MediaProbeError,
  parseFfprobe,
  type ProbedMedia,
} from "./frames.ts";

/**
 * Running ffmpeg and ffprobe.
 *
 * `execFile`, never a shell: the arguments include a user-supplied file path,
 * and a shell in that position is a command injection with extra steps. The
 * runner is injected so the unit tests cover the branches without ffmpeg
 * installed, and the real binary is exercised by exactly one test that skips
 * itself when ffmpeg is absent.
 *
 * A missing binary is its own error type because it is the one failure with a
 * different meaning for the user: the entry is not corrupt, the server just
 * cannot read video, and the pipeline records `ffmpeg_unavailable` so the
 * screen can say so.
 */

export class FfmpegUnavailableError extends Error {
  constructor(binary: string) {
    super(`${binary} is not available on this server.`);
    this.name = "FfmpegUnavailableError";
  }
}

export type RunCommand = (
  binary: string,
  args: readonly string[],
) => Promise<{ stdout: string; stderr: string }>;

const execFileAsync = promisify(execFile);

/** Frames are read back from disk, so stdout only ever carries ffprobe's JSON. */
const MAX_STDOUT_BYTES = 4 * 1024 * 1024;
const COMMAND_TIMEOUT_MS = 120_000;

/** An image this size or smaller is sent to the model untouched. */
export const IMAGE_PASSTHROUGH_MAX_BYTES = 6 * 1024 * 1024;

/** The model request carries at most this many image parts. */
export const MAX_FRAMES = 8;

/** Used only when the server itself has no PATH to pass on. */
const FALLBACK_PATH = "/usr/local/bin:/usr/bin:/bin";

/**
 * What a media child process can see of the server's environment: its search
 * path and nothing else.
 *
 * ffmpeg and ffprobe parse files strangers uploaded. A decoder bug that runs
 * attacker-chosen code must not find `AUTH_SECRET`, `DATABASE_URL` or the model
 * gateway key in its own environment, and `execFile` hands over the whole of
 * `process.env` unless told otherwise. Exported so a test can pin it.
 */
export function mediaChildEnv(): Record<string, string> {
  return { PATH: process.env.PATH ?? FALLBACK_PATH };
}

export const execFileRunner: RunCommand = async (binary, args) => {
  const pending = execFileAsync(binary, [...args], {
    // Next's typings make NODE_ENV a required member of ProcessEnv, which a
    // child launched with PATH alone deliberately does not have.
    env: mediaChildEnv() as NodeJS.ProcessEnv,
    maxBuffer: MAX_STDOUT_BYTES,
    timeout: COMMAND_TIMEOUT_MS,
    // A hung decoder can ignore the default SIGTERM; the deadline has to end it.
    killSignal: "SIGKILL",
    windowsHide: true,
  });

  // Nothing is ever written to either binary, and an open pipe is a read it
  // could block on. Closing it makes "no input" literally true.
  pending.child.stdin?.end();

  const { stdout, stderr } = await pending;

  return { stdout, stderr };
};

function isMissingBinary(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  return (error as { code?: unknown }).code === "ENOENT";
}

/**
 * Every call goes through here so an injected runner and the real one fail the
 * same way: an ENOENT from either means the binary is not installed.
 */
async function invoke(
  run: RunCommand,
  binary: string,
  args: readonly string[],
): Promise<{ stdout: string; stderr: string }> {
  try {
    return await run(binary, args);
  } catch (error) {
    if (error instanceof FfmpegUnavailableError) throw error;
    if (isMissingBinary(error)) throw new FfmpegUnavailableError(binary);
    throw error;
  }
}

const MIME_BY_EXTENSION = new Map<string, string>(
  Object.entries(INSPIRATION_MIME_TYPES).map(([mime, extension]) => [
    `.${extension}`,
    mime,
  ]),
);

/** The stored file name carries the extension of its accepted mime type. */
function mimeForPath(path: string): string | null {
  return MIME_BY_EXTENSION.get(extname(path).toLowerCase()) ?? null;
}

function isImagePath(path: string): boolean {
  return mimeForPath(path)?.startsWith("image/") ?? false;
}

export async function probeMedia(
  path: string,
  run: RunCommand = execFileRunner,
): Promise<ProbedMedia> {
  const { stdout } = await invoke(run, FFPROBE_BINARY, ffprobeArgs(path));
  return parseFfprobe(stdout);
}

export type ExtractedFrame = {
  mime: string;
  base64: string;
  /** Null for a still image, which has no position in a clip. */
  atSeconds: number | null;
};

export type ExtractFramesInput = {
  path: string;
  durationSeconds: number | null;
  /** A directory the caller owns and cleans up; frames are written here. */
  tmpDir: string;
  run?: RunCommand;
  count?: number;
};

async function renderFrame(
  input: string,
  atSeconds: number,
  output: string,
  run: RunCommand,
): Promise<Uint8Array | null> {
  await invoke(run, FFMPEG_BINARY, ffmpegFrameArgs({ input, atSeconds, output }));

  try {
    return await readFile(output);
  } catch {
    // ffmpeg exits 0 having written nothing when a seek lands past the last
    // frame of a clip whose duration was over-reported. One missing frame is
    // not a failed analysis.
    return null;
  } finally {
    await unlink(output).catch(() => undefined);
  }
}

/**
 * The images the model is shown.
 *
 * A still image is passed through as itself when it is small enough — running a
 * JPEG re-encode over a phone photo would cost quality and a subprocess for
 * nothing. Anything larger goes through the same single-frame ffmpeg path,
 * which is also the only path a video takes.
 */
export async function extractFrames({
  path,
  durationSeconds,
  tmpDir,
  run = execFileRunner,
  count = DEFAULT_FRAME_COUNT,
}: ExtractFramesInput): Promise<ExtractedFrame[]> {
  if (isImagePath(path)) {
    const mime = mimeForPath(path) ?? "image/jpeg";
    const info = await stat(path);

    if (info.size <= IMAGE_PASSTHROUGH_MAX_BYTES) {
      const bytes = await readFile(path);
      return [{ mime, base64: bytes.toString("base64"), atSeconds: null }];
    }

    const output = join(tmpDir, "frame-0.jpg");
    const frame = await renderFrame(path, 0, output, run);

    if (frame === null) throw new MediaProbeError("Image could not be re-encoded.");

    return [
      {
        mime: "image/jpeg",
        base64: Buffer.from(frame).toString("base64"),
        atSeconds: null,
      },
    ];
  }

  const timestamps = frameTimestamps(durationSeconds, Math.min(count, MAX_FRAMES));
  const frames: ExtractedFrame[] = [];

  for (const [index, atSeconds] of timestamps.entries()) {
    const output = join(tmpDir, `frame-${String(index)}.jpg`);
    const frame = await renderFrame(path, atSeconds, output, run);
    if (frame === null) continue;

    frames.push({
      mime: "image/jpeg",
      base64: Buffer.from(frame).toString("base64"),
      atSeconds,
    });
  }

  if (frames.length === 0) throw new MediaProbeError("No frame could be extracted.");

  return frames;
}

export { MediaProbeError };
export type { ProbedMedia };
