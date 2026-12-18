// GitHub issues and pull requests from a repository or a search, through gh's GraphQL API, which unlike REST
// search returns a pull request's head branch.

import { z } from "zod";
import { output } from "#rex-project/exec";
import type { Exec } from "#rex-project/exec";
import type { SourceItem } from "#rex-project/source-plugin";

export const Config = z.object({ type: z.enum(["repo", "search"]), id: z.string().min(1) });
export type Config = z.infer<typeof Config>;

const NODE = "number title url state repository { nameWithOwner } assignees(first: 1) { nodes { login } }";
const SEARCH = `query($q: String!) { viewer { login } search(query: $q, type: ISSUE, first: 50) { nodes { __typename ... on Issue { ${NODE} } ... on PullRequest { ${NODE} headRefName } } } }`;

const Search = z.object({
  data: z.object({
    viewer: z.object({ login: z.string() }),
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

export async function items(exec: Exec, source: Config): Promise<SourceItem[]> {
  const query = source.type === "repo" ? `repo:${source.id} is:open` : source.id;
  const out = await output(exec, ["gh", "api", "graphql", "-f", `query=${SEARCH}`, "-f", `q=${query}`]);
  const { viewer, search } = Search.parse(JSON.parse(out)).data;
  // Your own repositories are keyed without the owner, which every one of them shares.
  const own = `${viewer.login}/`;
  return search.nodes.flatMap((node) => {
    const { number, title, url, state, repository } = node;
    if (number === undefined || title === undefined || url === undefined || repository === undefined) {
      return [];
    }
    const assignee = node.assignees?.nodes[0]?.login;
    const item: SourceItem = {
      kind: node.__typename === "PullRequest" ? "pr" : "issue",
      id: `${repository.nameWithOwner}#${number}`,
      ...(repository.nameWithOwner.startsWith(own) ? { ref: `${repository.nameWithOwner.slice(own.length)}#${number}` } : null),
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
