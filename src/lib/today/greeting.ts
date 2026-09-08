/**
 * The greeting at the top of `/today`, decided by the device's own clock.
 *
 * Clock-injected on purpose. The screen reads the hour at render, exactly as it
 * reads the date line, because offline the profile — and with it the stored
 * timezone — is unreachable and the shell still has to render (PWA.md §2).
 * Taking the hour as an argument also lets the bucket edges be tested without a
 * fake clock.
 */

export type Greeting = "Good morning" | "Good afternoon" | "Good evening";

/** 05:00–11:59 morning, 12:00–16:59 afternoon, otherwise evening. */
export function greetingFor(hour: number): Greeting {
  if (hour >= 5 && hour < 12) return "Good morning";
  if (hour >= 12 && hour < 17) return "Good afternoon";
  return "Good evening";
}

/**
 * The heading itself.
 *
 * Signed out or offline there is no name to greet, and the bare time-of-day
 * phrase is the whole heading rather than one trailing a comma. A name that is
 * only whitespace counts as no name for the same reason.
 */
export function greetingLine(greeting: Greeting, name: string | null): string {
  const trimmed = name?.trim();
  return trimmed ? `${greeting}, ${trimmed}` : greeting;
}
