// The icon a row shows for its source: a Nerd Font glyph when Rex's font is a Nerd Font, otherwise a plain
// character every font has, so a client without the font shows letters instead of missing-glyph boxes.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

export type IconSet = "nerd" | "plain";

const NERD: Record<string, string> = {
  github: "",
  gitlab: "",
  linear: "",
  things: "",
};

const PLAIN: Record<string, string> = { github: "GH", gitlab: "GL", linear: "LN", things: "TH" };

const REX_SETTINGS = join(import.meta.dir, "..", "..", "settings.json");

const Settings = z.object({ "terminal.typography.font": z.string().optional() }).loose();

function rexFont(file: string): string | undefined {
  try {
    return Settings.parse(JSON.parse(readFileSync(file, "utf8")))["terminal.typography.font"];
  } catch {
    return undefined;
  }
}

/** `$REX_WORK_ICONS` when it names a set, otherwise nerd when the Rex font is a Nerd Font. */
export function iconSet(env: Readonly<Record<string, string | undefined>> = process.env, settings = REX_SETTINGS): IconSet {
  if (env.REX_WORK_ICONS === "nerd" || env.REX_WORK_ICONS === "plain") {
    return env.REX_WORK_ICONS;
  }
  return /nerd font|\bnf[mp]?\b/i.test(rexFont(settings) ?? "") ? "nerd" : "plain";
}

/** A source table's own icon wins, then the provider's glyph, then a code of at most two letters. */
export function sourceIcon(provider: string, set: IconSet, own?: string): string {
  if (own !== undefined && own !== "") {
    return own;
  }
  const glyph = set === "nerd" ? NERD[provider] : undefined;
  return glyph ?? PLAIN[provider] ?? provider.slice(0, 2).toUpperCase();
}
