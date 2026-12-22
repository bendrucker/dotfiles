-- Show the Plannotator Inbox in a pane, a tab, or a floating pane that hides
-- without closing, open it in a device's browser, and report it as data. The
-- `plannotator` CLI and the `pane` script beside this file do the work. Rex
-- config loads it with:
--
--   dofile(config_dir .. "/plannotator/init.lua")

local DIR = debug.getinfo(1, "S").source:match("^@?(.*)/")
local CLI = DIR .. "/plannotator"
local PANE = DIR .. "/pane"
local TITLE = "Plannotator Inbox"
local cli = dofile(DIR .. "/../lib/cli.lua")

-- Given a session and the block it split, the script moves the border so the
-- Inbox takes the right 40%.
local function inbox_layout(split_args)
  local argv = { "/bin/zsh", PANE }
  for _, arg in ipairs(split_args or {}) do
    argv[#argv + 1] = arg
  end
  return rex.layout.block({
    flavor = "com.superlogical.terminal.shell",
    label = TITLE,
    options = { command = argv },
  })
end

-- Focuses the session's Inbox block, if one is open, and reports whether it did.
local function focus_inbox(session_id)
  local view, err = rex.session.view({ session_id = session_id })
  if view == nil then
    error(err, 0)
  end
  for _, window in ipairs(view.windows or {}) do
    for _, layer in ipairs(window.layers or {}) do
      for _, block in ipairs(layer.blocks or {}) do
        if block.label == TITLE then
          local _, focus_err = rex.session.focus_block({ session_id = session_id, block_id = block.block_id })
          if focus_err ~= nil then
            error(focus_err, 0)
          end
          return true
        end
      end
    end
  end
  return false
end

-- Splits the anchor block, or goes to the pane already showing the Inbox.
local function in_pane(ctx, anchor)
  if focus_inbox(ctx.session_id) then
    return
  end
  if anchor == nil then
    error("no focused pane to split", 0)
  end
  local _, err = rex.session.new_split({
    session_id = ctx.session_id,
    anchor_id = anchor,
    direction = "horizontal",
    side = "after",
    focus = false,
    layout = inbox_layout({ ctx.session_id, anchor }),
  })
  if err ~= nil then
    error(err, 0)
  end
end

local function in_tab(ctx)
  if focus_inbox(ctx.session_id) then
    return
  end
  local _, err = rex.session.new_window({
    session_id = ctx.session_id,
    window_label = TITLE,
    layout = inbox_layout(),
  })
  if err ~= nil then
    error(err, 0)
  end
end

-- A hidden Inbox keeps running, so it shows again at once.
local function toggle(ctx)
  if ctx.session_id == nil then
    error("no session to show the Inbox in", 0)
  end
  cli.run(CLI, { "toggle", "--session", ctx.session_id, "--pane", PANE }, { timeout = 20 })
end

local function in_browser(ctx, via)
  local url = cli.run(CLI, { "url", "--via", via }, { env = { REX_CLIENT = ctx.client_id }, timeout = 20 })
  rex.client.queue("client.url.open", { url = (url:gsub("%s+$", "")) })
end

local verbs = {
  { id = "pane", title = "Plannotator Inbox", subtitle = "A pane to the right of the focused pane", icon = "terminal" },
  { id = "tab", title = "Plannotator Inbox in New Tab", subtitle = "A new tab", icon = "plus" },
  {
    id = "float",
    title = "Toggle Plannotator Inbox",
    subtitle = "Show or hide a floating pane over the active tab",
    icon = "link",
  },
  { id = "browser", title = "Open Plannotator Inbox", subtitle = "This device's browser", icon = "document" },
  {
    id = "tailnet",
    title = "Open Plannotator Inbox over Tailnet",
    subtitle = "Its tailnet address, which an iPad opens in Safari",
    icon = "document",
  },
}

rex.action({
  name = "plannotator",
  title = "Plannotator Inbox",
  description = "Report the Plannotator Inbox's state, url, and tailnet_url as data. With -s SESSION, also the pane showing it: its block, window, and whether it floats, is minimized, or is detached. open=pane opens the Inbox to the right of the focused pane, or of block=ID. open=tab opens it in a new tab. Both go to a pane already showing it. open=float shows it in a floating pane over the active tab, or hides the one showing. open=browser opens it in this device's browser, through Rex from another device, or at its tailnet address with via=tailnet. From the palette, it asks which.",
  category = "Plannotator",
  keywords = "plannotator inbox status url tailnet pane json messages questions agents browser split tab float floating toggle hide show background link safari tailscale open",
  -- An agent passes its own block, since ctx.block_id is nil from rex do.
  args = { open = "string?", block = "string?", via = "string?" },
  run = function(ctx, args)
    args = args or {}
    local open = args.open
    if open == nil and ctx.origin == "palette" then
      open = cli.answered(rex.ui.pick({ title = TITLE, items = verbs }))
      if open == nil then
        return
      end
    end
    if open == "pane" then
      return in_pane(ctx, args.block or ctx.block_id)
    end
    if open == "tab" then
      return in_tab(ctx)
    end
    if open == "float" then
      return toggle(ctx)
    end
    if open == "browser" then
      return in_browser(ctx, args.via or "forward")
    end
    if open == "tailnet" then
      return in_browser(ctx, "tailnet")
    end
    if open ~= nil then
      error("open is pane, tab, float, or browser", 0)
    end
    local status = { "status" }
    if ctx.session_id then
      status[#status + 1] = "--session"
      status[#status + 1] = ctx.session_id
    end
    return cli.json(CLI, status, { timeout = 15 })
  end,
})
