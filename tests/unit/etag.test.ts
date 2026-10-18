import { describe, expect, it } from "vitest";

import { etagOf, matchesIfNoneMatch } from "@/server/http/etag";

describe("etagOf", () => {
  it("is a quoted strong tag that is the same for the same bytes", () => {
    const tag = etagOf('{"a":1}');

    expect(tag).toMatch(/^"[A-Za-z0-9_-]+"$/);
    expect(etagOf('{"a":1}')).toBe(tag);
  });

  it("differs when a single character of the body differs", () => {
    expect(etagOf('{"a":1}')).not.toBe(etagOf('{"a":2}'));
  });
});

describe("matchesIfNoneMatch", () => {
  const tag = etagOf("body");

  it("matches the tag it was given", () => {
    expect(matchesIfNoneMatch(tag, tag)).toBe(true);
  });

  it("matches by the weak comparison, on either side", () => {
    expect(matchesIfNoneMatch(`W/${tag}`, tag)).toBe(true);
    expect(matchesIfNoneMatch(tag, `W/${tag}`)).toBe(true);
  });

  it("finds the tag in a list", () => {
    expect(matchesIfNoneMatch(`"other", ${tag} ,"third"`, tag)).toBe(true);
  });

  it("matches the wildcard", () => {
    expect(matchesIfNoneMatch("*", tag)).toBe(true);
  });

  it("does not match another tag, an empty header or no header", () => {
    expect(matchesIfNoneMatch(etagOf("other body"), tag)).toBe(false);
    expect(matchesIfNoneMatch("", tag)).toBe(false);
    expect(matchesIfNoneMatch(null, tag)).toBe(false);
  });

  it("does not match a tag that only contains this one", () => {
    expect(matchesIfNoneMatch(`${tag.slice(0, -1)}x"`, tag)).toBe(false);
  });
});
