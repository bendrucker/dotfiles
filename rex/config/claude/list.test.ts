import { expect, test } from "bun:test";
import { makeAgent, makePane } from "#rex-claude/fixtures";
import { compact } from "./list";

test("compact keeps each session's status and the pane showing it, dropping what's empty", () => {
  const agents = [
    makeAgent({ name: "asking", state: "blocked", status: "waiting", waitingFor: "permission prompt", pid: 9 }),
    makeAgent({ id: undefined, name: undefined, cwd: "/elsewhere", state: "done", status: "idle" }),
  ];
  expect(compact(agents, [makePane({ pid: 9, tab: "Fix Thing" })], "/home/u")).toMatchInlineSnapshot(`
    {
      "sessions": [
        {
          "block": "block:a",
          "cwd": "~/src/repo",
          "detail": "needs input: permission prompt",
          "id": "cf37276a",
          "kind": "background",
          "name": "asking",
          "session": "Work",
          "status": "waiting",
          "tab": "Fix Thing",
          "window": "window:a",
        },
        {
          "cwd": "/elsewhere",
          "id": "cf37276a-0794-4a4e-b841-b970e2645a07",
          "kind": "background",
          "status": "done",
        },
      ],
    }
  `);
});
