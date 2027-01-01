// What a job nobody is awake to help reads and writes in Things, through
// `things` (things/bin/things): the app's own MCP server as a command line. It
// needs no Automation grant, which a launchd agent has nobody there to give it,
// and it gives up after a minute, so a stuck call cannot hold up the night.

import { $ } from "bun";
import { isJsonObject } from "#json";
import { writeAll } from "#pipe";

// How much of a failure a to-do carries, in the UTF-16 code units String.length
// counts. Things accepts 75,000 characters, far more than anyone reads in a
// note, and the run log holds whatever does not fit.
export const THINGS_NOTES_LIMIT = 10_000;

export interface Todo {
  id: string;
  notes: string;
}

// Whether Things could be read at all, and what it holds if so. The two are
// separate because Things holding nothing means the to-do was finished, while
// Things that could not be read leaves the caller's latch to decide.
export type TodoLookup = { readable: false } | { readable: true; todos: Todo[] };

// Every open to-do whose notes hold `marker`, newest first.
export async function findOpenTodos(marker: string): Promise<TodoLookup> {
  const found = await things("FindItems", { notes: marker, types: ["to-do"], status: ["open"] }, ["--all"]);
  if (found.status !== 0) {
    return { readable: false };
  }

  try {
    // One JSON document per page, each on its own line.
    const pages = found.stdout.split("\n").filter(Boolean);
    const dated = pages.flatMap((page) => pageItems(JSON.parse(page))).flatMap(toTodo);
    const todos = dated
      .filter((todo) => todo.notes.includes(marker))
      .toSorted((a, b) => b.created.localeCompare(a.created));
    return { readable: true, todos: todos.map(({ id, notes }) => ({ id, notes })) };
  } catch {
    return { readable: false };
  }
}

function pageItems(page: unknown): unknown[] {
  if (!isJsonObject(page) || !Array.isArray(page.items)) {
    throw new TypeError("things printed a page without items");
  }
  return page.items;
}

// FindItems returns a trashed to-do as open, and its text filter ignores case
// and diacritics, so the caller checks the marker again.
function toTodo(item: unknown): (Todo & { created: string })[] {
  if (!isJsonObject(item) || typeof item.id !== "string" || !isJsonObject(item.attributes)) {
    return [];
  }
  const { notes, trashed, "creation-date": created } = item.attributes;
  if (typeof notes !== "string" || trashed === true) {
    return [];
  }
  return [{ id: item.id, notes, created: typeof created === "string" ? created : "" }];
}

export interface NewTodo {
  title: string;
  notes: string;
  when: string;
  // Things refuses a to-do whose tag does not exist.
  tags: string[];
}

// The exit status of `things`, so a refused filing takes the run down with the
// status that says why rather than the 1 a reported failure already carries.
export function addTodo(todo: NewTodo): Promise<number> {
  return writeTodo({ type: "to-do", attributes: todo });
}

export interface TodoEdit {
  id: string;
  appendNotes?: string;
  title?: string;
  moveToToday?: boolean;
  completed?: boolean;
}

export async function editTodo(edit: TodoEdit): Promise<boolean> {
  const attributes = {
    title: edit.title,
    "append-notes": edit.appendNotes || undefined,
    // Things takes today's date here and refuses the word.
    when: edit.moveToToday ? localDate(new Date()) : undefined,
    completed: edit.completed,
  };
  return (await writeTodo({ type: "to-do", operation: "update", id: edit.id, attributes })) === 0;
}

export function localDate(at: Date): string {
  const parts = [at.getFullYear(), at.getMonth() + 1, at.getDate()];
  return parts.map((part) => String(part).padStart(2, "0")).join("-");
}

async function writeTodo(item: object): Promise<number> {
  const { status } = await things("CreateOrUpdateItems", { items: [item] });
  return status;
}

// 127 where `things` is not installed, as a shell would exit. Off macOS that is
// every call, so the reason it could not start is not repeated each time.
async function things(tool: string, input: object, flags: string[] = []): Promise<{ status: number; stdout: string }> {
  if (!Bun.which("things", { PATH: process.env.PATH })) {
    return { status: 127, stdout: "" };
  }

  const ran = await $`things ${flags} --input ${JSON.stringify(input)} ${tool} < /dev/null`.nothrow().quiet();
  writeAll(2, ran.stderr.toString());
  return { status: ran.exitCode, stdout: ran.stdout.toString() };
}
