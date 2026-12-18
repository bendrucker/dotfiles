// A minimal MCP client for a server spoken to over stdio, for source plugins that wrap one. It keeps stdin open
// until every reply arrives, since a server such as `thingscli mcp` exits at end of input and drops calls in flight.

import { basename } from "node:path";
import { z } from "zod";
import type { Json } from "#json";

const Reply = z.object({
  id: z.number(),
  result: z.json().optional(),
  error: z.object({ message: z.string() }).optional(),
});

export interface ToolClient {
  /** A tools/call result, or a rejection with the server's error message. */
  callTool(name: string, args: Record<string, Json>): Promise<Json>;
  close(): void;
}

async function eachLine(stream: ReadableStream<Uint8Array>, onLine: (line: string) => void): Promise<void> {
  const decoder = new TextDecoder();
  let buffered = "";
  for await (const chunk of stream) {
    const lines = `${buffered}${decoder.decode(chunk, { stream: true })}`.split("\n");
    buffered = lines.pop() ?? "";
    for (const line of lines) {
      onLine(line);
    }
  }
  onLine(buffered);
}

async function exitError(proc: Bun.Subprocess, argv: readonly string[], stderr: Promise<string>): Promise<Error> {
  const reason = (await stderr).trim().split("\n")[0];
  return new Error(`${basename(argv[0] ?? "server")} exited ${await proc.exited}${reason ? `: ${reason}` : ""}`);
}

function reply(line: string): z.infer<typeof Reply> | undefined {
  try {
    const parsed = Reply.safeParse(JSON.parse(line));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Start the server and complete the initialize handshake. When `signal` aborts, the server is killed and every call,
 * the handshake included, rejects with the signal's reason, so a hung server can't outlive its caller's deadline.
 */
export async function connectStdio(argv: readonly string[], clientName: string, signal?: AbortSignal): Promise<ToolClient> {
  const proc = Bun.spawn([...argv], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  const pending = new Map<number, PromiseWithResolvers<Json>>();
  let nextId = 1;
  const stderr = new Response(proc.stderr).text();

  const reading = eachLine(proc.stdout, (line) => {
    const message = reply(line);
    const waiter = message === undefined ? undefined : pending.get(message.id);
    if (message === undefined || waiter === undefined) {
      return;
    }
    pending.delete(message.id);
    if (message.error === undefined) {
      waiter.resolve(message.result ?? null);
    } else {
      waiter.reject(new Error(message.error.message));
    }
  });
  // Whatever is still waiting when the client ends will never be answered, and nothing asked after it will be.
  let ended: Error | undefined;
  const end = (error: Error) => {
    ended ??= error;
    for (const waiter of pending.values()) {
      waiter.reject(ended);
    }
    pending.clear();
  };
  void (async () => {
    await reading;
    end(await exitError(proc, argv, stderr));
  })();
  const kill = () => {
    proc.stdin.end();
    proc.kill();
  };
  const abort = () => {
    end(signal?.reason instanceof Error ? signal.reason : new Error(`${basename(argv[0] ?? "server")} aborted`));
    kill();
  };
  if (signal?.aborted) {
    abort();
  }
  signal?.addEventListener("abort", abort, { once: true });

  // A server that has exited closes the pipe, so a write fails with EPIPE. Its waiter then rejects with the exit above.
  const send = (message: Record<string, Json>) => {
    try {
      proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
      void Promise.resolve(proc.stdin.flush()).catch(() => undefined);
    } catch {
      // The exit handler reports why.
    }
  };
  const request = (method: string, params: Record<string, Json>) => {
    if (ended !== undefined) {
      return Promise.reject(ended);
    }
    const id = nextId;
    nextId += 1;
    const waiter = Promise.withResolvers<Json>();
    pending.set(id, waiter);
    send({ id, method, params });
    return waiter.promise;
  };

  const close = () => {
    signal?.removeEventListener("abort", abort);
    kill();
  };
  try {
    await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: clientName, version: "1" } });
  } catch (error) {
    close();
    throw error;
  }
  send({ method: "notifications/initialized" });
  return { callTool: (name, args) => request("tools/call", { name, arguments: args }), close };
}
