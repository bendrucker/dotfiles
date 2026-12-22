// 202612020002 stops the moshi-hook daemon only through the moshi-hook binary.
// Where that binary is already gone, the daemon keeps running and sends HTTP
// requests to nvim's claudecode server, which warns about rejected clients.
//
// EXPIRES: 2027-03-22 every machine has run scripts/install since this landed

import { rmSync } from "node:fs";
import { join } from "node:path";
import { $ } from "bun";
import { log } from "#gum";
import { exists } from "#migrations/migration";
import type { Context } from "#migrations/migration";

export const platform = "darwin";

// Homebrew has labeled its services with either prefix, depending on version.
export const LABELS = ["sh.brew.moshi-hook", "homebrew.mxcl.moshi-hook"];

export async function up(context: Context): Promise<void> {
  for (const label of LABELS) {
    await retire(context, label);
  }
}

async function retire(context: Context, label: string): Promise<void> {
  const target = `gui/${process.getuid?.() ?? 0}/${label}`;
  const loaded = await $`launchctl print ${target}`.nothrow().quiet();
  if (loaded.exitCode === 0) {
    await log("info", `stopping ${label}`);
    const stopped = await $`launchctl bootout ${target} 2> ${Bun.stderr}`.nothrow().quiet();
    if (stopped.exitCode !== 0) {
      throw new Error(`launchctl bootout ${target} failed`);
    }
  }

  const plist = join(context.home, "Library", "LaunchAgents", `${label}.plist`);
  if (exists(plist)) {
    rmSync(plist);
    await log("info", `removed ${plist}`);
  }
}
