import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { sandbox } from "#harness";
import type { Sandbox } from "#harness";
import { decideBranch, EXPIRY, pruneBranches, readBranches } from "#worktree/branches";
import type { BranchReport, Decision } from "#worktree/branches";

let box: Sandbox;
let repo: string;
let remote: string;
let cwd: string;

const IDENTITY = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};

const OLD = "2020-01-01T00:00:00Z";

let fileCount = 0;

beforeEach(() => {
  box = sandbox("branches");
  repo = box.mkdir("repo");
  remote = box.mkdir("remote.git");
  fileCount = 0;

  for (const [key, value] of Object.entries(IDENTITY)) {
    process.env[key] = value;
  }
  delete process.env.WT_PRUNE_MIN_AGE;

  git(["init", "-q", "--bare"], remote);
  git(["init", "-q", "-b", "main"]);
  git(["remote", "add", "origin", remote]);
  commit("init", OLD);
  git(["push", "-q", "origin", "main"]);

  cwd = process.cwd();
  process.chdir(repo);
});

afterEach(() => {
  process.chdir(cwd);
  for (const key of Object.keys(IDENTITY)) {
    delete process.env[key];
  }
  delete process.env.WT_PRUNE_MIN_AGE;
  box.remove();
});

function git(args: string[], dir = repo, extraEnv: Record<string, string> = {}): string {
  const run = Bun.spawnSync({
    cmd: ["git", ...args],
    cwd: dir,
    env: { ...process.env, ...extraEnv },
    stdin: "ignore",
  });
  if (run.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
  }
  return run.stdout.toString().replace(/\n+$/, "");
}

function exists(ref: string): boolean {
  const run = Bun.spawnSync({
    cmd: ["git", "rev-parse", "--verify", "-q", ref],
    cwd: repo,
    env: process.env,
    stdin: "ignore",
  });
  return run.exitCode === 0;
}

function commit(message: string, date: string): void {
  fileCount += 1;
  const name = `file-${fileCount}`;
  box.write(`repo/${name}`, message);
  git(["add", name]);
  git(["commit", "-q", "-m", message], repo, { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
}

function aged(args: string[]): string {
  return git(args, repo, { GIT_COMMITTER_DATE: OLD });
}

function tip(branch = "HEAD"): string {
  return git(["rev-parse", branch]);
}

function report(): BranchReport {
  return { branches: 0, reasons: [] };
}

describe("decideBranch", () => {
  test.each<[string, boolean, Decision]>([
    ["a fully backed-up tip is deleted", true, { action: "delete", reason: "backed up" }],
    ["a tip with commits nowhere else is archived", false, { action: "archive", reason: "local-only" }],
  ])("%s", (_name, backedUp, expected) => {
    expect(decideBranch(backedUp)).toEqual(expected);
  });
});

describe("readBranches", () => {
  test("keeps only worktree-less, non-default branches", () => {
    const captured = ["main\tabc\t", "feature\tdef\t", "checked-out\tghi\t/repo/wt"].join("\n");
    expect(readBranches(captured, "main")).toEqual([{ name: "feature", tip: "def" }]);
  });

  test("reads nothing from an empty listing", () => {
    expect(readBranches("", "main")).toEqual([]);
  });
});

describe("pruneBranches (sandboxed)", () => {
  test("leaves the checked-out and default branches alone", async () => {
    git(["worktree", "add", box.path("wt-checked-out"), "-b", "checked-out"]);

    const rep = report();
    await pruneBranches("main", "1d", false, false, rep);

    expect(rep.branches).toBe(0);
    expect(exists("refs/heads/main")).toBe(true);
    expect(exists("refs/heads/checked-out")).toBe(true);
  });

  test("a branch whose tip is already on main is deleted with no archive ref", async () => {
    aged(["branch", "same-as-main", "main"]);

    const rep = report();
    await pruneBranches("main", "1d", false, false, rep);

    expect(rep.branches).toBe(1);
    expect(exists("refs/heads/same-as-main")).toBe(false);
    expect(exists("refs/archive/same-as-main")).toBe(false);
  });

  test("a branch pushed to its own remote is deleted", async () => {
    aged(["checkout", "-q", "-b", "pushed", "main"]);
    commit("pushed work", OLD);
    git(["push", "-q", "origin", "pushed"]);
    git(["checkout", "-q", "main"]);

    const rep = report();
    await pruneBranches("main", "1d", false, false, rep);

    expect(rep.branches).toBe(1);
    expect(exists("refs/heads/pushed")).toBe(false);
    expect(exists("refs/archive/pushed")).toBe(false);
  });

  test("a branch with local-only commits is archived at its old tip", async () => {
    aged(["checkout", "-q", "-b", "local-only", "main"]);
    commit("local work", OLD);
    const branchTip = tip();
    git(["checkout", "-q", "main"]);

    const rep = report();
    await pruneBranches("main", "1d", false, false, rep);

    expect(rep.branches).toBe(1);
    expect(exists("refs/heads/local-only")).toBe(false);
    expect(git(["rev-parse", "refs/archive/local-only"])).toBe(branchTip);
  });

  test("an archive-name collision is suffixed rather than overwritten", async () => {
    aged(["checkout", "-q", "-b", "collide", "main"]);
    commit("local work", OLD);
    const branchTip = tip();
    git(["checkout", "-q", "main"]);

    const unrelated = tip("main");
    git(["update-ref", "--create-reflog", "refs/archive/collide", unrelated]);

    const rep = report();
    await pruneBranches("main", "1d", false, false, rep);

    expect(rep.branches).toBe(1);
    expect(git(["rev-parse", "refs/archive/collide"])).toBe(unrelated);
    const short = git(["rev-parse", "--short", branchTip]);
    expect(git(["rev-parse", `refs/archive/collide-${short}`])).toBe(branchTip);
  });

  // What `wt switch --create` leaves before its worktree exists.
  test("a branch created just now on an old tip is left alone", async () => {
    git(["branch", "fresh", "main"]);

    const rep = report();
    await pruneBranches("main", "1d", false, false, rep);

    expect(rep.branches).toBe(0);
    expect(exists("refs/heads/fresh")).toBe(true);
  });

  test("an unnamed default branch leaves every branch alone", async () => {
    aged(["branch", "same-as-main", "main"]);

    const rep = report();
    await pruneBranches("", "1d", false, false, rep);

    expect(rep.branches).toBe(0);
    expect(exists("refs/heads/same-as-main")).toBe(true);
  });

  test("an unparseable floor leaves every branch alone", async () => {
    aged(["branch", "same-as-main", "main"]);

    const rep = report();
    await pruneBranches("main", "soon", false, false, rep);

    expect(rep.branches).toBe(0);
    expect(exists("refs/heads/same-as-main")).toBe(true);
  });

  test("dry run changes no refs but counts what it would do", async () => {
    aged(["checkout", "-q", "-b", "local-only", "main"]);
    commit("local work", OLD);
    git(["checkout", "-q", "main"]);
    aged(["branch", "same-as-main", "main"]);

    const rep = report();
    await pruneBranches("main", "1d", true, true, rep);

    expect(rep.branches).toBe(2);
    expect(exists("refs/heads/local-only")).toBe(true);
    expect(exists("refs/heads/same-as-main")).toBe(true);
    expect(exists("refs/archive/local-only")).toBe(false);
    expect(rep.reasons).toContainEqual(["-", "local-only", "-", "archive", "local-only"]);
    expect(rep.reasons).toContainEqual(["-", "same-as-main", "-", "delete", "backed up"]);
  });
});

describe("archive expiry", () => {
  function archiveWithReflogAt(name: string, epochSeconds: number): void {
    const at = new Date(epochSeconds * 1000).toISOString();
    git(["update-ref", "--create-reflog", `refs/archive/${name}`, tip("main")], repo, {
      GIT_COMMITTER_DATE: at,
    });
  }

  test.each<[string, number, boolean]>([
    ["an archive ref past 90 days expires", EXPIRY + 86_400, true],
    ["an archive ref within 90 days is left alone", 86_400, false],
  ])("%s", async (_name, age, expires) => {
    archiveWithReflogAt("archived", Math.floor(Date.now() / 1000) - age);

    const rep = report();
    await pruneBranches("main", "1d", false, false, rep);

    expect(rep.branches).toBe(expires ? 1 : 0);
    expect(exists("refs/archive/archived")).toBe(!expires);
  });

  // A snapshot expires on its commit date alone, so an old reflog entry for a
  // young snapshot must not delete it.
  test("leaves a worktree snapshot to its own retention", async () => {
    const ref = "refs/archive/wt/topic/20261030";
    const snapshot = git(["commit-tree", `${tip("main")}^{tree}`, "-m", "wt archive: topic /x"]);
    const past = Math.floor(Date.now() / 1000) - EXPIRY - 86_400;
    git(["update-ref", "--create-reflog", ref, snapshot], repo, {
      GIT_COMMITTER_DATE: new Date(past * 1000).toISOString(),
    });

    const rep = report();
    await pruneBranches("main", "1d", false, false, rep);

    expect(rep.branches).toBe(0);
    expect(exists(ref)).toBe(true);
  });

  test("re-archiving a tip an expired archive already holds restarts its clock", async () => {
    const past = Math.floor(Date.now() / 1000) - EXPIRY - 86_400;
    aged(["checkout", "-q", "-b", "refreshed", "main"]);
    commit("local work", OLD);
    const branchTip = tip();
    git(["checkout", "-q", "main"]);
    git(["update-ref", "--create-reflog", "refs/archive/refreshed", branchTip], repo, {
      GIT_COMMITTER_DATE: new Date(past * 1000).toISOString(),
    });

    const rep = report();
    await pruneBranches("main", "1d", false, false, rep);

    expect(rep.branches).toBe(1);
    expect(exists("refs/heads/refreshed")).toBe(false);
    expect(git(["rev-parse", "refs/archive/refreshed"])).toBe(branchTip);
  });

  test("an archive ref with no reflog is left alone however old its commit is", async () => {
    git(["update-ref", "refs/archive/no-reflog", tip("main")]);

    const rep = report();
    await pruneBranches("main", "1d", false, false, rep);

    expect(rep.branches).toBe(0);
    expect(exists("refs/archive/no-reflog")).toBe(true);
  });
});
