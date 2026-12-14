// The `projects` CLI's inspection commands. index, show, and which print
// compact JSON for the `projects` action, and table prints text for a pane.

import { compactDetails, compactList, compactOwner } from "./compact";
import { listProjects, loadContext, parseSections, projectDetails, whichProject } from "./details";
import type { Context, SectionName } from "./details";
import { renderTable } from "./table";

export const COMMANDS = ["index", "show", "which", "table"] as const;
export type Command = (typeof COMMANDS)[number];

export interface Options {
  timeoutMs: number;
  sections?: string;
  width?: number;
}

function print(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value ?? {})}\n`);
}

function fail(message: string, code: number): number {
  process.stderr.write(`${message}\n`);
  return code;
}

function findProject(ctx: Context, name: string | undefined) {
  const project = ctx.projects.find((p) => p.name === name);
  if (project !== undefined) {
    return project;
  }
  return ctx.errors.find((e) => e.startsWith(`session "${name}"`)) ?? `no project named ${name}`;
}

async function details(ctx: Context, name: string | undefined, sections: SectionName[]) {
  const project = findProject(ctx, name);
  return typeof project === "string" ? project : projectDetails(ctx, project, sections);
}

/** Read the width from stderr too, which stays on the terminal when stdout goes to a pager. */
function paneWidth(): number {
  return process.stdout.columns ?? process.stderr.columns ?? 100;
}

export async function inspect(command: Command, arg: string | undefined, options: Options): Promise<number> {
  const sections = parseSections(options.sections);
  if (typeof sections === "string") {
    return fail(sections, 2);
  }
  const ctx = await loadContext(options.timeoutMs);
  for (const error of ctx.errors) {
    process.stderr.write(`warning: ${error}\n`);
  }
  if (command === "index") {
    print(compactList(await listProjects(ctx)));
    return 0;
  }
  if (command === "which") {
    print(compactOwner(await whichProject(ctx, arg ?? process.cwd())));
    return 0;
  }
  const found = await details(ctx, arg, sections);
  if (typeof found === "string" && command === "table") {
    process.stdout.write(`${arg} has no project record: ${found}\n`);
    return 1;
  }
  if (typeof found === "string") {
    return fail(found, 1);
  }
  if (command === "show") {
    print(compactDetails(found));
  } else {
    process.stdout.write(renderTable(found, options.width ?? paneWidth()));
  }
  return 0;
}
