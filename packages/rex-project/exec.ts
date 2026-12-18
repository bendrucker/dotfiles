// External commands bounded by a timeout, so one slow forge or CLI costs its
// section an error instead of holding up the whole answer.

import { setTimeout as sleep } from "node:timers/promises";

export interface Result {
  code: number;
  stdout: string;
  stderr: string;
}

/** Run argv, writing `input` to its stdin when given. */
export type Exec = (argv: readonly string[], input?: string) => Promise<Result>;

export class ToolMissingError extends Error {
  override name = "ToolMissingError";

  constructor(readonly tool: string) {
    super(`${tool} is not installed`);
  }
}

/** Reject once `ms` pass, running `onTimeout` first. */
export async function withTimeout<T>(promise: Promise<T>, ms: number, label: string, onTimeout?: () => void): Promise<T> {
  const controller = new AbortController();
  const expired = sleep(ms, undefined, { signal: controller.signal }).then(() => {
    onTimeout?.();
    throw new Error(`${label} timed out after ${ms}ms`);
  });
  try {
    return await Promise.race([promise, expired]);
  } finally {
    controller.abort();
    expired.catch(() => undefined);
  }
}

export function createExec(timeoutMs: number): Exec {
  return async (argv, input) => {
    const [tool] = argv;
    if (tool === undefined || Bun.which(tool) === null) {
      throw new ToolMissingError(tool ?? "");
    }
    const proc = Bun.spawn([...argv], { stdin: input === undefined ? "ignore" : new Blob([input]), stdout: "pipe", stderr: "pipe" });
    const done = Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    const [stdout, stderr, code] = await withTimeout(done, timeoutMs, argv.slice(0, 3).join(" "), () => proc.kill("SIGKILL"));
    return { code, stdout, stderr };
  };
}

/** Run a command and return its stdout, throwing with its stderr when it exits non-zero. */
export async function output(exec: Exec, argv: readonly string[], input?: string): Promise<string> {
  const result = await exec(argv, input);
  if (result.code !== 0) {
    const reason = (result.stderr.trim() || result.stdout.trim()).split("\n")[0];
    throw new Error(`${argv.slice(0, 3).join(" ")} exited ${result.code}${reason ? `: ${reason}` : ""}`);
  }
  return result.stdout;
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
