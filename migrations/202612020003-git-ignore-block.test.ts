import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { lstatSync, symlinkSync, writeFileSync } from "node:fs";
import { sandbox } from "#harness";
import type { Sandbox } from "#harness";
import { exists } from "#migrations/migration";
import type { Context } from "#migrations/migration";
import { up } from "./202612020003-git-ignore-block";

let box: Sandbox;

beforeEach(() => {
  box = sandbox("git-ignore-block");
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

describe("git-ignore-block", () => {
  test("removes the link into the dotfiles tree", async () => {
    const ctx = context();
    box.mkdir("installed", "git");
    box.write("installed/git/ignore", "tmp/\n");
    box.mkdir("home", ".config", "git");
    symlinkSync(box.path("installed", "git", "ignore"), box.path("home", ".config", "git", "ignore"));

    await up(ctx);

    expect(exists(box.path("home", ".config", "git", "ignore"))).toBe(false);
    expect(exists(box.path("installed", "git", "ignore"))).toBe(true);
  });

  test("leaves a regular file, which already holds the block", async () => {
    const ctx = context();
    box.mkdir("home", ".config", "git");
    writeFileSync(box.path("home", ".config", "git", "ignore"), "local/\n");

    await up(ctx);

    expect(lstatSync(box.path("home", ".config", "git", "ignore")).isFile()).toBe(true);
  });

  test("leaves a link someone pointed elsewhere", async () => {
    const ctx = context();
    box.write("elsewhere", "");
    box.mkdir("home", ".config", "git");
    symlinkSync(box.path("elsewhere"), box.path("home", ".config", "git", "ignore"));

    await up(ctx);

    expect(lstatSync(box.path("home", ".config", "git", "ignore")).isSymbolicLink()).toBe(true);
  });
});
