import { mkdirSync, openSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

// macOS rejects a Unix socket path longer than 104 bytes.
const MAX_SOCKET_PATH = 103;

export interface Isolated {
  dir: string;
  socket: string;
  endpoint: string;
  config: string;
}

/** Where an isolated server for this worktree keeps its socket, state, and log. */
export function isolatedFor(worktree: string): Isolated {
  const dir = resolve(worktree, "tmp/rex-isolated");
  const socket = join(dir, "s.sock");
  if (Buffer.byteLength(socket) > MAX_SOCKET_PATH) {
    throw new Error(`socket path ${socket} is longer than macOS allows; use a worktree with a shorter path`);
  }
  return { dir, socket, endpoint: `unix://${socket}`, config: resolve(worktree, "rex/config/init.lua") };
}

/** The command that runs the server, never touching saved sessions or the rex:try pointer. */
export function serverArgs(iso: Isolated): string[] {
  return [
    "rex", "--autostart=false", "server", "run",
    "--listen", iso.endpoint,
    "--state-dir", join(iso.dir, "state"),
    "--config", iso.config,
    "--restore=false",
  ];
}

/** The prefix for every command aimed at the isolated server. */
export function clientArgs(iso: Isolated): string[] {
  return ["rex", "--autostart=false", "-S", iso.endpoint];
}

async function reachable(iso: Isolated): Promise<boolean> {
  const proc = Bun.spawn([...clientArgs(iso), "whoami", "--json"], { stdout: "ignore", stderr: "ignore" });
  return (await proc.exited) === 0;
}

export async function startIsolated(worktree: string): Promise<Isolated> {
  const iso = isolatedFor(worktree);
  if (await reachable(iso)) throw new Error(`an isolated server is already running at ${iso.endpoint}; stop it first`);
  rmSync(iso.dir, { recursive: true, force: true });
  mkdirSync(join(iso.dir, "state"), { recursive: true });
  const log = openSync(join(iso.dir, "server.log"), "w");
  const proc = Bun.spawn(serverArgs(iso), {
    env: { ...process.env, REX_TRY_IGNORE: "1" },
    stdin: "ignore",
    stdout: log,
    stderr: log,
  });
  proc.unref();
  for (let attempt = 0; attempt < 50; attempt++) {
    if (await reachable(iso)) return iso;
    if (proc.exitCode !== null) break;
    await Bun.sleep(100);
  }
  throw new Error(`the isolated server didn't start; see ${join(iso.dir, "server.log")}`);
}

export async function stopIsolated(worktree: string): Promise<void> {
  const iso = isolatedFor(worktree);
  if (await reachable(iso)) {
    const proc = Bun.spawn([...clientArgs(iso), "server", "stop"], { stdout: "ignore", stderr: "inherit" });
    if ((await proc.exited) !== 0) throw new Error(`rex server stop failed for ${iso.endpoint}`);
  }
  rmSync(iso.dir, { recursive: true, force: true });
}
