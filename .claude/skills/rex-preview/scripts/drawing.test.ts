import { expect, test } from "bun:test";
import { drawingHeight, renderHtml, visibleItems } from "./drawing.ts";
import type { Prompt } from "./scene.ts";

function makePrompt(overrides: Partial<Prompt["spec"]> = {}, kind: Prompt["kind"] = "pick"): Prompt {
  return {
    kind,
    spec: {
      title: "Attach Claude Session",
      placeholder: "Filter sessions",
      items: [
        { id: "s1", title: "ah-install", subtitle: "~/src/dotfiles/ah-install", icon: "person", detail: "needs input" },
        { id: "s2", title: "rex-mod-preview", subtitle: "~/src/dotfiles/rex-mod-preview", icon: "terminal", detail: "working" },
      ],
      ...overrides,
    },
  };
}

test("visibleItems keeps the items whose title or subtitle has the typed text", () => {
  expect(visibleItems(makePrompt({ value: "MOD" })).map((i) => i.id)).toEqual(["s2"]);
  expect(visibleItems(makePrompt({ value: "dotfiles" })).map((i) => i.id)).toEqual(["s1", "s2"]);
});

test("drawingHeight grows by a row per visible item", () => {
  expect(drawingHeight(makePrompt()) - drawingHeight(makePrompt({ value: "mod" }))).toBe(52);
});

test("renderHtml marks the page as a drawing", () => {
  expect(renderHtml(makePrompt())).toContain("Drawing · not a screenshot of Rex");
});

test("renderHtml escapes prompt text", () => {
  const html = renderHtml(makePrompt({ title: "<b>&", items: [{ id: "x", title: '"<i>' }] }));

  expect(html).toContain("&lt;b&gt;&amp;");
  expect(html).toContain("&quot;&lt;i&gt;");
  expect(html).not.toContain("<i>");
});

test("renderHtml shows No Results when the typed text matches nothing", () => {
  expect(renderHtml(makePrompt({ value: "zzz" }))).toContain('<li class="empty">No Results</li>');
});

test("renderHtml draws a pick's field and rows, the first selected", () => {
  const html = renderHtml(makePrompt());
  const palette = html.slice(html.indexOf('<div class="field">'), html.indexOf('<div class="footer">')).replaceAll(/<svg[^]*?<\/svg>/g, "<svg/>");

  expect(palette).toBe("<div class=\"field\"><svg/><span class=\"placeholder\">Filter sessions</span></div>\n<ul><li class=\"selected\"><span class=\"icon\"><svg/></span><span class=\"text\"><span class=\"title\">ah-install</span><span class=\"subtitle\">~/src/dotfiles/ah-install</span></span><span class=\"detail\">needs input</span></li><li class=\"\"><span class=\"icon\"><svg/></span><span class=\"text\"><span class=\"title\">rex-mod-preview</span><span class=\"subtitle\">~/src/dotfiles/rex-mod-preview</span></span><span class=\"detail\">working</span></li></ul>\n");
});

test("renderHtml draws an input with its value and no list", () => {
  const html = renderHtml(makePrompt({ value: "feature-x", items: undefined }, "input"));

  expect(html).toContain('<span class="value">feature-x</span>');
  expect(html).not.toContain("<ul>");
});
