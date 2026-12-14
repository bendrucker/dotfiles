// The global excludes file became a regular file holding this repo's rules in
// a mise-managed block, so Claude Code's own appends stay out of the tracked
// file. mise refuses to edit a block through a symlink, so the old link goes
// before install-symlinks applies the block into a new file.
//
// EXPIRES: 2027-03-02 every machine has run scripts/install since the excludes file became a block

import { rmSync } from "node:fs";
import { join } from "node:path";
import { ownedLink } from "#migrations/migration";
import type { Context } from "#migrations/migration";

export async function up(context: Context): Promise<void> {
  const link = join(context.config, "git", "ignore");
  if (ownedLink(context, link)) {
    rmSync(link);
  }
}
