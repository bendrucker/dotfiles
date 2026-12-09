-- Switch to a project's Rex session, creating it for a declared project with
-- none running, and inspect a project as data or as a table in a pane. The
-- `projects` CLI beside this file does the work. Rex config loads it with:
--
--   dofile(config_dir .. "/projects/init.lua")

local DIR = debug.getinfo(1, "S").source:match("^@?(.*)/")
local CLI = DIR .. "/projects"

-- The server's PATH lacks Homebrew and bun. zsh reads ~/.zshenv, which sets them.
local function list(design, entries)
  local argv = { "/bin/zsh", "-c", 'exec "$@"', "projects", CLI, "list", "--rows", design }
  if entries then
    argv[#argv + 1] = "--entries"
    argv[#argv + 1] = entries
  end
  local r, err = rex.exec(argv, { timeout = 20 })
  if r == nil then
    error(err, 0)
  end
  if not r.ok then
    error(r.stderr ~= "" and r.stderr or ("projects exited " .. r.code), 0)
  end
  local rows, bad = rex.json.decode(r.stdout)
  if rows == nil then
    error("projects list: " .. bad, 0)
  end
  return rows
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

-- Goes through the client that ran the action, so it works from any app's
-- palette without a focused block.
rex.action{
  name = "projects_switch",
  title = "Switch Project",
  description = "Pick a project and go to its Rex session, starting one for a declared project with none running.",
  category = "Projects",
  keywords = "project session switch go open start sessions.toml",
  -- rows picks a row design, and entries names a JSON file of rows to preview.
  args = { rows = "string?", entries = "string?" },
  run = function(ctx, args)
    args = args or {}
    local rows = list(args.rows or "summary", args.entries)
    local by_id, items = {}, {}
    for _, row in ipairs(rows) do
      by_id[row.id] = row
      items[#items + 1] = { id = row.id, title = row.title, subtitle = row.subtitle, detail = row.detail, icon = row.icon }
    end
    local id, why, detail = rex.ui.pick{ title = "Switch Project", placeholder = "Filter projects", items = items }
    if id == nil then
      if why ~= "cancelled" then
        error("no answer: " .. tostring(why) .. (detail and (" " .. detail) or ""), 0)
      end
      return
    end
    local row = by_id[id]
    rex.client.queue("session.select", { session_id = row.session or create(row) })
  end,
}

-- Runs the CLI and decodes the JSON it prints.
local function query(args)
  local argv = { "/bin/zsh", "-c", 'exec "$@"', "projects", CLI }
  for _, arg in ipairs(args) do
    argv[#argv + 1] = arg
  end
  local r, err = rex.exec(argv, { timeout = 30 })
  if r == nil then
    error(err, 0)
  end
  if not r.ok then
    error(r.stderr ~= "" and r.stderr or ("projects " .. args[1] .. " exited " .. r.code), 0)
  end
  local value, bad = rex.json.decode(r.stdout)
  if value == nil then
    error("projects " .. args[1] .. ": " .. bad, 0)
  end
  return value
end

rex.action{
  name = "projects",
  title = "Projects as Data",
  description = "List projects, or with show=NAME one project's session, worktrees, PRs and MRs, sources, and agents, or with which=DIR the project a directory belongs to.",
  category = "Projects",
  keywords = "project show which inspect json sessions.toml agents worktrees requests",
  -- sections narrows show to a comma-separated list of session, worktrees, requests, sources, agents.
  args = { show = "string?", which = "string?", sections = "string?" },
  run = function(_, args)
    args = args or {}
    if args.show and args.which then
      error("pass show or which, not both", 0)
    end
    if args.show then
      return query({ "show", args.show, "--sections", args.sections or "session,worktrees,requests,sources,agents" })
    end
    if args.which then
      return query({ "which", args.which })
    end
    return query({ "index" })
  end,
}

-- Stays open in less until the person quits it, which closes the pane.
local function table_layout(name)
  return rex.layout.block{
    flavor = "com.superlogical.terminal.shell",
    label = "Project: " .. name,
    options = { command = { "/bin/zsh", "-c", '"$@" | less -R', "projects", CLI, "table", name } },
  }
end

-- Floats over the active window of the action's session. Rex reports no window
-- per client, and ctx.block_id can be stale from the iPad palette.
rex.action{
  name = "projects_inspect",
  title = "Inspect Project",
  description = "Pick a project and read its session, PRs and MRs, worktrees, sources, and agents as a table in a floating pane.",
  category = "Projects",
  keywords = "project inspect show table details agents worktrees requests pane float",
  args = { name = "string?" },
  run = function(_, args)
    args = args or {}
    local name = args.name
    if name == nil then
      local items = {}
      for _, row in ipairs(list("summary")) do
        items[#items + 1] = { id = row.label, title = row.title, subtitle = row.subtitle, detail = row.detail, icon = row.icon }
      end
      local id, why, detail = rex.ui.pick{ title = "Inspect Project", placeholder = "Filter projects", items = items }
      if id == nil then
        if why ~= "cancelled" then
          error("no answer: " .. tostring(why) .. (detail and (" " .. detail) or ""), 0)
        end
        return
      end
      name = id
    end
    local _, err = rex.session.new_layer{
      bounds = { 0.1, 0.08, 0.8, 0.84 },
      focus = true,
      layout = table_layout(name),
    }
    if err ~= nil then
      error(err, 0)
    end
  end,
}
