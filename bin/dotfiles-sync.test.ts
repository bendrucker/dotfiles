import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeStub } from "#harness";
import { fixture } from "#harness/fixture";
import { createSigner, landCommit, trustSigner } from "#harness/git";

// Run as the launchd job runs it, so the exit status, the log, and the
// notification are read off the real script rather than off its parts.
const script = join(import.meta.dir, "dotfiles-sync");

let sandbox: string;
let stubs: string;
let repo: string;
let origin: string;

const parentPath = process.env.PATH;

// The user's global git config can sign commits through an agent a sandboxed
// run can't reach, so every git here, the script's included, ignores it.
const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Spec",
  GIT_AUTHOR_EMAIL: "spec@example.test",
  GIT_COMMITTER_NAME: "Spec",
  GIT_COMMITTER_EMAIL: "spec@example.test",
};

interface Run {
  status: number;
  stdout: string;
  stderr: string;
}

function sync(...args: string[]): Run {
  const spawned = Bun.spawnSync({
    cmd: [script, ...args],
    env: {
      ...env,
      PATH: `${stubs}:${parentPath}`,
      DOTFILES_HOME: repo,
      RELOAD_LOG: join(sandbox, "reload.log"),
      BOOTSTRAP_LOG: join(sandbox, "bootstrap.log"),
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    status: spawned.exitCode,
    stdout: spawned.stdout.toString(),
    stderr: spawned.stderr.toString(),
  };
}

function writeScript(path: string, body: string): void {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

// Shadow git with a stub that runs `body` on a `submodule` invocation and hands
// every other invocation to the real git.
function stubGit(body: string): void {
  const realGit = Bun.which("git", { PATH: parentPath });
  if (realGit === null) {
    throw new Error("git is not on PATH");
  }
  writeStub(
    join(stubs, "git"),
    ['for a in "$@"; do', `  [ "$a" = submodule ] && { ${body}; }`, "done", `exec ${realGit} "$@"`].join("\n"),
  );
}

function readLog(name: string): string {
  try {
    return readFileSync(join(sandbox, name), "utf8");
  } catch {
    return "";
  }
}

function run(cmd: string[]): void {
  const result = Bun.spawnSync({ cmd, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) {
    throw new Error(`${cmd.join(" ")} exited ${result.exitCode}: ${result.stderr.toString()}`);
  }
}

// Land a commit on origin that the clone has not pulled, optionally carrying a
// .gitignore rule this checkout has no way to know about yet.
function pushCommit(rule?: string): void {
  const files: Record<string, string> = { "landed.txt": "landed\n" };
  if (rule !== undefined) {
    files[".gitignore"] = `${rule}\n`;
  }
  const signer = createSigner(join(sandbox, "signer"));
  trustSigner(repo, signer);
  landCommit(origin, files, "landed", "main", signer);
}

// An uninitialized submodule is what a failed update, or one newly added
// upstream, leaves behind.
function addSubmodule({ initialized }: { initialized: boolean }): void {
  const sub = join(sandbox, "sub");
  run(["git", "init", "-q", "-b", "main", sub]);
  run(["git", "-C", sub, "commit", "-q", "--allow-empty", "-m", "sub"]);
  run(["git", "-C", repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", sub, "sub"]);
  run(["git", "-C", repo, "commit", "-q", "-m", "submodule"]);
  run(["git", "-C", repo, "push", "-q", "origin", "main"]);
  if (!initialized) {
    run(["git", "-C", repo, "submodule", "deinit", "-q", "-f", "sub"]);
  }
}

function buildRepo(root: string): void {
  const repoDir = join(root, "repo");
  const originDir = join(root, "origin.git");
  run(["git", "init", "-q", "--bare", "-b", "main", originDir]);
  run(["git", "init", "-q", "-b", "main", repoDir]);
  // So an example can take the executable bit off a tracked script without the
  // gate seeing a modified file.
  run(["git", "-C", repoDir, "config", "core.fileMode", "false"]);
  run(["git", "-C", repoDir, "remote", "add", "origin", originDir]);

  writeFileSync(join(repoDir, "file.txt"), "tracked\n");
  mkdirSync(join(repoDir, "bin"));
  mkdirSync(join(repoDir, "scripts"));
  writeScript(
    join(repoDir, "bin", "dotfiles-reload"),
    [String.raw`printf 'reloaded\n' >>"$RELOAD_LOG"`, 'exit "${RELOAD_STATUS:-0}"'].join("\n"),
  );
  writeScript(join(repoDir, "scripts", "bootstrap"), `printf '%s\\n' "$*" >>"$BOOTSTRAP_LOG"`);

  run(["git", "-C", repoDir, "add", "-A"]);
  run(["git", "-C", repoDir, "commit", "-q", "-m", "initial"]);
  run(["git", "-C", repoDir, "push", "-q", "-u", "origin", "main"]);
  run(["git", "-C", repoDir, "remote", "set-head", "origin", "main"]);
}

const copyRepo = fixture(buildRepo);

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), "dotfiles-sync-"));
  stubs = join(sandbox, "stub");
  repo = join(sandbox, "repo");
  origin = join(sandbox, "origin.git");
  mkdirSync(stubs);

  // gum prefixes each line with the level, as the real gum does with no --time
  // set, because the fingerprint the nightly report latches on is read off that
  // prefix.
  writeStub(
    join(stubs, "gum"),
    [
      'case "$1" in',
      "  spin)",
      "    shift",
      '    while [ "$#" -gt 0 ] && [ "$1" != "--" ]; do shift; done',
      '    [ "$1" = "--" ] && shift',
      '    exec "$@"',
      "    ;;",
      "  log)",
      '    case "$3" in',
      "      warn)  level=WARN ;;",
      "      error) level=ERRO ;;",
      "      *)     level=INFO ;;",
      "    esac",
      '    for last; do :; done',
      String.raw`    printf "%s %s\n" "$level" "$last" >&2`,
      "    ;;",
      "esac",
      "exit 0",
    ].join("\n"),
  );

  writeStub(join(stubs, "osascript"), `printf '%s\\n' "$2" >>"${join(sandbox, "notifications")}"`);
  writeStub(join(stubs, "things"), `printf 'todo\\n' >>"${join(sandbox, "todos")}"`);

  copyRepo(sandbox);
});

afterEach(() => {
  rmSync(sandbox, { recursive: true, force: true });
});

// Under the shell's `set -e`, the already-current path (git_sync returns 2) had
// to map to exit 0 rather than abort the script with the raw "current" code.
test("exits 0 when the repo is already up to date", () => {
  const result = sync();
  expect(result.status).toBe(0);
  expect(result.stderr).toContain("Already up to date");
  expect(readLog("reload.log")).toBe("");
});

// A fetch with nothing to pull says nothing about the submodules. An update that
// failed once leaves the superproject reading as current on every run after it,
// so a sync that returned early here would strand them at the wrong revision.
test("updates the submodules when the repo is already up to date", () => {
  addSubmodule({ initialized: false });
  stubGit(`printf 'update\\n' >>"${join(sandbox, "submodule.log")}"; exit 0`);

  const result = sync();
  expect(result.status).toBe(0);
  expect(result.stderr).toContain("Already up to date");
  expect(readLog("submodule.log")).toBe("update\n");
});

test("leaves the submodules alone when each is at its pinned revision", () => {
  addSubmodule({ initialized: true });
  stubGit(`printf 'update\\n' >>"${join(sandbox, "submodule.log")}"`);

  const result = sync();
  expect(result.status).toBe(0);
  expect(readLog("submodule.log")).toBe("");
});

// A dirty working tree is caught before the sync. Without a terminal it renders
// the diff, notifies, and aborts.
test("exits 1 when the working tree is dirty", () => {
  writeFileSync(join(repo, "dirty"), "");
  run(["git", "-C", repo, "add", "dirty"]);

  const result = sync();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Local changes present");
  expect(readLog("notifications")).toContain("Skipped: local changes present");
});

// The rule and the files it covers ship in the same commit, so the rule can only
// reach this checkout through the pull the gate is blocking. Judged against the
// .gitignore on disk the tree stays dirty every night forever.
test("syncs past an untracked path the incoming .gitignore covers", () => {
  pushCommit("scratch/");
  mkdirSync(join(repo, "scratch"));
  writeFileSync(join(repo, "scratch", "note.txt"), "note\n");

  const result = sync();
  expect(result.status).toBe(0);
  expect(result.stderr).toContain("ignored by the incoming .gitignore");
});

// .gitignore says nothing about a path git already tracks, so nothing the pull
// carries may wave one through.
test("still blocks a tracked modification", () => {
  pushCommit("scratch/");
  writeFileSync(join(repo, "file.txt"), "edited\n");

  const result = sync();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Local changes present");
});

test("still blocks an untracked path neither .gitignore covers", () => {
  pushCommit("scratch/");
  writeFileSync(join(repo, "stray.txt"), "stray\n");

  const result = sync();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Local changes present");
});

// `git diff HEAD` names no untracked file, so the report of a block over one used
// to carry an empty diff.
test("renders the diff of an untracked file", () => {
  writeFileSync(join(repo, "stray.txt"), "stray\n");

  const result = sync();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("+++ b/stray.txt");
  expect(result.stderr).toContain("+stray");
});

// The nightly report fingerprints on fields 2-4 of the WARN and ERRO lines, and
// "Local changes present - skipping sync" reads the same whatever is dirty. The
// paths need a line of their own, or a block recurring over a different dirty set
// files no to-do after the first and the deadlock goes silent.
test("puts the blocking paths in fields 2-4 of a line of their own", () => {
  writeFileSync(join(repo, "stray.txt"), "stray\n");

  const result = sync();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("WARN stray.txt");
});

test("exits 1 and notifies when the sync itself fails", () => {
  const notARepo = join(sandbox, "not-a-repo");
  mkdirSync(notARepo);

  const result = Bun.spawnSync({
    cmd: [script],
    env: { ...env, PATH: `${stubs}:${parentPath}`, DOTFILES_HOME: notARepo },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(result.exitCode).toBe(1);
  expect(readLog("notifications")).toContain("Failed: could not sync");
});

test("reloads the running config and notifies once the pull moved the tree", () => {
  pushCommit();

  const result = sync();
  expect(result.status).toBe(0);
  expect(result.stderr).toContain("Successfully updated to");
  expect(readLog("reload.log")).toBe("reloaded\n");
  expect(readLog("notifications")).toContain("Updated to");
  expect(existsSync(join(repo, "landed.txt"))).toBe(true);
});

// The sync it follows has already succeeded, and stale in-memory config resolves
// itself the next time the program starts.
test("downgrades a failing reload to a warning", () => {
  pushCommit();

  const result = Bun.spawnSync({
    cmd: [script],
    env: {
      ...env,
      PATH: `${stubs}:${parentPath}`,
      DOTFILES_HOME: repo,
      RELOAD_LOG: join(sandbox, "reload.log"),
      RELOAD_STATUS: "1",
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(result.exitCode).toBe(0);
  expect(result.stderr.toString()).toContain("WARN some config reloads had issues");
});

test("exits 1 and notifies when the submodule update fails", () => {
  addSubmodule({ initialized: false });
  pushCommit();
  stubGit("exit 1");

  const result = sync();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("ERRO Submodule update failed");
  expect(readLog("notifications")).toContain("Failed: submodules");
  expect(readLog("reload.log")).toBe("");
});

// The symlink refresh is opt-in, and the launchd job skips it. Bootstrap reaches
// the reload through scripts/install once its own changes are in place, so this
// path must not run the reload itself.
test("--bootstrap re-runs bootstrap instead of the reload", () => {
  pushCommit();

  const result = sync("--bootstrap");
  expect(result.status).toBe(0);
  expect(readLog("bootstrap.log")).toBe("--no-prompt\n");
  expect(readLog("reload.log")).toBe("");
});

test("--bootstrap re-runs bootstrap when the repo is already up to date", () => {
  const result = sync("--bootstrap");
  expect(result.status).toBe(0);
  expect(result.stderr).toContain("Already up to date");
  expect(readLog("bootstrap.log")).toBe("--no-prompt\n");
  expect(readLog("reload.log")).toBe("");
});

// The shell fell through to the reload when the bootstrap script was not
// executable, so a caller that asked for a symlink refresh got a config reload
// and was told it had succeeded.
test("--bootstrap fails rather than falling through to the reload", () => {
  pushCommit();
  chmodSync(join(repo, "scripts", "bootstrap"), 0o644);

  const result = sync("--bootstrap");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("is not executable - cannot bootstrap");
  expect(readLog("bootstrap.log")).toBe("");
  expect(readLog("reload.log")).toBe("");
});

// Unknown arguments have never meant anything here.
test("treats an unrecognized argument as a plain sync", () => {
  pushCommit();

  const result = sync("--nonsense");
  expect(result.status).toBe(0);
  expect(readLog("reload.log")).toBe("reloaded\n");
  expect(readLog("bootstrap.log")).toBe("");
});
