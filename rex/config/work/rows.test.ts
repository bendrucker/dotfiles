import { expect, test } from "bun:test";
import { makeAgent, makePane } from "#rex-claude/fixtures";
import type { Agent } from "#rex-claude/sessions";
import { board } from "./board";
import type { Checkout, Task } from "./board";
import { boardRows } from "./rows";

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    source: "mine",
    kind: "issue",
    id: "ENG-123",
    title: "Refactor auth",
    url: "https://linear.app/acme/issue/ENG-123",
    project: "Work",
    provider: "linear",
    ...overrides,
  };
}

test("board rows carry the key, icon, first agent, and the agent Go brings up", () => {
  const waiting = makeAgent({ id: "aaaa", sessionId: "aaaa-1", name: "keys", state: "blocked", status: "waiting", waitingFor: "permission", kind: "interactive", pid: 7 });
  const mr = makeTask({ kind: "mr", id: "group/api!7", title: "Rotate keys", url: "https://gitlab.com/group/api/-/merge_requests/7", provider: "gitlab", repo: "group/api", branch: "rotate-keys", views: ["Reviews"] });
  const todo = makeTask({ kind: "task", id: "T-1", ref: "Home", title: "Charge mouse", url: "things:///show?id=T-1", provider: "things", icon: "★" });
  const checkouts = new Map<Agent, Checkout>([[waiting, { slug: "group/api", branch: "rotate-keys" }]]);
  const rows = board([mr, todo], [waiting], checkouts, [makePane({ pid: 7, tab: "Api" })], {});
  expect(boardRows(rows, "plain")).toMatchInlineSnapshot(`
    [
      {
        "agent": "needs input: permission",
        "go": "aaaa",
        "icon": "GL",
        "key": "group/api!7",
        "status": "waiting",
        "title": "Rotate keys",
        "url": "https://gitlab.com/group/api/-/merge_requests/7",
        "views": [
          "Reviews",
        ],
        "where": "Work › Api",
      },
      {
        "icon": "★",
        "key": "Home",
        "status": "none",
        "title": "Charge mouse",
        "url": "things:///show?id=T-1",
      },
    ]
  `);
});
