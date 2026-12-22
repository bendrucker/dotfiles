-- Your tasks from every project's sources, each tied to the Claude sessions
-- working on it. Each action runs the `work` CLI beside this file. Rex config
-- loads it with:
--
--   dofile(config_dir .. "/work/init.lua")

local DIR = debug.getinfo(1, "S").source:match("^@?(.*)/")
local CLI = DIR .. "/work"
local cli = dofile(DIR .. "/../lib/cli.lua")

-- REX_CLIENT routes the attach script's focus and select calls to the app that ran the action.
local function opts(ctx)
  return { env = { REX_CLIENT = ctx.client_id }, timeout = 30 }
end

local function open(url)
  rex.client.queue("client.url.open", { url = url })
end

-- With agent, from a task the picker listed, go skips reading every source again.
local function go(ctx, task, agent)
  local argv = { "go", task }
  if agent then
    argv[#argv + 1] = "--agent"
    argv[#argv + 1] = agent
  end
  cli.run(CLI, argv, opts(ctx))
end

local function claim(ctx, task, block)
  cli.run(CLI, { "claim", task, "--block", block or ctx.block_id or "" }, opts(ctx))
end

-- Loading the tasks, a clone, and a worktree's setup hooks run in turn, each bounded at 90s by the CLI.
local START_TIMEOUT = 300

-- An interactive agent opens beside the block, and a background one needs none.
local function start(ctx, task, background, repo, block)
  local argv = { "new", task }
  if background then
    argv[#argv + 1] = "--background"
  else
    argv[#argv + 1] = "--block"
    argv[#argv + 1] = block or ctx.block_id or ""
  end
  if repo ~= nil and repo ~= "" then
    argv[#argv + 1] = "--repo"
    argv[#argv + 1] = repo
  end
  local o = opts(ctx)
  o.timeout = START_TIMEOUT
  cli.run(CLI, argv, o)
end

-- The repo a new agent starts in, asked for only when a task without its own has a choice. nil when cancelled.
local function pick_repo(item)
  if item.repos == nil or #item.repos < 2 then
    return ""
  end
  local choices = {}
  for _, ref in ipairs(item.repos) do
    choices[#choices + 1] = { id = ref, title = ref, icon = "code" }
  end
  return cli.answered(rex.ui.pick({ title = "Repo for " .. item.title, items = choices }))
end

-- The verbs a picked task offers. Go needs an agent Rex can bring up, and New
-- Agent and Link need the focused pane.
local function verbs(ctx, item)
  local list = {}
  if item.agent then
    list[#list + 1] = { id = "go", title = "Go to Agent", subtitle = item.detail, icon = "terminal" }
  end
  if ctx.block_id then
    list[#list + 1] = {
      id = "new",
      title = "New Agent",
      subtitle = "Start Claude on this task in a worktree, beside the focused pane",
      icon = "plus",
    }
  end
  list[#list + 1] = {
    id = "background",
    title = "New Background Agent",
    subtitle = "Start Claude on this task in a worktree, in the background",
    icon = "clock",
  }
  list[#list + 1] = { id = "open", title = "Open in Browser", subtitle = item.subtitle, icon = "globe" }
  if ctx.block_id then
    list[#list + 1] = {
      id = "claim",
      title = "Link Focused Agent",
      subtitle = "Record that the focused pane's Claude session works on this task",
      icon = "link",
    }
  end
  return list
end

-- The board block lives in work/board/init.lua, which Rex runs as a plugin
-- process. That process names its own file relative to the config root, so it
-- learns where the CLI is from the environment.
if rex.plugin then
  rex.plugin({ name = "work", module = "work.board", env = { REX_WORK_DIR = DIR } })
end

local function board_layout()
  return rex.layout.block({ flavor = "bendrucker.work.board", label = "Work" })
end

-- A float along the right edge of the action's session, or a split beside the focused pane.
local function show_board(ctx, where)
  if where == "pane" then
    if ctx.block_id == nil then
      error("no focused pane to split", 0)
    end
    local _, err = rex.session.new_split({
      session_id = ctx.session_id,
      anchor_id = ctx.block_id,
      direction = "horizontal",
      side = "after",
      focus = true,
      layout = board_layout(),
    })
    if err ~= nil then
      error(err, 0)
    end
    return
  end
  if where ~= "float" then
    error("board is float or pane, not " .. tostring(where), 0)
  end
  local _, err = rex.session.new_layer({ bounds = { 0.56, 0.06, 0.42, 0.88 }, focus = true, layout = board_layout() })
  if err ~= nil then
    error(err, 0)
  end
end

-- The picked task's item, or nil when the person cancelled. linked keeps only
-- tasks with an agent to go to. extras go after the tasks, and picking one
-- returns its id.
local function pick_task(ctx, linked, extras)
  local items = cli.json(CLI, { "items" }, opts(ctx))
  local by_id, choices = {}, {}
  for _, item in ipairs(items) do
    if item.agent or not linked then
      by_id[item.id] = item
      choices[#choices + 1] =
        { id = item.id, title = item.title, subtitle = item.subtitle, detail = item.detail, icon = item.icon }
    end
  end
  if #choices == 0 and extras == nil then
    error(linked and "no task has an agent in Rex" or "no tasks: add sources to ~/.config/rex/sessions.toml", 0)
  end
  for _, extra in ipairs(extras or {}) do
    choices[#choices + 1] = extra
  end
  local id = cli.answered(rex.ui.pick({ title = "Work", placeholder = "Filter tasks", items = choices }))
  return id and (by_id[id] or id)
end

local boards = {
  {
    id = "board:float",
    title = "Open Work Board",
    subtitle = "Tasks and their agents in a floating pane along the right edge",
    icon = "star",
  },
  {
    id = "board:pane",
    title = "Open Work Board in Split",
    subtitle = "Tasks and their agents beside the focused pane",
    icon = "terminal",
  },
}

local function palette(ctx)
  local item = pick_task(ctx, false, boards)
  if item == nil then
    return
  end
  if type(item) == "string" then
    return show_board(ctx, item:match("^board:(.*)$"))
  end
  local verb = cli.answered(rex.ui.pick({ title = item.title, items = verbs(ctx, item) }))
  if verb == "go" then
    return go(ctx, item.url, item.agent)
  end
  if verb == "new" or verb == "background" then
    local repo = pick_repo(item)
    if repo == nil then
      return
    end
    return start(ctx, item.url, verb == "background", repo)
  end
  if verb == "open" then
    return open(item.url)
  end
  if verb == "claim" then
    claim(ctx, item.url)
  end
end

-- The task an argument names, asking for one when it's empty. A picked task
-- also gives its URL and the agent Go brings up.
local function named(ctx, value, linked)
  if value ~= "" then
    return value
  end
  local item = pick_task(ctx, linked)
  if item == nil then
    return nil
  end
  return item.url, item.agent, item
end

rex.action({
  name = "work",
  title = "Work",
  description = "List your tasks from the sources in ~/.config/rex/sessions.toml as data, each with the Claude sessions working on it, where they show in Rex, and whether a ledger entry, the PR or MR branch, or the task key in the branch links them. go=TASK brings up the task's agent: its pane gets focus, and a background session opens in a tab. new=TASK starts an interactive Claude on the task in its worktree, in a split beside block=BLOCK (default the focused block), and background=TASK starts one with claude --bg; repo=REPO picks the project repo for a task without its own, and either prints the task, the agent's id, and its directory. claim=TASK links the Claude session in block=BLOCK (default the focused block) to the task and labels that pane with it. open=TASK opens the task in the browser. board=float opens the interactive Work board along the right edge of the tab, and board=pane in a split beside the focused pane. TASK is a key like ENG-123, owner/repo#12, or group/api!7, or a URL, and an empty one asks for the task. From the palette, it asks for a task, then what to do with it.",
  category = "Work",
  keywords = "work tasks linear gitlab github things issues merge requests pull requests agents claude go attach new start background worktree claim link open board",
  args = {
    go = "string?",
    new = "string?",
    background = "string?",
    claim = "string?",
    open = "string?",
    block = "string?",
    repo = "string?",
    board = "string?",
  },
  run = function(ctx, args)
    args = args or {}
    local given = {}
    for _, key in ipairs({ "go", "new", "background", "claim", "open", "board" }) do
      if args[key] ~= nil then
        given[#given + 1] = key
      end
    end
    if #given > 1 then
      error("pass one of go, new, background, claim, open, or board, not " .. table.concat(given, " and "), 0)
    end
    local verb = given[1]
    if verb ~= nil and verb ~= "board" then
      local task, agent, item = named(ctx, args[verb], verb == "go")
      if task == nil then
        return
      end
      if verb == "go" then
        return go(ctx, task, agent)
      end
      if verb == "new" or verb == "background" then
        local repo = args.repo
        if repo == nil and item ~= nil then
          repo = pick_repo(item)
          if repo == nil then
            return
          end
        end
        return start(ctx, task, verb == "background", repo, args.block)
      end
      if verb == "claim" then
        return claim(ctx, task, args.block)
      end
      if task:match("^https?://") then
        return open(task)
      end
      local url = cli.run(CLI, { "url", task }, opts(ctx)):gsub("%s+$", "")
      return open(url)
    end
    if args.board ~= nil then
      return show_board(ctx, args.board)
    end
    if ctx.origin == "palette" then
      return palette(ctx)
    end
    return cli.json(CLI, { "list" }, { timeout = 30 })
  end,
})
