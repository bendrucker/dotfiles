import { expect, test } from "bun:test";
import { makeAgent, makePane } from "#rex-claude/fixtures";
import type { Agent } from "#rex-claude/sessions";
import { board } from "./board";
import type { Checkout, Row, Task } from "./board";
import { fitKey, render, shownRows } from "./render";
import type { View } from "./render";
import { onKey } from "./tui";
import type { State } from "./tui";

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

function rows(): Row[] {
  const waiting = makeAgent({ id: "aaaa", sessionId: "aaaa-1", name: "keys", state: "blocked", status: "waiting", waitingFor: "permission", kind: "interactive", pid: 7 });
  const background = makeAgent({ name: "auth" });
  const mr = makeTask({ kind: "mr", id: "group/api!7", title: "Rotate the signing keys before the audit", url: "https://gitlab.com/group/api/-/merge_requests/7", provider: "gitlab", repo: "group/api", branch: "rotate-keys" });
  const checkouts = new Map<Agent, Checkout>([
    [waiting, { slug: "group/api", branch: "rotate-keys" }],
    [background, { branch: "eng-123-auth" }],
  ]);
  const idle = makeTask({ id: "ENG-9", title: "Write the runbook", url: "https://linear.app/acme/issue/ENG-9" });
  return board([idle, makeTask(), mr], [waiting, background], checkouts, [makePane({ pid: 7, tab: "Api" })], {});
}

// Each task under a view, the ENG-123 issue under two.
function viewRows(): Row[] {
  const views: Record<string, string[]> = { "ENG-9": ["Assigned"], "ENG-123": ["Assigned", "Created"], "group/api!7": ["Reviews"] };
  return rows().map((row) => ({ ...row, views: views[row.id] ?? [] }));
}

const TABS = ["Assigned", "Created", "Reviews"];

// oxlint-disable-next-line no-control-regex -- ESC is what the pattern is for.
const plain = (lines: string[]) => lines.map((line) => line.replaceAll(/\u001B\[[0-9;?]*[A-Za-z]|\u001B\]8;;[^\u001B]*\u001B\\/g, ""));

function makeView(overrides: Partial<View> = {}): View {
  return { rows: rows(), width: 90, height: 9, selected: 0, ...overrides };
}

test.each<{ name: string; view: Partial<View> }>([
  { name: "wide", view: {} },
  { name: "narrow drops the agent column", view: { width: 60 } },
  { name: "very narrow drops the key", view: { width: 40 } },
  { name: "filtered", view: { filter: "eng" } },
  { name: "typing a filter", view: { filter: "rot", filtering: true } },
  { name: "help", view: { help: true } },
  { name: "empty while loading", view: { rows: [], loading: true } },
  { name: "Nerd Font icons", view: { icons: "nerd" } },
  { name: "views as tabs after All", view: { rows: viewRows(), tabs: TABS } },
  { name: "a view's tab", view: { rows: viewRows(), tabs: TABS, tab: "Created" } },
  { name: "an error line", view: { errors: ["sources: Work: linear:mine: linear is not installed"] } },
  {
    name: "a Things to-do keyed by its area",
    view: { rows: [...rows(), { ...makeTask({ kind: "task", id: "49YfFcHwqnK1DjRaP6pg7A", ref: "Home", title: "Charge mouse", url: "things:///show?id=49YfFcHwqnK1DjRaP6pg7A", provider: "things" }) }] },
  },
])("render $name", ({ view }) => {
  const lines = render(makeView(view));
  expect(lines).toHaveLength(view.height ?? 9);
  expect(plain(lines)).toMatchSnapshot();
});

test("a narrow pane cuts the tab strip to the shown tab and the footer to fit", () => {
  for (const tab of [undefined, "Reviews"]) {
    const lines = plain(render(makeView({ rows: viewRows(), tabs: TABS, tab, width: 30 })));
    expect(lines.every((line) => Bun.stringWidth(line) <= 30)).toBe(true);
    expect(lines[0]).toContain(tab ?? "All");
    expect(lines[0]).not.toContain("Created");
  }
});

function manyRows(): Row[] {
  return Array.from({ length: 20 }, (_, i) => makeTask({ id: `ENG-${i}`, title: `Task ${i}`, url: `https://x/${i}` }));
}

test("render scrolls to keep the selected row visible", () => {
  const lines = plain(render(makeView({ rows: manyRows(), selected: 15 })));
  expect(lines.some((line) => line.includes("Task 15"))).toBe(true);
  expect(lines.some((line) => line.includes("Task 0 "))).toBe(false);
});

test("shownRows matches key, title, or project, case ignored", () => {
  expect(shownRows({ rows: rows(), filter: "ROTATE" }).map((row) => row.id)).toEqual(["group/api!7"]);
  expect(shownRows({ rows: rows(), filter: " " }).map((row) => row.id)).toHaveLength(3);
});

test("shownRows keeps a view's tasks, then filters them", () => {
  expect(shownRows({ rows: viewRows(), tab: "Assigned" }).map((row) => row.id)).toEqual(["ENG-123", "ENG-9"]);
  expect(shownRows({ rows: viewRows(), tab: "Assigned", filter: "runbook" }).map((row) => row.id)).toEqual(["ENG-9"]);
});

function makeState(overrides: Partial<State> = {}): State {
  return { rows: rows(), width: 90, height: 9, selected: 0, ...overrides };
}

test.each<{ name: string; keys: string[]; tab: string | undefined }>([
  { name: "tab moves to the first view", keys: ["\t"], tab: "Assigned" },
  { name: "tab wraps back to All", keys: ["\t", "\t", "\t", "\t"], tab: undefined },
  { name: "shift-tab from All goes to the last view", keys: ["\u001B[Z"], tab: "Reviews" },
  { name: "a digit picks a view, 1 being All", keys: ["3", "1"], tab: undefined },
  { name: "a digit past the views does nothing", keys: ["3", "9"], tab: "Created" },
])("onKey $name", ({ keys, tab }) => {
  let current = makeState({ rows: viewRows(), tabs: TABS, selected: 1 });
  for (const key of keys) {
    current = onKey(current, key).state;
  }
  expect({ tab: current.tab, selected: current.selected }).toEqual({ tab, selected: keys.length === 0 ? 1 : 0 });
});

test.each<{ name: string; state: Partial<State>; keys: string[]; selected: number; filter?: string; action?: string }>([
  { name: "down twice, clamped", state: {}, keys: ["j", "j", "j"], selected: 2 },
  { name: "up at the top", state: {}, keys: ["k"], selected: 0 },
  { name: "type a filter and accept it", state: {}, keys: ["/", "a", "u", "\r"], selected: 0, filter: "au" },
  { name: "escape clears a filter", state: { filter: "x" }, keys: ["\u001B"], selected: 0, filter: undefined },
  { name: "backspace in a filter", state: { filtering: true, filter: "ab" }, keys: ["\u007F"], selected: 0, filter: "a" },
  { name: "a click selects the clicked row", state: {}, keys: ["\u001B[<0;10;4M"], selected: 1 },
  { name: "a click below the rows does nothing", state: {}, keys: ["\u001B[<0;10;9M"], selected: 0 },
  // Nine lines leave five for rows, so selecting row 15 of 20 scrolls rows 11 to 15 into view.
  { name: "a click after scrolling selects the row drawn there", state: { rows: manyRows(), selected: 15 }, keys: ["\u001B[<0;10;4M"], selected: 12 },
  { name: "the wheel does not select", state: {}, keys: ["\u001B[<64;10;4M", "\u001B[<65;10;4M"], selected: 0 },
  { name: "a click on the help overlay does nothing", state: { help: true }, keys: ["\u001B[<0;10;4M"], selected: 0 },
  { name: "enter goes", state: {}, keys: ["\r"], selected: 0, action: "go" },
  { name: "q quits", state: {}, keys: ["q"], selected: 0, action: "quit" },
])("onKey $name", ({ state, keys, selected, filter, action }) => {
  let current = makeState(state);
  let last: string | undefined;
  for (const key of keys) {
    const result = onKey(current, key);
    current = result.state;
    last = result.action;
  }
  expect({ selected: current.selected, filter: current.filter, action: last }).toEqual({ selected, filter, action });
});

test("a wide character in a key keeps the title column aligned", () => {
  const todo = (ref: string, title: string) => makeTask({ kind: "task", id: title, ref, title, url: `things:///show?id=${title}`, provider: "things" });
  const lines = plain(render(makeView({ rows: [todo("🌀 Whirl", "Alpha"), todo("東京 Office", "Beta"), todo("", "Gamma")] })));
  const starts = ["Alpha", "Beta", "Gamma"].map((title) => {
    const line = lines.find((l) => l.includes(title)) ?? "";
    return Bun.stringWidth(line.slice(0, line.indexOf(title)));
  });
  expect(new Set(starts).size).toBe(1);
  expect(lines.every((line) => Bun.stringWidth(line) <= 90)).toBe(true);
});

test.each<{ key: string; width: number; fitted: string }>([
  { key: "backnotprop/plannotator#412", width: 24, fitted: "backnot…/plannotator#412" },
  { key: "terraform-linters/tflint-ruleset-aws#5", width: 24, fitted: "te…/tflint-ruleset-aws#5" },
  { key: "shadcn-ui/ui#12626", width: 24, fitted: "shadcn-ui/ui#12626      " },
  { key: "group/sub/api!1234", width: 12, fitted: "gr…/api!1234" },
  { key: "Open Source", width: 6, fitted: "Open …" },
])("a key of $key keeps its number in $width cells", ({ key, width, fitted }) => {
  expect(fitKey(key, width)).toBe(fitted);
});

test("a task's key links to its URL, without the padding", () => {
  const line = render(makeView())[2] ?? "";
  expect(line).toContain("\u001B]8;;https://gitlab.com/group/api/-/merge_requests/7\u001B\\");
  expect(line).toContain("group/api!7\u001B[0m\u001B]8;;\u001B\\  ");
});
