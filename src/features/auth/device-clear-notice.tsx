/**
 * What the login screen says after "Sign out and clear this device" ended the
 * session but could not confirm the device was cleared.
 *
 * The sign-out names the outcome in the login address; the login page reads it
 * back. Only the two fixed values below are ever recognised, and the text shown
 * is this module's own: nothing from the address is rendered. A clean sign-out
 * adds nothing to the address at all.
 *
 * No `"use client"`: the login page (a Server Component) parses the flag and
 * the sign-out helper (client code) writes it, so both import this module.
 */

export const DEVICE_CLEAR_PARAM = "device-clear";

/** The two outcomes worth telling the next screen about. */
export type DeviceClearFlag = "failed" | "timed-out";

const FLAGS: readonly DeviceClearFlag[] = ["failed", "timed-out"];

/**
 * The flag a search-params value names, or null for anything else: absent,
 * repeated, or any value not on the list.
 */
export function deviceClearFlag(value: unknown): DeviceClearFlag | null {
  return FLAGS.find((flag) => flag === value) ?? null;
}

/** Where a sign-out lands, with the outcome named only when it went wrong. */
export function loginPathAfterSignOut(
  base: string,
  flag: DeviceClearFlag | null,
): string {
  return flag === null ? base : `${base}?${DEVICE_CLEAR_PARAM}=${flag}`;
}

const MESSAGES: Record<DeviceClearFlag, string> = {
  failed:
    "You're signed out, but CycleFit couldn't remove its data, so your workouts and history may still be on this device. To remove them, sign in and choose Sign out and clear this device again, or clear this site's data in your browser settings.",
  // The delete stays queued in the browser and finishes once whatever held
  // the database lets go of it, usually another open tab of the app.
  "timed-out":
    "You're signed out, but removing CycleFit's data was still waiting, so your workouts and history may still be on this device. Close any other CycleFit tabs or windows and it finishes on its own. If it does not, sign in and choose Sign out and clear this device again, or clear this site's data in your browser settings.",
};

export function DeviceClearNotice({ flag }: { flag: DeviceClearFlag }) {
  return (
    <p
      role="status"
      className="nx-box-foot"
      data-tone="error"
      data-testid="device-clear-notice"
    >
      {MESSAGES[flag]}
    </p>
  );
}
