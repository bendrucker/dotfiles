// GitLab merge requests and issues from a project or group through glab, or the open merge requests the signed-in
// user authored or reviews.

import { z } from "zod";
import { output } from "#rex-project/exec";
import type { Exec } from "#rex-project/exec";
import type { SourceItem } from "#rex-project/source-plugin";

export const Config = z.discriminatedUnion("type", [
  z.object({ type: z.enum(["project", "group"]), id: z.string().min(1) }),
  z.object({ type: z.literal("mine"), hostname: z.string().min(1).optional() }),
]);
export type Config = z.infer<typeof Config>;

const Item = z.object({
  title: z.string(),
  web_url: z.string(),
  state: z.string(),
  references: z.object({ full: z.string() }),
  assignees: z.array(z.object({ username: z.string() })).nullish(),
  source_branch: z.string().optional(),
});

function parse(text: string, kind: "mr" | "issue"): SourceItem[] {
  return z.array(Item).parse(JSON.parse(text)).map((item) => ({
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

const User = z.object({ username: z.string() });

// Open MRs the user authored or is a reviewer on, deduplicated by reference.
async function mine(exec: Exec, hostname: string | undefined): Promise<SourceItem[]> {
  const host = hostname === undefined ? [] : ["--hostname", hostname];
  const api = (path: string) => output(exec, ["glab", "api", ...host, path]);
  const { username } = User.parse(JSON.parse(await api("user")));
  const [authored, reviewing] = await Promise.all([
    api("merge_requests?scope=created_by_me&state=opened&per_page=50"),
    api(`merge_requests?scope=all&state=opened&per_page=50&reviewer_username=${encodeURIComponent(username)}`),
  ]);
  const found = [...parse(authored, "mr"), ...parse(reviewing, "mr")];
  return found.filter((item, index) => found.findIndex((other) => other.id === item.id) === index);
}

export async function items(exec: Exec, source: Config): Promise<SourceItem[]> {
  if (source.type === "mine") {
    return mine(exec, source.hostname);
  }
  const scope = source.type === "project" ? ["-R", source.id] : ["-g", source.id];
  const [mrs, issues] = await Promise.all([
    output(exec, ["glab", "mr", "list", ...scope, "-F", "json", "-P", "50"]),
    output(exec, ["glab", "issue", "list", ...scope, "-O", "json", "-P", "50"]),
  ]);
  return [...parse(mrs, "mr"), ...parse(issues, "issue")];
}
