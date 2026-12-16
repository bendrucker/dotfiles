import { afterEach, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { sandbox } from "#harness";
import type { Sandbox } from "#harness";
import { claim, dispatchFile, readDispatches, readLedger } from "./ledger";

let box: Sandbox;
let file: string;

beforeEach(() => {
  box = sandbox("rex-work-ledger");
  file = join(box.dir, "state", "links.json");
});

afterEach(() => box.remove());

test("a missing ledger reads as empty", async () => {
  expect(await readLedger(file)).toEqual({});
});

test("a malformed ledger reads as empty", async () => {
  await Bun.write(file, "[1, 2]");
  expect(await readLedger(file)).toEqual({});
});

test("a claim replaces the agent's task and drops sessions that are gone", async () => {
  await claim(file, "claude:a", "https://x/1", ["claude:a", "claude:b"]);
  await claim(file, "claude:b", "https://x/2", ["claude:a", "claude:b"]);
  await claim(file, "claude:a", "https://x/3", ["claude:a"]);
  expect(await readLedger(file)).toEqual({ "claude:a": "https://x/3" });
});

test("dispatch rows link by key, the latest wins, and rows without a key or task URL are skipped", async () => {
  const rows = [
    { key: "claude:a", taskUrl: "https://x/1", outcome: "dispatched" },
    { key: "claude:b", outcome: "dispatched" },
    { task: "old row before keys", taskUrl: "https://x/9" },
    { event: "closed", session: "a" },
    { key: "claude:a", taskUrl: "https://x/2", outcome: "dispatched" },
  ];
  await Bun.write(file, `${rows.map((row) => JSON.stringify(row)).join("\n")}\nnot json\n`);
  expect(await readDispatches(file)).toEqual({ "claude:a": "https://x/2" });
});

test("a missing dispatch ledger reads as empty", async () => {
  expect(await readDispatches(file)).toEqual({});
});

test.each<{ name: string; env: Record<string, string>; path: string }>([
  { name: "XDG_STATE_HOME", env: { XDG_STATE_HOME: "/s" }, path: "/s/dispatch-agent/dispatches.jsonl" },
  { name: "an empty XDG_STATE_HOME", env: { XDG_STATE_HOME: "" }, path: "/.local/state/dispatch-agent/dispatches.jsonl" },
])("the dispatch ledger under $name", ({ env, path }) => {
  expect(dispatchFile(env).endsWith(path)).toBe(true);
});
