import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { sandbox } from "#harness";
import type { Sandbox } from "#harness";
import { recorded, recordingStub } from "#harness/recorder";
import { exists } from "#migrations/migration";
import type { Context } from "#migrations/migration";
import { COLLIE, up } from "./202612110001-remove-herdr-leftovers";

let box: Sandbox;

beforeEach(() => {
  box = sandbox("remove-herdr-leftovers");
});

afterEach(() => {
  box.remove();
});

function context(platform: Context["platform"] = "darwin"): Context {
  return {
    root: box.mkdir("dotfiles"),
    home: box.mkdir("home"),
    config: box.path("home", ".config"),
    data: box.path("home", ".local", "share"),
    applications: box.mkdir("Applications"),
    installed: [box.path("dotfiles")],
    platform,
  };
}

async function withStubs(body: () => Promise<void>): Promise<void> {
  const path = process.env.PATH;
  recordingStub(box, "launchctl");
  recordingStub(box, "gum");
  process.env.PATH = box.bin;
  try {
    await body();
  } finally {
    process.env.PATH = path;
  }
}

const plist = () => box.path("home", "Library", "LaunchAgents", `${COLLIE}.plist`);
const bootouts = () => recorded(box).filter((call) => call[0] === "launchctl");

describe("remove-herdr-leftovers", () => {
  test("removes the plugin state from the checkout and keeps the rest", async () => {
    box.write("dotfiles/herdr/plugins.lock", "");
    box.write("dotfiles/herdr/plugins/config/herdr.collie/.env", "");
    box.write("dotfiles/rex/keep", "");

    await withStubs(() => up(context()));

    expect(exists(box.path("dotfiles", "herdr"))).toBe(false);
    expect(exists(box.path("dotfiles", "rex", "keep"))).toBe(true);
  });

  test("boots out the collie agent and removes its plist", async () => {
    box.write(`home/Library/LaunchAgents/${COLLIE}.plist`, "");

    await withStubs(() => up(context()));

    expect(exists(plist())).toBe(false);
    expect(bootouts().map((call) => [call[1], call[2]?.split("/").at(-1)])).toEqual([["bootout", COLLIE]]);
  });

  test("touches no launchd job on Linux", async () => {
    box.write("dotfiles/herdr/plugins.lock", "");

    await withStubs(() => up(context("linux")));

    expect(bootouts()).toEqual([]);
    expect(exists(box.path("dotfiles", "herdr"))).toBe(false);
  });

  test("a machine without them is untouched", async () => {
    await withStubs(() => up(context()));
    expect(exists(box.path("home"))).toBe(true);
  });
});
