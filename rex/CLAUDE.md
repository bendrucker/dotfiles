# Rex Plugins

A Rex plugin is a folder of Rex config that gives people palette actions and gives agents data through `rex do`. Follow these rules when adding or changing one. `config/projects/` is the reference plugin.

## Rules

- Put each plugin in its own folder, `config/<name>/`, holding `init.lua` and the CLI it runs. The root `config/init.lua` contains only what can't live in a plugin: the trial-pointer check and the `dofile` list.
- Never name actions `<plugin>_<verb>`. When a plugin works as a CLI entry point, with commands that act on one subject, give it one action named for the plugin and pass each command as an argument. A plugin may add actions that aren't commands of that entry point, each with its own name. Choose an argument key that says what the command does to the plugin's subject: `rex do widgets`, `widgets show=<name>`, `widgets which=<dir>`, `widgets open=pane|tab`, `widgets switch=<name>`. Reject two commands at once with an error. List every command in the `description`, because `rex actions` shows only the description and the `args` schema. Don't add a help verb.
- Run bare from `rex do`, the action returns the plugin's read-only data, or runs its one command when it doesn't have data. Run bare from the palette (`ctx.origin == "palette"`), it asks which command with a `rex.ui.pick` listing those a person runs, titled as palette entries, then asks for anything that command still needs. A command that names something takes an empty value, such as `switch=`, to ask for it. Keep agent-only commands, like a reply, out of the picker.
- A command that changes or opens something returns nil and acts through `rex.client.queue` or `rex.session`. A keybinding runs one with `rex.invoke("<plugin>", { <key> = <value> })`.
- Have the CLI build data. Render it as JSON for agents, with empty and null fields dropped and paths under `~`, and as a table of text for people.
- Raise a whole failure as a Lua error with stderr as its message, so `rex do` exits non-zero. Return a partial failure as one flat `errors` list of strings in the data. Time out each external call inside the CLI, below the `rex.exec` timeout.
- Put data logic (reading sources, joining, parsing) in TypeScript with `#harness` tests beside it. Lua wires actions to the CLI, and Lua helpers a plugin takes over from existing config, such as `focus_inbox` and `inbox_layout`, stay in Lua and move to TypeScript only when they change.
- Calling a `rex` member the config doesn't use yet means adding it to `rex.yml`, which selene checks every call against.
- Write an interactive pane as a Lua block (`rex.block_type`, Rex 1.1) in `config/<name>/<block>/init.lua`, declared with `rex.plugin` from the plugin's `init.lua`, rather than as a TUI program. The block draws and handles keys, and its CLI gives it rows ready to show, as `config/work/board/` does.
- For a quick load check, run the worktree's config: `rex do <abs worktree>/rex/config/init.lua --action <name> key=value`. It runs the action in the caller's process, not on the server, so a sandboxed run sees only what the sandbox sees, such as background Claude sessions alone. Run it unsandboxed when the data must be complete.
- Check behaviour (a pane it opens, a prompt, a run on the server) on an isolated Rex server loaded with the worktree's config. Start it outside the sandbox with `.claude/skills/rex-preview/scripts/rex-preview server start --worktree "$PWD"`, put the `rex` value it prints in front of every command, and run `server stop` when done. With no app connected there, a prompt fails at once with `no answer: no_client`, and an action that calls `rex.client.queue` fails with `no client is targeted. Use -C`. Either error proves everything before it ran. A CLI the action runs reaches that server too, unless it passes its own `-S`.
- `rex do -s <session>` sets `ctx.session_id` on the isolated server too. Make a test session there with `session.create` and `initial_windows`, as `config/projects/init.lua` does.
- Never check against the live server, and never load a `rex:try` trial for a check.

## Rex Limits

- Arguments are `key=value`, never positional. Declare each in `args` with a type such as `"string?"`.
- The server's PATH lacks Homebrew and bun. Run a CLI through `cli.run` or `cli.json`, which go through zsh.
- `ctx.block_id` is the focused block the invoking client reports. Use it to place something beside the pane a keybinding or the Mac palette ran from, never from the iPad palette, which can report it stale. To choose where to act, use `ctx.session_id` and that session's active window.
- Decoding and re-encoding JSON in Lua sorts keys and drops nulls. An empty table encodes as `{}`.
- `rex do` ignores `$REX_SESSION`. Pass `-s <session>` to set `ctx.session_id`, which is nil otherwise. `ctx.block_id` is nil from `rex do`, and `ctx.origin` is `api`.

## Lua Blocks

- A block plugin runs in its own process, and `debug.getinfo` there gives its file relative to the config root. Pass it the plugin folder through `rex.plugin{ env = ... }` rather than reading `debug.getinfo`.
- The plugin runs Lua 5.1: no `//` or `table.unpack`.
- `rex.exec` in a block callback holds up the block's keys. Run it from a plugin `rex.after(0, ...)` that stores the result by block id, and pick it up with a `self:every` poller. Neither `rex.exec` nor an API call works inside `pcall`.
- A block draws only once it has a size. On an isolated server, send one with `rex block call -b <block> resize '{"columns":N,"rows":N}'`, and check it with `rex block capture -b <block> --format text`. `rex config check` reports a block file that doesn't parse.

## `config/lib/cli.lua`

Load it in a plugin with `local cli = dofile(DIR .. "/../lib/cli.lua")`.

- `cli.argv(path, args)`: the argv that runs `path` with `args` through `/bin/zsh`.
- `cli.run(path, args, opts)`: runs that argv through `rex.exec` with `opts.env` and `opts.timeout` and returns stdout. Raises stderr, or the exit code when stderr is empty, on failure.
- `cli.json(path, args, opts)`: `cli.run` decoded as JSON. Raises on output that isn't JSON.
- `cli.answered(id, why, detail)`: a `rex.ui` prompt's answer, or nil when the person cancelled. Raises on any other missing answer.
