// A project as text for a person: a header line, then an aligned table per
// section, fitted to the pane's width.

import { homedir } from "node:os";
import { columns, truncate } from "#cells";
import { repoLabel, sectionErrors, tabsOf, tilde, untabbed } from "./compact";
import type { Details } from "./details";

const INDENT = "  ";

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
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
