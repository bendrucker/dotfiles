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

local function go(ctx, task)
  cli.run(CLI, { "go", task }, opts(ctx))
end

local function claim(ctx, task, block)
  cli.run(CLI, { "claim", task, "--block", block or ctx.block_id or "" }, opts(ctx))
end

-- The verbs a picked task offers. Go needs an agent on the task, and Link
-- needs the focused pane.
local function verbs(ctx, item)
  local list = {}
  if item.agent then
    list[#list + 1] = { id = "go", title = "Go to Agent", subtitle = item.detail, icon = "terminal" }
  end
  list[#list + 1] = { id = "open", title = "Open in Browser", subtitle = item.subtitle, icon = "globe" }
  if ctx.block_id then
    list[#list + 1] = { id = "claim", title = "Link Focused Agent", subtitle = "Record that the focused pane's Claude session works on this task", icon = "link" }
  end
  return list
end

local function palette(ctx)
  local items = cli.json(CLI, { "items" }, opts(ctx))
  if #items == 0 then
    error("no tasks: add sources to ~/.config/rex/sessions.toml", 0)
  end
  local by_id, choices = {}, {}
  for _, item in ipairs(items) do
    by_id[item.id] = item
    choices[#choices + 1] = { id = item.id, title = item.title, subtitle = item.subtitle, detail = item.detail, icon = item.icon }
  end
  local id = cli.answered(rex.ui.pick{ title = "Work", placeholder = "Filter tasks", items = choices })
  if id == nil then return end
  local item = by_id[id]
  local verb = cli.answered(rex.ui.pick{ title = item.title, items = verbs(ctx, item) })
  if verb == "go" then return go(ctx, item.url) end
  if verb == "open" then return open(item.url) end
  if verb == "claim" then claim(ctx, item.url) end
end

rex.action{
  name = "work",
  title = "Work",
  description = "List your tasks from the sources in ~/.config/rex/sessions.toml as data, each with the Claude sessions working on it, where they show in Rex, and whether a ledger entry, the PR or MR branch, or the task key in the branch links them. go=TASK brings up the task's agent: its pane gets focus, and a background session opens in a tab. claim=TASK links the Claude session in block=BLOCK (default the focused block) to the task. open=TASK opens the task in the browser. TASK is a key like ENG-123, owner/repo#12, or group/api!7, or a URL. From the palette, it asks for a task, then what to do with it.",
  category = "Work",
  keywords = "work tasks linear gitlab github things issues merge requests pull requests agents claude go attach claim link open board",
  args = { go = "string?", claim = "string?", open = "string?", block = "string?" },
  run = function(ctx, args)
    args = args or {}
    local given = {}
    for _, key in ipairs({ "go", "claim", "open" }) do
      if args[key] ~= nil then given[#given + 1] = key end
    end
    if #given > 1 then
      error("pass one of go, claim, or open, not " .. table.concat(given, " and "), 0)
    end
    if args.go then return go(ctx, args.go) end
    if args.claim then return claim(ctx, args.claim, args.block) end
    if args.open then
      local url = cli.run(CLI, { "url", args.open }, opts(ctx)):gsub("%s+$", "")
      return open(url)
    end
    if ctx.origin == "palette" then return palette(ctx) end
    return cli.json(CLI, { "list" }, { timeout = 30 })
  end,
}
