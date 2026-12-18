// The to-do a failed Claude sync files, and the fingerprint that latches it.

import { $ } from "bun";
import { createHash } from "node:crypto";
import { gitQuiet, stripNewlines } from "#jobs/sync-gate";
import { byCodeUnit } from "#jobs/json";
import { reportFailure } from "#jobs/report";

export const SYNC_JOB = "claude-sync";

export async function repoRevision(repoDir: string): Promise<string> {
  const rev = stripNewlines((await gitQuiet(["rev-parse", "--short", "HEAD"], repoDir)).stdout);
  return rev === "" ? "unknown" : rev;
}

export async function versionMeta(): Promise<string> {
  const version = await $`claude --version < /dev/null`.nothrow().quiet();
  return `- **Claude:** ${version.exitCode === 0 ? stripNewlines(version.stdout.toString()) : "unknown"}`;
}

// Reduce a job's output to what is wrong with it, so the latch reopens when that
// changes and stays shut while the same thing is wrong. The first 12 hex
// characters of the SHA-1 over the sorted extracted lines, which is what the
// shell's `awk | sort | shasum | cut -c1-12` produced. An empty extraction still
// yields a stable value.
export function failureFingerprint(extracted: string[]): string {
  const sorted = [...extracted].toSorted(byCodeUnit);
  const digest = createHash("sha1")
    .update(sorted.map((line) => `${line}\n`).join(""))
    .digest("hex");
  return digest.slice(0, 12);
}

// Fields 2 through 5 of every line gum logged at warn or error level. Keyed on
// which steps warned, so a sync that keeps failing stays quiet while a plugin
// failing on top of it reopens the latch.
//
// The fifth field is what names the plugin in "Failed to update <id>", so one
// plugin swapping for another between nights reads as the new finding it is
// rather than as the one already filed.
export function failureFields(output: string): string[] {
  return output
    .split("\n")
    .filter((line) => line.startsWith("WARN") || line.startsWith("ERRO"))
    .map((line) => {
      const fields = awkFields(line);
      return [fields[1] ?? "", fields[2] ?? "", fields[3] ?? "", fields[4] ?? ""].join(" ");
    });
}

// awk's default splitting: leading and trailing blanks ignored, runs of blanks
// and tabs separating the fields.
function awkFields(line: string): string[] {
  const trimmed = line.trim();
  return trimmed === "" ? [] : trimmed.split(/[ \t]+/);
}

export async function reportSyncFailure(output: string, repoDir: string): Promise<number> {
  return reportFailure({
    job: SYNC_JOB,
    title: "Claude sync failed",
    command: SYNC_JOB,
    output,
    revision: await repoRevision(repoDir),
    extraMeta: await versionMeta(),
    outputHeading: "Error Output",
    fingerprint: failureFingerprint(failureFields(output)),
  });
}
