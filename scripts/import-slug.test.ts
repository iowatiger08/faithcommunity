import { describe, it, expect } from "vitest";
import { uniqueSlug } from "./import-slug";

describe("uniqueSlug", () => {
  it("keeps the slug when it is free", () => {
    expect(uniqueSlug("advent-1", "2026-11-29", new Set(["other"]))).toBe("advent-1");
  });

  it("adds the year when an earlier post has the same slug", () => {
    const taken = new Set(["lessons-and-carols-with-reflections"]);
    expect(uniqueSlug("lessons-and-carols-with-reflections", "2026-12-24", taken)).toBe(
      "lessons-and-carols-with-reflections-2026",
    );
  });

  it("adds a counter when the year-suffixed slug is also taken", () => {
    const taken = new Set(["carols", "carols-2026"]);
    expect(uniqueSlug("carols", "2026-12-24", taken)).toBe("carols-2026-2");
  });
});
