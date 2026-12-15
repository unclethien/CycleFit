/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/components/Media.jsx — `Media` and `Thumb`), licensed
 * AGPL-3.0-or-later; see NOTICE.md. Adapted: paths come from
 * `exercise_media.storage_path` and are served by `/media/`, not from a
 * bundled dataset; the size preference lives in `localStorage` rather than in
 * openGym's settings store; the play/pause target is a real button rather
 * than a click handler on the wrapper, so the animation can be paused from a
 * keyboard; and it is drawn in the Contribution log world.
 */
"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { Icon } from "@/components/icon";

/**
 * The exercise animation on the workout screen (the dataset is described in
 * docs/DATA_SOURCES.md). Most catalog exercises have none, so no GIF means no
 * element at all rather than a placeholder.
 *
 * Tapping the animation stops it on a still frame. A loop beside the set you
 * are about to perform is motion nobody asked for, and this is the only way
 * to stop it.
 */

/** Shared with the library's player: one size choice per device, not per screen. */
const SIZE_KEY = "cyclefit.gifSize";

type Size = "full" | "mini";

/**
 * The size choice lives in `localStorage` because it is about the screen in
 * hand, not the account. When storage refuses (private browsing) the choice
 * is kept in memory, so the control still works until the app closes.
 *
 * Null until a choice is made, so the logger can start compact without that
 * default ever being written down as a choice: Minimize and Expand are the
 * only things that store one.
 */
const sizeStore = (() => {
  const listeners = new Set<() => void>();
  let fallback: Size | null = null;

  const read = (): Size | null => {
    try {
      const stored = window.localStorage.getItem(SIZE_KEY);
      return stored === "mini" || stored === "full" ? stored : null;
    } catch {
      return fallback;
    }
  };
  const write = (size: Size) => {
    fallback = size;
    try {
      window.localStorage.setItem(SIZE_KEY, size);
    } catch {
      // Held in memory instead; see above.
    }
    listeners.forEach((listener) => listener());
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    // Another tab with the workout open changes it too.
    window.addEventListener("storage", listener);
    return () => {
      listeners.delete(listener);
      window.removeEventListener("storage", listener);
    };
  };
  return { read, write, subscribe };
})();

/** The server cannot know the device's choice and renders the default. */
const serverSize = (): Size | null => null;

/**
 * The logger's size before any choice: compact. The demo is there for the
 * lifter who wants a reminder, and a full-size picture above the sets pushes
 * the set being performed down the screen on every exercise for everyone else.
 */
const LOGGER_DEFAULT: Size = "mini";

/** The phone asking for less motion: the animation then starts on its still frame. */
const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";
// Older engines (and the test DOM) have no `matchMedia`; they get the default.
const motionQuery = () =>
  typeof window.matchMedia === "function" ? window.matchMedia(REDUCED_MOTION) : null;
const subscribeMotion = (listener: () => void) => {
  const query = motionQuery();
  query?.addEventListener("change", listener);
  return () => query?.removeEventListener("change", listener);
};
const readMotion = () => motionQuery()?.matches ?? false;
const serverMotion = () => false;

/**
 * A storage path as a URL under `/media/`. Segments are encoded one by one;
 * encoding the whole path would turn its slashes into `%2F`, which the media
 * route refuses.
 */
export function mediaUrl(storagePath: string): string {
  return `/media/${storagePath.split("/").map(encodeURIComponent).join("/")}`;
}

export type MediaProps = {
  /** `exercise_media.storage_path` of the animation, when there is one. */
  gifPath: string | null;
  /** The still frame a pause shows; the animation's own first frame if absent. */
  imagePath: string | null;
  /** The exercise name: this is a demonstration, not decoration. */
  alt: string;
  /** Half size, for grouped exercises sharing the screen. */
  compact?: boolean;
  /**
   * Adds the size control the workout screen offers, and starts compact until
   * the device has chosen a size.
   */
  minimizable?: boolean;
  testId?: string;
};

export function Media({
  gifPath,
  imagePath,
  alt,
  compact = false,
  minimizable = false,
  testId,
}: MediaProps) {
  // Until the user taps, it plays unless the phone asks for reduced motion and
  // a still frame exists to show instead.
  const [tapped, setTapped] = useState<boolean | null>(null);
  // The address that failed to load, and how many times the lifter asked again.
  const [failed, setFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // A still frame that did not arrive: the animation stands in for it, as it
  // does for an exercise that has no still.
  const [stillMissing, setStillMissing] = useState(false);
  // Said once when a retry fails too; empty otherwise, and mounted throughout
  // so the change is announced rather than missed.
  const [notice, setNotice] = useState("");
  // Only a lifter who pressed Retry has focus moved for them.
  const returnFocus = useRef(false);
  const retryButton = useRef<HTMLButtonElement>(null);
  const playButton = useRef<HTMLButtonElement>(null);
  const reduced = useSyncExternalStore(subscribeMotion, readMotion, serverMotion);
  const chosen = useSyncExternalStore(sizeStore.subscribe, sizeStore.read, serverSize);
  const playing = tapped ?? !(reduced && Boolean(imagePath));

  const showsStill = !playing && Boolean(imagePath) && !stillMissing;
  const path = showsStill ? imagePath : gifPath;
  const src = path ? mediaUrl(path) : null;
  const unavailable = src !== null && failed === src;

  /*
   * Pressing Retry unmounts it, so focus is handed on rather than dropped: to
   * the play control while the file is asked for again, which is also where it
   * stays if the file arrives, and back to Retry if it fails once more. A
   * lifter who has gone on to a set field by then keeps it: only focus the
   * play control dropped as it unmounted is picked up.
   */
  useEffect(() => {
    if (!returnFocus.current) return;
    if (unavailable) {
      returnFocus.current = false;
      const active = document.activeElement;
      if (active === null || active === document.body) retryButton.current?.focus();
    } else {
      playButton.current?.focus();
    }
  }, [unavailable, attempt]);

  // Falsy, not just null: the path arrives as JSON, from a route or from a
  // snapshot an older build cached, and either can carry `undefined`.
  if (!gifPath || src === null) return null;

  const size: Size = minimizable ? (chosen ?? LOGGER_DEFAULT) : "full";
  const action = playing ? "Pause" : "Play";

  const fail = (): void => {
    if (showsStill) {
      setStillMissing(true);
      return;
    }
    if (failed === src) return;
    setFailed(src);
    if (returnFocus.current) setNotice("Demo still unavailable.");
  };

  const status = (
    <span
      role="status"
      aria-live="polite"
      className="sr-only"
      data-testid={testId && `${testId}-status`}
    >
      {notice}
    </span>
  );

  /*
   * A file that did not arrive (offline before it was ever cached, or gone
   * from the volume) is one line, not a white square with controls for a
   * picture that is not there. It asks again only when tapped: a retry on a
   * timer would keep a phone with no signal busy for nothing.
   */
  if (unavailable) {
    return (
      <>
        <p className="nx-media-failed" data-testid={testId && `${testId}-failed`}>
          <span>Demo unavailable.</span>
          <button
            ref={retryButton}
            type="button"
            className="nx-link"
            onClick={() => {
              returnFocus.current = true;
              setNotice("");
              setFailed(null);
              setAttempt(attempt + 1);
            }}
          >
            Retry
          </button>
        </p>
        {status}
      </>
    );
  }

  return (
    <>
      <div
        className="nx-media"
        data-compact={compact || undefined}
        data-size={size}
        data-testid={testId}
      >
        {/* Named from the action the hint shows, so the name starts with the
          words on screen; it says Play or Pause, so it carries no pressed
          state that would say the same thing a second way. */}
        <button
          ref={playButton}
          type="button"
          className="nx-media-play"
          aria-label={`${action} ${alt}`}
          onClick={() => setTapped(!playing)}
        >
          {/* eslint-disable-next-line @next/next/no-img-element --
            next/image would re-encode the animation to a still format, and
            these are user-data URLs. The file is already its display size. */}
          <img
            // A new element per attempt, so a retry is a new request.
            key={attempt}
            ref={(image) => {
              // A failure before hydration fires no event React can hear.
              if (image?.complete && image.naturalWidth === 0) fail();
            }}
            src={src}
            alt={alt}
            width={180}
            height={180}
            loading="lazy"
            decoding="async"
            onLoad={() => {
              returnFocus.current = false;
            }}
            onError={fail}
          />
          {size === "full" && (
            <span className="nx-media-hint" aria-hidden="true">
              <Icon name={playing ? "pause" : "play"} />
              {action}
            </span>
          )}
        </button>
        {minimizable && (
          <button
            type="button"
            className="nx-btn"
            data-variant="ghost"
            data-size="sm"
            onClick={() => sizeStore.write(size === "mini" ? "full" : "mini")}
          >
            <Icon name={size === "mini" ? "expand" : "minimize"} />
            <span>{size === "mini" ? "Expand" : "Minimize"}</span>
          </button>
        )}
      </div>
      {status}
    </>
  );
}

/**
 * The small square at the start of an exercise row: the dataset's still, or
 * nothing. Most catalog exercises have no still, and a stand-in glyph on
 * nearly every row is filler, so a row without a picture starts with its
 * name. Silent to a screen reader either way: the row's text names it.
 */
export function Thumb({ imagePath }: { imagePath: string | null }) {
  // Falsy, for the same reason as `Media`: the path arrives as JSON.
  if (!imagePath) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- see Media above.
    <img
      className="nx-thumb"
      src={mediaUrl(imagePath)}
      alt=""
      width={40}
      height={40}
      loading="lazy"
      decoding="async"
    />
  );
}
