import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { batchCommands, lookFor, screenText, terminalHtml } from "./terminal.ts";

function worktreeWith(settings: object): string {
  const dir = mkdtempSync(join(tmpdir(), "rex-preview-look-"));
  Bun.spawnSync(["mkdir", "-p", join(dir, "rex")]);
  writeFileSync(join(dir, "rex/settings.json"), JSON.stringify(settings));
  return dir;
}

test("lookFor takes the dark palette and font from rex/settings.json", () => {
  const look = lookFor(worktreeWith({ "themes.dark.palette": "Catppuccin Mocha", "terminal.typography.font": "Mono NF" }));
  expect(look.font).toBe("Mono NF");
  expect(look.theme.background).toBe("#1e1e2e");
});

test("lookFor refuses a palette it has no colors for", () => {
  expect(() => lookFor(worktreeWith({ "themes.dark.palette": "Nord" }))).toThrow('"Nord"');
});

test("screenText drops only the newline capture always appends", () => {
  expect(screenText("a\nb\n")).toBe("a\nb");
  expect(screenText("a\n\n")).toBe("a\n");
});

test("terminalHtml sizes the terminal to the block and inlines the xterm.js it is given", () => {
  const xterm = { css: "/* css */", js: "/* xterm */", unicode11: "/* unicode11 */" };
  const html = terminalHtml(xterm, { palette: "x", font: "Mono NF", theme: { background: "#000" } }, { columns: 120, rows: 36 });
  expect(html.match(/^const term = .*$/m)?.[0]).toMatchInlineSnapshot(`"const term = new Terminal({"cols":120,"rows":36,"fontFamily":"\\"Mono NF\\", monospace","fontSize":14,"theme":{"background":"#000"},"convertEol":true,"cursorInactiveStyle":"none","allowProposedApi":true,"scrollback":0});"`);
  expect(["/* css */", "/* xterm */", "/* unicode11 */"].every((asset) => html.includes(asset))).toBe(true);
});

test("batchCommands draws then screenshots each shot in order", () => {
  expect(batchCommands("/p/t.html", [{ frame: 0, path: "/o/0.png" }, { frame: 2, path: "/o/s.png" }]).slice(1)).toEqual([
    ["open", "file:///p/t.html"],
    ["eval", "show(0)"],
    ["screenshot", "#t", "/o/0.png"],
    ["eval", "show(2)"],
    ["screenshot", "#t", "/o/s.png"],
  ]);
});
