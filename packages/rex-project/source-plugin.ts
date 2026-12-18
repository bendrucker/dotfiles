// The contract between a project and a source plugin, an executable named rex-source-<provider>. The plugin reads
// a Request as JSON on stdin and prints a Response as JSON on stdout, or exits non-zero with the reason on stderr.

import { z } from "zod";
import { createExec, messageOf } from "#rex-project/exec";
import type { Exec } from "#rex-project/exec";
import type { Source } from "#rex-project/records";

export const SourceItem = z.object({
  kind: z.enum(["issue", "pr", "mr", "task", "project"]),
  id: z.string().min(1),
  /** What a list shows as the item's key, when its id is opaque. Empty shows none. Defaults to the id. */
  ref: z.string().optional(),
  title: z.string(),
  url: z.string().min(1),
  state: z.string().optional(),
  assignee: z.string().optional(),
  /** The forge project a PR or MR belongs to, as an origin slug. */
  repo: z.string().optional(),
  /** A PR's or MR's head branch. */
  branch: z.string().optional(),
});
export type SourceItem = z.infer<typeof SourceItem>;

export const Response = z.object({ items: z.array(SourceItem) });

/** The source's `[[session.source]]` table, and how long the plugin has before it is killed. */
export interface Request {
  source: Source;
  timeoutMs: number;
}

const RequestSchema = z.object({ source: z.record(z.string(), z.json()), timeoutMs: z.number().int().positive() });

export type List<T> = (exec: Exec, source: T, timeoutMs: number) => Promise<SourceItem[]>;

/** Serve one request from stdin as a plugin written in TypeScript, validating the source table with `config`. */
export async function runSource<T>(config: z.ZodType<T>, list: List<T>): Promise<void> {
  try {
    const request = RequestSchema.parse(JSON.parse(await Bun.stdin.text()));
    const source = config.parse(request.source);
    // Below the host's timeout. A slow CLI then fails under its own name.
    const timeoutMs = Math.max(1, request.timeoutMs - 250);
    const items = await list(createExec(timeoutMs), source, timeoutMs);
    process.stdout.write(`${JSON.stringify({ items })}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof z.ZodError ? z.prettifyError(error).replaceAll("\n", " ") : messageOf(error)}\n`);
    process.exitCode = 1;
  }
}
