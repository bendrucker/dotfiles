// vm reads the tailnet identity from one Secrets Manager secret, so a local
// kinds file still naming the two Parameter Store parameters fails to load.
//
// EXPIRES: 2027-03-16 every machine has run scripts/install since this landed

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { missing } from "#migrations/migration";
import type { Context } from "#migrations/migration";

const PARAMETERS = /^client_id_parameter = "\/vm\/tailscale-client-id"\naudience_parameter = "\/vm\/tailscale-audience"$/m;

export function up(context: Context): void {
  const path = join(context.config, "vm", "kinds.toml");
  let kinds: string;
  try {
    kinds = readFileSync(path, "utf8");
  } catch (error) {
    if (missing(error)) {
      return;
    }
    throw error;
  }
  if (PARAMETERS.test(kinds)) {
    writeFileSync(path, kinds.replace(PARAMETERS, 'secret = "vm/tailscale"'));
  } else if (kinds.includes("_parameter")) {
    console.warn(`${path} names a tailnet parameter: replace it with secret = "<Secrets Manager name>"`);
  }
}
