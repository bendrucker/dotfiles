---
name: rex-preview
description: Produce pictures of a Rex mod's palette prompts (rex.ui.pick and rex.ui.input), screenshots and screencasts of a pane or prototype TUI running on an isolated Rex server, and the Plannotator Inbox message that offers them for review, plus a live trial of the worktree's config. Use when a change to rex/config or a Rex pane prototype should be seen before it merges or before someone tries it by hand.
---

# Rex Preview

Each UI change to `rex/config` ends with an Inbox message that shows every proposed screen as a picture choice and offers a live trial. This skill makes the pictures and the message.

## Scenes

A scene is a JSON file under `tmp/` naming the action and the prompt to show:

```json
{ "action": "claude", "args": { "attach": "" }, "answers": ["filter:waiting"], "type": "ah" }
```

- `action`: the action's name in the worktree's `rex/config/init.lua`.
- `answers`: the item `id` (or input text) to give each prompt before the one shown. Leave it out to show the first prompt.
- `type`: text typed into the shown prompt's field. The drawing filters items on it.
- `args`: arguments passed to the action.

Write one scene per screen you want reviewed.

## Pictures

Run the script from the worktree root, outside the sandbox (agent-browser launches Chrome and `rex do` needs the server socket):

```bash
.claude/skills/rex-preview/scripts/rex-preview draw tmp/<scene>.json
```

`draw` runs the action headlessly against this worktree's config, records the prompt it asks, and renders it as `tmp/<scene>.drawing.png`, styled like the palette under a banner saying it is a drawing. It works without `rex:try` and never touches the screen. It prints `{"kind":"drawing","path":...}`. `record` prints the recorded prompt as JSON instead, to check what a scene shows.

Get palette pictures only from `draw`. Running a prompting action through `rex do`, typing into the palette, or screenshotting a Rex window each puts a live prompt in front of the person, where a stray keystroke acts on their sessions.

## Isolated Server

To check what an action does without a picture, run it on a throwaway server that loads this worktree's config. It never reaches the person's server, sessions, or Rex app, and doesn't need `rex:try`:

```bash
.claude/skills/rex-preview/scripts/rex-preview server start
```

It prints `{"endpoint", "rex", "log"}`. Prefix every command with the printed `rex` value, which includes `--autostart=false` and `-S <endpoint>`. With those, a mistyped endpoint fails instead of reaching the real server:

```bash
rex --autostart=false -S unix:///…/tmp/rex-isolated/s.sock session new check -c "$PWD"
rex --autostart=false -S unix:///…/tmp/rex-isolated/s.sock do projects inspect=<name>
rex --autostart=false -S unix:///…/tmp/rex-isolated/s.sock capture -s check -b <block> --trim --unwrap
```

The server loads the worktree's config through a wrapper that hides the `rex:try` pointer, so a branch whose `init.lua` predates `REX_TRY_IGNORE` still loads its own config. Under the wrapper, a config's `debug.getinfo(1, "S").source` has no leading `@`, so build its directory with `source:match("^@?(.*)/")`, as `rex/config/init.lua` does, not `source:sub(2)`. `server start` refuses a config with errors. The server sets `REX_SERVER` to its own socket, so a `rex` command an action spawns (`rex split`, `terminal-browser open`) acts on the isolated server. A script that passes its own `-S` escapes that.

No app connects to it. An action that calls `rex.ui.pick` or `rex.ui.input` fails at once with `no answer: no_client`, so pass the arguments that skip its prompts. Run `rex-preview server stop` when done, which stops the server and removes `tmp/rex-isolated/`. Run both outside the sandbox.

## Pane Screenshots and Screencasts

`shoot` and `cast` picture what a block on the isolated server shows: `rex capture --format vt` replayed into xterm.js with the palette and font from `rex/settings.json`, at 2x. They show one block's terminal, not the Mac app's tabs, splits, or palette.

A cast script is a JSON file under `tmp/`:

```json
{
  "size": "90x16",
  "command": ["sh", "-c", "printf 'alpha\\nbeta\\ngamma\\n' | gum filter --placeholder 'Pick one'"],
  "steps": [
    { "until": "Pick one" },
    { "shot": "filter" },
    { "type": "a", "delay": 80 },
    { "key": "down" }, { "wait": 400 },
    { "shot": "filtered" },
    { "key": "enter" }
  ]
}
```

- `size`: columns x rows of the block. `cwd` is relative to the worktree, and `command` replaces the shell, and its block stays open after it exits. `flavor` opens a block of that flavor in place of a terminal, such as a Lua block a plugin in the worktree's config defines.
- Steps: `type` sends text a character at a time, `send` pastes it (`submit` presses Enter), `key` takes `rex send-key` names such as `enter`, `down`, or `ctrl+c`, `wait` sleeps in ms, `until` waits for a regex on the screen text, `shot` writes `<name>.png` beside the output, and `rex` runs a `rex` command on the isolated server, such as `["do", "<action>", "<key>=<value>"]` for an action in the worktree's `rex/config/init.lua`.
- `interval` (100 ms) is how often the screen is sampled. `hold` (1500 ms) is how long the last frame stays.

```bash
.claude/skills/rex-preview/scripts/rex-preview cast tmp/filter.cast.json
.claude/skills/rex-preview/scripts/rex-preview shoot -b <block> -o tmp/filter.png
```

`cast` starts the isolated server when none is running, and stops it after. On a server that was already running, it closes its `cast-<pid>` session instead. It prints `{"kind":"cast","mp4","gif","shots"}` and keeps the rendered frames in `tmp/<name>.frames/`, emptied at the start of each cast. `shoot` needs a running server, writes `tmp/block-<n>.png` under the worktree when `-o` is left out, and prints `{"kind":"pane","path"}`. Both need `agent-browser`, and `cast` needs `ffmpeg`. Run both outside the sandbox, since the server needs a pseudo-terminal.

Both render with the pinned `@xterm/xterm` packages, so run `bun install` in the worktree first. Bun auto-installs a missing package only in a checkout with no `node_modules`, so a checkout installed before these packages were pinned fails to load them.

Script the prototype with demo data. A screen holding real tokens or work data ends up in the pictures.

## Inbox Message

Load the `plannotator` skill before sending. Show each screen as a picture choice, with absolute paths, and say which pictures are drawings. Link a cast's GIF the same way, and its MP4 beside it:

```markdown
:::question
Which session picker should Attach Claude Session open with? (Pictures are drawings of the palette, not screenshots.)
- [ ] A · Grouped by state — ![Picker grouped by state](/abs/tmp/attach-grouped.drawing.png) waiting sessions first, finished ones hidden
- [ ] B · Flat list — ![Flat picker](/abs/tmp/attach-flat.drawing.png) every session, newest first
:::
```

For a change to an existing screen, use the Before/After form (`plannotator inbox --help before-after`):

```markdown
Where: Command palette → Attach Claude Session
Before: ![Current picker](/abs/tmp/attach-before.drawing.png)
After: ![Proposed picker](/abs/tmp/attach-after.drawing.png)
```

Draw the Before scene from main's config by passing `--worktree` a checkout of main.

End with the trial offer: "Reply *try it* to load this worktree's config into Rex. Reply *restore* to go back."

## Live Trial

- `mise run rex:try-status` prints `deployed` or the loaded worktree and since when.
- `mise run rex:try` loads this worktree's config. It checks the config first and refuses while another worktree's trial is loaded.
- `mise run rex:restore` goes back to the deployed config.

Load a trial only when the person asks for one, and only with your own worktree. Restore it when they say they're done or when the branch merges.

## Sub-Agents

A sub-agent doesn't send to the Inbox. It returns the absolute picture paths and the finished message text to its parent agent, which forwards the message unchanged.
