import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { lstatSync, symlinkSync } from "node:fs";
import { sandbox } from "#harness";
import type { Sandbox } from "#harness";
import { fragmentsDir, localSettings, localSettingsFile, readFragments, writeSettingsFile } from "./local-settings";

let box: Sandbox;

beforeEach(() => {
  box = sandbox("local-settings");
});

afterEach(() => {
  box.remove();
});

const marketplace = (path: string) => ({ extraKnownMarketplaces: { bendrucker: { source: { source: "directory", path } } } });

describe("paths", () => {
  test.each<{ name: string; env: Record<string, string>; fragments: string; file: string }>([
    { name: "under HOME", env: { HOME: "/h" }, fragments: "/h/.config/claude/settings.d", file: "/h/.local/state/claude/local-settings.json" },
    {
      name: "under the XDG directories",
      env: { HOME: "/h", XDG_CONFIG_HOME: "/x", XDG_STATE_HOME: "/s" },
      fragments: "/x/claude/settings.d",
      file: "/s/claude/local-settings.json",
    },
  ])("$name", ({ env, fragments, file }) => {
    expect(fragmentsDir(env)).toBe(fragments);
    expect(localSettingsFile(env)).toBe(file);
  });
});

describe("readFragments", () => {
  test("merges every json file in name order", () => {
    box.write("d/20-b.json", JSON.stringify({ model: "sonnet", permissions: { allow: ["Bash(jq:*)", "Bash(bun:*)"] } }));
    box.write("d/10-a.json", JSON.stringify({ model: "opus", permissions: { allow: ["Bash(jq:*)"] } }));
    box.write("d/notes.txt", "ignored");

    expect(readFragments(box.path("d"))).toEqual({ model: "sonnet", permissions: { allow: ["Bash(jq:*)", "Bash(bun:*)"] } });
  });

  test("skips a fragment that isn't a JSON object with a warning and applies the rest", () => {
    const warn = spyOn(console, "error").mockImplementation(() => undefined);
    box.write("d/10-broken.json", "{");
    box.write("d/20-list.json", "[]");
    box.write("d/30-ok.json", JSON.stringify({ theme: "dark" }));

    expect(readFragments(box.path("d"))).toEqual({ theme: "dark" });
    expect(warn.mock.calls.map(([message]) => String(message))).toEqual([
      expect.stringContaining("10-broken.json"),
      expect.stringContaining("20-list.json: not a JSON object"),
    ]);
    warn.mockRestore();
  });

  test("reads a missing directory as no fragments", () => {
    expect(readFragments(box.path("absent"))).toEqual({});
  });
});

describe("localSettings", () => {
  test("merges the fragments over the marketplace", () => {
    box.write("config/claude/settings.d/10.json", JSON.stringify({ extraKnownMarketplaces: { other: { source: { source: "github", repo: "o/r" } } } }));

    expect(localSettings("/repo", { XDG_CONFIG_HOME: box.path("config") })).toEqual({
      extraKnownMarketplaces: { ...marketplace("/repo").extraKnownMarketplaces, other: { source: { source: "github", repo: "o/r" } } },
    });
  });

  test("puts the agent git config in the env under the fragments", () => {
    box.write("config/git/config.agent", "[committer]\n  email = me+studio@example.com\n");
    box.write("config/claude/settings.d/10.json", JSON.stringify({ env: { GIT_CONFIG_VALUE_0: "override@example.com" } }));

    expect(localSettings("/repo", { XDG_CONFIG_HOME: box.path("config") }).env).toEqual({
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "committer.email",
      GIT_CONFIG_VALUE_0: "override@example.com",
    });
  });
});

describe("writeSettingsFile", () => {
  test("drops a key whose fragment is gone, since each write starts from scratch", () => {
    const target = box.path("state/local-settings.json");
    writeSettingsFile(target, { ...marketplace("/repo"), theme: "dark" });
    writeSettingsFile(target, marketplace("/repo"));

    expect(JSON.parse(box.read("state/local-settings.json"))).toEqual(marketplace("/repo"));
  });

  test("leaves an up-to-date file unwritten", () => {
    const target = box.path("local-settings.json");
    writeSettingsFile(target, marketplace("/repo"));
    const written = lstatSync(target).ino;

    writeSettingsFile(target, marketplace("/repo"));

    expect(lstatSync(target).ino).toBe(written);
  });

  test("replaces a link instead of writing through it", () => {
    box.write("elsewhere.json", "{}");
    symlinkSync(box.path("elsewhere.json"), box.path("local-settings.json"));

    writeSettingsFile(box.path("local-settings.json"), marketplace("/repo"));

    expect(lstatSync(box.path("local-settings.json")).isFile()).toBe(true);
    expect(box.read("elsewhere.json")).toBe("{}");
  });
});
