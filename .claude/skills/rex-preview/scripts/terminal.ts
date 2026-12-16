import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { record, optionalString } from "./shapes.ts";

export interface Frame {
  /** Milliseconds since the recording started. */
  at: number;
  /** The block's screen in `rex capture` VT format. */
  vt: string;
}

export interface Look {
  palette: string;
  font: string;
  theme: Record<string, string>;
}

// Rex uses Ghostty's palettes, so these are Ghostty's values for the names rex/settings.json can pick.
const PALETTES: Record<string, Record<string, string>> = {
  "Catppuccin Mocha": {
    background: "#1e1e2e", foreground: "#cdd6f4", cursor: "#f5e0dc", selectionBackground: "#585b70",
    black: "#45475a", red: "#f38ba8", green: "#a6e3a1", yellow: "#f9e2af",
    blue: "#89b4fa", magenta: "#f5c2e7", cyan: "#94e2d5", white: "#bac2de",
    brightBlack: "#585b70", brightRed: "#f38ba8", brightGreen: "#a6e3a1", brightYellow: "#f9e2af",
    brightBlue: "#89b4fa", brightMagenta: "#f5c2e7", brightCyan: "#94e2d5", brightWhite: "#a6adc8",
  },
};

/** The dark palette and font the worktree's rex/settings.json gives the Mac app. */
export function lookFor(worktree: string): Look {
  const settings = record(JSON.parse(readFileSync(resolve(worktree, "rex/settings.json"), "utf8")), "rex/settings.json");
  const palette = optionalString(settings["themes.dark.palette"], "themes.dark.palette") ?? "Catppuccin Mocha";
  const theme = PALETTES[palette];
  if (!theme) {
    throw new Error(`no colors for the Rex palette "${palette}"; add it to PALETTES in terminal.ts`);
  }
  return { palette, font: optionalString(settings["terminal.typography.font"], "terminal.typography.font") ?? "monospace", theme };
}

/** `rex capture` always ends with a newline, which would scroll a full screen up a row. */
export function screenText(vt: string): string {
  return vt.endsWith("\n") ? vt.slice(0, -1) : vt;
}

function read(specifier: string): string {
  return readFileSync(Bun.resolveSync(specifier, import.meta.dir), "utf8");
}

export interface Xterm {
  css: string;
  js: string;
  unicode11: string;
}

/** xterm.js from the pinned packages. Run `bun install` first: Bun auto-installs only in a checkout with no node_modules. */
export function loadXterm(): Xterm {
  return {
    css: read("@xterm/xterm/css/xterm.css"),
    js: read("@xterm/xterm/lib/xterm.js"),
    unicode11: read("@xterm/addon-unicode11/lib/addon-unicode11.js"),
  };
}

/** A page with one xterm.js terminal the size of the block, and show(i) to draw frame i into it. */
export function terminalHtml(xterm: Xterm, look: Look, size: { columns: number; rows: number }): string {
  const options = {
    cols: size.columns,
    rows: size.rows,
    fontFamily: `"${look.font}", monospace`,
    fontSize: 14,
    theme: look.theme,
    convertEol: true,
    cursorInactiveStyle: "none",
    allowProposedApi: true,
    scrollback: 0,
  };
  return `<!doctype html>
<html><head><meta charset="utf-8"><style>${xterm.css}
body { margin: 0; background: ${look.theme.background}; }
#t { display: inline-block; padding: 10px; background: ${look.theme.background}; }
</style></head><body><div id="t"></div>
<script>${xterm.js}</script>
<script>${xterm.unicode11}</script>
<script src="frames.js"></script>
<script>
const term = new Terminal(${JSON.stringify(options)});
term.loadAddon(new Unicode11Addon.Unicode11Addon());
term.unicode.activeVersion = "11";
term.open(document.getElementById("t"));
window.show = async (i) => {
  await document.fonts.load('14px "${look.font}"');
  term.reset();
  await new Promise((done) => term.write(FRAMES[i], done));
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  return i;
};
</script></body></html>
`;
}

/** The agent-browser commands that draw each frame and screenshot the terminal into its path. */
export function batchCommands(page: string, shots: { frame: number; path: string }[]): string[][] {
  return [
    ["set", "viewport", "2400", "1600", "2"],
    ["open", `file://${page}`],
    ...shots.flatMap(({ frame, path }) => [["eval", `show(${frame})`], ["screenshot", "#t", path]]),
  ];
}

async function browserBatch(commands: string[][]): Promise<void> {
  const session = `rex-preview-${process.pid}`;
  const proc = Bun.spawn(["agent-browser", "--session", session, "batch", "--bail"], { stdin: "pipe", stdout: "ignore", stderr: "pipe" });
  proc.stdin.write(JSON.stringify(commands));
  await proc.stdin.end();
  const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  await Bun.spawn(["agent-browser", "--session", session, "close"], { stdout: "ignore", stderr: "ignore" }).exited;
  if (code !== 0) {
    throw new Error(`agent-browser batch exited ${code}: ${stderr.trim()}`);
  }
}

export interface RenderOptions {
  look: Look;
  columns: number;
  rows: number;
}

/** Renders the chosen frames to PNGs at 2x, in one browser session. */
export async function renderFrames(frames: string[], shots: { frame: number; path: string }[], options: RenderOptions): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "rex-preview-terminal-"));
  const page = join(dir, "terminal.html");
  writeFileSync(join(dir, "frames.js"), `window.FRAMES = ${JSON.stringify(frames.map(screenText))};\n`);
  writeFileSync(page, terminalHtml(loadXterm(), options.look, options));
  try {
    await browserBatch(batchCommands(page, shots));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
