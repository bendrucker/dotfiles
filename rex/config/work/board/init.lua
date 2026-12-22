-- The Work board as a Rex block. The `work rows` CLI reads tasks and agents,
-- and this block draws them as a table and acts on keys. `work/init.lua`
-- declares it with:
--
--   rex.plugin{ name = "work", module = "work.board" }

local DIR = os.getenv("REX_WORK_DIR")
local CLI = DIR .. "/work"
local cli = dofile(DIR .. "/../lib/cli.lua")

local REFRESH_SECONDS = 30
-- A start loads the tasks, may clone, and runs a worktree's setup hooks, each bounded at 90s by the CLI.
local START_SECONDS = 300
local POLL_SECONDS = 0.2

local text = rex.text
local style = rex.tui.style
local dim = style({ dim = true })
local bold = style({ bold = true })
local shown_tab = style({ reverse = true })
local chosen = style({ bg = "bright_black" })
local red = style({ fg = "red" })

local STATUS = {
  waiting = { glyph = "●", style = style({ fg = "yellow" }) },
  working = { glyph = "◐", style = style({ fg = "blue" }) },
  failed = { glyph = "✕", style = red },
  idle = { glyph = "○", style = style({ fg = "white" }) },
  done = { glyph = "✓", style = style({ fg = "green" }) },
  none = { glyph = "·", style = dim },
}

local HELP = {
  { "enter", "go to the task's agent" },
  { "n", "new agent on the task, beside the board" },
  { "b", "new background agent on the task" },
  { "o", "open the task in the browser" },
  { "j k ↑ ↓", "move" },
  { "⇥ ⇧⇥ 1-9", "next, previous, or nth view" },
  { "/", "filter, esc to clear" },
  { "r", "refresh now" },
  { "?", "show or hide keys" },
  { "q", "close the board" },
}

-- Each block's finished loads and command results, keyed by block id. A
-- plugin timer runs the CLI so the block keeps taking keys meanwhile, and the
-- block's own poller picks the result up.
local arrived = {}

local function post(id, field, value)
  arrived[id] = arrived[id] or {}
  arrived[id][field] = value
end

local function failure(r, err, what)
  if r == nil then
    return err
  end
  if r.ok then
    return nil
  end
  local first = (r.stderr or ""):match("[^\n]+")
  return first or (what .. " exited " .. tostring(r.code))
end

-- The board's rows from `work rows`, run where the block runs.
local function fetch(id)
  rex.after(0, function()
    local r, err = rex.exec(cli.argv(CLI, { "rows" }), { timeout = 30 })
    local problem = failure(r, err, "work rows")
    if problem then
      return post(id, "loaded", { errors = { problem } })
    end
    local data, bad = rex.json.decode(r.stdout)
    post(id, "loaded", data or { errors = { "work rows: " .. tostring(bad) } })
  end)
end

-- Runs a work command for a key and posts a status: the command's first
-- stderr line when it fails, or what done(stdout) says when it succeeds. The
-- app that owns the block gets the focus or the link.
local function act(id, args, timeout, done)
  rex.after(0, function()
    local size = rex.block(id):size({})
    local owner = size and size.owner or ""
    local argv = {}
    for _, arg in ipairs(args) do
      argv[#argv + 1] = arg
    end
    if args[1] == "open" then
      argv[#argv + 1] = "--client"
      argv[#argv + 1] = owner
    end
    local r, err = rex.exec(cli.argv(CLI, argv), { env = { REX_CLIENT = owner }, timeout = timeout })
    local problem = failure(r, err, "work " .. args[1])
    if problem then
      return post(id, "status", { text = problem, failed = true })
    end
    post(id, "status", done and { text = done(r.stdout) } or false)
  end)
end

local function cut(s, width)
  if width <= 0 then
    return ""
  end
  if text.width(s) <= width then
    return s
  end
  return text.truncate(s, width - 1) .. "…"
end

-- What a start reports: the worktree the agent runs in, under ~.
local function started(background)
  return function(stdout)
    local data = rex.json.decode(stdout) or {}
    local home = os.getenv("HOME") or ""
    local dir = data.dir or "its worktree"
    if home ~= "" and dir:sub(1, #home) == home then
      dir = "~" .. dir:sub(#home + 1)
    end
    return "started " .. (background and "a background agent" or "an agent") .. " in " .. dir
  end
end

-- A key like owner/name#12 cut to `width` cells. The number stays whole, and
-- the owner gives way before the name.
local function fit_key(key, width)
  if text.width(key) <= width then
    return key
  end
  local owner, rest = key:match("^(.+/)([^/]+)$")
  if owner == nil then
    owner, rest = "", key
  end
  local name, num = rest:match("^(.-)([#!]%d+)$")
  if name == nil or name == "" then
    name, num = rest, ""
  end
  local room = width - text.width(num)
  local owner_room = owner == "" and 0 or math.max(math.min(text.width(owner), 4), room - text.width(name))
  if room - owner_room < 2 then
    return cut(key, width)
  end
  local owner_part = owner == "" and "" or (cut(owner:sub(1, -2), owner_room - 1) .. "/")
  return cut(owner_part .. cut(name, room - text.width(owner_part)) .. num, width)
end

-- A column's width: its widest cell or label up to cap, or 0 when no row fills it.
local function widest(rows, field, label, cap)
  local w = 0
  for _, row in ipairs(rows) do
    w = math.max(w, text.width(row[field] or ""))
  end
  if w == 0 then
    return 0
  end
  return math.min(math.max(w, text.width(label)), cap)
end

local function in_tab(tasks, tab)
  if tab == nil then
    return tasks
  end
  local out = {}
  for _, row in ipairs(tasks) do
    for _, view in ipairs(row.views or {}) do
      if view == tab then
        out[#out + 1] = row
        break
      end
    end
  end
  return out
end

local function matching(rows, filter)
  local wanted = filter and filter:lower():match("^%s*(.-)%s*$") or ""
  if wanted == "" then
    return rows
  end
  local out = {}
  for _, row in ipairs(rows) do
    if (row.key .. " " .. row.title):lower():find(wanted, 1, true) then
      out[#out + 1] = row
    end
  end
  return out
end

local Board = rex.block_type({ name = "bendrucker.work.board", title = "Work" })

function Board:create()
  self.state.selected = self.state.selected or 1
  self.cache.tasks = {}
  self.cache.views = {}
  self.cache.errors = {}
  self:reload()
  self:every(REFRESH_SECONDS, function()
    self:reload()
  end)
end

function Board:reload()
  if self.cache.loading then
    return
  end
  self.cache.loading = true
  fetch(self.id)
  self:watch()
end

-- Polls for what a plugin timer posted for this block until nothing is pending.
function Board:watch()
  if self.cache.poller then
    return
  end
  self.cache.poller = self:every(POLL_SECONDS, function()
    self:take()
  end)
end

function Board:take()
  local got = arrived[self.id]
  arrived[self.id] = nil
  if got and got.loaded then
    local data = got.loaded
    self.cache.tasks = data.tasks or {}
    self.cache.views = data.views or {}
    self.cache.errors = data.errors or {}
    self.cache.loading = false
    if self.state.tab and not self:has_view(self.state.tab) then
      self.state.tab = nil
    end
  end
  if got and got.status ~= nil then
    self.cache.status = got.status or nil
    self.cache.acting = false
    if self.cache.starting then
      self.cache.starting = false
      self:reload()
    end
  end
  if not self.cache.loading and not self.cache.acting and self.cache.poller then
    self.cache.poller:stop()
    self.cache.poller = nil
  end
end

function Board:has_view(name)
  for _, view in ipairs(self.cache.views) do
    if view == name then
      return true
    end
  end
  return false
end

function Board:shown()
  return matching(in_tab(self.cache.tasks, self.state.tab), self.state.filter)
end

function Board:current()
  return self:shown()[self.state.selected]
end

function Board:run(args, timeout, done)
  self.cache.acting = true
  self.cache.status = nil
  act(self.id, args, timeout or 30, done)
  self:watch()
end

-- One start at a time, so a second press can't put two agents in one worktree.
-- An interactive agent opens beside the board, or in a tab when the board floats.
function Board:start(row, background)
  if row == nil then
    return "no task"
  end
  if self.cache.starting then
    return "an agent is already starting"
  end
  local args = { "new", row.url }
  if background then
    args[#args + 1] = "--background"
  else
    args[#args + 1] = "--block"
    args[#args + 1] = self.id
  end
  self:run(args, START_SECONDS, started(background))
  self.cache.starting = true
  self.cache.status = { text = "starting an agent on " .. cut(row.title, 48) .. "…" }
end

-- Brings up the agent working on a task, or says why it can't.
function Board:go(row)
  if row == nil then
    return "no task"
  end
  if row.go == nil then
    return "no agent in Rex works on " .. row.key
  end
  self:run({ "go", row.url, "--agent", row.go })
end

-- The task a method names by key or URL, among every loaded task, or the selected one.
function Board:find(task)
  if task == nil or task == "" then
    return self:current()
  end
  for _, row in ipairs(self.cache.tasks) do
    if row.key == task or row.url == task then
      return row
    end
  end
end

function Board:switch(index)
  local names = { false }
  for _, view in ipairs(self.cache.views) do
    names[#names + 1] = view
  end
  if index < 1 or index > #names then
    return
  end
  self.state.tab = names[index] or nil
  self.state.selected = 1
  if not self.cache.starting then
    self.cache.status = nil
  end
end

function Board:tab_index()
  if self.state.tab == nil then
    return 1
  end
  for i, view in ipairs(self.cache.views) do
    if view == self.state.tab then
      return i + 1
    end
  end
  return 1
end

function Board:move(by)
  local count = #self:shown()
  if not self.cache.starting then
    self.cache.status = nil
  end
  self.state.selected = math.max(1, math.min(self.state.selected + by, math.max(count, 1)))
end

Board.keys = {}
function Board.keys:j()
  self:move(1)
end
function Board.keys:k()
  self:move(-1)
end
Board.keys.down = Board.keys.j
Board.keys.up = Board.keys.k
function Board.keys:r()
  self:reload()
end
Board.keys["?"] = function(self)
  self.cache.help = not self.cache.help
end
function Board.keys:q()
  self:close()
end

function Board.keys:enter()
  local row = self:current()
  local problem = row and self:go(row)
  if problem then
    self.cache.status = { text = problem, failed = true }
  end
end

function Board.keys:n()
  self:start(self:current(), false)
end
function Board.keys:b()
  self:start(self:current(), true)
end

function Board.keys:o()
  local row = self:current()
  if row then
    self:run({ "open", row.url })
  end
end

Board.keys["/"] = function(self)
  local filter = self:input({ title = "Filter" })
  if filter ~= nil then
    self.state.filter = filter ~= "" and filter or nil
    self.state.selected = 1
  end
end

function Board.keys:escape()
  self.state.filter = nil
  self.cache.help = false
  self.state.selected = 1
end

function Board.keys:tab()
  local count = #self.cache.views + 1
  self:switch(self:tab_index() % count + 1)
end

Board.keys["shift+tab"] = function(self)
  local count = #self.cache.views + 1
  self:switch((self:tab_index() - 2) % count + 1)
end

for n = 1, 9 do
  Board.keys[tostring(n)] = function(self)
    self:switch(n)
  end
end

Board.methods.refresh = {
  title = "Refresh Work Board",
  description = "Read every source and agent again.",
  args = {},
  run = function(self)
    self:reload()
    return {}
  end,
}

Board.methods.selected = {
  description = "The task under the board's cursor, with its key, URL, title, and agent, or nothing when the board is empty.",
  args = {},
  run = function(self)
    return { task = self:current(), view = self.state.tab, filter = self.state.filter }
  end,
}

-- Each acting method takes a task key or URL and falls back to the selected task.
local function acting(description, act_on)
  return {
    description = description
      .. " Pass task as a key such as owner/repo#12 or a URL, or leave it out for the selected task.",
    args = { task = "string?" },
    run = function(self, args)
      local task = args and args.task
      local row = self:find(task)
      if row == nil then
        error("no task " .. (task or "selected"), 0)
      end
      local problem = act_on(self, row)
      if problem then
        error(problem, 0)
      end
      return { task = row.key }
    end,
  }
end

Board.methods.go = acting("Bring up the agent working on a task, as enter does.", function(self, row)
  return self:go(row)
end)
Board.methods.start = acting("Start an agent on a task beside the board, as n does.", function(self, row)
  return self:start(row, false)
end)
Board.methods.start_background = acting("Start a background agent on a task, as b does.", function(self, row)
  return self:start(row, true)
end)
Board.methods.open = acting(
  "Open a task in the browser of the app that shows the board, as o does.",
  function(self, row)
    self:run({ "open", row.url })
  end
)

Board.methods.tasks = {
  description = "The tasks the board shows in its current view and filter, each with its key, URL, title, and first agent.",
  args = {},
  run = function(self)
    return { tasks = self:shown(), view = self.state.tab, filter = self.state.filter }
  end,
}

-- All, then each view, with the shown one in reverse video and a count after each.
local function tabs(board)
  local parts = {}
  local names = { false }
  for _, view in ipairs(board.cache.views) do
    names[#names + 1] = view
  end
  if #names == 1 then
    return { bold(" Work") }
  end
  for _, name in ipairs(names) do
    local label = " " .. (name or "All") .. " " .. #in_tab(board.cache.tasks, name or nil) .. " "
    parts[#parts + 1] = (name or nil) == board.state.tab and shown_tab(label) or dim(label)
  end
  return parts
end

local function header(board, top, shown)
  top:print(1, 1, unpack(tabs(board)))
  local agents = 0
  for _, row in ipairs(in_tab(board.cache.tasks, board.state.tab)) do
    if row.agent then
      agents = agents + 1
    end
  end
  local count = #shown == 1 and "1 task" or (#shown .. " tasks")
  top:print_right(1, dim(board.cache.loading and "refreshing…" or (count .. " · " .. agents .. " with agents")))
end

-- Column widths for the frame. A narrow board drops where, agent, and key in turn.
local function layout(rows, width)
  local l = { glyph = 1, icon = 2 }
  l.key = width >= 50 and widest(rows, "key", "KEY", math.min(24, math.floor(width / 4))) or 0
  l.agent = width >= 70 and widest(rows, "agent", "AGENT", 24) or 0
  l.where = width >= 80 and widest(rows, "where", "WHERE", 20) or 0
  local fixed = 1 + 1 + l.glyph + l.icon
  for _, w in ipairs({ l.key, l.agent, l.where }) do
    if w > 0 then
      fixed = fixed + w + 1
    end
  end
  l.title = math.max(1, width - fixed - 1)
  return l
end

local function columns(l)
  local cols = { l.glyph, l.icon }
  if l.key > 0 then
    cols[#cols + 1] = l.key
  end
  cols[#cols + 1] = l.title
  if l.agent > 0 then
    cols[#cols + 1] = l.agent
  end
  if l.where > 0 then
    cols[#cols + 1] = l.where
  end
  return cols
end

local function cells(l, glyph, icon, key, title, agent, where)
  local out = { glyph, icon }
  if l.key > 0 then
    out[#out + 1] = key
  end
  out[#out + 1] = title
  if l.agent > 0 then
    out[#out + 1] = agent
  end
  if l.where > 0 then
    out[#out + 1] = where
  end
  return out
end

local function row_cells(l, row)
  local s = STATUS[row.status] or STATUS.none
  local key = style({ dim = true, link = row.url })(fit_key(row.key, l.key))
  return cells(l, s.style(s.glyph), dim(row.icon), key, row.title, s.style(row.agent or ""), dim(row.where or ""))
end

function Board:draw(frame)
  local shown = self:shown()
  self.state.selected = math.max(1, math.min(self.state.selected, math.max(#shown, 1)))
  local notes = {}
  for _, e in ipairs(self.cache.errors) do
    notes[#notes + 1] = red(e)
  end
  local status = self.cache.status
  if status then
    notes[#notes + 1] = (status.failed and red or dim)(status.text)
  end

  local top, rest = frame:cut_top(1)
  local labels, below = rest:cut_top(1)
  local body, bottom = below:cut_bottom(#notes + 1)
  header(self, top, shown)

  if self.cache.help then
    for i, pair in ipairs(HELP) do
      body:print(2, i + 1, bold(text.pad(pair[1], 10)), pair[2])
    end
  elseif #shown == 0 then
    body:print(2, 1, dim(self.cache.loading and "Loading tasks…" or "No tasks"))
  else
    local l = layout(shown, frame.width)
    labels:list({
      columns = columns(l),
      items = { cells(l, "", "", dim("KEY"), dim("TITLE"), dim("AGENT"), dim("WHERE")) },
    })
    local room = body.height
    local first = math.max(1, math.min(self.state.selected - room + 1, #shown - room + 1))
    local items = {}
    for i = first, math.min(#shown, first + room - 1) do
      items[#items + 1] = row_cells(l, shown[i])
    end
    body:list({
      columns = columns(l),
      items = items,
      selected = self.state.selected - first + 1,
      selected_style = chosen,
    })
  end

  for i, note in ipairs(notes) do
    bottom:print(2, i, note)
  end
  local filter = self.state.filter and (bold("/") .. self.state.filter .. "  ") or ""
  bottom:print(2, #notes + 1, filter, dim("enter go  n new  o open  / filter  ⇥ view  ? keys  q close"))
end
