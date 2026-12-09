import { describe, expect, test } from "bun:test";
import type { Project } from "#rex-project/records";
import type { Request, Worktree } from "#rex-project/sections";
import type { AgentEntry, Details } from "./details";
import { columns, renderTable, truncate } from "./table";

const HOME = "/home/me";

function makeProject(overrides: Partial<Project> = {}): Project {
  return { name: "Platform", repos: [{ ref: "acme/api", slug: "acme/api" }], sources: [], ...overrides };
}

function makeRequest(overrides: Partial<Request> = {}): Request {
  return { repo: "acme/api", kind: "pr", number: 12, title: "Add retries", url: "https://example.com/12", branch: "retries", author: "sam", draft: false, ...overrides };
}

function makeWorktree(overrides: Partial<Worktree> = {}): Worktree {
  return { repo: "acme/api", branch: "main", path: `${HOME}/src/acme/api`, main: true, ...overrides };
}

function makeAgent(overrides: Partial<AgentEntry> = {}): AgentEntry {
  return { id: "a1", name: "retries", cwd: `${HOME}/src/acme/api`, kind: "background", group: "working", status: "working", pane: null, ...overrides };
}

function makeDetails(overrides: Partial<Details> = {}): Details {
  return { project: makeProject(), sections: {}, sessionLabels: {}, errors: [], ...overrides };
}

describe("truncate", () => {
  test.each<{ name: string; text: string; width: number; out: string }>([
    { name: "fits", text: "short", width: 5, out: "short" },
    { name: "cut with an ellipsis", text: "a longer title", width: 8, out: "a longe…" },
    { name: "wide characters count double", text: "日本語のタイトル", width: 7, out: "日本語…" },
  ])("$name", ({ text, width, out }) => {
    expect(truncate(text, width)).toBe(out);
  });
});

describe("columns", () => {
  test("shrinks only the flex column to fit the width", () => {
    const lines = columns([["#1", "a title long enough to need cutting down", "branch"], ["#22", "short", "b"]], 40, 1);
    expect(lines).toEqual(["  #1   a title long enough to n…  branch", "  #22  short                      b"]);
    for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(40);
  });
});

describe("renderTable", () => {
  test("a project with no session, an empty section, and errors", () => {
    const details = makeDetails({
      project: makeProject({ path: `${HOME}/work`, description: "Payments platform" }),
      sections: {
        session: { data: null, errors: [] },
        requests: { data: [makeRequest({ title: "Retry failed webhooks with exponential backoff and jitter", draft: true })], errors: [] },
        worktrees: { data: [makeWorktree(), makeWorktree({ branch: null, path: "/tmp/x", main: false })], errors: [] },
        sources: { data: [], errors: [{ target: "linear:team:PAY", message: "linear is not installed" }] },
        agents: {
          data: [makeAgent(), makeAgent({ name: "review", status: "needs input", pane: { session: "session:p", block: "block:1" } })],
          errors: [],
        },
      },
      sessionLabels: { "session:p": "Platform" },
    });
    expect(renderTable(details, 48, HOME)).toMatchInlineSnapshot(`
      "Platform · not running · ~/work · acme/api
      Payments platform

      Requests (1)
        #12  Retry failed webhooks wi…  retries  draft

      Worktrees (2)
        main        ~/src/acme/api  main
        (detached)  /tmp/x

      Sources: none

      Agents (2)
        retries   working      background
        review    needs input  Platform

      Errors (1)
        sources: linear:team:PAY: linear is not installed
      "
    `);
  });
});
