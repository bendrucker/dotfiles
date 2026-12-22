import { mkdirSync, openSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

// macOS rejects a Unix socket path longer than 104 bytes.
const MAX_SOCKET_PATH = 103;

export interface Isolated {
  dir: string;
  socket: string;
  endpoint: string;
  config: string;
  wrapper: string;
}

/** Where an isolated server for this worktree keeps its socket, state, and log. */
export function isolatedFor(worktree: string): Isolated {
  const dir = resolve(worktree, "tmp/rex-isolated");
  const socket = join(dir, "s.sock");
  if (Buffer.byteLength(socket) > MAX_SOCKET_PATH) {
    throw new Error(`socket path ${socket} is longer than macOS allows; use a worktree with a shorter path`);
  }
  return {
    dir,
    socket,
    endpoint: `unix://${socket}`,
    config: resolve(worktree, "rex/config/init.lua"),
    wrapper: join(dir, "init.lua"),
  };
}

/** A config that hides the rex:try pointer, so a worktree whose init.lua follows it still loads its own config. */
export function wrapperLua(config: string): string {
  return `local hidden = os.getenv("HOME") .. "/.local/state/rex-try/"
local open = io.open
io.open = function(path, ...)
  if type(path) == "string" and path:sub(1, #hidden) == hidden then return nil, "hidden by rex-preview" end
  return open(path, ...)
end
dofile(${JSON.stringify(config)})
`;
}

/**
 * Links from the wrapper's folder to each entry beside the worktree's init.lua.
 * Rex resolves a plugin's module against the folder of the config it loaded,
 * which is the wrapper's.
 */
export function configLinks(iso: Isolated, entries: string[]): [target: string, path: string][] {
  const root = dirname(iso.config);
  return entries.filter((name) => name !== "init.lua").map((name) => [join(root, name), join(iso.dir, name)]);
}

/** REX_SERVER points every rex CLI the server's actions spawn at the isolated socket. */
export function serverEnv(iso: Isolated, env: Record<string, string | undefined>): Record<string, string | undefined> {
  return { ...env, REX_TRY_IGNORE: "1", REX_SERVER: iso.endpoint };
}

/** The command that runs the server, never touching saved sessions or the rex:try pointer. */
export function serverArgs(iso: Isolated): string[] {
  return [
    "rex", "--autostart=false", "server", "run",
    "--listen", iso.endpoint,
    "--state-dir", join(iso.dir, "state"),
    "--config", iso.wrapper,
    "--restore=false",
  ];
}

/** The prefix for every command aimed at the isolated server. */
export function clientArgs(iso: Isolated): string[] {
  return ["rex", "--autostart=false", "-S", iso.endpoint];
}

export async function reachable(iso: Isolated): Promise<boolean> {
  const proc = Bun.spawn([...clientArgs(iso), "whoami", "--json"], { stdout: "ignore", stderr: "ignore" });
  return (await proc.exited) === 0;
}

export async function startIsolated(worktree: string): Promise<Isolated> {
  const iso = isolatedFor(worktree);
  if (await reachable(iso)) {
    throw new Error(`an isolated server is already running at ${iso.endpoint}; stop it first`);
  }
  rmSync(iso.dir, { recursive: true, force: true });
  mkdirSync(join(iso.dir, "state"), { recursive: true });
  writeFileSync(iso.wrapper, wrapperLua(iso.config));
  for (const [target, path] of configLinks(iso, readdirSync(dirname(iso.config)))) {
    symlinkSync(target, path);
  }
  const check = Bun.spawn(["rex", "--autostart=false", "config", "check", iso.wrapper], { stdout: "ignore", stderr: "inherit" });
  if ((await check.exited) !== 0) {
    throw new Error(`${iso.config} has errors; the server would start with no actions`);
  }
  const log = openSync(join(iso.dir, "server.log"), "w");
  const proc = Bun.spawn(serverArgs(iso), {
    env: serverEnv(iso, process.env),
    stdin: "ignore",
    stdout: log,
    stderr: log,
  });
  proc.unref();
  for (let attempt = 0; attempt < 50; attempt++) {
    if (await reachable(iso)) {
      return iso;
    }
    if (proc.exitCode !== null) {
      break;
    }
    await Bun.sleep(100);
  }
  throw new Error(`the isolated server didn't start; see ${join(iso.dir, "server.log")}`);
}

export async function stopIsolated(worktree: string): Promise<void> {
  const iso = isolatedFor(worktree);
  if (await reachable(iso)) {
    const proc = Bun.spawn([...clientArgs(iso), "server", "stop"], { stdout: "ignore", stderr: "inherit" });
    if ((await proc.exited) !== 0) {
      throw new Error(`rex server stop failed for ${iso.endpoint}`);
    }
  }
  rmSync(iso.dir, { recursive: true, force: true });
}
