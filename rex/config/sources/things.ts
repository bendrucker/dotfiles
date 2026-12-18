// Things to-dos through the app's own MCP server, `thingscli mcp`: a built-in list such as today, a project or area
// by id, or every open to-do with a tag.

import { z } from "zod";
import type { Exec } from "#rex-project/exec";
import { connectStdio } from "#rex-project/mcp-stdio";
import type { ToolClient } from "#rex-project/mcp-stdio";
import type { SourceItem } from "#rex-project/source-plugin";
import type { Json } from "#json";

export const THINGSCLI = "/Applications/Things3.app/Contents/MacOS/thingscli";

const LISTS = ["inbox", "today", "tomorrow", "upcoming", "anytime", "someday", "deadlines"] as const;

export const Config = z.discriminatedUnion("type", [
  z.object({ type: z.literal("list"), id: z.enum(LISTS) }),
  z.object({ type: z.enum(["project", "area"]), id: z.string().min(1) }),
  z.object({ type: z.literal("tag"), id: z.string().min(1) }),
]);
export type Config = z.infer<typeof Config>;

const MAX_PAGES = 5;

const Item = z.object({
  id: z.string().optional(),
  type: z.string(),
  attributes: z
    .object({
      title: z.string().optional(),
      when: z.string().optional(),
      "list-id": z.string().optional(),
      "area-id": z.string().optional(),
    })
    .loose(),
});

const Result = z.object({ structuredContent: z.object({ items: z.array(Item), nextCursor: z.string().optional() }) });

interface Call {
  name: string;
  args: Record<string, Json>;
}
type Found = z.infer<typeof Item>;

function call(source: Config): Call {
  if (source.type === "tag") {
    return { name: "FindItems", args: { tags: [source.id], types: ["to-do"] } };
  }
  const list = source.type === "list" ? source.id : { type: source.type, id: source.id };
  return { name: "GetListContents", args: { list } };
}

// A call's items, following the result's cursor for up to MAX_PAGES pages.
async function pages(client: ToolClient, { name, args }: Call): Promise<Found[]> {
  const found: Found[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    // Each page needs the cursor the one before it returned.
    // oxlint-disable-next-line no-await-in-loop
    const result = Result.parse(await client.callTool(name, cursor === undefined ? args : { ...args, cursor })).structuredContent;
    found.push(...result.items);
    cursor = result.nextCursor;
    if (cursor === undefined) {
      break;
    }
  }
  return found;
}

// A leading emoji, with its presentation selector, as in "🖥️ Open Source". Terminals disagree on its width,
// which would shift the columns after it.
const LEADING_EMOJI = /^\p{Extended_Pictographic}\uFE0F?\s*/u;

/** Each area's title without a leading emoji, keyed by the area's id and by the id of every project in it. */
async function areaTitles(client: ToolClient): Promise<Map<string, string>> {
  const lists = await pages(client, { name: "FindItems", args: { types: ["area", "project"] } });
  const titles = new Map(lists.flatMap((list) => (list.type === "area" && list.id !== undefined ? [[list.id, (list.attributes.title ?? "").replace(LEADING_EMOJI, "")] as const] : [])));
  for (const project of lists) {
    const area = project.attributes["area-id"];
    const title = area === undefined ? undefined : titles.get(area);
    if (project.type === "project" && project.id !== undefined && title !== undefined) {
      titles.set(project.id, title);
    }
  }
  return titles;
}

/** The source's to-dos, each keyed by the area it's in, directly or through its project. */
export async function listThings(client: ToolClient, source: Config): Promise<SourceItem[]> {
  // Areas only label the to-dos, so a failed lookup leaves them unlabelled rather than failing the source.
  const [found, areas] = await Promise.all([pages(client, call(source)), areaTitles(client).catch(() => new Map<string, string>())]);
  return found.flatMap((item) => {
    const { title, when } = item.attributes;
    if (item.type !== "to-do" || item.id === undefined || title === undefined) {
      return [];
    }
    const list = item.attributes["list-id"];
    const area = (list === undefined ? undefined : areas.get(list)) ?? "";
    return [{ kind: "task", id: item.id, ref: area, title, url: `things:///show?id=${item.id}`, ...(when === undefined ? null : { state: when }) }];
  });
}

// One deadline covers the handshake and every page, and kills thingscli when it passes.
export async function items(_exec: Exec, source: Config, timeoutMs: number): Promise<SourceItem[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`thingscli mcp timed out after ${timeoutMs}ms`)), timeoutMs);
  try {
    const client = await connectStdio([THINGSCLI, "mcp"], "rex-source-things", controller.signal);
    try {
      return await listThings(client, source);
    } finally {
      client.close();
    }
  } finally {
    clearTimeout(timer);
  }
}
