import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { array, boolean, number, record, string, type Json } from "./shapes.ts";
import type { Prompt, Scene } from "./scene.ts";

export interface Window {
  owner: string;
  pid: number;
  id: number;
  name: string;
  bundle: string | null;
  bounds: { X: number; Y: number; Width: number; Height: number };
}

export interface Screen {
  locked: boolean;
  screen_recording: boolean | null;
  windows: Window[];
}

function parseWindow(value: unknown, what: string): Window {
  const w = record(value, what);
  const b = record(w.bounds, `${what}.bounds`);
  return {
    owner: string(w.owner, `${what}.owner`),
    pid: number(w.pid, `${what}.pid`),
    id: number(w.id, `${what}.id`),
    name: string(w.name, `${what}.name`),
    bundle: w.bundle === null ? null : string(w.bundle, `${what}.bundle`),
    bounds: { X: number(b.X, "X"), Y: number(b.Y, "Y"), Width: number(b.Width, "Width"), Height: number(b.Height, "Height") },
  };
}

export function parseScreen(value: unknown): Screen {
  const s = record(value, "screen");
  return {
    locked: boolean(s.locked, "screen.locked"),
    screen_recording: s.screen_recording === null ? null : boolean(s.screen_recording, "screen.screen_recording"),
    windows: array(s.windows, "screen.windows").map((w, i) => parseWindow(w, `windows[${i}]`)),
  };
}

// Front-to-back normal windows, plus the two tells of a locked screen.
const SCREEN_JXA = `
ObjC.import('CoreGraphics');
ObjC.import('AppKit');
const cf = $.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements, $.kCGNullWindowID);
const all = [];
for (let i = 0; i < $.CFArrayGetCount(cf); i++) all.push(ObjC.deepUnwrap(ObjC.castRefToObject($.CFArrayGetValueAtIndex(cf, i))));
const locked = all.some(w => w.kCGWindowOwnerName === 'loginwindow' || (w.kCGWindowOwnerName === 'Window Server' && /Shield/.test(w.kCGWindowName || '')));
let access = null;
try { ObjC.bindFunction('CGPreflightScreenCaptureAccess', ['bool', []]); access = $.CGPreflightScreenCaptureAccess(); } catch (e) {}
const windows = all.filter(w => (w.kCGWindowLayer || 0) === 0).map(w => {
  const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(w.kCGWindowOwnerPID);
  return { owner: w.kCGWindowOwnerName || '', pid: w.kCGWindowOwnerPID, id: w.kCGWindowNumber, name: w.kCGWindowName || '', bundle: app.isNil() ? null : ObjC.unwrap(app.bundleIdentifier), bounds: w.kCGWindowBounds };
});
JSON.stringify({ locked, screen_recording: access, windows });
`;

export interface Host {
  exec(argv: string[]): Promise<{ code: number; stdout: string; stderr: string }>;
  sleep(ms: number): Promise<void>;
}

export const realHost: Host = {
  async exec(argv) {
    const proc = Bun.spawn(argv, { stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { code, stdout, stderr };
  },
  sleep: (ms) => Bun.sleep(ms),
};

export async function screen(host: Host): Promise<Screen> {
  const out = await host.exec(["osascript", "-l", "JavaScript", "-e", SCREEN_JXA]);
  if (out.code !== 0) throw new Error(`window list failed: ${out.stderr.trim()}`);
  return parseScreen(JSON.parse(out.stdout));
}

/** Seconds since the last keyboard or mouse input, from IOHIDSystem's HIDIdleTime in nanoseconds. */
export function idleSeconds(ioreg: string): number {
  const match = /"HIDIdleTime" = (\d+)/.exec(ioreg);
  if (!match?.[1]) throw new Error("ioreg reported no HIDIdleTime");
  return Number(match[1]) / 1e9;
}

async function idle(host: Host): Promise<number> {
  return idleSeconds(await must(host, ["ioreg", "-c", "IOHIDSystem", "-d", "4", "-r", "-k", "HIDIdleTime"]));
}

/** How long the person must leave the keyboard and mouse alone before a capture takes them over. */
export const IDLE_SECONDS = 120;

export class UnavailableError extends Error {
  override name = "UnavailableError";
}

/** Why a real capture can't be taken right now, or null when it can. */
export function unavailable(s: Screen, idleFor: number): string | null {
  if (s.locked) return "screen-locked";
  if (idleFor < IDLE_SECONDS) return "in-use";
  if (s.screen_recording === false) return "no-screen-recording";
  if (!s.windows.some((w) => w.owner === "Rex")) return "no-rex-window";
  return null;
}

export interface CaptureOptions {
  scene: Scene;
  /** Every prompt the scene asks, as recorded, to type the answers by title. */
  prompts: Prompt[];
  out: string;
  client?: string;
  settleMs?: number;
}

async function must(host: Host, argv: string[]): Promise<string> {
  const out = await host.exec(argv);
  if (out.code !== 0) throw new Error(`${argv.slice(0, 4).join(" ")} exited ${out.code}: ${out.stderr.trim()}`);
  return out.stdout;
}

async function waitFor<T>(host: Host, what: string, probe: () => Promise<T | undefined>): Promise<T> {
  for (let i = 0; i < 30; i++) {
    const found = await probe();
    if (found !== undefined) return found;
    await host.sleep(100);
  }
  throw new Error(`timed out waiting for ${what}`);
}

function sessionId(stdout: string): string {
  return string(record(JSON.parse(stdout), "rex session new").session_id, "session_id");
}

function actions(stdout: string): { name: string; title?: string }[] {
  return array(record(JSON.parse(stdout), "rex actions").actions, "actions").map((value, i) => {
    const action: Json = record(value, `actions[${i}]`);
    const title = action.title === undefined ? undefined : string(action.title, `actions[${i}].title`);
    return { name: string(action.name, `actions[${i}].name`), title };
  });
}

// Keys go to the frontmost app. Each keystroke checks for Rex first.
const KEYSTROKE = [
  "on run argv",
  'tell application "System Events"',
  "set frontApp to name of first application process whose frontmost is true",
  'if frontApp is not "Rex" then error "Rex is not in front"',
  'if item 1 of argv is "text" then keystroke (item 2 of argv)',
  'if item 1 of argv is "key" then key code ((item 2 of argv) as integer)',
  "end tell",
  "end run",
].flatMap((line) => ["-e", line]);
const RETURN = "36";
const ESCAPE = "53";

/** Whether Rex is in front with the scratch window as its top window, the palette's untitled window aside. */
export function scratchInFront(s: Screen, win: number): boolean {
  const titled = s.windows.find((w) => w.owner === "Rex" && w.name !== "");
  return s.windows[0]?.owner === "Rex" && titled?.id === win;
}

let lastPress = 0;

/**
 * Input newer than this script's own last keystroke means the person is back,
 * whose typing would otherwise go into the scratch palette.
 */
export function personTyped(idleFor: number, sinceLastPress: number): boolean {
  return idleFor + 0.25 < sinceLastPress;
}

async function press(host: Host, win: number, kind: "text" | "key", value: string): Promise<void> {
  if (!scratchInFront(await screen(host), win)) throw new Error("the scratch window lost focus, so typing stopped");
  if (lastPress && personTyped(await idle(host), (Date.now() - lastPress) / 1000)) {
    throw new Error("the person used the keyboard or mouse, so typing stopped");
  }
  await must(host, ["osascript", ...KEYSTROKE, kind, value]);
  lastPress = Date.now();
}

/** The palette title for an action, which only an action in the loaded config has. */
export function actionTitle(stdout: string, action: string): string {
  const found = actions(stdout).find((a) => a.name === action);
  if (!found) throw new Error(`${action} isn't in the running config. Load the worktree with mise run rex:try first.`);
  return found.title ?? found.name;
}

/** The text typed to pick each answer: its item's title, which the palette filters on. */
export function answerTitles(scene: Scene, prompts: Prompt[]): string[] {
  return (scene.answers ?? []).map((id, index) => {
    const item = prompts[index]?.spec.items?.find((i) => i.id === id);
    return item?.title ?? id;
  });
}

// rex.ui prompts only open for an action the app itself started, so this
// runs the action from the palette the way a person would.
async function runInPalette(host: Host, rex: string[], win: number, options: CaptureOptions): Promise<void> {
  const title = actionTitle(await must(host, ["rex", "actions", "--json"]), options.scene.action);
  const settle = options.settleMs ?? 1500;
  await must(host, [...rex, "do", "client.palette.toggle"]);
  await host.sleep(400);
  await press(host, win, "text", title);
  await host.sleep(400);
  await press(host, win, "key", RETURN);
  await host.sleep(settle);
  for (const answer of answerTitles(options.scene, options.prompts)) {
    await press(host, win, "text", answer);
    await host.sleep(400);
    await press(host, win, "key", RETURN);
    await host.sleep(settle);
  }
  if (options.scene.type) {
    await press(host, win, "text", options.scene.type);
    await host.sleep(400);
  }
}


/**
 * Opens a scratch session in a new Rex window, shows the scene's prompt there,
 * captures that window, and closes everything it opened.
 */
export async function capture(host: Host, options: CaptureOptions): Promise<void> {
  const before = await screen(host);
  const reason = unavailable(before, await idle(host));
  if (reason) throw new UnavailableError(reason);

  const rex = ["rex", ...(options.client ? ["-C", options.client] : [])];
  const label = `rex-preview-${process.pid}`;
  const front = before.windows[0];
  const rexApp = before.windows.find((w) => w.owner === "Rex");
  const known = new Set(before.windows.map((w) => w.id));
  const scratch = mkdtempSync(join(tmpdir(), "rex-preview-"));
  const cleanup: (() => Promise<unknown>)[] = [];

  try {
    const created = { session_id: sessionId(await must(host, ["rex", "session", "new", label, "-c", scratch, "--json"])) };
    cleanup.unshift(() => host.exec(["rex", "session", "kill", created.session_id]));

    // Client actions go to the app's key window, which only a new window in
    // an active app becomes.
    if (rexApp?.bundle) await must(host, ["open", "-b", rexApp.bundle]);
    await must(host, [...rex, "do", "client.window.new"]);
    const win = await waitFor(host, "the new Rex window", async () => {
      const top = (await screen(host)).windows.find((w) => w.owner === "Rex");
      return top && !known.has(top.id) ? top : undefined;
    });
    cleanup.unshift(async () => {
      await press(host, win.id, "key", ESCAPE).catch(() => undefined);
      await host.sleep(300);
      if (!scratchInFront(await screen(host), win.id)) {
        process.stderr.write(`rex-preview: Rex window ${win.id} is no longer in front, so it was left open\n`);
        return;
      }
      await host.exec([...rex, "do", "client.window.close"]);
    });

    await must(host, [...rex, "do", "session.select", `session_id=${created.session_id}`]);
    await waitFor(host, "the scratch session in the new window", async () => {
      const shown = (await screen(host)).windows.find((w) => w.id === win.id);
      return shown?.name.endsWith(` - ${label}`) ? shown : undefined;
    });

    await runInPalette(host, rex, win.id, options);
    // The palette is a window of its own, so this takes the window's rectangle
    // rather than the window.
    const { X, Y, Width, Height } = win.bounds;
    await must(host, ["screencapture", "-x", "-R", `${X},${Y},${Width},${Height}`, "-t", "png", options.out]);
  } finally {
    for (const step of cleanup) {
      await step().catch((error: unknown) => process.stderr.write(`rex-preview: cleanup: ${String(error)}\n`));
    }
    rmSync(scratch, { recursive: true, force: true });
    if (front && front.owner !== "Rex" && front.bundle) await host.exec(["open", "-b", front.bundle]);
  }
}
