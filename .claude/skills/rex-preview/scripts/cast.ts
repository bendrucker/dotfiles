import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { clientArgs } from "./isolated.ts";
import type { Isolated } from "./isolated.ts";
import { renderFrames } from "./terminal.ts";
import type { Frame, Look } from "./terminal.ts";

const Step = z.union([
  z.object({ type: z.string(), delay: z.number().default(60) }).strict(),
  z.object({ send: z.string(), submit: z.boolean().default(false) }).strict(),
  z.object({ key: z.union([z.string(), z.array(z.string())]) }).strict(),
  z.object({ wait: z.number() }).strict(),
  z.object({ until: z.string(), timeout: z.number().default(10_000) }).strict(),
  z.object({ shot: z.string() }).strict(),
  z.object({ rex: z.array(z.string()) }).strict(),
]);
export type Step = z.infer<typeof Step>;

export const Script = z.object({
  size: z.string().regex(/^\d+x\d+$/).default("100x30"),
  cwd: z.string().optional(),
  command: z.array(z.string()).optional(),
  interval: z.number().default(100),
  hold: z.number().default(1500),
  steps: z.array(Step),
});
export type Script = z.infer<typeof Script>;

export function parseSize(size: string): { columns: number; rows: number } {
  const [columns, rows] = size.split("x").map(Number);
  return { columns, rows };
}

const BlockList = z.union([
  z.array(z.object({ id: z.string() }).loose()),
  z.object({ blocks: z.array(z.object({ id: z.string() }).loose()) }).loose(),
]);

/** The first block id that `rex block ls` lists. */
export function firstBlock(stdout: string): string {
  const parsed = BlockList.parse(JSON.parse(stdout));
  const blocks = Array.isArray(parsed) ? parsed : parsed.blocks;
  if (blocks.length === 0) {
    throw new Error("the cast session has no block");
  }
  return blocks[0].id;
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
  const block = firstBlock(await rex(iso, ["block", "ls", "-s", label, "--json"]));
  const { columns, rows } = parseSize(script.size);
  await rex(iso, ["block", "call", "-b", block, "resize", JSON.stringify({ columns, rows })]);
  return block;
}

/** Finds the first object with numeric columns and rows, wherever the size call nests it. */
export function findSize(value: unknown): { columns: number; rows: number } | undefined {
  const size = z.object({ columns: z.number(), rows: z.number() }).safeParse(value);
  if (size.success) {
    return size.data;
  }
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) {
      const found = findSize(child);
      if (found) {
        return found;
      }
    }
  }
  return undefined;
}

export async function blockSize(iso: Isolated, block: string): Promise<{ columns: number; rows: number }> {
  const stdout = await rex(iso, ["block", "call", "-b", block, "size"]);
  const size = findSize(JSON.parse(stdout));
  if (!size) {
    throw new Error(`no columns and rows in the size of ${block}: ${stdout.trim()}`);
  }
  return size;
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
    await rex(iso, ["send-key", "-b", block, ...[step.key].flat()]);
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
export async function record(iso: Isolated, block: string, script: Script): Promise<Recorder> {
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
  const base = out.replace(/\.(mp4|gif)$/, "");
  const framesDir = `${base}.frames`;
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
