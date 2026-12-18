// A project's record joined to its live Rex session, worktrees, open PRs and
// MRs, source items, and Claude sessions.

import { z } from "zod";
import { createExec, messageOf, withTimeout } from "#rex-project/exec";
import type { Exec } from "#rex-project/exec";
import { defaultEnvironment, defaultRecordsFile, loadRecords, ownerOf } from "#rex-project/records";
import type { Match, Project } from "#rex-project/records";
import { liveSessions, locate, requestsSection, resolveRepos, sessionTabs, worktreesSection } from "#rex-project/sections";
import type { LiveSession, Request, Section, Worktree } from "#rex-project/sections";
import { sourcesSection } from "#rex-project/sources";
import type { Item } from "#rex-project/sources";
import { listAgents, listPanes, showsAgent, statusOf } from "#rex-claude/sessions";
import type { Agent, Pane } from "#rex-claude/sessions";

export const SECTIONS = ["session", "worktrees", "requests", "sources", "agents"] as const;
const SectionName = z.enum(SECTIONS);
export type SectionName = z.infer<typeof SectionName>;

export interface Context {
  exec: Exec;
  timeoutMs: number;
  projects: Project[];
  /** Records the file named but couldn't parse, and other problems outside any section. */
  errors: string[];
}

export async function loadContext(timeoutMs: number): Promise<Context> {
  const records = await loadRecords(defaultRecordsFile(), defaultEnvironment());
  const exec = createExec(timeoutMs);
  const projects = await Promise.all(records.projects.map(async (p) => ({ ...p, repos: await resolveRepos(exec, p.repos) })));
  return { exec, timeoutMs, projects, errors: [...records.errors] };
}

export function parseSections(value: string | undefined): SectionName[] | string {
  if (value === undefined) {
    return [...SECTIONS];
  }
  const names = value.split(",").map((s) => s.trim()).filter(Boolean);
  const bad = names.filter((n) => !SectionName.safeParse(n).success);
  if (bad.length > 0) {
    return `unknown section ${bad.join(", ")}; choose from ${SECTIONS.join(", ")}`;
  }
  return names.flatMap((n) => {
    const parsed = SectionName.safeParse(n);
    return parsed.success ? [parsed.data] : [];
  });
}

export interface Listed {
  project: Project;
  session?: LiveSession;
}

export async function listProjects(ctx: Context): Promise<{ projects: Listed[]; errors: string[] }> {
  const errors = [...ctx.errors];
  const live = await liveSessions(ctx.exec).catch((error: unknown) => {
    errors.push(`rex: ${messageOf(error)}`);
    return [];
  });
  const projects = await Promise.all(
    ctx.projects.map(async (project): Promise<Listed> => {
      const session = live.find((s) => s.label === project.name);
      if (session === undefined) {
        return { project };
      }
      const tabs = await sessionTabs(ctx.exec, session.id).catch((error: unknown) => {
        errors.push(`rex: ${messageOf(error)}`);
        return [];
      });
      return { project, session: { ...session, tabs } };
    }),
  );
  return { projects, errors };
}

export interface AgentEntry {
  id: string;
  name: string;
  cwd: string;
  kind: string;
  group: string;
  status: string;
  pane: { session: string; window: string; block: string } | null;
}

async function belongs(ctx: Context, project: Project, agent: Agent, pane: Pane | undefined): Promise<boolean> {
  if (pane?.label === project.name) {
    return true;
  }
  return ownerOf(ctx.projects, await locate(ctx.exec, agent.cwd))?.project.name === project.name;
}

async function rexPanes(timeoutMs: number): Promise<Pane[]> {
  if (Bun.which("rex") === null) {
    throw new Error("rex is not installed");
  }
  return await withTimeout(listPanes(), timeoutMs, "rex panes");
}

function agentEntry(agent: Agent, pane: Pane | undefined): AgentEntry {
  const status = statusOf(agent);
  return {
    id: agent.id ?? agent.sessionId ?? agent.name ?? "",
    name: agent.name ?? agent.id ?? agent.sessionId ?? "",
    cwd: agent.cwd,
    kind: agent.kind,
    group: status.group,
    status: status.text,
    pane: pane === undefined ? null : { session: pane.session, window: pane.window, block: pane.block },
  };
}

async function agentsSection(ctx: Context, project: Project): Promise<Section<AgentEntry[]>> {
  const errors: Section<AgentEntry[]>["errors"] = [];
  if (Bun.which("claude") === null) {
    return { data: [], errors: [{ target: "claude", message: "claude is not installed" }] };
  }
  const panes = await rexPanes(ctx.timeoutMs).catch((error: unknown) => {
    errors.push({ target: "rex", message: messageOf(error) });
    return [];
  });
  let agents: Agent[];
  try {
    agents = await withTimeout(listAgents(), ctx.timeoutMs, "claude agents");
  } catch (error) {
    return { data: [], errors: [...errors, { target: "claude", message: messageOf(error) }] };
  }
  const entries = await Promise.all(
    agents.map(async (agent) => {
      const pane = panes.find((p) => showsAgent(p, agent));
      return (await belongs(ctx, project, agent, pane)) ? [agentEntry(agent, pane)] : [];
    }),
  );
  return { data: entries.flat(), errors };
}

export interface Sections {
  session?: Section<LiveSession | null>;
  worktrees?: Section<Worktree[]>;
  requests?: Section<Request[]>;
  sources?: Section<Item[]>;
  agents?: Section<AgentEntry[]>;
}

export interface Details {
  project: Project;
  sections: Sections;
  /** Every live Rex session by ID, so an agent's pane can be named by its session's label. */
  sessionLabels: Record<string, string>;
  errors: string[];
}

async function sessionsSection(ctx: Context, project: Project): Promise<{ section: Section<LiveSession | null>; labels: Record<string, string> }> {
  try {
    const live = await liveSessions(ctx.exec);
    const labels = Object.fromEntries(live.map((s) => [s.id, s.label]));
    const mine = live.find((s) => s.label === project.name);
    if (mine === undefined) {
      return { section: { data: null, errors: [] }, labels };
    }
    return { section: { data: { ...mine, tabs: await sessionTabs(ctx.exec, mine.id) }, errors: [] }, labels };
  } catch (error) {
    return { section: { data: null, errors: [{ target: "rex", message: messageOf(error) }] }, labels: {} };
  }
}

export async function projectDetails(ctx: Context, project: Project, names: readonly SectionName[]): Promise<Details> {
  const want = (name: SectionName) => names.includes(name);
  const [rex, worktrees, requests, sources, agents] = await Promise.all([
    want("session") || want("agents") ? sessionsSection(ctx, project) : undefined,
    want("worktrees") ? worktreesSection(ctx.exec, project.repos) : undefined,
    want("requests") ? requestsSection(ctx.exec, project.repos) : undefined,
    want("sources") ? sourcesSection(ctx.exec, project.sources, { timeoutMs: ctx.timeoutMs }) : undefined,
    want("agents") ? agentsSection(ctx, project) : undefined,
  ]);
  const sections: Sections = {
    ...(rex !== undefined && want("session") ? { session: rex.section } : null),
    ...(worktrees === undefined ? null : { worktrees }),
    ...(requests === undefined ? null : { requests }),
    ...(sources === undefined ? null : { sources }),
    ...(agents === undefined ? null : { agents }),
  };
  return { project, sections, sessionLabels: rex?.labels ?? {}, errors: [...ctx.errors] };
}

export interface Owner {
  dir: string;
  project?: Project;
  match?: Match;
}

export async function whichProject(ctx: Context, dir: string): Promise<Owner> {
  const at = await locate(ctx.exec, dir);
  const owner = ownerOf(ctx.projects, at);
  return { dir: at.dir, ...(owner === undefined ? null : { project: owner.project, match: owner.match }) };
}
