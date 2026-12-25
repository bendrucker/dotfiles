import { afterEach, beforeEach, expect, test } from "bun:test";
import { sandbox } from "#harness";
import type { Sandbox } from "#harness";
import { call, InboxError, Whoami } from "#plannotator-bridge/inbox";
import { ask, handle, questionBody, withdraw } from "#plannotator-bridge/mcp";
import { Store } from "#plannotator-bridge/store";
import { answerOf, HEADER, sessionId, wakeText } from "#plannotator-bridge/wake";
import { forward, sweep } from '#plannotator-bridge/watch';
import type { WatchDeps } from '#plannotator-bridge/watch';

let box: Sandbox;
let store: Store;
let env: Record<string, string | undefined>;

beforeEach(() => {
  box = sandbox("plannotator-bridge");
  // `plannotator inbox call <tool> <json>`: records the call and prints the canned answer for the tool.
  box.stub("plannotator", `printf '%s %s\\n' "$3" "$4" >>"${box.path("calls")}"; cat "${box.path("answers")}/$3.json"`);
  box.mkdir("answers");
  store = new Store(box.path("bridge.db"));
  env = { ...process.env, PATH: `${box.bin}:${process.env.PATH}`, PLANNOTATOR_PAIRING: "plannotator-pairing-2.test" };
});

afterEach(() => {
  store.close();
  box.remove();
});

const answer = (tool: string, value: object) => box.write(`answers/${tool}.json`, JSON.stringify(value));
const calls = () =>
  box
    .read("calls")
    .trim()
    .split("\n")
    .map((line) => ({ tool: line.slice(0, line.indexOf(" ")), args: JSON.parse(line.slice(line.indexOf(" ") + 1)) }));

test.each<{ name: string; input: string; id: string | null }>([
  { name: "the environment's cse_ form", input: "cse_019abc", id: "session_019abc" },
  { name: "the session_ form", input: "session_019abc", id: "session_019abc" },
  { name: "an empty value from a chat", input: "", id: null },
  { name: "another prefix", input: "chat_123", id: null },
  { name: "shell metacharacters", input: "session_a;rm -rf", id: null },
])("session id from $name", ({ input, id }) => {
  expect(sessionId(input)).toBe(id);
});

test("writes the question as an Inbox card after its context", () => {
  expect(questionBody("Ship  tonight?", ["Yes", "No"], "The fix is ready.")).toBe("The fix is ready.\n\n:::question\nShip tonight?\n- Yes\n- No\n:::");
  expect(questionBody("Which name?")).toBe(":::question\nWhich name?\n:::");
});

test("reads the CLI's JSON answer past the words it prints after it", () => {
  expect(answerOf('{"ok":true,"session_id":"session_1"}\nsome trailing words')).toEqual({ ok: true });
  expect(answerOf("Error: not logged in")).toBeNull();
});

test("opens the wake with the header the agent rule checks", () => {
  const text = wakeText({ id: "thr_1", subject: "Deploy" }, ["Q1: Yes", ""]);
  expect(text.startsWith(HEADER)).toBe(true);
  expect(text).toContain("Thread: Deploy (thr_1)");
  expect(text).toContain("Q1: Yes\n\n---\n\n(no words)");
});

test("refuses an ask without a session id, so a chat asks the person directly", async () => {
  const result = await ask(store, { session: "", question: "Ship?" }, env);
  expect(result.isError).toBe(true);
  expect(result.content[0]?.text).toContain("Ask the person directly");
});

test("starts one thread per session and asks there again", async () => {
  answer("send_message", { message_id: "msg_1", thread_id: "thr_1", cursor: "c1" });
  await ask(store, { session: "cse_A1", question: "Ship?", choices: ["Yes", "No"], thread_name: "Deploy fix" }, env);
  answer("send_message", { message_id: "msg_2", thread_id: "thr_1", cursor: "c2" });
  await ask(store, { session: "session_A1", question: "Tag it?" }, env);

  const [first, second] = calls();
  expect(first?.args).toMatchObject({ thread: "Deploy fix" });
  expect(second?.args).toMatchObject({ reply_to: "thr_1" });
  // A second ask keeps the first's cursor, so an answer not yet forwarded still is.
  expect(store.get("session_A1")).toMatchObject({ thread_id: "thr_1", message_id: "msg_2", cursor: "c1", state: "open" });
});

test("withdraws the open question and stops watching the session", async () => {
  store.asked("session_A1", "thr_1", "msg_1", "c1");
  answer("send_message", { message_id: "msg_2", thread_id: "thr_1" });
  await withdraw(store, { session: "session_A1" }, env);
  expect(calls()[0]?.args).toMatchObject({ reply_to: "thr_1", supersedes: "msg_1" });
  expect(store.get("session_A1")?.state).toBe("ended");
});

test("reports an Inbox refusal by its code", async () => {
  box.stub("plannotator", `echo 'computer_asleep: The computer is asleep.' >&2; exit 1`);
  const error = await call("whoami", {}, Whoami, env).catch((error_: unknown) => error_);
  expect(error).toBeInstanceOf(InboxError);
  expect(error).toMatchObject({ code: "computer_asleep" });
});

function deps(wake: WatchDeps["wake"]): WatchDeps & { events: string[] } {
  const events: string[] = [];
  return { store, env, fetch, wake, log: (event) => events.push(event), now: Date.now, events };
}

const thread = (messages: object[], cursor = "c2") => ({ thread: { subject: "Deploy", messages }, cursor });

test("wakes the session with what the person wrote and moves the cursor past it", async () => {
  store.asked("session_A1", "thr_1", "msg_1", "c1");
  answer("read_thread", thread([{ id: "msg_2", author: { kind: "person" }, body: "Q1: Yes" }]));
  const sent: string[] = [];
  const watch = deps(async (session, text) => {
    sent.push(`${session}\n${text}`);
    return { kind: "sent" };
  });
  await sweep(watch);
  expect(calls()[0]?.args).toEqual({ thread_id: "thr_1", after: "c1" });
  expect(sent[0]).toStartWith(`session_A1\n${HEADER}`);
  expect(sent[0]).toContain("Q1: Yes");
  expect(store.get("session_A1")?.cursor).toBe("c2");
  expect(watch.events).toEqual(["woke"]);
});

test("moves past the agent's own messages without a wake", async () => {
  store.asked("session_A1", "thr_1", "msg_1", "c1");
  answer("read_thread", thread([{ id: "msg_2", author: { kind: "agent" }, body: "More context" }]));
  const watch = deps(async () => {
    throw new Error("no wake expected");
  });
  await forward(store.get("session_A1")!, watch);
  expect(store.get("session_A1")?.cursor).toBe("c2");
});

test("retries a failed wake later from the same cursor", async () => {
  store.asked("session_A1", "thr_1", "msg_1", "c1");
  answer("read_thread", thread([{ id: "msg_2", author: { kind: "person" }, body: "Yes" }]));
  const watch = deps(async () => ({ kind: "failed", words: "not logged in" }));
  await sweep(watch);
  expect(store.get("session_A1")).toMatchObject({ cursor: "c1", failures: 1 });
  expect(store.open(Date.now())).toHaveLength(0);
  expect(store.open(Date.now() + 31_000)).toHaveLength(1);
});

test("stops watching a session the CLI says is gone", async () => {
  store.asked("session_A1", "thr_1", "msg_1", "c1");
  answer("read_thread", thread([{ id: "msg_2", author: { kind: "person" }, body: "Yes" }]));
  await sweep(deps(async () => ({ kind: "gone" })));
  expect(store.get("session_A1")?.state).toBe("ended");
});

test("answers the MCP handshake and lists both tools", async () => {
  const init = await handle(store, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }, env);
  expect(init).toMatchObject({ result: { protocolVersion: "2025-06-18", capabilities: { tools: {} } } });
  expect(await handle(store, { jsonrpc: "2.0", method: "notifications/initialized" }, env)).toBeNull();
  const list = await handle(store, { jsonrpc: "2.0", id: 2, method: "tools/list" }, env);
  expect(list).toMatchObject({ result: { tools: [{ name: "ask" }, { name: "withdraw" }] } });
  expect(await handle(store, { jsonrpc: "2.0", id: 3, method: "server/discover" }, env)).toMatchObject({ error: { code: -32_601 } });
});
