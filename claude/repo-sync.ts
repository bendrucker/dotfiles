// Bringing the Claude config repo's deployed clone up to date: the reverts that
// clear a tree dirtied only by rewrites, then the gated fast-forward.

import { $ } from "bun";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDirectory, isFile, readText } from "#fs-probe";
import { log } from "#gum";
import { gitQuiet, lines, reviewDirty, syncNotify } from "#jobs/sync-gate";
import { canonicalJson } from "#jobs/json";
import { adoptReplacedSettings, SETTINGS } from "./settings-link";
import { withoutInstallerEntries } from "./installer-entries";

export const TITLE = "Claude Sync";

// A tracked .json whose parsed form still matches its blob at HEAD is a
// reformat: an app rewrote the file and changed nothing in it.
export async function revertCosmeticJsonChanges(repoDir: string): Promise<void> {
  for (const file of lines((await gitQuiet(["diff", "HEAD", "--name-only"], repoDir)).stdout)) {
    if (!file.endsWith(".json")) {
      continue;
    }
    const path = join(repoDir, file);
    if (!isFile(path)) {
      continue;
    }

    const working = await sortedFile(path);
    const head = await sortedBlob(repoDir, file);
    if (working === undefined || head === undefined) {
      continue;
    }

    if (working === head) {
      await log("info", `Reverting cosmetic reorder in ${file}`);
      await $`git -C ${repoDir} checkout HEAD -- ${file}`.nothrow();
    }
  }
}

// The installers re-add their entries after the sync, so a diff made only of
// them goes back to HEAD. Beside a real change, only the entries come out, so
// the gate's diff, and a PR opened from it, hold just that change. The rewrite
// takes the layout the installers write, which the working file already has.
export async function revertInstallerEntries(repoDir: string): Promise<void> {
  const path = join(repoDir, SETTINGS);
  if (!isFile(path)) {
    return;
  }

  const head = await gitQuiet(["show", `HEAD:${SETTINGS}`], repoDir);
  const working = readText(path);
  if (head.status !== 0 || working === head.stdout) {
    return;
  }

  const stripped = withoutInstallerEntries(working);
  const headStripped = withoutInstallerEntries(head.stdout);
  if (stripped === undefined || headStripped === undefined) {
    return;
  }

  if (Bun.deepEquals(stripped, headStripped)) {
    await log("info", `Reverting installer-owned entries in ${SETTINGS}`);
    await $`git -C ${repoDir} checkout HEAD -- ${SETTINGS}`.nothrow();
    return;
  }

  // A file with no entries is left as written, and HEAD carrying one of its own
  // would turn the strip into that entry's removal.
  if (Bun.deepEquals(stripped, JSON.parse(working)) || !Bun.deepEquals(headStripped, JSON.parse(head.stdout))) {
    return;
  }
  const text = `${JSON.stringify(stripped, null, 2)}${working.endsWith("\n") ? "\n" : ""}`;
  await log("info", `Removing installer-owned entries beside local changes in ${SETTINGS}`);
  writeFileSync(path, text);
}

export async function syncRepo(repoDir: string): Promise<boolean> {
  await log("info", "Syncing Claude repository...");

  if (!isDirectory(repoDir)) {
    return false;
  }

  // Before the gate, so a tree dirtied only by a reformat is clean by the time it looks. A dirty tracked file stalls the sync
  // behind it every night.
  await adoptReplacedSettings(repoDir);
  await revertInstallerEntries(repoDir);
  await revertCosmeticJsonChanges(repoDir);

  if (!(await reviewDirty(repoDir, TITLE))) {
    return false;
  }

  const pulled = await syncNotify(repoDir, TITLE);
  if (pulled.status === "failed") {
    return false;
  }
  if (pulled.status === "updated") {
    await log("info", `Repository updated to ${pulled.rev}`);
  }
  return true;
}

async function sortedFile(path: string): Promise<string | undefined> {
  return await canonicalJson(readText(path));
}

async function sortedBlob(repoDir: string, file: string): Promise<string | undefined> {
  const blob = await gitQuiet(["show", `HEAD:${file}`], repoDir);
  if (blob.status !== 0) {
    return undefined;
  }
  return await canonicalJson(blob.stdout);
}
