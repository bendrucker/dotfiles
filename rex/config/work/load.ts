// Tasks, Claude sessions, and Rex panes read live, then joined into board rows.

import { join } from "node:path";
import { $ } from "bun";
import { z } from "zod";
import { parseRemote } from "#forges";
import { createExec, messageOf } from "#rex-project/exec";
import type { Exec } from "#rex-project/exec";
import { defaultEnvironment, defaultRecordsFile, loadRecords } from "#rex-project/records";
import type { Project, Source } from "#rex-project/records";
import { sourceViews, sourcesSection } from "#rex-project/sources";
import { listAgents, listPanes } from "#rex-claude/sessions";
import type { Agent, Pane } from "#rex-claude/sessions";
import { board, reachable } from "./board";
import type { Checkout, Row, Task } from "./board";
import { dispatchFile, ledgerFile, readDispatches, readLedger } from "./ledger";

// Each external call gets this long. A whole listing has to finish inside the 30s Rex gives the CLI.
const TIMEOUT_MS = 8000;

const CLAUDE = join(import.meta.dir, "..", "claude", "claude");

// Every view a source names, in the order the records list them.
function viewsOf(projects: readonly { sources: readonly Source[] }[]): string[] {
  return [...new Set(projects.flatMap((project) => project.sources.flatMap(sourceViews)))];
}

async function tasks(exec: Exec, errors: string[]): Promise<{ found: Task[]; views: string[]; projects: Project[] }> {
  const records = await loadRecords(defaultRecordsFile(), defaultEnvironment());
  errors.push(...records.errors.map((e) => `records: ${e}`));
  const perProject = await Promise.all(
    records.projects.map(async (project) => {
      const section = await sourcesSection(exec, project.sources, { timeoutMs: TIMEOUT_MS });
      errors.push(...section.errors.map((e) => `sources: ${project.name}: ${e.target}: ${e.message}`));
      return section.data.map((item) => ({ ...item, project: project.name }));
    }),
  );
  return { found: perProject.flat(), views: viewsOf(records.projects), projects: records.projects };
}

async function checkout(exec: Exec, agent: Agent): Promise<Checkout> {
  const [branch, remote] = await Promise.all([
    exec(["git", "-C", agent.cwd, "branch", "--show-current"]).catch(() => undefined),
    exec(["git", "-C", agent.cwd, "remote", "get-url", "origin"]).catch(() => undefined),
  ]);
  const name = branch?.code === 0 ? branch.stdout.trim() : "";
  const slug = remote?.code === 0 ? parseRemote(remote.stdout)?.slug : undefined;
  return { ...(name === "" ? null : { branch: name }), ...(slug === undefined ? null : { slug }) };
}

export interface Loaded {
  rows: Row[];
  /** The views the sources name, in source order. */
  views: string[];
  /** The projects the sources belong to, which say where a task's repos are. */
  projects: Project[];
  agents: Agent[];
  panes: Pane[];
  errors: string[];
}

export async function load(): Promise<Loaded> {
  const exec = createExec(TIMEOUT_MS);
  const errors: string[] = [];
  const [{ found, views, projects }, agents, panes, claims, dispatches] = await Promise.all([
    tasks(exec, errors),
    listAgents(exec).catch((error: unknown) => {
      errors.push(`claude: ${messageOf(error)}`);
      return [];
    }),
    listPanes(exec, errors).catch((error: unknown) => {
      errors.push(`rex: ${messageOf(error)}`);
      return [];
    }),
    readLedger(ledgerFile()),
    readDispatches(dispatchFile()),
  ]);
  const ledger = { ...dispatches, ...claims };
  const checkouts = new Map(await Promise.all(agents.map(async (a) => [a, await checkout(exec, a)] as const)));
  return { rows: board(found, agents, checkouts, panes, ledger), views, projects, agents, panes, errors };
}

type Env = Record<string, string | undefined>;

/** Bring up an agent by id: its pane gets focus, and a background session opens in a tab of its repo's Rex session. */
export async function attach(id: string, env: Env = process.env): Promise<{ code: number; message?: string }> {
  const result = await $`${CLAUDE} attach ${id} --as tab`.env(env).nothrow().quiet();
  return { code: result.exitCode, ...(result.exitCode === 0 ? null : { message: result.stderr.toString().trim() }) };
}

/** Bring up the row's agent, as attach does. */
export async function goTo(row: Row, env: Env = process.env): Promise<{ code: number; message?: string }> {
  const agent = reachable(row);
  if (agent === undefined) {
    return { code: 1, message: row.agents === undefined ? `no agent works on ${row.id}` : `${row.id}'s agent runs outside Rex` };
  }
  return attach(agent.id, env);
}

const Inspect = z.object({ block: z.object({ owner: z.string().nullish() }) });

/** The app that owns a block, which may be an iPad, so focus and links go to the device the person is using. */
export async function ownerOf(block: string | undefined): Promise<string | undefined> {
  if (block === undefined) {
    return undefined;
  }
  const result = await $`rex block inspect ${block} --json`.nothrow().quiet();
  if (result.exitCode !== 0) {
    return undefined;
  }
  return Inspect.safeParse(JSON.parse(result.stdout.toString())).data?.block.owner ?? undefined;
}
