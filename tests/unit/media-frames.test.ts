import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  execFileRunner,
  extractFrames,
  FfmpegUnavailableError,
  IMAGE_PASSTHROUGH_MAX_BYTES,
  MAX_FRAMES,
  mediaChildEnv,
  probeMedia,
  type RunCommand,
} from "@/server/media/processing/ffmpeg";
import {
  ACCEPTED_DEMUXERS,
  ANALYZE_DURATION_MICROSECONDS,
  ffmpegFrameArgs,
  ffprobeArgs,
  frameTimestamps,
  MediaProbeError,
  parseFfprobe,
  PROBE_SIZE_BYTES,
} from "@/server/media/processing/frames";

/**
 * Frame sampling, the argument lists and the ffmpeg wrapper.
 *
 * The sampling rule is the one with teeth: the model is shown six stills and
 * nothing else, so six copies of frame 0 would leave it guessing at a movement
 * it never saw. Hence the spread assertions rather than only a count.
 *
 * Everything else runs through an injected runner, because a developer without
 * ffmpeg still has to be able to run the suite — which is the same reason the
 * tests that shell out to the real binary skip themselves when it is absent.
 *
 * Both binaries are handed a path the server chose, and both will happily
 * follow a URL instead — as the input itself, through a `concat:` input, or
 * from inside a playlist the file turns out to be. The protocol allowlist is
 * what confines them to the local file, and it is asserted on every argument
 * list and against the real binary with a listener counting connections.
 */

const execFileAsync = promisify(execFile);

const ffmpegAvailable = await execFileAsync("ffmpeg", ["-version"]).then(
  () => true,
  () => false,
);

const encoders = await execFileAsync("ffmpeg", ["-hide_banner", "-encoders"]).then(
  ({ stdout }) => stdout,
  () => "",
);

const PROBE_OUTPUT = JSON.stringify({
  streams: [{ width: 1920, height: 1080, duration: "12.500000" }],
  format: { duration: "12.520000" },
});

let workDir = "";

beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), "cyclefit-frames-"));
});

afterEach(async () => {
  await rm(workDir, { recursive: true, force: true });
});

const neverRun: RunCommand = () => {
  throw new Error("the runner must not be called");
};

const enoentRunner: RunCommand = () =>
  Promise.reject(Object.assign(new Error("spawn ffmpeg ENOENT"), { code: "ENOENT" }));

type RunCall = { binary: string; args: readonly string[] };

/** A runner that writes the JPEG ffmpeg would have written. */
function writingRunner(
  calls: RunCall[],
  options: { skipLast?: boolean; writeNothing?: boolean } = {},
): RunCommand {
  return async (binary, args) => {
    calls.push({ binary, args });

    const output = args.at(-1);
    if (output === undefined) throw new Error("no output path in args");

    const shouldWrite =
      options.writeNothing !== true &&
      !(options.skipLast === true && output.endsWith("frame-5.jpg"));

    if (shouldWrite) await writeFile(output, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

    return { stdout: "", stderr: "" };
  };
}

describe("frameTimestamps", () => {
  it("spreads the requested count across the middle of the clip", () => {
    const timestamps = frameTimestamps(12, 6);

    expect(timestamps).toHaveLength(6);
    expect(timestamps[0]).toBeCloseTo(0.6, 3);
    expect(timestamps.at(-1)).toBeCloseTo(11.4, 3);

    // Strictly increasing, and never the same still six times over.
    for (let index = 1; index < timestamps.length; index += 1) {
      expect(timestamps[index]).toBeGreaterThan(timestamps[index - 1] ?? 0);
    }
    expect(new Set(timestamps).size).toBe(6);
  });

  it("samples the middle of the clip when only one frame is wanted", () => {
    expect(frameTimestamps(10, 1)).toEqual([5]);
    expect(frameTimestamps(10, 0)).toEqual([5]);
  });

  it.each([[null], [0], [-4], [Number.NaN], [Number.POSITIVE_INFINITY]])(
    "yields a single frame at 0 for a duration of %s",
    (duration) => {
      expect(frameTimestamps(duration, 6)).toEqual([0]);
    },
  );

  it("keeps every timestamp inside a very short clip", () => {
    const timestamps = frameTimestamps(1.2, 4);

    expect(timestamps).toHaveLength(4);
    expect(Math.min(...timestamps)).toBeGreaterThan(0);
    expect(Math.max(...timestamps)).toBeLessThan(1.2);
  });
});

describe("ffprobeArgs and parseFfprobe", () => {
  it("asks for JSON about the first video stream of the given path", () => {
    const args = ffprobeArgs("/media/inspirations/a/b.mp4");

    expect(args).toContain("-print_format");
    expect(args).toContain("json");
    expect(args.at(-1)).toBe("/media/inspirations/a/b.mp4");
  });

  it("may only open local files, and says so before it names the input", () => {
    const args = ffprobeArgs("/media/inspirations/a/b.mp4");
    const flag = args.indexOf("-protocol_whitelist");

    expect(flag).toBeGreaterThanOrEqual(0);
    expect(args[flag + 1]).toBe("file");
    expect(args.filter((arg) => arg === "-protocol_whitelist")).toHaveLength(1);
    expect(flag).toBeLessThan(args.length - 1);
  });

  it("reads duration and dimensions", () => {
    expect(parseFfprobe(PROBE_OUTPUT)).toEqual({
      durationSeconds: 12.5,
      width: 1920,
      height: 1080,
    });
  });

  it("falls back to the container duration when the stream has none", () => {
    const stdout = JSON.stringify({
      streams: [{ width: 640, height: 480, duration: "N/A" }],
      format: { duration: "9.75" },
    });

    expect(parseFfprobe(stdout)).toEqual({
      durationSeconds: 9.75,
      width: 640,
      height: 480,
    });
  });

  it("reports an unmeasurable duration as null rather than guessing", () => {
    const stdout = JSON.stringify({ streams: [{ width: 640, height: 480 }] });

    expect(parseFfprobe(stdout)).toEqual({
      durationSeconds: null,
      width: 640,
      height: 480,
    });
  });

  it("refuses output with no video stream", () => {
    const stdout = JSON.stringify({ streams: [], format: { duration: "12" } });

    expect(() => parseFfprobe(stdout)).toThrow(MediaProbeError);
  });

  it("refuses output that is not JSON", () => {
    expect(() => parseFfprobe("moov atom not found")).toThrow(MediaProbeError);
  });
});

describe("ffmpegFrameArgs", () => {
  it("seeks before decoding and writes one capped JPEG", () => {
    const args = ffmpegFrameArgs({
      input: "/media/clip.mp4",
      atSeconds: 4.25,
      output: "/tmp/frame-1.jpg",
    });

    // `-ss` ahead of `-i` is the difference between seeking the container and
    // decoding the clip once per frame.
    expect(args.indexOf("-ss")).toBeLessThan(args.indexOf("-i"));
    expect(args[args.indexOf("-ss") + 1]).toBe("4.25");
    expect(args[args.indexOf("-i") + 1]).toBe("/media/clip.mp4");
    expect(args).toContain("-frames:v");
    expect(args[args.indexOf("-frames:v") + 1]).toBe("1");
    expect(args[args.indexOf("-vf") + 1]).toBe("scale='min(640,iw)':-2");
    expect(args[args.indexOf("-q:v") + 1]).toBe("4");
    expect(args.at(-1)).toBe("/tmp/frame-1.jpg");
  });

  it("honours a narrower width and never seeks to a negative time", () => {
    const args = ffmpegFrameArgs({
      input: "/media/clip.mp4",
      atSeconds: -3,
      output: "/tmp/frame-0.jpg",
      maxWidth: 320,
    });

    expect(args[args.indexOf("-vf") + 1]).toBe("scale='min(320,iw)':-2");
    expect(args[args.indexOf("-ss") + 1]).toBe("0");
  });

  it("may only open local files, and says so before the input it governs", () => {
    const args = ffmpegFrameArgs({
      input: "/media/clip.mp4",
      atSeconds: 1,
      output: "/tmp/frame-0.jpg",
    });
    const flag = args.indexOf("-protocol_whitelist");

    // An input option applies to the next `-i` only; after it, ffmpeg would
    // read it as an option for the output and the input would be unguarded.
    expect(flag).toBeGreaterThanOrEqual(0);
    expect(args[flag + 1]).toBe("file");
    expect(flag).toBeLessThan(args.indexOf("-i"));
    expect(args.filter((arg) => arg === "-i")).toHaveLength(1);
  });
});

describe("ffmpeg's own limits", () => {
  it("never reads stdin and decodes on one thread", () => {
    const args = ffmpegFrameArgs({
      input: "/media/clip.mp4",
      atSeconds: 1,
      output: "/tmp/frame-0.jpg",
    });
    const inputAt = args.indexOf("-i");
    const threadsAt = args.indexOf("-threads");

    expect(args).toContain("-nostdin");
    expect(args[threadsAt + 1]).toBe("1");
    // A decoder option has to precede the input it governs.
    expect(threadsAt).toBeLessThan(inputAt);
  });
});

describe("what either binary may read to identify a file", () => {
  const frameArgs = ffmpegFrameArgs({
    input: "/media/clip.mp4",
    atSeconds: 1,
    output: "/tmp/frame-0.jpg",
  });
  const probeArgs = ffprobeArgs("/media/clip.mp4");

  function valueOf(args: string[], flag: string): string | undefined {
    return args[args.indexOf(flag) + 1];
  }

  it.each([
    ["ffprobe", probeArgs, "/media/clip.mp4"],
    ["ffmpeg", frameArgs, "/media/clip.mp4"],
  ])("bounds how much %s analyses, ahead of the input", (_name, args, input) => {
    const inputAt = args.indexOf(input);

    expect(valueOf(args, "-analyzeduration")).toBe(
      String(ANALYZE_DURATION_MICROSECONDS),
    );
    expect(valueOf(args, "-probesize")).toBe(String(PROBE_SIZE_BYTES));
    expect(args.indexOf("-analyzeduration")).toBeLessThan(inputAt);
    expect(args.indexOf("-probesize")).toBeLessThan(inputAt);
    expect(args.indexOf("-format_whitelist")).toBeLessThan(inputAt);
    expect(valueOf(args, "-format_whitelist")).toBe(ACCEPTED_DEMUXERS);
  });

  it("keeps the probe and the input options inside sane bounds", () => {
    expect(ANALYZE_DURATION_MICROSECONDS).toBeGreaterThan(0);
    expect(ANALYZE_DURATION_MICROSECONDS).toBeLessThanOrEqual(10_000_000);
    expect(PROBE_SIZE_BYTES).toBeGreaterThan(0);
    expect(PROBE_SIZE_BYTES).toBeLessThanOrEqual(10_000_000);
  });

  it("names a demuxer for every accepted type and none of the text-driven ones", () => {
    const names = ACCEPTED_DEMUXERS.split(",");

    for (const required of [
      "mov",
      "mp4",
      "matroska",
      "webm",
      "gif",
      "image2",
      "jpeg_pipe",
      "png_pipe",
      "webp_pipe",
    ]) {
      expect(names).toContain(required);
    }
    for (const refused of ["hls", "concat", "rtsp", "sdp", "image2pipe", "lavfi"]) {
      expect(names).not.toContain(refused);
    }
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("the media child process environment", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is the search path and nothing else", () => {
    vi.stubEnv("AUTH_SECRET", "must-not-reach-a-decoder");
    vi.stubEnv("DATABASE_URL", "postgres://u:p@db/x");
    vi.stubEnv("PATH", "/usr/bin:/bin");

    expect(mediaChildEnv()).toEqual({ PATH: "/usr/bin:/bin" });
  });

  it("falls back to a standard search path rather than none", () => {
    vi.stubEnv("PATH", undefined as unknown as string);
    delete process.env.PATH;

    expect(mediaChildEnv().PATH).toContain("/usr/bin");
  });

  it("is what a spawned child actually receives", async () => {
    vi.stubEnv("AUTH_SECRET", "must-not-reach-a-decoder");
    vi.stubEnv("AI_GATEWAY_API_KEY", "must-not-reach-a-decoder");

    const { stdout } = await execFileRunner(process.execPath, [
      "-e",
      "process.stdout.write(JSON.stringify(Object.keys(process.env)))",
    ]);
    const keys = (JSON.parse(stdout) as string[]).filter(
      // The OS may add its own bookkeeping variables (macOS adds one for text
      // encoding); what matters is that none of the server's own are among them.
      (key) =>
        ![
          "PWD",
          "SHLVL",
          "_",
          "OLDPWD",
          "LC_CTYPE",
          "__CF_USER_TEXT_ENCODING",
        ].includes(key),
    );

    expect(keys).toEqual(["PATH"]);
  });

  it("closes the child's stdin, so a read of it ends instead of hanging", async () => {
    const { stdout } = await execFileRunner(process.execPath, [
      "-e",
      "process.stdin.on('end', () => process.stdout.write('eof')); process.stdin.resume();",
    ]);

    expect(stdout).toBe("eof");
  });
});

describe("probeMedia", () => {
  it("runs ffprobe through the injected runner", async () => {
    const calls: RunCall[] = [];

    const result = await probeMedia("/media/clip.mp4", (binary, args) => {
      calls.push({ binary, args });
      return Promise.resolve({ stdout: PROBE_OUTPUT, stderr: "" });
    });

    expect(result.durationSeconds).toBe(12.5);
    expect(calls[0]?.binary).toBe("ffprobe");
    expect(calls[0]?.args).toEqual(ffprobeArgs("/media/clip.mp4"));
    expect(calls[0]?.args).toContain("-protocol_whitelist");
  });

  it("reports a missing binary as unavailable rather than as bad media", async () => {
    await expect(probeMedia("/media/clip.mp4", enoentRunner)).rejects.toBeInstanceOf(
      FfmpegUnavailableError,
    );
  });
});

describe("extractFrames", () => {
  it("passes a small image through untouched, without running ffmpeg", async () => {
    const path = join(workDir, "shot.png");
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    await writeFile(path, bytes);

    const frames = await extractFrames({
      path,
      durationSeconds: null,
      tmpDir: workDir,
      run: neverRun,
    });

    expect(frames).toEqual([
      { mime: "image/png", base64: bytes.toString("base64"), atSeconds: null },
    ]);
  });

  it("re-encodes an image over the pass-through cap", async () => {
    const path = join(workDir, "huge.png");
    await writeFile(path, Buffer.alloc(IMAGE_PASSTHROUGH_MAX_BYTES + 1));

    const calls: RunCall[] = [];
    const frames = await extractFrames({
      path,
      durationSeconds: null,
      tmpDir: workDir,
      run: writingRunner(calls),
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.binary).toBe("ffmpeg");
    expect(frames).toEqual([
      { mime: "image/jpeg", base64: "/9j/2Q==", atSeconds: null },
    ]);
  });

  it("samples a video at the spread timestamps", async () => {
    const path = join(workDir, "clip.mp4");
    await writeFile(path, Buffer.from([0]));

    const calls: RunCall[] = [];
    const frames = await extractFrames({
      path,
      durationSeconds: 12,
      tmpDir: workDir,
      run: writingRunner(calls),
    });

    expect(frames.map((frame) => frame.atSeconds)).toEqual(frameTimestamps(12, 6));
    expect(frames.every((frame) => frame.mime === "image/jpeg")).toBe(true);
    expect(calls).toHaveLength(6);
    expect(calls.every((call) => call.binary === "ffmpeg")).toBe(true);

    // The temp frames are cleaned up as they are read; only the clip is left.
    expect(await readdir(workDir)).toEqual(["clip.mp4"]);
  });

  it("never asks for more frames than a request can carry", async () => {
    const path = join(workDir, "clip.mp4");
    await writeFile(path, Buffer.from([0]));

    const frames = await extractFrames({
      path,
      durationSeconds: 60,
      tmpDir: workDir,
      run: writingRunner([]),
      count: 20,
    });

    expect(frames).toHaveLength(MAX_FRAMES);
  });

  it("keeps the frames it got when one timestamp yields nothing", async () => {
    const path = join(workDir, "clip.mp4");
    await writeFile(path, Buffer.from([0]));

    const frames = await extractFrames({
      path,
      durationSeconds: 12,
      tmpDir: workDir,
      run: writingRunner([], { skipLast: true }),
    });

    expect(frames).toHaveLength(5);
  });

  it("refuses media that yields no frame at all", async () => {
    const path = join(workDir, "clip.mp4");
    await writeFile(path, Buffer.from([0]));

    await expect(
      extractFrames({
        path,
        durationSeconds: 12,
        tmpDir: workDir,
        run: writingRunner([], { writeNothing: true }),
      }),
    ).rejects.toBeInstanceOf(MediaProbeError);
  });

  it("reports a missing ffmpeg as unavailable", async () => {
    const path = join(workDir, "clip.mp4");
    await writeFile(path, Buffer.from([0]));

    await expect(
      extractFrames({ path, durationSeconds: 12, tmpDir: workDir, run: enoentRunner }),
    ).rejects.toBeInstanceOf(FfmpegUnavailableError);
  });
});

describe.skipIf(!ffmpegAvailable)("extractFrames against the real ffmpeg", () => {
  it("probes and samples a synthesised clip", async () => {
    const clip = join(workDir, "clip.mp4");

    await execFileAsync("ffmpeg", [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc=duration=2:size=320x240:rate=10",
      "-pix_fmt",
      "yuv420p",
      clip,
    ]);

    const probed = await probeMedia(clip);
    expect(probed.width).toBe(320);
    expect(probed.height).toBe(240);
    expect(probed.durationSeconds).toBeGreaterThan(1.5);

    const frames = await extractFrames({
      path: clip,
      durationSeconds: probed.durationSeconds,
      tmpDir: workDir,
      count: 3,
    });

    expect(frames).toHaveLength(3);

    for (const frame of frames) {
      const bytes = Buffer.from(frame.base64, "base64");
      // JPEG start-of-image marker: a real encode happened.
      expect([bytes[0], bytes[1]]).toEqual([0xff, 0xd8]);
      expect(bytes.byteLength).toBeGreaterThan(1_000);
    }

    expect(frames.map((frame) => frame.atSeconds)).toEqual(
      [...frames.map((frame) => frame.atSeconds)].sort((a, b) => (a ?? 0) - (b ?? 0)),
    );

    // Nothing was written outside the temp directory it was handed.
    expect((await readdir(workDir)).sort()).toEqual(["clip.mp4"]);

    const written = await readFile(clip);
    expect(written.byteLength).toBeGreaterThan(0);
  });
});

describe.skipIf(!ffmpegAvailable)(
  "the real binaries against every accepted type",
  () => {
    // A one-pixel lossless WebP: ffmpeg is often built without a WebP encoder.
    const WEBP_1X1 = Buffer.from(
      "UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==",
      "base64",
    );

    async function synthesise(name: string, extra: string[] = []): Promise<string> {
      const path = join(workDir, name);
      await execFileAsync("ffmpeg", [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "lavfi",
        "-i",
        "testsrc=duration=1:size=64x48:rate=5",
        ...extra,
        path,
      ]);
      return path;
    }

    const cases: [string, () => Promise<string>, boolean][] = [
      ["video/mp4", () => synthesise("a.mp4", ["-pix_fmt", "yuv420p"]), true],
      ["video/quicktime", () => synthesise("a.mov", ["-pix_fmt", "yuv420p"]), true],
      [
        "video/webm",
        () => synthesise("a.webm", ["-c:v", "libvpx"]),
        encoders.includes("libvpx"),
      ],
      ["image/gif", () => synthesise("a.gif"), true],
      ["image/png", () => synthesise("a.png", ["-frames:v", "1"]), true],
      ["image/jpeg", () => synthesise("a.jpg", ["-frames:v", "1"]), true],
      [
        "image/webp",
        async () => {
          const path = join(workDir, "a.webp");
          await writeFile(path, WEBP_1X1);
          return path;
        },
        true,
      ],
    ];

    for (const [mime, make, available] of cases) {
      it.skipIf(!available)(`reads ${mime} under the bounded arguments`, async () => {
        const path = await make();

        const probed = await probeMedia(path);
        expect(probed.width).toBeGreaterThan(0);

        // The ffmpeg arguments directly, so a still the pass-through would
        // skip is read by ffmpeg too.
        const output = join(workDir, "out.jpg");
        await execFileRunner(
          "ffmpeg",
          ffmpegFrameArgs({ input: path, atSeconds: 0, output }),
        );
        const jpeg = await readFile(output);
        expect([jpeg[0], jpeg[1]]).toEqual([0xff, 0xd8]);
      });
    }

    it("refuses a playlist or a concat list stored under an accepted extension", async () => {
      const playlist = join(workDir, "playlist.mp4");
      const list = join(workDir, "list.mov");
      await writeFile(playlist, "#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:1,\nfile.ts\n");
      await writeFile(list, "ffconcat version 1.0\nfile 'other.mp4'\n");

      for (const path of [playlist, list]) {
        await expect(probeMedia(path), path).rejects.toThrow();
      }
    });
  },
);

describe.skipIf(!ffmpegAvailable)("ffmpeg and ffprobe against a URL", () => {
  it("never connects anywhere, however the URL is reached", async () => {
    let connections = 0;
    const listener = createServer((socket) => {
      connections += 1;
      socket.destroy();
    });
    await new Promise<void>((listening) => {
      listener.listen(0, "127.0.0.1", listening);
    });
    const origin = `http://127.0.0.1:${String((listener.address() as AddressInfo).port)}`;

    try {
      const playlist = [
        "#EXTM3U",
        "#EXT-X-TARGETDURATION:1",
        "#EXTINF:1,",
        `${origin}/segment.ts`,
        "#EXT-X-ENDLIST",
        "",
      ].join("\n");
      const concatList = `ffconcat version 1.0\nfile '${origin}/clip.mp4'\n`;

      await writeFile(join(workDir, "playlist.m3u8"), playlist);
      await writeFile(join(workDir, "playlist.mp4"), playlist);
      await writeFile(join(workDir, "list.ffconcat"), concatList);
      await writeFile(join(workDir, "list.mp4"), concatList);

      const inputs = [
        `${origin}/clip.mp4`,
        `concat:${origin}/clip.mp4`,
        `tcp://127.0.0.1:${new URL(origin).port}`,
        join(workDir, "playlist.m3u8"),
        join(workDir, "playlist.mp4"),
        join(workDir, "list.ffconcat"),
        join(workDir, "list.mp4"),
      ];

      for (const input of inputs) {
        await expect(probeMedia(input), input).rejects.toThrow();
        await expect(
          extractFrames({ path: input, durationSeconds: 1, tmpDir: workDir, count: 1 }),
          input,
        ).rejects.toThrow();
      }

      expect(connections).toBe(0);
    } finally {
      await new Promise((closed) => listener.close(closed));
    }
  }, 60_000);
});
