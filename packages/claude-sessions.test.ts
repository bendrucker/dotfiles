import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { sandbox } from "#harness";
import { setEnv } from "#harness/env";
import type { Sandbox } from "#harness";
import { endSession, parseAgents, removeAgent, splitWorktreePath } from "./claude-sessions.ts";
import type { Candidate } from "./claude-sessions.ts";

describe("splitWorktreePath", () => {
  test.each<{ path: string; root: string; branch: string; slug?: string }>([
    { path: "/src/repo/.worktrees/feature-x", root: "/src/repo", branch: "feature-x" },
    { path: "/src/repo/.claude/worktrees/feature-x", root: "/src/repo", branch: "feature-x" },
    // Only the first component after the marker is the branch, so a branch name
    // carrying a slash resolves to its first segment.
    { path: "/src/repo/.worktrees/feat/sub", root: "/src/repo", branch: "feat" },
    // Greedy: with nested markers the last one wins.
    {
      path: "/a/.worktrees/x/.claude/worktrees/y",
      root: "/a/.worktrees/x",
      branch: "y",
    },
    // Worktrunk's central layout names the repo in the path.
    {
      path: "/src/.worktrees/owner/repo/feature-x",
      root: "/src",
      branch: "feature-x",
      slug: "owner/repo",
    },
    {
      path: "/src/.worktrees/owner/repo/feature-x/",
      root: "/src",
      branch: "feature-x",
      slug: "owner/repo",
    },
    // A GitLab project path nests subgroups, so the branch is the last component.
    {
      path: "/src/.worktrees/group/sub/repo/feature-x",
      root: "/src",
      branch: "feature-x",
      slug: "group/sub/repo",
    },
  ])("$path splits into $root and $branch", ({ path, root, branch, slug }) => {
    expect(splitWorktreePath(path)).toStrictEqual(slug ? { root, branch, slug } : { root, branch });
  });

  test.each(["/src/repo", "", "/src/repo/.worktrees", "/src/repo/worktrees/feature-x"])(
    "reports no worktree for %p",
    (path) => {
      expect(splitWorktreePath(path)).toBeUndefined();
    },
  );
});

describe("parseAgents", () => {
  const done = { id: "a1", cwd: "/repo", kind: "background", state: "done", startedAt: 1000 };

  test("keeps only completed background agents", () => {
    const agents = parseAgents(
      JSON.stringify([
        done,
        { ...done, id: "a2", state: "working" },
        { ...done, id: "a3", state: "failed" },
        { ...done, id: "a4", kind: "interactive" },
        { ...done, id: "a5", state: "brand-new" },
      ]),
    );
    expect(agents?.map((agent) => agent.id)).toEqual(["a1"]);
  });

  test("reads the fields the table and the scan need", () => {
    expect(parseAgents(JSON.stringify([{ ...done, name: "an agent" }]))).toEqual([
      { kind: "background", id: "a1", sessionId: "", cwd: "/repo", started: 1000, name: "an agent" },
    ] satisfies Candidate[]);
  });

  // zsh arithmetic read a missing timestamp as 0, which yields an epoch-sized
  // age rather than an error, and a row is more useful than a dropped agent.
  test.each<{ name: string; startedAt: unknown; expected: number }>([
    { name: "a missing timestamp", startedAt: undefined, expected: 0 },
    { name: "a null timestamp", startedAt: null, expected: 0 },
    { name: "a non-numeric timestamp", startedAt: "soon", expected: 0 },
    { name: "a stringified timestamp", startedAt: "1700000000000", expected: 1_700_000_000_000 },
  ])("reads $name", ({ startedAt, expected }) => {
    expect(parseAgents(JSON.stringify([{ ...done, startedAt }]))?.[0].started).toBe(expected);
  });

  test("drops an agent with no id rather than scanning an unnamed one", () => {
    const nameless = JSON.stringify([{ ...done, id: "" }, { ...done, id: undefined }]);
    expect(parseAgents(nameless)).toEqual([]);
  });

  test("defaults a missing name and cwd to empty", () => {
    expect(parseAgents(JSON.stringify([{ id: "a1", kind: "background", state: "done" }]))).toEqual([
      { kind: "background", id: "a1", sessionId: "", cwd: "", started: 0, name: "" },
    ]);
  });

  describe("interactive sessions", () => {
    const idle = {
      pid: 7,
      sessionId: "0f1e2d3c-4b5a",
      cwd: "/src/.worktrees/own/repo/topic",
      kind: "interactive",
      startedAt: 1000,
      name: "topic",
      status: "idle",
    };

    test("reads one idle in a worktree", () => {
      expect(parseAgents(JSON.stringify([idle]))).toEqual([
        { kind: "interactive", id: "0f1e2d3c", pid: 7, sessionId: idle.sessionId, cwd: idle.cwd, started: 1000, name: "topic" },
      ] satisfies Candidate[]);
    });

    test.each<{ name: string; change: object }>([
      { name: "busy", change: { status: "busy" } },
      { name: "waiting on an answer", change: { status: "waiting" } },
      { name: "in a main checkout", change: { cwd: "/src/own/repo" } },
      { name: "with no pid", change: { pid: undefined } },
      { name: "with no session id", change: { sessionId: undefined } },
    ])("leaves one $name alone", ({ change }) => {
      expect(parseAgents(JSON.stringify([{ ...idle, ...change }]))).toEqual([]);
    });
  });

  test.each(["not json", '{"agents":[]}', ""])("reports %p as unreadable", (text) => {
    expect(parseAgents(text)).toBeUndefined();
  });
});

describe("closing", () => {
  let box: Sandbox;
  let started: Bun.Subprocess[];

  beforeEach(() => {
    box = sandbox("claude-sessions");
    started = [];
    setEnv({ PATH: `${box.bin}:${process.env.PATH}` });
  });

  afterEach(() => {
    for (const child of started) {
      child.kill("SIGKILL");
    }
    box.remove();
  });

  // A stand-in session: a process, and the row `claude agents` prints for it.
  function session(script: string, row: object = {}): Candidate {
    const child = Bun.spawn(["/bin/sh", "-c", script], { stdout: "ignore" });
    started.push(child);
    const cwd = box.path(".worktrees", "topic");
    const listed = { pid: child.pid, sessionId: "0f1e2d3c-4b5a", cwd, kind: "interactive", status: "idle", ...row };
    box.stub("claude", `[ "$1" = agents ] && printf '%s' '${JSON.stringify([listed])}'`);
    return { kind: "interactive", id: "0f1e2d3c", sessionId: "0f1e2d3c-4b5a", pid: child.pid, cwd, started: 0, name: "" };
  }

  test("ends an idle session with a signal it can clean up on", async () => {
    const target = session(`trap 'echo ended > "${box.path("ended")}"; exit' TERM; echo up > "${box.path("up")}"; while :; do sleep 0.05; done`);
    while (box.read("up") === "") {
      await Bun.sleep(10);
    }
    expect(await endSession(target)).toBeUndefined();
    expect(box.read("ended")).toBe("ended\n");
  });

  test.each<{ name: string; row: object }>([
    { name: "has work again", row: { status: "busy" } },
    { name: "gave its pid to another", row: { sessionId: "another" } },
  ])("leaves a session that $name since the scan", async ({ row }) => {
    const target = session("sleep 30", row);
    expect(await endSession(target)).toContain("no longer idle");
    expect(started[0].exitCode).toBeNull();
    expect(started[0].signalCode).toBeNull();
  });

  // Claude refuses a hook-made worktree until the directory is gone.
  function hookManaged(): string {
    const tree = box.mkdir("tree");
    box.stub("claude", `echo "claude $*" >> "${box.path("calls")}"
[ "$1" = rm ] && [ -d "${tree}" ] && { echo "kept a1"; echo "more"; exit 1; }
exit 0`);
    box.stub("wt", `echo "wt $*" >> "${box.path("calls")}"
[ -n "$WT_REFUSES" ] && exit 1
rmdir "${tree}"`);
    return tree;
  }

  test("takes a disposable worktree Claude would not remove, then the agent", async () => {
    const tree = hookManaged();
    expect(await removeAgent("a1", tree)).toBeUndefined();
    expect(box.read("calls").trim().split("\n")).toEqual([
      "claude rm a1",
      "claude stop a1",
      `wt -C ${tree} remove --foreground ${tree}`,
      "claude rm a1",
    ]);
  });

  test("reports what Claude said when the worktree may not go", async () => {
    hookManaged();
    expect(await removeAgent("a1", undefined)).toBe("claude rm a1 failed: kept a1");
    expect(box.read("calls")).toBe("claude rm a1\n");
  });

  test("reports what Claude said when Worktrunk refuses too", async () => {
    const tree = hookManaged();
    setEnv({ WT_REFUSES: "1" });
    expect(await removeAgent("a1", tree)).toBe("claude rm a1 failed: kept a1");
  });
});
