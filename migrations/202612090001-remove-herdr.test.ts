import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { sandbox } from "#harness";
import type { Sandbox } from "#harness";
import { exists } from "#migrations/migration";
import type { Context } from "#migrations/migration";
import { up } from "./202612090001-remove-herdr";

let box: Sandbox;
let path: string | undefined;

beforeEach(() => {
  box = sandbox("remove-herdr");
  path = process.env.PATH;
  process.env.PATH = box.bin;
  box.stub("ps", 'echo "$PS_OUT"');
  process.env.PS_OUT = "/usr/sbin/sshd\n/bin/zsh";
});

afterEach(() => {
  process.env.PATH = path;
  delete process.env.PS_OUT;
  box.remove();
});

function context(): Context {
  return {
    root: box.dir,
    home: box.mkdir("home"),
    config: box.path("home", ".config"),
    data: box.path("home", ".local", "share"),
    applications: box.mkdir("Applications"),
    installed: [box.mkdir("installed")],
    platform: "darwin",
  };
}

const LOCK = ["home", ".config", "nvim", "nvim-pack-lock.json"];

function seed(): void {
  box.mkdir("home", ".local", "bin");
  for (const name of ["herdr", "herdr-core"]) {
    box.write(`home/.local/bin/${name}`, "");
  }
  symlinkSync(box.path("home", ".local", "bin", "herdr-core"), box.path("home", ".local", "bin", "hc"));
  box.mkdir("home", "Applications", "Herdr.app");
  box.mkdir("home", ".config", "herdr", "plugins");
  box.mkdir("home", ".config", "herdr-app");
  for (const dir of ["herdr", "herdr-core", "herdr-nvim"]) {
    box.mkdir("home", ".local", "state", dir);
  }
  box.mkdir("home", ".local", "share", "nvim", "site", "pack", "core", "opt", "herdr-nvim");
  box.mkdir("home", ".config", "nvim");
  writeFileSync(box.path(...LOCK), JSON.stringify({ plugins: { "herdr-nvim": { rev: "a" }, "lualine.nvim": { rev: "b" } } }));
  box.mkdir("home", ".claude", "hooks");
  box.write("home/.claude/hooks/herdr-agent-state.sh", "");
  box.mkdir("home", ".herdr", "worktrees");
}

describe("remove-herdr", () => {
  test("removes binaries, the app, config, state, the nvim plugin, and the hook", async () => {
    seed();
    await up(context());

    for (const gone of [
      [".local", "bin", "herdr"],
      [".local", "bin", "herdr-core"],
      [".local", "bin", "hc"],
      ["Applications", "Herdr.app"],
      [".config", "herdr"],
      [".config", "herdr-app"],
      [".local", "state", "herdr-core"],
      [".local", "state", "herdr-nvim"],
      [".local", "share", "nvim", "site", "pack", "core", "opt", "herdr-nvim"],
      [".claude", "hooks", "herdr-agent-state.sh"],
      [".herdr"],
    ]) {
      expect(exists(box.path("home", ...gone))).toBe(false);
    }
    expect(JSON.parse(readFileSync(box.path(...LOCK), "utf8"))).toEqual({ plugins: { "lualine.nvim": { rev: "b" } } });
    expect(exists(box.path("home", ".claude", "hooks"))).toBe(true);
  });

  test("keeps an hc that is not herdr-core's", async () => {
    box.mkdir("home", ".local", "bin");
    box.write("home/.local/bin/other-hc", "");
    symlinkSync(box.path("home", ".local", "bin", "other-hc"), box.path("home", ".local", "bin", "hc"));
    await up(context());
    expect(exists(box.path("home", ".local", "bin", "hc"))).toBe(true);
  });

  test("keeps worktrees herdr made", async () => {
    seed();
    box.mkdir("home", ".herdr", "worktrees", "repo", "feature");
    await up(context());
    expect(exists(box.path("home", ".herdr", "worktrees", "repo", "feature"))).toBe(true);
  });

  test("refuses while a herdr server runs, removing nothing", async () => {
    seed();
    process.env.PS_OUT = "/bin/zsh\n/Users/ben/.local/bin/herdr";
    await expect(up(context())).rejects.toThrow("herdr is still running");
    expect(exists(box.path("home", ".local", "bin", "herdr"))).toBe(true);
  });
});
