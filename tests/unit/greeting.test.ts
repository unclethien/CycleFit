import { describe, expect, it } from "vitest";

import { greetingFor, greetingLine } from "@/lib/today/greeting";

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

describe("the greeting line", () => {
  it("names the user when there is a name", () => {
    expect(greetingLine("Good morning", "Thien")).toBe("Good morning, Thien");
    expect(greetingLine("Good evening", "Thien")).toBe("Good evening, Thien");
  });

  it("is the bare phrase when there is not", () => {
    // Signed out or offline the session cannot be read, and a heading that
    // trails a comma is worse than one that simply greets the hour.
    expect(greetingLine("Good afternoon", null)).toBe("Good afternoon");
    expect(greetingLine("Good afternoon", "   ")).toBe("Good afternoon");
  });
});
