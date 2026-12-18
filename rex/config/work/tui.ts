// The interactive Work board: draws render() full screen, refreshes on a timer, and acts on keys.

import { $ } from "bun";
import { createExec } from "#rex-project/exec";
import { defaultEnvironment } from "#rex-project/records";
import type { Row } from "./board";
import { ledgerFile } from "./ledger";
import { goTo, load, ownerOf } from "./load";
import type { Loaded } from "./load";
import { labelFor, start, START_TIMEOUT_MS } from "./start";
import { iconSet } from "./icons";
import { render, rowAt, shownRows } from "./render";
import type { View } from "./render";

const REFRESH_MS = 30_000;

const ESC = "\u001B[";
const ENTER_SCREEN = `${ESC}?1049h${ESC}?25l${ESC}?1000h${ESC}?1006h`;
const LEAVE_SCREEN = `${ESC}?1006l${ESC}?1000l${ESC}?25h${ESC}?1049l`;
// An SGR press of the left button, alone: button 0, column, row, then M for press.
// Wheel events and modified clicks carry other button numbers.
// oxlint-disable-next-line no-control-regex -- ESC is what the pattern is for.
const MOUSE = /^\u001B\[<0;(\d+);(\d+)M$/;

export interface State extends View {
  status?: string;
}

// The view as drawn: the status line shows below the errors.
function drawn(state: State): View {
  return state.status === undefined ? state : { ...state, errors: [...(state.errors ?? []), state.status] };
}

type Action = "go" | "new" | "background" | "open" | "refresh" | "quit";

const ACTIONS: Record<string, Action> = { q: "quit", "\u0003": "quit", r: "refresh", o: "open", "\r": "go", n: "new", b: "background" };

function typing(state: State, key: string): State {
  if (key === "\r" || key === "\u001B") {
    return { ...state, filtering: false, ...(key === "\u001B" ? { filter: undefined } : null), selected: 0 };
  }
  if (key === "\u007F") {
    return { ...state, filter: (state.filter ?? "").slice(0, -1), selected: 0 };
  }
  return key.length === 1 && key >= " " ? { ...state, filter: `${state.filter ?? ""}${key}`, selected: 0 } : state;
}

const NEXT_TAB = "\t";
const PREVIOUS_TAB = `${ESC}Z`;

// Tab and shift-tab step through All and the views, wrapping, and 1 to 9 pick one, 1 being All.
function switched(state: State, key: string): State | undefined {
  const names = [undefined, ...(state.tabs ?? [])];
  const current = names.indexOf(state.tab);
  let next: number | undefined;
  if (key === NEXT_TAB || key === PREVIOUS_TAB) {
    next = (current + (key === NEXT_TAB ? 1 : names.length - 1)) % names.length;
  } else if (/^[1-9]$/.test(key) && Number(key) <= names.length) {
    next = Number(key) - 1;
  }
  if (next === undefined) {
    return undefined;
  }
  const { tab: _, ...rest } = state;
  const name = names[next];
  return { ...rest, ...(name === undefined ? null : { tab: name }), selected: 0 };
}

function moved(state: State, key: string, count: number): State {
  const click = MOUSE.exec(key);
  if (click !== null) {
    const index = rowAt(drawn(state), Number(click[2]));
    return index === undefined ? state : { ...state, selected: index };
  }
  if (key === "j" || key === `${ESC}B`) {
    return { ...state, selected: Math.min(state.selected + 1, Math.max(0, count - 1)) };
  }
  if (key === "k" || key === `${ESC}A`) {
    return { ...state, selected: Math.max(state.selected - 1, 0) };
  }
  if (key === "/") {
    return { ...state, filtering: true, filter: "" };
  }
  if (key === "\u001B") {
    return { ...state, filter: undefined, help: false, selected: 0 };
  }
  return key === "?" ? { ...state, help: !state.help } : state;
}

/** The state after a key, and the action the key triggers. */
export function onKey(state: State, key: string): { state: State; action?: Action } {
  if (state.filtering) {
    return { state: typing(state, key) };
  }
  const action = ACTIONS[key];
  if (action !== undefined) {
    return { state, action };
  }
  return { state: switched(state, key) ?? moved(state, key, shownRows(state).length) };
}

function selectedRow(state: State): Row | undefined {
  return shownRows(state)[state.selected];
}

async function openLink(url: string, owner: string | undefined): Promise<void> {
  if (owner !== undefined) {
    const result = await $`rex -C ${owner} do client.url.open url=${url}`.nothrow().quiet();
    if (result.exitCode === 0) {
      return;
    }
  }
  await $`open ${url}`.nothrow().quiet();
}

export async function runBoard(): Promise<number> {
  let state: State = { rows: [], width: process.stdout.columns || 80, height: process.stdout.rows || 24, selected: 0, loading: true, icons: iconSet() };
  const owner = await ownerOf(process.env.REX_BLOCK);
  const env = { ...process.env, ...(owner === undefined ? null : { REX_CLIENT: owner }) };

  const draw = () => {
    const lines = render(drawn(state));
    process.stdout.write(`${ESC}H${lines.map((l) => `${l}${ESC}K`).join("\r\n")}${ESC}J`);
  };

  const report = async (going: ReturnType<typeof goTo>) => {
    const { message } = await going;
    if (message !== undefined) {
      state = { ...state, status: message };
      draw();
    }
  };

  let context: Pick<Loaded, "projects" | "panes"> = { projects: [], panes: [] };
  // One start at a time, so a second press can't put two agents in one worktree.
  let starting: string | undefined;

  // The agent opens beside the board, in the project's first repo with a checkout for a task without its own.
  const startAgent = async (row: Row, background: boolean) => {
    starting = `starting an agent on ${labelFor(row)}…`;
    state = { ...state, status: starting };
    draw();
    try {
      const started = await start(createExec(START_TIMEOUT_MS), context, row, { background, beside: process.env.REX_BLOCK, environment: defaultEnvironment(), ledger: ledgerFile() });
      state = { ...state, status: `started ${background ? "a background agent" : "an agent"} in ${started.dir}` };
    } catch (error) {
      state = { ...state, status: error instanceof Error ? error.message : String(error) };
    }
    starting = undefined;
    draw();
    await refresh();
  };

  const refresh = async () => {
    state = { ...state, loading: true };
    draw();
    const loaded = await load();
    context = loaded;
    const { tab: _, ...rest } = state;
    const tab = state.tab !== undefined && loaded.views.includes(state.tab) ? { tab: state.tab } : null;
    const shown = shownRows({ ...rest, ...tab, rows: loaded.rows }).length;
    state = { ...rest, ...tab, rows: loaded.rows, tabs: loaded.views, errors: loaded.errors, loading: false, selected: Math.min(state.selected, Math.max(0, shown - 1)) };
    draw();
  };

  process.stdout.write(ENTER_SCREEN);
  process.stdin.setRawMode?.(true);
  process.stdout.on("resize", () => {
    state = { ...state, width: process.stdout.columns || state.width, height: process.stdout.rows || state.height };
    draw();
  });
  const timer = setInterval(() => void refresh(), REFRESH_MS);
  void refresh();

  for await (const chunk of process.stdin) {
    const { state: next, action } = onKey(state, String(chunk));
    state = { ...next, status: starting };
    draw();
    const row = selectedRow(state);
    if (action === "quit") {
      break;
    }
    if (action === "refresh") {
      void refresh();
    } else if (action === "open" && row !== undefined) {
      void openLink(row.url, owner);
    } else if (action === "go" && row !== undefined) {
      void report(goTo(row, env));
    } else if ((action === "new" || action === "background") && row !== undefined && starting === undefined) {
      void startAgent(row, action === "background");
    }
  }
  clearInterval(timer);
  process.stdout.write(LEAVE_SCREEN);
  process.stdin.setRawMode?.(false);
  return 0;
}
