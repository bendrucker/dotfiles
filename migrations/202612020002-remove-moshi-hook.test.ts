import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { symlinkSync, writeFileSync } from "node:fs";
import { sandbox } from "#harness";
import type { Sandbox } from "#harness";
import { exists } from "#migrations/migration";
import type { Context } from "#migrations/migration";
import { up } from "./202612020002-remove-moshi-hook";

let box: Sandbox;

beforeEach(() => {
  box = sandbox("remove-moshi-hook");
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

// No brew or moshi-hook on PATH, so only the file cleanup runs.
async function withoutBrew(body: () => Promise<void>): Promise<void> {
  const path = process.env.PATH;
  process.env.PATH = "";
  try {
    await body();
  } finally {
    process.env.PATH = path;
  }
}

describe("remove-moshi-hook", () => {
  test("removes the config link, pairing state, plugin dir, and skill", async () => {
    const ctx = context();
    box.mkdir("installed", "moshi");
    box.write("installed/moshi/config.toml", "");
    box.mkdir("home", ".config", "moshi");
    symlinkSync(box.path("installed", "moshi", "config.toml"), box.path("home", ".config", "moshi", "config.toml"));
    writeFileSync(box.path("home", ".config", "moshi", "config.json"), "{}");
    writeFileSync(box.path("home", ".config", "moshi", "host.json"), "{}");
    box.mkdir("home", ".claude", "moshi-plugin", "skills");
    box.mkdir("home", ".claude", "skills", "moshi-visuals");

    await withoutBrew(() => up(ctx));

    expect(exists(box.path("home", ".config", "moshi"))).toBe(false);
    expect(exists(box.path("home", ".claude", "moshi-plugin"))).toBe(false);
    expect(exists(box.path("home", ".claude", "skills", "moshi-visuals"))).toBe(false);
    expect(exists(box.path("home", ".claude", "skills"))).toBe(true);
  });

  // A file the migration did not expect keeps the directory, and a link someone
  // repointed survives.
  test("keeps what it did not make", async () => {
    const ctx = context();
    box.mkdir("home", ".config", "moshi");
    box.write("elsewhere.toml", "");
    symlinkSync(box.path("elsewhere.toml"), box.path("home", ".config", "moshi", "config.toml"));
    writeFileSync(box.path("home", ".config", "moshi", "notes.txt"), "mine");

    await withoutBrew(() => up(ctx));

    expect(exists(box.path("home", ".config", "moshi", "config.toml"))).toBe(true);
    expect(exists(box.path("home", ".config", "moshi", "notes.txt"))).toBe(true);
  });

  test("a machine without it is untouched", async () => {
    const ctx = context();
    await withoutBrew(() => up(ctx));
    expect(exists(ctx.home)).toBe(true);
  });
});
