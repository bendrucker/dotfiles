// Things to-dos through the app's own MCP server, `thingscli mcp`: a built-in list such as today, a project or area
// by id, or every open to-do with a tag. Each page is one run that sends the handshake and the call on stdin.

import { z } from "zod";
import type { Exec } from "#rex-project/exec";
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

const Message = z.object({
  id: z.number().optional(),
  result: z.unknown().optional(),
  error: z.object({ message: z.string() }).optional(),
});

function call(source: Config, cursor: string | undefined): { name: string; arguments: Record<string, Json> } {
  const after: Record<string, Json> = cursor === undefined ? {} : { cursor };
  if (source.type === "tag") {
    return { name: "FindItems", arguments: { tags: [source.id], types: ["to-do"], ...after } };
  }
  const list = source.type === "list" ? source.id : { type: source.type, id: source.id };
  return { name: "GetListContents", arguments: { list, ...after } };
}

function requests(source: Config, cursor: string | undefined): string {
  const lines = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "rex-source-things", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: call(source, cursor) },
  ];
  return `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`;
}

function message(line: string): z.infer<typeof Message> | undefined {
  try {
    const parsed = Message.safeParse(JSON.parse(line));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

async function page(exec: Exec, source: Config, cursor: string | undefined): Promise<z.infer<typeof Result>["structuredContent"]> {
  const result = await exec([THINGSCLI, "mcp"], requests(source, cursor));
  const reply = result.stdout.split("\n").map(message).find((m) => m?.id === 2);
  if (reply === undefined) {
    throw new Error(`thingscli mcp exited ${result.code}: ${(result.stderr.trim() || "no reply").split("\n")[0]}`);
  }
  if (reply.error !== undefined) {
    throw new Error(`thingscli: ${reply.error.message}`);
  }
  return Result.parse(reply.result).structuredContent;
}

export async function items(exec: Exec, source: Config): Promise<SourceItem[]> {
  const found: z.infer<typeof Item>[] = [];
  let cursor: string | undefined;
  for (let pages = 0; pages < MAX_PAGES; pages += 1) {
    // Each page needs the cursor the one before it returned.
    // oxlint-disable-next-line no-await-in-loop
    const next = await page(exec, source, cursor);
    found.push(...next.items);
    cursor = next.nextCursor;
    if (cursor === undefined) {
      break;
    }
  }
  return found.flatMap((item) => {
    const { title, when } = item.attributes;
    if (item.type !== "to-do" || item.id === undefined || title === undefined) {
      return [];
    }
    return [{ kind: "task", id: item.id, title, url: `things:///show?id=${item.id}`, ...(when === undefined ? null : { state: when }) }];
  });
}
