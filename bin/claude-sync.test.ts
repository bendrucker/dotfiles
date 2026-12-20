import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ignoresModes, writeStub } from "#harness";
import { fixture } from "#harness/fixture";
import { call } from "#harness/call";
import {
  claudeRepoHome,
  deniedWrites,
  failureFields,
  failureFingerprint,
  repoRevision,
  versionMeta,
} from "./claude-sync";
import type { Json, JsonObject } from "#json";

let sandbox: string;
let stubs: string;
let repo: string;
// What the last syncCall wrote, both streams in the order they arrived.
let output = "";

const environment = {
  HOME: process.env.HOME,
  PATH: process.env.PATH,
  XDG_STATE_HOME: process.env.XDG_STATE_HOME,
  THINGS_DATABASE: process.env.THINGS_DATABASE,
  CLAUDE_REPO_HOME: process.env.CLAUDE_REPO_HOME,
  CLAUDECODE: process.env.CLAUDECODE,
};

// Every branch under test is a sequence of real git and CLI calls, so the
// children run for real, in a child bun whose two streams are the log the job
// produced.
async function syncCall<T>(name: string, ...args: unknown[]): Promise<T> {
  const called = await call<T>(join(import.meta.dir, "claude-sync"), name, args);
  output = called.output;
  return called.value;
}

// The relink also runs claude/local-settings.ts through the stubbed bun.
function bunInstalls(): string {
  return readLog("bun.log")
    .split("\n")
    .filter((line) => line.includes(" install "))
    .map((line) => `${line}\n`)
    .join("");
}

function readLog(name: string): string {
  try {
    return readFileSync(join(sandbox, name), "utf8");
  } catch {
    return "";
  }
}

function todoCount(): number {
  return readLog("todos").split("\n").filter(Boolean).length;
}

function run(cmd: string[]): void {
  const result = Bun.spawnSync({ cmd, env: process.env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) {
    throw new Error(`${cmd.join(" ")} exited ${result.exitCode}: ${result.stderr.toString()}`);
  }
}

function git(...args: string[]): string {
  const result = Bun.spawnSync({
    cmd: ["git", "-C", repo, ...args],
    env: process.env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  return result.stdout.toString();
}

function settingsStatus(): "clean" | "dirty" {
  return git("status", "--porcelain", "user/settings.json").trim() === "" ? "clean" : "dirty";
}

// `claude plugin list --json` and the marketplace manifests are the whole of what
// the inventory reads, so a file the example writes is what the CLI reports.
const claudeStub = [
  String.raw`[ "$1" = "--version" ] && { printf "claude 1.2.3\n"; exit 0; }`,
  '[ -n "$CLAUDE_DRAINS_STDIN" ] && cat >/dev/null',
  // A session applies the declared marketplaces, which here is whatever registry
  // the example left for it.
  '[ "$1" = "--setting-sources" ] && {',
  String.raw`  printf '%s %s\n' "$CLAUDE_CODE_SYNC_PLUGIN_INSTALL" "$*" >>"$HOME/apply.log"`,
  '  [ -f "$HOME/applied.json" ] && cp "$HOME/applied.json" "$HOME/.claude/plugins/known_marketplaces.json"',
  "  exit 0",
  "}",
  'case "$2" in',
  '  list)   cat "$HOME/plugin-list.json" ;;',
  "  update)",
  // The id is the last argument, because the call names its scope in front of it.
  "    for last; do :; done",
  String.raw`    printf 'update %s\n' "$last" >>"$CLAUDE_PLUGIN_LOG"`,
  '    case " $CLAUDE_UPDATE_FAILS " in *" $last "*) exit 1 ;; esac',
  // The intermittent shape the retry exists for: the first attempt refuses and
  // the next one takes.
  '    case " $CLAUDE_UPDATE_FAILS_ONCE " in',
  '      *" $last "*)',
  '        [ -f "$HOME/refused-$last" ] || { : >"$HOME/refused-$last"; exit 1; }',
  "        ;;",
  "    esac",
  "    ;;",
  String.raw`  install) printf 'install %s\n' "$3" >>"$CLAUDE_PLUGIN_LOG" ;;`,
  "  prune)",
  String.raw`    printf 'prune\n' >>"$CLAUDE_PLUGIN_LOG"`,
  // The real CLI declines with exit 0 when an installed plugin fails to load.
  String.raw`    [ -n "$CLAUDE_PRUNE_SKIPS" ] && { printf "Skipped — cannot determine orphans\n"; exit 0; }`,
  String.raw`    printf "Nothing to prune.\n"`,
  "    ;;",
  // The name follows the verb, so a remove is `plugin marketplace remove <name>`.
  "  marketplace)",
  String.raw`    [ "$3" = "update" ] && printf 'update %s\n' "$4" >>"$HOME/refresh.log"`,
  '    [ "$3" = "update" ] && [ -n "$CLAUDE_REFRESH_FAILS" ] && exit 1',
  '    [ "$3" = "add" ] && {',
  String.raw`    printf 'marketplace add %s\n' "$4" >>"$CLAUDE_PLUGIN_LOG"`,
  '    [ -f "$HOME/added.json" ] && cp "$HOME/added.json" "$HOME/.claude/plugins/known_marketplaces.json"',
  "    exit 0",
  "  }",
  '    [ "$3" = "remove" ] || exit 0',
  String.raw`    printf 'marketplace remove %s\n' "$4" >>"$CLAUDE_PLUGIN_LOG"`,
  '    case " $CLAUDE_REMOVE_FAILS " in *" $4 "*) exit 1 ;; esac',
  "    ;;",
  "  uninstall)",
  // The id is the last argument, because the call names its scope in front of it.
  "    for last; do :; done",
  String.raw`    printf 'uninstall %s\n' "$last" >>"$CLAUDE_PLUGIN_LOG"`,
  '    case " $CLAUDE_UNINSTALL_FAILS " in *" $last "*) exit 1 ;; esac',
  "    ;;",
  "esac",
  "exit 0",
].join("\n");

interface Listed {
  id: string;
  installPath?: string;
  scope?: string;
}

function writePluginList(listed: Listed[]): void {
  writeFileSync(
    join(sandbox, "plugin-list.json"),
    JSON.stringify(listed.map((row) => ({ scope: "user", ...row, enabled: true }))),
  );
}

function payload(...segments: string[]): string {
  const path = join(sandbox, ".claude", "plugins", "cache", ...segments);
  mkdirSync(path, { recursive: true });
  return path;
}

// The CLI's own install record, the only place it marks a plugin it installed
// as another plugin's dependency.
function writeInstalled(auto: string[]): void {
  const dir = join(sandbox, ".claude", "plugins");
  mkdirSync(dir, { recursive: true });
  const plugins = Object.fromEntries(auto.map((id) => [id, [{ scope: "user", auto: true }]]));
  writeFileSync(join(dir, "installed_plugins.json"), JSON.stringify({ version: 2, plugins }));
}

function writeMarketplace(name: string, entries: unknown[]): void {
  const dir = join(sandbox, ".claude", "plugins", "marketplaces", name, ".claude-plugin");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "marketplace.json"), JSON.stringify({ name, plugins: entries }));
}

function writeSettings(
  enabled: Record<string, boolean>,
  marketplaces: JsonObject = {},
): void {
  mkdirSync(join(sandbox, ".claude"), { recursive: true });
  writeFileSync(
    join(sandbox, ".claude", "settings.json"),
    JSON.stringify({ enabledPlugins: enabled, extraKnownMarketplaces: marketplaces }),
  );
}

function writeKnownMarketplaces(names: string[], local: Record<string, string> = {}): void {
  const dir = join(sandbox, ".claude", "plugins");
  mkdirSync(dir, { recursive: true });
  const remote = names.map((name) => [name, { source: { source: "github" } }]);
  const registered = Object.entries(local).map(([name, path]) => [
    name,
    { source: { source: "directory", path }, installLocation: path },
  ]);
  writeFileSync(
    join(dir, "known_marketplaces.json"),
    JSON.stringify(Object.fromEntries([...remote, ...registered])),
  );
}

// A marketplace registered from a local path, as the config repo is. Claude Code
// keeps no copy of it under marketplaces/, so its manifest is read where it is.
function writeLocalMarketplace(name: string, entries: unknown[]): string {
  const root = join(sandbox, "local", name);
  mkdirSync(join(root, ".claude-plugin"), { recursive: true });
  writeFileSync(join(root, ".claude-plugin", "marketplace.json"), JSON.stringify({ name, plugins: entries }));
  writeKnownMarketplaces(["first", "third"], { [name]: root });
  return root;
}

// alpha, beta and gamma are installed and offered by their marketplaces. The
// disabled entry is recorded as an explicit false rather than dropped, which is
// what a reader of the keys alone would install.
function writePluginFixture(): void {
  writePluginList([
    { id: "alpha@first", installPath: payload("first", "alpha", "1.0.0") },
    { id: "beta@third", installPath: payload("third", "beta", "abc123") },
    { id: "gamma@first", installPath: payload("first", "gamma", "1.0.0") },
  ]);
  writeMarketplace("first", [
    { name: "alpha", source: "./plugins/alpha" },
    { name: "gamma", source: "./plugins/gamma" },
  ]);
  writeMarketplace("third", [{ name: "beta", source: "./plugins/beta" }]);
  writeKnownMarketplaces(["first", "third"]);
}

// Committed to the repo, which ~/.claude/settings.json links into.
const DECLARATION = {
  enabledPlugins: { "alpha@first": true, "beta@third": true, "gamma@first": true, "disabled@first": false },
  extraKnownMarketplaces: { first: {}, third: {} },
};

const HOOK = '/bin/sh -c [ -x "$HOME/bin/hook" ] && exit 0';

function settingsJson(command: unknown, extra = "bar"): Json {
  return {
    ...DECLARATION,
    env: { EXAMPLE: extra },
    hooks: { SessionStart: [{ hooks: [{ type: "command", command }] }] },
  };
}

const REX_COMMAND = "/bin/sh -c 'rex __internal session-start --agent claude 2>/dev/null || true'";
const OLD_REX_COMMAND = "/bin/sh -c 'rex __internal session-start --agent claude'";
const REX_EVENT = { UserPromptSubmit: [{ hooks: [{ type: "command", command: REX_COMMAND }] }] };

function withHook(settings: unknown, command = REX_COMMAND): Json {
  const base = settings as { hooks: { SessionStart: unknown[] } };
  const group = { hooks: [{ type: "command", command }] };
  return { ...base, hooks: { ...base.hooks, SessionStart: [...base.hooks.SessionStart, group] } };
}

function withRexEvent(settings: unknown): Json {
  const base = settings as { hooks: object };
  return { ...base, hooks: { ...base.hooks, ...REX_EVENT } };
}

// What the installers leave in the clone: rex appends its own hook.
function installed(settings: unknown): Json {
  return withHook(settings);
}

function repoSettingsText(): string {
  return readFileSync(join(repo, "user", "settings.json"), "utf8");
}

function settingsLink(): string {
  return join(sandbox, ".claude", "settings.json");
}

function linked(): boolean {
  return lstatSync(settingsLink()).isSymbolicLink();
}

function replaceLink(settings: unknown): void {
  rmSync(settingsLink());
  writeFileSync(settingsLink(), `${JSON.stringify(settings)}\n`);
}

function writeRepoSettings(settings: unknown, indent = 2): void {
  writeFileSync(join(repo, "user", "settings.json"), `${JSON.stringify(settings, null, indent)}\n`);
}

// The repo `~/.claude/settings.json` links into.
function buildRepo(root: string): void {
  const repoDir = join(root, "repo");
  const origin = join(root, "origin.git");
  run(["git", "init", "-q", "--bare", "-b", "main", origin]);
  run(["git", "init", "-q", "-b", "main", repoDir]);
  run(["git", "-C", repoDir, "config", "user.email", "spec@example.test"]);
  run(["git", "-C", repoDir, "config", "user.name", "Spec"]);
  run(["git", "-C", repoDir, "config", "commit.gpgsign", "false"]);
  run(["git", "-C", repoDir, "remote", "add", "origin", origin]);
  mkdirSync(join(repoDir, "user"));
  writeFileSync(join(repoDir, "user", "settings.json"), `${JSON.stringify(settingsJson(HOOK), null, 2)}\n`);
  run(["git", "-C", repoDir, "add", "-A"]);
  run(["git", "-C", repoDir, "commit", "-q", "-m", "settings"]);
  run(["git", "-C", repoDir, "push", "-q", "-u", "origin", "main"]);
  run(["git", "-C", repoDir, "remote", "set-head", "origin", "main"]);
}

const copyRepo = fixture(buildRepo);

// rex writes through the ~/.claude/settings.json link, as the real one does.
function rexStub(hookLog: string): string {
  return [
    `printf '%s %s\\n' "rex" "$*" >>"${hookLog}"`,
    `jq '. + {"rex":1}' "$HOME/.claude/settings.json" >"$HOME/.claude/settings.json.new"`,
    `cat "$HOME/.claude/settings.json.new" >"$HOME/.claude/settings.json"`,
    `rm "$HOME/.claude/settings.json.new"`,
    '[ -n "$REX_STDERR" ] && cat "$REX_STDERR" >&2',
    '[ -n "$REX_FAILS" ] && exit 1',
    "exit 0",
  ].join("\n");
}

const ATUIN_COMMAND = "/opt/homebrew/bin/atuin hook claude-code";

function withAtuinHooks(settings: unknown): Json {
  const base = settings as { hooks: Record<string, unknown[]> };
  const group = (matcher: string) => ({ matcher, hooks: [{ type: "command", command: ATUIN_COMMAND }] });
  return {
    ...base,
    hooks: {
      ...base.hooks,
      SessionStart: [...(base.hooks.SessionStart ?? []), group(".*")],
      PreToolUse: [group("^Bash$")],
      PostToolUse: [group("^Bash$")],
      PostToolUseFailure: [group("^Bash$")],
    },
  };
}

// atuin rewrites the whole file through the link and drops its trailing newline.
function atuinStub(hookLog: string): string {
  return [
    `printf '%s %s\\n' "atuin" "$*" >>"${hookLog}"`,
    `jq '.hooks.PreToolUse = [{"matcher":"^Bash$","hooks":[{"type":"command","command":"${ATUIN_COMMAND}"}]}]' "$HOME/.claude/settings.json" >"$HOME/.claude/settings.json.new"`,
    `printf '%s' "$(cat "$HOME/.claude/settings.json.new")" >"$HOME/.claude/settings.json"`,
    `rm "$HOME/.claude/settings.json.new"`,
    '[ -n "$ATUIN_FAILS" ] && exit 1',
    "exit 0",
  ].join("\n");
}

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), "claude-sync-"));
  stubs = join(sandbox, "stub");
  repo = join(sandbox, "repo");
  mkdirSync(stubs);

  writeStub(join(stubs, "claude"), claudeStub);
  writeStub(
    join(stubs, "bun"),
    [
      `printf '%s %s\\n' "$PWD" "$*" >>"${join(sandbox, "bun.log")}"`,
      '[ -n "$BUN_INSTALL_FAILS" ] && exit 1',
      "exit 0",
    ].join("\n"),
  );
  // The spin branch runs the command after the separator, and log echoes the
  // message to stderr, where the real gum writes it.
  writeStub(
    join(stubs, "gum"),
    [
      'case "$1" in',
      "  spin)",
      "    shift",
      '    while [ "$#" -gt 0 ] && [ "$1" != "--" ]; do shift; done',
      '    [ "$1" = "--" ] && shift',
      '    exec "$@"',
      "    ;;",
      "  log)",
      '    for last; do :; done',
      String.raw`    printf "%s\n" "$last" >&2`,
      "    ;;",
      "esac",
      "exit 0",
    ].join("\n"),
  );
  // A to-do is filed by handing a things:/// URL to `open`, so a logged line is
  // the whole observation of whether a latch let one through.
  writeStub(join(stubs, "open"), `printf '%s\\n' "$2" >>"${join(sandbox, "todos")}"`);
  writeStub(join(stubs, "osascript"), `printf '%s\\n' "$2" >>"${join(sandbox, "notifications")}"`);
  // A to-do names the machine it was filed from and is keyed on the hardware, so
  // both answers come from a stub rather than from whichever machine runs this.
  writeStub(join(stubs, "scutil"), `printf '%s\\n' 'Testbox'`);
  writeStub(join(stubs, "ioreg"), `printf '"IOPlatformUUID" = "%s"\\n' 0000-TEST`);
  const hookLog = join(sandbox, "hooks.log");
  writeStub(join(stubs, "rex"), rexStub(hookLog));
  writeStub(join(stubs, "atuin"), atuinStub(hookLog));

  process.env.HOME = sandbox;
  process.env.PATH = `${stubs}:${environment.PATH}`;
  process.env.XDG_STATE_HOME = join(sandbox, "state");
  process.env.CLAUDE_MANAGED_DIR = join(sandbox, "managed");
  process.env.THINGS_DATABASE = join(sandbox, "things.sqlite");
  process.env.CLAUDE_PLUGIN_LOG = join(sandbox, "plugin.log");
  process.env.CLAUDE_UPDATE_FAILS = "";
  process.env.CLAUDE_UPDATE_FAILS_ONCE = "";
  process.env.CLAUDE_UNINSTALL_FAILS = "";
  process.env.CLAUDE_REMOVE_FAILS = "";
  process.env.CLAUDE_DRAINS_STDIN = "";
  process.env.REX_FAILS = "";
  process.env.REX_STDERR = "";
  process.env.ATUIN_FAILS = "";
  process.env.BUN_INSTALL_FAILS = "";
  writeFileSync(process.env.CLAUDE_PLUGIN_LOG, "");

  writePluginFixture();

  copyRepo(sandbox);
  symlinkSync(join(repo, "user", "settings.json"), settingsLink());

  // A stub that failed to shadow the real CLI would enumerate this machine's own
  // plugins, and every example after it would be asserting against the runner.
  const probe = Bun.spawnSync({ cmd: ["claude", "plugin", "list", "--json"], env: process.env, stdout: "pipe" });
  if (!probe.stdout.toString().includes("alpha@first")) {
    throw new Error(`claude resolved to ${probe.stdout.toString()}`);
  }

});

afterEach(() => {
  process.env.HOME = environment.HOME;
  process.env.PATH = environment.PATH;
  if (environment.XDG_STATE_HOME === undefined) {
    delete process.env.XDG_STATE_HOME;
  } else {
    process.env.XDG_STATE_HOME = environment.XDG_STATE_HOME;
  }
  if (environment.THINGS_DATABASE === undefined) {
    delete process.env.THINGS_DATABASE;
  } else {
    process.env.THINGS_DATABASE = environment.THINGS_DATABASE;
  }
  if (environment.CLAUDE_REPO_HOME === undefined) {
    delete process.env.CLAUDE_REPO_HOME;
  } else {
    process.env.CLAUDE_REPO_HOME = environment.CLAUDE_REPO_HOME;
  }
  if (environment.CLAUDECODE === undefined) {
    delete process.env.CLAUDECODE;
  } else {
    process.env.CLAUDECODE = environment.CLAUDECODE;
  }
  delete process.env.CLAUDE_PLUGIN_LOG;
  delete process.env.CLAUDE_MANAGED_DIR;
  delete process.env.CLAUDE_UPDATE_FAILS;
  delete process.env.CLAUDE_UPDATE_FAILS_ONCE;
  delete process.env.CLAUDE_REFRESH_FAILS;
  delete process.env.CLAUDE_UNINSTALL_FAILS;
  delete process.env.CLAUDE_DRAINS_STDIN;
  delete process.env.CLAUDE_PRUNE_SKIPS;
  delete process.env.REX_FAILS;
  delete process.env.REX_STDERR;
  delete process.env.ATUIN_FAILS;
  delete process.env.BUN_INSTALL_FAILS;
  rmSync(sandbox, { recursive: true, force: true });
});

describe("prunePlugins", () => {
  test("uninstalls a payload settings.json no longer names", async () => {
    writePluginList([
      { id: "alpha@first", installPath: payload("first", "alpha", "1.0.0") },
      { id: "stray@first", installPath: payload("first", "stray", "1.0.0") },
    ]);
    writeSettings({ "alpha@first": true });

    expect(await syncCall("prunePlugins", process.env)).toBe(true);
    expect(readLog("plugin.log")).toContain("uninstall stray@first");
    expect(readLog("plugin.log")).not.toContain("uninstall alpha@first");
  });

  // The fixture records `disabled@first` as an explicit false, which is a plugin
  // installed and turned off rather than one nothing names.
  test("keeps a plugin declared with an explicit false", async () => {
    writePluginList([
      { id: "alpha@first", installPath: payload("first", "alpha", "1.0.0") },
      { id: "disabled@first", installPath: payload("first", "disabled", "1.0.0") },
    ]);

    expect(await syncCall("prunePlugins", process.env)).toBe(true);
    expect(readLog("plugin.log")).toBe("prune\n");
  });

  // Claude Code installs a dependency without writing a settings.json key for
  // it, so the declaration alone would take it out from under the plugin that
  // needs it every night.
  test("leaves a dependency to the CLI's own prune", async () => {
    writePluginList([
      { id: "alpha@first", installPath: payload("first", "alpha", "1.0.0") },
      { id: "gamma@first", installPath: payload("first", "gamma", "1.0.0") },
    ]);
    writeSettings({ "alpha@first": true });
    writeInstalled(["gamma@first"]);

    expect(await syncCall("prunePlugins", process.env)).toBe(true);
    expect(readLog("plugin.log")).toBe("prune\n");
  });

  // Claude Code lists its bundled plugins at user scope with no installPath,
  // and `claude plugin uninstall` reports each one as not installed.
  test("leaves a builtin plugin alone", async () => {
    writePluginList([
      { id: "alpha@first", installPath: payload("first", "alpha", "1.0.0") },
      { id: "cc-plugin-privacy@builtin" },
    ]);
    writeSettings({ "alpha@first": true });
    process.env.CLAUDE_UNINSTALL_FAILS = "cc-plugin-privacy@builtin";

    expect(await syncCall("prunePlugins", process.env)).toBe(true);
    expect(readLog("plugin.log")).toBe("prune\n");
  });

  // The prune follows the uninstalls, so a dependency only the removed plugin
  // named is no longer needed by the time it looks.
  test("prunes dependencies after uninstalling", async () => {
    writePluginList([{ id: "stray@first", installPath: payload("first", "stray", "1.0.0") }]);
    writeSettings({ "alpha@first": true });

    expect(await syncCall("prunePlugins", process.env)).toBe(true);
    expect(readLog("plugin.log")).toBe("uninstall stray@first\nprune\n");
  });

  test("fails when the CLI declines to prune", async () => {
    writeSettings({ "alpha@first": true });
    process.env.CLAUDE_PRUNE_SKIPS = "1";

    expect(await syncCall("prunePlugins", process.env)).toBe(false);
    expect(output).toContain("Skipped");
  });

  // A declaration that could not be read accounts for nothing, and acting on it
  // would uninstall every plugin on the machine.
  test("uninstalls nothing when the declaration cannot be read", async () => {
    writeFileSync(join(sandbox, ".claude", "settings.json"), "not json\n");

    expect(await syncCall("prunePlugins", process.env)).toBe(false);
    expect(readLog("plugin.log")).toBe("");
    expect(output).toContain("claude-plugins:");
  });

  // The shape a broken symlink into the config repo leaves behind. An absent
  // file is not a declaration that nothing belongs here.
  test("uninstalls nothing when settings.json is not there", async () => {
    rmSync(join(sandbox, ".claude", "settings.json"), { force: true });

    expect(await syncCall("prunePlugins", process.env)).toBe(false);
    expect(readLog("plugin.log")).toBe("");
  });

  // Read as empty, every dependency would look undeclared and go.
  test("uninstalls nothing when the install record cannot be read", async () => {
    writePluginList([
      { id: "alpha@first", installPath: payload("first", "alpha", "1.0.0") },
      { id: "stray@first", installPath: payload("first", "stray", "1.0.0") },
    ]);
    writeSettings({ "alpha@first": true });
    writeFileSync(join(sandbox, ".claude", "plugins", "installed_plugins.json"), "not json\n");

    expect(await syncCall("prunePlugins", process.env)).toBe(false);
    expect(readLog("plugin.log")).toBe("");
  });

  // Pruning against a partial inventory reports success over payloads it never
  // saw, which is the silence the whole job exists to break.
  test("fails when the installed plugins cannot be enumerated", async () => {
    writeFileSync(join(sandbox, "plugin-list.json"), "not json\n");

    expect(await syncCall("prunePlugins", process.env)).toBe(false);
    expect(output).toContain("claude-plugins:");
  });

  test("fails when an uninstall fails", async () => {
    writePluginList([{ id: "stray@first", installPath: payload("first", "stray", "1.0.0") }]);
    writeSettings({ "alpha@first": true });
    process.env.CLAUDE_UNINSTALL_FAILS = "stray@first";

    expect(await syncCall("prunePlugins", process.env)).toBe(false);
    expect(output).toContain("Failed to uninstall stray@first");
  });

  // A plugin declared but never installed has no payload, so there is nothing
  // for the prune to reach and the update pass installs it instead.
  test("leaves a declared plugin that is not installed alone", async () => {
    writePluginList([{ id: "alpha@first", installPath: payload("first", "alpha", "1.0.0") }]);
    writeSettings({ "alpha@first": true, "gamma@first": true });

    expect(await syncCall("prunePlugins", process.env)).toBe(true);
    expect(readLog("plugin.log")).toBe("prune\n");
  });
});

describe("pruneMarketplaces", () => {
  test("removes a registration settings.json no longer names", async () => {
    writeKnownMarketplaces(["first", "third", "stray"]);

    expect(await syncCall("pruneMarketplaces", process.env)).toBe(true);
    expect(readLog("plugin.log")).toContain("marketplace remove stray");
    expect(readLog("plugin.log")).not.toContain("marketplace remove first");
  });

  // A project's plugins get no user-scope key.
  test("keeps a marketplace a plugin outside the user scope came from", async () => {
    writePluginList([
      { id: "alpha@first", installPath: payload("first", "alpha", "1.0.0") },
      { id: "delta@second", installPath: payload("second", "delta", "1.0.0"), scope: "project" },
    ]);
    writeKnownMarketplaces(["first", "second"]);

    expect(await syncCall("pruneMarketplaces", process.env)).toBe(true);
    expect(readLog("plugin.log")).toBe("");
  });

  test("removes nothing when nothing is registered", async () => {
    rmSync(join(sandbox, ".claude", "plugins", "known_marketplaces.json"), { force: true });

    expect(await syncCall("pruneMarketplaces", process.env)).toBe(true);
    expect(readLog("plugin.log")).toBe("");
  });

  // Acting on a declaration nothing could read would remove every marketplace.
  test("removes nothing when the declaration cannot be read", async () => {
    writeFileSync(join(sandbox, ".claude", "settings.json"), "not json\n");

    expect(await syncCall("pruneMarketplaces", process.env)).toBe(false);
    expect(readLog("plugin.log")).toBe("");
    expect(output).toContain("claude-marketplaces:");
  });

  // The shape a broken symlink into the config repo leaves behind.
  test("removes nothing when settings.json is not there", async () => {
    rmSync(join(sandbox, ".claude", "settings.json"), { force: true });

    expect(await syncCall("pruneMarketplaces", process.env)).toBe(false);
    expect(readLog("plugin.log")).toBe("");
  });

  // An unreadable listing names nothing in use, so every name reads unaccounted.
  test("removes nothing when the installed plugins cannot be enumerated", async () => {
    writeFileSync(join(sandbox, "plugin-list.json"), "not json\n");
    writeKnownMarketplaces(["first", "stray"]);

    expect(await syncCall("pruneMarketplaces", process.env)).toBe(false);
    expect(readLog("plugin.log")).toBe("");
  });

  // Reading it as empty would report success over a prune that never ran.
  test("fails when the registry cannot be read", async () => {
    writeFileSync(join(sandbox, ".claude", "plugins", "known_marketplaces.json"), "not json\n");

    expect(await syncCall("pruneMarketplaces", process.env)).toBe(false);
    expect(output).toContain("claude-marketplaces:");
  });

  test("fails when a removal fails", async () => {
    writeKnownMarketplaces(["first", "third", "stray"]);
    process.env.CLAUDE_REMOVE_FAILS = "stray";

    expect(await syncCall("pruneMarketplaces", process.env)).toBe(false);
    expect(output).toContain("Failed to remove stray");
  });
});

describe("updatePlugins", () => {
  test("updates every installed plugin", async () => {
    expect(await syncCall("updatePlugins", process.env)).toBe(true);
    expect(readLog("plugin.log")).toContain("update alpha@first");
    expect(readLog("plugin.log")).toContain("update beta@third");
  });

  // Counting failures and returning 0 is what let a machine where every update
  // failed still report success and file no to-do.
  test("fails when an update fails", async () => {
    process.env.CLAUDE_UPDATE_FAILS = "beta@third";
    expect(await syncCall("updatePlugins", process.env)).toBe(false);
    expect(output).toContain("Failed to update beta@third");
  });

  // `claude plugin update` answers "Plugin not found" for an id its own
  // marketplace manifest lists, and the same plugin updates on the next nightly
  // run. Every one of those filed a to-do naming a plugin that was never broken.
  test("takes a second attempt at a plugin whose first update refuses", async () => {
    process.env.CLAUDE_UPDATE_FAILS_ONCE = "beta@third";

    expect(await syncCall("updatePlugins", process.env)).toBe(true);
    expect(output).not.toContain("Failed to update beta@third");
    const attempts = readLog("plugin.log")
      .split("\n")
      .filter((line) => line === "update beta@third");
    expect(attempts).toHaveLength(2);
  });

  // The retry absorbs a flake without hiding a plugin that is genuinely stuck,
  // which stays reported after it has failed every attempt.
  test("reports a plugin that refuses every attempt", async () => {
    process.env.CLAUDE_UPDATE_FAILS = "beta@third";

    expect(await syncCall("updatePlugins", process.env)).toBe(false);
    const attempts = readLog("plugin.log")
      .split("\n")
      .filter((line) => line === "update beta@third");
    expect(attempts).toHaveLength(2);
  });

  test("leaves a plugin its marketplace dropped alone", async () => {
    writePluginList([
      { id: "alpha@first", installPath: payload("first", "alpha", "1.0.0") },
      { id: "ghost@first", installPath: payload("first", "ghost", "1.0.0") },
    ]);
    writeSettings({ "alpha@first": true, "ghost@first": true });

    expect(await syncCall("updatePlugins", process.env)).toBe(true);
    expect(readLog("plugin.log")).not.toContain("ghost@first");
    expect(output).toContain("ghost@first is no longer offered by its marketplace");
  });

  // Only a marketplace that stopped listing the plugin is beyond updating. One
  // that lists it without saying where it comes from still carries it, and
  // skipping those is how a plugin stops being updated for good.
  test("keeps updating a plugin listed without a source", async () => {
    writeMarketplace("first", [{ name: "alpha" }, { name: "gamma", source: "./plugins/gamma" }]);

    expect(await syncCall("updatePlugins", process.env)).toBe(true);
    expect(readLog("plugin.log")).toContain("update alpha@first");
  });

  // A CLI invocation that reads the job's stdin used to swallow the rest of the
  // inventory and leave every plugin after it unattempted, with nothing in the
  // exit status to say so.
  test("updates every plugin even when the CLI reads stdin", async () => {
    process.env.CLAUDE_DRAINS_STDIN = "1";

    expect(await syncCall("updatePlugins", process.env)).toBe(true);
    expect(readLog("plugin.log")).toContain("update alpha@first");
    expect(readLog("plugin.log")).toContain("update gamma@first");
  });

  // An inventory that could not be read is not an empty one: updating nothing and
  // reporting success is the failure this job exists to make loud.
  test("fails when the inventory cannot be read", async () => {
    writeFileSync(join(sandbox, ".claude", "settings.json"), "not json\n");

    expect(await syncCall("updatePlugins", process.env)).toBe(false);
    expect(readLog("plugin.log")).toBe("");
    // The reason reaches the captured log, so the to-do names the cause.
    expect(output).toContain("claude-plugins:");
  });

  // A plugin enabled in settings.json but never installed has no payload to
  // update, and its marketplace vouches for the id.
  test("installs a plugin that is enabled but not installed", async () => {
    writeSettings({ "alpha@first": true, "gamma@first": true });
    writePluginList([{ id: "alpha@first", installPath: payload("first", "alpha", "1.0.0") }]);

    expect(await syncCall("updatePlugins", process.env)).toBe(true);
    expect(readLog("plugin.log")).toContain("install gamma@first");
  });

  // Claude Code loads these from the marketplace's own path and keeps no copy to
  // refresh, so an update per plugin would cost a CLI call each and change
  // nothing.
  test("leaves a plugin from a local marketplace to load in place", async () => {
    writeLocalMarketplace("mine", [
      { name: "delta", source: "./plugins/delta" },
      { name: "omega", source: { source: "github", repo: "example/omega" } },
    ]);
    writePluginList([
      { id: "alpha@first", installPath: payload("first", "alpha", "1.0.0") },
      { id: "delta@mine", installPath: payload("mine", "delta", "abc123") },
      { id: "omega@mine", installPath: payload("mine", "omega", "def456") },
    ]);
    writeSettings({ "alpha@first": true, "delta@mine": true, "omega@mine": true });

    expect(await syncCall("updatePlugins", process.env)).toBe(true);
    expect(readLog("plugin.log")).toContain("update alpha@first");
    expect(readLog("plugin.log")).not.toContain("delta@mine");
    // A repo of its own is copied into the cache wherever its marketplace lives.
    expect(readLog("plugin.log")).toContain("update omega@mine");
  });

  test("installs a plugin from a local marketplace that has no install record", async () => {
    writeLocalMarketplace("mine", [{ name: "delta", source: "./plugins/delta" }]);
    writePluginList([]);
    writeSettings({ "delta@mine": true, "ghost@mine": true });

    expect(await syncCall("updatePlugins", process.env)).toBe(true);
    expect(readLog("plugin.log")).toBe("install delta@mine\n");
  });
});

describe("installDependencies", () => {
  test("runs a frozen install at the root of the repo", async () => {
    expect(await syncCall("installDependencies", repo, process.env)).toBe(true);
    expect(bunInstalls()).toBe(`${repo} install --frozen-lockfile\n`);
  });

  test("warns when the install fails", async () => {
    process.env.BUN_INSTALL_FAILS = "1";
    expect(await syncCall("installDependencies", repo, process.env)).toBe(false);
    expect(output).toContain("bun install failed in the Claude repository");
  });
});

describe("updateMarketplaces", () => {
  test("warns and carries on when the refresh fails", async () => {
    writeStub(join(stubs, "claude"), "exit 1");
    expect(await syncCall("updateMarketplaces", process.env)).toBe(false);
    expect(output).toContain("marketplace update had issues, continuing");
  });

  function cloneAtTag(name: string, tag: string): void {
    const clone = join(sandbox, ".claude", "plugins", "marketplaces", name);
    mkdirSync(clone, { recursive: true });
    run(["git", "init", "-q", clone]);
    run(["git", "-C", clone, "-c", "user.email=spec@example.test", "-c", "user.name=Spec",
      "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "release"]);
    run(["git", "-C", clone, "tag", tag]);
  }

  test.each<{ name: string; declared: string; refreshed: string }>([
    { name: "skips a marketplace already on its pinned tag", declared: "v1", refreshed: "update first\n" },
    { name: "refreshes everything once a pin moves past the clone", declared: "v2", refreshed: "update \n" },
  ])("$name", async ({ declared, refreshed }) => {
    cloneAtTag("pinned", "v1");
    writeKnownMarketplaces(["first", "pinned"]);
    writeSettings({}, { first: {}, pinned: { source: { source: "github", ref: declared } } });

    expect(await syncCall("updateMarketplaces", process.env)).toBe(true);
    expect(readLog("refresh.log")).toBe(refreshed);
  });

  test("fails when one of the named refreshes fails", async () => {
    cloneAtTag("pinned", "v1");
    writeKnownMarketplaces(["first", "pinned"]);
    writeSettings({}, { first: {}, pinned: { source: { source: "github", ref: "v1" } } });
    process.env.CLAUDE_REFRESH_FAILS = "1";

    expect(await syncCall("updateMarketplaces", process.env)).toBe(false);
  });
});

describe("applyMarketplaces", () => {
  const PINNED = { source: "github", repo: "owner/pinned", ref: "v2" };

  // The registry as it stands, or, at applied.json, as a session leaves it.
  function registerPinned(
    source: JsonObject,
    path = join(sandbox, ".claude", "plugins", "known_marketplaces.json"),
  ): void {
    writeFileSync(path, JSON.stringify({ first: { source: { source: "github" } }, pinned: { source } }));
  }

  test.each<{ name: string; registered: JsonObject | undefined }>([
    { name: "adds a declared marketplace that was never added", registered: undefined },
    { name: "reapplies a marketplace whose declared ref moved", registered: { ...PINNED, ref: "v1" } },
  ])("$name", async ({ registered }) => {
    writeSettings({}, { first: {}, pinned: { source: PINNED } });
    if (registered === undefined) {
      writeKnownMarketplaces(["first"]);
    } else {
      registerPinned(registered);
    }
    registerPinned(PINNED, join(sandbox, "applied.json"));

    expect(await syncCall("applyMarketplaces", process.env)).toBe(true);
    expect(readLog("apply.log")).toBe("1 --setting-sources user -p /usage\n");
  });

  test("starts no session when every declaration is applied", async () => {
    writeSettings({}, { first: {}, pinned: { source: PINNED } });
    registerPinned(PINNED);

    expect(await syncCall("applyMarketplaces", process.env)).toBe(true);
    expect(readLog("apply.log")).toBe("");
  });

  // The session can return with the marketplace still unapplied and no error.
  test("adds a marketplace the session left unapplied from its declared source", async () => {
    writeSettings({}, { first: {}, pinned: { source: PINNED } });
    registerPinned({ ...PINNED, ref: "v1" });
    registerPinned(PINNED, join(sandbox, "added.json"));

    expect(await syncCall("applyMarketplaces", process.env)).toBe(true);
    expect(readLog("plugin.log")).toBe("marketplace add owner/pinned#v2\n");
    expect(output).not.toContain("Could not apply");
  });

  test("names a marketplace neither the session nor an add applied", async () => {
    writeSettings({}, { first: {}, pinned: { source: PINNED } });
    registerPinned({ ...PINNED, ref: "v1" });

    expect(await syncCall("applyMarketplaces", process.env)).toBe(false);
    expect(readLog("plugin.log")).toBe("marketplace add owner/pinned#v2\n");
    expect(output).toContain("Could not apply pinned as settings.json declares it");
  });

  // install.sh declares the config repo clone in a drop-in, over the GitHub
  // source settings.json names, and Claude Code registers it from the drop-in.
  describe("a marketplace a managed drop-in declares", () => {
    const LOCAL = { source: "directory", path: "/repo" };

    beforeEach(() => {
      writeSettings({}, { first: {}, pinned: { source: PINNED } });
      const managed = join(sandbox, "managed");
      mkdirSync(managed, { recursive: true });
      writeFileSync(join(managed, "60-local.json"), JSON.stringify({ extraKnownMarketplaces: { pinned: { source: LOCAL } } }));
    });

    test("counts as applied when registered from the drop-in's source", async () => {
      registerPinned(LOCAL);

      expect(await syncCall("applyMarketplaces", process.env)).toBe(true);
      expect(readLog("apply.log")).toBe("");
    });

    // An add records its source in settings.json, which would put the drop-in's
    // path into the tracked file.
    test("is left to the session, never added", async () => {
      registerPinned(PINNED);

      expect(await syncCall("applyMarketplaces", process.env)).toBe(false);
      expect(readLog("apply.log")).toBe("1 --setting-sources user -p /usage\n");
      expect(readLog("plugin.log")).toBe("");
    });
  });
});

describe("revertCosmeticJsonChanges", () => {
  // An app that rewrote a tracked settings file without changing anything in it
  // would otherwise stall the sync behind a diff with nothing in it.
  test("reverts a file whose keys only moved", async () => {
    writeRepoSettings(settingsJson(HOOK), 4);
    await syncCall("revertCosmeticJsonChanges", repo);

    expect(output).toContain("Reverting cosmetic reorder in user/settings.json");
    expect(settingsStatus()).toBe("clean");
  });

  test("leaves a file whose values changed alone", async () => {
    writeRepoSettings(settingsJson(HOOK, "changed"));
    await syncCall("revertCosmeticJsonChanges", repo);

    expect(settingsStatus()).toBe("dirty");
  });

  test("leaves a file that no longer parses alone", async () => {
    writeFileSync(join(repo, "user", "settings.json"), "not json\n");
    await syncCall("revertCosmeticJsonChanges", repo);

    expect(settingsStatus()).toBe("dirty");
  });
});

describe("syncRepo", () => {
  test("refuses a repo directory that is not there", async () => {
    expect(await syncCall("syncRepo", join(sandbox, "missing"))).toBe(false);
  });

  // The revert runs before the gate, so a tree dirtied only by a reformat is
  // clean by the time it looks.
  test("clears a cosmetic reorder before the gate sees it", async () => {
    writeRepoSettings(settingsJson(HOOK), 4);

    expect(await syncCall("syncRepo", repo)).toBe(true);
    expect(settingsStatus()).toBe("clean");
  });

  test("stops at the gate on a real local change", async () => {
    writeRepoSettings(settingsJson(HOOK, "changed"));

    expect(await syncCall("syncRepo", repo)).toBe(false);
    expect(output).toContain("Local changes present - skipping sync");
  });

  // The installers re-add their entries after the sync, so those entries alone
  // never hold the gate shut.
  test.each<{ name: string; settings: unknown }>([
    { name: "rex beside a committed hook", settings: withHook(settingsJson(HOOK)) },
    { name: "rex in an event of its own", settings: withRexEvent(settingsJson(HOOK)) },
    { name: "rex in both places", settings: withRexEvent(installed(settingsJson(HOOK))) },
    { name: "atuin's hooks", settings: withAtuinHooks(settingsJson(HOOK)) },
    { name: "atuin beside rex", settings: withAtuinHooks(installed(settingsJson(HOOK))) },
  ])("clears installer-owned entries before the gate sees them: $name", async ({ settings }) => {
    writeRepoSettings(settings);

    expect(await syncCall("syncRepo", repo)).toBe(true);
    expect(settingsStatus()).toBe("clean");
  });

  // HEAD carries an older release's hook, and the installer rewrites it. A
  // failed capture can also leave the edit staged and reformatted.
  test.each<{ name: string; staged: boolean }>([
    { name: "unstaged", staged: false },
    { name: "staged", staged: true },
  ])("clears installer entries that differ from the ones HEAD carries: $name", async ({ staged }) => {
    writeRepoSettings(withHook(settingsJson(HOOK), OLD_REX_COMMAND));
    git("commit", "-q", "-am", "rex");
    writeRepoSettings(installed(settingsJson(HOOK)));
    if (staged) {
      git("add", "user/settings.json");
    }
    writeRepoSettings(installed(settingsJson(HOOK)), 4);

    expect(await syncCall("syncRepo", repo)).toBe(true);
    expect(settingsStatus()).toBe("clean");
    expect(repoSettingsText()).toContain(OLD_REX_COMMAND);
  });

  // A release that changes the command still matches while HEAD carries the
  // entry, which it does until the claude repo drops it.
  test("clears a changed rex hook that HEAD still carries", async () => {
    writeRepoSettings(withHook(settingsJson(HOOK)));
    git("commit", "-q", "-am", "rex");
    writeRepoSettings(withHook(settingsJson(HOOK), "rex __internal session-start --agent claude --v2"));

    expect(await syncCall("syncRepo", repo)).toBe(true);
    expect(settingsStatus()).toBe("clean");
  });

  test.each<{ name: string; settings: unknown }>([
    { name: "a real change beside them", settings: installed(settingsJson(HOOK, "changed")) },
    { name: "a hook that only names rex", settings: withHook(settingsJson(HOOK), "rex session rename") },
    { name: "a hook that only names atuin", settings: withHook(settingsJson(HOOK), "atuin hook claude-code --debug") },
  ])("stops at the gate beside installer-owned entries on $name", async ({ settings }) => {
    writeRepoSettings(settings);

    expect(await syncCall("syncRepo", repo)).toBe(false);
    expect(settingsStatus()).toBe("dirty");
  });

  // The gate shows, and a PR opened from it commits, only the change it stopped on.
  test.each<{ name: string; settings: unknown }>([
    { name: "rex", settings: installed(settingsJson(HOOK, "changed")) },
    { name: "atuin beside rex", settings: withAtuinHooks(installed(settingsJson(HOOK, "changed"))) },
  ])("strips installer-owned entries beside a real change: $name", async ({ settings }) => {
    writeRepoSettings(settings);

    expect(await syncCall("syncRepo", repo)).toBe(false);
    expect(JSON.parse(repoSettingsText())).toEqual(settingsJson(HOOK, "changed"));
  });

  test("leaves an entry HEAD carries beside a real change", async () => {
    writeRepoSettings(withHook(settingsJson(HOOK), OLD_REX_COMMAND));
    git("commit", "-q", "-am", "rex");
    writeRepoSettings(installed(settingsJson(HOOK, "changed")));

    expect(await syncCall("syncRepo", repo)).toBe(false);
    expect(repoSettingsText()).toContain(REX_COMMAND);
  });
});

describe("failureFields", () => {
  const log = [
    "INFO Syncing Claude repository...",
    "WARN Failed to update beta@third",
    "ERRO Local changes present - skipping sync",
    "WARN Sync skipped 4 runs in a row",
    "INFO Updating plugins...",
  ].join("\n");

  // Keyed on which steps warned, so a sync that keeps failing stays quiet while a
  // plugin failing on top of it reopens the latch. The gate's skip count sits in
  // field 4, so its doublings reopen the latch too.
  test("keeps fields 2 to 5 of every warn and error line", () => {
    expect(failureFields(log)).toEqual([
      "Failed to update beta@third",
      "Local changes present -",
      "Sync skipped 4 runs",
    ]);
  });

  // The plugin that failed is the finding. Dropping its name left one plugin's
  // failure indistinguishable from another's, so a night where a different
  // plugin broke came back to a latch already holding the old one and stayed
  // silent.
  test("names the plugin a failed update was for", () => {
    expect(failureFields("WARN Failed to update alpha@first\n")).not.toEqual(
      failureFields("WARN Failed to update beta@third\n"),
    );
  });

  test("reads nothing out of a log with no warnings", () => {
    expect(failureFields("INFO all good\n")).toEqual([]);
  });

  // A warn line with fewer than five fields still has to produce a value, or the
  // fingerprint moves with the padding rather than with the finding.
  test("pads a short line rather than dropping it", () => {
    expect(failureFields("WARN stray.txt \n")).toEqual(["stray.txt   "]);
  });
});

describe("failureFingerprint", () => {
  // The shell hashed `awk … | sort | shasum | cut -c1-12`, and a fingerprint that
  // moved in the port would refile every latched failure once on the rename.
  function shellFingerprint(extracted: string[]): string {
    const result = Bun.spawnSync({
      cmd: ["bash", "-c", "sort | shasum | cut -c1-12"],
      env: { ...process.env, LC_ALL: "C" },
      stdin: Buffer.from(extracted.map((line) => `${line}\n`).join("")),
      stdout: "pipe",
    });
    return result.stdout.toString().trim();
  }

  test.each<{ name: string; extracted: string[] }>([
    { name: "nothing extracted", extracted: [] },
    { name: "one line", extracted: ["Failed to update"] },
    { name: "several lines out of order", extracted: ["b two", "a one", "c three"] },
    { name: "a line with inner spaces", extracted: ["Local changes present"] },
  ])("agrees with the shell pipeline for $name", ({ extracted }) => {
    expect(failureFingerprint(extracted)).toBe(shellFingerprint(extracted));
  });

  test("does not move with the order the lines were extracted in", () => {
    expect(failureFingerprint(["a", "b"])).toBe(failureFingerprint(["b", "a"]));
  });
});

describe("repoRevision", () => {
  test("reads the short HEAD", async () => {
    expect(await repoRevision(repo)).toBe(git("rev-parse", "--short", "HEAD").trim());
  });

  test("reads unknown where there is no repo", async () => {
    expect(await repoRevision(join(sandbox, "missing"))).toBe("unknown");
  });
});

describe("versionMeta", () => {
  test("names the installed Claude version in a single bullet", async () => {
    expect(await versionMeta()).toBe("- **Claude:** claude 1.2.3");
  });

  test("says unknown where the CLI cannot answer", async () => {
    writeStub(join(stubs, "claude"), "exit 1");
    expect(await versionMeta()).toBe("- **Claude:** unknown");
  });
});

describe("claudeRepoHome", () => {
  test("prefers the environment over the default location", () => {
    process.env.CLAUDE_REPO_HOME = repo;
    expect(claudeRepoHome()).toBe(repo);
  });

  test("falls back to ~/.claude-repo", () => {
    delete process.env.CLAUDE_REPO_HOME;
    expect(claudeRepoHome()).toBe(join(sandbox, ".claude-repo"));
  });
});

describe("installAtuinHooks", () => {
  test("writes atuin's hooks through the settings link", async () => {
    expect(await syncCall("installAtuinHooks", process.env)).toBe(true);
    expect(readLog("hooks.log")).toBe("atuin setup --only --agent-history --agents claude-code --no-import\n");
    expect(repoSettingsText()).toContain(ATUIN_COMMAND);
    expect(linked()).toBe(true);
  });

  test("reports a failed setup", async () => {
    expect(await syncCall("installAtuinHooks", { ...process.env, ATUIN_FAILS: "1" })).toBe(false);
    expect(output).toContain("atuin setup failed");
  });

  test("skips a machine without atuin", async () => {
    rmSync(join(stubs, "atuin"));

    expect(await syncCall("installAtuinHooks", { ...process.env, PATH: `${stubs}:/usr/bin:/bin` })).toBe(true);
    expect(readLog("hooks.log")).toBe("");
  });

  // The next run's gate takes back what setup wrote.
  test("leaves an edit the next gate clears", async () => {
    await syncCall("installAtuinHooks", process.env);

    expect(await syncCall("syncRepo", repo)).toBe(true);
    expect(settingsStatus()).toBe("clean");
  });
});

describe("installAgentHooks", () => {
  function repoSettings(): Json {
    return JSON.parse(readFileSync(join(repo, "user", "settings.json"), "utf8"));
  }

  // PATH excludes the Homebrew prefix, so a removed stub leaves rex absent on
  // the runner.
  function withoutRex(): Record<string, string | undefined> {
    rmSync(join(stubs, "rex"));
    symlinkSync(Bun.which("jq") ?? "/usr/bin/jq", join(stubs, "jq"));
    return { ...process.env, PATH: `${stubs}:/usr/bin:/bin` };
  }

  // A missing installer stays out of the log rather than warning every night.
  test("skips rex when it is not installed", async () => {
    expect(await syncCall("installAgentHooks", withoutRex())).toBe(true);
    expect(output).toBe("");
    expect(readLog("hooks.log")).toBe("");
  });

  // rex's entry stays live until the next run's gate reverts it.
  test("keeps rex's settings edit", async () => {
    expect(await syncCall("installAgentHooks", process.env)).toBe(true);
    expect(readLog("hooks.log")).toBe("rex skill setup --agent claude --autostart=false\n");
    expect(repoSettings()).toEqual({ ...(settingsJson(HOOK) as object), rex: 1 });
    expect(linked()).toBe(true);
  });

  // Outside a Rex terminal, rex is only in the app bundle, which is where the
  // nightly finds it.
  test("runs rex from the app bundle when it is not on PATH", async () => {
    const env = withoutRex();
    const bundled = join(
      sandbox,
      "Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex",
    );
    writeStub(bundled, rexStub(join(sandbox, "hooks.log")));

    expect(await syncCall("installAgentHooks", env)).toBe(true);
    expect(readLog("hooks.log")).toBe("rex skill setup --agent claude --autostart=false\n");
  });

  test("reports a failed rex setup", async () => {
    expect(await syncCall("installAgentHooks", { ...process.env, REX_FAILS: "1" })).toBe(false);
    expect(output).toContain("rex skill setup failed");
  });
});

describe("sync", () => {
  test("succeeds when the sync and the updates do", async () => {
    expect(await syncCall("sync", repo)).toBe(0);
    expect(readLog("plugin.log")).toContain("update alpha@first");
  });

  // The install follows the sync, so the pull that removes a stale script from
  // the clone runs against a clean tree before the installer puts the current one
  // back.
  test("reinstalls the hooks after the sync and before the plugins", async () => {
    expect(await syncCall("sync", repo)).toBe(0);
    const log = output;
    expect(log.indexOf("Syncing Claude repository")).toBeLessThan(log.indexOf("Installing rex"));
    expect(log.indexOf("Installing rex")).toBeLessThan(log.indexOf("Updating marketplaces"));
  });

  // So a marketplace losing its last plugin goes with it, unfetched on the way.
  test("prunes marketplaces after the plugins and before the refresh", async () => {
    expect(await syncCall("sync", repo)).toBe(0);
    const log = output;
    expect(log.indexOf("Pruning undeclared plugins")).toBeLessThan(
      log.indexOf("Pruning undeclared marketplaces"),
    );
    expect(log.indexOf("Pruning undeclared marketplaces")).toBeLessThan(
      log.indexOf("Updating marketplaces"),
    );
  });

  test.each<{ name: string; interactive: boolean }>([
    { name: "full", interactive: false },
    { name: "interactive", interactive: true },
  ])("applies the declared marketplaces before the refresh: $name", async ({ interactive }) => {
    writeKnownMarketplaces(["first"]);
    writeFileSync(
      join(sandbox, "applied.json"),
      JSON.stringify({ first: { source: { source: "github" } }, third: { source: { source: "github" } } }),
    );

    expect(await syncCall("sync", repo, { interactive })).toBe(0);
    const log = output;
    expect(readLog("apply.log")).toBe("1 --setting-sources user -p /usage\n");
    expect(log.indexOf("Applying declared marketplaces: third")).toBeLessThan(
      log.indexOf("Updating marketplaces"),
    );
  });

  test.each<{ name: string; interactive: boolean }>([
    { name: "full", interactive: false },
    { name: "interactive", interactive: true },
  ])("installs the repo's dependencies after the sync: $name", async ({ interactive }) => {
    expect(await syncCall("sync", repo, { interactive })).toBe(0);
    const log = output;
    expect(bunInstalls()).toBe(`${repo} install --frozen-lockfile\n`);
    expect(log.indexOf("Syncing Claude repository")).toBeLessThan(
      log.indexOf("Installing Claude repository dependencies"),
    );
  });

  test.each<{ name: string; interactive: boolean }>([
    { name: "full", interactive: false },
    { name: "interactive", interactive: true },
  ])("fails when the dependency install fails, and still updates the plugins: $name", async ({ interactive }) => {
    process.env.BUN_INSTALL_FAILS = "1";
    expect(await syncCall("sync", repo, { interactive })).toBe(1);
    expect(readLog("plugin.log")).toContain("update alpha@first");
  });

  // The gate clears the installers' entries, and the installers put them back.
  test("leaves rex's hook in place after the run", async () => {
    expect(await syncCall("sync", repo)).toBe(0);
    expect(JSON.parse(repoSettingsText())).toMatchObject({ rex: 1 });
  });

  test("fails when a hook install fails, and still updates the plugins", async () => {
    process.env.REX_FAILS = "1";
    expect(await syncCall("sync", repo)).toBe(1);
    expect(readLog("plugin.log")).toContain("update alpha@first");
  });

  test("fails when a plugin update fails", async () => {
    process.env.CLAUDE_UPDATE_FAILS = "beta@third";
    expect(await syncCall("sync", repo)).toBe(1);
  });

  test("updates the plugins alone when interactive", async () => {
    process.env.REX_FAILS = "1";
    expect(await syncCall("sync", repo, { interactive: true })).toBe(0);
    const log = output;
    expect(readLog("plugin.log")).toContain("update alpha@first");
    expect(log).toContain("Updating marketplaces");
    for (const skipped of ["Installing rex", "Pruning undeclared"]) {
      expect(log).not.toContain(skipped);
    }
  });

  test("fails an interactive run when a plugin update fails", async () => {
    process.env.CLAUDE_UPDATE_FAILS = "beta@third";
    expect(await syncCall("sync", repo, { interactive: true })).toBe(1);
  });

  test.each<{ name: string; interactive: boolean }>([
    { name: "full", interactive: false },
    { name: "interactive", interactive: true },
  ])("failed refresh fails the run and still updates: $name", async ({ interactive }) => {
    process.env.CLAUDE_REFRESH_FAILS = "1";
    expect(await syncCall("sync", repo, { interactive })).toBe(1);
    expect(readLog("plugin.log")).toContain("update alpha@first");
  });

  test("relinks even when the gate refuses", async () => {
    writeRepoSettings(settingsJson(HOOK, "changed"));
    replaceLink(settingsJson(HOOK));

    expect(await syncCall("sync", repo)).toBe(1);
    expect(linked()).toBe(true);
  });

  // The gate's strip took the entries out, so a held sync still leaves sessions their hooks.
  test.each<{ name: string; interactive: boolean; installs: string }>([
    { name: "full", interactive: false, installs: "atuin rex" },
    { name: "interactive", interactive: true, installs: "atuin" },
  ])("reinstalls the hooks when the gate refuses: $name", async ({ interactive, installs }) => {
    writeRepoSettings(installed(settingsJson(HOOK, "changed")));

    expect(await syncCall("sync", repo, { interactive })).toBe(1);
    expect(readLog("hooks.log").split("\n").filter(Boolean).map((line) => line.split(" ")[0]).join(" ")).toBe(installs);
  });

  test("leaves the plugins and dependencies unattempted when the sync refuses", async () => {
    writeRepoSettings(settingsJson(HOOK, "changed"));
    expect(await syncCall("sync", repo)).toBe(1);
    expect(readLog("plugin.log")).toBe("");
    expect(bunInstalls()).toBe("");
  });
});

describe("deniedWrites", () => {
  test("passes over a directory that is not there", () => {
    process.env.HOME = join(sandbox, "nowhere");

    expect(deniedWrites(join(sandbox, "missing"))).toEqual([]);
  });

  test.skipIf(ignoresModes)("names the git directory it cannot write", () => {
    process.env.HOME = join(sandbox, "nowhere");
    chmodSync(join(repo, ".git"), 0o555);
    try {
      expect(deniedWrites(repo)).toEqual([join(repo, ".git")]);
    } finally {
      chmodSync(join(repo, ".git"), 0o755);
    }
  });

  test("leaves no probe behind", () => {
    process.env.HOME = join(sandbox, "nowhere");

    expect(deniedWrites(repo)).toEqual([]);
    expect(git("status", "--porcelain", "--ignored")).toBe("");
  });
});

describe("main", () => {
  // A sandboxed run fails at the first git write, after which every later step
  // fails too and the to-do lists all of them.
  describe.skipIf(ignoresModes)("when it cannot write the clone", () => {
    beforeEach(() => {
      process.env.CLAUDE_REPO_HOME = repo;
      chmodSync(join(repo, ".git"), 0o555);
    });

    afterEach(() => {
      chmodSync(join(repo, ".git"), 0o755);
    });

    test("stops before any step and files a to-do", async () => {
      delete process.env.CLAUDECODE;

      expect(await syncCall("main", ["--full"])).toBe(1);
      expect(output).not.toContain("Syncing Claude repository");
      expect(output).toContain("run `claude-sync` as the whole Bash command");
      expect(todoCount()).toBe(1);
    });

    test("files nothing when a Claude Code session ran it", async () => {
      process.env.CLAUDECODE = "1";

      expect(await syncCall("main", ["--full"])).toBe(1);
      expect(output).toContain("run `claude-sync` as the whole Bash command");
      expect(todoCount()).toBe(0);
    });
  });

  // The whole run is captured as it happens, and a failure files a Things to-do
  // built from that log.
  test("files a to-do built from the captured log when the sync fails", async () => {
    process.env.CLAUDE_REPO_HOME = join(sandbox, "missing");

    expect(await syncCall("main", ["--full"])).toBe(1);
    expect(todoCount()).toBe(1);
    expect(readLog("todos")).toContain("Claude%20sync%20failed");
  });

  test("runs the interactive sync through the re-exec without --full", async () => {
    process.env.CLAUDE_REPO_HOME = repo;

    expect(await syncCall("main", [])).toBe(0);
    expect(readLog("plugin.log")).toContain("update alpha@first");
    expect(readLog("hooks.log")).toBe("atuin setup --only --agent-history --agents claude-code --no-import\n");
  });

  test.each<{ name: string; lines: number }>([
    { name: "a short log", lines: 1 },
    { name: "a log past one pipe buffer", lines: 3000 },
  ])("carries a child's stderr into the to-do from $name", async ({ lines }) => {
    const said = join(sandbox, "rex-said");
    const filler = `${"x".repeat(60)}\n`.repeat(lines - 1);
    writeFileSync(said, `${filler}rex-said-the-last-line\n`);
    process.env.CLAUDE_REPO_HOME = repo;
    process.env.REX_STDERR = said;
    process.env.REX_FAILS = "1";

    expect(await syncCall("main", ["--full"])).toBe(1);
    expect(output.split("x".repeat(60)).length - 1).toBe(lines - 1);
    expect(readLog("todos")).toContain("rex-said-the-last-line");
  });

  // Nothing else runs the whole of a clean night, and the branch it ends on has
  // no output to assert against beyond the latch it clears.
  test("clears the sync latch when the run succeeds", async () => {
    process.env.CLAUDE_REPO_HOME = repo;

    expect(await syncCall("main", ["--full"])).toBe(0);
    expect(todoCount()).toBe(0);
    expect(readFileSync(join(sandbox, "state", "dotfiles", "claude-sync.status"), "utf8")).toBe(
      "ok\n",
    );
  });
});
