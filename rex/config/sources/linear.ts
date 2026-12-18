// Linear issues through the linear CLI's GraphQL passthrough: a project, an issue and its children, a team, a
// custom view, the signed-in user's assigned or created issues, or the open projects they lead or belong to.

import { z } from "zod";
import type { Exec } from "#rex-project/exec";
import type { SourceItem } from "#rex-project/source-plugin";

export const Config = z.discriminatedUnion("type", [
  z.object({ type: z.enum(["project", "issue", "team", "view"]), id: z.string().min(1), workspace: z.string().min(1).optional() }),
  z.object({ type: z.enum(["mine", "created", "projects"]), workspace: z.string().min(1).optional() }),
]);
export type Config = z.infer<typeof Config>;

const NODE = "identifier title url state { name } assignee { displayName }";
const NODES = `nodes { ${NODE} }`;
const OPEN = 'state: { type: { nin: ["completed", "canceled"] } }';

const QUERIES: Record<Config["type"], string> = {
  project: `query($id: String!) { project(id: $id) { issues(first: 50, filter: { ${OPEN} }) { ${NODES} } } }`,
  issue: `query($id: String!) { issue(id: $id) { ${NODE} children(first: 50, filter: { ${OPEN} }) { ${NODES} } } }`,
  team: `query($id: String!) { issues(first: 50, filter: { team: { key: { eqIgnoreCase: $id } }, ${OPEN} }) { ${NODES} } }`,
  view: `query($id: String!) { customView(id: $id) { issues(first: 50, filter: { ${OPEN} }) { ${NODES} } } }`,
  mine: `query { viewer { assignedIssues(first: 50, filter: { state: { type: { in: ["started", "unstarted"] } } }) { ${NODES} } } }`,
  created: `query { viewer { createdIssues(first: 50, filter: { ${OPEN} }) { ${NODES} } } }`,
  projects: `query { projects(first: 50, filter: { or: [{ lead: { isMe: { eq: true } } }, { members: { some: { isMe: { eq: true } } } }], status: { type: { nin: ["completed", "canceled"] } } }) { nodes { slugId name url status { name } lead { displayName } } } }`,
};

const Issue = z.object({
  identifier: z.string(),
  title: z.string(),
  url: z.string(),
  state: z.object({ name: z.string() }).nullish(),
  assignee: z.object({ displayName: z.string() }).nullish(),
});
const Connection = z.object({ nodes: z.array(Issue) });
const Project = z.object({
  slugId: z.string(),
  name: z.string(),
  url: z.string(),
  status: z.object({ name: z.string() }).nullish(),
  lead: z.object({ displayName: z.string() }).nullish(),
});

const Response = z.object({
  data: z
    .object({
      project: z.object({ issues: Connection }).nullish(),
      issue: Issue.extend({ children: Connection }).nullish(),
      issues: Connection.nullish(),
      customView: z.object({ issues: Connection }).nullish(),
      viewer: z.object({ assignedIssues: Connection.optional(), createdIssues: Connection.optional() }).nullish(),
      projects: z.object({ nodes: z.array(Project) }).nullish(),
    })
    .nullish(),
  errors: z.array(z.object({ message: z.string() })).nullish(),
});

function issues(response: z.infer<typeof Response>): z.infer<typeof Issue>[] {
  const data = response.data ?? {};
  if (data.issue != null) {
    return [data.issue, ...data.issue.children.nodes];
  }
  return (data.project?.issues ?? data.customView?.issues ?? data.issues ?? data.viewer?.assignedIssues ?? data.viewer?.createdIssues)?.nodes ?? [];
}

function parse(text: string): z.infer<typeof Response> | undefined {
  try {
    const parsed = Response.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export async function items(exec: Exec, source: Config): Promise<SourceItem[]> {
  const workspace = source.workspace === undefined ? [] : ["--workspace", source.workspace];
  const variables = "id" in source ? ["--variables-json", JSON.stringify({ id: source.id })] : [];
  const result = await exec(["linear", ...workspace, "api", QUERIES[source.type], ...variables]);
  const parsed = parse(result.stdout);
  const firstError = parsed?.errors?.[0]?.message;
  if (firstError !== undefined) {
    throw new Error(firstError);
  }
  if (result.code !== 0 || parsed === undefined) {
    throw new Error(`linear api exited ${result.code}: ${(result.stderr.trim() || result.stdout.trim()).split("\n")[0]}`);
  }
  if (source.type === "projects") {
    return (parsed.data?.projects?.nodes ?? []).map((project) => ({
      kind: "project",
      id: project.slugId,
      ref: "",
      title: project.name,
      url: project.url,
      ...(project.status == null ? null : { state: project.status.name }),
      ...(project.lead == null ? null : { assignee: project.lead.displayName }),
    }));
  }
  return issues(parsed).map((issue) => ({
    kind: "issue",
    id: issue.identifier,
    title: issue.title,
    url: issue.url,
    ...(issue.state == null ? null : { state: issue.state.name }),
    ...(issue.assignee == null ? null : { assignee: issue.assignee.displayName }),
  }));
}
