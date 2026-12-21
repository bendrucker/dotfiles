-- Claude session actions: list the sessions as data, attach one, or open the
-- agent view. The `claude` CLI beside this file does the work. Rex config
-- loads it with:
--
--   dofile(config_dir .. "/claude/init.lua")

local TERMINAL = "com.superlogical.terminal"
local DIR = debug.getinfo(1, "S").source:match("^@?(.*)/")
local CLI = DIR .. "/claude"
local cli = dofile(DIR .. "/../lib/cli.lua")

-- The foreground program's cwd follows an agent into a worktree it switched
-- to, which the shell's last reported directory doesn't.
local function block_dir(block_id)
  local process = rex.block.call(TERMINAL, "process", { block_id = block_id })
  local foreground = process and process.foreground
  if foreground and foreground.cwd then
    return foreground.cwd
  end
  local reported = rex.block.call(TERMINAL, "pwd", { block_id = block_id })
  local pwd = reported and reported.pwd
  return pwd and (pwd:match("^file://[^/]*(/.*)$") or pwd)
end

-- Opens the agent view in a narrow floating pane on the right. Quitting it
-- closes the pane.
local function agents(ctx)
  -- New sessions dispatched from the view start in the focused pane's
  -- directory.
  local dir = ctx.block_id and block_dir(ctx.block_id)

  local _, err = rex.session.new_layer({
    bounds = { 0.73, 0.1, 0.25, 0.8 },
    focus = true,
    layout = rex.layout.block({
      flavor = "com.superlogical.terminal.shell",
      options = {
        cwd = dir,
        command = { "claude", "agents" },
      },
    }),
  })
  if err ~= nil then
    error(err, 0)
  end
end

local filters = {
  {
    id = "filter:waiting",
    title = "Only sessions needing input",
    icon = "person",
    keep = function(item)
      return item.group == "waiting"
    end,
  },
  {
    id = "filter:active",
    title = "Hide finished sessions",
    icon = "clock",
    keep = function(item)
      return item.group ~= "done"
    end,
  },
  {
    id = "filter:all",
    title = "Show all sessions",
    icon = "star",
    keep = function()
      return true
    end,
  },
}

local placements = {
  { id = "tab", title = "Tab", subtitle = "A new tab in the Rex session for its repo", icon = "plus" },
  { id = "pane", title = "Split", subtitle = "A pane to the right of the current pane", icon = "terminal" },
  { id = "float", title = "Float", subtitle = "A floating pane over the current tab", icon = "link" },
}

-- REX_CLIENT routes the script's focus and select calls to the app that ran the action.
local function opts(ctx)
  return { env = { REX_CLIENT = ctx.client_id }, timeout = 30 }
end

-- The picked session, or nil when the person cancelled. Picking a filter shows the list again through it.
local function pick_session(sessions)
  local filter = filters[3]
  while true do
    local items, by_id = {}, {}
    for _, session in ipairs(sessions) do
      if filter.keep(session) then
        items[#items + 1] = {
          id = session.id,
          title = session.title,
          subtitle = session.subtitle,
          detail = session.detail,
          icon = session.group == "waiting" and "person" or "terminal",
        }
        by_id[session.id] = session
      end
    end
    for _, other in ipairs(filters) do
      if other ~= filter then
        items[#items + 1] = { id = other.id, title = other.title, icon = other.icon }
      end
    end
    local id =
      cli.answered(rex.ui.pick({ title = "Attach Claude Session", placeholder = "Filter sessions", items = items }))
    if id == nil then
      return nil
    end
    if by_id[id] then
      return by_id[id]
    end
    for _, other in ipairs(filters) do
      if other.id == id then
        filter = other
      end
    end
  end
end

-- Attaches the session id names, or asks for one when id is nil. as picks
-- the placement, and is asked when nil and the session isn't shown.
local function attach(ctx, id, as)
  local session
  if id == nil then
    local sessions = cli.json(CLI, { "items" }, opts(ctx))
    if #sessions == 0 then
      error("no Claude sessions to attach", 0)
    end
    session = pick_session(sessions)
    if session == nil then
      return
    end
    id = session.id
  end
  -- A session a pane already shows gets that pane's focus, wherever it is.
  if as == nil and session and not session.shown then
    as = cli.answered(rex.ui.pick({ title = "Open " .. session.title .. " in", items = placements }))
    if as == nil then
      return
    end
  end
  local args = { "attach", id, "--beside", ctx.block_id or "" }
  if as then
    args[#args + 1] = "--as"
    args[#args + 1] = as
  end
  cli.run(CLI, args, opts(ctx))
end

local verbs = {
  {
    id = "attach",
    title = "Attach Claude Session",
    subtitle = "Go to a session's pane, or attach it in a tab, split, or float",
    icon = "person",
  },
  {
    id = "agents",
    title = "Claude Agents",
    subtitle = "Manage background sessions in a floating pane",
    icon = "terminal",
  },
}

rex.action({
  name = "claude",
  title = "Claude",
  description = "List the Claude sessions the attach picker offers as data, waiting ones first, with each one's status, directory, kind, and the Rex session, window, and block showing it. attach=ID goes to that session's pane, or attaches it where as=tab, pane, or float says. An empty attach= picks the session. open=agents manages background sessions in a narrow floating pane. From the palette, it asks which.",
  category = "Claude",
  keywords = "claude agents sessions list status json data background bg attach daemon float session pick",
  args = { attach = "string?", as = "string?", open = "string?" },
  run = function(ctx, args)
    args = args or {}
    if args.attach and args.open then
      error("pass attach or open, not both", 0)
    end
    local verb = args.open
    if args.attach then
      verb = "attach"
    end
    if verb == nil and ctx.origin == "palette" then
      verb = cli.answered(rex.ui.pick({ title = "Claude", items = verbs }))
      if verb == nil then
        return
      end
    end
    if verb == "attach" then
      return attach(ctx, args.attach ~= "" and args.attach or nil, args.as)
    end
    if verb == "agents" then
      return agents(ctx)
    end
    if verb ~= nil then
      error("open is agents", 0)
    end
    return cli.json(CLI, { "list" }, { timeout = 30 })
  end,
})
