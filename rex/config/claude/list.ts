// The sessions the attach picker offers, small enough for an agent to read whole.

import { sep } from "node:path";
import { showsAgent, statusOf } from "#rex-claude/sessions";
import type { Agent, Group, Pane } from "#rex-claude/sessions";

export interface Entry {
  id: string;
  name?: string;
  status: Group;
  // Why a waiting session waits, when Claude says.
  detail?: string;
  cwd: string;
  kind: string;
  // The Rex pane showing the session, by session label, tab label, window, and block.
  session?: string;
  tab?: string;
  window?: string;
  block?: string;
}

function tilde(path: string, home: string): string {
  return path === home || path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path;
}

function entry(agent: Agent, panes: Pane[], home: string): Entry {
  const { group, text } = statusOf(agent);
  const pane = panes.find((p) => showsAgent(p, agent));
  const found: Entry = { id: agent.id ?? agent.sessionId ?? agent.name ?? "", status: group, cwd: tilde(agent.cwd, home), kind: agent.kind };
  if (agent.name) {
    found.name = agent.name;
  }
  if (text !== group) {
    found.detail = text;
  }
  if (pane !== undefined) {
    Object.assign(found, { session: pane.label, window: pane.window, block: pane.block });
  }
  if (pane?.tab) {
    found.tab = pane.tab;
  }
  return found;
}

export interface Listing {
  sessions: Entry[];
  errors?: string[];
}

export function compact(agents: Agent[], panes: Pane[], home: string, errors: string[] = []): Listing {
  const listing: Listing = { sessions: agents.map((agent) => entry(agent, panes, home)) };
  if (errors.length > 0) {
    listing.errors = errors;
  }
  return listing;
}
