// The Claude Code plugins installed on this machine, and where each one's
// marketplace says it comes from. bin/claude-sync prunes and updates the
// plugins.

import { $ } from "bun";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isDirectory, isFile } from "#fs-probe";
import { byCodeUnit } from "#jobs/json";
import { isJsonObject } from "#json";
import type { Json, JsonObject } from "#json";

export interface InstalledPlugin {
  id: string;
  installPath: string;
}

// An inventory that could not be read must never reach a caller as an empty one:
// an unparseable settings.json or a stray line on the CLI's stdout would
// otherwise read as "no plugins installed", and a job that updates nothing and
// reports success is the failure this file exists to remove. The reason travels
// with the failure so the run that captured it names the cause.
export type Inventory =
  | { ok: true; plugins: InstalledPlugin[] }
  | { ok: false; reason: string };

// `absent` means the marketplace stopped carrying the plugin, which is the one
// case where uninstalling is the fix. Everything else the lookup cannot get past
// is `unreadable`.
export type SourceLookup =
  | { ok: true; source: unknown }
  | { ok: false; reason: "unreadable" | "absent" };

// The ids settings.json names, whether or not it has them turned on. Carries the
// same failure shape as the inventory, and for the same reason: a set that could
// not be read is not an empty one, and the caller that prunes against it would
// read empty as "nothing is declared" and uninstall everything.
export type Declaration = { ok: true; ids: Set<string> } | { ok: false; reason: string };

const UNREADABLE = { ok: false, reason: "unreadable" } as const;
const ABSENT = { ok: false, reason: "absent" } as const;

const TRAILING_NEWLINES = /\n+$/;

// A byte order mark decodes to U+FEFF, which JSON.parse reports as a stray
// token. An editor that saved settings.json or a marketplace manifest with one
// left valid JSON behind it, so the mark is not a reason to call the inventory
// unreadable.
const BYTE_ORDER_MARK = /^\uFEFF/;

// $HOME is read per call rather than at load, because the specs re-point it
// between examples.
function home(): string {
  return process.env.HOME || homedir();
}

export function claudePluginsDir(): string {
  return join(home(), ".claude", "plugins");
}

export async function pluginInventory(): Promise<Inventory> {
  let rows: InstalledPlugin[];
  try {
    rows = [...(await listedPlugins()), ...enabledPlugins()];
  } catch (error) {
    return { ok: false, reason: describe(error) };
  }
  return { ok: true, plugins: chooseInstallPaths(rows) };
}

interface ListedPlugin extends InstalledPlugin {
  scope: string;
}

async function listedRows(): Promise<ListedPlugin[]> {
  const run = await runList();
  if (run.exitCode !== 0) {
    throw new Error("claude plugin list failed");
  }

  const captured = run.stdout.toString().replace(TRAILING_NEWLINES, "");
  // No output at all is a machine with no plugins. Anything else, whitespace
  // included, has to parse.
  const listed = captured === "" ? [] : parse(captured, "claude plugin list");
  if (!Array.isArray(listed)) {
    throw new Error("claude plugin list did not report an array");
  }

  const rows: ListedPlugin[] = [];
  for (const entry of listed) {
    if (entry === null) {
      continue;
    }
    if (!isJsonObject(entry)) {
      throw new Error("claude plugin list reported an entry that is not an object");
    }
    rows.push({
      id: text(entry.id, "a plugin id"),
      installPath: text(entry.installPath, "an installPath"),
      scope: text(entry.scope, "a scope"),
    });
  }
  return rows;
}

// `claude plugin update` works at user scope, so a project's plugin is not this
// job's to update.
async function listedPlugins(): Promise<InstalledPlugin[]> {
  return (await listedRows())
    .filter((row) => row.scope === "user")
    .map(({ id, installPath }) => ({ id, installPath }));
}

async function runList() {
  // Bun Shell reports a missing binary as an ordinary exit 1.
  if (Bun.which("claude", { PATH: process.env.PATH }) === null) {
    throw new Error("claude plugin list could not be run: claude is not on PATH");
  }
  // A prompt-happy CLI handed the caller's stdin would swallow whatever the
  // caller is iterating. Its own complaints say nothing the failure this
  // raises does not.
  return await $`cat /dev/null | claude plugin list --json 2>/dev/null`.nothrow().quiet();
}

// The absent case is the caller's to interpret. Enabling nothing and declaring
// nothing are different answers to a caller that uninstalls.
function settingsMap(key: string): JsonObject | undefined {
  const path = join(home(), ".claude", "settings.json");
  if (!isFile(path)) {
    return undefined;
  }

  let captured: string;
  try {
    captured = readFileSync(path, "utf8");
  } catch (error) {
    throw new Error(`settings.json could not be read: ${describe(error)}`, { cause: error });
  }

  const settings = parse(captured, "settings.json");
  if (settings === null) {
    return {};
  }
  if (!isJsonObject(settings)) {
    throw new Error("settings.json does not hold an object");
  }

  const named = settings[key];
  if (named === undefined || named === null || named === false) {
    return {};
  }
  if (!isJsonObject(named)) {
    throw new Error(`settings.json ${key} is not an object`);
  }
  return named;
}

function settingsPlugins(): JsonObject | undefined {
  return settingsMap("enabledPlugins");
}

function enabledPlugins(): InstalledPlugin[] {
  // settings.json records a plugin turned off as an explicit false rather than
  // dropping the key, so reading the keys alone would enumerate (and install) a
  // disabled plugin. Only false and null are off.
  return Object.entries(settingsPlugins() ?? {})
    .filter(([, value]) => value !== false && value !== null)
    .map(([id]) => ({ id, installPath: "" }));
}

// What a broken symlink into the config repo leaves behind. Reading it as an
// empty declaration would remove everything the key governs.
function readDeclaration(key: string, subject: string): Declaration {
  let named: JsonObject | undefined;
  try {
    named = settingsMap(key);
  } catch (error) {
    return { ok: false, reason: describe(error) };
  }

  if (named === undefined) {
    return {
      ok: false,
      reason: `settings.json is not there, so nothing declares which ${subject} belong`,
    };
  }
  return { ok: true, ids: new Set(Object.keys(named)) };
}

// A key set to false declares a plugin installed and turned off, so its payload
// is meant to stay.
export function declaredPlugins(): Declaration {
  return readDeclaration("enabledPlugins", "plugins");
}

// The user-scope payloads `claude plugin list` reports, without the
// declared-but-never-installed rows pluginInventory folds in. Those rows carry
// no payload, so a caller deciding what to uninstall has nothing to do with
// them. Neither do the plugins built into Claude Code (`<name>@builtin`), which
// the CLI lists at user scope with no installPath and refuses to uninstall.
export async function installedPlugins(): Promise<Inventory> {
  let rows: InstalledPlugin[];
  try {
    rows = (await listedPlugins()).filter((row) => row.installPath !== "");
  } catch (error) {
    return { ok: false, reason: describe(error) };
  }
  return { ok: true, plugins: chooseInstallPaths(rows) };
}

// A plugin can hold several records: an uninstall that left its metadata behind
// writes a duplicate pointing at a path that was never created, and `claude
// plugin list` prints both.
function chooseInstallPaths(rows: InstalledPlugin[]): InstalledPlugin[] {
  const paths = new Map<string, string[]>();
  for (const row of rows) {
    if (row.id === "") {
      continue;
    }
    const recorded = paths.get(row.id);
    if (recorded) {
      recorded.push(row.installPath);
    } else {
      paths.set(row.id, [row.installPath]);
    }
  }

  // Ordered by code unit, so the rows do not move with the ambient locale's
  // collation.
  const ids = [...paths.keys()].toSorted(byCodeUnit);
  return ids.map((id) => ({ id, installPath: bestPath(paths.get(id) ?? []) }));
}

// Prefer a payload that exists, and among those one Claude Code has not
// superseded, since it keeps the directory it replaced around under an
// .orphaned_at marker. A recorded path that exists nowhere is still the answer
// when nothing better turns up: callers distinguish "no payload installed" from
// "payload at path X", and the path is the detail the CLI recorded.
function bestPath(recorded: string[]): string {
  let best = "";
  for (const path of recorded) {
    if (path === "") {
      continue;
    }
    if (best === "") {
      best = path;
    }
    if (!isDirectory(path)) {
      continue;
    }
    best = path;
    if (!existsSync(join(path, ".orphaned_at"))) {
      break;
    }
  }
  return best;
}

export type Registry = { ok: true; names: string[] } | { ok: false; reason: string };

export type MarketplaceUse = { ok: true; names: Set<string> } | { ok: false; reason: string };

export function declaredMarketplaces(): Declaration {
  return readDeclaration("extraKnownMarketplaces", "marketplaces");
}

// The ref each declared marketplace pins its source to. A declaration that
// cannot be read yields an empty map, which leaves every marketplace to be
// refreshed.
export function declaredMarketplacePins(): Map<string, string> {
  let named: JsonObject | undefined;
  try {
    named = settingsMap("extraKnownMarketplaces");
  } catch {
    return new Map();
  }

  const pins = new Map<string, string>();
  for (const [name, entry] of Object.entries(named ?? {})) {
    const source = isJsonObject(entry) ? entry.source : undefined;
    const ref = isJsonObject(source) ? source.ref : undefined;
    if (typeof ref === "string" && ref !== "") {
      pins.set(name, ref);
    }
  }
  return pins;
}

// The managed-settings drop-ins install.sh links. Claude Code reads them over
// settings.json, so a marketplace one of them declares is registered from its
// source, as the config repo is on every machine.
function managedSettingsDir(): string {
  const fallback =
    process.platform === "darwin"
      ? "/Library/Application Support/ClaudeCode/managed-settings.d"
      : "/etc/claude-code/managed-settings.d";
  return process.env.CLAUDE_MANAGED_DIR || fallback;
}

// A drop-in that can't be read or parsed is skipped, which at worst reports a
// marketplace it declares as unapplied.
function managedMarketplaces(): JsonObject {
  const dir = managedSettingsDir();
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith(".json")).toSorted(byCodeUnit);
  } catch {
    return {};
  }

  const declared: JsonObject = {};
  for (const name of names) {
    let settings: unknown;
    try {
      settings = parse(readFileSync(join(dir, name), "utf8"), name);
    } catch {
      continue;
    }
    const named = isJsonObject(settings) ? settings.extraKnownMarketplaces : undefined;
    if (isJsonObject(named)) {
      Object.assign(declared, named);
    }
  }
  return declared;
}

type Declared = { ok: true; user: JsonObject; managed: JsonObject } | { ok: false; reason: string };

function declaredMarketplaceEntries(): Declared {
  try {
    return { ok: true, user: settingsMap("extraKnownMarketplaces") ?? {}, managed: managedMarketplaces() };
  } catch (error) {
    return { ok: false, reason: describe(error) };
  }
}

// The declared marketplaces the CLI will not resolve: never registered, or
// registered from a source other than the declared one, which Claude Code
// hides until the declaration is applied again. A declaration that names no
// source is only checked for a registration.
export function unappliedMarketplaces(): Registry {
  const declared = declaredMarketplaceEntries();
  if (!declared.ok) {
    return declared;
  }
  const registered = readRegistry();
  if (!registered.ok) {
    return registered;
  }

  const names: string[] = [];
  for (const [name, entry] of Object.entries({ ...declared.user, ...declared.managed })) {
    const registration = registered.entries[name];
    if (!isJsonObject(registration)) {
      names.push(name);
      continue;
    }
    const source = isJsonObject(entry) ? entry.source : undefined;
    if (isJsonObject(source) && !Bun.deepEquals(source, registration.source)) {
      names.push(name);
    }
  }
  return { ok: true, names: names.toSorted(byCodeUnit) };
}

// What `claude plugin marketplace add` takes to register a marketplace from the
// source settings.json declares for it. Undefined for one a drop-in declares,
// since an add records its source in settings.json, and for a source the
// argument can't spell, such as a subdirectory of a repository.
export function marketplaceAddSource(name: string): string | undefined {
  const declared = declaredMarketplaceEntries();
  if (!declared.ok || name in declared.managed) {
    return undefined;
  }
  const entry = declared.user[name];
  const source = isJsonObject(entry) ? entry.source : undefined;
  if (!isJsonObject(source)) {
    return undefined;
  }

  const { source: kind, ref, ...rest } = source;
  const keys = Object.keys(rest);
  const only = (key: string): string | undefined => {
    const value = rest[key];
    return keys.length === 1 && typeof value === "string" && value !== "" ? value : undefined;
  };
  const pinned = (base: string | undefined): string | undefined => {
    if (base === undefined || (ref !== undefined && (typeof ref !== "string" || ref === ""))) {
      return undefined;
    }
    return ref === undefined ? base : `${base}#${ref}`;
  };

  switch (kind) {
    case "github":
      return pinned(only("repo"));
    case "git":
      return pinned(only("url"));
    case "url":
      return ref === undefined ? only("url") : undefined;
    case "directory":
    case "file":
      return ref === undefined ? only("path") : undefined;
    default:
      return undefined;
  }
}

// What `claude plugin marketplace update` walks. A bare `marketplace add` lands
// here too, so it holds more than settings.json names.
export function knownMarketplaces(): Registry {
  const registered = readRegistry();
  if (!registered.ok) {
    return registered;
  }
  return { ok: true, names: Object.keys(registered.entries) };
}

type RegistryEntries =
  | { ok: true; entries: JsonObject }
  | { ok: false; reason: string };

function readRegistry(): RegistryEntries {
  const path = join(claudePluginsDir(), "known_marketplaces.json");
  // Only absence reads as an empty registry; an unreadable file fails below.
  if (!existsSync(path)) {
    return { ok: true, entries: {} };
  }

  let captured: string;
  try {
    captured = readFileSync(path, "utf8");
  } catch (error) {
    return { ok: false, reason: `known_marketplaces.json could not be read: ${describe(error)}` };
  }

  let registered: unknown;
  try {
    registered = parse(captured, "known_marketplaces.json");
  } catch (error) {
    return { ok: false, reason: describe(error) };
  }
  if (registered === null) {
    return { ok: true, entries: {} };
  }
  if (!isJsonObject(registered)) {
    return { ok: false, reason: "known_marketplaces.json does not hold an object" };
  }
  return { ok: true, entries: registered };
}

const LOCAL_SOURCES = new Set(["directory", "file"]);

// Marketplaces registered from a local path, whose relative-path plugins load in
// place. An unreadable registry names none.
export function localMarketplaces(): Set<string> {
  const registered = readRegistry();
  const names = new Set<string>();
  if (!registered.ok) {
    return names;
  }

  for (const [name, entry] of Object.entries(registered.entries)) {
    const source = isJsonObject(entry) ? entry.source : undefined;
    const type = isJsonObject(source) ? source.source : undefined;
    if (typeof type === "string" && LOCAL_SOURCES.has(type)) {
      names.add(name);
    }
  }
  return names;
}

// A local marketplace has no clone under marketplaces/, so its manifest is read
// where it lives.
function marketplaceManifest(marketplace: string): string {
  const registered = readRegistry();
  const entry = registered.ok ? registered.entries[marketplace] : undefined;
  const location = isJsonObject(entry) ? entry.installLocation : undefined;

  if (typeof location === "string" && location !== "") {
    return location.endsWith(".json")
      ? location
      : join(location, ".claude-plugin", "marketplace.json");
  }
  return join(claudePluginsDir(), "marketplaces", marketplace, ".claude-plugin", "marketplace.json");
}

// At every scope: a project's plugin gets no user-scope key, so a prune reading
// the declaration alone would remove its marketplace out from under it.
export async function pluginMarketplaces(): Promise<MarketplaceUse> {
  let rows: ListedPlugin[];
  try {
    rows = await listedRows();
  } catch (error) {
    return { ok: false, reason: describe(error) };
  }

  const names = new Set<string>();
  for (const row of rows) {
    if (row.id === "") {
      continue;
    }
    names.add(splitPluginId(row.id).marketplace);
  }
  return { ok: true, names };
}

// A plugin name may carry an `@` of its own, so the marketplace follows the
// final separator. An id with no separator is read as both halves.
export function splitPluginId(id: string): { name: string; marketplace: string } {
  const separator = id.lastIndexOf("@");
  if (separator === -1) {
    return { name: id, marketplace: id };
  }
  return { name: id.slice(0, separator), marketplace: id.slice(separator + 1) };
}

// The plugins map out of a parsed installed_plugins.json. The array form is an
// older shape of the file that is still in the wild.
export function installedRecords(parsed: unknown): Json | undefined {
  if (Array.isArray(parsed)) {
    const entry = parsed.find((item) => isJsonObject(item) && item.key === "plugins");
    return isJsonObject(entry) ? entry.value : undefined;
  }
  return isJsonObject(parsed) ? parsed.plugins : undefined;
}

// The user-scope ids Claude Code installed as another plugin's dependency.
// `claude plugin prune` owns those, and settings.json never names them, so a
// prune reading the declaration alone would take one out from under the plugin
// that needs it. `claude plugin list --json` drops the flag, which is why this
// reads the CLI's own record.
//
// No record at all is a machine with nothing installed. A record that is there
// and cannot be read is a failure, because every dependency it marks would be
// uninstalled.
export function autoInstalledPlugins(): Declaration {
  const path = join(claudePluginsDir(), "installed_plugins.json");
  if (!isFile(path)) {
    return { ok: true, ids: new Set() };
  }

  let parsed: unknown;
  try {
    parsed = parse(readFileSync(path, "utf8"), "installed_plugins.json");
  } catch (error) {
    return { ok: false, reason: describe(error) };
  }
  const plugins = installedRecords(parsed);
  if (!isJsonObject(plugins)) {
    return { ok: false, reason: "installed_plugins.json does not hold a plugins object" };
  }

  const ids = new Set<string>();
  for (const [id, records] of Object.entries(plugins)) {
    if (!Array.isArray(records)) {
      return { ok: false, reason: `installed_plugins.json ${id} is not a list of records` };
    }
    for (const record of records) {
      if (!isJsonObject(record) || (record.auto !== undefined && typeof record.auto !== "boolean")) {
        return { ok: false, reason: `installed_plugins.json ${id} holds a record nothing reads` };
      }
      if (record.scope === "user" && record.auto === true) {
        ids.add(id);
      }
    }
  }
  return { ok: true, ids };
}

export function pluginSource(id: string): SourceLookup {
  const { name, marketplace } = splitPluginId(id);

  const manifest = marketplaceManifest(marketplace);
  if (!isFile(manifest)) {
    return UNREADABLE;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(manifest, "utf8").replace(BYTE_ORDER_MARK, ""));
  } catch {
    return UNREADABLE;
  }
  if (!isJsonObject(parsed)) {
    return UNREADABLE;
  }

  const listed = parsed.plugins;
  if (listed !== undefined && listed !== null && listed !== false && !Array.isArray(listed)) {
    return UNREADABLE;
  }
  const plugins: unknown[] = Array.isArray(listed) ? listed : [];

  let entry: JsonObject | undefined;
  for (const candidate of plugins) {
    if (candidate === null) {
      continue;
    }
    if (!isJsonObject(candidate)) {
      return UNREADABLE;
    }
    if (candidate.name === name) {
      entry = candidate;
      break;
    }
  }
  if (entry === undefined) {
    return ABSENT;
  }

  // A plugin the manifest lists without a source is unreadable, never absent.
  // Collapsing the two would skip the plugin in every update and then tell you
  // to uninstall something the marketplace still carries.
  const source = entry.source;
  if (source === undefined || source === null || source === false) {
    return UNREADABLE;
  }
  return { ok: true, source };
}

function parse(captured: string, what: string): Json {
  try {
    return JSON.parse(captured.replace(BYTE_ORDER_MARK, ""));
  } catch (error) {
    throw new Error(`${what} is not JSON: ${describe(error)}`, { cause: error });
  }
}

// A field that is absent, null or false is an empty string, which is the row a
// plugin enabled but never installed produces. One that is present as something
// other than a string is a shape no caller can use, so it stops the inventory
// rather than arriving stringified.
function text(value: unknown, what: string): string {
  if (value === undefined || value === null || value === false) {
    return "";
  }
  if (typeof value !== "string") {
    throw new Error(`claude plugin list reported ${what} that is not a string`);
  }
  return value;
}


function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
