// moshi-hook is retired: the Claude app is the one remote approver and push
// channel. The Moshi iOS terminal app itself stays.
//
// EXPIRES: 2027-03-02 every machine has run scripts/install since the removal

import { rmSync } from "node:fs";
import { join } from "node:path";
import { $ } from "bun";
import { log } from "#gum";
import { isEmpty, ownedLink, removeFormula, removeTree } from "#migrations/migration";
import type { Context } from "#migrations/migration";

export const platform = "darwin";

// The daemon stops before its formula goes. claude/Brewfile keeps the tap
// until this file expires. Pairing state in ~/.config/moshi goes with it.
// ~/Library/Application Support/Moshi stays, since the Moshi app may share it.
export async function up(context: Context): Promise<void> {
  await stopDaemon();
  await removeFormula("rjyo/moshi/moshi-hook");

  const dir = join(context.config, "moshi");
  const link = join(dir, "config.toml");
  if (ownedLink(context, link)) {
    rmSync(link);
  }
  await removeTree(context, join(dir, "config.json"));
  await removeTree(context, join(dir, "host.json"));
  if (isEmpty(dir)) {
    rmSync(dir, { recursive: true });
  }

  await removeTree(context, join(context.home, ".claude", "moshi-plugin"));
  await removeTree(context, join(context.home, ".claude", "skills", "moshi-visuals"));
}

async function stopDaemon(): Promise<void> {
  const hook = Bun.which("moshi-hook", { PATH: process.env.PATH });
  if (hook === null) {
    return;
  }
  await log("info", "stopping the moshi-hook daemon");
  await $`${hook} service stop < /dev/null`.nothrow().quiet();
}
