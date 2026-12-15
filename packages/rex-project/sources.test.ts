import { expect, test } from "bun:test";
import type { Exec } from "#rex-project/exec";
import type { Source } from "#rex-project/records";
import type { Json } from "#json";
import { sourcesSection } from "#rex-project/sources";

// An exec that answers each command by its first words and records what it ran.
function fakeExec(answers: Record<string, Json>): { exec: Exec; ran: string[][] } {
  const ran: string[][] = [];
  const exec: Exec = async (argv) => {
    ran.push([...argv]);
    const key = Object.keys(answers).find((prefix) => argv.join(" ").startsWith(prefix));
    if (key === undefined) {
      return { code: 1, stdout: "", stderr: `unexpected ${argv.join(" ")}` };
    }
    return { code: 0, stdout: JSON.stringify(answers[key]), stderr: "" };
  };
  return { exec, ran };
}

const mr = (iid: number, branch: string) => ({
  title: `MR ${iid}`,
  web_url: `https://gitlab.com/group/api/-/merge_requests/${iid}`,
  state: "opened",
  references: { full: `group/api!${iid}` },
  source_branch: branch,
});

test("a GitLab mine source lists authored and reviewing MRs once each, with repo and branch", async () => {
  const { exec, ran } = fakeExec({
    "glab api --hostname git.example.com user": { username: "ben" },
    "glab api --hostname git.example.com merge_requests?scope=created_by_me": [mr(1, "one"), mr(2, "two")],
    "glab api --hostname git.example.com merge_requests?scope=all": [mr(2, "two"), mr(3, "three")],
  });
  const source: Source = { provider: "gitlab", type: "mine", hostname: "git.example.com" };
  const { data, errors } = await sourcesSection(exec, [source]);
  expect(errors).toEqual([]);
  expect(data.map((item) => [item.id, item.repo, item.branch])).toEqual([
    ["group/api!1", "group/api", "one"],
    ["group/api!2", "group/api", "two"],
    ["group/api!3", "group/api", "three"],
  ]);
  expect(ran.at(-1)?.at(-1)).toContain("reviewer_username=ben");
});

test("a Linear mine source asks for the viewer's assigned issues without variables", async () => {
  const issue = { identifier: "ENG-1", title: "Do it", url: "https://linear.app/a/issue/ENG-1", state: { name: "Todo" } };
  const { exec, ran } = fakeExec({ "linear api": { data: { viewer: { assignedIssues: { nodes: [issue] } } } } });
  const { data } = await sourcesSection(exec, [{ provider: "linear", type: "mine" }]);
  expect(data).toEqual([{ source: "linear:mine", kind: "issue", id: "ENG-1", title: "Do it", url: issue.url, state: "Todo" }]);
  expect(ran[0]).not.toContain("--variables-json");
});

test("a GitHub search keeps a pull request's head branch and skips nodes it can't read", async () => {
  const pr = {
    __typename: "PullRequest",
    number: 4,
    title: "Fix",
    url: "https://github.com/o/r/pull/4",
    state: "OPEN",
    repository: { nameWithOwner: "o/r" },
    assignees: { nodes: [{ login: "ben" }] },
    headRefName: "fix-it",
  };
  const { exec } = fakeExec({ "gh api graphql": { data: { search: { nodes: [pr, { __typename: "Discussion" }] } } } });
  const { data } = await sourcesSection(exec, [{ provider: "github", type: "search", id: "is:open author:@me" }]);
  expect(data).toEqual([
    { source: "github:search:is:open author:@me", kind: "pr", id: "o/r#4", title: "Fix", url: pr.url, state: "open", assignee: "ben", repo: "o/r", branch: "fix-it" },
  ]);
});
