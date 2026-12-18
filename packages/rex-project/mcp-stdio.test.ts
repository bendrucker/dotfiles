import { afterEach, beforeEach, expect, test } from "bun:test";
import { sandbox } from "#harness";
import type { Sandbox } from "#harness";
import { connectStdio } from "#rex-project/mcp-stdio";

let box: Sandbox;

beforeEach(() => {
  box = sandbox("rex-mcp-stdio");
});

afterEach(() => box.remove());

// Answers each request only after a pause, and exits at end of input, dropping what it hasn't answered yet.
const SERVER = String.raw`
for await (const line of console) {
  const message = JSON.parse(line);
  if (message.id === undefined) continue;
  await Bun.sleep(50);
  const reply = message.params.name === "Fail"
    ? { error: { code: -32602, message: "Unknown list" } }
    : { result: message.method === "initialize" ? { protocolVersion: "2025-06-18" } : { echo: message.params.arguments } };
  console.log(JSON.stringify({ jsonrpc: "2.0", id: message.id, ...reply }));
}
`;

test("calls are answered by id while stdin stays open", async () => {
  const client = await connectStdio([box.stub("server", SERVER, { shebang: "#!/usr/bin/env bun" })], "test");
  try {
    expect(await Promise.all([client.callTool("A", { n: 1 }), client.callTool("B", { n: 2 })])).toEqual([{ echo: { n: 1 } }, { echo: { n: 2 } }]);
    await expect(client.callTool("Fail", {})).rejects.toThrow("Unknown list");
  } finally {
    client.close();
  }
});

test("a server that exits before answering rejects with its exit and stderr", async () => {
  const server = box.stub("server", "echo 'Things is not running' >&2\nexit 3");
  await expect(connectStdio([server], "test")).rejects.toThrow("server exited 3: Things is not running");
});

test("a call after the server exits rejects with its exit instead of a broken pipe", async () => {
  const server = box.stub(
    "server",
    String.raw`
for await (const line of console) {
  const message = JSON.parse(line);
  if (message.method !== "initialize") continue;
  console.log(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2025-06-18" } }));
  console.error("Things quit");
  process.exit(4);
}
`,
    { shebang: "#!/usr/bin/env bun" },
  );
  const client = await connectStdio([server], "test");
  try {
    await Bun.sleep(200);
    await expect(client.callTool("A", {})).rejects.toThrow("server exited 4: Things quit");
  } finally {
    client.close();
  }
});
