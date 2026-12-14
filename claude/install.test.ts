import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, readdirSync, readlinkSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { repoRoot, sandbox, shell } from "#harness";
import type { Sandbox } from "#harness";

const install = join(repoRoot, "claude", "install.sh");

let box: Sandbox;

beforeEach(() => {
  box = sandbox("claude-install");
  for (const file of [
    "user/settings.json",
    "user/CLAUDE.md",
    "user/skills/ship/SKILL.md",
    "platforms/local/platform.md",
    "platforms/remote/platform.md",
    "platforms/remote/settings.json",
  ]) {
    box.write(`repo/${file}`, "");
  }
  box.mkdir(".claude");
});

afterEach(() => {
  box.remove();
});

function call(fn: string, env: Record<string, string> = {}) {
  return shell(`. "$1" && ${fn}`, {
    args: [install],
    env: { HOME: box.dir, CLAUDE_REPO_HOME: box.path("repo"), CLAUDE_MANAGED_DIR: box.path("managed"), CLAUDE_MANAGED_PREFS_DIR: box.path("prefs"), XDG_CONFIG_HOME: box.path("config"), XDG_STATE_HOME: box.path("state"), ...env },
  });
}

describe("install_claude_symlinks", () => {
  test.each([
    {
      platform: "local",
      links: { "settings.json": "user/settings.json", "CLAUDE.md": "user/CLAUDE.md", "platform.md": "platforms/local/platform.md", skills: "user/skills" },
    },
    {
      platform: "remote",
      links: { "settings.json": "platforms/remote/settings.json", "CLAUDE.md": "user/CLAUDE.md", "platform.md": "platforms/remote/platform.md", skills: "user/skills" },
    },
    {
      platform: "remote",
      existing: true,
      links: { "skills/ship": "user/skills/ship", "platform.md": "platforms/remote/platform.md" },
    },
  ])("$platform, skills directory existing: $existing", ({ platform, existing, links }) => {
    if (existing) {
      box.mkdir(".claude", "skills", "synced");
      symlinkSync(box.path("repo/user/skills/gone"), box.path(".claude/skills/gone"));
    }

    expect(call(`install_claude_symlinks ${platform}`).status).toBe(0);

    for (const [target, source] of Object.entries(links)) {
      expect(readlinkSync(box.path(".claude", target))).toBe(box.path("repo", source));
    }
    if (existing) {
      expect(readdirSync(box.path(".claude/skills")).toSorted()).toEqual(["ship", "synced"]);
    }
  });

  test("writes settings.json instead of linking it where an MDM profile outranks the drop-ins", () => {
    box.write("prefs/com.anthropic.claudecode.plist", "");
    box.write("repo/user/settings.json", "{}");
    box.write("repo/managed/settings.json", "{}");

    expect(call("install_claude_symlinks local").status).toBe(0);

    expect(lstatSync(box.path(".claude/settings.json")).isFile()).toBe(true);
    expect(readlinkSync(box.path(".claude/CLAUDE.md"))).toBe(box.path("repo/user/CLAUDE.md"));
  });

  test("keeps the last generated settings.json and fails when the merge can't be written", () => {
    box.write("prefs/com.anthropic.claudecode.plist", "");
    box.write("repo/user/settings.json", "{}");
    box.write("repo/managed/settings.json", "{");
    box.write(".claude/settings.json", '{"generated":true}');

    expect(call("install_claude_symlinks local")).toMatchObject({ status: 1, stderr: expect.stringContaining("keeping the last one") });

    expect(box.read(".claude/settings.json")).toBe('{"generated":true}');
  });

  test("refuses a directory where a local link belongs", () => {
    box.mkdir(".claude", "skills");

    expect(call("install_claude_symlinks local")).toMatchObject({ status: 1, stderr: expect.stringContaining("is a directory") });
  });
});

describe("install_claude_managed", () => {
  test.each([
    { name: "links into a writable directory", env: {}, stdout: "50-dotfiles.json", linked: true },
    { name: "skips a directory that needs sudo off a terminal", env: { CLAUDE_MANAGED_DIR: "/dev/null/managed", NONINTERACTIVE: "1" }, stderr: "needs sudo", linked: false },
  ])("$name", ({ env, stdout = "", stderr = "", linked }) => {
    const result = call("install_claude_managed", env);

    expect(result).toMatchObject({ status: 0, stdout: expect.stringContaining(stdout), stderr: expect.stringContaining(stderr) });
    if (linked) {
      expect(readlinkSync(box.path("managed/50-dotfiles.json"))).toBe(box.path("repo/managed/settings.json"));
      expect(call("install_claude_managed").stdout).toBe("");
    }
  });
});

describe("install_claude_local_marketplace", () => {
  test("declares the clone in a generated file the drop-in links to", () => {
    const result = call("install_claude_local_marketplace");

    expect(result).toMatchObject({ status: 0, stdout: expect.stringContaining("60-local.json") });
    const file = box.path("state/claude/local-settings.json");
    expect(readlinkSync(box.path("managed/60-local.json"))).toBe(file);
    expect(JSON.parse(box.read("state/claude/local-settings.json"))).toEqual({
      extraKnownMarketplaces: { bendrucker: { source: { source: "directory", path: box.path("repo") } } },
    });
    expect(call("install_claude_local_marketplace").stdout).toBe("");
  });

  test("merges the settings.d fragments and drops one that is gone", () => {
    box.write("config/claude/settings.d/10-hosts.json", JSON.stringify({ sandbox: { network: { allowedDomains: ["a.internal"] } } }));
    box.write("config/claude/settings.d/20-more.json", JSON.stringify({ sandbox: { network: { allowedDomains: ["b.internal"] } } }));
    box.write("config/claude/settings.d/30-broken.json", "{");

    const result = call("install_claude_local_marketplace");

    expect(result).toMatchObject({ status: 0, stderr: expect.stringContaining("30-broken.json") });
    expect(JSON.parse(box.read("state/claude/local-settings.json"))).toEqual({
      extraKnownMarketplaces: { bendrucker: { source: { source: "directory", path: box.path("repo") } } },
      sandbox: { network: { allowedDomains: ["a.internal", "b.internal"] } },
    });

    rmSync(box.path("config/claude/settings.d/20-more.json"));
    call("install_claude_local_marketplace");

    expect(JSON.parse(box.read("state/claude/local-settings.json"))).toMatchObject({ sandbox: { network: { allowedDomains: ["a.internal"] } } });
  });
});

describe("reload.sh", () => {
  const reload = join(repoRoot, "claude", "reload.sh");
  const env = () => ({ HOME: box.dir, CLAUDE_REPO_HOME: box.path("repo"), CLAUDE_MANAGED_PREFS_DIR: box.path("prefs"), XDG_CONFIG_HOME: box.path("config"), XDG_STATE_HOME: box.path("state") });

  test("regenerates local-settings.json without linking the drop-in", () => {
    box.write("config/claude/settings.d/10.json", JSON.stringify({ theme: "dark" }));

    expect(shell(`"$1"`, { args: [reload], env: { ...env(), CLAUDE_MANAGED_DIR: box.path("managed") } }).status).toBe(0);

    expect(JSON.parse(box.read("state/claude/local-settings.json"))).toMatchObject({ theme: "dark" });
    expect(existsSync(box.path("managed"))).toBe(false);
  });

  test("does nothing without the config repo", () => {
    expect(shell(`"$1"`, { args: [reload], env: { ...env(), CLAUDE_REPO_HOME: box.path("absent") } }).status).toBe(0);

    expect(existsSync(box.path("state"))).toBe(false);
  });
});
