// Which Inbox thread each cloud session asks in, and how far the watcher has
// read it. The MCP child (spawned by tailgate per caller) writes asks and the
// launchd watcher reads them, so both open the same WAL database.

import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface Ask {
  session: string;
  thread_id: string;
  /** The message holding the newest open question, for `withdraw`. */
  message_id: string;
  /** read_thread's cursor: the watcher forwards only what the person wrote after it. */
  cursor: string;
  state: "open" | "ended";
  /** Earliest epoch ms the watcher may try this session again after a failed wake. */
  retry_at: number;
  failures: number;
  updated_at: number;
}

export function databasePath(env: Record<string, string | undefined> = process.env): string {
  const state = env.XDG_STATE_HOME || join(env.HOME || homedir(), ".local", "state");
  return join(state, "plannotator-bridge", "bridge.db");
}

export class Store {
  readonly db: Database;

  constructor(path = databasePath()) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new Database(path, { create: true });
    this.db.run("PRAGMA journal_mode = WAL");
    this.db.run("PRAGMA busy_timeout = 5000");
    this.db.run(`CREATE TABLE IF NOT EXISTS asks (
      session TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      cursor TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'open',
      retry_at INTEGER NOT NULL DEFAULT 0,
      failures INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    )`);
  }

  get(session: string): Ask | null {
    return this.db.query<Ask, [string]>("SELECT * FROM asks WHERE session = ?").get(session);
  }

  /** Records a question. Each session keeps one thread, and a later ask reopens it without skipping an unforwarded answer. */
  asked(session: string, thread_id: string, message_id: string, cursor: string, now = Date.now()): void {
    this.db
      .query(
        `INSERT INTO asks (session, thread_id, message_id, cursor, state, retry_at, failures, updated_at)
         VALUES (?1, ?2, ?3, ?4, 'open', 0, 0, ?5)
         ON CONFLICT(session) DO UPDATE SET thread_id = ?2, message_id = ?3, cursor = CASE WHEN state = 'open' THEN cursor ELSE ?4 END, state = 'open', retry_at = 0, failures = 0, updated_at = ?5`,
      )
      .run(session, thread_id, message_id, cursor, now);
  }

  open(now = Date.now(), idleMs = IDLE_MS): Ask[] {
    return this.db
      .query<Ask, [number, number]>("SELECT * FROM asks WHERE state = 'open' AND retry_at <= ?1 AND updated_at >= ?2 ORDER BY updated_at")
      .all(now, now - idleMs);
  }

  /** Whether a failed wake is due another try. */
  retryDue(now = Date.now()): boolean {
    return this.db.query("SELECT 1 FROM asks WHERE state = 'open' AND failures > 0 AND retry_at <= ?").get(now) !== null;
  }

  advanced(session: string, cursor: string, now = Date.now()): void {
    this.db.query("UPDATE asks SET cursor = ?2, retry_at = 0, failures = 0, updated_at = ?3 WHERE session = ?1").run(session, cursor, now);
  }

  failed(session: string, now = Date.now()): number {
    const failures = (this.get(session)?.failures ?? 0) + 1;
    const wait = Math.min(RETRY_FIRST_MS * 2 ** (failures - 1), RETRY_MAX_MS);
    this.db.query("UPDATE asks SET failures = ?2, retry_at = ?3 WHERE session = ?1").run(session, failures, now + wait);
    return failures;
  }

  ended(session: string, now = Date.now()): void {
    this.db.query("UPDATE asks SET state = 'ended', updated_at = ?2 WHERE session = ?1").run(session, now);
  }

  close(): void {
    this.db.close();
  }
}

/** The watcher skips a session that asked nothing for a week. Asking again resumes it. */
export const IDLE_MS = 7 * 24 * 60 * 60 * 1000;
const RETRY_FIRST_MS = 30_000;
const RETRY_MAX_MS = 10 * 60_000;
