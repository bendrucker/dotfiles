// The `claude plugin` commands that bring the installed plugins and registered
// marketplaces to what settings.json declares.

import { $ } from "bun";
import { join } from "node:path";
import { isDirectory } from "#fs-probe";
import { log } from "#gum";
import { writeAll } from "#pipe";
import {
  autoInstalledPlugins,
  claudePluginsDir,
  declaredMarketplacePins,
  declaredMarketplaces,
  declaredPlugins,
  installedPlugins,
  knownMarketplaces,
  localMarketplaces,
  marketplaceAddSource,
  pluginInventory,
  pluginMarketplaces,
  pluginSource,
  splitPluginId,
  unappliedMarketplaces,
} from "#plugins";
import { gitQuiet } from "#jobs/sync-gate";

export type Env = Record<string, string | undefined>;

// Claude Code hides a registered marketplace whose source no longer matches its
// declaration, so after a ref bump in settings.json `marketplace update` answers
// "not found" for it and `plugin update` for each of its plugins, until the
// declaration is applied again. A declared marketplace never added fails the
// same way. A session started with CLAUDE_CODE_SYNC_PLUGIN_INSTALL applies them
// before it returns, which is what the CLI's own error names, and /usage spends
// no tokens. Only the user tier, so no project's declarations come along.
//
// The session can return without applying them and say nothing about why. What
// it leaves is added from its declared source, which writes nothing back to a
// settings.json that already declares it.
export async function applyMarketplaces(env: Env): Promise<boolean> {
  // Unreadable settings or registry are the prune's and the refresh's to report.
  const pending = unappliedMarketplaces();
  if (!pending.ok || pending.names.length === 0) {
    return true;
  }

  await log("info", `Applying declared marketplaces: ${pending.names.join(", ")}...`);
  await $`claude --setting-sources user -p /usage < /dev/null`
    .cwd("/")
    .env({ ...env, CLAUDE_CODE_SYNC_PLUGIN_INSTALL: "1" })
    .nothrow()
    .quiet();

  const skipped = unappliedMarketplaces();
  if (!skipped.ok) {
    return true;
  }
  for (const name of skipped.names) {
    const source = marketplaceAddSource(name);
    if (source !== undefined) {
      await log("info", `Adding ${name} from ${source}...`);
      await claude(["plugin", "marketplace", "add", source], env);
    }
  }

  const left = skipped.names.length === 0 ? skipped : unappliedMarketplaces();
  if (!left.ok) {
    return true;
  }
  for (const name of left.names) {
    await log("warn", `Could not apply ${name} as settings.json declares it`);
  }
  return left.names.length === 0;
}

export async function updateMarketplaces(env: Env): Promise<boolean> {
  await log("info", "Updating marketplaces...");

  const refresh = await marketplacesOffPin();
  let failed = false;
  if (refresh === undefined) {
    failed = (await claude(["plugin", "marketplace", "update"], env)) !== 0;
  } else {
    for (const name of refresh) {
      if ((await claude(["plugin", "marketplace", "update", name], env)) !== 0) {
        failed = true;
      }
    }
  }

  if (failed) {
    await log("warn", "marketplace update had issues, continuing");
    return false;
  }
  return true;
}

// A marketplace pinned to a tag or a commit never moves, so a clone already on
// its pin has nothing to fetch, and each refresh costs a few seconds of network.
// Undefined when none can be skipped, which keeps the CLI's own refresh of
// everything, the built-in directory included.
async function marketplacesOffPin(): Promise<string[] | undefined> {
  const known = knownMarketplaces();
  if (!known.ok) {
    return undefined;
  }

  const pins = declaredMarketplacePins();
  const refresh: string[] = [];
  for (const name of known.names) {
    if (!(await onPin(name, pins.get(name)))) {
      refresh.push(name);
    }
  }
  return refresh.length === known.names.length ? undefined : refresh;
}

// Only a tag or a full commit counts, since a branch pin moves upstream. A
// declaration bumped to a new tag doesn't resolve in the clone yet.
async function onPin(name: string, ref: string | undefined): Promise<boolean> {
  if (ref === undefined) {
    return false;
  }

  const clone = join(claudePluginsDir(), "marketplaces", name);
  const pinned = /^[0-9a-f]{40}$/i.test(ref) ? ref : `refs/tags/${ref}`;
  const head = await gitQuiet(["rev-parse", "HEAD"], clone);
  const target = await gitQuiet(["rev-parse", "--verify", "--quiet", `${pinned}^{commit}`], clone);

  return (
    head.status === 0 &&
    target.status === 0 &&
    head.stdout.trim() !== "" &&
    head.stdout.trim() === target.stdout.trim()
  );
}

// Uninstall the user-scope payloads settings.json no longer names.
//
// `claude plugin install` writes the plugin's key into settings.json itself, so
// a payload with no key is one whose declaration was removed: by a commit that
// synced down, or by hand. Without this the removal never reaches the machine
// and the payload is updated nightly forever.
//
// Only ids with no key are touched, and uninstalling one writes nothing back to
// settings.json, so this cannot dirty the tracked config and stall the next
// night's sync gate behind it. A plugin turned off with an explicit false still
// has a key, which is what keeps it installed.
//
// A dependency Claude Code installed on its own has no key either. Those are
// left to `claude plugin prune`, which removes the ones no remaining plugin
// names.
export async function prunePlugins(env: Env): Promise<boolean> {
  await log("info", "Pruning undeclared plugins...");

  // Neither failure can be read as an empty set. An unreadable declaration would
  // account for nothing and take every plugin on the machine with it, and an
  // unreadable inventory would report success over a prune that never ran.
  const declared = declaredPlugins();
  if (!declared.ok) {
    await log("warn", "Could not read which plugins settings.json declares");
    writeAll(2, `claude-plugins: ${declared.reason}\n`);
    return false;
  }

  const installed = await installedPlugins();
  if (!installed.ok) {
    await log("warn", "Could not enumerate installed plugins");
    writeAll(2, `claude-plugins: ${installed.reason}\n`);
    return false;
  }

  // Read as empty, every dependency would look undeclared and go.
  const auto = autoInstalledPlugins();
  if (!auto.ok) {
    await log("warn", "Could not read which plugins were installed as dependencies");
    writeAll(2, `claude-plugins: ${auto.reason}\n`);
    return false;
  }

  let failed = 0;
  for (const plugin of installed.plugins) {
    if (plugin.id === "" || declared.ids.has(plugin.id) || auto.ids.has(plugin.id)) {
      continue;
    }

    await log("info", `Uninstalling ${plugin.id} (no longer declared)...`);
    // One id per call: the CLI takes a single plugin and ignores anything after
    // it. The scope is named rather than left to the default, because these rows
    // are the user-scope ones and an uninstall aimed at another scope fails.
    if ((await claude(["plugin", "uninstall", "--scope", "user", plugin.id], env)) !== 0) {
      await log("warn", `Failed to uninstall ${plugin.id}`);
      failed += 1;
    }
  }

  // After the uninstalls, so a dependency only a removed plugin named goes with it.
  const pruned = await pruneDependencies(env);

  if (failed > 0) {
    await log("warn", `${failed} plugin(s) failed to uninstall`);
    return false;
  }
  return pruned;
}

// The CLI exits 0 when it declines to act because an installed plugin failed to
// load, so its refusal is read off the message.
async function pruneDependencies(env: Env): Promise<boolean> {
  const pruned = await $`claude plugin prune --scope user --yes < /dev/null`.cwd("/").env(env).nothrow();

  if (pruned.exitCode !== 0 || pruned.stdout.toString().trimStart().startsWith("Skipped")) {
    await log("warn", "Pruning unneeded dependencies had issues");
    return false;
  }
  return true;
}

// Claude Code registers a marketplace on its own when a session browses one, so
// the registry outgrows the declaration and re-fetches what nothing names. A
// marketplace backing an installed plugin is kept anyway, at every scope. The
// removal names no scope, which the CLI refuses without a user declaration.
export async function pruneMarketplaces(env: Env): Promise<boolean> {
  await log("info", "Pruning undeclared marketplaces...");

  // No failure below reads as an empty set, which would take every marketplace.
  const declared = declaredMarketplaces();
  if (!declared.ok) {
    await log("warn", "Could not read which marketplaces settings.json declares");
    writeAll(2, `claude-marketplaces: ${declared.reason}\n`);
    return false;
  }

  const used = await pluginMarketplaces();
  if (!used.ok) {
    await log("warn", "Could not read which marketplaces have plugins installed");
    writeAll(2, `claude-marketplaces: ${used.reason}\n`);
    return false;
  }

  const known = knownMarketplaces();
  if (!known.ok) {
    await log("warn", "Could not enumerate registered marketplaces");
    writeAll(2, `claude-marketplaces: ${known.reason}\n`);
    return false;
  }

  let failed = 0;
  for (const name of known.names) {
    if (name === "" || declared.ids.has(name) || used.names.has(name)) {
      continue;
    }

    await log("info", `Removing ${name} (no longer declared)...`);
    if ((await claude(["plugin", "marketplace", "remove", name], env)) !== 0) {
      await log("warn", `Failed to remove ${name}`);
      failed += 1;
    }
  }

  if (failed > 0) {
    await log("warn", `${failed} marketplace(s) failed to remove`);
    return false;
  }
  return true;
}

export async function updatePlugins(env: Env): Promise<boolean> {
  await log("info", "Updating plugins...");

  // An inventory that could not be read is not an empty one. Treating it as
  // empty would update nothing and report success, which is the failure this job
  // exists to make loud.
  const inventory = await pluginInventory();
  if (!inventory.ok) {
    await log("warn", "Could not enumerate installed plugins");
    writeAll(2, `claude-plugins: ${inventory.reason}\n`);
    return false;
  }

  const inPlace = localMarketplaces();
  let failed = 0;
  let loadedInPlace = 0;
  for (const plugin of inventory.plugins) {
    if (plugin.id === "") {
      continue;
    }

    const source = pluginSource(plugin.id);
    // A marketplace that no longer offers the plugin has nothing to update it
    // to, so `claude plugin update` can only ever fail. Counting them here would
    // make every run fail.
    if (!source.ok && source.reason === "absent") {
      await log("info", `${plugin.id} is no longer offered by its marketplace; uninstall it`);
      continue;
    }

    if (plugin.installPath === "" || !isDirectory(plugin.installPath)) {
      // Installing an id the marketplace cannot vouch for is a guess that fails
      // every night.
      if (!source.ok) {
        continue;
      }

      await log("info", `Installing ${plugin.id} (not yet installed)...`);
      if ((await claude(["plugin", "install", plugin.id], env)) !== 0) {
        await log("warn", `Failed to install ${plugin.id}`);
        failed += 1;
      }
      continue;
    }

    // Only a relative-path entry loads in place.
    if (
      source.ok &&
      typeof source.source === "string" &&
      inPlace.has(splitPluginId(plugin.id).marketplace)
    ) {
      loadedInPlace += 1;
      continue;
    }

    await log("info", `Updating ${plugin.id}...`);
    if (!(await updatePlugin(plugin.id, env))) {
      await log("warn", `Failed to update ${plugin.id}`);
      failed += 1;
    }
  }

  if (loadedInPlace > 0) {
    await log("info", `${loadedInPlace} plugin(s) load in place from a local marketplace`);
  }
  if (failed > 0) {
    await log("warn", `${failed} plugin(s) failed to update`);
    return false;
  }
  return true;
}

const UPDATE_ATTEMPTS = 2;
const RETRY_PAUSE_MS = 2000;

// `claude plugin update` intermittently answers "Plugin not found" for an id its
// own marketplace manifest lists, and the same plugin updates on the next run.
// pluginSource has already read that manifest by the time this runs, so the id
// is one the CLI should resolve. A second attempt absorbs the race while a
// plugin that is genuinely stuck fails both and still reports.
async function updatePlugin(id: string, env: Env): Promise<boolean> {
  for (let attempt = 1; attempt <= UPDATE_ATTEMPTS; attempt += 1) {
    // Named, because a plugin also installed for a project leaves the CLI to
    // guess which install is meant.
    if ((await claude(["plugin", "update", "--scope", "user", id], env)) === 0) {
      return true;
    }
    if (attempt < UPDATE_ATTEMPTS) {
      await log("info", `Retrying ${id} (attempt ${attempt + 1}/${UPDATE_ATTEMPTS})...`);
      await Bun.sleep(RETRY_PAUSE_MS);
    }
  }
  return false;
}

// Denied the job's stdin, so a prompt-happy CLI cannot swallow what the job is
// working through and leave every plugin after it silently unattempted. Run from
// the root, where launchd already puts the nightly: `claude` resolves a project
// scope from its cwd, and the scopeless removals would edit that project.
async function claude(args: string[], env: Env): Promise<number> {
  return (await $`claude ${args} < /dev/null`.cwd("/").env(env).nothrow()).exitCode;
}
