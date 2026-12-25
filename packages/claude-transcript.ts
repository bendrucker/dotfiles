// When a Claude session last said something, read from its transcript.

import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync } from "node:fs";
import { join } from "node:path";
import { isJsonObject } from "#json";

// The last message sits near the end, and a transcript can run to many megabytes.
const TAIL_BYTES = 1024 * 1024;

// Epoch seconds of the newest message in the session, undefined when the
// transcript is missing or holds none this can read. The file's mtime is no
// use here: an idle session keeps appending its own bookkeeping.
export function lastMessageSeconds(home: string, sessionId: string): number | undefined {
  const path = transcriptPath(join(home, ".claude", "projects"), sessionId);
  return path === undefined ? undefined : newestMessage(tail(path));
}

function transcriptPath(projects: string, sessionId: string): string | undefined {
  if (!existsSync(projects)) {
    return undefined;
  }
  return readdirSync(projects)
    .map((project) => join(projects, project, `${sessionId}.jsonl`))
    .find((path) => existsSync(path));
}

function tail(path: string): string {
  const file = openSync(path, "r");
  try {
    const { size } = fstatSync(file);
    const buffer = Buffer.alloc(Math.min(size, TAIL_BYTES));
    readSync(file, buffer, 0, buffer.length, size - buffer.length);
    return buffer.toString("utf8");
  } finally {
    closeSync(file);
  }
}

export function newestMessage(text: string): number | undefined {
  const times = text.split("\n").map(messageSeconds).filter((time) => time !== undefined);
  return times.length === 0 ? undefined : Math.max(...times);
}

// Undefined for a line cut by the tail as well as for one that is no message.
function messageSeconds(line: string): number | undefined {
  let entry: unknown;
  try {
    entry = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!isJsonObject(entry) || (entry.type !== "user" && entry.type !== "assistant")) {
    return undefined;
  }
  const time = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : Number.NaN;
  return Number.isNaN(time) ? undefined : Math.floor(time / 1000);
}
