# Rex Plugins

A Rex plugin is a folder of Rex config that gives people palette actions and gives agents data through `rex do`. Follow these rules when adding or changing one. `config/projects/` is the reference plugin.

## Rules

- Put each plugin in its own folder, `config/<name>/`, holding `init.lua` and the CLI it runs. The root `config/init.lua` contains only what can't live in a plugin: the trial-pointer check and the `dofile` list.
- Give a plugin one read-only data action named for the plugin, with the verb as the key: `rex do widgets`, `widgets show=<name>`, `widgets which=<dir>`. List every verb in its `description`, because `rex actions` shows only the description and the `args` schema. Don't add a help verb.
- Put anything that changes or opens something in its own action named `<plugin>_<verb>`, such as `widgets_open`. Its `run` returns nil and acts through `rex.client.queue` or `rex.session`.
- Have the CLI build data. Render it as JSON for agents, with empty and null fields dropped and paths under `~`, and as a table of text for people.
- Raise a whole failure as a Lua error with stderr as its message, so `rex do` exits non-zero. Return a partial failure as one flat `errors` list of strings in the data. Time out each external call inside the CLI, below the `rex.exec` timeout.
- Put logic in TypeScript with `#harness` tests beside it. Lua only wires actions to the CLI, and its only check is `rex do`.
- Check an action from the worktree's config: `rex do <abs worktree>/rex/config/init.lua --action <name> key=value`. Never load a `rex:try` trial for a check.
- `rex do <file> --action` runs the action in the caller's process, not on the server, so from an agent's sandbox it sees only what the sandbox sees, such as background Claude sessions alone. A sandboxed check proves the action loads and runs. Run it unsandboxed when the data must be complete.
- Never `rex do` an action that prompts (`rex.ui.pick`, `rex.ui.input`) against the live server. Check it with `rex-preview` draw or record only.

## Rex Limits

- Arguments are `key=value`, never positional. Declare each in `args` with a type such as `"string?"`.
- The server's PATH lacks Homebrew and bun. Run a CLI through `cli.run` or `cli.json`, which go through zsh.
- `ctx.block_id` can be stale from the iPad palette. Use `ctx.session_id` and the session's active window.
- Decoding and re-encoding JSON in Lua sorts keys and drops nulls. An empty table encodes as `{}`.
- `rex do` runs an action against the session in `$REX_SESSION`.

## `config/lib/cli.lua`

Load it in a plugin with `local cli = dofile(DIR .. "/../lib/cli.lua")`.

- `cli.argv(path, args)`: the argv that runs `path` with `args` through `/bin/zsh`.
- `cli.run(path, args, opts)`: runs that argv through `rex.exec` with `opts.env` and `opts.timeout` and returns stdout. Raises stderr, or the exit code when stderr is empty, on failure.
- `cli.json(path, args, opts)`: `cli.run` decoded as JSON. Raises on output that isn't JSON.
- `cli.answered(id, why, detail)`: a `rex.ui` prompt's answer, or nil when the person cancelled. Raises on any other missing answer.
