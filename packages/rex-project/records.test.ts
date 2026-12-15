import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { sandbox } from "#harness";
import type { Sandbox } from "#harness";
import { defaultRecordsFile, ownerOf, parseRecords, repoFromRef } from "#rex-project/records";
import type { Environment, Location, Project } from "#rex-project/records";
import type { Json } from "#json";

let box: Sandbox;
let root: string;
let env: Environment;

beforeEach(() => {
  box = sandbox("rex-project-records");
  box.mkdir("home", "src");
  root = realpathSync(box.dir);
  env = { home: join(root, "home"), projects: join(root, "home", "src") };
});

afterEach(() => box.remove());

function scrub(value: unknown): Json {
  return JSON.parse(JSON.stringify(value).replaceAll(root, "<box>"));
}

function makeProject(overrides: Partial<Project> = {}): Project {
  return { name: "Work", repos: [], sources: [], ...overrides };
}

test("a record keeps the keys the dispatch reader uses and adds repos and sources", () => {
  box.mkdir("home", "src", "acme", "api");
  const text = [
    "[[session]]",
    'name = "Config"',
    'path = "~/config"',
    'description = "Machine setup"',
    "order = 2",
    'repos = ["acme/api", "acme/web", "~/src/acme/infra", "group/sub/lint"]',
    "",
    "[[session.source]]",
    'provider = "linear"',
    'type = "project"',
    'id = "platform-1a2b"',
    'workspace = "acme"',
    "",
    "[[session.source]]",
    'provider = "github"',
    'type = "search"',
    'id = "org:acme is:open label:bug"',
    'name = "Bugs"',
    "",
    "[[session]]",
    'name = "Scratch"',
  ].join("\n");
  expect(scrub(parseRecords(text, env))).toMatchSnapshot();
});

test.each<{ name: string; toml: string }>([
  { name: "repos that is not a list", toml: '[[session]]\nname = "A"\nrepos = "acme/api"' },
  { name: "a source with an unknown provider", toml: '[[session]]\nname = "A"\n[[session.source]]\nprovider = "jira"\ntype = "project"\nid = "X"' },
  { name: "a Linear source with a compound kind", toml: '[[session]]\nname = "A"\n[[session.source]]\nprovider = "linear"\ntype = "linear-project"\nid = "X"' },
  { name: "a source without an id", toml: '[[session]]\nname = "A"\n[[session.source]]\nprovider = "gitlab"\ntype = "group"' },
  { name: "a GitHub source of type mine", toml: '[[session]]\nname = "A"\n[[session.source]]\nprovider = "github"\ntype = "mine"' },
  { name: "a record without a name", toml: '[[session]]\ndescription = "nameless"' },
  { name: "a fractional order", toml: '[[session]]\nname = "A"\norder = 1.5' },
])("$name is reported by name and the valid record survives", ({ toml }) => {
  const parsed = parseRecords(`${toml}\n\n[[session]]\nname = "Good"\n`, env);
  expect(parsed.projects.map((p) => p.name)).toEqual(["Good"]);
  expect(parsed.errors).toHaveLength(1);
  expect(parsed.errors[0]).toMatch(/^session ("A"|#1): \S/);
});

test("REX_SESSIONS names another records file", () => {
  expect(defaultRecordsFile({ REX_SESSIONS: "/fixtures/sessions.toml" })).toBe("/fixtures/sessions.toml");
  expect(defaultRecordsFile({})).toEndWith(join(".config", "rex", "sessions.toml"));
});

test("a mine source needs no id", () => {
  const toml = ["linear", "gitlab"].map((provider) => `[[session.source]]\nprovider = "${provider}"\ntype = "mine"`).join("\n");
  const parsed = parseRecords(`[[session]]\nname = "A"\n${toml}\n`, env);
  expect(parsed.errors).toEqual([]);
  expect(parsed.projects[0]?.sources).toEqual([
    { provider: "linear", type: "mine" },
    { provider: "gitlab", type: "mine" },
  ]);
});

test("a duplicate name keeps the first record", () => {
  const parsed = parseRecords('[[session]]\nname = "A"\ndescription = "first"\n[[session]]\nname = "A"\n', env);
  expect(parsed.projects.map((p) => p.description)).toEqual(["first"]);
  expect(parsed.errors).toEqual(['session "A": duplicate name, keeping the first']);
});

test("malformed TOML yields no projects and one error", () => {
  const parsed = parseRecords("[[session]\nname =", env);
  expect(parsed.projects).toEqual([]);
  expect(parsed.errors).toHaveLength(1);
  expect(parsed.errors[0]).toStartWith("malformed sessions file: ");
});

describe("repoFromRef", () => {
  test.each<{ name: string; ref: string; checkout?: string[] }>([
    { name: "a slug with a checkout", ref: "acme/api", checkout: ["home", "src", "acme", "api"] },
    { name: "a slug without one", ref: "acme/web" },
    { name: "a GitLab subgroup slug", ref: "group/sub/lint" },
    { name: "a gitlab.com-qualified slug", ref: "gitlab.com/group/api", checkout: ["home", "src", "group", "api"] },
    { name: "a self-hosted GitLab slug", ref: "git.acme.dev/group/api" },
    { name: "a github.com-qualified slug", ref: "github.com/acme/web" },
    { name: "a home-relative path", ref: "~/elsewhere" },
    { name: "an absolute path", ref: "/opt/repo" },
  ])("$name", ({ ref, checkout }) => {
    if (checkout) {
      box.mkdir(...checkout);
    }
    expect(scrub(repoFromRef(ref, env))).toMatchSnapshot();
  });
});

describe("ownerOf", () => {
  const projects = [
    makeProject({ name: "Api", repos: [{ ref: "acme/api", slug: "acme/api", host: "github", path: "/src/acme/api" }] }),
    makeProject({ name: "Home", path: "/home" }),
    makeProject({ name: "Notes", path: "/home/notes" }),
  ];

  test.each<{ name: string; at: Location; owner: string | null; match?: string }>([
    { name: "the checkout itself", at: { dir: "/src/acme/api", root: "/src/acme/api" }, owner: "Api", match: "repo" },
    { name: "a directory inside the checkout", at: { dir: "/src/acme/api/lib" }, owner: "Api", match: "repo" },
    { name: "a worktree, by its origin slug", at: { dir: "/wt/acme/api/fix", root: "/src/acme/api-clone", slug: "ACME/api" }, owner: "Api", match: "repo" },
    { name: "the deepest containing path", at: { dir: "/home/notes/today" }, owner: "Notes", match: "path" },
    { name: "a shallower path", at: { dir: "/home/other" }, owner: "Home", match: "path" },
    { name: "a sibling sharing a prefix", at: { dir: "/homework" }, owner: null },
    { name: "nothing", at: { dir: "/tmp/x", root: "/tmp/x", slug: "acme/web" }, owner: null },
  ])("$name", ({ at, owner, match }) => {
    const found = ownerOf(projects, at);
    expect(found?.project.name ?? null).toBe(owner);
    if (match !== undefined) {
      expect(found?.match).toBe(match);
    }
  });
});
