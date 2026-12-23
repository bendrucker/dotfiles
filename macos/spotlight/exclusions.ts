// Keep the folders in exclusions.txt in Spotlight's Search Privacy list.
//
// `list` prints the current list, marking entries exclusions.txt doesn't name.
// With no argument it adds each tracked folder that exists and is missing, and
// never removes an entry, since one added by hand in System Settings is there on
// purpose.

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { privacyList } from "./metadata.ts";
import type { PrivacyList } from "./metadata.ts";

const TRACKED = join(import.meta.dir, "exclusions.txt");

/** The absolute paths named in exclusions.txt, which holds paths relative to `home`. */
export function parse(text: string, home: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => join(home, line));
}

export interface Sync {
  added: string[];
  /** Added, but absent when the list was read back: the private call stopped working. */
  dropped: string[];
}

export function sync(list: PrivacyList, wanted: string[], exists: (path: string) => boolean): Sync {
  const current = new Set(list.read());
  const added = wanted.filter((path) => !current.has(path) && exists(path));
  if (added.length === 0) {
    return { added, dropped: [] };
  }
  for (const path of added) {
    list.add(path);
  }
  const after = new Set(list.read());
  return { added, dropped: added.filter((path) => !after.has(path)) };
}

export function describe(current: string[], wanted: string[]): string[] {
  const tracked = new Set(wanted);
  return current.map((path) => (tracked.has(path) ? path : `${path} (not in exclusions.txt)`));
}

function main(command: string | undefined): number {
  // A CI runner's index is not one this should change.
  if (process.env.CI || process.platform !== "darwin") {
    return 0;
  }

  const wanted = parse(readFileSync(TRACKED, "utf8"), homedir());
  try {
    const list = privacyList();
    if (command === "list") {
      for (const line of describe(list.read(), wanted)) {
        console.log(line);
      }
      return 0;
    }

    const { added, dropped } = sync(list, wanted, existsSync);
    for (const excluded of added.filter((path) => !dropped.includes(path))) {
      console.error(`spotlight: excluded ${excluded}`);
    }
    if (dropped.length > 0) {
      console.error(`spotlight: Search Privacy did not keep ${dropped.join(", ")}. The private call may have changed.`);
      return 1;
    }
  } catch (error) {
    console.error(`spotlight: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  return 0;
}

if (import.meta.main) {
  process.exit(main(process.argv[2]));
}
