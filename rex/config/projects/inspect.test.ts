import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { must, run, sandbox } from "#harness";
import type { Sandbox } from "#harness";
import type { JsonObject } from "#json";

const script = join(import.meta.dir, "projects");

let box: Sandbox;
let root: string;

const RECORDS = [
  "[[session]]",
  'name = "Work"',
  'path = "~/notes"',
  'description = "Generic fixture"',
  'repos = ["acme/api", "~/src/group/infra"]',
  "",
  "[[session.source]]",
  'provider = "linear"',
  'type = "issue"',
  'id = "ENG-1"',
  'workspace = "acme"',
  "",
  "[[session.source]]",
  'provider = "github"',
  'type = "search"',
  'id = "org:acme is:open"',
  'name = "Acme"',
  "",
  "[[session.source]]",
  'provider = "gitlab"',
  'type = "project"',
  'id = "group/infra"',
  "",
  "[[session]]",
  'name = "Other"',
  "",
  "[[session]]",
  'name = "Broken"',
  "order = 1.5",
  "",
].join("\n");

const FIXTURES: JsonObject = {
  "rex-ls": { sessions: [{ session_id: "session:w", label: "Work" }, { session_id: "session:x", label: "Elsewhere" }] },
  "rex-windows": { windows: [{ window_id: "window:w1", label: "Api Fix" }] },
  "rex-view": { windows: [{ window_id: "window:w1", layers: [{ blocks: [{ block_id: "block:w1" }] }] }] },
  "rex-process": { foreground: { pid: 4242, cwd: "/elsewhere" } },
  "gh-prs": [
    { number: 7, title: "Fix the thing", url: "https://github.com/acme/api/pull/7", headRefName: "fix-thing", author: { login: "octo" }, isDraft: true },
  ],
  "gh-search": {
    data: {
      viewer: { login: "octo" },
      search: {
        nodes: [
          { __typename: "Issue", number: 3, title: "Broken build", url: "https://github.com/acme/web/issues/3", state: "OPEN", repository: { nameWithOwner: "acme/web" }, assignees: { nodes: [{ login: "octo" }] } },
          { __typename: "PullRequest", number: 9, title: "Add cache", url: "https://github.com/acme/web/pull/9", state: "OPEN", repository: { nameWithOwner: "acme/web" }, assignees: { nodes: [] }, headRefName: "add-cache" },
        ],
      },
    },
  },
  "glab-mrs": [
    { iid: 4, title: "Bump modules", web_url: "https://gitlab.com/group/infra/-/merge_requests/4", source_branch: "bump", state: "opened", author: { username: "bot" }, draft: false, references: { full: "group/infra!4" }, assignees: [] },
  ],
  "glab-issues": [
    { iid: 2, title: "Rotate keys", web_url: "https://gitlab.com/group/infra/-/issues/2", state: "opened", references: { full: "group/infra#2" }, assignees: [{ username: "ops" }] },
  ],
  linear: {
    data: {
      issue: {
        identifier: "ENG-1",
        title: "Parent",
        url: "https://linear.app/acme/issue/ENG-1",
        state: { name: "In Progress" },
        assignee: { displayName: "Sam" },
        children: { nodes: [{ identifier: "ENG-2", title: "Child", url: "https://linear.app/acme/issue/ENG-2", state: { name: "Todo" }, assignee: null }] },
      },
    },
  },
};

// One write per call, so stubs the command runs in parallel never interleave their lines.
function recordingStub(target: Sandbox, name: string, body: string): void {
  target.stub(name, `printf '%s\\n' "${"$"}{0##*/} $*" >> '${target.path("calls.log")}'\n${body}`);
}

function recorded(target: Sandbox): string[] {
  return target.read("calls.log").split("\n").filter((line) => line !== "");
}

function fixture(name: string): string {
  return `cat '${box.path("fixtures", `${name}.json`)}'`;
}

function gitRepo(dir: string, origin: string): string {
  const path = box.mkdir(...dir.split("/"));
  must(["git", "init", "-q", path]);
  must(["git", "-C", path, "remote", "add", "origin", origin]);
  return realpathSync(path);
}

function stubAll(except: string[] = []): void {
  const stubs: Record<string, string> = {
    rex: [
      'case "$1" in',
      `  ls) ${fixture("rex-ls")} ;;`,
      `  window) ${fixture("rex-windows")} ;;`,
      `  api) ${fixture("rex-view")} ;;`,
      `  block) ${fixture("rex-process")} ;;`,
      "esac",
    ].join("\n"),
    wt: String.raw`printf '{"items":[{"branch":"main","worktree":{"path":"%s","main":true}},{"branch":"gone"}]}' "$2"`,
    gh: `if [ "$1" = pr ]; then ${fixture("gh-prs")}; else ${fixture("gh-search")}; fi`,
    glab: `if [ "$1" = mr ]; then ${fixture("glab-mrs")}; else ${fixture("glab-issues")}; fi`,
    linear: fixture("linear"),
    claude: fixture("claude-agents"),
  };
  for (const [name, body] of Object.entries(stubs)) {
    if (!except.includes(name)) {
      recordingStub(box, name, body);
    }
  }
}

beforeEach(() => {
  box = sandbox("projects-inspect");
  root = realpathSync(box.dir);
  box.mkdir("home", "notes");
  const api = gitRepo("home/src/acme/api", "git@github.com:acme/api.git");
  gitRepo("home/src/group/infra", "https://gitlab.com/group/infra.git");
  box.write("home/.config/rex/sessions.toml", RECORDS);
  for (const [name, value] of Object.entries(FIXTURES)) {
    box.write(`fixtures/${name}.json`, JSON.stringify(value));
  }
  box.write(
    "fixtures/claude-agents.json",
    JSON.stringify([
      { id: "aaaa1111", name: "in-repo", cwd: join(api, "lib"), kind: "background", state: "working" },
      { sessionId: "bbbb2222", name: "in-pane", pid: 4242, cwd: "/elsewhere", kind: "interactive", status: "idle" },
      { id: "cccc3333", name: "unrelated", cwd: "/", kind: "background", state: "done" },
    ]),
  );
});

afterEach(() => box.remove());

const BROKEN = 'session "Broken": order: Invalid input: expected int, received number';

function projects(args: string[]) {
  const started = Date.now();
  const result = run([process.execPath, script, ...args], {
    onlyPath: [box.bin, "/usr/bin", "/bin"],
    env: { HOME: join(root, "home"), PROJECTS: join(root, "home", "src") },
  });
  return { ...result, ms: Date.now() - started, json: () => JSON.parse(result.stdout.replaceAll(root, "<box>")) };
}

describe("index", () => {
  test("joins each project to its live Rex session and names the bad record", () => {
    stubAll();
    const result = projects(["index"]);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('warning: session "Broken": order:');
    expect(result.json()).toMatchSnapshot();
  });

  test("reports a missing rex and still lists projects", () => {
    stubAll(["rex"]);
    const result = projects(["index"]);
    expect(result.status).toBe(0);
    const out = result.json();
    expect(out.projects.map((p: { name: string; tabs?: number }) => [p.name, p.tabs])).toEqual([["Work", undefined], ["Other", undefined]]);
    expect(out.errors).toContain("rex: rex is not installed");
  });
});

describe("show", () => {
  test("returns every section", () => {
    stubAll();
    const result = projects(["show", "Work"]);
    expect(result.status).toBe(0);
    expect(result.json()).toMatchSnapshot();
  });

  test("passes each source's container to its CLI", () => {
    stubAll();
    projects(["show", "Work", "--sections", "sources,requests"]);
    const calls = recorded(box).toSorted();
    expect(calls.map((call) => call.replaceAll(/query\(.*\} \}/g, "<graphql>"))).toMatchSnapshot();
  });

  test("fetches only the sections asked for", () => {
    stubAll();
    const result = projects(["show", "Work", "--sections", "worktrees"]);
    expect(Object.keys(result.json()).filter((k) => ["session", "worktrees", "requests", "sources", "agents"].includes(k))).toEqual(["worktrees"]);
    expect(new Set(recorded(box).map((call) => call.split(" ")[0]))).toEqual(new Set(["wt"]));
  });

  test("a slow call becomes that section's error and the rest still answer", () => {
    stubAll(["gh"]);
    recordingStub(box, "gh", "exec sleep 10");
    const result = projects(["show", "Work", "--sections", "requests,sources,worktrees", "--timeout", "1500"]);
    expect(result.status).toBe(0);
    expect(result.ms).toBeLessThan(6000);
    const out = result.json();
    expect(out.errors).toEqual([
      BROKEN,
      "requests: acme/api: gh pr list timed out after 1500ms",
      "sources: Acme: gh api graphql timed out after 1250ms",
    ]);
    expect(out.requests.map((r: { url: string }) => r.url)).toEqual(["https://gitlab.com/group/infra/-/merge_requests/4"]);
    expect(out.sources.map((i: { id: string }) => i.id)).toEqual(["ENG-1", "ENG-2", "group/infra!4", "group/infra#2"]);
    expect(out.worktrees).toHaveLength(2);
  });

  test("missing rex, glab, and linear become section errors", () => {
    stubAll(["rex", "glab", "linear"]);
    const result = projects(["show", "Work"]);
    expect(result.status).toBe(0);
    const out = result.json();
    expect(out.errors).toMatchSnapshot();
    expect(out.agents.map((a: { name: string }) => a.name)).toEqual(["in-repo"]);
  });

  test("a Linear error is reported with its message", () => {
    stubAll(["linear"]);
    recordingStub(box, "linear", String.raw`printf '{"errors":[{"message":"Entity not found: Issue"}],"data":null}'; exit 3`);
    const out = projects(["show", "Work", "--sections", "sources"]).json();
    expect(out.errors).toEqual([BROKEN, "sources: linear:issue:ENG-1: Entity not found: Issue"]);
  });

  test.each<{ name: string; project: string; stderr: string }>([
    { name: "an unknown project", project: "Nope", stderr: "no project named Nope\n" },
    { name: "an invalid record", project: "Broken", stderr: 'session "Broken": order:' },
  ])("$name exits 1", ({ project, stderr }) => {
    stubAll();
    const result = projects(["show", project]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(stderr);
  });

  test("rejects an unknown section", () => {
    const result = projects(["show", "Work", "--sections", "repos"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("unknown section repos");
  });
});

describe("table", () => {
  test("prints every section at the given width", () => {
    stubAll();
    const result = projects(["table", "Work", "--width", "72"]);
    expect(result.status).toBe(0);
    expect(result.stdout.replaceAll(root, "<box>")).toMatchSnapshot();
    expect(Math.max(...result.stdout.split("\n").map((line) => Bun.stringWidth(line)))).toBeLessThanOrEqual(72);
  });

  test("an unknown project prints why on stdout, for the pane", () => {
    stubAll();
    const result = projects(["table", "Nope", "--width", "72"]);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("Nope has no project record: no project named Nope\n");
  });

  test("rejects a width that isn't a positive integer", () => {
    expect(projects(["table", "Work", "--width", "wide"]).status).toBe(2);
  });
});

describe("which", () => {
  test.each<{ name: string; dir: () => string; project: string | undefined; match: string }>([
    { name: "a directory in a repo checkout", dir: () => box.mkdir("home", "src", "acme", "api", "lib"), project: "Work", match: "repo" },
    { name: "a repo named by path", dir: () => box.path("home", "src", "group", "infra"), project: "Work", match: "repo" },
    { name: "another clone with the same origin", dir: () => gitRepo("clones/api", "https://github.com/acme/api.git"), project: "Work", match: "repo" },
    { name: "a directory under the project path", dir: () => box.mkdir("home", "notes", "today"), project: "Work", match: "path" },
    { name: "an unowned directory", dir: () => box.mkdir("loose"), project: undefined, match: "none" },
  ])("$name", ({ dir, project, match }) => {
    stubAll();
    const result = projects(["which", dir()]);
    expect(result.status).toBe(0);
    const out = result.json();
    expect(out.project).toBe(project);
    expect(out.match).toBe(match);
  });
});
