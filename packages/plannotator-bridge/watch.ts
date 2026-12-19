// Runs under launchd and polls the pairing's signal, which changes when the
// person writes in one of its threads. It then forwards what the person wrote in
// each open thread to the cloud session that asked there.

import { call, Read, Signal, Whoami } from '#plannotator-bridge/inbox';
import type { Env } from '#plannotator-bridge/inbox';
import type { Ask, Store } from "#plannotator-bridge/store";
import { wake, wakeText } from '#plannotator-bridge/wake';
import type { WakeResult } from '#plannotator-bridge/wake';

export type LogFields = Record<string, string | number>;

export interface WatchDeps {
  store: Store;
  env: Env;
  fetch: typeof fetch;
  wake: (session: string, text: string) => Promise<WakeResult>;
  log: (event: string, fields?: LogFields) => void;
  now: () => number;
}

export function jsonLog(event: string, fields: LogFields = {}): void {
  process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), event, ...fields })}\n`);
}

export function defaultDeps(store: Store, env: Env = process.env): WatchDeps {
  return { store, env, fetch, wake: (session, text) => wake(session, text, env), log: jsonLog, now: Date.now };
}

/** Forwards one thread's new person messages to its session. */
export async function forward(ask: Ask, deps: WatchDeps): Promise<void> {
  const read = await call("read_thread", { thread_id: ask.thread_id, after: ask.cursor }, Read, deps.env);
  const fromPerson = read.thread.messages.filter((message) => message.author.kind === "person");
  const cursor = read.cursor ?? read.thread.messages.at(-1)?.id ?? ask.cursor;
  if (fromPerson.length === 0) {
    if (cursor !== ask.cursor) {
      deps.store.advanced(ask.session, cursor, deps.now());
    }
    return;
  }
  const result = await deps.wake(ask.session, wakeText({ id: ask.thread_id, subject: read.thread.subject }, fromPerson.map((message) => message.body)));
  const fields = { session: ask.session, thread: ask.thread_id, messages: fromPerson.length };
  if (result.kind === "sent" || result.kind === "uncertain") {
    deps.store.advanced(ask.session, cursor, deps.now());
    deps.log(result.kind === "sent" ? "woke" : "wake_uncertain", fields);
  } else if (result.kind === "gone") {
    deps.store.ended(ask.session, deps.now());
    deps.log("session_gone", fields);
  } else {
    const failures = deps.store.failed(ask.session, deps.now());
    deps.log("wake_failed", { ...fields, failures, words: result.words });
  }
}

/** One pass over every open thread. */
export async function sweep(deps: WatchDeps): Promise<void> {
  for (const ask of deps.store.open(deps.now())) {
    try {
      await forward(ask, deps);
    } catch (error) {
      deps.store.failed(ask.session, deps.now());
      deps.log("read_failed", { session: ask.session, thread: ask.thread_id, error: error instanceof Error ? error.message : String(error) });
    }
  }
}

export async function signalOf(url: string, deps: WatchDeps): Promise<string | null> {
  try {
    const response = await deps.fetch(url, { signal: AbortSignal.timeout(10_000) });
    return response.ok ? Signal.parse(await response.json()).signal : null;
  } catch {
    return null;
  }
}

/** Polls until stopped. Sweeps on every changed signal, and every `fallbackMs` while the signal is unreadable. */
export async function watch(deps: WatchDeps, intervalMs = 10_000, fallbackMs = 60_000): Promise<never> {
  const me = await call("whoami", {}, Whoami, deps.env);
  deps.log("started", { agent: me.name });
  let last: string | null = null;
  let lastSweep = 0;
  for (;;) {
    const signal = await signalOf(me.signal_url, deps);
    const changed = signal !== null && signal !== last;
    const due = deps.now() - lastSweep >= (signal === null ? fallbackMs : 10 * fallbackMs);
    if (changed || due || deps.store.retryDue(deps.now())) {
      await sweep(deps);
      lastSweep = deps.now();
      if (signal !== null) {
        last = signal;
      }
    }
    await Bun.sleep(intervalMs);
  }
}
