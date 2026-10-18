import { describe, expect, it } from "vitest";

import { profileToday, stalePlanDate } from "@/lib/dates/profile-today";

/**
 * "Today" as the server decides it: in the profile's zone, not the phone's.
 * The instants below sit between the two zones' midnights, which is the only
 * place the two answers differ.
 */

describe("profileToday", () => {
  // 03:30 UTC on the 26th: still the 25th in Chicago (22:30), already the 26th
  // in Tokyo (12:30) and London (04:30).
  const now = new Date("2026-08-26T03:30:00Z");

  it("reads the date in the profile's zone", () => {
    expect(profileToday("America/Chicago", now)).toBe("2026-08-25");
    expect(profileToday("Asia/Tokyo", now)).toBe("2026-08-26");
    expect(profileToday("Europe/London", now)).toBe("2026-08-26");
  });

  it("rolls over at the profile's midnight, not before", () => {
    expect(profileToday("America/Chicago", new Date("2026-08-26T04:59:59Z"))).toBe(
      "2026-08-25",
    );
    expect(profileToday("America/Chicago", new Date("2026-08-26T05:00:00Z"))).toBe(
      "2026-08-26",
    );
  });

  it("falls back to the device's date without a usable zone", () => {
    const deviceDate = new Intl.DateTimeFormat("en-CA", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);

    expect(profileToday(null, now)).toBe(deviceDate);
    expect(profileToday(undefined, now)).toBe(deviceDate);
    expect(profileToday("Not/AZone", now)).toBe(deviceDate);
  });
});

describe("stalePlanDate", () => {
  const now = new Date("2026-08-26T03:30:00Z");

  it("is null for a plan cut for today in the profile's zone", () => {
    expect(stalePlanDate("2026-08-25", "America/Chicago", now)).toBeNull();
  });

  it("names the day of a plan that is for another day", () => {
    expect(stalePlanDate("2026-08-25", "Asia/Tokyo", now)).toBe("2026-08-25");
  });

  it("cannot say without a usable zone, so never calls a plan stale", () => {
    expect(stalePlanDate("2026-01-01", null, now)).toBeNull();
    expect(stalePlanDate("2026-01-01", "Not/AZone", now)).toBeNull();
  });
});
