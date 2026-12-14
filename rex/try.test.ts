import { beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { must, quote, repoRoot, run, sandbox } from "#harness";
import type { Sandbox } from "#harness";

const script = join(repoRoot, "rex", "try.sh");

let box: Sandbox;
let home: string;
let worktree: string;

function tryConfig(args: string[], env: Record<string, string> = {}) {
  return run([script, ...args], {
    cwd: box.dir,
    path: [box.bin],
    env: { HOME: home, MISE_ORIGINAL_CWD: box.dir, ...env },
  });
}

function pointer(): string {
  return join(home, ".local", "state", "rex-try", "config");
}

beforeEach(() => {
  box = sandbox("rex-try");
  home = box.mkdir("home");
  worktree = box.mkdir("worktree");
  box.write("worktree/rex/config/init.lua", "");
  box.stub("rex", `echo "$*" >> ${quote(box.path("calls"))}
if [ -n "\${REX_TRY_IGNORE:-}" ]; then echo "$*" >> ${quote(box.path("ignored"))}; fi`);
});

describe("try", () => {
  test("points the deployed config at a worktree and reloads", () => {
    const result = tryConfig([worktree]);

    expect(result.status).toBe(0);
    expect(box.read("home/.local/state/rex-try/config")).toBe(`${worktree}/rex/config/init.lua\n`);
    expect(box.read("calls")).toBe(`config check ${worktree}/rex/config/init.lua\n--autostart=false config reload\n`);
  });

  test("defaults to the worktree mise was run from", () => {
    must(["git", "init", "--quiet", "--template=", worktree]);
    const top = must(["git", "-C", worktree, "rev-parse", "--show-toplevel"]).trim();

    const result = tryConfig([], { MISE_ORIGINAL_CWD: join(worktree, "rex") });

    expect(result.status).toBe(0);
    expect(box.read("home/.local/state/rex-try/config")).toBe(`${top}/rex/config/init.lua\n`);
  });

  test("refuses a directory without a Rex config", () => {
    const result = tryConfig([home]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("no Rex config");
    expect(existsSync(pointer())).toBe(false);
    expect(existsSync(box.path("calls"))).toBe(false);
  });
});

describe("one trial at a time", () => {
  test("refuses while another worktree is loaded", () => {
    const other = box.mkdir("other");
    box.write("other/rex/config/init.lua", "");
    expect(tryConfig([other]).status).toBe(0);

    const result = tryConfig([worktree]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`a trial of ${other} since `);
    expect(result.stderr).toContain("mise run rex:restore");
    expect(box.read("home/.local/state/rex-try/config")).toBe(`${other}/rex/config/init.lua\n`);
  });

  test("checks the named config, not the loaded trial", () => {
    expect(tryConfig([worktree]).status).toBe(0);

    expect(box.read("ignored")).toBe(`config check ${worktree}/rex/config/init.lua\n`);
  });

  test("reloads the same worktree again", () => {
    expect(tryConfig([worktree]).status).toBe(0);

    expect(tryConfig([worktree]).status).toBe(0);
  });

  test("replaces a pointer to a removed worktree", () => {
    box.write("home/.local/state/rex-try/config", "/gone/rex/config/init.lua\n");

    expect(tryConfig([worktree]).status).toBe(0);
    expect(box.read("home/.local/state/rex-try/config")).toBe(`${worktree}/rex/config/init.lua\n`);
  });
});

describe("status", () => {
  test("names the loaded worktree and when it was loaded", () => {
    expect(tryConfig([worktree]).status).toBe(0);

    const result = tryConfig(["--status"]);

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(new RegExp(`^${worktree} since \\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}\\n$`));
  });

  test("says deployed with no trial loaded", () => {
    const result = tryConfig(["--status"]);

    expect(result.stdout).toBe("deployed\n");
    expect(existsSync(box.path("calls"))).toBe(false);
  });
});

test("restore removes the pointer and reloads", () => {
  expect(tryConfig([worktree]).status).toBe(0);

  const result = tryConfig(["--restore"]);

  expect(result.status).toBe(0);
  expect(existsSync(pointer())).toBe(false);
  expect(box.read("calls")).toEndWith("--autostart=false config reload\n--autostart=false config reload\n");
});
