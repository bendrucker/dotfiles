// Waking a cloud session sends it a turn through the Claude CLI, under the
// person's Claude login on this Mac. That turn names no sender. The text opens
// with HEADER, and the agent rule treats only a turn with HEADER as the
// person's answer.

import { tmpdir } from "node:os";
import { z } from "zod";
import type { Env } from "#plannotator-bridge/inbox";

export const HEADER = "Plannotator answer:";

/** The `session_…` id the CLI's cloud flag takes, from either form a cloud session sees. */
export function sessionId(value: string): string | null {
  const match = /^(?:cse|session)_([A-Za-z0-9]{1,128})$/.exec(value.trim());
  return match ? `session_${match[1]}` : null;
}

/** `uncertain`: the CLI ran out of time after it may have sent, so the turn is never sent twice. */
export type WakeResult = { kind: "sent" } | { kind: "uncertain" } | { kind: "gone" } | { kind: "failed"; words: string };

const Answer = z.object({ ok: z.boolean(), error: z.string().optional() });

// The CLI's own error for a session that is missing or archived.
const GONE = /session[^.\n]{0,80}(?:not.?found|does not exist|no longer exists|archiv|deleted)|no such session|invalid session|\barchived\b/i;

/** The first stdout line that parses as the CLI's JSON answer: it prints error words after it. */
export function answerOf(stdout: string): z.infer<typeof Answer> | null {
  for (const line of stdout.split("\n")) {
    if (!line.trim().startsWith("{")) {
      continue;
    }
    try {
      const parsed = Answer.safeParse(JSON.parse(line));
      if (parsed.success) {
        return parsed.data;
      }
    } catch {
      continue;
    }
  }
  return null;
}

export async function wake(session: string, text: string, env: Env = process.env, timeoutMs = 120_000): Promise<WakeResult> {
  // Outside any checkout, or the CLI loads that folder's settings and MCP servers.
  const child = Bun.spawn(["claude", "-p", "--cloud", session, "--output-format", "json"], {
    cwd: tmpdir(),
    env,
    stdin: new Blob([text]),
    stdout: "pipe",
    stderr: "pipe",
    timeout: timeoutMs,
  });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (child.signalCode) {
    return { kind: "uncertain" };
  }
  const answer = answerOf(stdout);
  if (answer?.ok) {
    return { kind: "sent" };
  }
  if (answer?.error) {
    return GONE.test(answer.error) ? { kind: "gone" } : { kind: "failed", words: answer.error.slice(0, 300) };
  }
  const last = `${stdout}\n${stderr}`.trim().split("\n").at(-1)?.slice(0, 300);
  return { kind: "failed", words: last || `claude exited ${code}` };
}

export function wakeText(thread: { id: string; subject?: string }, bodies: string[]): string {
  return [
    `${HEADER} the person replied in the Plannotator Inbox to your question.`,
    `Thread: ${thread.subject?.trim() || "(no subject)"} (${thread.id})`,
    "",
    bodies.map((body) => body.trim() || "(no words)").join("\n\n---\n\n"),
    "",
    "If you also posted a native decision card for this question, close it with this answer.",
  ].join("\n");
}
