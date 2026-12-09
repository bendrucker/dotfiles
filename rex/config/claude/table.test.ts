import { expect, test } from "bun:test";
import { table } from "./table";

test("table groups sessions by status, waiting first, and names where each runs", () => {
  const out = table(
    [
      { id: "a1", name: "busy-one", status: "working", cwd: "~/src/repo", kind: "background" },
      { id: "b2", name: "asking", status: "waiting", detail: "needs input: permission prompt", cwd: "~/src/dotfiles", kind: "interactive", session: "Dotfiles", tab: "Rex Plugin", window: "window:w", block: "block:b" },
      { id: "c3", status: "done", cwd: "/a/very/long/directory/path/that/will/not/fit/in/the/pane", kind: "background" },
    ],
    80,
  );
  expect(out).toMatchInlineSnapshot(`
    "Waiting (1)
      asking  needs input: permission prompt  Dotfiles › Rex Plugin  ~/src/dotfiles

    Working (1)
      busy-one  working  background  ~/src/repo

    Done (1)
      c3  done  background  /a/very/long/directory/path/that/will/not/fit/in/the/pa…
    "
  `);
});

test("table says so when there are no sessions, and lists errors last", () => {
  expect(table([], 80)).toBe("No Claude sessions\n");
  expect(table([], 80, ["Rex session Gone: timed out"])).toBe("No Claude sessions\nErrors (1)\n  Rex session Gone: timed out\n");
});
