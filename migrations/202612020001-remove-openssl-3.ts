// Homebrew moved the `openssl` alias the root Brewfile declares from openssl@3
// to openssl@4, which left openssl@3 installed on request and declared nowhere.
//
// EXPIRES: 2027-06-02 every machine has run scripts/install since the alias moved

import { $ } from "bun";
import { removeFormula } from "#migrations/migration";

// A formula that still links openssl@3 keeps it, and brew uninstall would
// refuse it anyway. Skipping rather than failing keeps the nightly install
// running on a machine whose Brewfile.local depends on it.
export async function up(): Promise<void> {
  const brew = Bun.which("brew", { PATH: process.env.PATH });
  if (brew === null) {
    return;
  }

  const env = { ...process.env, HOMEBREW_NO_AUTO_UPDATE: "1", HOMEBREW_NO_ENV_HINTS: "1" };
  const users = await $`cat /dev/null | ${brew} uses --installed openssl@3 2> ${Bun.stderr}`.env(env).nothrow().quiet();
  if (users.exitCode !== 0 || users.stdout.toString().trim() !== "") {
    return;
  }

  await removeFormula("openssl@3");
}
