// The herdr removal stamped past its migration on a machine that still had
// herdr-nvim installed. vim.pack repairs a plugin directory with no lock entry
// back into the tracked lockfile on every startup, and reinstalls from a lock
// entry with no directory, so both halves go together.
//
// EXPIRES: 2027-03-14 every machine has run scripts/install since this landed

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { log } from "#gum";
import { removeTree } from "#migrations/migration";
import type { Context } from "#migrations/migration";
import { isJsonObject } from "#json";

const PLUGIN = "herdr-nvim";

export async function up(context: Context): Promise<void> {
  await removeTree(context, join(context.data, "nvim", "site", "pack", "core", "opt", PLUGIN));
  await removeLockEntry(join(context.config, "nvim", "nvim-pack-lock.json"));
}

// Deleting the key keeps vim.pack's sorted order, which restores the tracked
// lockfile byte for byte. Unparseable JSON is left for nvim to repair.
async function removeLockEntry(path: string): Promise<void> {
  let lock: unknown;
  try {
    lock = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return;
  }
  if (!isJsonObject(lock) || !isJsonObject(lock.plugins) || !(PLUGIN in lock.plugins)) {
    return;
  }
  delete lock.plugins[PLUGIN];
  await log("info", `removing ${PLUGIN} from ${path}`);
  writeFileSync(path, `${JSON.stringify(lock, null, 2)}\n`);
}
