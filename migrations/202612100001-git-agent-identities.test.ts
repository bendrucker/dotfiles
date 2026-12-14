import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { sandbox } from "#harness";
import type { Sandbox } from "#harness";
import { exists } from "#migrations/migration";
import type { Context } from "#migrations/migration";
import { up } from "./202612100001-git-agent-identities";

let box: Sandbox;

beforeEach(() => {
  box = sandbox("git-agent-identities");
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

describe("git-agent-identities", () => {
  test("removes the per-org committer files and keeps config.agent", async () => {
    const ctx = context();
    box.write("home/.config/git/config.agent", "[committer]\n  email = me+studio@example.com\n");
    box.write("home/.config/git/agent-identities/0", "[committer]\n  email = me@work.example\n");

    await up(ctx);

    expect(exists(box.path("home/.config/git/agent-identities"))).toBe(false);
    expect(exists(box.path("home/.config/git/config.agent"))).toBe(true);
  });
});
