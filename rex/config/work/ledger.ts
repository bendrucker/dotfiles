// The task each agent was started for or claimed, by `<adapter>:<id>`. It
// stores only task URLs, so no task title or work content is written to disk.

import { mkdir, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { Ledger } from "./board";

// Keys written before agents carried an adapter are Claude session ids.
const File = z
  .record(z.string(), z.string())
  .transform((links) => Object.fromEntries(Object.entries(links).map(([key, url]) => [key.includes(":") ? key : `claude:${key}`, url])));

export function ledgerFile(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return env.REX_WORK_LEDGER ?? join(homedir(), ".local", "state", "rex-work", "links.json");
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

/** Record that the agent works on the task, replacing its previous task, and drop sessions no longer listed. */
export async function claim(file: string, agent: string, url: string, live: readonly string[]): Promise<Ledger> {
  const kept = Object.entries(await readLedger(file)).filter(([key]) => live.includes(key));
  const ledger: Ledger = { ...Object.fromEntries(kept), [agent]: url };
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}`;
  await writeFile(temporary, `${JSON.stringify(ledger, null, 2)}\n`);
  await rename(temporary, file);
  return ledger;
}
