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

// Every column but the title has one width for the whole table, so each lines up from row to row.
interface Layout {
  icons: IconSet;
  keyWidth: number;
  titleWidth: number;
  agentWidth: number;
  whereWidth: number;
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

// A key like owner/name#12 cut to its width: the number stays whole, and the owner gives way before the name.
export function fitKey(key: string, width: number): string {
  const parts = /^(?<owner>.+\/)?(?<name>[^/]+?)(?<num>[#!]\d+)?$/u.exec(key)?.groups;
  if (Bun.stringWidth(key) <= width || parts === undefined) {
    return fit(key, width);
  }
  const owner = parts.owner ?? "";
  const name = parts.name ?? "";
  const num = parts.num ?? "";
  const room = width - Bun.stringWidth(num);
  const ownerRoom = owner === "" ? 0 : Math.max(Math.min(Bun.stringWidth(owner), 4), room - Bun.stringWidth(name));
  if (room - ownerRoom < 2) {
    return fit(key, width);
  }
  const ownerPart = owner === "" ? "" : `${truncate(owner.slice(0, -1), ownerRoom - 1)}/`;
  return fit(`${ownerPart}${truncate(name, room - Bun.stringWidth(ownerPart))}${num}`, width);
}

// OSC 8, which a terminal shows as a link to open with a cmd-click.
const link = (url: string, text: string) => `\u001B]8;;${url}\u001B\\${text}\u001B]8;;\u001B\\`;

const agentStatus = (agent: Worker) => agent.detail ?? agent.status;

const PREFIX = 7;
const GAP = "  ";

// The widest of a column's texts and its label, up to a cap.
function widest(texts: string[], label: string, cap: number): number {
  return Math.min(cap, Math.max(label.length, ...texts.map((t) => Bun.stringWidth(t))));
}

// A narrow pane drops the where, agent, and key columns in turn, so the title keeps its room.
function layout(rows: Row[], width: number, icons: IconSet): Layout {
  const agents = rows.flatMap((row) => row.agents?.slice(0, 1) ?? []);
  const keyWidth = width >= 50 ? widest(rows.map((row) => row.ref ?? row.id), "KEY", 24) : 0;
  const agentWidth = width >= 70 ? widest(agents.map(agentStatus), "AGENT", 24) : 0;
  const whereWidth = width >= 80 ? widest(agents.map(place), "WHERE", 20) : 0;
  const fixed = [keyWidth, agentWidth, whereWidth].reduce((sum, w) => sum + (w === 0 ? 0 : w + GAP.length), PREFIX);
  return { icons, keyWidth, titleWidth: Math.max(1, width - fixed), agentWidth, whereWidth };
}

function cells(l: Layout, key: string, title: string, agent: string, where: string): string[] {
  return [
    l.keyWidth === 0 ? "" : `${fitKey(key, l.keyWidth)}${GAP}`,
    fit(title, l.titleWidth),
    l.agentWidth === 0 ? "" : `${GAP}${fit(agent, l.agentWidth)}`,
    l.whereWidth === 0 ? "" : `${GAP}${fit(where, l.whereWidth)}`,
  ];
}

function columnHeader(l: Layout): string {
  return dim(`${" ".repeat(4)}${fit("", 2)} ${cells(l, "KEY", "TITLE", "AGENT", "WHERE").join("")}`);
}

function line(row: Row, l: Layout, selected: boolean): string {
  const agent = row.agents?.[0];
  const { glyph, color } = GLYPHS[agent?.status ?? "none"];
  const bar = selected ? color("▌") : " ";
  const [key = "", title = "", status = "", where = ""] = cells(l, row.ref ?? row.id, row.title, agent === undefined ? "" : agentStatus(agent), agent === undefined ? "" : place(agent));
  // The link covers the key's text alone, so its underline stops before the padding.
  const keyText = key.trimEnd();
  const keyCell = key === "" ? "" : `${link(row.url, dim(keyText))}${" ".repeat(Bun.stringWidth(key) - Bun.stringWidth(keyText))}`;
  const text = [`${bar} ${color(glyph)} ${dim(fit(sourceIcon(row.provider, l.icons, row.icon), 2))} `, keyCell, selected ? bold(title) : title, color(status), dim(where)].join("");
  return selected ? selectedBg(text) : text;
}

const KEYS: [string, string][] = [
  ["↩", "go to the task's agent"],
  ["n", "new agent on the task, beside the board"],
  ["b", "new background agent on the task"],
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
  const keys = "↩ go  n new  o open  / filter  ? keys  q quit";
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
  let underHeader = rule;
  if (view.help) {
    body = help(view.width);
  } else if (shown.length === 0) {
    body = [dim(view.loading ? " Loading tasks…" : " No tasks")];
  } else {
    const l = layout(shown, view.width - 1, view.icons ?? "plain");
    const top = topOf(view, shown.length, room);
    underHeader = columnHeader(l);
    body = shown.slice(top, top + room).map((row, index) => line(row, l, top + index === view.selected));
  }
  const padded = [...body, ...Array.from({ length: Math.max(0, room - body.length) }, () => "")].slice(0, room);
  return [header(view, shown), underHeader, ...padded, ...errors, rule, footer(view)];
}
