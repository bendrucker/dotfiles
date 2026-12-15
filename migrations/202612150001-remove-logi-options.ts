// LinearMouse, already in the Brewfile, covers mouse remapping. Options+ ran
// two always-on agents that cost about two CPU-hours a day.
//
// EXPIRES: 2027-06-15 every machine has run scripts/install since the root Brewfile dropped it

import { log } from "#gum";
import { removeCask } from "#migrations/migration";

export const platform = "darwin";

// The cask's uninstall removes system launchd jobs and files under /Library, so
// brew asks for sudo. Unattended, that prompt has no one to answer it. The
// migration throws there instead, which leaves its stamp unset until the next
// interactive install.
export async function up(): Promise<void> {
  await removeOptionsPlus(process.env.NONINTERACTIVE === undefined);
}

export async function removeOptionsPlus(interactive: boolean): Promise<void> {
  if (!interactive) {
    await log("warn", "logi-options+ needs sudo to uninstall: it is removed at the next interactive install");
    throw new Error("logi-options+ uninstall deferred to an interactive install");
  }
  await removeCask("logi-options+");
}
