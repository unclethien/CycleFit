/**
 * The sound and buzz that say a rest is over, for a phone that is in the
 * lifter's hand rather than in their pocket.
 *
 * A locked phone is told by the push notification (PWA.md "Web Push"); this is
 * for the page that is open and looked away from, which has no other way to
 * speak. Two browser rules shape it:
 *
 * - Audio only plays once the page has had a tap of its own, and iOS holds to
 *   that for every later sound. So the context is made and resumed from
 *   `unlockRestCue`, which the logger calls on the tick that starts a rest, and
 *   the cue reuses it when the rest ends.
 * - Vibration is absent on iOS and in most desktop browsers, so it is attempted
 *   and never relied on.
 *
 * Whether it plays is a choice kept on this device (localStorage), not in the
 * profile: a speaker and a vibration motor belong to a phone, and the same
 * person may want it on one and off on another. Absent reads as on.
 */

const STORAGE_KEY = "cyclefit:rest-cue";

let context: AudioContext | null = null;

function store(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function restCueEnabled(): boolean {
  try {
    return store()?.getItem(STORAGE_KEY) !== "off";
  } catch {
    return true;
  }
}

const listeners = new Set<() => void>();

/** Calls `listener` when the choice changes here or in another tab. */
export function subscribeRestCue(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent): void => {
    if (event.key === STORAGE_KEY || event.key === null) listener();
  };
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage);

  return () => {
    listeners.delete(listener);
    if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}

export function setRestCueEnabled(enabled: boolean): void {
  try {
    if (enabled) store()?.removeItem(STORAGE_KEY);
    else store()?.setItem(STORAGE_KEY, "off");
  } catch {
    // Blocked storage costs the choice its memory; the cue reads as on again.
  }
  for (const listener of listeners) listener();
}

function audioContextClass(): typeof AudioContext | null {
  if (typeof window === "undefined") return null;
  const withWebkit = window as typeof window & {
    webkitAudioContext?: typeof AudioContext;
  };
  return window.AudioContext ?? withWebkit.webkitAudioContext ?? null;
}

/**
 * Readies the audio context from a user's tap. Safe to call on every tick: it
 * makes the context once and only resumes one the browser suspended.
 */
export function unlockRestCue(): void {
  if (!restCueEnabled()) return;

  try {
    if (context === null) {
      const Context = audioContextClass();
      if (Context === null) return;
      context = new Context();
    }
    if (context.state === "suspended") void context.resume().catch(() => {});
  } catch {
    // No audio on this device; the buzz and the notification still speak.
  }
}

/** One short note, shaped so it starts and ends without a click. */
function note(audio: AudioContext, frequency: number, startsAt: number): void {
  const oscillator = audio.createOscillator();
  const gain = audio.createGain();
  oscillator.type = "sine";
  oscillator.frequency.value = frequency;
  gain.gain.setValueAtTime(0.0001, startsAt);
  gain.gain.exponentialRampToValueAtTime(0.25, startsAt + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, startsAt + 0.22);
  oscillator.connect(gain);
  gain.connect(audio.destination);
  oscillator.start(startsAt);
  oscillator.stop(startsAt + 0.25);
}

/** Plays the cue if the lifter has it on; never throws. */
export function playRestCue(): void {
  if (!restCueEnabled()) return;

  try {
    navigator.vibrate?.([180, 90, 180]);
  } catch {
    // Not supported or refused; the sound is the other half.
  }

  try {
    if (context === null || context.state !== "running") return;
    const now = context.currentTime;
    note(context, 880, now);
    note(context, 1175, now + 0.26);
  } catch {
    // A context the browser has since closed; nothing to play on.
  }
}

/** Test seam: forgets the audio context between cases. */
export function resetRestCue(): void {
  context = null;
}
