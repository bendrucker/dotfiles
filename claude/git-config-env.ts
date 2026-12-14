// Expands the agent git config into GIT_CONFIG_* entries for Claude Code's
// env, since Claude Code's cloud upload refuses a GIT_CONFIG_* env that sets an
// include. git reads these after every config file.

import { join } from "node:path";

type Env = Record<string, string | undefined>;

export function agentGitConfigFile(env: Env): string {
  return join(env.XDG_CONFIG_HOME || join(env.HOME ?? "", ".config"), "git", "config.agent");
}

export function gitConfigEnv(path: string): Record<string, string> {
  const r = Bun.spawnSync({ cmd: ["git", "config", "--file", path, "--null", "--list"], stdout: "pipe", stderr: "ignore" });
  if (r.exitCode !== 0) {
    return {};
  }
  const entries = r.stdout.toString().split("\0").filter(Boolean);
  const env: Record<string, string> = { GIT_CONFIG_COUNT: String(entries.length) };
  for (const [i, entry] of entries.entries()) {
    // --null ends each entry with NUL and puts a newline between key and value.
    const [key = "", ...value] = entry.split("\n");
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value.join("\n");
  }
  return entries.length > 0 ? env : {};
}
