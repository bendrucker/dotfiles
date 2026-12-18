import { afterEach, beforeEach, expect, test } from "bun:test";
import { sandbox } from "#harness";
import type { Sandbox } from "#harness";
import { createExec } from "#rex-project/exec";
import type { Source } from "#rex-project/records";
import { sourceViews, sourcesSection } from "#rex-project/sources";

let box: Sandbox;

beforeEach(() => {
  box = sandbox("rex-sources");
});

afterEach(() => box.remove());

const ITEM = '{"kind":"task","id":"T-1","title":"Water plants","url":"things:///show?id=T-1"}';

function load(sources: Source[], timeoutMs = 3000) {
  return sourcesSection(createExec(timeoutMs), sources, { timeoutMs, dirs: [box.bin] });
}

test("a plugin gets its source table and timeout on stdin, and each item gets the source's name and provider", async () => {
  box.stub("rex-source-chores", `cat > "${box.path("request.json")}"\necho '{"items":[${ITEM}]}'`);
  const { data, errors } = await load([{ provider: "chores", type: "list", id: "today", name: "Home", extra: 1 }]);
  expect(errors).toEqual([]);
  expect(data).toEqual([{ kind: "task", id: "T-1", title: "Water plants", url: "things:///show?id=T-1", source: "Home", provider: "chores" }]);
  expect(JSON.parse(box.read("request.json"))).toEqual({ source: { provider: "chores", type: "list", id: "today", name: "Home", extra: 1 }, timeoutMs: 3000 });
});

test.each<{ name: string; body?: string; message: string }>([
  { name: "a missing plugin", message: "rex-source-chores is not installed" },
  { name: "a failing plugin", body: "echo 'chores: not signed in' >&2\necho second >&2\nexit 2", message: "chores: not signed in" },
  { name: "a silent failure", body: "exit 3", message: "rex-source-chores exited 3" },
  { name: "output that isn't the contract", body: `echo '{"items":[{"id":"T-1"}]}'`, message: "kind" },
  { name: "a plugin past its timeout", body: "sleep 5", message: "rex-source-chores timed out after 300ms" },
])("$name is an error on its source alone", async ({ body, message }) => {
  if (body !== undefined) {
    box.stub("rex-source-chores", body);
  }
  box.stub("rex-source-ok", `echo '{"items":[${ITEM}]}'`);
  const { data, errors } = await load([{ provider: "chores" }, { provider: "ok" }], 300);
  expect(data.map((item) => item.provider)).toEqual(["ok"]);
  expect(errors.map((error) => error.target)).toEqual(["chores"]);
  expect(errors[0]?.message).toContain(message);
});

test.each(["github", "gitlab", "linear", "things"])("the bundled %s plugin serves the contract", async (provider) => {
  const { errors } = await sourcesSection(createExec(5000), [{ provider, type: "nope" }], { timeoutMs: 5000 });
  expect(errors[0]?.message).toMatch(/type/i);
});

test.each<{ name: string; view: unknown; views: string[] }>([
  { name: "no view", view: undefined, views: [] },
  { name: "one name", view: "Work", views: ["Work"] },
  { name: "a list", view: ["Work", "Reviews"], views: ["Work", "Reviews"] },
  { name: "a list with blanks and non-strings", view: ["Work", "", 3], views: ["Work"] },
])("sourceViews reads $name", ({ view, views }) => {
  expect(sourceViews({ provider: "github", view })).toEqual(views);
});
