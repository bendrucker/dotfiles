#!/usr/bin/env bun
//
// Writes local-settings.json, which install.sh links into the managed-settings
// drop-ins as 60-local.json: the config repo's marketplace and the agent git
// config, with every fragment in ~/.config/claude/settings.d merged over them. The fragments hold settings
// too private for a public repo. They live outside every repo.

import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { agentGitConfigFile, gitConfigEnv } from "./git-config-env";
import { isObject, mergeSettings } from "./merge-settings";
import type { Json } from "./merge-settings";

type Env = Record<string, string | undefined>;

function home(env: Env): string {
  return env.HOME || homedir();
}

export function fragmentsDir(env: Env = process.env): string {
  return join(env.XDG_CONFIG_HOME || join(home(env), ".config"), "claude", "settings.d");
}

export function localSettingsFile(env: Env = process.env): string {
  return join(env.XDG_STATE_HOME || join(home(env), ".local", "state"), "claude", "local-settings.json");
}

// Merged in name order. A later fragment sets a scalar that two of them name.
// A fragment that isn't a JSON object is skipped with a warning, and the rest
// still apply.
export function readFragments(dir: string): Json {
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith(".json")).toSorted();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return {};
    }
    throw error;
  }

  let merged: Json = {};
  for (const name of names) {
    const path = join(dir, name);
    let value: unknown;
    try {
      value = JSON.parse(readFileSync(path, "utf8"));
    } catch (error) {
      console.error(`Skipping ${path}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    if (!isObject(value)) {
      console.error(`Skipping ${path}: not a JSON object`);
      continue;
    }
    merged = mergeSettings(merged, value);
  }
  return merged;
}

export function localSettings(repoDir: string, env: Env = process.env): Json {
  const marketplace = { extraKnownMarketplaces: { bendrucker: { source: { source: "directory", path: repoDir } } } };
  const git = gitConfigEnv(agentGitConfigFile({ ...env, HOME: home(env) }));
  const base = Object.keys(git).length > 0 ? mergeSettings(marketplace, { env: git }) : marketplace;
  return mergeSettings(base, readFragments(fragmentsDir(env)));
}

// Replaced by rename, so a link at the target is never written through. An
// unchanged file is left alone, since Claude Code reloads on a write.
export function writeSettingsFile(target: string, value: Json): void {
  const text = `${JSON.stringify(value, null, 2)}\n`;
  if (isRegularFile(target) && readFileSync(target, "utf8") === text) {
    return;
  }
  mkdirSync(dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.tmp`;
  writeFileSync(temp, text);
  renameSync(temp, target);
}

function isRegularFile(path: string): boolean {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
}

if (import.meta.main) {
  const env = process.env;
  writeSettingsFile(localSettingsFile(env), localSettings(env.CLAUDE_REPO_HOME || join(home(env), ".claude-repo"), env));
}
