import { expect, test } from "bun:test";
import type { Exec } from "#rex-project/exec";
import type { Json } from "#json";
import type { z } from "zod";
import { Config as GithubConfig, items as githubItems } from "./github";
import { Config as GitlabConfig, items as gitlabItems } from "./gitlab";
import { Config as LinearConfig, items as linearItems } from "./linear";
import { THINGSCLI, Config as ThingsConfig, items as thingsItems } from "./things";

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

test("a Linear mine source asks for the viewer's assigned issues without variables", async () => {
  const issue = { identifier: "ENG-1", title: "Do it", url: "https://linear.app/a/issue/ENG-1", state: { name: "Todo" } };
  const { exec, ran } = fakeExec({ "linear api": { data: { viewer: { assignedIssues: { nodes: [issue] } } } } });
  const data = await linearItems(exec, LinearConfig.parse({ type: "mine" }));
  expect(data).toEqual([{ kind: "issue", id: "ENG-1", title: "Do it", url: issue.url, state: "Todo" }]);
  expect(ran[0]).not.toContain("--variables-json");
});

test("a GitHub search keeps a pull request's head branch and skips nodes it can't read", async () => {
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
  const { exec } = fakeExec({ "gh api graphql": { data: { search: { nodes: [pr, { __typename: "Discussion" }] } } } });
  const data = await githubItems(exec, GithubConfig.parse({ type: "search", id: "is:open author:@me" }));
  expect(data).toEqual([
    { kind: "pr", id: "o/r#4", title: "Fix", url: pr.url, state: "open", assignee: "ben", repo: "o/r", branch: "fix-it" },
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

const todo = (id: string, when?: string) => ({ id, type: "to-do", attributes: { title: `To-do ${id}`, ...(when === undefined ? null : { when }) } });

// Answers a thingscli run's tools/call from pages keyed by cursor, after checking the handshake came first.
function thingsExec(pages: Record<string, { items: Json[]; nextCursor?: string }>, calls: Json[] = []): Exec {
  return async (argv, input) => {
    const lines = (input ?? "").trim().split("\n").map((line) => JSON.parse(line));
    expect(argv).toEqual([THINGSCLI, "mcp"]);
    expect(lines.map((line) => line.method)).toEqual(["initialize", "notifications/initialized", "tools/call"]);
    const { params } = lines[2];
    calls.push(params);
    const reply = { jsonrpc: "2.0", id: 2, result: { structuredContent: pages[params.arguments.cursor ?? ""], content: [] } };
    return { code: 0, stdout: `${JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} })}\n${JSON.stringify(reply)}\n`, stderr: "" };
  };
}

test("a Things list follows its cursor across pages and keeps only to-dos", async () => {
  const calls: Json[] = [];
  const exec = thingsExec(
    { "": { items: [todo("A", "today"), { id: "H", type: "heading", attributes: { title: "Later" } }], nextCursor: "p2" }, p2: { items: [todo("B", "evening")] } },
    calls,
  );
  expect(await thingsItems(exec, ThingsConfig.parse({ type: "list", id: "today" }))).toEqual([
    { kind: "task", id: "A", title: "To-do A", url: "things:///show?id=A", state: "today" },
    { kind: "task", id: "B", title: "To-do B", url: "things:///show?id=B", state: "evening" },
  ]);
  expect(calls).toEqual([
    { name: "GetListContents", arguments: { list: "today" } },
    { name: "GetListContents", arguments: { list: "today", cursor: "p2" } },
  ]);
});

test.each<{ name: string; table: Record<string, Json>; call: Json }>([
  { name: "a project", table: { type: "project", id: "P1" }, call: { name: "GetListContents", arguments: { list: { type: "project", id: "P1" } } } },
  { name: "a tag", table: { type: "tag", id: "Rex" }, call: { name: "FindItems", arguments: { tags: ["Rex"], types: ["to-do"] } } },
])("a Things $name source calls $call.name", async ({ table, call }) => {
  const calls: Json[] = [];
  await thingsItems(thingsExec({ "": { items: [] } }, calls), ThingsConfig.parse(table));
  expect(calls).toEqual([call]);
});

test.each<{ name: string; stdout: string; message: string }>([
  { name: "a tool error", stdout: '{"jsonrpc":"2.0","id":2,"error":{"code":-32602,"message":"Unknown list"}}\n', message: "thingscli: Unknown list" },
  { name: "no reply", stdout: "", message: "thingscli mcp exited 134: Things is not running" },
])("a Things $name is reported", async ({ stdout, message }) => {
  const exec: Exec = async () => ({ code: stdout === "" ? 134 : 0, stdout, stderr: "Things is not running\n" });
  await expect(thingsItems(exec, ThingsConfig.parse({ type: "list", id: "today" }))).rejects.toThrow(message);
});
