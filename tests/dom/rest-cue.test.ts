import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  playRestCue,
  resetRestCue,
  restCueEnabled,
  setRestCueEnabled,
  unlockRestCue,
} from "@/lib/workouts/rest-cue";

/**
 * The cue that says a rest is over, against a stand-in for the browser's audio.
 *
 * What matters is when it speaks and when it stays quiet: never before the page
 * has had a tap to unlock audio with, never when the lifter turned it off, and
 * never by throwing into the timer that called it.
 */

type FakeContext = {
  state: "running" | "suspended" | "interrupted";
  currentTime: number;
  destination: object;
  resume: ReturnType<typeof vi.fn>;
  createOscillator: ReturnType<typeof vi.fn>;
  createGain: ReturnType<typeof vi.fn>;
};

let contexts: FakeContext[];
let notes: number;

function installAudio(state: FakeContext["state"] = "running"): void {
  contexts = [];
  notes = 0;
  class FakeAudioContext {
    constructor() {
      const context: FakeContext = {
        state,
        currentTime: 1,
        destination: {},
        resume: vi.fn(() => {
          context.state = "running";
          return Promise.resolve();
        }),
        createOscillator: vi.fn(() => {
          notes += 1;
          return {
            type: "sine",
            frequency: { value: 0 },
            connect: vi.fn(),
            start: vi.fn(),
            stop: vi.fn(),
          };
        }),
        createGain: vi.fn(() => ({
          gain: {
            setValueAtTime: vi.fn(),
            exponentialRampToValueAtTime: vi.fn(),
          },
          connect: vi.fn(),
        })),
      };
      contexts.push(context);
      return context as unknown as FakeAudioContext;
    }
  }
  vi.stubGlobal("AudioContext", FakeAudioContext);
  Object.defineProperty(window, "AudioContext", {
    value: FakeAudioContext,
    configurable: true,
  });
}

beforeEach(() => {
  window.localStorage.clear();
  resetRestCue();
  navigator.vibrate = vi.fn(() => true);
});

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(window, "AudioContext");
  Reflect.deleteProperty(navigator, "vibrate");
});

describe("the setting", () => {
  it("reads as on until the lifter turns it off", () => {
    expect(restCueEnabled()).toBe(true);

    setRestCueEnabled(false);
    expect(restCueEnabled()).toBe(false);

    setRestCueEnabled(true);
    expect(restCueEnabled()).toBe(true);
  });

  it("reads as on when storage refuses to answer", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });

    expect(restCueEnabled()).toBe(true);
    vi.restoreAllMocks();
  });
});

describe("playing the cue", () => {
  it("buzzes and plays two notes on an unlocked context", () => {
    installAudio();
    unlockRestCue();

    playRestCue();

    expect(navigator.vibrate).toHaveBeenCalledTimes(1);
    expect(notes).toBe(2);
  });

  it("stays silent, buzz included, when the lifter turned it off", () => {
    installAudio();
    unlockRestCue();
    setRestCueEnabled(false);

    playRestCue();

    expect(navigator.vibrate).not.toHaveBeenCalled();
    expect(notes).toBe(0);
  });

  it("does not play sound on a page that never had a tap to unlock audio with", () => {
    installAudio();

    playRestCue();

    expect(contexts).toHaveLength(0);
    expect(notes).toBe(0);
    expect(navigator.vibrate).toHaveBeenCalledTimes(1);
  });

  it("does not play sound on a context the browser still holds suspended", () => {
    installAudio("suspended");
    contexts[0]?.resume.mockImplementation(() => new Promise(() => {}));
    unlockRestCue();
    contexts[0]!.resume.mockImplementation(() => new Promise(() => {}));
    contexts[0]!.state = "suspended";

    playRestCue();

    expect(notes).toBe(0);
  });

  it("resumes a context WebKit parked as interrupted, and plays once it runs", async () => {
    installAudio("interrupted");
    unlockRestCue();
    // A lock or an app switch parks it again between the tap and the cue.
    contexts[0]!.state = "interrupted";
    contexts[0]!.resume.mockClear();

    playRestCue();
    await Promise.resolve();
    await Promise.resolve();

    expect(contexts[0]?.resume).toHaveBeenCalledTimes(1);
    expect(notes).toBe(2);
  });

  it("plays nothing, and does not throw, when the browser refuses to resume", async () => {
    installAudio();
    unlockRestCue();
    contexts[0]!.state = "interrupted";
    contexts[0]!.resume.mockImplementation(() => Promise.reject(new Error("refused")));

    expect(() => playRestCue()).not.toThrow();
    await Promise.resolve();
    await Promise.resolve();

    expect(notes).toBe(0);
  });

  it("never throws, whatever the browser does", () => {
    installAudio();
    unlockRestCue();
    navigator.vibrate = vi.fn(() => {
      throw new Error("refused");
    });
    contexts[0]!.createOscillator.mockImplementation(() => {
      throw new Error("closed");
    });

    expect(() => playRestCue()).not.toThrow();
  });

  it("is silent on a device with neither audio nor vibration", () => {
    Reflect.deleteProperty(navigator, "vibrate");

    expect(() => {
      unlockRestCue();
      playRestCue();
    }).not.toThrow();
  });
});

describe("unlocking", () => {
  it("makes one context however many ticks call it, and resumes a suspended one", () => {
    installAudio("suspended");

    unlockRestCue();
    unlockRestCue();

    expect(contexts).toHaveLength(1);
    expect(contexts[0]?.resume).toHaveBeenCalled();
  });

  it("resumes an interrupted context when the page comes back to the front", () => {
    installAudio();
    unlockRestCue();
    contexts[0]!.state = "interrupted";
    contexts[0]!.resume.mockClear();

    document.dispatchEvent(new Event("visibilitychange"));

    expect(contexts[0]?.resume).toHaveBeenCalledTimes(1);
  });

  it("makes nothing while the cue is off", () => {
    installAudio();
    setRestCueEnabled(false);

    unlockRestCue();

    expect(contexts).toHaveLength(0);
  });
});
