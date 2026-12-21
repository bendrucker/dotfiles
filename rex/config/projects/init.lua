-- Switch to a project's Rex session, creating it for a declared project with
-- none running, and inspect a project as data or as a table in a pane. The
-- `projects` CLI beside this file does the work. Rex config loads it with:
--
--   dofile(config_dir .. "/projects/init.lua")

local DIR = debug.getinfo(1, "S").source:match("^@?(.*)/")
local CLI = DIR .. "/projects"
local cli = dofile(DIR .. "/../lib/cli.lua")

local function list(entries)
  local args = { "list" }
  if entries then
    args[#args + 1] = "--entries"
    args[#args + 1] = entries
  end
  return cli.json(CLI, args, { timeout = 20 })
end

local function create(row)
  local created, err = rex.call("session.create", {
    label = row.label,
    initial_windows = {
      { layout = { block = { flavor = "com.superlogical.terminal.shell", options = { cwd = row.cwd } } } },
    },
  })
  if created == nil then
    error(err, 0)
  end
  return created.session_id
end

-- The picked row, or nil when the person cancelled.
local function pick(title, entries)
  local rows = list(entries)
  local by_id, items = {}, {}
  for _, row in ipairs(rows) do
    by_id[row.id] = row
    items[#items + 1] =
      { id = row.id, title = row.title, subtitle = row.subtitle, detail = row.detail, icon = row.icon }
  end
  local id = cli.answered(rex.ui.pick({ title = title, placeholder = "Filter projects", items = items }))
  return id and by_id[id]
end

local function named(name)
  for _, row in ipairs(list()) do
    if row.label == name then
      return row
    end
  end
  error("no project named " .. name, 0)
end

-- Goes through the client that ran the action, so it works from any app's
-- palette without a focused block.
local function switch(name, entries)
  local row = name and named(name) or pick("Switch Project", entries)
  if row == nil then
    return
  end
  rex.client.queue("session.select", { session_id = row.session or create(row) })
end

local function query(args)
  return cli.json(CLI, args, { timeout = 30 })
end

-- Stays open in less until the person quits it, which closes the pane.
local function table_layout(name)
  return rex.layout.block({
    flavor = "com.superlogical.terminal.shell",
    label = "Project: " .. name,
    options = { command = { "/bin/zsh", "-c", '"$@" | less -R', "projects", CLI, "table", name } },
  })
end

-- Floats over the active window of the action's session. Rex reports no window
-- per client, and ctx.block_id can be stale from the iPad palette.
local function inspect(name)
  if name == nil then
    local row = pick("Inspect Project")
    if row == nil then
      return
    end
    name = row.label
  end
  local _, err = rex.session.new_layer({
    bounds = { 0.1, 0.08, 0.8, 0.84 },
    focus = true,
    layout = table_layout(name),
  })
  if err ~= nil then
    error(err, 0)
  end
end

local verbs = {
  {
    id = "switch",
    title = "Switch Project",
    subtitle = "Go to a project's session, starting one if none is running",
    icon = "terminal",
  },
  {
    id = "inspect",
    title = "Inspect Project",
    subtitle = "Read a project's details as a table in a floating pane",
    icon = "document",
  },
}

local function blank(value)
  if value == "" then
    return nil
  end
  return value
end

rex.action({
  name = "projects",
  title = "Projects",
  description = "List projects as data, or with show=NAME one project's session, worktrees, PRs and MRs, sources, and agents, or with which=DIR the project a directory belongs to. switch=NAME goes to a project's Rex session, starting one for a declared project with none running. inspect=NAME reads a project as a table in a floating pane. An empty switch= or inspect= asks for the project. From the palette, it asks which.",
  category = "Projects",
  keywords = "project show which inspect json sessions.toml agents worktrees requests session switch go open start table details pane float",
  -- sections narrows show to a comma-separated list of session, worktrees, requests, sources, agents.
  -- entries names a JSON file of rows for the switch picker to preview.
  args = {
    show = "string?",
    which = "string?",
    sections = "string?",
    switch = "string?",
    inspect = "string?",
    entries = "string?",
  },
  run = function(ctx, args)
    args = args or {}
    local given = {}
    for _, key in ipairs({ "show", "which", "switch", "inspect" }) do
      if args[key] ~= nil then
        given[#given + 1] = key
      end
    end
    if #given > 1 then
      error("pass one of show, which, switch, or inspect, not " .. table.concat(given, " and "), 0)
    end
    if #given == 0 and ctx.origin == "palette" then
      local verb = cli.answered(rex.ui.pick({ title = "Projects", items = verbs }))
      if verb == nil then
        return
      end
      args[verb] = ""
    end
    if args.switch then
      return switch(blank(args.switch), args.entries)
    end
    if args.inspect then
      return inspect(blank(args.inspect))
    end
    if args.show then
      return query({ "show", args.show, "--sections", args.sections or "session,worktrees,requests,sources,agents" })
    end
    if args.which then
      return query({ "which", args.which })
    end
    return query({ "index" })
  end,
})
