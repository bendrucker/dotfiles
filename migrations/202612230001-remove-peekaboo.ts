// EXPIRES: 2027-03-23 every machine has run scripts/install since the removal

import { removeFormula } from "#migrations/migration";

export const platform = "darwin";

// steipete/tap now redirects peekaboo to openclaw/tap, so brew can't resolve the
// tap-qualified name on a machine that has it installed.
export async function up(): Promise<void> {
  await removeFormula("peekaboo");
}
