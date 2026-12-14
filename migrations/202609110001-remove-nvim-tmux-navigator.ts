// vim-tmux-navigator left neovim/config/init.lua with the tmux topic, but
// nothing uninstalled it. vim.pack reconciles the lockfile against the plugin
// directory on every startup: a directory with no lock entry is repaired back
// in, and a lock entry with no directory is reinstalled, so removing either
// half alone puts the plugin back.
//
// The repair rewrote the lockfile, which is tracked and lands in the repo
// through the neovim/config symlink, and the sync gate skipped every night on
// the dirty tree.
//
// EXPIRES: 2027-03-11 every machine has run scripts/install since the tmux removal

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { log } from "#gum";
import { removeTree } from "#migrations/migration";
import type { Context } from "#migrations/migration";
import { isJsonObject } from "#json";
import type { Json, JsonObject } from "#json";

const PLUGIN = "vim-tmux-navigator";

export async function up(context: Context): Promise<void> {
  await removeTree(context, join(context.data, "nvim", "site", "pack", "core", "opt", PLUGIN));
  await removeLockEntry(context, join(context.config, "nvim", "nvim-pack-lock.json"));
}

// Written back the way vim.pack writes it - keys sorted at every depth,
// two-space indent, trailing newline - so a lockfile differing from the tracked
// one only by this entry comes back byte-identical to it.
async function removeLockEntry(context: Context, path: string): Promise<void> {
  const lock = readLock(path);
  if (lock === undefined) {
    return;
  }

  const plugins = lock.plugins;
  if (!isJsonObject(plugins) || !(PLUGIN in plugins)) {
    return;
  }

  delete plugins[PLUGIN];
  await log("info", `removing ${PLUGIN} from ${path}`);
  writeFileSync(path, `${JSON.stringify(sortKeys(lock), null, 2)}\n`);
}

// A lockfile that does not parse is left for nvim to repair. Rewriting it from
// what little we could read would drop the revisions it exists to pin.
function readLock(path: string): JsonObject | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
  return isJsonObject(parsed) ? parsed : undefined;
}


function sortKeys(value: Json): Json {
  if (Array.isArray(value)) {
    return value.map(sortKeys);
  }
  if (!isJsonObject(value)) {
    return value;
  }
  return Object.fromEntries(Object.keys(value).toSorted().map((key) => [key, sortKeys(value[key])]));
}
