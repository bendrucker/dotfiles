import { afterEach, beforeEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { must, sandbox } from "#harness";
import type { Sandbox } from "#harness";
import { isSaved } from "./claude-session.ts";

let box: Sandbox;
let repo: string;

beforeEach(() => {
  box = sandbox("claude-session");
  repo = box.mkdir("repo");
  must(["git", "init", "-q", "-b", "main", repo]);
  commit();
  must(["git", "-C", repo, "update-ref", "refs/remotes/origin/main", "HEAD"]);
});

afterEach(() => {
  box.remove();
});

function commit(): void {
  must(["git", "-C", repo, "-c", "user.name=t", "-c", "user.email=t@t.test", "commit", "-q", "--allow-empty", "-m", "x"]);
}

test.each<{ name: string; change: () => void; saved: boolean }>([
  { name: "a pushed, clean tree", change: () => undefined, saved: true },
  { name: "an untracked file", change: () => writeFileSync(join(repo, "new"), ""), saved: false },
  { name: "an unpushed commit", change: commit, saved: false },
  { name: "a tree that is gone", change: () => box.remove(), saved: false },
])("isSaved is $saved for $name", async ({ change, saved }) => {
  change();
  expect(await isSaved(repo)).toBe(saved);
});
