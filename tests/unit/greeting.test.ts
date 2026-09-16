import { describe, expect, it } from "vitest";

import { greetingFor, greetingParts } from "@/lib/today/greeting";

describe("the time-of-day greeting", () => {
  it("says morning from 05:00 until noon", () => {
    expect(greetingFor(5)).toBe("Good morning");
    expect(greetingFor(8)).toBe("Good morning");
    expect(greetingFor(11)).toBe("Good morning");
  });

  it("says afternoon from noon until 17:00", () => {
    expect(greetingFor(12)).toBe("Good afternoon");
    expect(greetingFor(16)).toBe("Good afternoon");
  });

  it("says evening for the rest of the day", () => {
    expect(greetingFor(17)).toBe("Good evening");
    expect(greetingFor(23)).toBe("Good evening");
    expect(greetingFor(0)).toBe("Good evening");
    expect(greetingFor(4)).toBe("Good evening");
  });
});

describe("the greeting's two parts", () => {
  it("carries the comma on the phrase and the name beside it", () => {
    // The comma belongs to the phrase because it exists only to introduce the
    // name.
    expect(greetingParts("Good morning", "Thien")).toEqual({
      phrase: "Good morning,",
      name: "Thien",
    });
    expect(greetingParts("Good evening", "Thien")).toEqual({
      phrase: "Good evening,",
      name: "Thien",
    });
  });

  it("trims the name before deciding there is one", () => {
    expect(greetingParts("Good morning", "  Thien  ")).toEqual({
      phrase: "Good morning,",
      name: "Thien",
    });
  });

  it("is the bare phrase when there is no name", () => {
    // Signed out or offline the session cannot be read, and a heading that
    // trails a comma is worse than one that simply greets the hour.
    expect(greetingParts("Good afternoon", null)).toEqual({
      phrase: "Good afternoon",
      name: null,
    });
    expect(greetingParts("Good afternoon", "   ")).toEqual({
      phrase: "Good afternoon",
      name: null,
    });
  });
});
