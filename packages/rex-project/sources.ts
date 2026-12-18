// Items from a project's sources. Each source runs its plugin, rex-source-<provider>, found in the bundled sources
// directory first and then on PATH.

import { dirname, join } from "node:path";
import { messageOf } from "#rex-project/exec";
import type { Exec } from "#rex-project/exec";
import type { Source } from "#rex-project/records";
import { gather, json, sourceLabel } from "#rex-project/sections";
import type { Section } from "#rex-project/sections";
import { Response } from "#rex-project/source-plugin";
import type { Request, SourceItem } from "#rex-project/source-plugin";

export interface Item extends SourceItem {
  source: string;
  provider: string;
  /** The source table's own `icon`, which a list shows in place of the provider's. */
  icon?: string;
  /** The source table's `view`, one name or a list: the board tabs its items appear under besides All. */
  views?: string[];
}

export const BUNDLED_SOURCES = join(import.meta.dir, "..", "..", "rex", "config", "sources");

export interface SourceOptions {
  timeoutMs: number;
  /** Directories searched for plugins before PATH. */
  dirs?: readonly string[];
}

/** The plugin's path, or its bare name, which exec then reports as not installed. */
export function pluginFor(provider: string, dirs: readonly string[] = [BUNDLED_SOURCES]): string {
  const name = `rex-source-${provider}`;
  return Bun.which(name, { PATH: [...dirs, process.env.PATH ?? ""].join(":") }) ?? name;
}

// A bundled plugin runs under this process's bun, which the Rex server's PATH lacks.
function argvFor(plugin: string): string[] {
  return dirname(plugin) === BUNDLED_SOURCES ? [process.execPath, plugin] : [plugin];
}

// A plugin's stderr is its whole error message, and a timeout or missing plugin names it without its directory.
async function found(exec: Exec, source: Source, options: SourceOptions): Promise<SourceItem[]> {
  const name = `rex-source-${source.provider}`;
  const argv = argvFor(pluginFor(source.provider, options.dirs));
  const request: Request = { source, timeoutMs: options.timeoutMs };
  const result = await exec(argv, JSON.stringify(request)).catch((error: unknown) => {
    throw new Error(messageOf(error).replace(argv.join(" "), name).replace(argv[0] ?? name, name));
  });
  if (result.code !== 0) {
    throw new Error(result.stderr.trim().split("\n")[0] || `${name} exited ${result.code}`);
  }
  return Response.parse(json(result.stdout)).items;
}

/** The views a source table names, from a `view` that is one name or a list of them. */
export function sourceViews(source: Source): string[] {
  const { view } = source;
  const names = Array.isArray(view) ? view : [view];
  return names.filter((name): name is string => typeof name === "string" && name !== "");
}

export function sourcesSection(exec: Exec, sources: readonly Source[], options: SourceOptions): Promise<Section<Item[]>> {
  return gather(sources, sourceLabel, async (source) =>
    (await found(exec, source, options)).map((item) => ({
      ...item,
      source: sourceLabel(source),
      provider: source.provider,
      ...(typeof source.icon === "string" ? { icon: source.icon } : null),
      ...(sourceViews(source).length === 0 ? null : { views: sourceViews(source) }),
    })),
  );
}
