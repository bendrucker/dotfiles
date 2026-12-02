// moshi-hook is retired: the Claude app is the one remote approver and push
// channel. The Moshi iOS terminal app itself stays.
//
// EXPIRES: 2027-03-02 every machine has run scripts/install since the removal

import { rmSync } from "node:fs";
import { join } from "node:path";
import { $ } from "bun";
import { log } from "#gum";
import { type Context, isEmpty, ownedLink, removeFormula, removeTree } from "#migrations/migration";

export const platform = "darwin";

export const TAP = "rjyo/moshi";

// The daemon stops before its formula goes, and the formula before the tap,
// since brew refuses to untap a tap with an installed formula. Pairing state in
// ~/.config/moshi goes with it. ~/Library/Application Support/Moshi stays,
// since the Moshi app may share it.
export async function up(context: Context): Promise<void> {
  await stopDaemon();
  await removeFormula(`${TAP}/moshi-hook`);
  await untap(TAP);

  const dir = join(context.config, "moshi");
  const link = join(dir, "config.toml");
  if (ownedLink(context, link)) rmSync(link);
  await removeTree(context, join(dir, "config.json"));
  await removeTree(context, join(dir, "host.json"));
  if (isEmpty(dir)) rmSync(dir, { recursive: true });

  await removeTree(context, join(context.home, ".claude", "moshi-plugin"));
  await removeTree(context, join(context.home, ".claude", "skills", "moshi-visuals"));
}

async function stopDaemon(): Promise<void> {
  const hook = Bun.which("moshi-hook", { PATH: process.env.PATH });
  if (hook === null) return;
  await log("info", "stopping the moshi-hook daemon");
  await $`${hook} service stop < /dev/null`.nothrow().quiet();
}

async function untap(tap: string): Promise<void> {
  const brew = Bun.which("brew", { PATH: process.env.PATH });
  if (brew === null) return;

  const env = { ...process.env, HOMEBREW_NO_AUTO_UPDATE: "1", HOMEBREW_NO_ENV_HINTS: "1" };
  const tapped = await $`cat /dev/null | ${brew} tap 2> ${Bun.stderr}`.env(env).nothrow().quiet();
  if (tapped.exitCode !== 0 || !tapped.stdout.toString().split("\n").includes(tap)) return;

  await log("info", `untapping ${tap}`);
  if ((await $`${brew} untap ${tap} < /dev/null`.env(env).nothrow()).exitCode !== 0) {
    throw new Error(`brew untap ${tap} failed`);
  }
}
