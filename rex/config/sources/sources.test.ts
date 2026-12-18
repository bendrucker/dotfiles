import { expect, test } from "bun:test";
import type { Exec } from "#rex-project/exec";
import type { Json } from "#json";
import type { z } from "zod";
import { Config as GithubConfig, items as githubItems } from "./github";
import { Config as GitlabConfig, items as gitlabItems } from "./gitlab";
import { Config as LinearConfig, items as linearItems } from "./linear";
import type { ToolClient } from "#rex-project/mcp-stdio";
import type { SourceItem } from "#rex-project/source-plugin";
import { Config as ThingsConfig, listThings } from "./things";

// An exec that answers each command by its first words and records what it ran.
function fakeExec(answers: Record<string, Json>): { exec: Exec; ran: string[][] } {
  const ran: string[][] = [];
  const exec: Exec = async (argv) => {
    ran.push([...argv]);
    const key = Object.keys(answers).find((prefix) => argv.join(" ").startsWith(prefix));
    if (key === undefined) {
      return { code: 1, stdout: "", stderr: `unexpected ${argv.join(" ")}` };
    }
    return { code: 0, stdout: JSON.stringify(answers[key]), stderr: "" };
  };
  return { exec, ran };
}

const mr = (iid: number, branch: string) => ({
  title: `MR ${iid}`,
  web_url: `https://gitlab.com/group/api/-/merge_requests/${iid}`,
  state: "opened",
  references: { full: `group/api!${iid}` },
  source_branch: branch,
});

test("a GitLab mine source lists authored and reviewing MRs once each, with repo and branch", async () => {
  const { exec, ran } = fakeExec({
    "glab api --hostname git.example.com user": { username: "ben" },
    "glab api --hostname git.example.com merge_requests?scope=created_by_me": [mr(1, "one"), mr(2, "two")],
    "glab api --hostname git.example.com merge_requests?scope=all": [mr(2, "two"), mr(3, "three")],
  });
  const data = await gitlabItems(exec, GitlabConfig.parse({ type: "mine", hostname: "git.example.com" }));
  expect(data.map((item) => [item.id, item.repo, item.branch])).toEqual([
    ["group/api!1", "group/api", "one"],
    ["group/api!2", "group/api", "two"],
    ["group/api!3", "group/api", "three"],
  ]);
  expect(ran.at(-1)?.at(-1)).toContain("reviewer_username=ben");
});

const issue = { identifier: "ENG-1", title: "Do it", url: "https://linear.app/a/issue/ENG-1", state: { name: "Todo" } };
const issueItem: SourceItem = { kind: "issue", id: "ENG-1", title: "Do it", url: issue.url, state: "Todo" };
const project = { slugId: "9f2c1a", name: "Billing", url: "https://linear.app/a/project/billing-9f2c1a", status: { name: "In Progress" }, lead: { displayName: "Ben" } };

test.each<{ type: string; data: Json; found: SourceItem[] }>([
  { type: "mine", data: { viewer: { assignedIssues: { nodes: [issue] } } }, found: [issueItem] },
  { type: "created", data: { viewer: { createdIssues: { nodes: [issue] } } }, found: [issueItem] },
  {
    type: "projects",
    data: { projects: { nodes: [project] } },
    found: [{ kind: "project", id: "9f2c1a", ref: "", title: "Billing", url: project.url, state: "In Progress", assignee: "Ben" }],
  },
])("a Linear $type source asks about the viewer without variables", async ({ type, data, found }) => {
  const { exec, ran } = fakeExec({ "linear api": { data } });
  expect(await linearItems(exec, LinearConfig.parse({ type }))).toEqual(found);
  expect(ran[0]).not.toContain("--variables-json");
});

test("a GitHub search keeps a pull request's head branch, keys your own repos without the owner, and skips nodes it can't read", async () => {
  const pr = {
    __typename: "PullRequest",
    number: 4,
    title: "Fix",
    url: "https://github.com/o/r/pull/4",
    state: "OPEN",
    repository: { nameWithOwner: "o/r" },
    assignees: { nodes: [{ login: "ben" }] },
    headRefName: "fix-it",
  };
  const own = { ...pr, number: 5, url: "https://github.com/ben/r/pull/5", repository: { nameWithOwner: "ben/r" } };
  const { exec } = fakeExec({ "gh api graphql": { data: { viewer: { login: "ben" }, search: { nodes: [pr, own, { __typename: "Discussion" }] } } } });
  const data = await githubItems(exec, GithubConfig.parse({ type: "search", id: "is:open author:@me" }));
  expect(data).toEqual([
    { kind: "pr", id: "o/r#4", title: "Fix", url: pr.url, state: "open", assignee: "ben", repo: "o/r", branch: "fix-it" },
    { kind: "pr", id: "ben/r#5", ref: "r#5", title: "Fix", url: own.url, state: "open", assignee: "ben", repo: "ben/r", branch: "fix-it" },
  ]);
});

test.each<{ name: string; config: z.ZodType; table: Record<string, Json> }>([
  { name: "GitHub mine", config: GithubConfig, table: { type: "mine" } },
  { name: "GitLab project without an id", config: GitlabConfig, table: { type: "project" } },
  { name: "Linear team without an id", config: LinearConfig, table: { type: "team" } },
  { name: "a Things list that isn't built in", config: ThingsConfig, table: { type: "list", id: "logbook" } },
  { name: "Linear with a compound type", config: LinearConfig, table: { type: "linear-project", id: "X" } },
])("$name is refused", ({ config, table }) => {
  expect(() => config.parse(table)).toThrow();
});

const todo = (id: string, attributes: Record<string, Json> = {}) => ({ id, type: "to-do", attributes: { title: `To-do ${id}`, ...attributes } });

const LISTS: Json[] = [
  { id: "AR", type: "area", attributes: { title: "🖥\uFE0F Work" } },
  { id: "PR", type: "project", attributes: { title: "Launch", "area-id": "AR" } },
  { id: "LONE", type: "project", attributes: { title: "Loose ends" } },
];

// A Things client: area and project lookups get LISTS, and other calls get pages keyed by cursor.
function thingsClient(pages: Record<string, Json>, calls: Json[] = []): ToolClient {
  return {
    callTool: async (name, args) => {
      if (JSON.stringify(args.types) === JSON.stringify(["area", "project"])) {
        return { structuredContent: { items: LISTS } };
      }
      calls.push({ name, args });
      const cursor = typeof args.cursor === "string" ? args.cursor : "";
      return { structuredContent: pages[cursor] ?? { items: [] } };
    },
    close: () => undefined,
  };
}

test("Things to-dos follow the cursor, keep only to-dos, and are keyed by their area without its emoji", async () => {
  const calls: Json[] = [];
  const client = thingsClient(
    {
      "": { items: [todo("A", { when: "today", "list-id": "AR" }), { id: "H", type: "heading", attributes: { title: "Later" } }], nextCursor: "p2" },
      p2: { items: [todo("B", { "list-id": "PR" }), todo("C", { "list-id": "LONE" }), todo("D")] },
    },
    calls,
  );
  const found = await listThings(client, ThingsConfig.parse({ type: "tag", id: "claude-code" }));
  expect(found.map((item) => [item.id, item.ref, item.state])).toEqual([
    ["A", "Work", "today"],
    ["B", "Work", undefined],
    ["C", "", undefined],
    ["D", "", undefined],
  ]);
  expect(found[0]).toEqual({ kind: "task", id: "A", ref: "Work", title: "To-do A", url: "things:///show?id=A", state: "today" });
  expect(calls).toEqual([
    { name: "FindItems", args: { tags: ["claude-code"], types: ["to-do"] } },
    { name: "FindItems", args: { tags: ["claude-code"], types: ["to-do"], cursor: "p2" } },
  ]);
});

test("a failed area lookup leaves Things to-dos unlabelled", async () => {
  const client = thingsClient({ "": { items: [todo("A", { "list-id": "AR" })] } });
  const failing: ToolClient = {
    ...client,
    callTool: async (name, args) => {
      if (JSON.stringify(args.types) === JSON.stringify(["area", "project"])) {
        throw new Error("unsupported types");
      }
      return client.callTool(name, args);
    },
  };
  const found = await listThings(failing, ThingsConfig.parse({ type: "tag", id: "claude-code" }));
  expect(found.map((item) => [item.id, item.ref])).toEqual([["A", ""]]);
});

test.each<{ name: string; table: Record<string, Json>; call: Json }>([
  { name: "a built-in list", table: { type: "list", id: "today" }, call: { name: "GetListContents", args: { list: "today" } } },
  { name: "a project", table: { type: "project", id: "P1" }, call: { name: "GetListContents", args: { list: { type: "project", id: "P1" } } } },
])("a Things $name source calls $call.name", async ({ table, call }) => {
  const calls: Json[] = [];
  await listThings(thingsClient({}, calls), ThingsConfig.parse(table));
  expect(calls).toEqual([call]);
});
