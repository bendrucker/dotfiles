import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { alignColumns } from "#worktree/table";
import { holdsWorktrees, parseDuration } from "#worktree/state";
import type { Worktree } from "#worktree/state";
import { ARM_IDLE, checklist, classifyArm, classifySurvivor, isArm, parseOptions, plural } from "./wt-prune";
import type { Candidate, Decision, Options, Report, SurvivorState } from "./wt-prune";
import type { JsonObject } from "#json";

// `step prune` reports nothing integrated, so every survivor reaches the forge
// pass. `remove` only logs, so a dry run that wrongly removed leaves a trace.
// `config state default-branch get` names the branch wt would refuse to remove.
const WT_STUB = `#!/usr/bin/env bash
case "$1" in
  --stub-check) echo "wt stub"; exit 0 ;;
  step)   printf 'step %s\\n' "$*" >>"$WT_STEP_LOG"; echo "[]" ;;
  list)   cat "$WT_LIST_JSON" ;;
  remove) printf 'remove %s\\n' "$*" >>"$WT_REMOVE_LOG"; exit "\${WT_REMOVE_RC:-0}" ;;
  config) echo main ;;
esac
exit 0
`;

// `gh pr view <branch> --json … --jq …` resolves to the state under test, with
// $PR_HEAD as the tip the forge holds. An empty state file mimics a branch with no PR, where real gh exits
// nonzero and says so on stderr, and FAIL mimics a lookup that failed. Every call is logged, so a case can assert the
// forge was never consulted.
const GH_STUB = `#!/usr/bin/env bash
[ "$1" = "--stub-check" ] && { echo "gh stub"; exit 0; }
printf 'gh %s\\n' "$*" >>"$GH_LOG"
if [ "$1" = "pr" ] && [ "$2" = "view" ]; then
  state="$(cat "$PR_STATE_FILE")"
  case "$state" in
    "") echo "no pull requests found for branch \\"$3\\"" >&2; exit 1 ;;
    FAIL) echo "HTTP 401: Bad credentials" >&2; exit 1 ;;
  esac
  printf '%s\\t42\\t%s\\n' "$state" "\${PR_HEAD:-}"
fi
exit 0
`;

// $GUM_CHOOSE picks the offered lines it matches, and nothing when it is unset,
// which is what escape or an empty selection produces. $GUM_CONFIRM_RC is the
// answer to the local-only confirm. Present on the non-interactive path too, so
// an accidental call cannot escape to the real binary and draw a checklist at
// whoever is running these.
const GUM_STUB = `#!/usr/bin/env bash
[ "$1" = "--stub-check" ] && { echo "gum stub"; exit 0; }
printf 'gum %s\\n' "$*" >>"$GUM_LOG"
case "$1" in
  choose)
    offered="$(cat)"
    [ -n "\${GUM_CHOOSE:-}" ] && printf '%s\\n' "$offered" | grep -F "$GUM_CHOOSE"
    ;;
  confirm) exit "\${GUM_CONFIRM_RC:-0}" ;;
esac
exit 0
`;

// Lists each path in $LSOF_CWDS as a process's working directory. An empty file
// mimics an lsof that is absent or could not answer.
const LSOF_STUB = `#!/usr/bin/env bash
[ "$1" = "--stub-check" ] && { echo "lsof stub"; exit 0; }
while read -r cwd; do printf 'p1\\nfcwd\\nn%s\\n' "$cwd"; done <"$LSOF_CWDS"
`;

const SCRIPT = join(import.meta.dir, "wt-prune");
const STUBBED = ["wt", "gh", "gum", "lsof"];
const environment = { PATH: process.env.PATH, cwd: process.cwd() };

let sandbox: string;
let repo: string;

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), "wt-prune-"));
  repo = join(sandbox, "repo");

  const stubs = join(sandbox, "stub");
  mkdirSync(stubs);
  writeStub(join(stubs, "wt"), WT_STUB);
  writeStub(join(stubs, "gh"), GH_STUB);
  writeStub(join(stubs, "gum"), GUM_STUB);
  writeStub(join(stubs, "lsof"), LSOF_STUB);

  process.env.PATH = `${stubs}:${environment.PATH}`;
  process.env.WT_LIST_JSON = join(sandbox, "list.json");
  process.env.WT_REMOVE_LOG = join(sandbox, "removed.log");
  process.env.WT_STEP_LOG = join(sandbox, "step.log");
  process.env.GH_LOG = join(sandbox, "gh.log");
  process.env.GUM_LOG = join(sandbox, "gum.log");
  process.env.PR_STATE_FILE = join(sandbox, "pr_state");
  process.env.LSOF_CWDS = join(sandbox, "cwds");
  // The branch pass runs real git, so keep the machine's config out of it.
  process.env.GIT_CONFIG_GLOBAL = "/dev/null";
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  delete process.env.WT_ALL;
  delete process.env.WT_PRUNE_MIN_AGE;

  for (const logVar of ["WT_REMOVE_LOG", "WT_STEP_LOG", "GH_LOG", "GUM_LOG"]) {
    writeFileSync(process.env[logVar] as string, "");
  }
  writeFileSync(process.env.PR_STATE_FILE, "MERGED");
  processesIn(["/"]);

  // A real repo with a github origin, so the host resolution routes the forge
  // lookup to gh. Worktree contents are canned in the fixtures below.
  mkdirSync(repo);
  git(["init", "-q", "-b", "main", repo]);
  git(["-C", repo, "remote", "add", "origin", "https://github.com/test/repo.git"]);

  proveStubs();
});

afterEach(() => {
  process.env.PATH = environment.PATH;
  for (const name of [
    "GUM_CHOOSE",
    "GUM_CONFIRM_RC",
    "WT_LIST_JSON",
    "WT_REMOVE_LOG",
    "WT_STEP_LOG",
    "GH_LOG",
    "GUM_LOG",
    "PR_STATE_FILE",
    "PR_HEAD",
    "LSOF_CWDS",
    "WT_ALL",
    "WT_PRUNE_MIN_AGE",
    "GIT_CONFIG_GLOBAL",
    "GIT_CONFIG_NOSYSTEM",
  ]) {
    delete process.env[name];
  }
  rmSync(sandbox, { recursive: true, force: true });
});

function writeStub(path: string, script: string): void {
  writeFileSync(path, script);
  chmodSync(path, 0o755);
}

function git(args: string[], env: Record<string, string> = {}): void {
  const run = Bun.spawnSync({ cmd: ["git", ...args], env: { ...process.env, ...env }, stdin: "ignore" });
  if (run.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
  }
}

const OLD = "2020-01-01T00:00:00Z";

function oldCommit(): void {
  git(["-C", repo, "config", "user.name", "t"]);
  git(["-C", repo, "config", "user.email", "t@t.com"]);
  writeFileSync(join(repo, "f"), "x");
  git(["-C", repo, "add", "f"]);
  git(["-C", repo, "commit", "-q", "-m", "init"], { GIT_AUTHOR_DATE: OLD, GIT_COMMITTER_DATE: OLD });
}

// The PATH edit above is the whole isolation these cases have. A stub that did
// not shadow its real binary would let a case reach the network, the forge, or
// a real removal and still look like it passed.
function proveStubs(): void {
  for (const name of STUBBED) {
    const run = Bun.spawnSync({ cmd: [name, "--stub-check"], env: process.env, stdin: "ignore" });
    const said = run.stdout.toString().trim();
    if (said !== `${name} stub`) {
      throw new Error(`the ${name} stub is not on PATH: --stub-check said ${JSON.stringify(said)}`);
    }
  }
}

interface Result {
  status: number;
  stdout: string;
  stderr: string;
}

function prune(args: string[], env: Record<string, string> = {}): Result {
  const run = Bun.spawnSync({
    cmd: [SCRIPT, ...args],
    cwd: repo,
    env: { ...process.env, ...env },
    stdin: "ignore",
  });
  return {
    status: run.exitCode,
    stdout: run.stdout.toString(),
    stderr: run.stderr.toString(),
  };
}

function log(name: "WT_REMOVE_LOG" | "WT_STEP_LOG" | "GH_LOG" | "GUM_LOG"): string {
  return readFileSync(process.env[name] as string, "utf8");
}

function prStateIs(state: string): void {
  writeFileSync(process.env.PR_STATE_FILE as string, state);
}

function listing(entries: JsonObject[]): void {
  writeFileSync(process.env.WT_LIST_JSON as string, JSON.stringify({ schema: 2, items: entries }));
}

interface Row {
  branch: string;
  path: string;
  main?: boolean;
  current?: boolean;
  state?: string;
  upstream?: { ahead: number; behind: number } | null;
  dirty?: boolean;
  lock?: string;
  committed?: string;
}

// A `wt list --format=json` schema 2 item. An empty branch is a detached HEAD.
function worktree({
  branch,
  path,
  main = false,
  current = false,
  state,
  upstream = { ahead: 0, behind: 0 },
  dirty = false,
  lock,
  committed = "1970-01-01T00:16:40Z",
}: Row) {
  return {
    branch: branch === "" ? null : branch,
    head: { committed_at: committed },
    worktree: {
      path,
      main,
      current,
      ...(lock === undefined ? null : { locked: { reason: lock } }),
      changes: { staged: false, modified: dirty, untracked: false, renamed: false, deleted: false },
    },
    ...(upstream === null ? null : { upstream: { remote: "origin", ...upstream } }),
    display: state === undefined ? {} : { state },
  };
}

// A merged survivor whose branch still diverges from main (the squash-merge
// shape): the integration pass misses it, the forge state carries the removal.
function mergedSurvivor(): void {
  listing([
    worktree({ branch: "main", main: true, current: true, path: "/repo" }),
    worktree({ branch: "feature-x", path: "/repo/.worktrees/feature-x" }),
  ]);
}

// A repo whose main worktree sits on a topic branch leaves the default branch
// checked out in a linked worktree. `wt step prune` skips that branch, it has
// no PR, and `wt remove` refuses it, so the age pass used to retry a removal
// that always fails.
function defaultBranchWorktree(): void {
  listing([
    worktree({ branch: "topic", main: true, current: true, path: "/repo" }),
    worktree({ branch: "main", path: "/repo/.worktrees/main" }),
  ]);
}

function dirtySurvivor(): string {
  oldCommit();
  const path = join(repo, ".worktrees", "feature-x");
  git(["-C", repo, "worktree", "add", "-q", "-b", "feature-x", path]);
  writeFileSync(join(path, "f"), "edited");
  writeFileSync(join(path, "scratch"), "new");
  listing([
    worktree({ branch: "main", main: true, current: true, path: repo }),
    worktree({ branch: "feature-x", path, dirty: true }),
  ]);
  return path;
}

// A merged, locked worktree last touched `days` ago. Its directory is gone, so
// the reported commit is the only clock left to read, since no test can set the
// birth time of a git dir. Git still holds the lock.
function lockedSurvivor(days: number): string {
  oldCommit();
  const path = join(repo, ".worktrees", "feature-x");
  git(["-C", repo, "worktree", "add", "-q", "--lock", "--reason", "nightly run", "-b", "feature-x", path]);
  rmSync(path, { recursive: true });
  listing([
    worktree({ branch: "main", main: true, current: true, path: repo }),
    worktree({ branch: "feature-x", path, lock: "nightly run", committed: daysAgo(days) }),
  ]);
  return path;
}

// A pushed worktree with an open PR, last touched `days` ago, on the same clock.
function openSurvivor(days: number, row: Partial<Row> = {}): string {
  const path = join(repo, ".worktrees", "feature-x");
  listing([
    worktree({ branch: "main", main: true, current: true, path: repo }),
    worktree({ branch: "feature-x", path, upstream: { ahead: 0, behind: 0 }, committed: daysAgo(days), ...row }),
  ]);
  prStateIs("OPEN");
  return path;
}

function daysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString();
}

function lockReason(): string | undefined {
  const run = Bun.spawnSync({ cmd: ["git", "-C", repo, "worktree", "list", "--porcelain"] });
  return /^locked (.+)$/m.exec(run.stdout.toString())?.[1];
}

function processesIn(paths: string[]): void {
  writeFileSync(process.env.LSOF_CWDS as string, paths.map((path) => `${path}\n`).join(""));
}

function archives(): string {
  const run = Bun.spawnSync({ cmd: ["git", "-C", repo, "for-each-ref", "--format=%(refname)", "refs/archive"] });
  return run.stdout.toString();
}

function failingCommitTree(): Record<string, string> {
  const real = Bun.which("git", { PATH: environment.PATH }) as string;
  const dir = join(sandbox, "failing-git");
  mkdirSync(dir);
  writeStub(join(dir, "git"), `#!/usr/bin/env bash
for arg; do [ "$arg" = commit-tree ] && exit 1; done
exec ${real} "$@"
`);
  return { PATH: `${dir}:${process.env.PATH}` };
}

describe("classifySurvivor decision matrix", () => {
  // A remove decision carries a mode (delete-branch / keep-branch) that the
  // passes map to the wt remove flags. keep/defer carry no mode. Branch
  // deletion keys off the mode token, and the reason stays display-only.
  const survivor = (fields: Partial<SurvivorState>): SurvivorState => ({
    prState: "",
    onRemote: false,
    clean: true,
    isCurrent: false,
    holdsWorktrees: false,
    integrated: false,
    lock: "none",
    armIdle: false,
    resting: false,
    beforeEnabled: false,
    ageExceeded: false,
    idleExceeded: false,
    ...fields,
  });

  const cases: [string, SurvivorState, Decision][] = [
    // Merged wins over a dirty tree and over local commits ahead, which a
    // squash merge leaves. The uncommitted files never landed, so they are kept.
    [
      "merged beats a dirty local-only tree",
      survivor({ prState: "MERGED", clean: false, beforeEnabled: true, ageExceeded: true }),
      { action: "remove", reason: "merged, archived", mode: "archive" },
    ],
    [
      "merged and clean",
      survivor({ prState: "MERGED", onRemote: true }),
      { action: "remove", reason: "merged", mode: "delete-branch" },
    ],
    // Closed, backed up on a remote, clean: recoverable, so remove.
    [
      "closed, on a remote and clean",
      survivor({ prState: "CLOSED", onRemote: true }),
      { action: "remove", reason: "closed, recoverable", mode: "delete-branch" },
    ],
    // Closed but local-only or dirty: keep, the work is only here.
    [
      "closed and local-only",
      survivor({ prState: "CLOSED" }),
      { action: "keep", reason: "local-only" },
    ],
    [
      "closed and dirty",
      survivor({ prState: "CLOSED", onRemote: true, clean: false }),
      { action: "keep", reason: "dirty & closed" },
    ],
    [
      "an open PR is preserved",
      survivor({ prState: "OPEN", onRemote: true }),
      { action: "keep", reason: "open PR" },
    ],
    [
      "an open PR holding all of a resting worktree's work",
      survivor({ prState: "OPEN", onRemote: true, beforeEnabled: true, resting: true }),
      { action: "remove", reason: "open PR, pushed", mode: "keep-branch" },
    ],
    [
      "a resting open PR with unpushed commits",
      survivor({ prState: "OPEN", beforeEnabled: true, resting: true }),
      { action: "keep", reason: "open PR" },
    ],
    [
      "a resting open PR with the age pass off",
      survivor({ prState: "OPEN", onRemote: true, resting: true }),
      { action: "keep", reason: "open PR" },
    ],
    [
      "a resting open PR with a stale lock",
      survivor({ prState: "OPEN", onRemote: true, beforeEnabled: true, resting: true, lock: "stale" }),
      { action: "remove", reason: "open PR, pushed", mode: "keep-branch" },
    ],
    [
      "a closed PR with a stale lock",
      survivor({ prState: "CLOSED", onRemote: true, lock: "stale" }),
      { action: "remove", reason: "closed, recoverable", mode: "delete-branch" },
    ],
    // The current worktree is never force-removed, even when merged.
    [
      "the current worktree",
      survivor({ prState: "MERGED", clean: false, isCurrent: true }),
      { action: "keep", reason: "current worktree" },
    ],
    // Pushed with no PR and not yet aged: defer, do not auto-remove.
    [
      "no PR, pushed, not yet aged",
      survivor({ onRemote: true, beforeEnabled: true }),
      { action: "defer", reason: "local-only" },
    ],
    // Old and clean with no decisive PR state: remove but keep the branch, so
    // committed work survives.
    [
      "no PR, aged out",
      survivor({ beforeEnabled: true, ageExceeded: true }),
      { action: "remove", reason: "aged out", mode: "keep-branch" },
    ],
    // Age applies whatever the PR state: an old, clean open-PR checkout ages out.
    [
      "an open PR that aged out",
      survivor({ prState: "OPEN", onRemote: true, beforeEnabled: true, ageExceeded: true }),
      { action: "remove", reason: "aged out", mode: "keep-branch" },
    ],
    // The age pass is masked under -i, which reaches the classifier as a
    // disabled before pass so the candidate falls through to the checklist.
    [
      "aged out with the age pass masked off",
      survivor({ ageExceeded: true }),
      { action: "defer", reason: "local-only" },
    ],
    [
      "a merged tree holding another worktree",
      survivor({ prState: "MERGED", holdsWorktrees: true }),
      { action: "keep", reason: "holds worktrees" },
    ],
    [
      "integrated, skipped by the integration pass",
      survivor({ integrated: true }),
      { action: "remove", reason: "integrated", mode: "delete-branch" },
    ],
    [
      "merged with the lock held",
      survivor({ prState: "MERGED", integrated: true, lock: "held" }),
      { action: "keep", reason: "locked" },
    ],
    [
      "merged with a stale lock",
      survivor({ prState: "MERGED", lock: "stale" }),
      { action: "remove", reason: "merged", mode: "delete-branch" },
    ],
    [
      "merged and dirty with a stale lock",
      survivor({ prState: "MERGED", clean: false, lock: "stale" }),
      { action: "remove", reason: "merged, archived", mode: "archive" },
    ],
    [
      "aged out with a stale lock on work that has not landed",
      survivor({ beforeEnabled: true, ageExceeded: true, lock: "stale" }),
      { action: "keep", reason: "locked" },
    ],
    [
      "a clean idle arm on a branch",
      survivor({ beforeEnabled: true, armIdle: true }),
      { action: "remove", reason: "idle arm", mode: "keep-branch" },
    ],
    [
      "a dirty idle arm on a branch",
      survivor({ clean: false, beforeEnabled: true, armIdle: true }),
      { action: "remove", reason: "archived arm", mode: "archive" },
    ],
    [
      "an idle arm with an open PR",
      survivor({ prState: "OPEN", beforeEnabled: true, armIdle: true }),
      { action: "keep", reason: "open PR" },
    ],
    [
      "an idle arm with a forge that could not answer",
      survivor({ prState: "UNKNOWN", beforeEnabled: true, armIdle: true }),
      { action: "defer", reason: "forge unknown" },
    ],
    [
      "dirty, idle, no PR",
      survivor({ clean: false, beforeEnabled: true, idleExceeded: true }),
      { action: "remove", reason: "archived idle", mode: "archive" },
    ],
    [
      "dirty, idle, closed",
      survivor({ prState: "CLOSED", clean: false, beforeEnabled: true, idleExceeded: true }),
      { action: "remove", reason: "archived idle", mode: "archive" },
    ],
    [
      "dirty and idle with a forge that could not answer",
      survivor({ prState: "UNKNOWN", clean: false, beforeEnabled: true, idleExceeded: true }),
      { action: "defer", reason: "forge unknown" },
    ],
    [
      "dirty and idle with an open PR",
      survivor({ prState: "OPEN", clean: false, beforeEnabled: true, idleExceeded: true, ageExceeded: true }),
      { action: "keep", reason: "open PR" },
    ],
    [
      "dirty but not idle",
      survivor({ clean: false, beforeEnabled: true, ageExceeded: true }),
      { action: "defer", reason: "local-only" },
    ],
    [
      "dirty and idle with the age pass masked off",
      survivor({ clean: false, idleExceeded: true }),
      { action: "defer", reason: "local-only" },
    ],
  ];

  for (const [name, state, expected] of cases) {
    test(name, () => {
      expect(classifySurvivor(state)).toEqual(expected);
    });
  }
});

describe("classifyArm", () => {
  const DAY = 86_400;
  test.each<{ name: string; idle: number | undefined; expected: Decision }>([
    { name: "2 days idle", idle: 2 * DAY, expected: { action: "keep", reason: "arm in use" } },
    { name: "4 days idle", idle: 4 * DAY, expected: { action: "remove", reason: "archived arm", mode: "archive" } },
    { name: "exactly the limit", idle: ARM_IDLE, expected: { action: "remove", reason: "archived arm", mode: "archive" } },
    { name: "an unreadable clock", idle: undefined, expected: { action: "keep", reason: "arm in use" } },
  ])("$name", ({ idle, expected }) => {
    expect(classifyArm(idle)).toEqual(expected);
  });

  const checkouts = ["/src/o/streamdown", "/src/.worktrees/o/streamdown/feature"].map((path): Worktree => ({
    kind: "worktree",
    branch: "",
    path,
    isMain: false,
    isCurrent: false,
    timestamp: 0,
    clean: true,
    onRemote: false,
    mainState: "",
    lock: undefined,
  }));

  test.each<{ path: string; arm: boolean }>([
    { path: "/src/o/streamdown/tmp/arms/base", arm: true },
    { path: "/src/.worktrees/o/streamdown/feature/tmp/arm-base", arm: true },
    { path: "/src/o/streamdown/.worktrees/agent-1", arm: false },
    { path: "/src/o/streamdown/tmpx/base", arm: false },
    { path: "/Users/me/tmp/scratch", arm: false },
  ])("isArm($path) is $arm", ({ path, arm }) => {
    expect(isArm(path, checkouts)).toBe(arm);
  });
});

describe("holdsWorktrees", () => {
  const tree = (path: string): Worktree => ({
    kind: "worktree",
    branch: "",
    path,
    isMain: false,
    isCurrent: false,
    timestamp: 0,
    clean: true,
    onRemote: false,
    mainState: "",
    lock: undefined,
  });
  const outer = tree("/r/.worktrees/climb");
  const inner = tree("/r/.worktrees/climb/tmp/arms/main");
  const sibling = tree("/r/.worktrees/climber");

  test.each<{ name: string; others: Worktree[]; gone: string[]; holds: boolean }>([
    { name: "a nested arm", others: [inner], gone: [], holds: true },
    { name: "a nested arm already removed", others: [inner], gone: [inner.path], holds: false },
    { name: "a sibling sharing a prefix", others: [sibling], gone: [], holds: false },
    { name: "only itself", others: [], gone: [], holds: false },
  ])("$name: $holds", ({ others, gone, holds }) => {
    expect(holdsWorktrees(outer, [outer, ...others], new Set(gone))).toBe(holds);
  });
});

describe("parseDuration", () => {
  test("converts 2w to seconds", () => {
    expect(parseDuration("2w")).toBe(1_209_600);
  });

  test("reads every unit it accepts", () => {
    expect([
      parseDuration("2h"),
      parseDuration("3d"),
      parseDuration("1mo"),
      parseDuration("1y"),
    ]).toEqual([7200, 259_200, 2_592_000, 31_536_000]);
  });

  test("refuses a spec it does not understand, so callers can stop", () => {
    for (const spec of ["bogus", "30min", "2W", "1.5d", "d", ""]) {
      expect(parseDuration(spec)).toBeUndefined();
    }
  });
});

describe("option parsing", () => {
  test("--before with no duration of its own enables the age pass at a month", () => {
    const parsed = parseOptions(["--before"]);
    expect(parsed).toEqual({
      ok: true,
      options: { dryRun: false, interactive: false, minAge: "1d", before: 2_592_000, archiveAfter: 1_209_600 },
    });
  });

  test("--before keeps the flag behind it", () => {
    const parsed = parseOptions(["--before", "--dry-run"]);
    expect(parsed.ok && parsed.options).toMatchObject({ dryRun: true, before: 2_592_000 });
  });

  test("--before takes a duration in either form", () => {
    expect(parseOptions(["--before", "2w"]).ok && parseOptions(["--before", "2w"]).options.before)
      .toBe(1_209_600);
    expect(parseOptions(["--before=2w"]).ok && parseOptions(["--before=2w"]).options.before)
      .toBe(1_209_600);
  });

  test("a duration it cannot read is refused rather than rounded to a default", () => {
    const parsed = parseOptions(["--before", "30min"]);
    expect(parsed).toEqual({ ok: false, message: "cannot read --before=30min as a duration" });
  });

  test.each<{ name: string; args: string[]; archiveAfter: number | undefined }>([
    { name: "defaults to two weeks under --before", args: ["--before"], archiveAfter: 1_209_600 },
    { name: "takes a duration of its own", args: ["--before", "--archive-after=3d"], archiveAfter: 259_200 },
    { name: "is off without --before", args: ["--archive-after=3d"], archiveAfter: undefined },
  ])("--archive-after $name", ({ args, archiveAfter }) => {
    const parsed = parseOptions(args);
    expect(parsed.ok && parsed.options.archiveAfter).toBe(archiveAfter);
  });

  test("an --archive-after it cannot read is refused", () => {
    expect(parseOptions(["--before", "--archive-after=soon"])).toEqual({
      ok: false,
      message: "cannot read --archive-after=soon as a duration",
    });
  });

  test("an unknown flag is refused rather than forwarded to wt step prune", () => {
    const parsed = parseOptions(["--dryrun"]);
    expect(parsed.ok).toBe(false);
  });

  test("--min-age with nothing to read is refused", () => {
    expect(parseOptions(["--min-age"]).ok).toBe(false);
    expect(parseOptions(["--min-age", "--dry-run"]).ok).toBe(false);
  });

  test("$WT_PRUNE_MIN_AGE stands in for an unset --min-age", () => {
    process.env.WT_PRUNE_MIN_AGE = "3d";
    expect(parseOptions([]).ok && parseOptions([]).options.minAge).toBe("3d");
  });
});

describe("summary wording", () => {
  test("pluralises what it removed", () => {
    expect([
      plural(1, "worktree"),
      plural(3, "worktree"),
      plural(1, "branch"),
      plural(2, "branch"),
    ]).toEqual(["1 worktree", "3 worktrees", "1 branch", "2 branches"]);
  });

  test("aligns a table down its columns", () => {
    expect(alignColumns([["a", "bb"], ["ccc", "d"]])).toEqual(["a    bb", "ccc  d"]);
  });
});

describe("prune (black box)", () => {
  test("fails on a wt list format it cannot read", () => {
    writeFileSync(process.env.WT_LIST_JSON as string, JSON.stringify([{ branch: "feature-x", kind: "worktree" }]));
    const result = prune(["--dry-run"]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("unexpected `wt list --format=json` output");
    expect(log("WT_REMOVE_LOG")).toBe("");
  });

  test("dry-run prints a reasons table and removes nothing", () => {
    mergedSurvivor();
    const result = prune(["--dry-run"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("DECISION");
    expect(result.stdout).toContain("REASON");
    expect(result.stdout).toContain("feature-x");
    expect(result.stdout).toContain("remove");
    expect(result.stdout).toContain("merged");
    expect(log("WT_REMOVE_LOG")).toBe("");
  });

  test("dry-run -i refuses without a terminal and removes nothing", () => {
    mergedSurvivor();
    const result = prune(["--dry-run", "-i"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("requires a terminal");
    expect(log("WT_REMOVE_LOG")).toBe("");
  });

  test("-i refuses under wt all", () => {
    mergedSurvivor();
    const result = prune(["-i"], { WT_ALL: "1" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("cannot run under wt all");
    expect(log("WT_REMOVE_LOG")).toBe("");
  });

  // The removal half of the mode contract: a real removal passes the flags the
  // decision's mode implies, so branch deletion tracks the decision rather than
  // the wording of the reason.
  test("force-deletes the branch of a merged worktree", () => {
    mergedSurvivor();
    prStateIs("MERGED");
    const result = prune([]);
    expect(result.status).toBe(0);
    // Nothing but the summary reaches stdout, which is the line `wt all` parses.
    expect(result.stdout).toBe("1 worktree\n");
    expect(log("WT_REMOVE_LOG")).toContain("--force --force-delete feature-x");
  });

  test("removes an aged-out worktree without deleting its branch", () => {
    mergedSurvivor();
    prStateIs("");
    const result = prune(["--before", "1mo"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("worktree");
    expect(log("WT_REMOVE_LOG")).toContain("--foreground feature-x");
    expect(log("WT_REMOVE_LOG")).not.toContain("force-delete");
  });

  // The coupling the audit rests on: it models a guard the pruner must actually
  // be applying. Drop the flag and the two disagree silently.
  test("passes the configured min-age through to wt step prune", () => {
    mergedSurvivor();
    const result = prune(["--dry-run"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("feature-x");
    expect(log("WT_STEP_LOG")).toContain("--min-age 1d");
  });

  test("forwards an overridden min-age exactly once", () => {
    mergedSurvivor();
    const result = prune(["--dry-run", "--min-age", "3d"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("feature-x");
    expect(log("WT_STEP_LOG")).toContain("--min-age 3d");
    expect(log("WT_STEP_LOG")).not.toContain("--min-age 1d");
  });

  test("never attempts to remove a default-branch worktree that aged out", () => {
    defaultBranchWorktree();
    prStateIs("");
    const result = prune(["--before", "1mo"]);
    expect(result.status).toBe(0);
    expect(log("WT_REMOVE_LOG")).toBe("");
    // Skipped before the forge lookup, which has no PR to find for it anyway.
    expect(log("GH_LOG")).toBe("");
  });

  test("dry-run explains the default-branch worktree as kept", () => {
    defaultBranchWorktree();
    prStateIs("");
    const result = prune(["--dry-run", "--before", "1mo"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("default branch");
    expect(result.stdout).toContain("keep");
  });

  test("prints nothing when there is nothing to remove", () => {
    listing([worktree({ branch: "main", main: true, current: true, path: "/repo" })]);
    const result = prune([]);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
  });

  // The gate that keeps a fleet sweep of single-worktree repos off the network.
  test("consults no forge when no linked worktree survives", () => {
    listing([worktree({ branch: "main", main: true, current: true, path: "/repo" })]);
    prune([]);
    expect(log("GH_LOG")).toBe("");
  });

  test("counts a worktree-less stray branch with no linked worktree at all", () => {
    listing([worktree({ branch: "main", main: true, current: true, path: "/repo" })]);
    oldCommit();
    git(["-C", repo, "branch", "stray", "main"], { GIT_COMMITTER_DATE: OLD });

    const result = prune([]);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("1 branch\n");
  });

  // A machine-parsed format: bin/wt-all matches this line and adds the two
  // numbers into the fleet totals.
  test("reports tab-separated counts under wt all", () => {
    mergedSurvivor();
    prStateIs("MERGED");
    const result = prune(["--dry-run"], { WT_ALL: "1" });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("1\t0\n");
  });

  test("archives a dirty idle tree, then removes it and keeps its branch", () => {
    dirtySurvivor();
    prStateIs("");
    const result = prune(["--before", "--archive-after=0h"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("1 worktree (archived feature-x)\n");
    expect(archives()).toMatch(/^refs\/archive\/wt\/feature-x\/[0-9]{8}\n$/);
    expect(log("WT_REMOVE_LOG")).toContain("--foreground --force feature-x");
    expect(log("WT_REMOVE_LOG")).not.toContain("force-delete");
  });

  test("names what it archived in the counts wt all reads", () => {
    dirtySurvivor();
    prStateIs("");
    const result = prune(["--before", "--archive-after=0h"], { WT_ALL: "1" });
    expect(result.stdout).toBe("1\t0\tfeature-x\n");
  });

  test("a forge that cannot answer archives and removes nothing", () => {
    dirtySurvivor();
    prStateIs("FAIL");
    const result = prune(["--dry-run", "--before", "--archive-after=0h"]);
    expect(result.stdout).toContain("forge unknown");
    expect(prune(["--before", "--archive-after=0h"]).status).toBe(0);
    expect(archives()).toBe("");
    expect(log("WT_REMOVE_LOG")).toBe("");
  });

  test("a failed archive removes nothing", () => {
    dirtySurvivor();
    prStateIs("");
    const result = prune(["--before", "--archive-after=0h"], failingCommitTree());
    expect(result.status).toBe(0);
    expect(archives()).toBe("");
    expect(log("WT_REMOVE_LOG")).toBe("");
  });

  test("keeps a dirty tree that has not been idle long enough", () => {
    dirtySurvivor();
    prStateIs("");
    prune(["--before"]);
    expect(archives()).toBe("");
    expect(log("WT_REMOVE_LOG")).toBe("");
  });

  test("dry-run explains an archive without writing one", () => {
    dirtySurvivor();
    prStateIs("");
    const result = prune(["--dry-run", "--before", "--archive-after=0h"]);
    expect(result.stdout).toContain("archived idle");
    expect(result.stdout).toContain("1 worktree (archived feature-x)");
    expect(archives()).toBe("");
    expect(log("WT_REMOVE_LOG")).toBe("");
  });

  test("keeps a tree that holds an arm still in use", () => {
    const path = dirtySurvivor();
    const arm = join(path, "tmp", "arms", "base");
    git(["-C", repo, "worktree", "add", "-q", "--detach", arm]);
    listing([
      worktree({ branch: "main", main: true, current: true, path: repo }),
      worktree({ branch: "feature-x", path, dirty: true }),
      worktree({ branch: "", path: arm, dirty: true }),
    ]);
    prStateIs("MERGED");
    const result = prune(["--before", "--archive-after=0h"]);
    expect(result.status).toBe(0);
    expect(log("WT_REMOVE_LOG")).toBe("");
    expect(archives()).toBe("");
  });

  test("keeps a benchmark arm that is still in use", () => {
    oldCommit();
    const arm = join(repo, "tmp", "arms", "base");
    git(["-C", repo, "worktree", "add", "-q", "--detach", arm]);
    listing([
      worktree({ branch: "main", main: true, current: true, path: repo }),
      worktree({ branch: "", path: arm, dirty: true }),
    ]);
    const result = prune(["--dry-run", "--before"]);
    expect(result.stdout).toContain("arm in use");
    expect(log("WT_REMOVE_LOG")).toBe("");
  });

  // A scratch checkout outside tmp/arms/ was never judged, so it pinned the
  // worktree holding it forever.
  test("judges a detached checkout under another worktree's tmp/ as an arm", () => {
    const path = dirtySurvivor();
    const arm = join(path, "tmp", "arm-base");
    git(["-C", repo, "worktree", "add", "-q", "--detach", arm]);
    listing([
      worktree({ branch: "main", main: true, current: true, path: repo }),
      worktree({ branch: "feature-x", path, dirty: true }),
      worktree({ branch: "", path: arm, dirty: true }),
    ]);
    prStateIs("MERGED");
    const result = prune(["--dry-run", "--before"]);
    expect(result.stdout).toContain("arm in use");
    expect(log("WT_REMOVE_LOG")).toBe("");
  });

  // An arm on a branch was judged as ordinary unlanded work, so it pinned the
  // worktree holding it until the arm aged out a month later.
  test("removes idle arms on branches, then the integrated worktree holding them", () => {
    const outer = "/repo/.worktrees/outer";
    const committed = daysAgo(9);
    listing([
      worktree({ branch: "main", main: true, current: true, path: "/repo" }),
      worktree({ branch: "outer", path: outer, state: "integrated", committed }),
      worktree({ branch: "arm-base", path: `${outer}/tmp/arm-base`, upstream: null, committed }),
      worktree({ branch: "arm-new", path: `${outer}/tmp/arm-new`, upstream: null, committed }),
    ]);
    prStateIs("");
    expect(prune(["--before"]).stdout).toBe("3 worktrees\n");
    expect(log("WT_REMOVE_LOG").split("\n").filter(Boolean)).toEqual([
      "remove remove --foreground arm-base",
      "remove remove --foreground arm-new",
      "remove remove --foreground --force --force-delete outer",
    ]);
  });

  test("keeps an integrated worktree younger than the age floor", () => {
    oldCommit();
    const path = join(repo, ".worktrees", "feature-x");
    git(["-C", repo, "worktree", "add", "-q", "-b", "feature-x", path]);
    listing([
      worktree({ branch: "main", main: true, current: true, path: repo }),
      worktree({ branch: "feature-x", path, state: "integrated" }),
    ]);
    prStateIs("");
    expect(prune(["--before"]).stdout).toBe("");
    expect(log("WT_REMOVE_LOG")).toBe("");
  });

  // `wt remove` refuses a locked tree even with --force, and the prune dropped
  // that refusal, so a locked worktree leaked while the dry run listed it as
  // removed.
  test("unlocks and removes a merged worktree whose lock went stale", () => {
    lockedSurvivor(4);
    expect(prune([]).stdout).toBe("1 worktree\n");
    expect(log("WT_REMOVE_LOG")).toContain("feature-x");
    expect(lockReason()).toBeUndefined();
  });

  test("a dry run leaves a stale lock in place", () => {
    lockedSurvivor(4);
    expect(prune(["--dry-run"]).stdout).toContain("1 worktree\n");
    expect(lockReason()).toBe("nightly run");
  });

  test.each<{ name: string; days: number; cwds: (path: string) => string[] }>([
    { name: "a process works inside it", days: 4, cwds: (path) => ["/", join(path, "src")] },
    { name: "it was active within three days", days: 2, cwds: () => ["/"] },
    { name: "lsof cannot answer", days: 4, cwds: () => [] },
  ])("keeps a merged locked worktree while $name", ({ days, cwds }) => {
    processesIn(cwds(lockedSurvivor(days)));
    const result = prune(["--dry-run"]);
    expect(result.stdout).toMatch(/feature-x +MERGED#42 +keep +locked/);
    expect(prune([]).stdout).toBe("");
    expect(log("WT_REMOVE_LOG")).toBe("");
    expect(lockReason()).toBe("nightly run");
  });

  test("puts the lock back when the removal fails", () => {
    lockedSurvivor(4);
    expect(prune([], { WT_REMOVE_RC: "2" }).stdout).toBe("");
    expect(log("WT_REMOVE_LOG")).toContain("feature-x");
    expect(lockReason()).toBe("nightly run");
  });

  test("removes a worktree whose open PR holds its work, keeping the branch", () => {
    openSurvivor(2);
    expect(prune(["--before"]).stdout).toBe("1 worktree\n");
    expect(log("WT_REMOVE_LOG")).toContain("--foreground feature-x");
    expect(log("WT_REMOVE_LOG")).not.toContain("--force");
  });

  test.each<{ name: string; days: number; row?: Partial<Row>; cwds: (path: string) => string[] }>([
    { name: "active within a day", days: 0, cwds: () => ["/"] },
    { name: "with a process inside", days: 2, cwds: (path) => ["/", path] },
    { name: "that lsof cannot answer for", days: 2, cwds: () => [] },
    { name: "with unpushed commits", days: 2, row: { upstream: { ahead: 1, behind: 0 } }, cwds: () => ["/"] },
    { name: "with uncommitted changes", days: 2, row: { dirty: true }, cwds: () => ["/"] },
  ])("keeps an open PR's worktree $name", ({ days, row, cwds }) => {
    processesIn(cwds(openSurvivor(days, row)));
    expect(prune(["--before", "--dry-run"]).stdout).toMatch(/feature-x +OPEN#42 +keep +open PR/);
    expect(prune(["--before"]).stdout).toBe("");
    expect(log("WT_REMOVE_LOG")).toBe("");
  });

  // A push to a bare URL records no upstream, so only the PR shows the commit
  // left the machine.
  test.each<{ name: string; pushed: boolean; decision: RegExp }>([
    { name: "the PR holds", pushed: true, decision: /CLOSED#42 +remove +closed, recoverable/ },
    { name: "the PR lacks", pushed: false, decision: /CLOSED#42 +keep +local-only/ },
  ])("judges a branch with no upstream by whether its tip is one $name", ({ pushed, decision }) => {
    oldCommit();
    const path = join(repo, ".worktrees", "feature-x");
    git(["-C", repo, "worktree", "add", "-q", "-b", "feature-x", path]);
    git(["-C", path, "-c", "user.name=t", "-c", "user.email=t@t.test", "commit", "-q", "--allow-empty", "-m", "work"]);
    listing([
      worktree({ branch: "main", main: true, current: true, path: repo }),
      worktree({ branch: "feature-x", path, upstream: null }),
    ]);
    prStateIs("CLOSED");
    const tip = Bun.spawnSync({ cmd: ["git", "-C", path, "rev-parse", "HEAD"] }).stdout.toString().trim();
    expect(prune(["--dry-run"], { PR_HEAD: pushed ? tip : "0".repeat(40) }).stdout).toMatch(decision);
  });

  // A repo renamed after a worktree was added leaves the worktree's .git file
  // naming the old path, so every git command in it fails and both passes
  // skipped it every night.
  test.each<{ name: string; args: string[]; repaired: boolean }>([
    { name: "a real run", args: [], repaired: true },
    { name: "a dry run", args: ["--dry-run"], repaired: false },
  ])("$name relinks a worktree whose main repo moved: $repaired", ({ args, repaired }) => {
    oldCommit();
    const path = join(sandbox, "elsewhere", "feature-x");
    git(["-C", repo, "worktree", "add", "-q", "-b", "feature-x", path]);
    const stale = `gitdir: ${join(sandbox, "renamed", ".git", "worktrees", "feature-x")}\n`;
    writeFileSync(join(path, ".git"), stale);
    mergedSurvivor();

    expect(prune(args).status).toBe(0);
    const gitfile = readFileSync(join(path, ".git"), "utf8");
    if (repaired) {
      expect(gitfile).toContain(join(repo, ".git", "worktrees", "feature-x"));
    } else {
      expect(gitfile).toBe(stale);
    }
  });

  test("removes a merged worktree nested inside another merged one, then the holder", () => {
    listing([
      worktree({ branch: "main", main: true, current: true, path: "/repo" }),
      worktree({ branch: "outer", path: "/repo/.worktrees/outer" }),
      worktree({ branch: "inner", path: "/repo/.worktrees/outer/.claude/worktrees/inner" }),
    ]);
    prStateIs("MERGED");
    const result = prune([]);
    expect(result.stdout).toBe("2 worktrees\n");
    expect(log("WT_REMOVE_LOG").split("\n").filter(Boolean).map((line) => line.split(" ").at(-1))).toEqual([
      "inner",
      "outer",
    ]);
  });

  test("refuses a duration it cannot read instead of pruning differently", () => {
    mergedSurvivor();
    const result = prune(["--before", "30min"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("30min");
    expect(log("WT_STEP_LOG")).toBe("");
    expect(log("WT_REMOVE_LOG")).toBe("");
  });

  test("refuses an unknown flag instead of forwarding it to wt step prune", () => {
    mergedSurvivor();
    const result = prune(["--dryrun"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("--dryrun");
    expect(log("WT_STEP_LOG")).toBe("");
    expect(log("WT_REMOVE_LOG")).toBe("");
  });
});

// gum drives this, so it never runs unattended and the shell version had no
// coverage of it at all. The label alignment is what maps a selection back to
// the handle `wt remove` is given, and the confirm is the only thing between a
// local-only branch and a force-delete.
describe("interactive checklist", () => {
  const options: Options = { dryRun: false, interactive: true, minAge: "1d", before: undefined, archiveAfter: undefined };

  function candidate(handle: string, onRemote: boolean): Candidate {
    return {
      handle,
      row: [handle, handle, "-", onRemote ? "onremote" : "LOCAL-ONLY", "clean"],
      onRemote,
    };
  }

  async function pick(candidates: Candidate[], choice?: string, confirmRc?: string): Promise<Report> {
    if (choice !== undefined) {
      process.env.GUM_CHOOSE = choice;
    }
    if (confirmRc !== undefined) {
      process.env.GUM_CONFIRM_RC = confirmRc;
    }
    const report: Report = { worktrees: 0, branches: 0, reasons: [], archived: [] };
    await checklist(candidates, options, report);
    return report;
  }

  test("selecting nothing removes nothing", async () => {
    const report = await pick([candidate("feature-x", true)]);
    expect(report.worktrees).toBe(0);
    expect(log("WT_REMOVE_LOG")).toBe("");
  });

  test("a selection is removed by its own handle", async () => {
    const report = await pick([candidate("feature-x", true), candidate("feature-y", true)], "feature-x");
    expect(report.worktrees).toBe(1);
    expect(log("WT_REMOVE_LOG")).toContain("--foreground --force --force-delete feature-x");
    expect(log("WT_REMOVE_LOG")).not.toContain("feature-y");
  });

  test("a selection with a remote copy is not gated on a confirm", async () => {
    await pick([candidate("feature-x", true)], "feature-x");
    expect(log("GUM_LOG")).not.toContain("confirm");
  });

  test("declining the local-only confirm removes nothing", async () => {
    const report = await pick([candidate("feature-x", false)], "feature-x", "1");
    expect(report.worktrees).toBe(0);
    expect(log("GUM_LOG")).toContain("no remote copy");
    expect(log("WT_REMOVE_LOG")).toBe("");
  });

  test("a confirmed local-only selection is removed", async () => {
    const report = await pick([candidate("feature-x", false)], "feature-x", "0");
    expect(report.worktrees).toBe(1);
    expect(log("WT_REMOVE_LOG")).toContain("feature-x");
  });

  test("a dry run counts the selection without removing it", async () => {
    const report: Report = { worktrees: 0, branches: 0, reasons: [], archived: [] };
    process.env.GUM_CHOOSE = "feature-x";
    await checklist([candidate("feature-x", true)], { ...options, dryRun: true }, report);
    expect(report.worktrees).toBe(1);
    expect(log("WT_REMOVE_LOG")).toBe("");
  });
});
