import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Prompt } from "./scene.ts";

// Lucide shapes for the 16 icon names rex.ui.pick accepts.
const ICONS: Record<string, string> = {
  document: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/>',
  folder: '<path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.7-.9l-.8-1.2A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2z"/>',
  branch: '<circle cx="6" cy="6" r="3"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M6 9v6"/><path d="M18 9a9 9 0 0 1-9 9"/>',
  terminal: '<path d="m4 17 6-6-6-6"/><path d="M12 19h8"/>',
  code: '<path d="m16 18 6-6-6-6"/><path d="m8 6-6 6 6 6"/>',
  server: '<rect x="2" y="2" width="20" height="8" rx="2"/><rect x="2" y="14" width="20" height="8" rx="2"/><path d="M6 6h.01M6 18h.01"/>',
  database: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14a9 3 0 0 0 18 0V5"/><path d="M3 12a9 3 0 0 0 18 0"/>',
  package: '<path d="m7.5 4.3 9 5.2"/><path d="M21 8a2 2 0 0 0-1-1.7l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.7l7 4a2 2 0 0 0 2 0l7-4a2 2 0 0 0 1-1.7z"/><path d="M3.3 7 12 12l8.7-5"/><path d="M12 22V12"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15 15 0 0 1 0 20 15 15 0 0 1 0-20"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
  person: '<circle cx="12" cy="8" r="5"/><path d="M20 21a8 8 0 0 0-16 0"/>',
  tag: '<path d="M12.6 2.6A2 2 0 0 0 11.2 2H4a2 2 0 0 0-2 2v7.2a2 2 0 0 0 .6 1.4l8.7 8.7a2.4 2.4 0 0 0 3.4 0l6.6-6.6a2.4 2.4 0 0 0 0-3.4z"/><circle cx="7.5" cy="7.5" r="1"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  star: '<path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8-6.2-3.2-6.2 3.2L7 14.2 2 9.3l6.9-1z"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
};

const SEARCH = '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>';

function escape(text: string): string {
  return text.replaceAll(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);
}

function svg(paths: string): string {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
}

/** The items whose title or subtitle contains the typed text, in their order. */
export function visibleItems(prompt: Prompt): NonNullable<Prompt["spec"]["items"]> {
  const items = prompt.spec.items ?? [];
  const query = prompt.spec.value?.trim().toLowerCase();
  if (!query) {
    return items;
  }
  return items.filter((i) => `${i.title ?? i.id} ${i.subtitle ?? ""}`.toLowerCase().includes(query));
}

const ROW_HEIGHT = 52;
export const WIDTH = 640;

/** The palette's height in CSS pixels, for the viewport the drawing is taken at. */
export function drawingHeight(prompt: Prompt): number {
  const rows = prompt.kind === "pick" ? Math.max(visibleItems(prompt).length, 1) : 0;
  return 48 + 32 + 56 + rows * ROW_HEIGHT + 48 + 32;
}

function row(item: NonNullable<Prompt["spec"]["items"]>[number], selected: boolean): string {
  const icon = item.icon && ICONS[item.icon] ? `<span class="icon">${svg(ICONS[item.icon])}</span>` : '<span class="icon"></span>';
  const subtitle = item.subtitle ? `<span class="subtitle">${escape(item.subtitle)}</span>` : "";
  const detail = item.detail ? `<span class="detail">${escape(item.detail)}</span>` : "";
  return `<li class="${selected ? "selected" : ""}">${icon}<span class="text"><span class="title">${escape(item.title ?? item.id)}</span>${subtitle}</span>${detail}</li>`;
}

/** A page that draws a rex.ui prompt the way the Mac palette lays it out, under a banner naming it a drawing. */
export function renderHtml(prompt: Prompt): string {
  const { title, placeholder, value } = prompt.spec;
  const field = value
    ? `<span class="value">${escape(value)}</span>`
    : `<span class="placeholder">${escape(placeholder ?? title)}</span>`;
  const items = visibleItems(prompt);
  const list = prompt.kind === "input"
    ? ""
    : `<ul>${items.length > 0 ? items.map((item, i) => row(item, i === 0)).join("") : '<li class="empty">No Results</li>'}</ul>`;
  const confirm = prompt.kind === "input" ? `Use “${escape(value ?? "")}”` : "Select";
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>${escape(title)}</title><style>
* { box-sizing: border-box; margin: 0; padding: 0; }
body { width: ${WIDTH}px; background: #1e1e2b; font: 14px -apple-system, "SF Pro Text", "Helvetica Neue", sans-serif; color: #e4e4ec; }
.banner { height: 48px; display: flex; align-items: center; justify-content: center; gap: 8px; background: repeating-linear-gradient(135deg, #f5c542 0 14px, #e0ad1f 14px 28px); color: #1e1e2b; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; font-size: 13px; }
.stage { padding: 16px 24px; }
.title { font-size: 12px; color: #8b8ca3; margin: 0 0 8px 4px; }
.palette { background: #2b2c3b; border: 1px solid #44455a; border-radius: 14px; box-shadow: 0 12px 32px rgba(0,0,0,.45); overflow: hidden; }
.field { margin: 8px; height: 40px; border-radius: 9px; background: #353647; display: flex; align-items: center; gap: 10px; padding: 0 12px; font-size: 15px; }
.field svg { width: 17px; height: 17px; color: #9a9bb0; flex: none; }
.placeholder { color: #7d7e94; }
ul { list-style: none; padding: 0 8px; }
li { height: ${ROW_HEIGHT}px; display: flex; align-items: center; gap: 12px; padding: 0 10px; border-radius: 8px; }
li.selected { background: #3d4d79; }
li.empty { justify-content: center; color: #9a9bb0; }
.icon { width: 18px; height: 18px; color: #a6a8c0; flex: none; }
.icon svg { width: 18px; height: 18px; }
.text { display: flex; flex-direction: column; min-width: 0; flex: 1; }
.text .title { font-size: 14px; color: #ececf3; margin: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.subtitle { font-size: 12px; color: #8b8ca3; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.detail { font-size: 12px; color: #9a9bb0; flex: none; }
.footer { height: 48px; display: flex; align-items: center; justify-content: flex-end; gap: 8px; padding: 0 16px; color: #c9cadb; font-size: 13px; border-top: 1px solid #383949; margin-top: 8px; }
kbd { font: 12px -apple-system, sans-serif; border: 1px solid #55566c; border-radius: 5px; padding: 1px 6px; color: #b4b5c8; }
</style></head><body>
<div class="banner">Drawing · not a screenshot of Rex</div>
<div class="stage">
<p class="title">${escape(title)}</p>
<div class="palette">
<div class="field">${svg(SEARCH)}${field}</div>
${list}
<div class="footer">${confirm} <kbd>↩</kbd></div>
</div>
</div>
</body></html>
`;
}

async function browser(session: string, args: string[]): Promise<void> {
  const proc = Bun.spawn(["agent-browser", "--session", session, ...args], { stdout: "ignore", stderr: "pipe" });
  const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) {
    throw new Error(`agent-browser ${args[0]} exited ${code}: ${stderr.trim()}`);
  }
}

/** Renders the prompt headlessly to a PNG at 2x. */
export async function draw(prompt: Prompt, out: string): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "rex-preview-drawing-"));
  const page = join(dir, "palette.html");
  const session = "rex-preview";
  writeFileSync(page, renderHtml(prompt));
  try {
    await browser(session, ["set", "viewport", String(WIDTH), String(drawingHeight(prompt)), "2"]);
    await browser(session, ["open", `file://${page}`]);
    await browser(session, ["screenshot", "--full", out]);
  } finally {
    await browser(session, ["close"]).catch(() => undefined);
    rmSync(dir, { recursive: true, force: true });
  }
}
