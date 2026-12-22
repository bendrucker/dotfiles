---
name: rex-plugin
description: Develop Rex plugins in this repo's rex/config, such as a Lua block, a palette action, or a ported TUI, and check them on an isolated Rex server with screenshots, screencasts, and palette drawings for review. Use when adding or changing anything under rex/config. Not for using Rex from a session, which Rex's own `rex` skill covers.
---

# Rex Plugin

`rex/CLAUDE.md` holds the rules. This skill is the build-and-check loop. Rex hasn't documented the block API, so [`references/api.md`](references/api.md) records what runs have confirmed. Add to it whenever a run confirms something new.

## Blocks

1. Read data in Lua with `rex.fs`, `rex.json`, and `rex.exec`. Add a TypeScript CLI only for an authenticated network source or for data something outside Rex reads, as `config/work/` does.
2. Declare the block in `config/<name>/<block>/init.lua` with `rex.block_type`, and register it from `config/<name>/init.lua` with `rex.plugin{ name = ..., module = "<name>.<block>", env = { ... } }`. Start from `config/work/board/init.lua`.
3. Keep what the person chose (selection, view, filter) in `self.state` and loaded data in `self.cache`. `draw` only reads them.
4. Give every key that acts a method that does the same thing, plus `selected`. An acting method takes the item by key or URL and falls back to the selection, fails with `error(message, 0)`, and names the key it matches in its `description`. Add `refresh` when the block caches anything.
5. Run anything slow from the plugin with `rex.after(0, ...)` and pick the result up with `self:every`, so the block takes keys while it waits.

## Check

Pre-commit runs StyLua, selene, and `rex config check`. selene flags a `rex.*` member missing from `rex/rex.yml`, so add each new member there.

Then run the plugin on an isolated server, outside the sandbox, from the worktree root. `$R` stands for the `rex` value that `server start` prints:

```bash
.claude/skills/rex-plugin/scripts/rex-preview server start --worktree "$PWD"
$R session new check -c "$PWD" --keep-open
$R block new -s check <flavor> '<options json>'
$R block call -b <block> resize '{"columns":120,"rows":30}'
$R block capture -b <block> --format text
$R block inspect <block> --json
$R block call -b <block> selected
$R block send-key -b <block> j
.claude/skills/rex-plugin/scripts/rex-preview shoot -b <block>
.claude/skills/rex-plugin/scripts/rex-preview server stop
```

A draw error shows in the capture as `draw failed` with the Lua file and line. Call each acting method once with a missing item to see its error, and skip methods that start agents or open things on the person's machines. After an edit, `$R config reload` restarts the plugin and keeps its blocks.

## Review

A UI change ends with pictures for the person: `shoot` for one screen, `cast` for a screencast of keys, and `draw` for a palette prompt. Each goes in the PR's evidence, and a choice between designs goes to the Inbox with a live-trial offer. [`references/preview.md`](references/preview.md) covers scenes, cast scripts, the Inbox message, and `rex:try`.
