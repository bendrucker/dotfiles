import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { sandbox } from "#harness";
import type { Sandbox } from "#harness";
import { lastMessageSeconds, newestMessage } from "./claude-transcript.ts";

const NOON = "2026-01-02T12:00:00.000Z";
const NOON_SECONDS = Date.parse(NOON) / 1000;

const entry = (type: string, timestamp?: string) => JSON.stringify({ type, timestamp });

describe("newestMessage", () => {
  test.each<{ name: string; lines: string[]; expected: number | undefined }>([
    { name: "the newest of what either side said", lines: [entry("user", "2026-01-01T00:00:00Z"), entry("assistant", NOON)], expected: NOON_SECONDS },
    // An idle session keeps writing entries like these.
    { name: "no bookkeeping", lines: [entry("assistant", NOON), entry("system", "2026-02-01T00:00:00Z"), entry("bridge-session")], expected: NOON_SECONDS },
    { name: "past a line cut short", lines: ['stant","timestamp":"2026-03-01T00:00:00Z"}', entry("user", NOON)], expected: NOON_SECONDS },
    { name: "nothing from a message with no time", lines: [entry("user"), entry("user", "soon")], expected: undefined },
  ])("reads $name", ({ lines, expected }) => {
    expect(newestMessage(lines.join("\n"))).toBe(expected);
  });
});

describe("lastMessageSeconds", () => {
  let box: Sandbox;
  beforeEach(() => {
    box = sandbox("transcript");
  });
  afterEach(() => {
    box.remove();
  });

  test("finds the transcript in whichever project holds it", () => {
    box.mkdir(".claude", "projects", "-other");
    box.write(".claude/projects/-src-repo/s1.jsonl", `${entry("user", NOON)}\n`);
    expect(lastMessageSeconds(box.dir, "s1")).toBe(NOON_SECONDS);
    expect(lastMessageSeconds(box.dir, "s2")).toBeUndefined();
  });

  test("is undefined with no transcripts at all", () => {
    expect(lastMessageSeconds(box.dir, "s1")).toBeUndefined();
  });
});
