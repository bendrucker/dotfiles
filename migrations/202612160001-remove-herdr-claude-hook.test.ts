import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { sandbox } from "#harness";
import type { Sandbox } from "#harness";
import { exists } from "#migrations/migration";
import type { Context } from "#migrations/migration";
import { up } from "./202612160001-remove-herdr-claude-hook";

let box: Sandbox;

beforeEach(() => {
  box = sandbox("remove-herdr-claude-hook");
});

afterEach(() => {
  box.remove();
});

function context(): Context {
  return {
    root: box.mkdir("dotfiles"),
    home: box.mkdir("home"),
    config: box.path("home", ".config"),
    data: box.path("home", ".local", "share"),
    applications: box.mkdir("Applications"),
    installed: [box.path("dotfiles")],
    platform: "darwin",
  };
}

const HOOK = "herdr-agent-state.sh";
const HOOKS = join("home", ".claude-repo", "user", "hooks");

// ~/.claude/hooks is a link to the claude repo's user/hooks, as claude/install.sh
// lays it.
function linkHooks(): void {
  const hooks = box.mkdir("home", ".claude-repo", "user", "hooks");
  box.mkdir("home", ".claude");
  symlinkSync(hooks, box.path("home", ".claude", "hooks"));
}

describe("remove-herdr-claude-hook", () => {
  test("removes the hook from the claude repo through the hooks link", async () => {
    linkHooks();
    box.write(join(HOOKS, HOOK), "# managed by herdr\n");
    box.write(join(HOOKS, "worktree"), "keep\n");

    await up(context());

    expect(exists(box.path("home", ".claude-repo", "user", "hooks", HOOK))).toBe(false);
    expect(exists(box.path("home", ".claude-repo", "user", "hooks", "worktree"))).toBe(true);
    expect(exists(box.path("home", ".claude", "hooks"))).toBe(true);
  });

  test("a machine without the hook is not an error", async () => {
    linkHooks();

    await expect(up(context())).resolves.toBeUndefined();
  });

  test("a machine without ~/.claude is not an error", async () => {
    await expect(up(context())).resolves.toBeUndefined();
  });
});
