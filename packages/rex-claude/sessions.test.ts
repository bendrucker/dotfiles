import { describe, expect, test } from "bun:test";
import { makeAgent, makePane } from "./fixtures";
import { showsAgent, statusOf } from "./sessions";
import type { Agent, Pane, Status } from "./sessions";

describe("showsAgent", () => {
  test.each<{ name: string; pane: Partial<Pane>; agent: Partial<Agent>; shows: boolean }>([
    { name: "interactive session by pid", pane: { pid: 42 }, agent: { kind: "interactive", pid: 42 }, shows: true },
    { name: "another pid", pane: { pid: 43 }, agent: { kind: "interactive", pid: 42 }, shows: false },
    { name: "attach by short id", pane: { args: "claude attach cf37276a" }, agent: {}, shows: true },
    { name: "attach by full path and name", pane: { args: "/usr/local/bin/claude attach fix-thing" }, agent: {}, shows: true },
    { name: "attach by session id prefix", pane: { args: "claude attach cf37" }, agent: {}, shows: true },
    { name: "attach to another session", pane: { args: "claude attach 0000aaaa" }, agent: {}, shows: false },
    { name: "a shell", pane: { pid: 7, args: "-zsh" }, agent: {}, shows: false },
  ])("$name", ({ pane, agent, shows }) => {
    expect(showsAgent(makePane(pane), makeAgent(agent))).toBe(shows);
  });
});

describe("statusOf", () => {
  test.each<{ name: string; agent: Partial<Agent>; status: Status }>([
    {
      name: "a permission prompt",
      agent: { state: "blocked", status: "waiting", waitingFor: "permission prompt" },
      status: { group: "waiting", text: "needs input: permission prompt" },
    },
    { name: "blocked with no reason", agent: { state: "blocked", status: undefined }, status: { group: "waiting", text: "needs input" } },
    { name: "a failed run", agent: { state: "failed", status: undefined }, status: { group: "failed", text: "failed" } },
    { name: "a busy interactive session", agent: { state: undefined, status: "busy" }, status: { group: "working", text: "working" } },
    { name: "a finished run", agent: { state: "done", status: "idle" }, status: { group: "done", text: "done" } },
    { name: "a stopped run", agent: { state: "stopped", status: undefined }, status: { group: "done", text: "stopped" } },
    { name: "an idle interactive session", agent: { state: undefined, status: "idle" }, status: { group: "idle", text: "idle" } },
  ])("$name", ({ agent, status }) => {
    expect(statusOf(makeAgent(agent))).toEqual(status);
  });
});
