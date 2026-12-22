import { describe, expect, test } from "bun:test";
import { parseRecorded, sceneEnv, shownPrompt } from "./scene.ts";
import type { Prompt } from "./scene.ts";

function makePrompt(overrides: Partial<Prompt["spec"]> = {}): Prompt {
  return { kind: "pick", spec: { title: "Attach Claude Session", items: [{ id: "a", title: "A" }], ...overrides } };
}

describe("parseRecorded", () => {
  test("reads the recorded prompts and expands plain-string items", () => {
    const stdout = JSON.stringify({ prompts: [{ kind: "pick", spec: { title: "T", items: ["one", { id: "two", icon: "star" }] } }] });

    expect(parseRecorded(stdout)).toEqual([
      { kind: "pick", spec: { title: "T", items: [{ id: "one", title: "one" }, { id: "two", icon: "star" }] } },
    ]);
  });

  test("reads Lua's empty table as no prompts", () => {
    expect(parseRecorded('{"prompts":{}}')).toEqual([]);
  });

  test("rejects a prompt without a title", () => {
    expect(() => parseRecorded('{"prompts":[{"kind":"pick","spec":{}}]}')).toThrow();
  });
});

describe("shownPrompt", () => {
  const first = makePrompt({ title: "first" });
  const second = makePrompt({ title: "second" });

  test.each<{ name: string; answers?: string[]; title: string }>([
    { name: "no answers shows the first prompt", title: "first" },
    { name: "one answer shows the second prompt", answers: ["a"], title: "second" },
  ])("$name", ({ answers, title }) => {
    expect(shownPrompt({ action: "x", answers }, [first, second]).spec.title).toBe(title);
  });

  test("puts the typed text in the field", () => {
    expect(shownPrompt({ action: "x", type: "ah" }, [first]).spec.value).toBe("ah");
  });

  test("names the action when it asks fewer questions than the scene answers", () => {
    expect(() => shownPrompt({ action: "claude_attach", answers: ["a", "b"] }, [first, second])).toThrow(
      "claude_attach asked 2 question(s), and the scene shows question 3",
    );
  });
});

test("sceneEnv passes the worktree's init.lua to scene.lua", () => {
  const env = sceneEnv({ action: "claude_attach", answers: ["filter:waiting"] }, "/wt");

  expect(JSON.parse(env.REX_PREVIEW_SCENE ?? "")).toEqual({
    action: "claude_attach",
    answers: ["filter:waiting"],
    config: "/wt/rex/config/init.lua",
  });
});
