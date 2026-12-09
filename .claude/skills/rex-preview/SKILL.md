---
name: rex-preview
description: Produce pictures of a Rex mod's palette prompts (rex.ui.pick and rex.ui.input) and the Plannotator Inbox message that offers them for review, plus a live trial of the worktree's config. Use when a change to rex/config adds or changes a picker, a prompt, or an action someone should see before it merges.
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

Get pictures only from `draw`. Running a prompting action through `rex do`, typing into the palette, or screenshotting a Rex window each puts a live prompt in front of the person, where a stray keystroke acts on their sessions.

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

## Inbox Message

Load the `plannotator` skill before sending. Show each screen as a picture choice, with absolute paths, and say which pictures are drawings:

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
