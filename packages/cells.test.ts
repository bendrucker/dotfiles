import { describe, expect, test } from "bun:test";
import { columns, truncate } from "#cells";

describe("truncate", () => {
  test.each<{ name: string; text: string; width: number; out: string }>([
    { name: "fits", text: "short", width: 5, out: "short" },
    { name: "cut with an ellipsis", text: "a longer title", width: 8, out: "a longe…" },
    { name: "wide characters count double", text: "日本語のタイトル", width: 7, out: "日本語…" },
    { name: "no room leaves nothing, not an ellipsis wider than the cell", text: "abc", width: 0, out: "" },
  ])("$name", ({ text, width, out }) => {
    expect(truncate(text, width)).toBe(out);
  });
});

describe("columns", () => {
  test("shrinks only the flex column to fit the width", () => {
    const lines = columns([["#1", "a title long enough to need cutting down", "branch"], ["#22", "short", "b"]], 40, 1);
    expect(lines).toEqual(["  #1   a title long enough to n…  branch", "  #22  short                      b"]);
    for (const line of lines) {
      expect(Bun.stringWidth(line)).toBeLessThanOrEqual(40);
    }
  });
});
