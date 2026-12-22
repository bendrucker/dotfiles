import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { clientArgs } from "./isolated.ts";
import { array, number, optionalString, record, ShapeError, string, strings } from "./shapes.ts";
import type { Isolated } from "./isolated.ts";
import { renderFrames } from "./terminal.ts";
import type { Frame, Look } from "./terminal.ts";

export type Step =
  | { type: string; delay: number }
  | { send: string; submit: boolean }
  | { key: string[] }
  | { wait: number }
  | { until: string; timeout: number }
  | { shot: string }
  | { rex: string[] };

export interface Script {
  size: string;
  cwd?: string;
  command?: string[];
  /** A block flavor to open in place of a terminal, such as a Lua block a plugin defines. */
  flavor?: string;
  interval: number;
  hold: number;
  steps: Step[];
}

/** One step, with its defaults filled in. Each step has exactly one action key. */
export function parseStep(value: unknown, what: string): Step {
  const step = record(value, what);
  const keys = Object.keys(step);
  const has = (key: string, ...options: string[]) => key in step && keys.every((k) => k === key || options.includes(k));
  if (has("type", "delay")) {
    return { type: string(step.type, `${what}.type`), delay: step.delay === undefined ? 60 : number(step.delay, `${what}.delay`) };
  }
  if (has("send", "submit")) {
    return { send: string(step.send, `${what}.send`), submit: step.submit === true };
  }
  if (has("key")) {
    return { key: typeof step.key === "string" ? [step.key] : strings(step.key, `${what}.key`) };
  }
  if (has("wait")) {
    return { wait: number(step.wait, `${what}.wait`) };
  }
  if (has("until", "timeout")) {
    return { until: string(step.until, `${what}.until`), timeout: step.timeout === undefined ? 10_000 : number(step.timeout, `${what}.timeout`) };
  }
  if (has("shot")) {
    return { shot: string(step.shot, `${what}.shot`) };
  }
  if (has("rex")) {
    return { rex: strings(step.rex, `${what}.rex`) };
  }
  throw new ShapeError(`${what} has keys ${keys.join(", ")}, which name no step`);
}

export function parseScript(value: unknown): Script {
  const script = record(value, "script");
  const size = optionalString(script.size, "script.size") ?? "100x30";
  if (script.command !== undefined && script.flavor !== undefined) {
    throw new ShapeError("script names both a command and a flavor");
  }
  if (!/^\d+x\d+$/.test(size)) {
    throw new ShapeError(`script.size ${size} isn't COLUMNSxROWS`);
  }
  return {
    size,
    cwd: optionalString(script.cwd, "script.cwd"),
    command: script.command === undefined ? undefined : strings(script.command, "script.command"),
    flavor: optionalString(script.flavor, "script.flavor"),
    interval: script.interval === undefined ? 100 : number(script.interval, "script.interval"),
    hold: script.hold === undefined ? 1500 : number(script.hold, "script.hold"),
    steps: array(script.steps, "script.steps").map((step, i) => parseStep(step, `script.steps[${i}]`)),
  };
}

export function parseSize(size: string): { columns: number; rows: number } {
  const [columns, rows] = size.split("x").map(Number);
  return { columns, rows };
}

/** The first block id that `rex block ls` lists. */
export function firstBlock(stdout: string): string {
  const [block] = array(record(JSON.parse(stdout), "block list").blocks, "block list.blocks");
  if (block === undefined) {
    throw new Error("the cast session has no block");
  }
  return string(record(block, "block").block_id, "block.block_id");
}

async function rex(iso: Isolated, args: string[], stdin?: string): Promise<string> {
  const proc = Bun.spawn([...clientArgs(iso), ...args], { stdin: stdin === undefined ? "ignore" : "pipe", stdout: "pipe", stderr: "pipe" });
  if (stdin !== undefined && proc.stdin) {
    proc.stdin.write(stdin);
    await proc.stdin.end();
  }
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) {
    throw new Error(`rex ${args.join(" ")} exited ${code}: ${stderr.trim()}`);
  }
  return stdout;
}

/** Opens the cast's session on the isolated server, sized as the script asks, and returns its block. */
export async function openBlock(iso: Isolated, script: Script, label: string, worktree: string): Promise<string> {
  const cwd = resolve(worktree, script.cwd ?? ".");
  await rex(iso, ["session", "new", label, "-c", cwd, ...(script.command ? ["--keep-open", "--", ...script.command] : [])]);
  const block = script.flavor === undefined
    ? firstBlock(await rex(iso, ["block", "ls", "-s", label, "--json"]))
    : (await rex(iso, ["block", "new", "-s", label, script.flavor])).trim();
  const { columns, rows } = parseSize(script.size);
  await rex(iso, ["block", "call", "-b", block, "resize", JSON.stringify({ columns, rows })]);
  return block;
}

/** Closes the cast's session, which outlives the cast on a server that was already running. */
export async function closeSession(iso: Isolated, label: string): Promise<void> {
  await rex(iso, ["kill", label]);
}

/** Where `shoot` writes when no -o is given: the worktree's tmp/, named for the block without its colon. */
export function paneShotPath(worktree: string, block: string): string {
  return join(resolve(worktree, "tmp"), `${block.replaceAll(/[^\w.-]+/g, "-")}.png`);
}

/** The cast's output path without a media extension, so `-o x.png` and `-o x.mp4` both name x.mp4 and x.gif. */
export function castBase(out: string): string {
  return out.replace(/\.(mp4|gif|png|jpe?g|webm|mov)$/i, "");
}

export async function blockSize(iso: Isolated, block: string): Promise<{ columns: number; rows: number }> {
  const size = record(JSON.parse(await rex(iso, ["block", "call", "-b", block, "size"])), "block size");
  return { columns: number(size.columns, "block size.columns"), rows: number(size.rows, "block size.rows") };
}

export function capture(iso: Isolated, block: string, format: "vt" | "text" = "vt"): Promise<string> {
  return rex(iso, ["capture", "-b", block, "--format", format]);
}

/** Keeps a frame only when the screen changed since the last one. */
export class Recorder {
  frames: Frame[] = [];
  shots: { name: string; frame: number }[] = [];
  private readonly start = performance.now();

  add(vt: string): void {
    if (this.frames.at(-1)?.vt !== vt) {
      this.frames.push({ at: Math.round(performance.now() - this.start), vt });
    }
  }

  shot(name: string): void {
    this.shots.push({ name, frame: this.frames.length - 1 });
  }
}

async function waitFor(iso: Isolated, block: string, pattern: string, timeout: number): Promise<void> {
  const re = new RegExp(pattern, "m");
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) {
    if (re.test(await capture(iso, block, "text"))) {
      return;
    }
    await Bun.sleep(100);
  }
  throw new Error(`timed out after ${timeout}ms waiting for /${pattern}/`);
}

async function typeText(iso: Isolated, block: string, text: string, delay: number): Promise<void> {
  for (const char of text) {
    // rex send drops a trailing newline, so a typed newline goes as a key press.
    await (char === "\n" ? rex(iso, ["send-key", "-b", block, "enter"]) : rex(iso, ["send", "-b", block], char));
    await Bun.sleep(delay);
  }
}

export async function runStep(iso: Isolated, block: string, step: Step, recorder: Recorder): Promise<void> {
  if ("type" in step) {
    await typeText(iso, block, step.type, step.delay);
  } else if ("send" in step) {
    await rex(iso, ["send", "-b", block, ...(step.submit ? ["--submit"] : [])], step.send);
  } else if ("key" in step) {
    await rex(iso, ["send-key", "-b", block, ...step.key]);
  } else if ("wait" in step) {
    await Bun.sleep(step.wait);
  } else if ("until" in step) {
    await waitFor(iso, block, step.until, step.timeout);
  } else if ("shot" in step) {
    recorder.add(await capture(iso, block));
    recorder.shot(step.shot);
  } else {
    await rex(iso, step.rex);
  }
}

/** Runs the steps while sampling the block's screen every interval, and returns what changed. */
export async function recordBlock(iso: Isolated, block: string, script: Script): Promise<Recorder> {
  const recorder = new Recorder();
  const stop = new AbortController();
  const sampler = (async () => {
    while (!stop.signal.aborted) {
      recorder.add(await capture(iso, block));
      await Bun.sleep(script.interval);
    }
  })();
  try {
    for (const step of script.steps) {
      await runStep(iso, block, step, recorder);
    }
    await Bun.sleep(script.hold);
  } finally {
    stop.abort();
    await sampler;
  }
  recorder.add(await capture(iso, block));
  return recorder;
}

/** The ffmpeg concat list that shows each frame until the next one, and the last for `hold`. */
export function concatList(frames: Frame[], paths: string[], hold: number): string {
  const lines = frames.flatMap((frame, i) => {
    const next = frames[i + 1]?.at ?? frame.at + hold;
    return [`file '${paths[i]}'`, `duration ${((next - frame.at) / 1000).toFixed(3)}`];
  });
  return `${[...lines, `file '${paths.at(-1)}'`].join("\n")}\n`;
}

async function ffmpeg(args: string[]): Promise<void> {
  const proc = Bun.spawn(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", ...args], { stdout: "ignore", stderr: "pipe" });
  const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) {
    throw new Error(`ffmpeg exited ${code}: ${stderr.trim()}`);
  }
}

export interface CastOutput {
  mp4: string;
  gif: string;
  shots: string[];
}

/** Renders every frame, then encodes them at their recorded timing as MP4 and GIF beside the named shots. */
export async function encode(recorder: Recorder, out: string, look: Look, script: Script): Promise<CastOutput> {
  const base = castBase(out);
  const framesDir = `${base}.frames`;
  rmSync(framesDir, { recursive: true, force: true });
  mkdirSync(framesDir, { recursive: true });
  const paths = recorder.frames.map((_, i) => join(framesDir, `${String(i).padStart(5, "0")}.png`));
  const shots = recorder.shots.map(({ name, frame }) => ({ frame, path: join(dirname(out), `${name}.png`) }));
  const { columns, rows } = parseSize(script.size);
  await renderFrames(recorder.frames.map((f) => f.vt), [...paths.map((path, frame) => ({ frame, path })), ...shots], { look, columns, rows });
  const list = join(framesDir, "list.txt");
  writeFileSync(list, concatList(recorder.frames, paths, script.hold));
  const mp4 = `${base}.mp4`;
  const gif = `${base}.gif`;
  await ffmpeg(["-f", "concat", "-safe", "0", "-i", list, "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2,format=yuv420p", "-r", "30", "-c:v", "libx264", "-movflags", "+faststart", mp4]);
  await ffmpeg(["-i", mp4, "-vf", "fps=15,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=none", gif]);
  return { mp4, gif, shots: shots.map((s) => s.path) };
}
