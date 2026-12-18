import { afterEach, beforeEach, expect, test } from "bun:test";
import { sandbox } from "#harness";
import type { Sandbox } from "#harness";
import { iconSet, sourceIcon } from "./icons";
import type { IconSet } from "./icons";

let box: Sandbox;

beforeEach(() => {
  box = sandbox("rex-work-icons");
});

afterEach(() => box.remove());

test.each<{ name: string; env: Record<string, string>; font?: string; set: IconSet }>([
  { name: "a Nerd Font in the Rex settings", env: {}, font: "MonaspiceNe Nerd Font Mono", set: "nerd" },
  { name: "an NFM short name", env: {}, font: "Hack NFM", set: "nerd" },
  { name: "another font", env: {}, font: "SF Mono", set: "plain" },
  { name: "no settings file", env: {}, set: "plain" },
  { name: "REX_WORK_ICONS over the font", env: { REX_WORK_ICONS: "plain" }, font: "MonaspiceNe Nerd Font Mono", set: "plain" },
])("$name picks $set icons", ({ env, font, set }) => {
  const settings = font === undefined ? box.path("missing.json") : box.write("settings.json", JSON.stringify({ "terminal.typography.font": font }));
  expect(iconSet(env, settings)).toBe(set);
});

test.each<{ name: string; provider: string; set: IconSet; own?: string; icon: string }>([
  { name: "a known provider, plain", provider: "things", set: "plain", icon: "TH" },
  { name: "an unknown provider in a Nerd Font", provider: "jira", set: "nerd", icon: "JI" },
  { name: "the source table's own icon", provider: "github", set: "nerd", own: "★", icon: "★" },
])("$name shows $icon", ({ provider, set, own, icon }) => {
  expect(sourceIcon(provider, set, own)).toBe(icon);
});

test("each bundled provider has a single-codepoint Nerd Font glyph", () => {
  for (const provider of ["github", "gitlab", "linear", "things"]) {
    expect([...sourceIcon(provider, "nerd")]).toHaveLength(1);
    expect(sourceIcon(provider, "nerd")).not.toBe(sourceIcon(provider, "plain"));
  }
});
