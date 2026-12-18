import { pad, truncate } from "#cells";
import type { Group } from "#rex-claude/sessions";
import { place } from "./board";
import type { Row, Worker } from "./board";
import { sourceIcon } from "./icons";
import type { IconSet } from "./icons";

export interface View {
  rows: Row[];
  width: number;
  height: number;
  selected: number;
  filter?: string;
  /** Set while the person types a filter. */
  filtering?: boolean;
  help?: boolean;
  loading?: boolean;
  errors?: string[];
  /** Plain when unset. */
  icons?: IconSet;
  /** The views the sources name, in source order, each a tab after All. */
  tabs?: string[];
  /** The view shown, or All when unset. */
  tab?: string;
}

interface Layout {
  width: number;
  keyWidth: number;
  icons: IconSet;
}

const ESC = "\u001B[";
const reset = `${ESC}0m`;
const paint = (code: string) => (text: string) => `${ESC}${code}m${text}${reset}`;
const dim = paint("2");
const bold = paint("1");
const inverse = paint("7");
const selectedBg = (text: string) => `${ESC}48;5;237m${text}${reset}`;

const GLYPHS: Record<Group | "none", { glyph: string; color: (text: string) => string }> = {
  waiting: { glyph: "●", color: paint("33") },
  working: { glyph: "◐", color: paint("34") },
  failed: { glyph: "✕", color: paint("31") },
  idle: { glyph: "○", color: paint("37") },
  done: { glyph: "✓", color: paint("32") },
  none: { glyph: "·", color: dim },
};

function inTab(rows: Row[], tab: string | undefined): Row[] {
  return tab === undefined ? rows : rows.filter((row) => row.views?.includes(tab));
}

/** The rows the view shows: those in its tab that match its filter. */
export function shownRows(view: Pick<View, "rows" | "filter" | "tab">): Row[] {
  const rows = inTab(view.rows, view.tab);
  const wanted = view.filter?.trim().toLowerCase();
  if (!wanted) {
    return rows;
  }
  return rows.filter((row) => `${row.ref ?? row.id} ${row.title} ${row.project}`.toLowerCase().includes(wanted));
}

// Measured in terminal cells, so a wide character keeps the columns after it aligned.
function fit(text: string, width: number): string {
  return width <= 0 ? "" : pad(truncate(text, width), width);
}

function agentText(agent: Worker | undefined): string {
  return agent === undefined ? "" : `${agent.detail ?? agent.status} · ${place(agent)}`;
}

function line(row: Row, { width, keyWidth, icons }: Layout, selected: boolean): string {
  const agent = row.agents?.[0];
  const { glyph, color } = GLYPHS[agent?.status ?? "none"];
  const right = width >= 70 ? agentText(agent) : "";
  const rightWidth = right === "" ? 0 : Math.min(Bun.stringWidth(right), Math.floor(width * 0.4));
  const key = width >= 50 ? keyWidth : 0;
  const titleWidth = width - 7 - (key === 0 ? 0 : key + 2) - (rightWidth === 0 ? 0 : rightWidth + 2);
  const bar = selected ? color("▌") : " ";
  const parts = [
    `${bar} ${color(glyph)} ${dim(fit(sourceIcon(row.provider, icons, row.icon), 2))} `,
    key === 0 ? "" : `${dim(fit(row.ref ?? row.id, key))}  `,
    selected ? bold(fit(row.title, titleWidth)) : fit(row.title, titleWidth),
    rightWidth === 0 ? "" : `  ${color(fit(right, rightWidth))}`,
  ];
  const text = parts.join("");
  return selected ? selectedBg(text) : text;
}

const KEYS: [string, string][] = [
  ["↩", "go to the task's agent"],
  ["o", "open the task in the browser"],
  ["j k ↑ ↓", "move"],
  ["⇥ ⇧⇥ 1-9", "next, previous, or nth view"],
  ["/", "filter, esc to clear"],
  ["r", "refresh now"],
  ["?", "show or hide keys"],
  ["q", "quit"],
];

function help(width: number): string[] {
  return [bold(" Keys"), "", ...KEYS.map(([key, text]) => `   ${bold(key.padEnd(9))}${fit(text, width - 13)}`)];
}

// All, then each view, with the shown one in reverse video and a count after each.
// When the strip is wider than the pane, only the shown tab is left, so the line never wraps.
function tabStrip(view: View): { text: string; width: number } {
  const names = [undefined, ...(view.tabs ?? [])];
  const labels = names.map((name) => {
    const label = ` ${name ?? "All"} ${inTab(view.rows, name).length} `;
    return { label, shown: name === view.tab };
  });
  const room = view.width - 2;
  const all = labels.reduce((sum, l) => sum + Bun.stringWidth(l.label), 0);
  const kept = all <= room ? labels : labels.filter((l) => l.shown).map((l) => ({ ...l, label: fit(l.label, room).trimEnd() }));
  const text = kept.map((l) => (l.shown ? inverse(l.label) : dim(l.label))).join("");
  return { text: ` ${text}`, width: 1 + kept.reduce((sum, l) => sum + Bun.stringWidth(l.label), 0) };
}

function header(view: View, shown: Row[]): string {
  const agents = inTab(view.rows, view.tab).filter((row) => row.agents !== undefined).length;
  const tasks = shown.length === 1 ? "1 task" : `${shown.length} tasks`;
  const status = view.loading ? "refreshing…" : `${tasks} · ${agents} with agents`;
  const title = view.tabs?.length ? tabStrip(view) : { text: bold(" Work"), width: 5 };
  const gap = view.width - title.width - status.length - 1;
  return gap < 1 ? title.text : `${title.text}${" ".repeat(gap)}${dim(status)} `;
}

// Cut to the pane like every other line, since a wrapped footer pushes the board down a line.
function footer(view: View): string {
  const room = view.width - 1;
  if (view.filtering) {
    return fit(` /${view.filter ?? ""}▏`, room).trimEnd();
  }
  const keys = "↩ go  o open  / filter  ? keys  q quit";
  if (!view.filter) {
    return dim(fit(` ${keys}`, room).trimEnd());
  }
  const plain = ` /${view.filter}  ${keys}`;
  return Bun.stringWidth(plain) <= room ? dim(` ${bold("/")}${view.filter}  ${keys}`) : dim(fit(plain, room).trimEnd());
}

// The header and its rule take the first two lines, and errors, a rule, and the footer the last.
const BODY_LINE = 3;

function roomOf(view: View): number {
  return Math.max(1, view.height - 4 - (view.errors?.length ?? 0));
}

function topOf(view: View, shown: number, room: number): number {
  return Math.min(Math.max(0, view.selected - room + 1), Math.max(0, shown - room));
}

/** The index into the shown rows of the task drawn on a screen line, counted from 1, if one is drawn there. */
export function rowAt(view: View, screenLine: number): number | undefined {
  if (view.help) {
    return undefined;
  }
  const shown = shownRows(view).length;
  const room = roomOf(view);
  const offset = screenLine - BODY_LINE;
  if (offset < 0 || offset >= room) {
    return undefined;
  }
  const index = topOf(view, shown, room) + offset;
  return index < shown ? index : undefined;
}

/** Exactly `height` lines, scrolled so the selected row is visible. */
export function render(view: View): string[] {
  const shown = shownRows(view);
  const rule = dim("─".repeat(view.width));
  const errors = (view.errors ?? []).map((error) => paint("31")(` ${fit(error, view.width - 2)}`));
  const room = roomOf(view);
  let body: string[];
  if (view.help) {
    body = help(view.width);
  } else if (shown.length === 0) {
    body = [dim(view.loading ? " Loading tasks…" : " No tasks")];
  } else {
    const keyWidth = Math.min(24, Math.max(...shown.map((row) => Bun.stringWidth(row.ref ?? row.id))));
    const top = topOf(view, shown.length, room);
    body = shown.slice(top, top + room).map((row, index) => line(row, { width: view.width - 1, keyWidth, icons: view.icons ?? "plain" }, top + index === view.selected));
  }
  const padded = [...body, ...Array.from({ length: Math.max(0, room - body.length) }, () => "")].slice(0, room);
  return [header(view, shown), rule, ...padded, ...errors, rule, footer(view)];
}
