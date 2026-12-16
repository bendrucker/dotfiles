// The herdr removal stamped past its migration on a machine that had already
// recorded a later version, so the hook herdr's Claude integration wrote stayed
// behind. ~/.claude/hooks links into the claude repo's user/hooks, where the
// file sits untracked and holds claude-sync's dirty-tree gate shut.
//
// EXPIRES: 2027-03-16 every machine has run scripts/install since this landed

import { join } from "node:path";
import { removeTree } from "#migrations/migration";
import type { Context } from "#migrations/migration";

export async function up(context: Context): Promise<void> {
  await removeTree(context, join(context.home, ".claude", "hooks", "herdr-agent-state.sh"));
}
