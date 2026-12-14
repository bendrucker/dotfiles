// Items from a project's sources: Linear containers, GitHub searches, and
// GitLab projects or groups.

import { z } from "zod";
import { output } from "#rex-project/exec";
import type { Exec } from "#rex-project/exec";
import type { Source } from "#rex-project/records";
import { gather, json, sourceLabel } from "#rex-project/sections";
import type { Section } from "#rex-project/sections";
import type { Json } from "#json";

export interface Item {
  source: string;
  kind: "issue" | "pr" | "mr";
  id: string;
  title: string;
  url: string;
  state?: string;
  assignee?: string;
}

const NODE = "identifier title url state { name } assignee { displayName }";
const NODES = `nodes { ${NODE} }`;
const OPEN = 'state: { type: { nin: ["completed", "canceled"] } }';

const LINEAR_QUERIES: Record<Extract<Source, { provider: "linear" }>["type"], string> = {
  project: `query($id: String!) { project(id: $id) { issues(first: 50, filter: { ${OPEN} }) { ${NODES} } } }`,
  issue: `query($id: String!) { issue(id: $id) { ${NODE} children(first: 50, filter: { ${OPEN} }) { ${NODES} } } }`,
  team: `query($id: String!) { issues(first: 50, filter: { team: { key: { eqIgnoreCase: $id } }, ${OPEN} }) { ${NODES} } }`,
  view: `query($id: String!) { customView(id: $id) { issues(first: 50, filter: { ${OPEN} }) { ${NODES} } } }`,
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
    })
    .nullish(),
  errors: z.array(z.object({ message: z.string() })).nullish(),
});

function linearIssues(response: z.infer<typeof LinearResponse>): z.infer<typeof LinearIssue>[] {
  const data = response.data ?? {};
  if (data.issue != null) {
    return [data.issue, ...data.issue.children.nodes];
  }
  return (data.project?.issues ?? data.customView?.issues ?? data.issues)?.nodes ?? [];
}

function tryJson(text: string): Json | undefined {
  try {
    return json(text);
  } catch {
    return undefined;
  }
}

async function linearItems(exec: Exec, source: Extract<Source, { provider: "linear" }>): Promise<Item[]> {
  const workspace = source.workspace === undefined ? [] : ["--workspace", source.workspace];
  const variables = JSON.stringify({ id: source.id });
  const result = await exec(["linear", ...workspace, "api", LINEAR_QUERIES[source.type], "--variables-json", variables]);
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

const GhSearch = z.object({
  items: z.array(
    z.object({
      number: z.number(),
      title: z.string(),
      html_url: z.string(),
      state: z.string(),
      repository_url: z.string(),
      pull_request: z.unknown().optional(),
      assignee: z.object({ login: z.string() }).nullish(),
    }),
  ),
});

async function githubItems(exec: Exec, source: Extract<Source, { provider: "github" }>): Promise<Item[]> {
  const query = source.type === "repo" ? `repo:${source.id} is:open` : source.id;
  const out = await output(exec, ["gh", "api", "-X", "GET", "search/issues", "-f", `q=${query}`, "-f", "per_page=50"]);
  return GhSearch.parse(json(out)).items.map((item) => ({
    source: sourceLabel(source),
    kind: item.pull_request === undefined ? "issue" : "pr",
    id: `${item.repository_url.split("/").slice(-2).join("/")}#${item.number}`,
    title: item.title,
    url: item.html_url,
    state: item.state,
    ...(item.assignee == null ? null : { assignee: item.assignee.login }),
  }));
}

const GlabItem = z.object({
  title: z.string(),
  web_url: z.string(),
  state: z.string(),
  references: z.object({ full: z.string() }),
  assignees: z.array(z.object({ username: z.string() })).nullish(),
});

async function gitlabItems(exec: Exec, source: Extract<Source, { provider: "gitlab" }>): Promise<Item[]> {
  const scope = source.type === "project" ? ["-R", source.id] : ["-g", source.id];
  const [mrs, issues] = await Promise.all([
    output(exec, ["glab", "mr", "list", ...scope, "-F", "json", "-P", "50"]),
    output(exec, ["glab", "issue", "list", ...scope, "-O", "json", "-P", "50"]),
  ]);
  const items = (text: string, kind: "mr" | "issue"): Item[] =>
    z.array(GlabItem).parse(json(text)).map((item) => ({
      source: sourceLabel(source),
      kind,
      id: item.references.full,
      title: item.title,
      url: item.web_url,
      state: item.state,
      ...(item.assignees?.[0] === undefined ? null : { assignee: item.assignees[0].username }),
    }));
  return [...items(mrs, "mr"), ...items(issues, "issue")];
}

export function sourcesSection(exec: Exec, sources: readonly Source[]): Promise<Section<Item[]>> {
  return gather(sources, sourceLabel, (source) => {
    if (source.provider === "linear") {
      return linearItems(exec, source);
    }
    if (source.provider === "github") {
      return githubItems(exec, source);
    }
    return gitlabItems(exec, source);
  });
}
