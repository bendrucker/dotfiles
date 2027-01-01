import { afterEach, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { run, sandbox, stubGum } from "#harness";
import type { Sandbox } from "#harness";
import { thingsStub } from "#harness/things";

const script = join(import.meta.dir, "session-index-refresh");
const REFRESH = "repo/plugins/observability/skills/session/scripts/refresh.ts";

let box: Sandbox;

beforeEach(() => {
  box = sandbox("session-index-refresh");
  stubGum(box);
  box.stub("things", thingsStub(box.path("todos")));
  box.stub("scutil", String.raw`printf '%s\n' Testbox`);
  box.stub("ioreg", `printf '"IOPlatformUUID" = "%s"\\n' 0000-TEST`);
});

afterEach(() => box.remove());

function refresh(...args: string[]) {
  return run([script, ...args], {
    path: [box.bin],
    env: {
      CLAUDE_REPO_HOME: box.path("repo"),
      XDG_STATE_HOME: box.path("state"),
    },
  });
}

test("skips a clone without the session skill", () => {
  expect(refresh().status).toBe(0);
  expect(box.read("todos")).toBe("");
});

test("runs refresh.ts --refresh past the stamp and clears the latch", () => {
  box.write(REFRESH, "console.log(process.argv.slice(2).join(' '));");
  const result = refresh();
  expect(result.status).toBe(0);
  expect(result.stdout).toContain("--refresh");
  expect(box.read("state/dotfiles/session-index-refresh.status")).toBe("ok\n");
});

test("runs refresh.ts --compact under --compact and clears its own latch", () => {
  box.write(REFRESH, "console.log(process.argv.slice(2).join(' '));");
  const result = refresh("--compact");
  expect(result.status).toBe(0);
  expect(result.stdout).toContain("--compact");
  expect(box.read("state/dotfiles/session-index-compact.status")).toBe("ok\n");
});

test("files a to-do when the refresh fails", () => {
  box.write(REFRESH, "console.error('disk full'); process.exit(1);");
  expect(refresh().status).toBe(1);
  expect(box.read("todos")).toContain("Session index refresh failed");
});

test("files a to-do when the compaction fails", () => {
  box.write(REFRESH, "console.error('disk full'); process.exit(1);");
  expect(refresh("--compact").status).toBe(1);
  expect(box.read("todos")).toContain("Session index compaction failed");
});
