"use client";

import { useState, useSyncExternalStore } from "react";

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
 */
const sizeStore = (() => {
  const listeners = new Set<() => void>();
  let fallback: Size = "full";

  const read = (): Size => {
    try {
      return window.localStorage.getItem(SIZE_KEY) === "mini" ? "mini" : "full";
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
const serverSize = (): Size => "full";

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
  /** Adds the size control the workout screen offers. */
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
  const reduced = useSyncExternalStore(subscribeMotion, readMotion, serverMotion);
  const chosen = useSyncExternalStore(sizeStore.subscribe, sizeStore.read, serverSize);
  const playing = tapped ?? !(reduced && Boolean(imagePath));

  // Falsy, not just null: the path arrives as JSON, from a route or from a
  // snapshot an older build cached, and either can carry `undefined`.
  if (!gifPath) return null;

  const size: Size = minimizable ? chosen : "full";
  const shown = playing ? gifPath : imagePath || gifPath;

  return (
    <div
      className="nx-media"
      data-compact={compact || undefined}
      data-size={size}
      data-testid={testId}
    >
      <button
        type="button"
        className="nx-media-play"
        aria-pressed={!playing}
        aria-label={playing ? `Pause ${alt}` : `Play ${alt}`}
        onClick={() => setTapped(!playing)}
      >
        {/* eslint-disable-next-line @next/next/no-img-element --
            next/image would re-encode the animation to a still format, and
            these are user-data URLs. The file is already its display size. */}
        <img
          src={mediaUrl(shown)}
          alt={alt}
          width={180}
          height={180}
          loading="lazy"
          decoding="async"
        />
        {size === "full" && (
          <span className="nx-media-hint" aria-hidden="true">
            <Icon name={playing ? "pause" : "play"} />
            {playing ? "Tap to pause" : "Tap to play"}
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
  );
}
