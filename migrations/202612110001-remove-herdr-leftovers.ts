// herdr's plugins wrote runtime state into the topic directory, and the
// topic's own .gitignore hid it. With the topic gone the state sits untracked
// in the checkout. The herdr.collie plugin also installed a LaunchAgent that
// runs a binary the herdr removal already deleted.
//
// EXPIRES: 2027-03-11 every machine has run scripts/install since the removal

import { rmSync } from "node:fs";
import { join } from "node:path";
import { $ } from "bun";
import { log } from "#gum";
import { exists } from "#migrations/migration";
import type { Context } from "#migrations/migration";

export const COLLIE = "herdr.collie";

export async function up(context: Context): Promise<void> {
  if (context.platform === "darwin") {
    await retireCollie(context);
  }

  const leftovers = join(context.root, "herdr");
  if (!exists(leftovers)) {
    return;
  }
  await log("info", `removing ${leftovers}`);
  rmSync(leftovers, { recursive: true, force: true });
}

async function retireCollie(context: Context): Promise<void> {
  const target = `gui/${process.getuid?.() ?? 0}/${COLLIE}`;
  await $`launchctl bootout ${target} 2> ${Bun.stderr}`.nothrow().quiet();

  const plist = join(context.home, "Library", "LaunchAgents", `${COLLIE}.plist`);
  if (!exists(plist)) {
    return;
  }
  rmSync(plist);
  await log("info", `retired ${COLLIE}`);
}
