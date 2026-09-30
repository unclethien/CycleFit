import { describe, expect, it } from "vitest";

import {
  demoVideoLabel,
  playableDemoVideos,
  safeYoutubeUrl,
  youtubeSearchUrl,
} from "@/lib/exercises/youtube-links";

describe("youtubeSearchUrl", () => {
  it("searches YouTube for the exercise by name", () => {
    const url = new URL(youtubeSearchUrl("Goblet Squat"));

    expect(url.origin).toBe("https://www.youtube.com");
    expect(url.pathname).toBe("/results");
    expect(url.searchParams.get("search_query")).toBe("Goblet Squat exercise");
  });

  it("encodes names with punctuation so the query survives intact", () => {
    const url = youtubeSearchUrl("Farmer's Carry & Hold (45°)");

    // Nothing in the name may break out of the one parameter.
    expect([...new URL(url).searchParams.keys()]).toEqual(["search_query"]);
    expect(new URL(url).searchParams.get("search_query")).toBe(
      "Farmer's Carry & Hold (45°) exercise",
    );
  });

  it("drops stray whitespace around the name", () => {
    const url = new URL(youtubeSearchUrl("  Bird Dog \n"));

    expect(url.searchParams.get("search_query")).toBe("Bird Dog exercise");
  });
});

describe("safeYoutubeUrl", () => {
  it("keeps the workbook's short links, tracking parameter and all", () => {
    expect(safeYoutubeUrl("https://youtu.be/ncpMkhXAykg?si=a_b3ot2rsThtz4DE")).toBe(
      "https://youtu.be/ncpMkhXAykg?si=a_b3ot2rsThtz4DE",
    );
    expect(safeYoutubeUrl("https://www.youtube.com/watch?v=5jDEulwWs04")).toBe(
      "https://www.youtube.com/watch?v=5jDEulwWs04",
    );
  });

  it("refuses anything that is not an https YouTube address", () => {
    expect(safeYoutubeUrl("javascript:alert(1)")).toBeNull();
    expect(safeYoutubeUrl("http://youtu.be/5jDEulwWs04")).toBeNull();
    expect(safeYoutubeUrl("https://youtube.com.evil.test/watch?v=x")).toBeNull();
    expect(safeYoutubeUrl("https://vimeo.com/1")).toBeNull();
    expect(safeYoutubeUrl("not a url")).toBeNull();
  });
});

describe("playableDemoVideos", () => {
  it("orders by catalog position and drops unusable and repeated links", () => {
    expect(
      playableDemoVideos([
        { url: "https://youtu.be/in-depth", position: 2 },
        { url: "javascript:alert(1)", position: 3 },
        { url: "https://youtu.be/demo", position: 1 },
        { url: "https://youtu.be/demo", position: 4 },
      ]),
    ).toEqual([
      { url: "https://youtu.be/demo", position: 1 },
      { url: "https://youtu.be/in-depth", position: 2 },
    ]);
  });
});

describe("demoVideoLabel", () => {
  it("names the workbook's two columns and anything else plainly", () => {
    expect(demoVideoLabel(1)).toBe("Watch demo");
    expect(demoVideoLabel(2)).toBe("Watch in-depth");
    expect(demoVideoLabel(5)).toBe("Watch video");
  });
});
