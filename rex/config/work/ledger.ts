// Claims store only task URLs, so no task title or work content is written to disk.

import { mkdir, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { Ledger } from "./board";

const File = z.record(z.string(), z.string());
const DispatchRow = z.object({ key: z.string(), taskUrl: z.string() });

type Env = Readonly<Record<string, string | undefined>>;

export function ledgerFile(env: Env = process.env): string {
  return env.REX_WORK_LEDGER ?? join(homedir(), ".local", "state", "rex-work", "links.json");
}

export function dispatchFile(env: Env = process.env): string {
  return join(env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "dispatch-agent", "dispatches.jsonl");
}

function dispatchLink(line: string): [string, string][] {
  try {
    const row = DispatchRow.safeParse(JSON.parse(line));
    return row.success ? [[row.data.key, row.data.taskUrl]] : [];
  } catch {
    return [];
  }
}

/** The task each dispatch-agent row was started for. A later row under the same key wins. */
export async function readDispatches(file: string): Promise<Ledger> {
  const handle = Bun.file(file);
  if (!(await handle.exists())) {
    return {};
  }
  return Object.fromEntries((await handle.text()).split("\n").flatMap(dispatchLink));
}

/** An unreadable or malformed ledger reads as empty, since every link in it can be claimed again. */
export async function readLedger(file: string): Promise<Ledger> {
  const handle = Bun.file(file);
  if (!(await handle.exists())) {
    return {};
  }
  const parsed = File.safeParse(await handle.json().catch(() => undefined));
  return parsed.success ? parsed.data : {};
}

/**
 * Record that the agent works on the task, replacing its previous task. With `live`, the keys of every listed
 * session, entries for sessions no longer listed are dropped. Without it nothing is dropped, for a caller whose
 * listing may be stale or missing.
 */
export async function claim(file: string, agent: string, url: string, live?: readonly string[]): Promise<Ledger> {
  const kept = Object.entries(await readLedger(file)).filter(([key]) => live === undefined || live.includes(key));
  const ledger: Ledger = { ...Object.fromEntries(kept), [agent]: url };
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}`;
  await writeFile(temporary, `${JSON.stringify(ledger, null, 2)}\n`);
  await rename(temporary, file);
  return ledger;
}
