// The Claude sessions `claude agents` reports and the Rex panes that show them.

import { z } from "zod";
import { createExec, messageOf, output } from "#rex-project/exec";
import type { Exec } from "#rex-project/exec";

const Agent = z.object({
  id: z.string().optional(),
  sessionId: z.string().optional(),
  name: z.string().optional(),
  pid: z.number().optional(),
  cwd: z.string(),
  kind: z.string(),
  state: z.string().optional(),
  status: z.string().optional(),
  waitingFor: z.string().optional(),
});
export type Agent = z.infer<typeof Agent>;

const Sessions = z.object({ sessions: z.array(z.object({ session_id: z.string(), label: z.string() })) });

const View = z.object({
  windows: z.array(
    z.object({
      window_id: z.string(),
      label: z.string().optional(),
      layers: z.array(z.object({ kind: z.string().nullish(), blocks: z.array(z.object({ block_id: z.string() })) })),
    }),
  ),
});

const Process = z.object({
  foreground: z.object({ pid: z.number(), cwd: z.string().optional() }).nullish(),
});

export interface Pane {
  session: string;
  label: string;
  window: string;
  // The label of the window, which the app shows as a tab.
  tab?: string;
  block: string;
  /** The block sits in a floating layer rather than the tab's tiled one. */
  floating?: boolean;
  pid?: number;
  cwd?: string;
  args?: string;
}

// The session this pane shows, either as its own process or through `claude attach`.
export function showsAgent(pane: Pane, agent: Agent): boolean {
  if (agent.pid !== undefined && pane.pid === agent.pid) {
    return true;
  }
  const target = pane.args?.match(/^\S*claude attach (\S+)/)?.[1];
  if (target === undefined) {
    return false;
  }
  return target === agent.id || target === agent.name || (agent.sessionId?.startsWith(target) ?? false);
}

// In the order the picker lists them.
export const GROUPS = ["waiting", "working", "failed", "idle", "done"] as const;
export type Group = (typeof GROUPS)[number];

export interface Status {
  group: Group;
  text: string;
}

export function statusOf(agent: Agent): Status {
  if (agent.status === "waiting" || agent.state === "blocked") {
    return { group: "waiting", text: agent.waitingFor === undefined ? "needs input" : `needs input: ${agent.waitingFor}` };
  }
  if (agent.state === "failed") {
    return { group: "failed", text: "failed" };
  }
  if (agent.state === "working" || agent.status === "busy") {
    return { group: "working", text: "working" };
  }
  if (agent.state === "done" || agent.state === "stopped") {
    return { group: "done", text: agent.state };
  }
  return { group: "idle", text: "idle" };
}

// Each external call gets this long. A whole listing has to finish inside the 30s Rex gives the CLI.
const TIMEOUT_MS = 5000;

const defaultExec = createExec(TIMEOUT_MS);

export async function listAgents(exec: Exec = defaultExec): Promise<Agent[]> {
  const out = await output(exec, ["claude", "agents", "--json", "--all"]);
  return z.array(Agent).parse(JSON.parse(out));
}

// With errors given, a Rex session whose panes can't be read is reported there and skipped.
export async function listPanes(exec: Exec = defaultExec, errors?: string[]): Promise<Pane[]> {
  const { sessions } = Sessions.parse(JSON.parse(await output(exec, ["rex", "ls", "--json"])));
  const perSession = await Promise.all(
    sessions.map(({ session_id, label }) =>
      sessionPanes(exec, session_id, label).catch((error: unknown) => {
        if (errors === undefined) {
          throw error;
        }
        errors.push(`Rex session ${label}: ${messageOf(error)}`);
        return [];
      }),
    ),
  );
  return withArgs(exec, perSession.flat());
}

async function sessionPanes(exec: Exec, session: string, label: string): Promise<Pane[]> {
  const view = View.parse(JSON.parse(await output(exec, ["rex", "api", "call", "-s", session, "session.view"])));
  const blocks = view.windows.flatMap((w) =>
    w.layers.flatMap((l) => l.blocks.map((b) => ({ window: w.window_id, tab: w.label, block: b.block_id, floating: l.kind != null && l.kind !== "tiled" }))),
  );
  return Promise.all(
    blocks.map(async ({ window, tab, block, floating }) => {
      const call = await exec(["rex", "block", "call", "-s", session, "-b", block, "process"]).catch(() => undefined);
      const fg = call?.code === 0 ? Process.parse(JSON.parse(call.stdout)).foreground : undefined;
      return { session, label, window, tab, block, ...(floating ? { floating } : null), pid: fg?.pid, cwd: fg?.cwd };
    }),
  );
}

async function withArgs(exec: Exec, panes: Pane[]): Promise<Pane[]> {
  const pids = panes.flatMap((p) => (p.pid === undefined ? [] : [p.pid]));
  if (pids.length === 0) {
    return panes;
  }
  const result = await exec(["ps", "-o", "pid=,args=", "-p", pids.join(",")]).catch(() => undefined);
  const args = new Map<number, string>();
  for (const line of (result?.stdout ?? "").split("\n")) {
    const match = line.match(/^\s*(\d+)\s+(.*)$/);
    if (match) {
      args.set(Number(match[1]), match[2]);
    }
  }
  return panes.map((p) => ({ ...p, args: p.pid === undefined ? undefined : args.get(p.pid) }));
}
