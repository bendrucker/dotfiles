#!/usr/bin/env bun
//
// An employer's MDM profile or server-managed settings outrank the drop-ins
// install.sh links, and Claude Code skips a lower managed source instead of
// merging it. On such a machine the managed settings move down a tier, into a
// generated ~/.claude/settings.json that merges them over user/settings.json.
//
// install.sh runs it as a script once its own checks find such a source.

import { existsSync, readFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { localSettings, writeSettingsFile } from "./local-settings";
import { isObject, mergeSettings } from "./merge-settings";
import type { Json } from "./merge-settings";

const PROFILE = "com.anthropic.claudecode.plist";

export function managedOutranked(env: Record<string, string | undefined> = process.env): boolean {
  const prefs = env.CLAUDE_MANAGED_PREFS_DIR ?? "/Library/Managed Preferences";
  return [
    join(prefs, PROFILE),
    join(prefs, userInfo().username, PROFILE),
    join(env.HOME || homedir(), ".claude", "remote-settings.json"),
  ].some((path) => existsSync(path));
}

// The local settings go in too, because Claude Code skips their drop-in here
// along with the rest.
export function writeUserTierSettings(repoDir: string, home: string, env: Record<string, string | undefined> = process.env): void {
  const user = readJson(join(repoDir, "user/settings.json"));
  const managed = mergeSettings(user, readJson(join(repoDir, "managed/settings.json")));
  writeSettingsFile(join(home, ".claude", "settings.json"), mergeSettings(managed, localSettings(repoDir, { ...env, HOME: home })));
}

function readJson(path: string): Json {
  const value: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!isObject(value)) {
    throw new Error(`${path} is not a JSON object`);
  }
  return value;
}

if (import.meta.main) {
  const home = process.env.HOME || homedir();
  writeUserTierSettings(process.env.CLAUDE_REPO_HOME || join(home, ".claude-repo"), home);
}
