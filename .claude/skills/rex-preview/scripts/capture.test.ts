import { describe, expect, test } from "bun:test";
import {
  actionTitle,
  answerTitles,
  IDLE_SECONDS,
  idleSeconds,
  personTyped,
  scratchInFront,
  type Screen,
  unavailable,
  type Window,
} from "./capture.ts";
import type { Prompt } from "./scene.ts";

function makeWindow(overrides: Partial<Window> = {}): Window {
  return { owner: "Rex", pid: 1, id: 10, name: "Main - Dotfiles", bundle: "com.example.rex", bounds: { X: 0, Y: 0, Width: 800, Height: 600 }, ...overrides };
}

function makeScreen(overrides: Partial<Screen> = {}): Screen {
  return { locked: false, screen_recording: true, windows: [makeWindow()], ...overrides };
}

describe("unavailable", () => {
  test.each<{ name: string; screen: Screen; idle: number; reason: string | null }>([
    { name: "a free screen", screen: makeScreen(), idle: IDLE_SECONDS, reason: null },
    { name: "a locked screen", screen: makeScreen({ locked: true }), idle: 600, reason: "screen-locked" },
    { name: "recent input", screen: makeScreen(), idle: 3, reason: "in-use" },
    { name: "no Screen Recording grant", screen: makeScreen({ screen_recording: false }), idle: 600, reason: "no-screen-recording" },
    { name: "no Rex window", screen: makeScreen({ windows: [makeWindow({ owner: "Code" })] }), idle: 600, reason: "no-rex-window" },
  ])("$name", ({ screen, idle, reason }) => {
    expect(unavailable(screen, idle)).toBe(reason);
  });
});

test("idleSeconds converts HIDIdleTime nanoseconds", () => {
  expect(idleSeconds('    "HIDIdleTime" = 2500000000\n')).toBe(2.5);
  expect(() => idleSeconds("")).toThrow("HIDIdleTime");
});

test.each<{ name: string; idle: number; since: number; typed: boolean }>([
  { name: "idle since the script's own keystroke", idle: 1.2, since: 1.2, typed: false },
  { name: "input after the script's keystroke", idle: 0.1, since: 1.2, typed: true },
])("personTyped: $name", ({ idle, since, typed }) => {
  expect(personTyped(idle, since)).toBe(typed);
});

describe("scratchInFront", () => {
  const scratch = makeWindow({ id: 42, name: "zsh - rex-preview-1" });

  test.each<{ name: string; windows: Window[]; front: boolean }>([
    { name: "scratch window in front", windows: [scratch, makeWindow()], front: true },
    { name: "untitled palette over the scratch window", windows: [makeWindow({ id: 99, name: "" }), scratch], front: true },
    { name: "another Rex window in front", windows: [makeWindow(), scratch], front: false },
    { name: "another app in front", windows: [makeWindow({ owner: "Code" }), scratch], front: false },
  ])("$name", ({ windows, front }) => {
    expect(scratchInFront(makeScreen({ windows }), 42)).toBe(front);
  });
});

describe("actionTitle", () => {
  const stdout = JSON.stringify({ actions: [{ name: "claude_attach", kind: "lua", title: "Attach Claude Session" }, { name: "bare", kind: "lua" }] });

  test.each<{ action: string; title: string }>([
    { action: "claude_attach", title: "Attach Claude Session" },
    { action: "bare", title: "bare" },
  ])("$action types $title", ({ action, title }) => {
    expect(actionTitle(stdout, action)).toBe(title);
  });

  test("points at rex:try for an action the running config lacks", () => {
    expect(() => actionTitle(stdout, "new_picker")).toThrow("mise run rex:try");
  });
});

test("answerTitles types each answer's item title, or its id when no item matches", () => {
  const prompts: Prompt[] = [{ kind: "pick", spec: { title: "T", items: [{ id: "filter:waiting", title: "Only sessions needing input" }] } }];

  expect(answerTitles({ action: "x", answers: ["filter:waiting", "right"] }, prompts)).toEqual(["Only sessions needing input", "right"]);
});
