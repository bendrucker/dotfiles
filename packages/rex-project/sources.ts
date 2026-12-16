// Items from a project's sources: Linear containers, GitHub searches, GitLab
// projects or groups, and each forge's items for the signed-in user.

import { z } from "zod";
import { output } from "#rex-project/exec";
import type { Exec } from "#rex-project/exec";
import type { Source } from "#rex-project/records";
import { gather, json, sourceLabel } from "#rex-project/sections";
import type { Section } from "#rex-project/sections";
import type { Json } from "#json";

export interface Item {
  source: string;
  provider: Source["provider"];
  kind: "issue" | "pr" | "mr";
  id: string;
  title: string;
  url: string;
  state?: string;
  assignee?: string;
  /** The forge project a PR or MR belongs to, as an origin slug. */
  repo?: string;
  /** A PR's or MR's head branch. */
  branch?: string;
}

// An item as a provider lists it, before sourcesSection adds the provider.
type Found = Omit<Item, "provider">;

const NODE = "identifier title url state { name } assignee { displayName }";
const NODES = `nodes { ${NODE} }`;
const OPEN = 'state: { type: { nin: ["completed", "canceled"] } }';

type LinearSource = Extract<Source, { provider: "linear" }>;

const LINEAR_QUERIES: Record<LinearSource["type"], string> = {
  project: `query($id: String!) { project(id: $id) { issues(first: 50, filter: { ${OPEN} }) { ${NODES} } } }`,
  issue: `query($id: String!) { issue(id: $id) { ${NODE} children(first: 50, filter: { ${OPEN} }) { ${NODES} } } }`,
  team: `query($id: String!) { issues(first: 50, filter: { team: { key: { eqIgnoreCase: $id } }, ${OPEN} }) { ${NODES} } }`,
  view: `query($id: String!) { customView(id: $id) { issues(first: 50, filter: { ${OPEN} }) { ${NODES} } } }`,
  mine: `query { viewer { assignedIssues(first: 50, filter: { state: { type: { in: ["started", "unstarted"] } } }) { ${NODES} } } }`,
};

const LinearIssue = z.object({
  identifier: z.string(),
  title: z.string(),
  url: z.string(),
  state: z.object({ name: z.string() }).nullish(),
  assignee: z.object({ displayName: z.string() }).nullish(),
});
const Connection = z.object({ nodes: z.array(LinearIssue) });

const LinearResponse = z.object({
  data: z
    .object({
      project: z.object({ issues: Connection }).nullish(),
      issue: LinearIssue.extend({ children: Connection }).nullish(),
      issues: Connection.nullish(),
      customView: z.object({ issues: Connection }).nullish(),
      viewer: z.object({ assignedIssues: Connection }).nullish(),
    })
    .nullish(),
  errors: z.array(z.object({ message: z.string() })).nullish(),
});

function linearIssues(response: z.infer<typeof LinearResponse>): z.infer<typeof LinearIssue>[] {
  const data = response.data ?? {};
  if (data.issue != null) {
    return [data.issue, ...data.issue.children.nodes];
  }
  return (data.project?.issues ?? data.customView?.issues ?? data.issues ?? data.viewer?.assignedIssues)?.nodes ?? [];
}

function tryJson(text: string): Json | undefined {
  try {
    return json(text);
  } catch {
    return undefined;
  }
}

async function linearItems(exec: Exec, source: LinearSource): Promise<Found[]> {
  const workspace = source.workspace === undefined ? [] : ["--workspace", source.workspace];
  const variables = source.type === "mine" ? [] : ["--variables-json", JSON.stringify({ id: source.id })];
  const result = await exec(["linear", ...workspace, "api", LINEAR_QUERIES[source.type], ...variables]);
  const parsed = LinearResponse.safeParse(tryJson(result.stdout));
  const firstError = parsed.success ? parsed.data.errors?.[0]?.message : undefined;
  if (firstError !== undefined) {
    throw new Error(firstError);
  }
  if (result.code !== 0 || !parsed.success) {
    throw new Error(`linear api exited ${result.code}: ${(result.stderr.trim() || result.stdout.trim()).split("\n")[0]}`);
  }
  return linearIssues(parsed.data).map((issue) => ({
    source: sourceLabel(source),
    kind: "issue",
    id: issue.identifier,
    title: issue.title,
    url: issue.url,
    ...(issue.state == null ? null : { state: issue.state.name }),
    ...(issue.assignee == null ? null : { assignee: issue.assignee.displayName }),
  }));
}

const GH_NODE = "number title url state repository { nameWithOwner } assignees(first: 1) { nodes { login } }";
const GH_SEARCH = `query($q: String!) { search(query: $q, type: ISSUE, first: 50) { nodes { __typename ... on Issue { ${GH_NODE} } ... on PullRequest { ${GH_NODE} headRefName } } } }`;

const GhSearch = z.object({
  data: z.object({
    search: z.object({
      nodes: z.array(
        z.object({
          __typename: z.string(),
          number: z.number().optional(),
          title: z.string().optional(),
          url: z.string().optional(),
          state: z.string().optional(),
          repository: z.object({ nameWithOwner: z.string() }).optional(),
          assignees: z.object({ nodes: z.array(z.object({ login: z.string() })) }).optional(),
          headRefName: z.string().optional(),
        }),
      ),
    }),
  }),
});

// GraphQL search, because REST search omits a pull request's head branch.
async function githubItems(exec: Exec, source: Extract<Source, { provider: "github" }>): Promise<Found[]> {
  const query = source.type === "repo" ? `repo:${source.id} is:open` : source.id;
  const out = await output(exec, ["gh", "api", "graphql", "-f", `query=${GH_SEARCH}`, "-f", `q=${query}`]);
  return GhSearch.parse(json(out)).data.search.nodes.flatMap((node) => {
    const { number, title, url, state, repository } = node;
    if (number === undefined || title === undefined || url === undefined || repository === undefined) {
      return [];
    }
    const assignee = node.assignees?.nodes[0]?.login;
    const item: Found = {
      source: sourceLabel(source),
      kind: node.__typename === "PullRequest" ? "pr" : "issue",
      id: `${repository.nameWithOwner}#${number}`,
      title,
      url,
      ...(state === undefined ? null : { state: state.toLowerCase() }),
      ...(assignee === undefined ? null : { assignee }),
      repo: repository.nameWithOwner,
      ...(node.headRefName === undefined ? null : { branch: node.headRefName }),
    };
    return [item];
  });
}

const GlabItem = z.object({
  title: z.string(),
  web_url: z.string(),
  state: z.string(),
  references: z.object({ full: z.string() }),
  assignees: z.array(z.object({ username: z.string() })).nullish(),
  source_branch: z.string().optional(),
});

function glabItems(source: Source, text: string, kind: "mr" | "issue"): Found[] {
  return z.array(GlabItem).parse(json(text)).map((item) => ({
    source: sourceLabel(source),
    kind,
    id: item.references.full,
    title: item.title,
    url: item.web_url,
    state: item.state,
    ...(item.assignees?.[0] === undefined ? null : { assignee: item.assignees[0].username }),
    // A full reference is the project path, then ! or # and the number.
    repo: item.references.full.replace(/[!#]\d+$/, ""),
    ...(item.source_branch === undefined ? null : { branch: item.source_branch }),
  }));
}

type GitlabSource = Extract<Source, { provider: "gitlab" }>;

const GlabUser = z.object({ username: z.string() });

// Open MRs the user authored or is a reviewer on, deduplicated by reference.
async function gitlabMine(exec: Exec, source: Extract<GitlabSource, { type: "mine" }>): Promise<Found[]> {
  const host = source.hostname === undefined ? [] : ["--hostname", source.hostname];
  const api = (path: string) => output(exec, ["glab", "api", ...host, path]);
  const { username } = GlabUser.parse(json(await api("user")));
  const [authored, reviewing] = await Promise.all([
    api("merge_requests?scope=created_by_me&state=opened&per_page=50"),
    api(`merge_requests?scope=all&state=opened&per_page=50&reviewer_username=${encodeURIComponent(username)}`),
  ]);
  const items = [...glabItems(source, authored, "mr"), ...glabItems(source, reviewing, "mr")];
  return items.filter((item, index) => items.findIndex((other) => other.id === item.id) === index);
}

async function gitlabItems(exec: Exec, source: GitlabSource): Promise<Found[]> {
  if (source.type === "mine") {
    return gitlabMine(exec, source);
  }
  const scope = source.type === "project" ? ["-R", source.id] : ["-g", source.id];
  const [mrs, issues] = await Promise.all([
    output(exec, ["glab", "mr", "list", ...scope, "-F", "json", "-P", "50"]),
    output(exec, ["glab", "issue", "list", ...scope, "-O", "json", "-P", "50"]),
  ]);
  return [...glabItems(source, mrs, "mr"), ...glabItems(source, issues, "issue")];
}

function found(exec: Exec, source: Source): Promise<Found[]> {
  if (source.provider === "linear") {
    return linearItems(exec, source);
  }
  if (source.provider === "github") {
    return githubItems(exec, source);
  }
  return gitlabItems(exec, source);
}

export function sourcesSection(exec: Exec, sources: readonly Source[]): Promise<Section<Item[]>> {
  return gather(sources, sourceLabel, async (source) => (await found(exec, source)).map((item) => ({ ...item, provider: source.provider })));
}
