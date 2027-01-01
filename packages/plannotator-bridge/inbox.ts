// The bridge's side of the Plannotator Inbox: `plannotator inbox call` under
// one cloud-agent pairing, read from the login keychain on this Mac. No cloud
// environment stores it.

import { z } from "zod";

export const KEYCHAIN_SERVICE = "plannotator-bridge";
export const KEYCHAIN_ACCOUNT = "pairing";

export class InboxError extends Error {
  override name = "InboxError";

  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export type Env = Record<string, string | undefined>;

export function pairing(env: Env = process.env): string {
  if (env.PLANNOTATOR_PAIRING) {
    return env.PLANNOTATOR_PAIRING;
  }
  const found = Bun.spawnSync(["security", "find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", KEYCHAIN_ACCOUNT, "-w"], { env, stderr: "ignore" });
  const value = found.stdout.toString().trim();
  if (found.exitCode !== 0 || !value) {
    throw new InboxError("not_paired", "No Plannotator pairing in the keychain. Run `plannotator-bridge pair`.");
  }
  return value;
}

export type Args = Record<string, string>;

/** Runs one Inbox tool and returns its JSON result, parsed by `schema`. */
export async function call<T>(tool: string, args: Args, schema: z.ZodType<T>, env: Env = process.env): Promise<T> {
  const child = Bun.spawn(["plannotator", "inbox", "call", tool, JSON.stringify(args)], {
    env: { ...env, PLANNOTATOR_PAIRING: pairing(env) },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) {
    // The CLI reports a refusal as one `<code>: <what is wrong>` line.
    const line = (stderr.trim() || stdout.trim()).split("\n").at(-1) ?? "";
    const match = /^([a-z_]+): (.*)$/.exec(line);
    throw new InboxError(match?.[1] ?? "call_failed", match?.[2] ?? (line || `plannotator exited ${code}`));
  }
  return schema.parse(JSON.parse(stdout));
}

export const Sent = z.object({ message_id: z.string(), thread_id: z.string(), cursor: z.string().optional(), url: z.string().optional() });

const Message = z.object({ id: z.string(), author: z.object({ kind: z.string() }), body: z.string().default("") });

export const Read = z.object({
  thread: z.object({ subject: z.string().optional(), messages: z.array(Message).default([]) }),
  cursor: z.string().optional(),
});

export const Whoami = z.object({ name: z.string(), signal_url: z.string().url() });

export const Signal = z.object({ signal: z.string() });
