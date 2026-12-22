---
name: rex-block
description: Build a Rex tool as a Lua block under rex/config, with methods agents call and a check on an isolated server. Use when adding or changing a Rex pane, board, viewer, or other interactive tool, or when porting a TUI into Rex.
---

# Rex Block

A Rex tool is a Lua block: no pty, a grid Rex draws, keys for the person, and methods for agents. `rex/CLAUDE.md` holds the rules, and this skill is the build loop. Rex hasn't documented the block API, so [`references/api.md`](references/api.md) records what runs have confirmed. Add to it whenever a run confirms something new.

## Shape

1. Read data in Lua with `rex.fs`, `rex.json`, and `rex.exec`. Add a TypeScript CLI only for an authenticated network source or for data something outside Rex reads, as `config/work/` does.
2. Declare the block in `config/<name>/<block>/init.lua` with `rex.block_type`, and register it from `config/<name>/init.lua` with `rex.plugin{ name = ..., module = "<name>.<block>", env = { ... } }`. Start from `config/work/board/init.lua`.
3. Keep what the person chose (selection, view, filter) in `self.state` and loaded data in `self.cache`. `draw` only reads them.
4. Give every key that acts a method that does the same thing, plus `selected`. An acting method takes the item by key or URL and falls back to the selection. Its `description` names the key it matches.
5. Run anything slow from the plugin with `rex.after(0, ...)` and pick the result up with `self:every`, so the block takes keys while it waits.

## Methods Checklist

- `selected`: the item under the cursor, with the fields an agent needs to act on it (key, URL, title, path).
- The shown rows, with the current view and filter.
- One method per acting key, failing with `error(message, 0)`.
- `refresh` when the block caches anything.

## Check

Pre-commit runs StyLua, selene, and `rex config check`. selene flags a `rex.*` member missing from `rex/rex.yml`, so add each new member there.

Then run the block on an isolated server, outside the sandbox, from the worktree root. `$R` stands for the `rex` value that `server start` prints:

```bash
.claude/skills/rex-preview/scripts/rex-preview server start --worktree "$PWD"
$R session new check -c "$PWD" --keep-open
$R block new -s check <flavor> '<options json>'
$R block call -b <block> resize '{"columns":120,"rows":30}'
$R block capture -b <block> --format text
$R block inspect <block> --json
$R block call -b <block> selected
$R block send-key -b <block> j
.claude/skills/rex-preview/scripts/rex-preview shoot -b <block>
.claude/skills/rex-preview/scripts/rex-preview server stop
```

A draw error shows in the capture as `draw failed` with the Lua file and line. Call each acting method once with a missing item to see its error, and skip methods that start agents or open things on the person's machines. After an edit, `$R config reload` restarts the plugin and keeps its blocks.

Put the `shoot` picture and each method's result in the PR's evidence.
