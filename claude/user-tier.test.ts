import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { lstatSync, readFileSync, symlinkSync } from "node:fs";
import { sandbox } from "#harness";
import type { Sandbox } from "#harness";
import { managedOutranked, writeUserTierSettings } from "./user-tier";

let box: Sandbox;

beforeEach(() => {
  box = sandbox("user-tier");
});

afterEach(() => {
  box.remove();
});

describe("managedOutranked", () => {
  test.each([
    { name: "an MDM profile", file: "prefs/com.anthropic.claudecode.plist", outranked: true },
    { name: "a server-managed cache", file: ".claude/remote-settings.json", outranked: true },
    { name: "only the drop-ins", file: "managed/50-dotfiles.json", outranked: false },
  ])("$name", ({ file, outranked }) => {
    box.write(file, "");

    expect(managedOutranked({ HOME: box.dir, CLAUDE_MANAGED_PREFS_DIR: box.path("prefs") })).toBe(outranked);
  });
});

describe("writeUserTierSettings", () => {
  const env = () => ({ XDG_CONFIG_HOME: box.path("config") });

  beforeEach(() => {
    box.write("repo/user/settings.json", JSON.stringify({ theme: "dark" }));
    box.write("repo/managed/settings.json", JSON.stringify({ cleanupPeriodDays: 90 }));
    box.mkdir(".claude");
  });

  test("replaces the link with a merged file and leaves the repo's copy alone", () => {
    symlinkSync(box.path("repo/user/settings.json"), box.path(".claude/settings.json"));

    writeUserTierSettings(box.path("repo"), box.dir, env());

    expect(lstatSync(box.path(".claude/settings.json")).isFile()).toBe(true);
    expect(JSON.parse(readFileSync(box.path(".claude/settings.json"), "utf8"))).toEqual({
      theme: "dark",
      cleanupPeriodDays: 90,
      extraKnownMarketplaces: { bendrucker: { source: { source: "directory", path: box.path("repo") } } },
    });
    expect(readFileSync(box.path("repo/user/settings.json"), "utf8")).toBe(JSON.stringify({ theme: "dark" }));
  });

  test("leaves an up-to-date file unwritten", () => {
    writeUserTierSettings(box.path("repo"), box.dir, env());
    const written = lstatSync(box.path(".claude/settings.json")).ino;

    writeUserTierSettings(box.path("repo"), box.dir, env());

    expect(lstatSync(box.path(".claude/settings.json")).ino).toBe(written);
  });

  test("merges the settings.d fragments over the marketplace", () => {
    box.write("config/claude/settings.d/10-hosts.json", JSON.stringify({ sandbox: { network: { allowedDomains: ["internal.example"] } } }));

    writeUserTierSettings(box.path("repo"), box.dir, env());

    expect(JSON.parse(readFileSync(box.path(".claude/settings.json"), "utf8"))).toMatchObject({
      theme: "dark",
      extraKnownMarketplaces: { bendrucker: { source: { source: "directory", path: box.path("repo") } } },
      sandbox: { network: { allowedDomains: ["internal.example"] } },
    });
  });
});
