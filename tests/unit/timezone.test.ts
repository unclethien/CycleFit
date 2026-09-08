import { describe, expect, it } from "vitest";

import {
  deviceTimeZone,
  isValidTimeZone,
  listTimeZones,
  timezoneSchema,
} from "@/lib/profile/timezone";

/**
 * The zone contract, checked without a database.
 *
 * The claim that matters: validation is construction-based, not
 * membership-based. `Intl.supportedValuesOf("timeZone")` leaves out ids the
 * same runtime will happily construct — which ones depends on its ICU — so a
 * device reporting one would be refused by a list check, and refusing the
 * user's own device zone would leave them on the wrong day with no way to fix
 * it. Everything the validator accepts must be something the planner can do
 * date math with, which is exactly what construction proves.
 */

/**
 * An id the runtime will construct but does not list.
 *
 * Which ids those are moves with ICU — Node 24 lists `Asia/Calcutta` but not
 * the older links below — so the alias is discovered rather than hard-coded.
 * The point of the case is the class of value, not the particular id.
 */
const UNLISTED_ALIAS = ["US/Central", "Japan", "GMT", "Zulu"].find(
  (id) => !Intl.supportedValuesOf("timeZone").includes(id),
);

describe("isValidTimeZone", () => {
  it("accepts a canonical id", () => {
    expect(isValidTimeZone("America/Chicago")).toBe(true);
    expect(isValidTimeZone("Asia/Kolkata")).toBe(true);
    expect(isValidTimeZone("UTC")).toBe(true);
  });

  it("accepts an alias the canonical list omits", () => {
    // The kind of id a real device may report; a list check would refuse it.
    expect(UNLISTED_ALIAS).toBeDefined();
    expect(isValidTimeZone(UNLISTED_ALIAS as string)).toBe(true);
  });

  it("refuses anything date math would throw on", () => {
    expect(isValidTimeZone("Mars/Olympus_Mons")).toBe(false);
    expect(isValidTimeZone("not a zone")).toBe(false);
    expect(isValidTimeZone("")).toBe(false);
    expect(isValidTimeZone("   ")).toBe(false);
  });
});

describe("timezoneSchema", () => {
  it("trims and keeps a usable id", () => {
    expect(timezoneSchema.parse("  Europe/Berlin  ")).toBe("Europe/Berlin");
  });

  it("refuses garbage with a message a form can show", () => {
    const result = timezoneSchema.safeParse("Nowhere/Nothing");
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe(
      "That is not a time zone this device recognises.",
    );
  });

  it("refuses an id too long to be one", () => {
    expect(timezoneSchema.safeParse("A/".repeat(80)).success).toBe(false);
  });
});

describe("listTimeZones", () => {
  it("offers the canonical list", () => {
    const list = listTimeZones();
    expect(list).toContain("America/Chicago");
    expect(list).toContain("Europe/Berlin");
    expect(list.length).toBeGreaterThan(100);
  });

  it("carries the current value even when the canonical list omits it", () => {
    const list = listTimeZones(UNLISTED_ALIAS);
    expect(list[0]).toBe(UNLISTED_ALIAS);
    expect(list.filter((id) => id === UNLISTED_ALIAS)).toHaveLength(1);
  });

  it("does not duplicate a current value the list already has", () => {
    const list = listTimeZones("America/Chicago");
    expect(list.filter((id) => id === "America/Chicago")).toHaveLength(1);
  });

  it("tolerates no current value at all", () => {
    expect(listTimeZones(null)).toEqual(listTimeZones());
    expect(listTimeZones("")).toEqual(listTimeZones());
  });
});

describe("deviceTimeZone", () => {
  it("reports a zone the validator would accept", () => {
    const zone = deviceTimeZone();
    expect(zone).not.toBeNull();
    expect(isValidTimeZone(zone as string)).toBe(true);
  });
});
