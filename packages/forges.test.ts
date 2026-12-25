import { describe, expect, test } from "bun:test";
import { gitlabState, mrRows, parseRemote, slugHost } from "#forges";

describe("parseRemote", () => {
  test.each<{ url: string; expected: unknown }>([
    { url: "git@gitlab.com:g/app/api.git\n", expected: { host: "gitlab", slug: "g/app/api" } },
    { url: "https://gitlab.com/g/app/api", expected: { host: "gitlab", slug: "g/app/api" } },
    { url: "git@github.com:owner/repo.git", expected: { host: "github", slug: "owner/repo" } },
    { url: "https://github.com/owner/repo.git", expected: { host: "github", slug: "owner/repo" } },
    { url: "ssh://git@gitlab.example.com:2222/g/p.git", expected: { host: "gitlab", slug: "g/p" } },
    { url: "git@bitbucket.org:owner/repo.git", expected: undefined },
    { url: "", expected: undefined },
  ])("reads $url", ({ url, expected }) => {
    expect(parseRemote(url)).toEqual(expected);
  });
});

describe("slugHost", () => {
  test.each<{ slug: string; host: string }>([
    { slug: "owner/repo", host: "github" },
    { slug: "group/sub/repo", host: "gitlab" },
  ])("$slug is on $host", ({ slug, host }) => {
    expect(slugHost(slug)).toBe(host);
  });
});

describe("gitlabState", () => {
  test.each<{ state: unknown; expected: string }>([
    { state: "opened", expected: "OPEN" },
    // A locked MR is mid-merge and still blocks removal.
    { state: "locked", expected: "OPEN" },
    { state: "merged", expected: "MERGED" },
    { state: "closed", expected: "CLOSED" },
    { state: "drafted", expected: "DRAFTED" },
    { state: 3, expected: "" },
  ])("$state reads as $expected", ({ state, expected }) => {
    expect(gitlabState(state)).toBe(expected);
  });
});

describe("mrRows", () => {
  test("renders each MR as a number and state row", () => {
    expect(mrRows('[{"iid":5,"state":"merged","sha":"abc"},{"iid":6,"state":"opened"},{"id":1}]')).toBe("5\tMERGED\tabc\n6\tOPEN\n");
  });

  test.each(["not json", '{"iid":5}'])("reports %p as unreadable", (text) => {
    expect(mrRows(text)).toBeUndefined();
  });
});
