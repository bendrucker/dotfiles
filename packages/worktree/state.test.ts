import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { must, sandbox } from "#harness";
import type { Sandbox } from "#harness";
import { backedUp, capture, defaultBranch, listWorktrees, prState, readWorktrees, remoteHost, UNKNOWN } from "./state.ts";

let box: Sandbox;
let originalPath: string | undefined;

beforeEach(() => {
  box = sandbox("state");
  originalPath = process.env.PATH;
  process.env.PATH = `${box.bin}:${originalPath}`;
});

afterEach(() => {
  process.env.PATH = originalPath;
  box.remove();
});

describe("capture", () => {
  test("trims trailing newlines", async () => {
    box.stub("tool", String.raw`printf "value\n\n"`);
    expect(await capture(["tool"])).toBe("value");
  });

  test("closes stdin", async () => {
    box.stub("tool", "cat; printf done");
    expect(await capture(["tool"])).toBe("done");
  });

  test("keeps what a failing command printed", async () => {
    box.stub("tool", String.raw`printf "partial\n"; exit 1`);
    expect(await capture(["tool"])).toBe("partial");
  });

  test("is empty for a command that is not installed", async () => {
    expect(await capture(["not-installed-here"])).toBe("");
  });
});

describe("readWorktrees", () => {
  const clean = { staged: false, modified: false, untracked: false, renamed: false, deleted: false };
  const envelope = (items: unknown[]) => JSON.stringify({ schema: 2, items });

  test("reads a schema 2 worktree row", () => {
    const [row] = readWorktrees(
      envelope([
        {
          branch: "feature",
          head: { committed_at: "1970-01-01T00:16:40Z" },
          worktree: { path: "/repo.feature", main: false, current: true, changes: clean },
          upstream: { remote: "origin", branch: "feature", ahead: 0, behind: 2 },
          display: { state: "diverged" },
        },
      ]),
    );
    expect(row).toEqual({
      kind: "worktree",
      branch: "feature",
      path: "/repo.feature",
      isMain: false,
      isCurrent: true,
      timestamp: 1000,
      clean: true,
      onRemote: true,
      mainState: "diverged",
      lock: undefined,
    });
  });

  test.each<{ name: string; locked: unknown; lock: string | undefined }>([
    { name: "a lock's reason", locked: { reason: "in use" }, lock: "in use" },
    { name: "a lock with no reason", locked: { reason: null }, lock: "" },
    { name: "no lock", locked: undefined, lock: undefined },
  ])("reads $name", ({ locked, lock }) => {
    const [row] = readWorktrees(
      envelope([{ branch: "topic", worktree: { path: "/wt", main: false, current: false, locked, changes: clean } }]),
    );
    expect(row?.lock).toBe(lock);
  });

  test("reads a detached worktree with undetermined changes as not clean", () => {
    const [row] = readWorktrees(
      envelope([{ branch: null, head: null, worktree: { path: "/wt", main: false, current: false, changes: null } }]),
    );
    expect(row).toMatchObject({ branch: "", timestamp: 0, clean: false, onRemote: false, mainState: "" });
  });

  test.each<{ name: string; conflicted: boolean | null | undefined; expected: boolean }>([
    { name: "no conflicts", conflicted: false, expected: true },
    { name: "conflicts", conflicted: true, expected: false },
    { name: "an undetermined conflict check", conflicted: null, expected: false },
    { name: "no conflict field", conflicted: undefined, expected: true },
  ])("reads a worktree with $name as clean: $expected", ({ conflicted, expected }) => {
    const changes = { ...clean, ...(conflicted === undefined ? null : { conflicted }) };
    const [row] = readWorktrees(envelope([{ branch: "topic", worktree: { path: "/wt", main: false, current: false, changes } }]));
    expect(row?.clean).toBe(expected);
  });

  test("throws on output that is not JSON", () => {
    expect(() => readWorktrees("warning: something\n{}")).toThrow("unexpected `wt list --format=json` output");
  });

  test("reads a row without a worktree as a branch", () => {
    expect(readWorktrees(envelope([{ branch: "topic" }]))[0]?.kind).toBe("branch");
  });

  test("throws on the schema 1 bare array", () => {
    expect(() => readWorktrees(JSON.stringify([{ kind: "worktree", branch: "main" }]))).toThrow(
      "unexpected `wt list --format=json` output",
    );
  });
});

describe("readers over capture", () => {
  test("defaultBranch is empty when wt cannot be run", async () => {
    process.env.PATH = box.bin;
    expect(await defaultBranch()).toBe("");
  });

  test("remoteHost reads the host out of the configured url", async () => {
    box.stub("git", String.raw`printf "git@github.com:o/r.git\n"`);
    expect(await remoteHost()).toBe("github.com");
  });

  test("listWorktrees is undefined when wt says nothing", async () => {
    box.stub("wt", "exit 0");
    expect(await listWorktrees()).toBeUndefined();
  });

  test.each<{ name: string; host: string; tool: string; stdout: string; expected: unknown }>([
    {
      name: "gh answers for a github host",
      host: "github.com",
      tool: "gh",
      stdout: String.raw`MERGED\t12\tabc123\n`,
      expected: { state: "MERGED", number: "12", head: "abc123" },
    },
    {
      name: "glab answers for a gitlab host, and OPENED reads as OPEN",
      host: "gitlab.example.com",
      tool: "glab",
      stdout: '[{"state":"opened","iid":7,"sha":"abc123"}]',
      expected: { state: "OPEN", number: "7", head: "abc123" },
    },
  ])("prState: $name", async ({ host, tool, stdout, expected }) => {
    box.stub(tool, `printf '${stdout}'`);
    expect(await prState("feature", host)).toEqual(expected);
  });

  // A lookup that failed must not read as a branch with no PR, which the
  // pruner would take as license to archive and remove a dirty tree.
  test.each<{ name: string; host: string; tool: string; body: string; expected: unknown }>([
    {
      name: "gh confirms no PR",
      host: "github.com",
      tool: "gh",
      body: `echo 'no pull requests found for branch "feature"' >&2; exit 1`,
      expected: undefined,
    },
    {
      name: "gh fails on auth",
      host: "github.com",
      tool: "gh",
      body: "echo 'HTTP 401: Bad credentials' >&2; exit 1",
      expected: { state: UNKNOWN, number: "" },
    },
    { name: "glab confirms no MR", host: "gitlab.example.com", tool: "glab", body: "echo '[]'", expected: undefined },
    {
      name: "glab fails",
      host: "gitlab.example.com",
      tool: "glab",
      body: "exit 1",
      expected: { state: UNKNOWN, number: "" },
    },
  ])("prState: $name", async ({ host, tool, body, expected }) => {
    box.stub(tool, body);
    expect(await prState("feature", host)).toEqual(expected);
  });

  describe("a PR opened from a fork", () => {
    const both = String.raw`remote.origin.url https://github.com/up/r.git\nremote.fork.url git@github.com:Me/r.git`;

    function forge(remotes: string, listing: string): void {
      box.stub("git", `printf '${remotes}'`);
      box.stub("gh", `echo "$2" >> "${box.path("gh.calls")}"
[ "$2" = view ] && { echo 'no pull requests found for branch "feature"' >&2; exit 1; }
${listing}`);
    }

    test("is found by name when its head is in one of the remotes", async () => {
      forge(both, String.raw`printf 'MERGED\t9\tbad\tstranger\nOPEN\t7\tabc123\tme\n'`);
      expect(await prState("feature", "github.com")).toEqual({ state: "OPEN", number: "7", head: "abc123" });
    });

    test("is not one a stranger opened from a branch of the same name", async () => {
      forge(both, String.raw`printf 'MERGED\t9\tbad\tstranger\n'`);
      expect(await prState("feature", "github.com")).toBeUndefined();
    });

    test("is unknown when the listing fails", async () => {
      forge(both, "exit 1");
      expect(await prState("feature", "github.com")).toEqual({ state: UNKNOWN, number: "" });
    });

    test("is not looked for in a clone with one remote", async () => {
      forge("remote.origin.url https://github.com/up/r.git", "exit 1");
      expect(await prState("feature", "github.com")).toBeUndefined();
      expect(box.read("gh.calls")).toBe("view\n");
    });
  });

  // The stubs above answer whatever they are asked, so they cannot catch a flag
  // glab rejects. Real glab exits on an unknown flag, which made every GitLab
  // lookup UNKNOWN and left every dirty survivor deferred.
  test("prState asks glab with flags its mr list accepts", async () => {
    box.stub("glab", String.raw`printf '%s\n' "$@" > "${box.path("glab.args")}"; printf '[{"state":"merged","iid":3}]'`);
    expect(await prState("feature", "gitlab.example.com")).toEqual({ state: "MERGED", number: "3" });
    expect(box.read("glab.args").trim().split("\n")).toEqual([
      "mr",
      "list",
      "--source-branch",
      "feature",
      "--all",
      "--output",
      "json",
    ]);
  });

  test("prState is unknown when the forge CLI is absent", async () => {
    process.env.PATH = box.bin;
    expect(await prState("feature", "github.com")).toEqual({ state: UNKNOWN, number: "" });
  });
});

describe("backedUp", () => {
  let repo: string;

  function commit(text: string): string {
    writeFileSync(box.path("repo", "file"), text);
    must(["git", "-C", repo, "add", "file"]);
    must(["git", "-C", repo, "-c", "user.name=t", "-c", "user.email=t@t.test", "-c", "commit.gpgsign=false", "commit", "-q", "-m", text]);
    return must(["git", "-C", repo, "rev-parse", "HEAD"]).trim();
  }

  beforeEach(() => {
    repo = box.mkdir("repo");
    must(["git", "init", "-q", "-b", "main", repo]);
    must(["git", "-C", repo, "update-ref", "refs/remotes/origin/main", commit("base")]);
  });

  test("holds for a tip on a remote-tracking branch", async () => {
    expect(await backedUp(repo, [])).toBe(true);
  });

  test("holds for a tip only the PR has", async () => {
    const tip = commit("pushed to a bare URL");
    expect(await backedUp(repo, [])).toBe(false);
    expect(await backedUp(repo, ["other", tip])).toBe(true);
  });

  test("fails for a commit made since the PR was pushed", async () => {
    const pushed = commit("pushed");
    commit("not pushed");
    expect(await backedUp(repo, [pushed])).toBe(false);
  });

  test("fails for a path git cannot read", async () => {
    expect(await backedUp(box.path("gone"), [])).toBe(false);
  });
});
