import { describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Project } from "#rex-project/records";
import { entries, rows, startDir } from "./rows";
import type { Entry, Live } from "./rows";

function makeProject(overrides: Partial<Project> = {}): Project {
  return { name: "Platform", repos: [], sources: [], ...overrides };
}

function makeLive(overrides: Partial<Live> = {}): Live {
  return { id: "session:a", label: "Platform", tabs: 2, ...overrides };
}

describe("entries", () => {
  test("lists live sessions in Rex order, then declared projects by order and name", () => {
    const projects = [
      makeProject({ name: "Zeta" }),
      makeProject({ name: "Alpha" }),
      makeProject({ name: "Ordered", order: 1 }),
      makeProject({ name: "Platform" }),
    ];
    const live = [makeLive({ id: "session:s", label: "scratch" }), makeLive({ id: "session:p", label: "Platform" })];
    expect(entries(projects, live).map((e) => [e.name, e.live?.id, e.project?.name])).toEqual([
      ["scratch", "session:s", undefined],
      ["Platform", "session:p", "Platform"],
      ["Ordered", undefined, "Ordered"],
      ["Alpha", undefined, "Alpha"],
      ["Zeta", undefined, "Zeta"],
    ]);
  });
});

describe("startDir", () => {
  test.each<{ name: string; project: Project | undefined; dir: string | undefined }>([
    { name: "path wins", project: makeProject({ path: "/p", repos: [{ ref: "a/b", path: "/r" }] }), dir: "/p" },
    { name: "first repo with a checkout", project: makeProject({ repos: [{ ref: "a/x" }, { ref: "a/b", path: "/r" }] }), dir: "/r" },
    { name: "nothing local", project: makeProject({ repos: [{ ref: "a/x" }] }), dir: undefined },
    { name: "no record", project: undefined, dir: undefined },
  ])("$name", ({ project, dir }) => {
    expect(startDir(project)).toBe(dir);
  });
});

describe("rows", () => {
  const list: Entry[] = [
    {
      name: "Config",
      project: makeProject({ name: "Config", description: "Machine setup", path: "/home/u/.dotfiles" }),
      live: makeLive({ id: "session:c", label: "Config", tabs: 1 }),
    },
    {
      name: "Platform",
      project: makeProject({ path: "/home/u/src/api" }),
      live: makeLive({ tabs: 5 }),
    },
    { name: "scratch", live: makeLive({ id: "session:s", label: "scratch", tabs: 3 }) },
    { name: "Billing", project: makeProject({ name: "Billing", description: "Invoices" }) },
  ];

  test("summary", () => {
    expect(rows(list, "/home/u")).toMatchSnapshot();
  });
});

describe("projects list --entries", () => {
  test("prints the rows of an entries file", async () => {
    const fixture = join(tmpdir(), `projects-entries-${process.pid}.json`);
    await Bun.write(fixture, JSON.stringify([{ name: "Billing", project: { name: "Billing", description: "Invoices" } }]));
    const proc = Bun.spawn([join(import.meta.dir, "projects"), "list", "--entries", fixture], { stdout: "pipe" });
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    await Bun.file(fixture).delete();
    expect(code).toBe(0);
    expect(JSON.parse(out)).toEqual([
      { id: "project:Billing", title: "Billing", subtitle: "Invoices", detail: "Not running", icon: "folder", label: "Billing" },
    ]);
  });
});
