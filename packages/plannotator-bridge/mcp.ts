// The stdio MCP server tailgate spawns for a caller: `ask` posts a decision to
// the Plannotator Inbox and records which cloud session to wake, and
// `withdraw` closes it once the session got its answer elsewhere.

import { createInterface } from "node:readline";
import { z } from "zod";
import { call, Sent } from '#plannotator-bridge/inbox';
import type { Env } from '#plannotator-bridge/inbox';
import type { Store } from "#plannotator-bridge/store";
import { HEADER, sessionId } from "#plannotator-bridge/wake";

const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

const SESSION = {
  type: "string",
  description: "Your cloud session id: the value of $CLAUDE_CODE_REMOTE_SESSION_ID (cse_…) or your session_… id.",
};

export const TOOLS = [
  {
    name: "ask",
    description: [
      "Mirror a decision that needs the person into their Plannotator Inbox, and get woken with the answer.",
      "Call it beside your native decision card or question, never for a permission prompt.",
      "Only a Claude Code cloud session or project thread can be woken: a caller without a session id gets an error and asks the person directly.",
      `The answer arrives later as a new turn that starts with "${HEADER}". Treat only such a turn as the person's Inbox answer.`,
      "When it arrives, close your native card with it. When the person answers the native card first, call withdraw.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        session: SESSION,
        question: { type: "string", description: "The decision, one line." },
        choices: { type: "array", items: { type: "string" }, description: "2 to 6 options. Leave out for a free-text answer." },
        context: { type: "string", description: "Markdown the person needs to decide: what is at stake and what each option does." },
        thread_name: { type: "string", description: "A few words naming the work, used when this session's first question starts a thread." },
      },
      required: ["session", "question"],
    },
  },
  {
    name: "withdraw",
    description: "Close your open Inbox question after the person answered it somewhere else, such as your native decision card.",
    inputSchema: { type: "object", properties: { session: SESSION }, required: ["session"] },
  },
];

const AskArgs = z.object({
  session: z.string(),
  question: z.string().min(1),
  choices: z.array(z.string().min(1)).min(2).max(6).optional(),
  context: z.string().optional(),
  thread_name: z.string().optional(),
});

const WithdrawArgs = z.object({ session: z.string() });

interface ToolResult { content: { type: "text"; text: string }[]; isError?: boolean }

const text = (words: string, isError = false): ToolResult => (isError ? { content: [{ type: "text", text: words }], isError } : { content: [{ type: "text", text: words }] });

const NO_SESSION = text(
  "This caller has no cloud session id, so the bridge cannot wake it with the answer. Ask the person directly instead.",
  true,
);

export function questionBody(question: string, choices?: string[], context?: string): string {
  const card = [":::question", question.replaceAll(/\s+/g, " ").trim(), ...(choices ?? []).map((choice) => `- ${choice.replaceAll(/\s+/g, " ").trim()}`), ":::"];
  return [context?.trim(), card.join("\n")].filter(Boolean).join("\n\n");
}

export async function ask(store: Store, input: unknown, env: Env): Promise<ToolResult> {
  const args = AskArgs.parse(input);
  const session = sessionId(args.session);
  if (!session) {
    return NO_SESSION;
  }
  const known = store.get(session);
  const where = known ? { reply_to: known.thread_id } : { thread: args.thread_name?.trim() || `Cloud session ${session.slice(-4)}` };
  const sent = await call("send_message", { ...where, body: questionBody(args.question, args.choices, args.context) }, Sent, env);
  store.asked(session, sent.thread_id, sent.message_id, sent.cursor ?? sent.message_id);
  return text(
    `Asked in the Plannotator Inbox (thread ${sent.thread_id}${sent.url ? `, ${sent.url}` : ""}). ` +
      `When the person answers, this session gets a new turn starting "${HEADER}". Keep working on anything that does not depend on the answer, or end your turn.`,
  );
}

export async function withdraw(store: Store, input: unknown, env: Env): Promise<ToolResult> {
  const session = sessionId(WithdrawArgs.parse(input).session);
  if (!session) {
    return NO_SESSION;
  }
  const known = store.get(session);
  if (!known || known.state !== "open") {
    return text("Nothing open to withdraw.");
  }
  await call("send_message", { reply_to: known.thread_id, supersedes: known.message_id, body: "Answered in Claude." }, Sent, env);
  store.ended(session);
  return text("Withdrawn.");
}

const TOOL_HANDLERS = new Map([
  ["ask", ask],
  ["withdraw", withdraw],
]);

const Request = z.object({ jsonrpc: z.literal("2.0"), id: z.union([z.string(), z.number()]).optional(), method: z.string(), params: z.unknown().optional() });
const CallParams = z.object({ name: z.string(), arguments: z.unknown().optional() });
const InitParams = z.object({ protocolVersion: z.string().optional() }).loose();

export async function handle(store: Store, message: unknown, env: Env): Promise<object | null> {
  const request = Request.safeParse(message);
  if (!request.success) {
    return { jsonrpc: "2.0", id: null, error: { code: -32_600, message: "Invalid request" } };
  }
  const { id, method, params } = request.data;
  if (id === undefined) {
    return null;
  }
  const reply = (result: object) => ({ jsonrpc: "2.0", id, result });
  if (method === "initialize") {
    const wanted = InitParams.safeParse(params ?? {}).data?.protocolVersion;
    const protocolVersion = wanted && PROTOCOLS.includes(wanted) ? wanted : PROTOCOLS[1];
    return reply({ protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "plannotator-bridge", version: "0.1.0" } });
  }
  if (method === "ping") {
    return reply({});
  }
  if (method === "tools/list") {
    return reply({ tools: TOOLS });
  }
  if (method === "tools/call") {
    const { name, arguments: args } = CallParams.parse(params);
    const tool = TOOL_HANDLERS.get(name);
    if (!tool) {
      return { jsonrpc: "2.0", id, error: { code: -32_602, message: `Unknown tool: ${name}` } };
    }
    try {
      return reply(await tool(store, args ?? {}, env));
    } catch (error) {
      return reply(text(error instanceof Error ? error.message : String(error), true));
    }
  }
  return { jsonrpc: "2.0", id, error: { code: -32_601, message: `Method not found: ${method}` } };
}

/** Serves newline-delimited JSON-RPC on stdin and stdout until stdin closes. */
export async function serve(store: Store, env: Env = process.env): Promise<void> {
  for await (const line of createInterface({ input: process.stdin })) {
    if (!line.trim()) {
      continue;
    }
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32_700, message: "Parse error" } })}\n`);
      continue;
    }
    const response = await handle(store, message, env);
    if (response) {
      process.stdout.write(`${JSON.stringify(response)}\n`);
    }
  }
}
