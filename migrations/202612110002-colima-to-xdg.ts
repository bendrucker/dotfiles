// Colima moved from ~/.colima to ~/.config/colima. Colima uses ~/.colima
// whenever it exists, so the old directory has to go. Deleting the VM keeps
// its container data disk, and the rename keeps it under the new directory.
//
// EXPIRES: 2027-03-11 every machine has run scripts/install since the move

import { mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { $ } from "bun";
import { log } from "#gum";
import { exists } from "#migrations/migration";
import type { Context } from "#migrations/migration";

export const platform = "darwin";
export const AGENT = "dev.mise.colima";

export async function up(context: Context): Promise<void> {
  const legacy = join(context.home, ".colima");
  if (!exists(legacy)) {
    return;
  }

  const target = join(context.config, "colima");
  if (exists(target)) {
    await log("warn", `both ${legacy} and ${target} exist, so Colima ignores ${target}. Move or remove ${legacy} by hand`);
    return;
  }

  // The agent would restart the VM in ~/.colima as soon as it stopped.
  await $`launchctl bootout gui/${process.getuid?.() ?? 0}/${AGENT} 2> ${Bun.stderr}`.nothrow().quiet();

  if (Bun.which("colima", { PATH: process.env.PATH ?? "" })) {
    const deleted = await $`colima delete --force 2> ${Bun.stderr}`.env({ ...process.env, COLIMA_HOME: legacy }).nothrow();
    if (deleted.exitCode !== 0) {
      await log("warn", `colima delete failed, leaving ${legacy} in place`);
      return;
    }
  }

  mkdirSync(context.config, { recursive: true });
  renameSync(legacy, target);
  await log("info", `moved ${legacy} to ${target}`);
}
