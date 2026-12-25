// The Claude sessions on this machine that may be finished, and how each kind is
// closed.

import { $ } from "bun";
import { isJsonObject } from "#json";
import type { JsonObject } from "#json";
import { text as asString } from "#worktree/forge";

export type Kind = "background" | "interactive";

export interface Candidate {
  kind: Kind;
  // The job id `claude rm` takes, or a session id cut to that length.
  id: string;
  sessionId: string;
  // Set for an interactive session, which is a process to end.
  pid?: number;
  cwd: string;
  started: number;
  name: string;
}

export interface Tree {
  path: string;
  clean: boolean;
  // Every commit also exists off this machine.
  backedUp: boolean;
}

export interface Worktree {
  root: string;
  branch: string;
  // Set when the path itself names the repo, so no lookup in root is needed.
  slug?: string;
}

// Worktrunk uses .worktrees/, the built-in harness uses .claude/worktrees/. The
// split is pure string work and never stats the directory, because a finished
// agent's worktree is usually already gone and the path is the only surviving
// record of its branch.
const WORKTREE = /^(.+)\/(?:\.worktrees|\.claude\/worktrees)\/([^/]+)/;

// Worktrunk's central layout, <base>/.worktrees/<project path>/<branch>, where
// the project path is owner/repo on GitHub and may nest subgroups on GitLab.
// Worktrunk sanitizes the slashes out of branch names, so three or more
// components after the marker separate it from a per-repo path. Components that
// start with a dot are excluded so a nested .claude/worktrees stays per-repo.
const CENTRAL_WORKTREE = /^(.+)\/\.worktrees\/((?:[^/.][^/]*\/)+[^/.][^/]*)\/([^/]+)\/?$/;

export function splitWorktreePath(path: string): Worktree | undefined {
  const central = CENTRAL_WORKTREE.exec(path);
  if (central) {
    return { root: central[1], branch: central[3], slug: central[2] };
  }
  const match = WORKTREE.exec(path);
  return match ? { root: match[1], branch: match[2] } : undefined;
}

// zsh arithmetic reads a missing or non-numeric timestamp as 0, which yields an
// epoch-sized age rather than an error. Reproduced so a state file this program
// cannot read still produces a row.
function asMilliseconds(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && /^-?[0-9]+$/.test(value)) {
    return Number(value);
  }
  return 0;
}

// Completed background agents, and interactive sessions idle in a worktree. Every
// other state -- working, waiting, failed, anything new -- is left alone, and so
// is a session in a main checkout, which holds nothing up. Returns undefined
// when the payload is not the array `claude agents --json --all` promises.
export function parseAgents(text: string): Candidate[] | undefined {
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!Array.isArray(payload)) {
    return undefined;
  }

  const candidates: Candidate[] = [];
  for (const agent of payload) {
    if (!isJsonObject(agent)) {
      continue;
    }
    const candidate = asBackground(agent) ?? asInteractive(agent);
    if (candidate !== undefined) {
      candidates.push(candidate);
    }
  }
  return candidates;
}

function asBackground(agent: JsonObject): Candidate | undefined {
  const id = asString(agent.id);
  if (agent.kind !== "background" || agent.state !== "done" || id === "") {
    return undefined;
  }
  return { kind: "background", id, ...described(agent) };
}

function asInteractive(agent: JsonObject): Candidate | undefined {
  const common = described(agent);
  if (agent.kind !== "interactive" || agent.status !== "idle" || common.sessionId === "") {
    return undefined;
  }
  if (typeof agent.pid !== "number" || splitWorktreePath(common.cwd) === undefined) {
    return undefined;
  }
  return { kind: "interactive", id: common.sessionId.slice(0, 8), pid: agent.pid, ...common };
}

function described(agent: JsonObject): Omit<Candidate, "kind" | "id" | "pid"> {
  return {
    sessionId: asString(agent.sessionId),
    cwd: asString(agent.cwd),
    started: asMilliseconds(agent.startedAt),
    name: asString(agent.name),
  };
}

export interface Capture {
  status: number;
  stdout: string;
}

// A command that could not be run answers nonzero with no output, which
// resolved nothing, the failure every caller here already handles.
export async function lookup(cmd: string[], cwd?: string): Promise<Capture> {
  const child = await $`${cmd} < /dev/null`.cwd(cwd ?? process.cwd()).nothrow().quiet();
  return { status: child.exitCode, stdout: child.stdout.toString() };
}

export async function listAgents(): Promise<string> {
  return (await lookup(["claude", "agents", "--json", "--all"])).stdout.replace(/\n+$/, "");
}

// Why a session was not closed, or undefined once it is.
export type Refusal = string | undefined;

// `claude rm` owns the worktree and refuses when there are unpushed commits, so
// it is the guard against destroying work. Its stdin is closed so it cannot
// consume the caller's input or block on a prompt.
async function rmAgent(id: string): Promise<Refusal> {
  const run = await $`claude rm ${id} < /dev/null`.nothrow().quiet();
  // It explains a refusal on stdout and an error on stderr.
  const said = `${run.stderr.toString()}${run.stdout.toString()}`;
  return run.exitCode === 0 ? undefined : `claude rm ${id} failed: ${firstLine(said)}`;
}

function firstLine(text: string): string {
  return text.trim().split("\n")[0] || "no reason given";
}

// A worktree made by a hook is one Claude refuses to check, so a tree already
// known to be disposable goes through Worktrunk, which refuses a dirty or locked
// one and keeps an unmerged branch.
export async function removeAgent(id: string, disposable: string | undefined): Promise<Refusal> {
  const refusal = await rmAgent(id);
  if (refusal === undefined || disposable === undefined) {
    return refusal;
  }
  await lookup(["claude", "stop", id]);
  const { status } = await lookup(["wt", "-C", disposable, "remove", "--foreground", disposable]);
  return status === 0 ? await rmAgent(id) : refusal;
}

const EXIT_WAIT_MS = 10_000;
const EXIT_POLL_MS = 100;

// The list is read again first, since the scan takes a while and the session may
// have been picked back up, or its pid reused.
export async function endSession({ id, pid, sessionId }: Candidate): Promise<Refusal> {
  const live = parseAgents(await listAgents()) ?? [];
  if (pid === undefined || !live.some((agent) => agent.pid === pid && agent.sessionId === sessionId)) {
    return `session ${id} is no longer idle`;
  }
  if (!signal(pid, "SIGTERM")) {
    return `session ${id} could not be signalled`;
  }
  for (let waited = 0; waited < EXIT_WAIT_MS; waited += EXIT_POLL_MS) {
    await Bun.sleep(EXIT_POLL_MS);
    if (!signal(pid, 0)) {
      return undefined;
    }
  }
  return `session ${id} did not exit`;
}

function signal(pid: number, name: "SIGTERM" | 0): boolean {
  try {
    return process.kill(pid, name);
  } catch {
    return false;
  }
}
