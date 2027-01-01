import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { sandbox } from "#harness";
import type { Sandbox } from "#harness";
import type { ThingsWrite } from "#harness/things";
import { addTodo, editTodo, findOpenTodos, localDate } from "#jobs/things";

const MARKER = "dotfiles-job a1b2c3d4/dotfiles-sync/";
const PATH = process.env.PATH;

let box: Sandbox;

// Nothing but the stub is reachable, so a call that escapes it fails instead of
// changing the real to-dos.
beforeEach(() => {
  box = sandbox("jobs-things");
  process.env.PATH = box.bin;
  box.stub("things", `printf '%s\\n' "$@" > '${box.path("args")}'; exec /bin/cat '${box.path("printed")}'`);
  box.write("printed", "{}\n");
});

afterEach(() => {
  process.env.PATH = PATH;
  box.remove();
});

function args(): string[] {
  return box.read("args").split("\n").filter(Boolean);
}

// The one item a write was asked for.
function written(): ThingsWrite {
  const [flag, input, tool] = args();
  expect([flag, tool]).toEqual(["--input", "CreateOrUpdateItems"]);
  return JSON.parse(input).items[0];
}

interface Item {
  id: string;
  notes: string;
  created?: string;
  trashed?: boolean;
}

function page(...items: Item[]): string {
  const found = items.map(({ id, notes, created = "2026-12-30T11:00:00Z", trashed }) => ({
    id,
    type: "to-do",
    attributes: { notes, trashed, "creation-date": created },
  }));
  return `${JSON.stringify({ items: found })}\n`;
}

describe("findOpenTodos", () => {
  test("asks for every page of open to-dos holding the marker", async () => {
    box.write("printed", page());
    expect(await findOpenTodos(MARKER)).toEqual({ readable: true, todos: [] });

    const [all, flag, input, tool] = args();
    expect([all, flag, tool]).toEqual(["--all", "--input", "FindItems"]);
    expect(JSON.parse(input)).toEqual({ notes: MARKER, types: ["to-do"], status: ["open"] });
  });

  test("returns the to-dos of every page, newest first", async () => {
    box.write(
      "printed",
      page({ id: "old", notes: `${MARKER}aaaa`, created: "2026-12-28T11:00:00Z" }) +
        page({ id: "new", notes: `${MARKER}bbbb`, created: "2026-12-30T11:00:00Z" }),
    );
    expect(await findOpenTodos(MARKER)).toEqual({
      readable: true,
      todos: [
        { id: "new", notes: `${MARKER}bbbb` },
        { id: "old", notes: `${MARKER}aaaa` },
      ],
    });
  });

  test.each([
    { name: "trashed", item: { id: "abc", notes: `${MARKER}aaaa`, trashed: true } },
    { name: "a match only when case is ignored", item: { id: "abc", notes: MARKER.toUpperCase() } },
  ])("passes over a to-do that is $name", async ({ item }) => {
    box.write("printed", page(item));
    expect(await findOpenTodos(MARKER)).toEqual({ readable: true, todos: [] });
  });

  // Things holding nothing says the cause was dealt with. Things that could not
  // be read says nothing either way, and the caller's latch decides instead.
  test("separates Things it could not read from Things holding nothing", async () => {
    box.write("printed", "not json\n");
    expect(await findOpenTodos(MARKER)).toEqual({ readable: false });
    box.stub("things", "exit 3");
    expect(await findOpenTodos(MARKER)).toEqual({ readable: false });
    rmSync(box.path("bin", "things"));
    expect(await findOpenTodos(MARKER)).toEqual({ readable: false });
  });
});

describe("addTodo", () => {
  const todo = { title: 'Say "hi" & 100%', notes: "one\ntwo $HOME `x`", when: "anytime", tags: ["dotfiles"] };

  test("creates the to-do as given", async () => {
    expect(await addTodo(todo)).toBe(0);
    expect(written()).toEqual({ type: "to-do", attributes: todo });
  });

  test("carries out the status of a refusal", async () => {
    box.stub("things", "exit 4");
    expect(await addTodo(todo)).toBe(4);
    rmSync(box.path("bin", "things"));
    expect(await addTodo(todo)).toBe(127);
  });
});

describe("editTodo", () => {
  test("sends only what changes", async () => {
    expect(await editTodo({ id: "abc", title: "Stale (2 runs)", appendNotes: "" })).toBe(true);
    expect(written()).toEqual({ type: "to-do", operation: "update", id: "abc", attributes: { title: "Stale (2 runs)" } });
  });

  test("moves a to-do to Today by date", async () => {
    await editTodo({ id: "abc", moveToToday: true });
    expect(written()).toHaveProperty("attributes.when", localDate(new Date()));
  });

  test("reports a refusal", async () => {
    box.stub("things", "exit 1");
    expect(await editTodo({ id: "abc", completed: true })).toBe(false);
  });
});

describe("localDate", () => {
  test("pads the month and the day", () => {
    expect(localDate(new Date(2027, 0, 3, 3, 0))).toBe("2027-01-03");
  });
});
