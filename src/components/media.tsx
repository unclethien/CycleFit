/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/components/Media.jsx — `Media` and `Thumb`), licensed
 * AGPL-3.0-or-later; see NOTICE.md. Adapted: paths come from
 * `exercise_media.storage_path` and are served by `/media/`, not from a
 * bundled dataset; the size preference lives in `localStorage` rather than in
 * openGym's settings store; and the play/pause target is a real button rather
 * than a click handler on the wrapper, so the animation can be paused from a
 * keyboard.
 */
"use client";

import { useCallback, useState, useSyncExternalStore } from "react";

import { Icon } from "@/components/icon";

/**
 * Exercise animations (docs/DATA_SOURCES.md "hasaneyldrm/exercises-dataset").
 *
 * Two components, and the split is openGym's: `Thumb` is the 50px square in a
 * list row, `Media` is the big autoplaying animation on a detail or workout
 * screen. Both fall back to the same dumbbell glyph, which is the common case
 * rather than the edge one — the dataset covers 45 of 3,240 catalog exercises,
 * so most rows have never had a picture and are not waiting for one.
 *
 * Tapping the animation swaps it for the still frame. That is not a nicety: a
 * looping GIF beside a set you are about to perform is motion the reader did
 * not ask for, and there is no other way to stop it.
 */

const SIZE_KEY = "cyclefit.gifSize";

type GifSize = "full" | "mini";

/**
 * The chosen animation size, per device.
 *
 * `localStorage` rather than a profile column, for the same reason the
 * add-to-Home-Screen dismissal is: this is about how big a phone screen is, not
 * about who the person is. Someone who minimizes on their phone has said
 * nothing about their tablet.
 *
 * Read through `useSyncExternalStore` rather than an effect, so the server
 * renders "full" and the client corrects it during hydration without a
 * setState cascade — the same shape `install-guidance.tsx` uses.
 */
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // A second tab is a real case here: the workout screen is often left open.
  window.addEventListener("storage", listener);

  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

/**
 * Where the choice lives when storage refuses.
 *
 * Private browsing blocks `localStorage` outright, and without this the
 * minimize button would be visible and inert on those devices — every tap
 * writing nothing and reading back "full". Holding it in the module keeps the
 * control working for the session; it is simply forgotten on the next launch.
 */
let inMemorySize: GifSize = "full";

function readSize(): GifSize {
  try {
    return window.localStorage.getItem(SIZE_KEY) === "mini" ? "mini" : "full";
  } catch {
    return inMemorySize;
  }
}

function writeSize(size: GifSize): void {
  inMemorySize = size;

  try {
    window.localStorage.setItem(SIZE_KEY, size);
  } catch {
    // Nothing to do — the size applies until the app is closed.
  }

  for (const listener of listeners) listener();
}

/** The server cannot read a device preference, so it renders the default. */
function serverSize(): GifSize {
  return "full";
}

/**
 * A storage path from `exercise_media` as a URL the browser can ask for.
 *
 * Each segment is encoded separately: encoding the whole path would turn its
 * separators into `%2F` and the route would see one segment containing slashes,
 * which `resolveMediaPath` refuses by design.
 */
export function mediaUrl(storagePath: string): string {
  return `/media/${storagePath.split("/").map(encodeURIComponent).join("/")}`;
}

export type ExerciseMediaPaths = {
  /** `exercise_media.storage_path` for the `gif` row, when there is one. */
  gifPath: string | null;
  /** The `image` row's path — the still frame a pause lands on. */
  imagePath: string | null;
};

/**
 * The big animation.
 *
 * Renders nothing at all without a GIF. A caller does not have to ask first;
 * an exercise with no media simply has no media section, which is why the
 * detail route can put this above the muscles unconditionally.
 */
export function Media({
  gifPath,
  imagePath,
  alt,
  compact = false,
  minimizable = false,
  testId,
}: ExerciseMediaPaths & {
  /** The exercise name. This is a demonstration, not decoration. */
  alt: string;
  /** Half height, for the grouped cards where two exercises share the screen. */
  compact?: boolean;
  /** Adds the persistent size control the workout screen needs. */
  minimizable?: boolean;
  testId?: string;
}) {
  const [playing, setPlaying] = useState(true);
  const size = useSyncExternalStore(subscribe, readSize, serverSize);

  const togglePlaying = useCallback(() => {
    setPlaying((value) => !value);
  }, []);

  // Falsy rather than strictly null: this prop crosses the JSON boundary from a
  // route handler and from a snapshot cached by an earlier build, either of
  // which can hand back `undefined` for a field that did not exist yet.
  if (!gifPath) return null;

  const mini = minimizable && size === "mini";
  // A paused animation falls back to its own first frame when the dataset gave
  // no separate still. The GIF stops looping either way; only the frame differs.
  const source = playing ? gifPath : imagePath || gifPath;

  const classes = ["exmedia", compact ? "compact" : "", mini ? "mini" : ""]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={classes} data-testid={testId}>
      <button
        type="button"
        className="gifplay"
        onClick={togglePlaying}
        aria-pressed={!playing}
        aria-label={playing ? `Pause ${alt}` : `Play ${alt}`}
      >
        {/* eslint-disable-next-line @next/next/no-img-element --
            next/image cannot serve this. The optimizer re-encodes to a still
            format, which is the one thing an animation must not become, and
            these paths are user-data URLs the loader would have to be
            configured for. A plain <img> is also what the file is: 180×180,
            around 120 KB, already the size it is displayed at. */}
        <img
          decoding="async"
          loading="lazy"
          src={mediaUrl(source)}
          alt={alt}
          width={180}
          height={180}
        />
        {!mini ? (
          <span className="gifhint">
            <Icon name={playing ? "pause" : "play"} />
            {playing ? "tap to pause" : "tap to play"}
          </span>
        ) : null}
      </button>
      {minimizable ? (
        <button
          type="button"
          className="giftoggle"
          onClick={() => {
            writeSize(mini ? "full" : "mini");
          }}
        >
          <Icon name={mini ? "expand" : "minimize"} />
          {mini ? "Expand" : "Minimize"}
        </button>
      ) : null}
    </div>
  );
}

/**
 * The 50px square in a list row.
 *
 * The placeholder is `aria-hidden` and the real thumbnail carries an empty
 * `alt`, which come to the same thing for a screen reader: the row's text
 * already names the exercise, and a picture of it adds nothing to hear.
 */
export function Thumb({ imagePath }: { imagePath: string | null }) {
  // Falsy, for the same reason `Media` is: the value arrives as JSON.
  if (!imagePath) {
    return (
      <div className="thumb thumb-x" aria-hidden="true">
        <Icon name="dumbbell" />
      </div>
    );
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element -- see Media above.
    <img
      className="thumb"
      loading="lazy"
      decoding="async"
      src={mediaUrl(imagePath)}
      alt=""
      width={50}
      height={50}
    />
  );
}
