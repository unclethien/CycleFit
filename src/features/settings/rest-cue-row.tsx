"use client";

import { useSyncExternalStore } from "react";

import { Row, Switch } from "@/components/nx";
import {
  restCueEnabled,
  setRestCueEnabled,
  subscribeRestCue,
  unlockRestCue,
} from "@/lib/workouts/rest-cue";

/**
 * Whether the page makes a sound and buzzes when a rest ends.
 *
 * Kept on this device and not in the profile: a speaker and a vibration motor
 * belong to a phone, so the saved form never carries it and a save never
 * rewrites it. It reads as on until the device has been asked.
 * Turning it on is a tap, which is also what lets the browser play the sound
 * later (`rest-cue.ts`).
 */
export function RestCueRow() {
  // The server and the first client render say on; the device's answer follows.
  const enabled = useSyncExternalStore(subscribeRestCue, restCueEnabled, () => true);

  return (
    <Row
      icon="timer"
      title="Rest-over sound and buzz"
      subtitle="Plays when a rest ends while the app is open. This device only. An iPhone's silent switch mutes the sound, and iPhones do not buzz."
    >
      <Switch
        checked={enabled}
        aria-label="Rest-over sound and buzz"
        data-testid="preferences-rest-cue"
        onChange={(checked) => {
          setRestCueEnabled(checked);
          if (checked) unlockRestCue();
        }}
      />
    </Row>
  );
}
