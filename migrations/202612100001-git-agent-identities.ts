// git/install-agent-signing stopped writing per-org committer overrides under
// ~/.config/git/agent-identities, since agent sessions read config.agent as
// command-scope entries that can't follow its includeIf.
//
// EXPIRES: 2027-03-10 every machine has run scripts/install since agent-identities was retired

import { join } from "node:path";
import { removeTree } from "#migrations/migration";
import type { Context } from "#migrations/migration";

export async function up(context: Context): Promise<void> {
  await removeTree(context, join(context.config, "git", "agent-identities"));
}
