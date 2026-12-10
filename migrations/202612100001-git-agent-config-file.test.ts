import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { sandbox, type Sandbox } from "#harness";
import { type Context, exists } from "#migrations/migration";
import { up } from "./202612100001-git-agent-config-file";

let box: Sandbox;

beforeEach(() => {
  box = sandbox("git-agent-config-file");
});

afterEach(() => {
  box.remove();
});

function context(): Context {
  const home = box.mkdir("home");
  return {
    root: box.dir,
    home,
    config: box.path("home", ".config"),
    data: box.path("home", ".local", "share"),
    applications: box.mkdir("Applications"),
    installed: [box.mkdir("installed")],
    platform: "darwin",
  };
}

describe("git-agent-config-file", () => {
  test("removes the generated config.agent and its per-org files", async () => {
    const ctx = context();
    box.write("home/.config/git/config.agent", "# Written by git/install-agent-signing. Claude Code sessions include it\n");
    box.write("home/.config/git/agent-identities/0", "[committer]\n  email = me@work.example\n");

    await up(ctx);

    expect(exists(box.path("home/.config/git/config.agent"))).toBe(false);
    expect(exists(box.path("home/.config/git/agent-identities"))).toBe(false);
  });

  test("leaves a config.agent the installer did not write", async () => {
    const ctx = context();
    box.write("home/.config/git/config.agent", "[user]\n  name = Me\n");

    await up(ctx);

    expect(exists(box.path("home/.config/git/config.agent"))).toBe(true);
  });
});
