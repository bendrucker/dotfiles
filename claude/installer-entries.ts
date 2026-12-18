// settings.json entries that an installer writes and the nightly sync re-adds,
// so a diff made only of them is no change to the config repo.

import { z } from "zod";
import type { Json } from "#json";

interface InstallerHook { installer: string; command: RegExp }

export const INSTALLER_HOOKS: InstallerHook[] = [
  { installer: "rex", command: /rex __internal/ },
  { installer: "atuin", command: /(^|\/)atuin hook claude-code$/ },
];

const Hook = z.looseObject({ command: z.string().optional() });
const Group = z.looseObject({ hooks: z.array(Hook).optional() });
const Settings = z.looseObject({
  hooks: z.record(z.string(), z.array(Group)).optional(),
});

function installerOwnedHook(hook: z.infer<typeof Hook>): boolean {
  return INSTALLER_HOOKS.some(({ command }) => command.test(hook.command ?? ""));
}

// Drops every installer-owned entry, then any group or event it leaves
// empty, keeping every other key where it was. Answers undefined for text that
// is not JSON with object-valued hooks.
export function withoutInstallerEntries(text: string): Json | undefined {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return undefined;
  }
  const parsed = Settings.safeParse(json);
  if (!parsed.success) {
    return undefined;
  }
  const { hooks, ...rest } = parsed.data;

  const keptHooks = Object.fromEntries(
    Object.entries(hooks ?? {})
      .map(([event, groups]) => [
        event,
        groups
          .map((group) => ({ ...group, hooks: (group.hooks ?? []).filter((hook) => !installerOwnedHook(hook)) }))
          .filter((group) => group.hooks.length > 0),
      ] as const)
      .filter(([, groups]) => groups.length > 0),
  );

  // In the parsed text's key order, so a rewrite moves nothing it keeps.
  return Object.fromEntries(
    Object.keys(json as object).flatMap((key) => {
      if (key !== "hooks") {
        return [[key, rest[key]]];
      }
      return Object.keys(keptHooks).length > 0 ? [[key, keptHooks]] : [];
    }),
  ) as Json;
}
