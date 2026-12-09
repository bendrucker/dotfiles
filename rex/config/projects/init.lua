-- Switch to a project's Rex session, creating it for a declared project with
-- none running. The `projects` CLI beside this file builds the rows. Rex
-- config loads it with:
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
