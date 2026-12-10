// git/install-agent-signing hands the agent git config to Claude Code as
// GIT_CONFIG_* entries in a settings.d fragment, and stopped writing
// config.agent and the per-org files it included. Only files carrying the
// installer's header go, so a hand-written config.agent stays.
//
// EXPIRES: 2027-03-10 every machine has run scripts/install since config.agent was retired

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Context, exists, removeTree } from "#migrations/migration";

const HEADER = "# Written by git/install-agent-signing.";

export async function up(context: Context): Promise<void> {
  const dir = join(context.config, "git");
  const agent = join(dir, "config.agent");
  if (!exists(agent) || !readFileSync(agent, "utf8").startsWith(HEADER)) return;
  await removeTree(context, join(dir, "agent-identities"));
  await removeTree(context, agent);
}
