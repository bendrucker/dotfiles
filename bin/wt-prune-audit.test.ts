import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classify, graceSeconds } from "./wt-prune-audit";
import type { Facts } from "./wt-prune-audit";
import type { JsonObject } from "#json";

// `list` feeds the canned survivor set the audit re-derives from, and `config
// state default-branch get` names the branch wt would refuse to remove. `step`
// and `remove` are here because the audit must never reach either, and a
// regression that did would leave a trace in these logs.
const WT_STUB = `#!/usr/bin/env bash
case "$1" in
  --stub-check) echo "wt stub"; exit 0 ;;
  step)   printf 'step %s\\n' "$*" >>"$WT_STEP_LOG"; echo "[]" ;;
  list)   cat "$WT_LIST_JSON" ;;
  remove) printf 'remove %s\\n' "$*" >>"$WT_REMOVE_LOG" ;;
  config) echo main ;;
esac
exit 0
`;

// `gh pr view <branch> --json state,number --jq …` resolves to the state under
// test. An empty state file mimics a branch with no PR, where real gh exits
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
  printf '%s\\t42\\n' "$state"
fi
exit 0
`;

// Lists each path in $LSOF_CWDS as a process's working directory. An empty file
// mimics an lsof that is absent or could not answer.
const LSOF_STUB = `#!/usr/bin/env bash
[ "$1" = "--stub-check" ] && { echo "lsof stub"; exit 0; }
while read -r cwd; do printf 'p1\\nfcwd\\nn%s\\n' "$cwd"; done <"$LSOF_CWDS"
`;

const SCRIPT = join(import.meta.dir, "wt-prune-audit");
const STUBBED = ["wt", "gh", "lsof"];
const environment = { PATH: process.env.PATH };

let sandbox: string;
let repo: string;
// A real linked worktree, so the age lookup resolves a per-worktree git dir (a
// .git *file* pointing at .git/worktrees/<name>) rather than the repo's own
// .git. Reading the repo's dir instead would date every worktree to the clone,
// which the grace cases have to be able to tell apart.
let linked: string;

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), "wt-prune-audit-"));
  repo = join(sandbox, "repo");
  linked = join(sandbox, "linked");

  const stubs = join(sandbox, "stub");
  mkdirSync(stubs);
  writeStub(join(stubs, "wt"), WT_STUB);
  writeStub(join(stubs, "gh"), GH_STUB);
  writeStub(join(stubs, "lsof"), LSOF_STUB);

  process.env.PATH = `${stubs}:${environment.PATH}`;
  process.env.WT_LIST_JSON = join(sandbox, "list.json");
  process.env.WT_REMOVE_LOG = join(sandbox, "removed.log");
  process.env.WT_STEP_LOG = join(sandbox, "step.log");
  process.env.GH_LOG = join(sandbox, "gh.log");
  process.env.PR_STATE_FILE = join(sandbox, "pr_state");
  process.env.LSOF_CWDS = join(sandbox, "cwds");
  delete process.env.WT_PRUNE_MIN_AGE;
  delete process.env.WT_PRUNE_DRIFT_GRACE;

  for (const logVar of ["WT_REMOVE_LOG", "WT_STEP_LOG", "GH_LOG"]) {
    writeFileSync(process.env[logVar] as string, "");
  }
  writeFileSync(process.env.PR_STATE_FILE, "MERGED");
  processesIn(["/"]);

  // A github origin, so the host resolution routes the forge lookup to gh. Its
  // own identity and signing setting, because a runner with no global gitconfig
  // cannot commit at all.
  git(["init", "-q", "-b", "main", repo]);
  git(["-C", repo, "config", "user.email", "spec@example.test"]);
  git(["-C", repo, "config", "user.name", "Spec"]);
  git(["-C", repo, "config", "commit.gpgsign", "false"]);
  git(["-C", repo, "commit", "-q", "--allow-empty", "-m", "init"]);
  git(["-C", repo, "remote", "add", "origin", "https://github.com/test/repo.git"]);
  git(["-C", repo, "worktree", "add", "-q", "-b", "fresh", linked]);

  proveStubs();
});

afterEach(() => {
  process.env.PATH = environment.PATH;
  for (const name of [
    "WT_LIST_JSON",
    "WT_REMOVE_LOG",
    "WT_STEP_LOG",
    "GH_LOG",
    "PR_STATE_FILE",
    "LSOF_CWDS",
    "WT_PRUNE_MIN_AGE",
    "WT_PRUNE_DRIFT_GRACE",
  ]) {
    delete process.env[name];
  }
  rmSync(sandbox, { recursive: true, force: true });
});

function processesIn(paths: string[]): void {
  writeFileSync(process.env.LSOF_CWDS as string, paths.map((path) => `${path}\n`).join(""));
}

function writeStub(path: string, script: string): void {
  writeFileSync(path, script);
  chmodSync(path, 0o755);
}

function git(args: string[]): void {
  const run = Bun.spawnSync({ cmd: ["git", ...args], env: process.env, stdin: "ignore" });
  if (run.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
  }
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

function runAudit(env: Record<string, string> = {}): Result {
  const run = Bun.spawnSync({
    cmd: [SCRIPT],
    cwd: repo,
    env: { ...process.env, ...env },
    stdin: "ignore",
  });
  return { status: run.exitCode, stdout: run.stdout.toString(), stderr: run.stderr.toString() };
}

function log(name: "WT_REMOVE_LOG" | "WT_STEP_LOG" | "GH_LOG"): string {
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

// One `wt list --format=json` schema 2 item, clean unless it says otherwise. An
// empty branch is a detached HEAD.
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
// shape): the integration pass misses it, so the forge state is what carries
// the finding.
function mergedSurvivor(): void {
  listing([
    worktree({ branch: "main", main: true, current: true, path: "/repo", state: "is_main" }),
    worktree({ branch: "feature-x", path: "/repo/.worktrees/feature-x", state: "diverged" }),
  ]);
}

// The fresh linked worktree the fixture just created, whose git dir dates from
// moments ago.
function youngSurvivor(mainState: string): void {
  listing([worktree({ branch: "fresh", path: linked, state: mainState, upstream: null })]);
}

describe("the executable", () => {
  // Output that does not match schema 2 must fail the audit, since reading
  // it as no worktrees reports no drift.
  test("fails on a wt list format it cannot read", () => {
    writeFileSync(process.env.WT_LIST_JSON as string, JSON.stringify([{ branch: "feature-x", kind: "worktree" }]));

    const outcome = runAudit();
    expect(outcome.status).not.toBe(0);
    expect(outcome.stderr).toContain("unexpected `wt list --format=json` output");
    expect(outcome.stdout).toBe("");
  });

  // A merged PR proves the work landed however new the checkout is, so the
  // forge rule reports it without consulting the grace period.
  test("flags a merged survivor the prune left behind", () => {
    mergedSurvivor();

    const outcome = runAudit();
    expect(outcome.status).toBe(0);
    expect(outcome.stdout).toBe("feature-x\tmerged PR survived\t/repo/.worktrees/feature-x\n");
  });

  // This fixture path does not exist, so the age is unresolvable. An unknown age
  // counts as old enough, keeping a missing clock from masking real drift.
  test("flags an integrated survivor without a forge call", () => {
    listing([
      worktree({ branch: "agent-x", path: "/repo/.worktrees/agent-x", state: "integrated", upstream: null }),
    ]);

    const outcome = runAudit();
    expect(outcome.status).toBe(0);
    expect(outcome.stdout).toBe("agent-x\tintegrated (integrated)\t/repo/.worktrees/agent-x\n");
    // The gating that keeps a fleet-wide sweep off the network for every repo
    // `wt list` already answered for.
    expect(log("GH_LOG")).toBe("");
  });

  // wt step prune skips a worktree for its first day, because one branched off
  // main reads as integrated before any work lands in it. Without the grace
  // period the audit reports every worktree created since the previous run.
  test("ignores an integrated worktree still inside the grace period", () => {
    prStateIs("");
    youngSurvivor("empty");

    expect(runAudit()).toMatchObject({ status: 0, stdout: "" });
  });

  test("flags that same worktree once the grace period is zero", () => {
    youngSurvivor("empty");

    const outcome = runAudit({ WT_PRUNE_DRIFT_GRACE: "0h" });
    expect(outcome.status).toBe(0);
    expect(outcome.stdout).toBe(`fresh\tintegrated (empty)\t${linked}\n`);
  });

  // Grace defers the integration rule only. A merged PR is removed at any age,
  // so a young worktree whose PR merged is still a real miss and the forge check
  // has to run even while the integration rule is inside its grace window.
  test("still reports a merged PR on a worktree inside the grace period", () => {
    youngSurvivor("integrated");

    const outcome = runAudit();
    expect(outcome.status).toBe(0);
    expect(outcome.stdout).toBe(`fresh\tmerged PR survived\t${linked}\n`);
  });

  // A grace spelling the duration grammar cannot read must stop the audit rather
  // than silently fall back, which would either bury drift or restore the false
  // positives the grace period exists to remove.
  test("fails loudly on an unparseable grace duration", () => {
    mergedSurvivor();

    const outcome = runAudit({ WT_PRUNE_DRIFT_GRACE: "30min" });
    expect(outcome.status).toBe(1);
    expect(outcome.stdout).toBe("");
    expect(outcome.stderr).toContain("cannot parse");
  });

  // A repo whose main worktree sits on a topic branch leaves the default branch
  // checked out in a linked worktree. `wt step prune` skips that branch, it has
  // no PR, and `wt remove` refuses it, so the audit used to file a to-do for it
  // every night.
  test("ignores a default-branch worktree at any age", () => {
    prStateIs("");
    listing([
      worktree({ branch: "topic", main: true, current: true, path: "/repo", state: "is_main" }),
      worktree({ branch: "main", path: linked, state: "integrated" }),
    ]);

    expect(runAudit({ WT_PRUNE_DRIFT_GRACE: "0h" })).toMatchObject({ status: 0, stdout: "" });
  });

  // The pruner keeps a tree with a worktree nested inside it, since removing it
  // would delete the inner one unarchived. The audit still reports it, so a
  // nested tree nothing removes cannot pin a merged one unseen.
  test("names the nested worktree pinning a merged one", () => {
    prStateIs("MERGED");
    listing([
      worktree({ branch: "main", main: true, current: true, path: "/repo", state: "is_main" }),
      worktree({ branch: "feature-x", path: linked }),
      worktree({ branch: "", path: `${linked}/tmp/arms/base` }),
    ]);

    expect(runAudit()).toMatchObject({
      status: 0,
      stdout: `feature-x\tmerged PR survived (holds worktrees)\t${linked}\n`,
    });
  });

  // The pruner keeps a locked tree in use, so a lock is drift only once the
  // pruner has had a run to release it.
  test.each<{ name: string; days: number; cwds: string[]; stdout: string }>([
    {
      name: "reports one idle past the pruner's release",
      days: 5,
      cwds: ["/"],
      stdout: "feature-x\tmerged PR survived (locked)\t/repo/.worktrees/feature-x\n",
    },
    {
      name: "reports one when lsof cannot answer",
      days: 5,
      cwds: [],
      stdout: "feature-x\tmerged PR survived (locked)\t/repo/.worktrees/feature-x\n",
    },
    { name: "leaves one a process works in", days: 5, cwds: ["/repo/.worktrees/feature-x"], stdout: "" },
    { name: "leaves one the pruner may not have released yet", days: 3.5, cwds: ["/"], stdout: "" },
  ])("of merged locked worktrees, $name", ({ days, cwds, stdout }) => {
    processesIn(cwds);
    listing([
      worktree({
        branch: "feature-x",
        path: "/repo/.worktrees/feature-x",
        lock: "",
        committed: new Date(Date.now() - days * 86_400_000).toISOString(),
      }),
    ]);
    expect(runAudit()).toMatchObject({ status: 0, stdout });
  });

  // `wt list` calls a dirty tree integrated when its commits landed, but `wt
  // step prune` skips dirty trees, so only a merged PR makes one drift.
  test("leaves a dirty integrated worktree to the forge rule", () => {
    listing([
      worktree({ branch: "loop", path: "/repo/.worktrees/loop", state: "integrated", dirty: true }),
    ]);

    prStateIs("OPEN");
    expect(runAudit({ WT_PRUNE_DRIFT_GRACE: "0h" })).toMatchObject({ status: 0, stdout: "" });
    prStateIs("MERGED");
    expect(runAudit({ WT_PRUNE_DRIFT_GRACE: "0h" })).toMatchObject({
      status: 0,
      stdout: "loop\tmerged PR survived\t/repo/.worktrees/loop\n",
    });
  });

  test("stays silent when the survivor's PR is still open", () => {
    mergedSurvivor();
    prStateIs("OPEN");

    expect(runAudit()).toMatchObject({ status: 0, stdout: "" });
  });

  // An oracle that removed anything would be reporting on its own work. Its
  // findings have to come from a prune that already ran.
  test("removes nothing and runs no prune pass", () => {
    mergedSurvivor();

    expect(runAudit().stdout).not.toBe("");
    expect(log("WT_REMOVE_LOG")).toBe("");
    expect(log("WT_STEP_LOG")).toBe("");
  });

  // Detached worktrees (agent-*/wf_*) carry no branch, so neither rule can
  // resolve one and the pruner offers them interactively instead.
  test("passes over a worktree with no branch", () => {
    listing([worktree({ branch: "", path: "/repo/.worktrees/wf_1", state: "integrated" })]);

    expect(runAudit({ WT_PRUNE_DRIFT_GRACE: "0h" })).toMatchObject({ status: 0, stdout: "" });
    expect(log("GH_LOG")).toBe("");
  });
});

describe("classify", () => {
  const facts = (fields: Partial<Facts>): Facts => ({
    mainState: "diverged",
    clean: true,
    grace: 172_800,
    age: async () => 0,
    forge: async () => "",
    ...fields,
  });

  const cases: [string, Facts, string | undefined][] = [
    [
      "integrated and past grace",
      facts({ mainState: "integrated", age: async () => 172_800 }),
      "integrated (integrated)",
    ],
    // "empty" names the same landed state and travels into the reason, so the
    // to-do says which of the two `wt list` reported.
    ["no commits of its own and past grace", facts({ mainState: "empty", age: async () => 999_999 }), "integrated (empty)"],
    ["integrated and inside grace", facts({ mainState: "integrated", age: async () => 5 }), undefined],
    // The integration pass skips a dirty tree at any age, and the pruner keeps
    // one under an open PR or a forge it cannot read.
    ["integrated but dirty", facts({ mainState: "integrated", clean: false, age: async () => 999_999 }), undefined],
    [
      "integrated, dirty, and merged",
      facts({ mainState: "integrated", clean: false, age: async () => 999_999, forge: async () => "MERGED" }),
      "merged PR survived",
    ],
    // An age no clock could resolve reads as old enough, so a filesystem that
    // records no birth time cannot hide drift.
    [
      "integrated with an unreadable age",
      facts({ mainState: "integrated", age: async () => undefined }),
      "integrated (integrated)",
    ],
    [
      "merged while still inside grace",
      facts({ mainState: "integrated", age: async () => 5, forge: async () => "MERGED" }),
      "merged PR survived",
    ],
    ["merged and never integrated", facts({ forge: async () => "MERGED" }), "merged PR survived"],
    ["open PR", facts({ forge: async () => "OPEN" }), undefined],
    // Closed without merging is not landed work. The pruner removes it only
    // when the tip is backed up, and the audit has no view of that, so an
    // oracle reporting it would fire on every abandoned branch.
    ["closed PR", facts({ forge: async () => "CLOSED" }), undefined],
    ["no PR at all", facts({}), undefined],
  ];

  test.each(cases)("%s", async (_name, given, expected) => {
    expect(await classify(given)).toBe(expected);
  });

  // The integration rule is free and the forge call is a network round trip per
  // survivor, which is what makes a fleet-wide sweep over clean repos cheap.
  test("does not consult the forge once the integration rule answers", async () => {
    let asked = 0;
    await classify(facts({ mainState: "integrated", age: async () => 999_999, forge: async () => (asked++, "MERGED") }));
    expect(asked).toBe(0);
  });

  // Reading the clock costs a git call per worktree, and a branch that never
  // integrated has no age question to answer.
  test("does not read the clock for a worktree that never integrated", async () => {
    let asked = 0;
    await classify(facts({ mainState: "diverged", age: async () => (asked++, 0) }));
    expect(asked).toBe(0);
  });
});

describe("graceSeconds", () => {
  // The pruner's own guard plus one nightly run, so a worktree counts as drift
  // only once a run that could have removed it has come and gone.
  test("defaults to the prune age floor plus a run interval", () => {
    expect(graceSeconds()).toBe(86_400 + 86_400);
  });

  test("follows the floor the pruner was configured with", () => {
    process.env.WT_PRUNE_MIN_AGE = "1w";
    expect(graceSeconds()).toBe(604_800 + 86_400);
  });

  test("takes the override verbatim, with no run interval added", () => {
    process.env.WT_PRUNE_DRIFT_GRACE = "2h";
    expect(graceSeconds()).toBe(7200);
  });

  test("ignores an empty override", () => {
    process.env.WT_PRUNE_DRIFT_GRACE = "";
    expect(graceSeconds()).toBe(86_400 + 86_400);
  });

  test.each([
    ["the override", { WT_PRUNE_DRIFT_GRACE: "30min" }],
    ["the prune age floor", { WT_PRUNE_MIN_AGE: "yesterday" }],
  ])("answers nothing for a duration %s cannot express", (_name, env) => {
    Object.assign(process.env, env);
    expect(graceSeconds()).toBeUndefined();
  });
});
