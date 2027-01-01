// A stand-in for `things` (things/bin/things), so a test that files a to-do
// never reaches the real app.

import { readFileSync } from "node:fs";
import { quote } from "#harness";

/**
 * The body of a `things` stub. A write appends its input to `log`, one JSON
 * document per line. A read prints `store`, or fails when there is no such file.
 */
export function thingsStub(log: string, store = "/nonexistent"): string {
  return [
    'for last; do [ "$previous" = --input ] && input=$last; previous=$last; done',
    `if [ "$last" = FindItems ]; then [ -f ${quote(store)} ] || exit 3; exec /bin/cat ${quote(store)}; fi`,
    `printf '%s\\n' "$input" >> ${quote(log)}`,
  ].join("\n");
}

export interface ThingsWrite {
  operation?: "update";
  id?: string;
  attributes: {
    title?: string;
    notes?: string;
    "append-notes"?: string;
    when?: string;
    tags?: string[];
    completed?: boolean;
  };
}

/** Every to-do the stub was asked to create or update, in order. */
export function thingsWrites(log: string): ThingsWrite[] {
  let lines: string;
  try {
    lines = readFileSync(log, "utf8");
  } catch {
    return [];
  }
  return lines.split("\n").filter(Boolean).flatMap((line) => (JSON.parse(line) as { items: ThingsWrite[] }).items);
}
