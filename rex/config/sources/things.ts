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
  attributes: z.object({ title: z.string().optional(), when: z.string().optional(), deadline: z.string().optional() }).loose(),
});

const Result = z.object({ structuredContent: z.object({ items: z.array(Item), nextCursor: z.string().optional() }) });

function call(source: Config, cursor: string | undefined): { name: string; args: Record<string, Json> } {
  const after: Record<string, Json> = cursor === undefined ? {} : { cursor };
  if (source.type === "tag") {
    return { name: "FindItems", args: { tags: [source.id], types: ["to-do"], ...after } };
  }
  const list = source.type === "list" ? source.id : { type: source.type, id: source.id };
  return { name: "GetListContents", args: { list, ...after } };
}

/** The source's to-dos, following the result's cursor for up to MAX_PAGES pages. */
export async function listThings(client: ToolClient, source: Config): Promise<SourceItem[]> {
  const found: z.infer<typeof Item>[] = [];
  let cursor: string | undefined;
  for (let pages = 0; pages < MAX_PAGES; pages += 1) {
    const { name, args } = call(source, cursor);
    // Each page needs the cursor the one before it returned.
    // oxlint-disable-next-line no-await-in-loop
    const page = Result.parse(await client.callTool(name, args)).structuredContent;
    found.push(...page.items);
    cursor = page.nextCursor;
    if (cursor === undefined) {
      break;
    }
  }
  return found.flatMap((item) => {
    const { title, when } = item.attributes;
    if (item.type !== "to-do" || item.id === undefined || title === undefined) {
      return [];
    }
    return [{ kind: "task", id: item.id, ref: "", title, url: `things:///show?id=${item.id}`, ...(when === undefined ? null : { state: when }) }];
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
