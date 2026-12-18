import { expect, test } from "bun:test";
import { makeAgent, makePane } from "#rex-claude/fixtures";
import type { Agent } from "#rex-claude/sessions";
import { board, findTask, linkOf, pickItems } from "./board";
import type { Checkout, Ledger, Link, Task } from "./board";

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

const mr = makeTask({
  kind: "mr",
  id: "group/api!7",
  title: "Rotate keys",
  url: "https://gitlab.com/group/api/-/merge_requests/7",
  provider: "gitlab",
  repo: "group/api",
  branch: "rotate-keys",
});

test.each<{ name: string; task: Task; checkout: Checkout; ledger: Ledger; link: Link | undefined }>([
  { name: "a ledger entry for the session", task: makeTask(), checkout: {}, ledger: { "claude:cf37276a-0794-4a4e-b841-b970e2645a07": makeTask().url }, link: "ledger" },
  { name: "a dispatch keyed by the background id", task: makeTask(), checkout: {}, ledger: { "claude:cf37276a": makeTask().url }, link: "ledger" },
  { name: "a claim over an older dispatch", task: makeTask(), checkout: {}, ledger: { "claude:cf37276a": makeTask().url, "claude:cf37276a-0794-4a4e-b841-b970e2645a07": mr.url }, link: undefined },
  { name: "the MR head branch in its repo", task: mr, checkout: { slug: "group/api", branch: "rotate-keys" }, ledger: {}, link: "branch" },
  { name: "the head branch in another repo", task: mr, checkout: { slug: "group/web", branch: "rotate-keys" }, ledger: {}, link: undefined },
  { name: "the Linear key in the branch", task: makeTask(), checkout: { branch: "ben/eng-123-refactor-auth" }, ledger: {}, link: "key" },
  { name: "a longer key sharing the prefix", task: makeTask(), checkout: { branch: "ben/eng-1234-other" }, ledger: {}, link: undefined },
  { name: "a key-like branch on a GitHub task", task: makeTask({ provider: "github" }), checkout: { branch: "eng-123" }, ledger: {}, link: undefined },
  { name: "a default branch", task: { ...mr, branch: "main" }, checkout: { slug: "group/api", branch: "main" }, ledger: {}, link: undefined },
])("$name links as $link", ({ task, checkout, ledger, link }) => {
  expect(linkOf(task, makeAgent(), checkout, ledger)).toBe(link);
});

test("board places each agent, sorts tasks whose agents wait on you first, and drops duplicate URLs", () => {
  const waiting = makeAgent({ id: "aaaa", sessionId: "aaaa-1", name: "keys", state: "blocked", status: "waiting", waitingFor: "permission", kind: "interactive", pid: 7 });
  const background = makeAgent({ name: "auth" });
  const checkouts = new Map<Agent, Checkout>([
    [waiting, { slug: "group/api", branch: "rotate-keys" }],
    [background, { branch: "eng-123-auth" }],
  ]);
  const idle = makeTask({ id: "ENG-9", title: "Idle", url: "https://linear.app/acme/issue/ENG-9" });
  const rows = board([idle, makeTask(), mr, mr], [waiting, background], checkouts, [makePane({ pid: 7, tab: "api" })], {});
  expect(rows).toMatchSnapshot();
});

test.each<{ query: string; id: string | undefined }>([
  { query: "eng-123", id: "ENG-123" },
  { query: "https://gitlab.com/group/api/-/merge_requests/7", id: "group/api!7" },
  { query: "ENG-12", id: undefined },
])("findTask $query", ({ query, id }) => {
  expect(findTask([makeTask(), mr], query)?.id).toBe(id);
});

test("pickItems name the project and state only when they vary", () => {
  const rows = board([makeTask({ state: "Todo" }), { ...mr, project: "Other", state: "opened" }], [], new Map(), [], {});
  expect(pickItems(rows).map((item) => item.subtitle)).toEqual(["ENG-123 · Work · Todo", "group/api!7 · Other · opened"]);
});

test("pickItems describe the task and where its agent is", () => {
  const rows = board([makeTask(), mr], [], new Map(), [], {});
  const agent = makeAgent({ name: "auth" });
  const linked = board([makeTask(), mr], [agent], new Map([[agent, { branch: "eng-123" }]]), [], {});
  expect({ unlinked: pickItems(rows), linked: pickItems(linked) }).toMatchSnapshot();
});

test("pickItems give Go the agent Rex can bring up, not one outside Rex", () => {
  const outside = makeAgent({ id: "out", name: "outside", kind: "interactive", pid: 9 });
  const background = makeAgent({ id: "bg", name: "auth" });
  const checkouts = new Map<Agent, Checkout>([
    [outside, { branch: "eng-123" }],
    [background, { branch: "eng-123" }],
  ]);
  const only = board([makeTask()], [outside], checkouts, [], {});
  const both = board([makeTask()], [outside, background], checkouts, [], {});
  expect(pickItems(only)[0]?.agent).toBeUndefined();
  expect(pickItems(both)[0]?.agent).toBe("bg");
});

test("board merges a task several sources list, keeping each view once", () => {
  const rows = board([makeTask({ views: ["Assigned", "Work"] }), mr, makeTask({ views: ["Created", "Work"], source: "created" }), makeTask({ views: ["Assigned"] })], [], new Map(), [], {});
  expect(rows.map((row) => ({ id: row.id, source: row.source, views: row.views }))).toEqual([
    { id: "ENG-123", source: "mine", views: ["Assigned", "Work", "Created"] },
    { id: "group/api!7", source: "mine", views: undefined },
  ]);
});
