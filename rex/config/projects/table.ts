// A project as text for a person: a header line, then an aligned table per
// section, fitted to the pane's width.

import { homedir } from "node:os";
import { repoLabel, sectionErrors, tabsOf, tilde, untabbed } from "./compact";
import type { Details } from "./details";

const GAP = "  ";
const INDENT = "  ";

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

export function truncate(text: string, width: number): string {
  if (Bun.stringWidth(text) <= width) {
    return text;
  }
  if (width <= 1) {
    return "…".slice(0, width);
  }
  let out = "";
  for (const char of text) {
    if (Bun.stringWidth(out + char) > width - 1) {
      break;
    }
    out += char;
  }
  return `${out}…`;
}

function pad(text: string, width: number): string {
  return text + " ".repeat(Math.max(0, width - Bun.stringWidth(text)));
}

/** Align rows into columns, shrinking the `flex` column so each line fits `width`. */
export function columns(rows: readonly string[][], width: number, flex: number): string[] {
  const count = Math.max(0, ...rows.map((r) => r.length));
  const widths = Array.from({ length: count }, (_, i) => Math.max(0, ...rows.map((r) => Bun.stringWidth(r[i] ?? ""))));
  let fixed = GAP.length * (count - 1) + INDENT.length;
  for (const [i, w] of widths.entries()) {
    if (i !== flex) {
      fixed += w;
    }
  }
  widths[flex] = Math.max(8, Math.min(widths[flex] ?? 0, width - fixed));
  return rows.map((row) => {
    const cells = row.map((cell, i) => (i === flex ? truncate(cell, widths[i]) : cell));
    const last = cells.length - 1;
    return INDENT + cells.map((cell, i) => (i === last ? cell : pad(cell, widths[i]))).join(GAP).trimEnd();
  });
}

function section(title: string, rows: string[][] | undefined, width: number, flex: number, count = rows?.length): string[] {
  if (rows === undefined) {
    return [];
  }
  if (rows.length === 0) {
    return [`${title}: none`, ""];
  }
  return [`${title} (${count})`, ...columns(rows, width, flex), ""];
}

function header(details: Details, home: string): string {
  const { project, sections } = details;
  const live = sections.session?.data;
  const parts = [
    project.name,
    live == null ? "not running" : `live, ${plural(live.tabs.length, "tab")}`,
    ...(project.path === undefined ? [] : [tilde(project.path, home)]),
    ...(project.repos.length === 0 ? [] : [project.repos.map((r) => repoLabel(project, r.ref)).join(", ")]),
  ];
  return parts.join(" · ");
}

function requestRows(details: Details): string[][] | undefined {
  const many = details.project.repos.length > 1;
  return details.sections.requests?.data.map((r) => [
    `${many ? repoLabel(details.project, r.repo) : ""}${r.kind === "mr" ? "!" : "#"}${r.number}`,
    r.title,
    r.branch,
    r.draft ? "draft" : "",
  ]);
}

function worktreeRows(details: Details, home: string): string[][] | undefined {
  const many = details.project.repos.length > 1;
  return details.sections.worktrees?.data.map((w) => [
    ...(many ? [repoLabel(details.project, w.repo)] : []),
    w.branch ?? "(detached)",
    tilde(w.path, home),
    w.main ? "main" : "",
  ]);
}

function sourceRows(details: Details): string[][] | undefined {
  return details.sections.sources?.data.map((i) => [i.id, i.title, i.state ?? "", i.assignee ?? ""]);
}

function tabRows(details: Details): string[][] | undefined {
  return tabsOf(details)?.flatMap((t) =>
    t.agents.length === 0 ? [[t.label]] : t.agents.map((a, i) => [i === 0 ? t.label : "", a.name, a.status]),
  );
}

function agentRows(details: Details): string[][] | undefined {
  return untabbed(details)?.map((a) => [
    a.name,
    a.status,
    a.pane === null ? "background" : (details.sessionLabels[a.pane.session] ?? a.pane.session),
  ]);
}

function errorLines(details: Details): string[] {
  const lines = [...details.errors, ...sectionErrors(details.sections)];
  return lines.length === 0 ? [] : [`Errors (${lines.length})`, ...lines.map((l) => INDENT + l)];
}

export function renderTable(details: Details, width: number, home: string = homedir()): string {
  const many = details.project.repos.length > 1;
  const lines = [
    truncate(header(details, home), width),
    ...(details.project.description === undefined ? [] : [truncate(details.project.description, width)]),
    "",
    ...section("Tabs", tabRows(details), width, 0, tabsOf(details)?.length),
    ...section("Requests", requestRows(details), width, 1),
    ...section("Worktrees", worktreeRows(details, home), width, many ? 2 : 1),
    ...section("Sources", sourceRows(details), width, 1),
    ...section("Other agents", agentRows(details), width, 0),
    ...errorLines(details),
  ];
  while (lines.at(-1) === "") {
    lines.pop();
  }
  return `${lines.join("\n")}\n`;
}
