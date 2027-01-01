# Rex

[Rex](https://www.superlogical.com/rex/docs) is a terminal multiplexer configured in Lua. `config/` links to `~/.config/rex`. Rex reads `init.lua` only on `rex config reload`, which the `rex:reload` task runs after a sync.

## App Settings

`settings.json` holds the Mac app settings shared across machines, keyed by the action name after `client.setting.`. Run `rex -C <client> actions` to list the names and the values each takes. The `rex:settings` task, which runs after every `rex:reload`, sets each one with `rex do client.setting.<name>`. The task passes each action an explicit value rather than letting it toggle, so a setting that already matches stays as it is.

The app accepts these actions only while it's running with Remote Control on, under Settings > General > Client Info. When the server or app is missing, or the app refuses, the task warns and exits 0. A theme name only resolves once the theme is imported on that Mac, and the app rejects it until then. The task skips that setting and keeps going.

Window geometry, the sidebar's state, and server settings stay in `defaults` on each machine.

## MCP Server

`mise.rex-mcp.toml` installs [rex-mcp](https://github.com/bendrucker/rex-mcp) and runs it as a LaunchAgent on any Mac with the Rex server installed. It serves MCP on `http://127.0.0.1:7298/mcp` with `-scopes read,write`, so clients can list and read blocks and send input to them. It listens on loopback only. Tailgate publishes it once the machine's untracked `tailgate.hujson` has an upstream for it and a policy entry that allows you, since an upstream with no allow rules denies everyone:

```jsonc
// in "upstreams"
{ "name": "rex", "transport": "http", "url": "http://127.0.0.1:7298/mcp" },
// in "policy"
{ "upstream": "rex", "allow": [ { "email": "you@example.com" } ] },
```

A new pin installs within minutes of its merge, and the agent restarts onto it in the same run. Logs go to `~/Library/Logs/rex-mcp.log`. rex-mcp is a private module, so the install fetches it through the gh credential helper.

## Keyboard Shortcuts

`config/keys.lua` holds key bindings that belong to no plugin. Hyper+\` (`` ctrl+alt+shift+cmd+` ``) toggles the quick terminal from any app. Rex ignores the file's binding when the app's Settings record a shortcut for the same key, so leave the quick terminal's Shortcut row empty.

## Trying a Worktree's Config

Run `mise run rex:try` from a worktree to load its `rex/config` into the running server, and `mise run rex:restore` to go back to the deployed config. Pass a worktree path to `rex:try` to load one other than the current one. `mise run rex:try-status` prints the loaded worktree and since when, and `rex:try` refuses while another worktree's trial is loaded.

The server fixes its config path when it starts, so `rex:try` leaves `~/.config/rex` alone. It writes the worktree's `init.lua` path to `~/.local/state/rex-try/config`, and the deployed `init.lua` loads that file instead of itself. Every reload, including the nightly one, keeps loading the worktree until `rex:restore` removes the pointer. A pointer to a removed worktree falls back to the deployed config.

## Writing a Plugin

A plugin is a folder under `config/` that `init.lua` loads with `dofile`. Rex doesn't have a plugin manager. The plugin's `init.lua` declares its actions, and a TypeScript CLI beside it builds and renders the data, with tests beside that. Actions run the CLI through `config/lib/cli.lua`.

```text
config/
├── init.lua            # the trial pointer, then one dofile per plugin
├── lib/cli.lua         # runs a CLI from Lua
└── widgets/
    ├── init.lua        # actions: widgets, widgets_open
    ├── widgets         # the CLI
    ├── compact.ts      # JSON for agents
    ├── table.ts        # text for people
    └── table.test.ts
```

Each plugin here has one action, named for the plugin, that takes the command as an argument. Run bare from the palette, it asks which command. Run bare from `rex do`, it returns the plugin's data. [`CLAUDE.md`](CLAUDE.md) holds the rules, and `config/projects/` is the reference plugin.

## Review Changes

`config/review/` is a Rex plugin, which `init.lua` loads with `dofile(config_dir .. "/review/init.lua")`. Both run CLIs through `config/lib/cli.lua`.

Run **Review** from the command palette with an agent's pane focused and pick **Review Changes**. It runs `plannotator-tui rex review`, which opens a split beside the agent's pane on the agent's repository. An agent can open one itself with `rex do review block="$REX_BLOCK" base=<ref>`, where every argument is optional. From the palette, it asks for the app, a base, and for Hunk a mode. `rex do` never prompts. With `base`, the diff runs from that ref to the working tree. `doc=<file>` runs `plannotator-tui rex open <file> --gate` instead, which adds Approve. plannotator-tui sends feedback to the agent itself, with `E` to send and `S` to send and close.

**Review Branch** (`scope=branch`) opens the same review from where the branch forked from `origin/HEAD`, and **Review Last Commit** (`scope=commit`) from `HEAD~1`. Both include uncommitted changes, and both take `app=hunk` too.

`app=hunk` opens [Hunk](../hunk/) through `config/review/review`, which couples it to the agent. Press `c` on a line to leave a note, then end the round with a key from either pane:

| Key | Action | The agent receives |
| --- | --- | --- |
| `cmd+s` | `review outcome=send` | `[review: changes]` with each new comment, its location and quoted code, and how to answer it |
| `shift+cmd+a` | `review outcome=approve` | `[review: approved]` |
| `shift+cmd+x` | `review outcome=dismiss` | `[review: dismissed]`, which it treats as a success |

Each message is submitted to the agent and explains itself, without a prompt or rule on the agent's side. Send focuses the agent. The agent fixes each comment and answers it by piping `{"reply": ..., "text": ...}` to `rex do review --args -`, which keeps the reply out of shell quoting. When its turn ends, focus returns to the review, with the agent's answers shown as `Claude` replies under each note. Hunk keeps notes only while its window is open. Approve and Dismiss close the review. Quitting Hunk or closing its pane approves once every note has a reply, and otherwise sends `[review: closed]` with what is still open.

Hunk loads `config/review/hunk-extension.ts`. In a live Hunk review (`mode=live`), saving a note signals `run` to deliver it at once, and `ctrl+g` holds notes until pressed again, when the backlog arrives in order. The status line shows whether notes are live or held, how many delivered notes are open or answered, and when Claude is working. `run` keeps that status in `<agent-block>.status.json` beside the events file.

Outside a Hunk review's two panes, Rex sends the keys to the program. A review records its panes in `~/.local/state/rex-review/blocks/`, which `init.lua` checks on each key press.

The action reads the agent's directory from its foreground process. That directory follows an agent that moved into another worktree.

### Reviewer Adapters

`config/review/review` runs the loop, and `config/review/hunk.ts` holds everything specific to Hunk, behind the `Reviewer` interface in `config/review/reviewer.ts`. Another reviewer needs one more adapter that starts it, reads its comments, and adds the agent's replies. `config/review/tuicr.ts` adapts [tuicr](../tuicr/), which `DEFAULT_REVIEWER` in `config/review/review` switches back to.

Replies go through a Rex action, which finds the review's window from its state, so the agent needs only the comment id. The server runs `rex.exec` outside the agent's sandbox, which tuicr needs to write its storage under `~/Library/Application Support/tuicr`.

## Browser

Run **Open Browser** (`rex do browser`) from the command palette to open [terminal-browser](https://terminal-browser.com) in a split to the right of the focused pane. When a browser is already open beside that pane, it opens a tab there instead. `terminal-browser:install` installs it and upgrades it on every install, which restarts any browser that is open. The action lives in the `config/browser/` plugin.

## Plannotator Inbox

`config/plannotator/` shows the Plannotator Inbox in Rex. The `pane` script runs it in terminal-browser, and the `plannotator` CLI beside it does the rest.

Run **Plannotator Inbox** from the command palette and pick **Plannotator Inbox** (`open=pane`) to open the Inbox in a pane to the right of the focused pane, at 40% of its width, without moving focus. When a pane labeled Plannotator Inbox is already open in the session, the action focuses it instead. **Plannotator Inbox in New Tab** (`open=tab`) opens it in a new tab instead. An agent opens one beside its own pane with `rex do plannotator open=pane block="$REX_BLOCK"`. The pane zooms the page out to a normal text size with terminal-browser's own zoom, because terminal-browser renders the Inbox's text about twice its usual size. Links off the Inbox open in a browser on the device of the pane's Rex owner.

**Toggle Plannotator Inbox** (`open=float`) shows the Inbox in a floating pane over the active tab, and hides it again on the next run. A hidden Inbox keeps running, minimized or detached. Showing it again skips the browser's startup. Run from another tab, it brings the Inbox there.

**Open Plannotator Inbox** (`open=browser`) opens the Inbox with the link opener of the app that ran it, through `client.url.open`. Apps get the Inbox's localhost address. On the Mac that runs the server it opens in the default browser. An app on another device forwards the port to this Mac: the iPad shows it in Rex's in-app browser, and another Mac in its browser. **Open Plannotator Inbox over Tailnet** (`open=browser via=tailnet`) gives a remote app the Inbox's `tailnet_url` instead, which the iPad opens in Safari.

`rex do plannotator` reports the Inbox's state, `url`, and `tailnet_url` as JSON. With `-s <session>`, it also reports the pane showing the Inbox.

## Background Agents

Run **Claude** from the command palette and pick **Claude Agents** (`open=agents`) to open `claude agents` in a floating pane along the right edge of the tab, a quarter of its width. It starts in the focused pane's directory, so sessions you dispatch from it start there too. Quitting the agent view closes the pane.

Attaching from the agent view opens the session inside that narrow pane. To work in a session, pick **Attach Claude Session** (`attach=`) instead. It opens a picker in the command palette listing background sessions and the interactive ones Rex panes show, with sessions waiting on you first. Typing filters the list. The items after the sessions narrow it to sessions that need input, hide finished ones, or show them all again.

Picking a session focuses the pane already showing it. Otherwise a second picker chooses where `claude attach` runs:

| Choice | Opens |
| --- | --- |
| Tab | A new tab in the Rex session labeled for the session's repo, or one with a pane in that repo |
| Split | A pane split to the right of the pane you ran the action from |
| Float | A floating pane over that tab |

`rex do claude` prints the sessions the picker offers as JSON, with each one's status, directory, and the Rex pane showing it. `rex do claude attach=<id> [as=tab|pane|float]` attaches one without the pickers. `config/claude/claude table` prints them as a table, waiting ones first. `config/claude/claude attach <id|name>` attaches from a shell, with `--as tab|pane|float` in place of the second picker. `--no-focus` leaves focus where it is and marks the session's tab or pane unread, so a background session that needs you shows in Activity without pulling you to it.

### Known Rex Bugs

- Focus set after a `rex.ui.pick` snaps back when the picker closes ([Discord](https://discord.com/channels/1546797889009881158/1573463677779181669)), so picking a session a pane already shows can leave focus where it was. A new tab keeps focus.
- A floating pane opened right after a `rex.ui` prompt may not get focus ([Discord](https://discord.com/channels/1546797889009881158/1572841696285298688)).
- The Mac app can ignore a new or changed Lua action after `rex config reload` until it is relaunched.

## Blocked Terminals

An agent that leaves a terminal waiting on you, such as at a sign-in, marks it as blocked so that Rex shows which tab needs you and why:

```sh
rex do blocked block=<id> kind=auth msg='Press Enter, then sign in to Docker'
```

`kind` is `permission`, `question`, or `auth`. The mark leaves typed text alone and goes away at the terminal's next shell prompt. The action prints a [program status](https://www.superlogical.com/rex/docs/build/program-status) report on the terminal's tty, because Rex has no command that sets one.

## Projects

A Rex session is a project: an area of work that spans several repositories and has feeds of candidate work. The `[[session]]` tables in `~/.config/rex/sessions.toml` describe each project. The file is machine-local and untracked, so employer projects stay out of this repository. The projects plugin reads it. `$REX_SESSIONS` names another file in its place, for a preview on fixture projects.

### Records

```toml
[[session]]
name = "Config"                          # the Rex session label
path = "~/.dotfiles"                     # optional
description = "Machine setup"            # optional
order = 1                                # optional, the session's position in Rex
repos = ["acme/api", "group/sub/lint", "~/src/acme/infra"]

[[session.source]]
provider = "linear"
type = "project"
id = "platform-1a2b"
workspace = "acme"                       # optional, the linear CLI workspace
name = "Platform"                        # optional label for the source's items
```

`name`, `path`, `description`, and `order` keep the meaning the dispatch plugin's reader gives them.

`repos` lists where the project's work happens. An entry is an `owner/name` slug or a path starting with `~`, `.`, or `/`. A slug with more than two segments is a GitLab subgroup, and its checkout is `$PROJECTS/<slug>` when that exists. Prefix a slug with its host, as in `gitlab.com/group/api` or `git.example.com/group/api`, to name a two-segment GitLab project or a self-hosted one. Any host but `github.com` is GitLab. A path takes its slug and forge from its `origin` remote. A project can leave `repos` empty.

`[[session.source]]` tables point at containers of candidate work. `provider` names the plugin that lists the source, and the plugin reads the rest of the table. The bundled plugins take a `type` and, except for `mine`, an `id` naming the container:

| `provider` | `type` | `id` | Items |
| --- | --- | --- | --- |
| `linear` | `project` | Project ID or slug | Open issues in the project |
| `linear` | `issue` | Issue key, like `ENG-123` | The issue and its open sub-issues |
| `linear` | `team` | Team key | The team's open issues |
| `linear` | `view` | Custom view ID | The view's open issues |
| `github` | `repo` | `owner/name` | Open issues and pull requests |
| `github` | `search` | A search query, passed as written | Matching issues and pull requests |
| `gitlab` | `project` | Project path | Open merge requests and issues |
| `gitlab` | `group` | Group path | Open merge requests and issues |
| `linear` | `mine` | None | Your assigned issues that are started or unstarted |
| `linear` | `created` | None | Open issues you created |
| `linear` | `projects` | None | Open projects you lead or belong to, each as one item |
| `gitlab` | `mine` | None, with an optional `hostname` | Open merge requests you authored or review |
| `things` | `list` | `inbox`, `today`, `tomorrow`, `upcoming`, `anytime`, `someday`, or `deadlines` | The list's to-dos, through `thingscli mcp` (Things 3.26 or later) |
| `things` | `project`, `area` | The project's or area's Things ID | Its to-dos |
| `things` | `tag` | A tag title, like `Claude Code` | Open to-dos with the tag, also through their project or area |

The plugin skips an invalid record, names it in the output's `errors`, and keeps the valid records.

### Source Plugins

A source with `provider = "<name>"` runs `rex-source-<name>`, looked up in `config/sources/` first and then on `$PATH`. It reads one JSON request on stdin and prints one JSON response on stdout:

```json
{ "source": { "provider": "things", "type": "list", "id": "today" }, "timeoutMs": 8000 }
```

```json
{ "items": [{ "kind": "task", "id": "T-1", "title": "Water plants", "url": "things:///show?id=T-1" }] }
```

`source` is the whole `[[session.source]]` table, including any keys the plugin defines. An item's `kind` is `issue`, `pr`, `mr`, or `task`, and it may add `ref`, the short key a list shows in place of an opaque `id` (empty for none), `state`, `assignee`, and, for a PR or MR, `repo` (the origin slug) and `branch` (the head branch), which the Work board links agents by. To fail, exit non-zero with the reason on the first line of stderr. The caller kills a plugin still running after `timeoutMs`, and reports a failure, a timeout, or output that breaks the contract as an error on that source alone.

A plugin can be any executable, such as a shell script around a CLI. One written in TypeScript calls `runSource` from `#rex-project/source-plugin` with a zod schema for its table, as `config/sources/rex-source-github` does.

### Plugin

`config/projects/` is a Rex plugin: `init.lua` defines its actions, and they call the `projects` CLI beside it. The server runs the CLI outside any agent sandbox, which agent counts need to include sessions in Rex tabs. `rex do <path to init.lua> --action ...` runs it in the caller's process instead, so run that check unsandboxed to see every agent.

```sh
rex do projects
rex do projects show=<name> [sections=session,worktrees,requests,sources,agents]
rex do projects which=<dir>
rex do projects inspect=<name>
rex do projects switch=<name>
```

`projects` is read-only and returns compact JSON: empty and null fields are dropped, paths start with `~`, repos are slugs, and partial failures go into one flat `errors` list of `"section: target: message"` strings. Each external call times out after 8 seconds and becomes one of those errors. Lua re-encodes the value, so keys come back sorted.

- With no key, it returns `{ "projects": [{ "name", "description", "path", "repos", "tabs": [label] }] }`, `tabs` listing a live session's tab labels in Rex's order.
- `show=<name>` returns the project's fields plus each section asked for, fetched in parallel:

| Section | Value |
| --- | --- |
| `session` | `{ "id", "tabs": [{ "label", "agents": [{ "name", "status" }] }] }` for the live Rex session labeled with the project's name, tabs in Rex's order |
| `worktrees` | `[{ "branch", "path", "main" }]` from `wt list` |
| `requests` | `[{ "title", "url", "branch", "author", "draft" }]`, the repos' open PRs and MRs |
| `sources` | `[{ "source", "kind", "id", "title", "url", "state", "assignee" }]` |
| `agents` | `[{ "id", "name", "cwd", "status", "session" }]`, the project's agents no tab of its own session shows, `session` naming another Rex session's tab or `background` |

- `which=<dir>` returns `{ "dir", "match", "project" }`, where `match` is `repo`, `path`, or `none`. It picks the first project with a repo holding the directory, by checkout path or origin slug, which covers worktrees and other clones. Failing that, it picks the project with the deepest `path` containing the directory.

A Claude session belongs to the project when a pane in the project's Rex session shows it, or when `which` resolves its directory to the project.

### Switch Project

**Switch Project** (`switch=`) lists every live Rex session and every declared project. Picking a live one goes to its session. Picking a declared project with no session creates one labeled with its name, with a first tab in its `path` or its first repo's checkout, then goes to it. The action switches the app that ran it and never reads the focused pane, which the iPad palette can report stale.

### Inspect Project

**Inspect Project** (`inspect=`) picks a project from the same list and opens its sections as aligned tables in a floating pane over the active window of the action's session. The pane pages through `less` and closes when you quit it.

## Work

`config/work/` lists your tasks from every project's `[[session.source]]` and ties each one to the Claude sessions working on it. A `mine` source, or a GitHub search such as `is:open author:@me`, gives the tasks that are yours. Every source is read live on the machine. Nothing caches task titles.

Run **Work** from the command palette to pick a task, with tasks whose agent waits on you first. Then pick **Go to Agent**, **New Agent**, **New Background Agent**, **Open in Browser**, or **Link Focused Agent**. Go focuses the pane showing the agent, wherever it is, and attaches a background session in a tab of its repo's Rex session.

**Open Work Board** (`board=float`) shows the same tasks in a floating pane along the right edge, refreshed every 30 seconds, and **Open Work Board in Split** (`board=pane`) beside the focused pane. Any other `board=` value is an error. `enter` goes to the selected task's agent, `n` starts a new agent on it beside the board, `b` starts one in the background, `o` opens the task on the device that owns the pane, `/` filters, `?` lists the keys, and `q` closes it. Each key is a link to its task.

The board is a Rex block, `bendrucker.work.board`, which needs Rex 1.1. `config/work/board/init.lua` draws it and handles its keys, and runs `work rows` for its data without holding up its keys. Its `refresh` method reads every source again, and `tasks` returns the rows it shows:

```sh
rex block call -b <block> tasks '{}'
```

A `view` key on a `[[session.source]]` table puts its tasks under a tab of that name. The board opens on All, the union of every source with each task once, and `⇥`, `⇧⇥`, or `1` to `9` switch tabs. Tabs only filter what one refresh loaded, so switching is instant and costs no calls. Sources in different projects can share a view, and `view` can be a list, so a source can sit under its own tab and a broader one, such as a Work tab of employer sources declared only in that machine's `sessions.toml`:

```toml
[[session.source]]
provider = "github"
type = "search"
id = "is:open is:pr review-requested:@me"
view = "Reviews"

[[session.source]]
provider = "github"
type = "search"
id = "is:open author:@me"
view = "Mine"

[[session.source]]
provider = "things"
type = "tag"
id = "Claude Code"
view = "Things"

[[session.source]]
provider = "linear"
type = "mine"
view = ["Work", "Assigned"]
```

Each row starts with its source's icon. In a Nerd Font, set as `terminal.typography.font` in `rex/settings.json`, that is the provider's glyph, and otherwise a two-letter code such as `GH`. `REX_WORK_ICONS=nerd|plain` overrides the guess, and an `icon` key on a `[[session.source]]` table overrides both for that source. A Things to-do shows its area in the key column, which tells work from personal to-dos apart.

A task and a Claude session are linked by, in order:

| Link | When |
| --- | --- |
| `ledger` | A claim in the ledger file, written by **Link Focused Agent** or `rex do work claim=<task>`, maps `claude:<session id>` to the task URL. Otherwise a `dispatch-agent --task-url` row does, keyed by the session or background id |
| `branch` | The session's checkout is on the head branch of the task's PR or MR, in the same repo |
| `key` | The session's branch names the Linear key, as in `ben/eng-123-fix` |

The ledger is `$REX_WORK_LEDGER`, or `~/.local/state/rex-work/links.json` when that is unset. It stores only task URLs and session ids, and drops sessions `claude agents` no longer lists on each claim. The board reads dispatch rows from `$XDG_STATE_HOME/dispatch-agent/dispatches.jsonl` and never writes them.

```sh
rex do work                                     # tasks with their agents, as JSON
rex do work go=ENG-123                          # bring up the task's agent
rex do work new=ENG-123 block="$REX_BLOCK"      # start an agent on it beside that pane
rex do work background=owner/repo#12            # start a background agent on it
rex do work claim=ENG-123 block="$REX_BLOCK"    # link the agent in that pane
rex do work open=group/api!7                    # open the task in the browser
rex do work board=float                         # the interactive board
```

A task is named by its key (`ENG-123`, `owner/repo#12`, `group/api!7`) or its URL. An empty value, like `go=`, asks for the task, and `go=` offers only tasks with an agent.

### New Agent

**New Agent** (`new=`) starts an interactive `claude` on the task in a split to the right of the focused pane, or of the board when you press `n` there. **New Background Agent** (`background=`, `b` on the board) dispatches `claude --bg` instead, as `claude-launch` does, and the board shows it as `background` until you go to it. Either way the agent starts in a worktree for the task:

| Task | Repository | Worktree |
| --- | --- | --- |
| PR or MR | its own repo | the one on its head branch, else `wt switch <url>` checks the branch out |
| Issue with a repo (GitHub, GitLab) | its own repo | the one on the task's branch, else `wt switch --create` |
| Issue or to-do without one (Linear, Things) | `repo=`, else the project's first repo with a checkout | the one on the task's branch, else `wt switch --create` |

A task's own repo is the project's checkout of it, then `$PROJECTS/<slug>`, then a fresh `clone-repo`. A project with no `repos` starts the agent in its `path`, in a worktree when the path is a git checkout. From the palette, a task with a choice of checkouts asks which one first. The board takes the first with a checkout.

The branch for an issue or to-do is its key and the first words of its title, such as `eng-123-refactor-auth`. A to-do has no key, so its branch ends with a piece of its id instead. A branch left from a removed worktree is checked out again. A Linear key in the branch is also what links the agent to the task by `key`, so the link holds even without the ledger. The agent's first prompt names the task's key, title, and URL, and its Claude session is named like the branch.

New Agent records the link in the ledger under the Claude session id it starts the agent with (`claude --session-id`), and New Background Agent under the id `claude --bg` prints, so the board shows the agent on its task at the next refresh.

A new link to a pane labels it with the task's key and title, like `ENG-123 Refactor auth`, so Rex shows which task a pane works on. New Agent sets the label when it opens the split, and **Link Focused Agent** (`claim=`) renames the pane it links. A rename that fails leaves the link in place, and `work claim` prints a warning. From a floating board, `n` opens the agent in a new tab of the board's session, named for the task, since a split would squeeze it into the float.

## Agent Resume

After a server restart, Rex resumes each pane that was running Claude Code in the same conversation, through the [Program Resume Protocol](https://www.superlogical.com/rex/docs/features/session-restore). The `SessionStart` hook that `rex skill setup` installs reports each session, and Rex's built-in `claude` rule trusts the command. `rex config check` lists the rules in force.

## Failures

A failed action is logged by the server as `control invoke failed`:

```sh
rex server logs --state-dir "$HOME/Library/Application Support/rex" | grep 'control invoke failed'
```

A failed review key logs its error to the server log as a warning. When the reviewer itself exits with an error, the agent receives `[review: failed]`.
