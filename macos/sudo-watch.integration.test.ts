import { afterAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { repoRoot, run } from "#harness";

const script = join(repoRoot, "macos", "sudo-watch");
const module = "/usr/local/lib/pam/pam_watchid.so";
const policy = "/etc/pam.d/sudo_local";

// Changes how the machine's sudo authenticates, so only a disposable runner,
// whose sudo takes no password, may run it.
const disposable = process.env.GITHUB_ACTIONS === "true" && process.platform === "darwin";

describe.skipIf(!disposable)("sudo-watch", () => {
  afterAll(() => {
    run([script, "uninstall"]);
  });

  // Each install compiles the module, which is slow on a cold runner.
  test("installs a module that sudo loads, and installs over itself", () => {
    for (const _ of [1, 2]) {
      const r = run([script, "install"]);
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
    }

    expect(existsSync(module)).toBe(true);
    expect(existsSync(policy)).toBe(true);
    expect(run(["sudo", "-n", "true"]).status).toBe(0);
  }, 120_000);

  test("uninstalls everything it installed", () => {
    expect(run([script, "uninstall"]).status).toBe(0);

    expect(existsSync(module)).toBe(false);
    expect(existsSync(policy)).toBe(false);
    expect(run(["sudo", "-n", "true"]).status).toBe(0);
  });
});
