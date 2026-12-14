// herdr is retired, with no replacement multiplexer. This removes what its
// topic installed: the TUI, herdr-core, the Herdr app, their config and state,
// the herdr-nvim plugin, and the Claude hook herdr's integration wrote.
//
// ~/.herdr holds the worktrees herdr made, which can hold uncommitted work. It
// goes only when empty.
//
// EXPIRES: 2027-03-09 every machine has run scripts/install since the removal

import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { $ } from "bun";
import { log } from "#gum";
import { exists, isEmpty, linkTarget, removeTree } from "#migrations/migration";
import type { Context } from "#migrations/migration";
import { isJsonObject } from "#json";

const NVIM_PLUGIN = "herdr-nvim";

// The programs whose servers hold live panes.
const SERVERS = new Set(["herdr", "herdr-core", "hc", "Herdr"]);

export async function up(context: Context): Promise<void> {
  await refuseRunningServer();

  const bin = join(context.home, ".local", "bin");
  for (const name of ["herdr", "herdr-core"]) {
    await removeTree(context, join(bin, name));
  }
  // The core installer links hc only when no other hc is on PATH.
  if (linkTarget(join(bin, "hc")) === join(bin, "herdr-core")) {
    rmSync(join(bin, "hc"));
  }

  if (context.platform === "darwin") {
    await removeApp(context);
  }

  for (const dir of ["herdr", "herdr-app"]) {
    await removeTree(context, join(context.config, dir));
  }
  const state = join(context.home, ".local", "state");
  for (const dir of ["herdr", "herdr-core", NVIM_PLUGIN]) {
    await removeTree(context, join(state, dir));
  }

  await removeTree(context, join(context.data, "nvim", "site", "pack", "core", "opt", NVIM_PLUGIN));
  await removeLockEntry(join(context.config, "nvim", "nvim-pack-lock.json"));

  await removeTree(context, join(context.home, ".claude", "hooks", "herdr-agent-state.sh"));

  await removeWorktreeRoot(context);
}

// A running server loses its panes' sockets. Throwing leaves the version
// unstamped for the next install.
async function refuseRunningServer(): Promise<void> {
  const ps = Bun.which("ps", { PATH: process.env.PATH });
  if (ps === null) {
    return;
  }
  const listing = (await $`cat /dev/null | ${ps} -A -o comm= 2> ${Bun.stderr}`.nothrow().quiet()).stdout.toString();
  const running = listing.split("\n").map((line) => line.trim().split("/").pop() ?? "");
  const found = running.find((name) => SERVERS.has(name));
  if (found !== undefined) {
    throw new Error(`${found} is still running. Quit the Herdr app and run herdr server stop, then install again`);
  }
}

async function removeApp(context: Context): Promise<void> {
  await removeTree(context, join(context.home, "Applications", "Herdr.app"));
  const shared = join(context.applications, "Herdr.app");
  if (exists(shared)) {
    await log("warn", `remove ${shared} by hand`);
  }
}

// The tracked lockfile already lacks the entry. A machine that opened nvim
// before this ran has written it back, and vim.pack would reinstall from it.
async function removeLockEntry(path: string): Promise<void> {
  let lock: unknown;
  try {
    lock = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return;
  }
  if (!isJsonObject(lock) || !isJsonObject(lock.plugins) || !(NVIM_PLUGIN in lock.plugins)) {
    return;
  }
  delete lock.plugins[NVIM_PLUGIN];
  writeFileSync(path, `${JSON.stringify(lock, null, 2)}\n`);
}


async function removeWorktreeRoot(context: Context): Promise<void> {
  const root = join(context.home, ".herdr");
  const worktrees = join(root, "worktrees");
  if (exists(worktrees) && !isEmpty(worktrees)) {
    await log("warn", `${worktrees} still holds worktrees; leaving it`);
    return;
  }
  await removeTree(context, worktrees);
  if (isEmpty(root)) {
    await removeTree(context, root);
  }
}
