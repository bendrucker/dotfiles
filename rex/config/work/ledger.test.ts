import { afterEach, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { sandbox } from "#harness";
import type { Sandbox } from "#harness";
import { claim, readLedger } from "./ledger";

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
  await claim(file, "a", "https://x/1", ["a", "b"]);
  await claim(file, "b", "https://x/2", ["a", "b"]);
  await claim(file, "a", "https://x/3", ["a"]);
  expect(await readLedger(file)).toEqual({ a: "https://x/3" });
});
