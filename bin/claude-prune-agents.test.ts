import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentPrs, classifyAgent, classifySession, formatAge, NO_PR_QUIET, parseAgentState, parseArguments, plural, PR_QUIET, prDisplay, run, summaryLine, summaryPrRefs } from "./claude-prune-agents";
import type { Forge, Pr, Session } from "./claude-prune-agents";
import { columnize } from "#columns";

const SCRIPT = join(import.meta.dir, "claude-prune-agents");

describe("classifyAgent", () => {
  // PR states -> action and reason. The empty set is the agent with no
  // discoverable PR, which is reported and never auto-removed.
  test.each<{ states: string[]; action: string; reason: string }>([
    { states: [], action: "skip", reason: "no PRs" },
    { states: ["OPEN"], action: "keep", reason: "open PR" },
    // One open PR outranks any number of terminal ones: work is still in flight.
    { states: ["MERGED", "OPEN"], action: "keep", reason: "open PR" },
    { states: ["MERGED"], action: "stale", reason: "merged" },
    { states: ["MERGED", "MERGED"], action: "stale", reason: "merged" },
    // Closed-unmerged does not block, so a terminal mix is still removable.
    { states: ["MERGED", "CLOSED"], action: "stale", reason: "merged, closed" },
    { states: ["CLOSED"], action: "stale", reason: "closed" },
    // A failed lookup blocks removal: the PR behind it may well be open, so it
    // must not be classified away by whatever else did resolve.
    { states: ["ERROR"], action: "keep", reason: "PR lookup failed" },
    { states: ["MERGED", "ERROR"], action: "keep", reason: "PR lookup failed" },
    { states: ["OPEN", "ERROR"], action: "keep", reason: "open PR" },
    // An unmodeled state can never delete an agent.
    { states: ["DRAFTED"], action: "keep", reason: "unknown PR state" },
    { states: ["MERGED", "DRAFTED"], action: "stale", reason: "merged" },
  ])("[$states] -> $action ($reason)", ({ states, action, reason }) => {
    expect(classifyAgent(states)).toEqual({ action, reason });
  });

  // The shell tested membership by substring containment on the joined argument
  // list, so a state carrying a space around a keyword matched it.
  test("matches a state as a whole value, not as a substring", () => {
    expect(classifyAgent(["NOT OPEN YET"])).toEqual({ action: "keep", reason: "unknown PR state" });
  });
});

describe("classifySession", () => {
  const saved = { path: "/w", clean: true, backedUp: true };
  const session = (fields: Partial<Session>): Session => ({
    kind: "interactive",
    states: ["OPEN"],
    quiet: PR_QUIET,
    tree: saved,
    ...fields,
  });

  test.each<{ name: string; fields: Partial<Session>; action: string; reason: string }>([
    { name: "an open PR holding everything", fields: {}, action: "stale", reason: "open PR, pushed" },
    { name: "a background agent's open PR", fields: { kind: "background" }, action: "stale", reason: "open PR, pushed" },
    { name: "an open PR whose tree is gone", fields: { tree: undefined }, action: "stale", reason: "open PR, pushed" },
    { name: "a merged PR with squashed commits", fields: { states: ["MERGED"], tree: { ...saved, backedUp: false } }, action: "stale", reason: "merged" },
    { name: "no PR after three quiet days", fields: { states: [], quiet: NO_PR_QUIET }, action: "stale", reason: "nothing unpushed" },
    { name: "no PR after one quiet day", fields: { states: [] }, action: "keep", reason: "recently active" },
    { name: "a message within the day", fields: { quiet: PR_QUIET - 1 }, action: "keep", reason: "open PR, recently active" },
    { name: "an unreadable transcript", fields: { quiet: undefined }, action: "keep", reason: "open PR, last message unknown" },
    { name: "uncommitted changes", fields: { tree: { ...saved, clean: false } }, action: "keep", reason: "open PR, uncommitted changes" },
    { name: "uncommitted changes on merged work", fields: { states: ["MERGED"], tree: { ...saved, clean: false } }, action: "stale", reason: "merged" },
    { name: "unpushed commits", fields: { tree: { ...saved, backedUp: false } }, action: "keep", reason: "open PR, unpushed commits" },
    { name: "unpushed commits and no PR", fields: { states: [], quiet: NO_PR_QUIET, tree: { ...saved, backedUp: false } }, action: "keep", reason: "unpushed commits" },
    { name: "a failed lookup", fields: { states: ["ERROR"] }, action: "keep", reason: "PR lookup failed" },
    { name: "a failed lookup beside an open PR", fields: { states: ["OPEN", "ERROR"] }, action: "keep", reason: "open PR" },
    { name: "an unmodeled state", fields: { states: ["DRAFTED"] }, action: "keep", reason: "unknown PR state" },
    // `claude rm` judges the tree itself, so landed agents go as they always did.
    { name: "a landed agent just finished", fields: { kind: "background", states: ["MERGED"], quiet: 0 }, action: "stale", reason: "merged" },
    { name: "an agent with no PR", fields: { kind: "background", states: [], quiet: NO_PR_QUIET }, action: "skip", reason: "no PRs" },
  ])("$name -> $action", ({ fields, action, reason }) => {
    expect(classifySession(session(fields))).toEqual({ action, reason });
  });
});

describe("formatAge", () => {
  test.each<[number, string]>([
    [0, "0m"],
    [59, "0m"],
    [60, "1m"],
    [3599, "59m"],
    [3600, "1h"],
    [86_399, "23h"],
    [86_400, "1d"],
    [86_400 * 30, "30d"],
    // A future timestamp truncates toward zero, same as zsh integer division.
    [-60, "-1m"],
  ])("%p seconds reads as %p", (secs, expected) => {
    expect(formatAge(secs)).toBe(expected);
  });
});

describe("summaryPrRefs", () => {
  test("takes the repo of a URL reference from the URL itself", () => {
    const summary = "see https://github.com/other/repo/pull/12 for the fix";
    expect(summaryPrRefs(summary, "own/repo")).toEqual([{ slug: "other/repo", number: "12" }]);
  });

  test("resolves a bare reference against the agent's own repo", () => {
    expect(summaryPrRefs("shipped as PR #77", "own/repo")).toEqual([
      { slug: "own/repo", number: "77" },
    ]);
  });

  // A bare number against the wrong repo would resolve to an unrelated PR.
  test("drops bare references when the agent has no repo", () => {
    expect(summaryPrRefs("shipped as PR #77", "")).toEqual([]);
  });

  test("keeps URL references when the agent has no repo", () => {
    expect(summaryPrRefs("github.com/other/repo/pull/12", "")).toEqual([
      { slug: "other/repo", number: "12" },
    ]);
  });

  // URL references come first, then bare ones, each in summary order, and the
  // order reaches the PRS column.
  test("orders URL references ahead of bare ones", () => {
    expect(summaryPrRefs("#1 github.com/a/b/pull/2 #3", "own/repo")).toEqual([
      { slug: "a/b", number: "2" },
      { slug: "own/repo", number: "1" },
      { slug: "own/repo", number: "3" },
    ]);
  });

  test("finds nothing in a summary with no references", () => {
    expect(summaryPrRefs("nothing to see", "own/repo")).toEqual([]);
  });

  test("ignores GitLab references for a GitHub agent", () => {
    expect(summaryPrRefs("MR !12 and gitlab.com/g/p/-/merge_requests/3", "own/repo")).toEqual([]);
  });
});

describe("summaryPrRefs on GitLab", () => {
  test.each<{ name: string; summary: string; slug: string; expected: { slug: string; number: string }[] }>([
    { name: "a bare ref", summary: "MR !1454 merged", slug: "g/app/api", expected: [{ slug: "g/app/api", number: "1454" }] },
    { name: "a ref naming the own project", summary: "api!1451 is ready", slug: "g/app/api", expected: [{ slug: "g/app/api", number: "1451" }] },
    { name: "a ref naming a sibling project", summary: "next: tenants!403", slug: "g/app/api", expected: [{ slug: "g/app/tenants", number: "403" }] },
    { name: "a ref with a full path", summary: "g/infra/obs!28 green", slug: "g/app/api", expected: [{ slug: "g/infra/obs", number: "28" }] },
    {
      name: "a merge request URL",
      summary: "https://gitlab.com/g/infra/obs/-/merge_requests/28",
      slug: "g/app/api",
      expected: [{ slug: "g/infra/obs", number: "28" }],
    },
    { name: "an issue ref", summary: "closes #12", slug: "g/app/api", expected: [] },
    { name: "a bare ref with no repo", summary: "MR !7", slug: "", expected: [] },
    { name: "a full path with no repo", summary: "g/infra/obs!28", slug: "", expected: [{ slug: "g/infra/obs", number: "28" }] },
  ])("resolves $name", ({ summary, slug, expected }) => {
    expect(summaryPrRefs(summary, slug, "gitlab")).toEqual(expected);
  });
});

describe("prDisplay", () => {
  test.each<{ name: string; prs: Pr[]; sigil?: string; expected: string }>([
    { name: "renders a single dash for no PRs", prs: [], expected: "-" },
    {
      name: "lowercases the state beside the number",
      prs: [{ number: "1", state: "MERGED" }],
      expected: "#1 merged",
    },
    {
      name: "names a failed lookup rather than a number",
      prs: [
        { number: "-", state: "ERROR" },
        { number: "77", state: "MERGED" },
      ],
      expected: "lookup failed, #77 merged",
    },
    {
      name: "prefixes a GitLab MR with its sigil",
      prs: [{ number: "5", state: "MERGED" }],
      sigil: "!",
      expected: "!5 merged",
    },
  ])("$name", ({ prs, sigil, expected }) => {
    expect(prDisplay(prs, sigil)).toBe(expected);
  });
});

describe("columnize", () => {
  test("pads every column but the last to its widest cell", () => {
    expect(columnize([["a", "bb", "c"], ["longer", "b", "cc"]])).toEqual([
      "a       bb  c",
      "longer  b   cc",
    ]);
  });

  // BSD column collapses adjacent delimiters, so an agent with no name shifted
  // every later column of its row one place left.
  test("keeps an empty cell as a blank column", () => {
    expect(columnize([["id", "", "age"], ["longer", "name", "age"]])).toEqual([
      "id            age",
      "longer  name  age",
    ]);
  });

  // One row is one line, which jq's @tsv held to and an agent's self-chosen name
  // does not. A name carrying a newline otherwise splits its row in two, and the
  // picker reads its selection back by whole label.
  test("keeps a cell holding a control character on one line", () => {
    expect(columnize([["id", "two\nlines\there", "age"]])).toEqual([
      String.raw`id  two\nlines\there  age`,
    ]);
  });

  test("escapes a backslash so the escaping is reversible", () => {
    expect(columnize([["id", String.raw`back\slash`]])).toEqual([String.raw`id  back\\slash`]);
  });
});

describe("plural", () => {
  test.each<[number, string]>([
    [0, "0 agents"],
    [1, "1 agent"],
    [2, "2 agents"],
  ])("%p renders as %p", (n, expected) => {
    expect(plural(n, "agent")).toBe(expected);
  });
});

describe("summaryLine", () => {
  const none = { agents: 0, sessions: 0, kept: 0, skipped: 0, failed: 0 };

  test.each<{ name: string; line: string; expected: string }>([
    {
      name: "names only the count when nothing else happened",
      line: summaryLine({ ...none, agents: 1 }, false),
      expected: "1 agent removed",
    },
    {
      name: "appends the notes in a fixed order",
      line: summaryLine({ ...none, agents: 2, kept: 2, skipped: 1, failed: 3 }, true),
      expected: "2 agents removable (2 kept, 1 skipped: no PRs, 3 failed)",
    },
    {
      name: "omits a note whose count is zero",
      line: summaryLine({ ...none, skipped: 1 }, false),
      expected: "0 agents removed (1 skipped: no PRs)",
    },
    {
      name: "counts ended sessions apart from agents",
      line: summaryLine({ ...none, agents: 1, sessions: 2 }, false),
      expected: "1 agent removed, 2 sessions ended",
    },
    {
      name: "says what a dry run would end",
      line: summaryLine({ ...none, sessions: 1 }, true),
      expected: "0 agents removable, 1 session to end",
    },
  ])("$name", ({ line, expected }) => {
    expect(line).toBe(expected);
  });
});

describe("parseAgentState", () => {
  test("joins the detail and the result with a single space", () => {
    expect(parseAgentState('{"worktreePath":"/w","detail":"a","output":{"result":"b"}}')).toEqual({
      worktreePath: "/w",
      summary: "a b",
    });
  });

  test.each<{ name: string; text: string }>([
    { name: "unparseable state", text: "{" },
    { name: "state that is not an object", text: "[]" },
  ])("leaves both empty for an $name", ({ text }) => {
    expect(parseAgentState(text)).toEqual({ worktreePath: "", summary: "" });
  });

  // jq failed on the whole expression here, leaving the summary empty rather
  // than failing the run.
  test("leaves the summary empty when output is not an object", () => {
    expect(parseAgentState('{"worktreePath":"/w","detail":"a","output":"done"}')).toEqual({
      worktreePath: "/w",
      summary: "",
    });
  });

  test("defaults a missing field to empty", () => {
    expect(parseAgentState("{}")).toEqual({ worktreePath: "", summary: " " });
  });
});

describe("parseArguments", () => {
  test.each<{ args: string[]; dryRun: boolean; force: boolean }>([
    { args: [], dryRun: false, force: false },
    { args: ["-n"], dryRun: true, force: false },
    { args: ["--dry-run"], dryRun: true, force: false },
    { args: ["-f"], dryRun: false, force: true },
    { args: ["--force"], dryRun: false, force: true },
    { args: ["--force", "--force"], dryRun: false, force: true },
    { args: ["--force", "--dry-run"], dryRun: true, force: true },
  ])("reads $args", ({ args, dryRun, force }) => {
    expect(parseArguments(args)).toEqual({ kind: "run", flags: { dryRun, force } });
  });

  // Answered in argument order, so a run that also asked for help does nothing.
  test("answers help wherever it appears", () => {
    expect(parseArguments(["--force", "--help"])).toEqual({ kind: "help" });
    expect(parseArguments(["-h"])).toEqual({ kind: "help" });
  });

  // No clustering, no `--flag=value`, no `--` terminator, and no positionals.
  test.each(["--nope", "-fn", "--force=yes", "--", "extra"])("refuses %p", (arg) => {
    expect(parseArguments(["--dry-run", arg])).toEqual({ kind: "unknown", arg });
  });
});

describe("agentPrs", async () => {
  function forgeStub(overrides: Partial<Forge> = {}): Forge {
    return {
      host: "github",
      slug: async () => "own/repo",
      branchPrs: async () => ({ status: 0, stdout: "" }),
      refState: async () => "",
      ...overrides,
    };
  }

  test("skips the branch query when there is no branch", async () => {
    let queried = false;
    const forge = forgeStub({
      branchPrs: async () => {
        queried = true;
        return { status: 0, stdout: "" };
      },
    });
    expect(await agentPrs(forge, "own/repo", "", "")).toEqual([]);
    expect(queried).toBe(false);
  });

  test("skips the branch query when there is no repo", async () => {
    let queried = false;
    const forge = forgeStub({
      branchPrs: async () => {
        queried = true;
        return { status: 0, stdout: "" };
      },
    });
    expect(await agentPrs(forge, "", "a-branch", "")).toEqual([]);
    expect(queried).toBe(false);
  });

  // A failed query and a branch with genuinely no PR are both empty output, and
  // only the status separates them. Reading the failure as "no PRs" would hide
  // an open PR and let the agent classify as stale.
  test("turns a failed branch query into a blocking ERROR", async () => {
    const forge = forgeStub({ branchPrs: async () => ({ status: 1, stdout: "" }) });
    expect(await agentPrs(forge, "own/repo", "a-branch", "")).toEqual([{ number: "-", state: "ERROR" }]);
  });

  test("reads a branch with no PR as no PR", async () => {
    expect(await agentPrs(forgeStub(), "own/repo", "a-branch", "")).toEqual([]);
  });

  test("resolves each row of the branch query", async () => {
    const forge = forgeStub({ branchPrs: async () => ({ status: 0, stdout: "1\tMERGED\tabc\n2\tOPEN\n" }) });
    expect(await agentPrs(forge, "own/repo", "a-branch", "")).toEqual([
      { number: "1", state: "MERGED", head: "abc" },
      { number: "2", state: "OPEN" },
    ]);
  });

  // The branch results seed the seen set, so a PR found both ways is resolved
  // and counted once.
  test("resolves a PR found both ways only once", async () => {
    const views: string[] = [];
    const forge = forgeStub({
      branchPrs: async () => ({ status: 0, stdout: "77\tMERGED\n" }),
      refState: async (slug, number) => {
        views.push(`${slug}#${number}`);
        return "MERGED";
      },
    });
    expect(await agentPrs(forge, "own/repo", "a-branch", "shipped #77 and #77")).toEqual([
      { number: "77", state: "MERGED" },
    ]);
    expect(views).toEqual([]);
  });

  // Refs that fail to resolve are issue numbers and another repo's numbering as
  // often as they are outages, so they are dropped rather than blocking.
  test("drops a reference that resolves to nothing", async () => {
    const forge = forgeStub({ refState: async () => "" });
    expect(await agentPrs(forge, "own/repo", "", "closes #4")).toEqual([]);
  });

  test("reads only !<n> refs for a GitLab repo", async () => {
    const views: string[] = [];
    const forge = forgeStub({
      host: "gitlab",
      refState: async (slug, number) => {
        views.push(`${slug}!${number}`);
        return "MERGED";
      },
    });
    expect(await agentPrs(forge, "g/app/api", "", "MR !7, issue #8")).toEqual([{ number: "7", state: "MERGED" }]);
    expect(views).toEqual(["g/app/api!7"]);
  });

  test("orders branch results ahead of summary references", async () => {
    const forge = forgeStub({
      branchPrs: async () => ({ status: 1, stdout: "" }),
      refState: async () => "MERGED",
    });
    expect(await agentPrs(forge, "own/repo", "a-branch", "shipped as PR #77")).toEqual([
      { number: "-", state: "ERROR" },
      { number: "77", state: "MERGED" },
    ]);
  });
});

// Stubs answer the probe first, so a stub that failed to shadow the real binary
// is caught before an example lets the program spawn one. `claude rm` against a
// real agent would destroy a worktree.
const PROBE = `[ "$1" = "--prune-probe" ] && { printf 'stub\\n'; exit 0; }\n`;

const CLAUDE_STUB = `#!/bin/sh
${PROBE}case "$1" in
  agents) /bin/cat "$AGENTS_JSON" ;;
  rm)
    printf 'rm %s\\n' "$2" >> "$CLAUDE_RM_LOG"
    printf 'rm noise on stdout\\n'
    printf 'rm noise on stderr\\n' >&2
    /bin/cat >> "$CLAUDE_RM_STDIN"
    exit "\${CLAUDE_RM_EXIT:-0}"
    ;;
esac
exit 0
`;

// `repo view` names the repo, `pr list` resolves a branch, `pr view` resolves a
// bare ref. An unknown branch or number prints nothing, as real gh does for a
// branch or a ref with no PR. flaky-branch exits nonzero with empty output, as
// real gh does on an auth, rate-limit, or network error.
const GH_STUB = `#!/bin/sh
${PROBE}printf '%s\\n' "$*" >> "$GH_LOG"
case "$1 $2" in
  "repo view") [ -n "\${GH_NO_SLUG:-}" ] || printf 'test/repo\\n' ;;
  "pr view") [ "$3" = "77" ] && printf 'MERGED\\n' ;;
  "pr list")
    case "$*" in
      *merged-branch*) printf '1\\tMERGED\\n' ;;
      *open-branch*) printf '2\\tOPEN\\t%s\\n' "\${GH_HEAD:-}" ;;
      *flaky-branch*) exit 1 ;;
    esac
    ;;
esac
exit 0
`;

// `mr list` resolves a branch, `mr view` resolves a ref. glab answers in JSON.
const GLAB_STUB = `#!/bin/sh
${PROBE}printf '%s\\n' "$*" >> "$GLAB_LOG"
case "$1 $2" in
  "mr list")
    case "$*" in
      *merged-mr*) printf '[{"iid":5,"state":"merged"}]\\n' ;;
      *open-mr*) printf '[{"iid":6,"state":"opened"}]\\n' ;;
      *) printf '[]\\n' ;;
    esac
    ;;
  "mr view") [ "$3" = "9" ] && printf '{"state":"merged"}\\n' || exit 1 ;;
esac
exit 0
`;

// choose records the labels it was fed and echoes back the lines matching
// $GUM_PICK, so an unset pick is the esc that selects nothing.
const GUM_STUB = `#!/bin/sh
${PROBE}printf '%s\\n' "$*" >> "$GUM_LOG"
case "$1" in
  choose)
    input=$(/bin/cat)
    printf '%s\\n' "$input" > "$GUM_CHOOSE_INPUT"
    [ -n "\${GUM_PICK:-}" ] && printf '%s\\n' "$input" | /usr/bin/grep -E -- "$GUM_PICK"
    ;;
esac
exit 0
`;

const AGENTS = (repo: string, sandbox: string) => [
  { id: "merged01", cwd: repo, kind: "background", startedAt: 1, name: "merged agent", state: "done" },
  { id: "open0001", cwd: repo, kind: "background", startedAt: 1, name: "open agent", state: "done" },
  { id: "bare0001", cwd: repo, kind: "background", startedAt: 1, name: "bare ref agent", state: "done" },
  {
    id: "lost0001",
    cwd: join(sandbox, "gone"),
    kind: "background",
    startedAt: 1,
    name: "lost agent",
    state: "done",
  },
  { id: "flaky001", cwd: repo, kind: "background", startedAt: 1, name: "flaky agent", state: "done" },
  { id: "working1", cwd: repo, kind: "background", startedAt: 1, name: "busy agent", state: "working" },
  { pid: 123, cwd: repo, kind: "interactive", startedAt: 1, name: "live session", status: "idle" },
];

const environment = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
};

let sandbox: string;
let stubs: string;
let nogum: string;
let repo: string;

function writeStub(dir: string, name: string, script: string): void {
  const path = join(dir, name);
  writeFileSync(path, script);
  chmodSync(path, 0o755);
}

function writeState(id: string, worktreePath: string, detail: string): void {
  const dir = join(sandbox, ".claude", "jobs", id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "state.json"),
    JSON.stringify({ worktreePath, detail, output: { result: "" } }),
  );
}

function writeAgents(agents: unknown): void {
  const payload = typeof agents === "string" ? agents : JSON.stringify(agents);
  writeFileSync(join(sandbox, "agents.json"), payload);
}

function removalLog(): string {
  return readFileSync(join(sandbox, "removed.log"), "utf8");
}

function rmStdin(): string {
  try {
    return readFileSync(join(sandbox, "rm.stdin"), "utf8");
  } catch {
    return "";
  }
}

function gumLog(): string {
  try {
    return readFileSync(join(sandbox, "gum.log"), "utf8");
  } catch {
    return "";
  }
}

function ghCalls(): string[] {
  try {
    return readFileSync(join(sandbox, "gh.log"), "utf8").split("\n").filter(Boolean);
  } catch {
    return [];
  }
}

function probe(command: string): void {
  const result = Bun.spawnSync({
    cmd: [command, "--prune-probe"],
    env: process.env,
    stdin: "ignore",
  });
  if (result.stdout.toString().trim() !== "stub") {
    throw new Error(`${command} resolved to ${Bun.which(command, { PATH: process.env.PATH })}`);
  }
}

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), "claude-prune-agents-"));
  stubs = join(sandbox, "stub");
  nogum = join(sandbox, "nogum");
  repo = join(sandbox, "repo");
  mkdirSync(stubs);
  mkdirSync(nogum);
  mkdirSync(join(repo, ".worktrees"), { recursive: true });

  // The program reads each agent's summary from $HOME/.claude/jobs/<id>/state.json.
  process.env.HOME = sandbox;
  process.env.AGENTS_JSON = join(sandbox, "agents.json");
  process.env.CLAUDE_RM_LOG = join(sandbox, "removed.log");
  process.env.GH_LOG = join(sandbox, "gh.log");
  process.env.GLAB_LOG = join(sandbox, "glab.log");
  process.env.GUM_LOG = join(sandbox, "gum.log");
  process.env.GUM_CHOOSE_INPUT = join(sandbox, "choose.in");
  process.env.CLAUDE_RM_STDIN = join(sandbox, "rm.stdin");
  delete process.env.GUM_PICK;
  delete process.env.CLAUDE_RM_EXIT;
  delete process.env.GH_NO_SLUG;
  writeFileSync(process.env.CLAUDE_RM_LOG, "");
  writeFileSync(process.env.CLAUDE_RM_STDIN, "");

  for (const [name, script] of [
    ["claude", CLAUDE_STUB],
    ["gh", GH_STUB],
    ["glab", GLAB_STUB],
    ["gum", GUM_STUB],
  ] as const) {
    writeStub(stubs, name, script);
    // The no-gum PATH holds everything the program needs except gum, so its
    // absence cannot be shadowed by a real one further down the machine's PATH.
    if (name !== "gum") {
      writeStub(nogum, name, script);
    }
  }

  // merged01 worked in a worktree, so its branch resolves a merged PR.
  // open0001's branch resolves an open PR. bare0001 has no worktree and a
  // summary whose bare #77 ref resolves against its cwd repo. lost0001 has
  // neither a worktree nor a resolvable repo, so it has no discoverable PR.
  // flaky001's branch query fails while its summary ref still resolves to a
  // merged PR: classifying from that partial result would remove it.
  writeState("merged01", join(repo, ".worktrees", "merged-branch"), "shipped it");
  writeState("open0001", join(repo, ".worktrees", "open-branch"), "shipped it");
  writeState("bare0001", "", "shipped as PR #77");
  writeState("lost0001", "", "nothing to see");
  writeState("flaky001", join(repo, ".worktrees", "flaky-branch"), "shipped as PR #77");
  writeAgents(AGENTS(repo, sandbox));

  process.env.PATH = `${stubs}:${environment.PATH}`;
  probe("claude");
  probe("gh");
  probe("glab");
  probe("gum");
});

afterEach(() => {
  process.env.PATH = environment.PATH;
  if (environment.HOME === undefined) {
    delete process.env.HOME;
  } else {
    process.env.HOME = environment.HOME;
  }
  for (const name of [
    "AGENTS_JSON",
    "CLAUDE_RM_LOG",
    "CLAUDE_RM_EXIT",
    "GH_LOG",
    "GH_NO_SLUG",
    "GLAB_LOG",
    "GUM_LOG",
    "GUM_PICK",
    "GUM_CHOOSE_INPUT",
    "CLAUDE_RM_STDIN",
  ]) {
    delete process.env[name];
  }
  rmSync(sandbox, { recursive: true, force: true });
});

describe("run --dry-run", () => {
  test("classifies each completed agent and removes nothing", async () => {
    const outcome = await run(["--dry-run"], false);

    expect(outcome.status).toBe(0);
    expect(outcome.stdout).toContain("DECISION");
    expect(outcome.stdout).toContain("merged01");
    expect(outcome.stdout).toContain("#1 merged");
    expect(outcome.stdout).toContain("stale");
    expect(outcome.stdout).toContain("open0001");
    expect(outcome.stdout).toContain("#2 open");
    expect(outcome.stdout).toContain("keep");
    expect(outcome.stdout).toContain("no PRs");
    expect(outcome.stdout).toContain("2 agents removable (2 kept, 1 skipped: no PRs)");
    expect(removalLog()).toBe("");
  });

  // A failed branch query is empty output, same as a branch with no PR. Reading
  // it as "no PRs" would let the agent's merged summary ref carry it to stale.
  test("keeps an agent whose branch query failed", async () => {
    const outcome = await run(["--dry-run"], false);

    expect(outcome.stdout).toContain("lookup failed, #77 merged");
    expect(outcome.stdout).toMatch(/flaky001 +flaky agent +\S+ +lookup failed, #77 merged +keep/);
  });

  test("resolves a bare PR ref against the agent's own repo", async () => {
    expect((await run(["--dry-run"], false)).stdout).toContain("#77 merged");
  });

  // The worktrees are gone, so the subgroup depth of the path names GitLab.
  test("resolves a GitLab agent's merge requests through glab", async () => {
    const central = join(sandbox, ".worktrees", "group", "sub", "repo");
    writeAgents([
      { id: "glmerged", cwd: join(central, "merged-mr"), kind: "background", startedAt: 1, name: "gl merged", state: "done" },
      { id: "glopen01", cwd: join(central, "open-mr"), kind: "background", startedAt: 1, name: "gl open", state: "done" },
    ]);
    writeState("glmerged", "", "MR !5 merged, follow-up !9 merged");
    writeState("glopen01", "", "MR !6 open");

    const outcome = await run(["--dry-run"], false);

    expect(outcome.stdout).toMatch(/glmerged +gl merged +\S+ +!5 merged, !9 merged +stale +merged/);
    expect(outcome.stdout).toMatch(/glopen01 +gl open +\S+ +!6 open +keep +open PR/);
    expect(outcome.stdout).toContain("1 agent removable (1 kept)");
    expect(ghCalls()).toEqual([]);
  });

  test("leaves agents that are not done alone", async () => {
    const outcome = await run(["--dry-run"], false);

    expect(outcome.stdout).not.toContain("working1");
    expect(outcome.stdout).not.toContain("live session");
  });

  // Every discovered PR is terminal only for merged01 and bare0001, and both
  // keep and skip agents stay out of the removable count.
  test("counts only the stale agents as removable", async () => {
    expect((await run(["-n"], false)).stdout.trimEnd().split("\n").at(-1)).toBe(
      "2 agents removable (2 kept, 1 skipped: no PRs)",
    );
  });

  // The table is the whole point of the flag, so a run that meant to force sees
  // a report rather than a removal.
  test("wins over --force", async () => {
    const outcome = await run(["--dry-run", "--force"], false);

    expect(outcome.stdout).toContain("DECISION");
    expect(outcome.stdout).toContain("2 agents removable");
    expect(removalLog()).toBe("");
  });
});

// A session idle in a real worktree on an open PR, last heard from two days ago.
describe("run over an interactive session", () => {
  let child: Bun.Subprocess;

  beforeEach(() => {
    const git = (...args: string[]) => {
      const done = Bun.spawnSync({ cmd: ["git", "-c", "user.name=t", "-c", "user.email=t@t.test", "-c", "commit.gpgsign=false", ...args], stderr: "ignore" });
      return done.stdout.toString().trim();
    };
    // The session switched branches, so the directory no longer names the one it is on.
    const tree = join(sandbox, "main", ".worktrees", "topic");
    git("init", "-q", "-b", "main", join(sandbox, "main"));
    git("-C", join(sandbox, "main"), "commit", "-q", "--allow-empty", "-m", "init");
    git("-C", join(sandbox, "main"), "worktree", "add", "-q", "-b", "open-branch", tree);
    process.env.GH_HEAD = git("-C", tree, "rev-parse", "HEAD");

    child = Bun.spawn(["sleep", "30"]);
    const message = { type: "assistant", timestamp: new Date(Date.now() - 2 * PR_QUIET * 1000).toISOString() };
    const project = join(sandbox, ".claude", "projects", "-main");
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, "0f1e2d3c-4b5a.jsonl"), `${JSON.stringify(message)}\n`);
    writeAgents([
      { pid: child.pid, sessionId: "0f1e2d3c-4b5a", cwd: tree, kind: "interactive", startedAt: 1, name: "topic", status: "idle" },
    ]);
  });

  afterEach(() => {
    child.kill("SIGKILL");
    delete process.env.GH_HEAD;
  });

  test("a dry run lists it and leaves it running", async () => {
    const outcome = await run(["--dry-run"], false);

    expect(outcome.stdout).toMatch(/0f1e2d3c +topic +\S+ +#2 open +end +open PR, pushed/);
    expect(outcome.stdout).toContain("0 agents removable, 1 session to end");
    expect(child.signalCode).toBeNull();
  });

  test("ends it once its PR holds the tip", async () => {
    expect((await run(["--force"], false)).stdout).toBe("0 agents removed, 1 session ended\n");
    await child.exited;
    expect(child.signalCode).toBe("SIGTERM");
    expect(removalLog()).toBe("");
  });

  test("keeps it when the PR lacks the tip", async () => {
    process.env.GH_HEAD = "0".repeat(40);

    expect((await run(["--force"], false)).stdout).toBe("0 agents removed (1 kept)\n");
    expect(child.signalCode).toBeNull();
  });
});

describe("run --force", () => {
  test("removes every stale agent and nothing else", async () => {
    const outcome = await run(["--force"], false);

    expect(outcome.status).toBe(0);
    expect(outcome.stdout).toContain("2 agents removed");
    expect(removalLog()).toContain("rm merged01");
    expect(removalLog()).toContain("rm bare0001");
    expect(removalLog()).not.toContain("rm open0001");
    expect(removalLog()).not.toContain("rm lost0001");
    expect(removalLog()).not.toContain("rm flaky001");
  });

  test("prints no table", async () => {
    expect((await run(["--force"], false)).stdout).not.toContain("DECISION");
  });

  // A removal that failed is reported and counted, and the run still completes:
  // `claude rm` refuses when there are unpushed commits, which is a finding
  // rather than an error.
  test("reports a failed removal and still completes", async () => {
    process.env.CLAUDE_RM_EXIT = "1";

    const outcome = await run(["--force"], false);

    expect(outcome.status).toBe(0);
    expect(outcome.stdout).toContain("0 agents removed (2 kept, 1 skipped: no PRs, 2 failed)");
    expect(gumLog()).toContain(
      "log --level warn claude rm merged01 failed: rm noise on stderr",
    );
  });

  // Calling gum unconditionally answered a failed removal with `command not
  // found` on a machine that has none.
  test("warns on stderr where gum is absent", async () => {
    process.env.CLAUDE_RM_EXIT = "1";
    process.env.PATH = nogum;

    const outcome = await run(["--force"], false);

    expect(outcome.status).toBe(0);
    expect(outcome.stderr).toContain("claude rm merged01 failed: rm noise on stderr");
    expect(outcome.stdout).toContain("2 failed");
  });
});

describe("run interactive", () => {
  test("offers the stale agents preselected and removes what comes back", async () => {
    process.env.GUM_PICK = ".";

    const outcome = await run([], true);

    const offered = readFileSync(join(sandbox, "choose.in"), "utf8");
    expect(offered).toContain("merged01");
    expect(offered).toContain("bare0001");
    expect(offered).not.toContain("open0001");
    // Preselected, so enter accepts the batch and a row has to be deselected to
    // be kept. Without it the same keypress removes nothing.
    expect(gumLog()).toContain("--selected=*");
    expect(outcome.stdout).toContain("2 agents removed");
    expect(removalLog()).toContain("rm merged01");
  });

  // An agent names itself, and a name carrying a newline used to split its row
  // across two lines: gum offered two entries, neither matched the label the
  // selection is read back against, and the agent was silently never removed.
  test("removes an agent whose name holds a newline", async () => {
    const agents = AGENTS(repo, sandbox);
    writeAgents(
      agents.map((agent) =>
        "id" in agent && agent.id === "merged01" ? { ...agent, name: "merged\nagent" } : agent,
      ),
    );
    process.env.GUM_PICK = "merged01";

    const outcome = await run([], true);

    const offered = readFileSync(join(sandbox, "choose.in"), "utf8").split("\n").filter(Boolean);
    expect(offered.length).toBe(2);
    expect(outcome.stdout).toContain("1 agent removed");
    expect(removalLog()).toContain("rm merged01");
  });

  // A handful of gh calls per agent, so a terminal run shows progress. The title
  // counts the candidates rather than every agent. It reaches gum through
  // bin/spin, which is the only thing that knows whether a spinner or a log line
  // is what the terminal can render.
  test("spins over the candidate count while the scan runs", async () => {
    process.env.GUM_PICK = ".";

    await run([], true);

    expect(gumLog()).toContain("Resolving PRs for 5 agents");
  });

  // gum 2 writes its frames to stderr whether or not a terminal can interpret
  // them, so an unattended run would capture them as control characters.
  test("shows no progress where nothing renders it", async () => {
    await run(["--dry-run"], false);

    expect(gumLog()).toBe("");
  });

  test("removes only the rows that came back selected", async () => {
    process.env.GUM_PICK = "merged01";

    const outcome = await run([], true);

    expect(outcome.stdout).toContain("1 agent removed");
    expect(removalLog()).toContain("rm merged01");
    expect(removalLog()).not.toContain("rm bare0001");
  });

  // Escaping the checklist, and a gum that could not render one, both come back
  // as no selection, so nothing is removed and the run still succeeds.
  test("removes nothing when the checklist comes back empty", async () => {
    const outcome = await run([], true);

    expect(outcome.status).toBe(0);
    expect(outcome.stdout).toContain("0 agents removed (2 kept, 1 skipped: no PRs)");
    expect(removalLog()).toBe("");
  });

  // Without a checklist there is no way to approve the batch, and removing
  // nothing while reporting success would read as "nothing was stale".
  test("fails loudly when gum is absent", async () => {
    process.env.PATH = nogum;

    const outcome = await run([], true);

    expect(outcome.status).toBe(1);
    expect(outcome.stderr).toContain("gum is required");
    expect(removalLog()).toBe("");
  });

  test("fails loudly when there is no terminal to render the checklist", async () => {
    const outcome = await run([], false);

    expect(outcome.status).toBe(1);
    expect(outcome.stderr).toContain("interactive selection needs a terminal");
    expect(removalLog()).toBe("");
  });

  // The guard is reached only when something is stale, so a machine with nothing
  // to prune completes without gum and without a terminal.
  test("says nothing was removed when nothing is stale", async () => {
    writeAgents([
      { id: "open0001", cwd: repo, kind: "background", startedAt: 1, name: "open agent", state: "done" },
    ]);
    process.env.PATH = nogum;

    const outcome = await run([], false);

    expect(outcome.status).toBe(0);
    expect(outcome.stdout).toBe("0 agents removed (1 kept)\n");
  });
});

describe("run", () => {
  test.each<{ name: string; agents: string }>([
    { name: "empty output", agents: "" },
    { name: "an empty list", agents: "[]" },
  ])("reports no agents for $name", async ({ agents }) => {
    writeAgents(agents);
    expect(await run(["--dry-run"], false)).toEqual({
      status: 0,
      stdout: "no agents\n",
      stderr: "",
    });
  });

  // A claude that is missing, broken, or unauthenticated produces empty output,
  // so this machine is indistinguishable from one with no agents.
  test("reports no agents when claude cannot be run", async () => {
    process.env.PATH = join(sandbox, "empty");
    mkdirSync(process.env.PATH);

    expect(await run(["--dry-run"], false)).toEqual({
      status: 0,
      stdout: "no agents\n",
      stderr: "",
    });
  });

  test("reports no completed agents when nothing is done", async () => {
    writeAgents([
      { id: "working1", cwd: repo, kind: "background", startedAt: 1, name: "busy", state: "working" },
    ]);

    expect(await run(["--dry-run"], false)).toEqual({
      status: 0,
      stdout: "no completed agents\n",
      stderr: "",
    });
  });

  test("says so on stderr when the agent list cannot be read", async () => {
    writeAgents("{not json");

    const outcome = await run(["--dry-run"], false);

    expect(outcome.status).toBe(0);
    expect(outcome.stdout).toBe("no completed agents\n");
    expect(outcome.stderr).toContain("could not read the agent list");
  });

  test("prints the usage before asking claude anything", async () => {
    process.env.PATH = join(sandbox, "empty");
    mkdirSync(process.env.PATH);

    const outcome = await run(["--force", "--help"], false);

    expect(outcome.status).toBe(0);
    expect(outcome.stdout).toContain("Usage: claude-prune-agents [-f|--force] [-n|--dry-run]");
    expect(outcome.stdout).toContain("  -n, --dry-run  print the decision table, close nothing");
  });

  test("refuses an unknown option without scanning anything", async () => {
    const outcome = await run(["--nope"], false);

    expect(outcome).toEqual({
      status: 1,
      stdout: "",
      stderr: "claude-prune-agents: unknown option: --nope\n",
    });
    expect(ghCalls()).toEqual([]);
    expect(removalLog()).toBe("");
  });

  // The scan hits the same handful of repos repeatedly and each lookup is a
  // subprocess, so the answer is memoized for the life of the run.
  test("resolves a repo slug once per repo root", async () => {
    await run(["--dry-run"], false);

    expect(ghCalls().filter((call) => call.startsWith("repo view"))).toHaveLength(1);
  });

  // A repo root that does not exist gets no slug, so the branch query and the
  // bare-ref resolution are both skipped and the agent only ever reaches the
  // table.
  test("skips an agent whose repo root is gone", async () => {
    const outcome = await run(["--dry-run"], false);

    expect(outcome.stdout).toMatch(/lost0001 +lost agent +\S+ +- +skip +no PRs/);
  });

  // Losing the slug loses the branch query too, so nothing is discovered and
  // nothing is removable.
  test("removes nothing when no repo slug resolves", async () => {
    process.env.GH_NO_SLUG = "1";

    const outcome = await run(["--dry-run"], false);

    expect(outcome.stdout).toContain("0 agents removable (5 skipped: no PRs)");
  });
});

describe("the executable", () => {
  function spawnPrune(args: string[]) {
    return Bun.spawnSync({
      cmd: [process.execPath, SCRIPT, ...args],
      env: process.env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
  }

  test("prints the decision table and exits 0", () => {
    const prune = spawnPrune(["--dry-run"]);

    expect(prune.exitCode).toBe(0);
    expect(prune.stdout.toString()).toContain("ID");
    expect(prune.stdout.toString()).toContain("2 agents removable (2 kept, 1 skipped: no PRs)\n");
    expect(removalLog()).toBe("");
  });

  test("carries the unknown-option error on stderr and exits 1", () => {
    const prune = spawnPrune(["--nope"]);

    expect(prune.exitCode).toBe(1);
    expect(prune.stdout.toString()).toBe("");
    expect(prune.stderr.toString()).toBe("claude-prune-agents: unknown option: --nope\n");
  });

  // Through a real pipeline a write takes only what fits in the buffer and
  // exiting drops whatever is queued behind it, so a long table arrived cut
  // mid-row with the summary line gone.
  test("writes a table longer than a pipe buffer in full", () => {
    const agents = Array.from({ length: 4000 }, (_, index) => ({
      id: `agent${index.toString().padStart(4, "0")}`,
      cwd: join(sandbox, "gone"),
      kind: "background",
      startedAt: 1,
      name: `agent number ${index}`,
      state: "done",
    }));
    writeAgents(agents);

    const piped = Bun.spawnSync({
      cmd: ["/bin/sh", "-c", `'${process.execPath}' '${SCRIPT}' --dry-run | /bin/cat`],
      env: process.env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const printed = piped.stdout.toString().split("\n").filter(Boolean);

    expect(printed.length).toBe(agents.length + 2);
    expect(printed.at(-1)).toBe("0 agents removable (4000 skipped: no PRs)");
  });

  // `| head` closes the pipe as soon as it has what it wants. The shell died on
  // SIGPIPE with nothing to say, and a raised EPIPE would answer a routine look
  // at the top of the table with a stack trace.
  test("stays quiet when the reader stops early", () => {
    writeAgents(
      Array.from({ length: 4000 }, (_, index) => ({
        id: `agent${index.toString().padStart(4, "0")}`,
        cwd: join(sandbox, "gone"),
        kind: "background",
        startedAt: 1,
        name: `agent number ${index}`,
        state: "done",
      })),
    );

    const piped = Bun.spawnSync({
      cmd: ["/bin/sh", "-c", `'${process.execPath}' '${SCRIPT}' --dry-run | /usr/bin/head -3`],
      env: process.env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });

    expect(piped.stderr.toString()).toBe("");
    expect(piped.stdout.toString().split("\n").filter(Boolean).length).toBe(3);
  });

  // Its stdin so it cannot eat the keystrokes meant for the picker or block on a
  // prompt, its stdout and stderr so nothing of its own lands in the table.
  test("runs claude rm with all three streams closed", () => {
    const prune = Bun.spawnSync({
      cmd: [process.execPath, SCRIPT, "--force"],
      env: process.env,
      stdin: Buffer.from("keystrokes meant for something else\n"),
      stdout: "pipe",
      stderr: "pipe",
    });

    expect(removalLog()).toContain("rm merged01");
    expect(rmStdin()).toBe("");
    expect(prune.stdout.toString()).not.toContain("noise");
    expect(prune.stderr.toString()).not.toContain("noise");
  });
});
