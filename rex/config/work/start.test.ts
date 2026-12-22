import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { sandbox } from "#harness";
import type { Sandbox } from "#harness";
import type { Exec, Result } from "#rex-project/exec";
import type { Environment, Project } from "#rex-project/records";
import { makePane } from "#rex-claude/fixtures";
import type { Task } from "./board";
import { readLedger } from "./ledger";
import { agentArgv, branchFor, labelFor, labelPane, promptFor, repoChoices, splitArgv, start, startBeside, startInBackground, tabArgv, targetFor, workdir } from "./start";

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    source: "mine",
    kind: "issue",
    id: "ENG-123",
    title: "Refactor auth",
    url: "https://linear.app/acme/issue/ENG-123/refactor-auth",
    project: "Work",
    provider: "linear",
    ...overrides,
  };
}

const pr = makeTask({
  kind: "pr",
  id: "acme/api#12",
  title: "Rotate keys",
  url: "https://github.com/acme/api/pull/12",
  provider: "github",
  repo: "acme/api",
  branch: "rotate-keys",
});

const todo = makeTask({ kind: "task", id: "49YfFcHwqnK1DjRaP6pg7A", ref: "Home", title: "Charge the mouse", url: "things:///show?id=49YfFcHwqnK1DjRaP6pg7A", provider: "things" });

const ok = (stdout = ""): Result => ({ code: 0, stdout, stderr: "" });

// An exec that answers from the handler and records every argv.
function fakeExec(handler: (argv: readonly string[]) => Result): { exec: Exec; calls: string[][] } {
  const calls: string[][] = [];
  const exec: Exec = async (argv) => {
    calls.push([...argv]);
    return handler(argv);
  };
  return { exec, calls };
}

// The first entry is the main checkout, as wt lists it.
function wtList(entries: [branch: string, path: string][]): string {
  return JSON.stringify({ items: entries.map(([branch, path], index) => ({ branch, worktree: { path, main: index === 0 } })) });
}

const noBranch: Result = { code: 1, stdout: "", stderr: "" };

describe("branchFor", () => {
  test.each([
    ["a PR keeps its head branch", pr, "rotate-keys"],
    ["a Linear issue starts with its key", makeTask(), "eng-123-refactor-auth"],
    ["any tracker's key works the same", makeTask({ id: "OPS-4", provider: "jira" }), "ops-4-refactor-auth"],
    ["a GitHub issue starts with its number", makeTask({ id: "acme/api#7", provider: "github", repo: "acme/api", title: "Fix: the login page!" }), "7-fix-the-login-page"],
    ["a to-do has its title and a piece of its id", todo, "charge-the-mouse-49yf"],
    ["a title past five words is cut", makeTask({ title: "one two three four five six seven" }), "eng-123-one-two-three-four-five"],
    ["a title with no words leaves the key", makeTask({ title: "!!!" }), "eng-123"],
    ["nothing to name it by but the id", makeTask({ kind: "task", id: "x", title: "", provider: "things" }), "task-x"],
  ])("%s", (_, task, branch) => {
    expect(branchFor(task)).toBe(branch);
  });

  test("a long branch is cut at a word, under 60 characters", () => {
    const branch = branchFor(makeTask({ id: "PLATFORM-12345", title: "internationalization accessibility responsiveness observability maintainability" }));
    expect(branch.length).toBeLessThanOrEqual(60);
    expect(branch).toBe("platform-12345-internationalization-accessibility");
  });
});

test("the label is the key and title, cut to fit a tab", () => {
  expect(labelFor(makeTask())).toBe("ENG-123 Refactor auth");
  expect(labelFor(makeTask({ ref: "api#12", id: "acme/api#12" }))).toBe("api#12 Refactor auth");
  expect(labelFor(todo)).toBe("Charge the mouse");
  const long = labelFor(makeTask({ title: "a".repeat(80) }));
  expect(long).toHaveLength(48);
  expect(long.endsWith("…")).toBe(true);
});

test("the first prompt names the key, title, and URL", () => {
  expect(promptFor(makeTask())).toBe("Work on ENG-123: Refactor auth\n\nhttps://linear.app/acme/issue/ENG-123/refactor-auth");
  expect(promptFor(todo)).toBe("Work on this task: Charge the mouse\n\nthings:///show?id=49YfFcHwqnK1DjRaP6pg7A");
});

describe("targetFor", () => {
  let box: Sandbox;
  let env: Environment;

  beforeEach(() => {
    box = sandbox("rex-work-start");
    env = { home: box.dir, projects: box.mkdir("src") };
  });

  afterEach(() => box.remove());

  function project(overrides: Partial<Project> = {}): Project {
    return { name: "Work", repos: [], sources: [], ...overrides };
  }

  test("a task's own repo is the project's checkout of it", () => {
    const repo = { ref: "acme/api", slug: "acme/api", host: "github" as const, path: "/co/api" };
    expect(targetFor(pr, project({ repos: [repo] }), env)).toEqual({ repo });
  });

  test("a task's own repo outside the project is its checkout under $PROJECTS", () => {
    const path = box.mkdir("src", "acme", "api");
    expect(targetFor(pr, project(), env)).toEqual({ repo: expect.objectContaining({ slug: "acme/api", path }) });
  });

  test("a task's own repo with no checkout is cloned from the task's host", () => {
    expect(targetFor(pr, project(), env)).toEqual({ repo: expect.objectContaining({ slug: "acme/api" }), clone: "https://github.com/acme/api" });
  });

  test("a GitLab subgroup with no checkout can't be cloned", () => {
    const mr = makeTask({ kind: "mr", id: "group/sub/api!7", provider: "gitlab", repo: "group/sub/api", url: "https://gitlab.com/group/sub/api/-/merge_requests/7" });
    expect(() => targetFor(mr, project(), env)).toThrow("no checkout of group/sub/api");
  });

  const api = { ref: "acme/api", slug: "acme/api", host: "github" as const };
  const web = { ref: "acme/web", slug: "acme/web", host: "github" as const, path: "/co/web" };

  test("a task without a repo takes the one asked for, by ref or slug", () => {
    expect(targetFor(makeTask(), project({ repos: [web, api] }), env, "acme/api")).toEqual({ repo: api });
    expect(() => targetFor(makeTask(), project({ repos: [web] }), env, "acme/nope")).toThrow("acme/nope is not one of Work's repos");
  });

  test("a task without a repo takes the project's first with a checkout", () => {
    expect(targetFor(makeTask(), project({ repos: [api, web] }), env)).toEqual({ repo: web });
    expect(() => targetFor(makeTask(), project({ repos: [api] }), env)).toThrow("none of Work's repos has a checkout: clone acme/api");
  });

  test("a project with no repos gives its path, and with neither there is nowhere to start", () => {
    expect(targetFor(todo, project({ path: box.dir }), env)).toEqual({ dir: box.dir });
    expect(() => targetFor(todo, project(), env)).toThrow("add repos or a path to Work");
  });
});

test("only a task without a repo, in a project with several checkouts, offers a choice", () => {
  const repos = [{ ref: "acme/api", path: "/co/api" }, { ref: "acme/web", path: "/co/web" }, { ref: "acme/docs" }];
  const project: Project = { name: "Work", repos, sources: [] };
  expect(repoChoices(makeTask(), project)).toEqual(["acme/api", "acme/web"]);
  expect(repoChoices(pr, project)).toEqual([]);
  expect(repoChoices(makeTask(), { ...project, repos: repos.slice(1) })).toEqual([]);
  expect(repoChoices(makeTask(), undefined)).toEqual([]);
});

describe("workdir", () => {
  const repo = { ref: "acme/api", slug: "acme/api", path: "/co/api" };

  test("reuses the worktree already on the branch", async () => {
    const { exec, calls } = fakeExec(() => ok(wtList([["main", "/co/api"], ["rotate-keys", "/wt/rotate-keys"]])));
    expect(await workdir(exec, pr, { repo })).toBe("/wt/rotate-keys");
    expect(calls).toEqual([["wt", "-C", "/co/api", "list", "--format=json", "--minimal"]]);
  });

  test("checks a PR out by URL", async () => {
    let made = false;
    const { exec, calls } = fakeExec((argv) => {
      if (argv[3] === "switch") {
        made = true;
        return ok();
      }
      return ok(wtList(made ? [["main", "/co/api"], ["rotate-keys", "/wt/rotate-keys"]] : [["main", "/co/api"]]));
    });
    expect(await workdir(exec, pr, { repo })).toBe("/wt/rotate-keys");
    expect(calls[1]).toEqual(["wt", "-C", "/co/api", "switch", "https://github.com/acme/api/pull/12"]);
  });

  test("makes a branch for an issue, and finds a worktree wt named differently by what's new", async () => {
    let made = false;
    const { exec, calls } = fakeExec((argv) => {
      if (argv[0] === "git") {
        return noBranch;
      }
      if (argv[3] === "switch") {
        made = true;
        return ok();
      }
      return ok(wtList(made ? [["main", "/co/api"], ["renamed", "/wt/renamed"]] : [["main", "/co/api"]]));
    });
    expect(await workdir(exec, makeTask(), { repo })).toBe("/wt/renamed");
    expect(calls[1]).toEqual(["git", "-C", "/co/api", "rev-parse", "--verify", "--quiet", "refs/heads/eng-123-refactor-auth"]);
    expect(calls[2]).toEqual(["wt", "-C", "/co/api", "switch", "--create", "eng-123-refactor-auth"]);
  });

  test("checks out a branch left from a removed worktree without creating it", async () => {
    let made = false;
    const { exec, calls } = fakeExec((argv) => {
      if (argv[0] === "git") {
        return ok();
      }
      if (argv[3] === "switch") {
        made = true;
        return ok();
      }
      return ok(wtList(made ? [["main", "/co/api"], ["eng-123-refactor-auth", "/wt/eng-123"]] : [["main", "/co/api"]]));
    });
    expect(await workdir(exec, makeTask(), { repo })).toBe("/wt/eng-123");
    expect(calls[2]).toEqual(["wt", "-C", "/co/api", "switch", "eng-123-refactor-auth"]);
  });

  test("never starts a PR's agent in the main checkout, even when the PR's branch shares its name", async () => {
    const fork = { ...pr, branch: "main" };
    let made = false;
    const { exec, calls } = fakeExec((argv) => {
      if (argv[3] === "switch") {
        made = true;
        return ok();
      }
      return ok(wtList(made ? [["main", "/co/api"], ["contributor-main", "/wt/contributor-main"]] : [["main", "/co/api"]]));
    });
    expect(await workdir(exec, fork, { repo })).toBe("/wt/contributor-main");
    expect(calls[1]).toEqual(["wt", "-C", "/co/api", "switch", pr.url]);
  });

  test("fails when wt switch made no worktree", async () => {
    const { exec } = fakeExec((argv) => (argv[0] === "git" ? noBranch : ok(wtList([["main", "/co/api"]]))));
    await expect(workdir(exec, makeTask(), { repo })).rejects.toThrow("wt switch made no worktree for eng-123-refactor-auth in /co/api");
  });

  test("a failed wt switch fails with its error", async () => {
    const { exec } = fakeExec((argv) => {
      if (argv[0] === "git") {
        return noBranch;
      }
      return argv[3] === "switch" ? { code: 1, stdout: "", stderr: "hook failed\n" } : ok(wtList([]));
    });
    await expect(workdir(exec, makeTask(), { repo })).rejects.toThrow("hook failed");
  });

  test("clones a missing checkout first", async () => {
    const { exec, calls } = fakeExec((argv) => (argv[0] === "clone-repo" ? ok("/src/acme/api\n") : ok(wtList([["main", "/src/acme/api"], ["rotate-keys", "/wt/rotate-keys"]]))));
    expect(await workdir(exec, pr, { repo: { ref: "acme/api" }, clone: "https://github.com/acme/api" })).toBe("/wt/rotate-keys");
    expect(calls[0]).toEqual(["clone-repo", "https://github.com/acme/api"]);
    expect(calls[1]).toEqual(["wt", "-C", "/src/acme/api", "list", "--format=json", "--minimal"]);
  });

  test("a project path outside git is used as it is", async () => {
    const { exec, calls } = fakeExec(() => ({ code: 128, stdout: "", stderr: "not a git repository" }));
    expect(await workdir(exec, todo, { dir: "/notes" })).toBe("/notes");
    expect(calls).toEqual([["git", "-C", "/notes", "rev-parse", "--is-inside-work-tree"]]);
  });

  test("a project path in git gets a worktree like a repo", async () => {
    const { exec } = fakeExec((argv) => (argv[0] === "git" ? ok("true\n") : ok(wtList([["main", "/home/u/.dotfiles"], ["charge-the-mouse-49yf", "/wt/charge"]]))));
    expect(await workdir(exec, todo, { dir: "/home/u/.dotfiles" })).toBe("/wt/charge");
  });
});

test("the split opens Claude to the right of the pane, labeled with the task", () => {
  const argv = splitArgv(makeTask(), makePane({ session: "session:w", block: "block:b" }), "/wt/eng-123", "uuid-1");
  expect(argv).toEqual([
    "rex", "split", "-s", "session:w", "-b", "block:b", "--split=right", "-c", "/wt/eng-123", "--label", "ENG-123 Refactor auth", "--focus", "--json", "--",
    ...agentArgv(makeTask(), "uuid-1"),
  ]);
  expect(agentArgv(makeTask(), "uuid-1")).toEqual(["claude", "--session-id", "uuid-1", "--name", "eng-123-refactor-auth", promptFor(makeTask())]);
});

test("an agent beside a floating pane opens in a new tab instead of a split", async () => {
  const float = makePane({ session: "session:w", block: "block:f", floating: true });
  const { exec, calls } = fakeExec(() => ok("{}"));
  const session = await startBeside(exec, makeTask(), float, "/wt/eng-123");
  expect(calls[0]).toEqual(tabArgv(makeTask(), float, "/wt/eng-123", session));
  expect(calls[0]?.slice(0, 7)).toEqual(["rex", "window", "new", "-s", "session:w", "ENG-123 Refactor auth", "-c"]);
});

test("a background agent runs claude --bg in the worktree and returns its id", async () => {
  const { exec, calls } = fakeExec(() => ok("backgrounded · 7f3a2c1d · eng-123-refactor-auth\n"));
  expect(await startInBackground(exec, makeTask(), "/wt/eng-123", { CLAUDE_AGENTS_ADD_DIR: "/notes" })).toBe("7f3a2c1d");
  expect(calls[0]).toEqual([
    "/bin/sh", "-c", 'cd -- "$1" && shift && exec "$@"', "sh", "/wt/eng-123",
    "claude", "--bg", "--name", "eng-123-refactor-auth", "--add-dir", "/notes", promptFor(makeTask()),
  ]);
});

test("a background dispatch that prints no id fails", async () => {
  const { exec } = fakeExec(() => ok("\n"));
  await expect(startInBackground(exec, makeTask(), "/wt", {})).rejects.toThrow("claude --bg printed no agent id");
});

test("a failed rename is a warning, not a failure", async () => {
  const pane = makePane({ session: "session:w", block: "block:b" });
  const renamed = fakeExec(() => ok());
  expect(await labelPane(renamed.exec, makeTask(), pane)).toBeUndefined();
  expect(renamed.calls[0]).toEqual(["rex", "block", "rename", "-s", "session:w", "block:b", "ENG-123 Refactor auth"]);
  const refused = fakeExec(() => ({ code: 1, stdout: "", stderr: "no block\n" }));
  expect(await labelPane(refused.exec, makeTask(), pane)).toBe("couldn't label the pane: no block");
});

describe("start", () => {
  let box: Sandbox;
  let ledger: string;
  const environment: Environment = { home: "/home/u", projects: "/home/u/src" };
  const project: Project = { name: "Work", repos: [{ ref: "acme/api", slug: "acme/api", path: "/co/api" }], sources: [] };

  beforeEach(() => {
    box = sandbox("rex-work-start");
    ledger = box.path("links.json");
  });

  afterEach(() => box.remove());

  function worktreeExec(extra: (argv: readonly string[]) => Result | undefined) {
    return fakeExec((argv) => extra(argv) ?? ok(wtList([["main", "/co/api"], ["eng-123-refactor-auth", "/wt/eng-123"]])));
  }

  test("a new agent needs a pane to open beside, and touches nothing without one", async () => {
    const { exec, calls } = worktreeExec(() => undefined);
    const context = { projects: [project], panes: [] };
    await expect(start(exec, context, makeTask(), { background: false, environment, ledger })).rejects.toThrow("a new agent opens beside a pane");
    await expect(start(exec, context, makeTask(), { background: false, beside: "block:x", environment, ledger })).rejects.toThrow("no Rex pane block:x");
    expect(calls).toEqual([]);
  });

  test("an interactive agent opens beside the pane and is linked by its session id", async () => {
    const pane = makePane({ session: "session:w", block: "block:b" });
    const { exec, calls } = worktreeExec((argv) => (argv[1] === "split" ? ok("{}") : undefined));
    const started = await start(exec, { projects: [project], panes: [pane] }, makeTask(), { background: false, beside: "block:b", environment, ledger });
    expect(started.dir).toBe("/wt/eng-123");
    const split = calls.find((argv) => argv[1] === "split") ?? [];
    expect(split[split.indexOf("--session-id") + 1]).toBe(started.agent);
    expect(await readLedger(ledger)).toEqual({ [`claude:${started.agent}`]: makeTask().url });
  });

  test("a background agent is linked by the id claude --bg prints, and every other link stays", async () => {
    await Bun.write(ledger, JSON.stringify({ "claude:other": "https://x/1" }));
    const { exec } = worktreeExec((argv) => (argv[0] === "/bin/sh" ? ok("backgrounded · 7f3a2c1d · eng-123\n") : undefined));
    const started = await start(exec, { projects: [project], panes: [] }, makeTask(), { background: true, environment, ledger });
    expect(started).toEqual({ task: makeTask().url, agent: "7f3a2c1d", dir: "/wt/eng-123" });
    expect(await readLedger(ledger)).toEqual({ "claude:other": "https://x/1", "claude:7f3a2c1d": makeTask().url });
  });

  test("a split that fails records no link", async () => {
    const pane = makePane({ block: "block:b" });
    const { exec } = worktreeExec((argv) => (argv[1] === "split" ? { code: 1, stdout: "", stderr: "no client" } : undefined));
    await expect(start(exec, { projects: [project], panes: [pane] }, makeTask(), { background: false, beside: "block:b", environment, ledger })).rejects.toThrow("no client");
    expect(await readLedger(ledger)).toEqual({});
  });
});
