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
  return rex.layout.block{
    flavor = "com.superlogical.terminal.shell",
    label = TITLE,
    options = { command = argv },
  }
end

-- Focuses the session's Inbox block, if one is open, and reports whether it did.
local function focus_inbox(session_id)
  local view, err = rex.session.view{ session_id = session_id }
  if view == nil then
    error(err, 0)
  end
  for _, window in ipairs(view.windows or {}) do
    for _, layer in ipairs(window.layers or {}) do
      for _, block in ipairs(layer.blocks or {}) do
        if block.label == TITLE then
          local _, focus_err = rex.session.focus_block{ session_id = session_id, block_id = block.block_id }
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

rex.action{
  name = "plannotator",
  title = "Plannotator Inbox as Data",
  description = "Report the Plannotator Inbox's state, url, and tailnet_url. With -s SESSION, also the pane showing it: its block, window, and whether it floats, is minimized, or is detached.",
  category = "Plannotator",
  keywords = "plannotator inbox status url tailnet pane json",
  run = function(ctx)
    local args = { "status" }
    if ctx.session_id then
      args[#args + 1] = "--session"
      args[#args + 1] = ctx.session_id
    end
    return cli.json(CLI, args, { timeout = 15 })
  end,
}

rex.action{
  name = "plannotator_inbox",
  title = "Plannotator Inbox",
  description = "Open the Plannotator Inbox in a pane to the right of the focused pane, or go to the pane already showing it. block=ID splits that block instead.",
  category = "Plannotator",
  keywords = "plannotator inbox messages questions agents browser pane split",
  -- An agent passes its own block, since ctx.block_id is nil from rex do.
  args = { block = "string?" },
  run = function(ctx, args)
    if focus_inbox(ctx.session_id) then
      return
    end
    local anchor = (args or {}).block or ctx.block_id
    if anchor == nil then
      error("no focused pane to split", 0)
    end
    local _, err = rex.session.new_split{
      session_id = ctx.session_id,
      anchor_id = anchor,
      direction = "horizontal",
      side = "after",
      focus = false,
      layout = inbox_layout({ ctx.session_id, anchor }),
    }
    if err ~= nil then
      error(err, 0)
    end
  end,
}

rex.action{
  name = "plannotator_inbox_tab",
  title = "Plannotator Inbox in New Tab",
  description = "Open the Plannotator Inbox in a new tab, or go to the pane already showing it.",
  category = "Plannotator",
  keywords = "plannotator inbox messages questions agents browser tab",
  run = function(ctx)
    if focus_inbox(ctx.session_id) then
      return
    end
    local _, err = rex.session.new_window{
      session_id = ctx.session_id,
      window_label = TITLE,
      layout = inbox_layout(),
    }
    if err ~= nil then
      error(err, 0)
    end
  end,
}

rex.action{
  name = "plannotator_inbox_toggle",
  title = "Toggle Plannotator Inbox",
  description = "Show the Plannotator Inbox in a floating pane over the active tab, or hide the one showing. A hidden Inbox keeps running, so it shows again at once.",
  category = "Plannotator",
  keywords = "plannotator inbox messages questions agents browser float floating toggle hide show background",
  run = function(ctx)
    if ctx.session_id == nil then
      error("no session to show the Inbox in", 0)
    end
    cli.run(CLI, { "toggle", "--session", ctx.session_id, "--pane", PANE }, { timeout = 20 })
  end,
}

local function open(ctx, via)
  local url = cli.run(CLI, { "url", "--via", via }, { env = { REX_CLIENT = ctx.client_id }, timeout = 20 })
  rex.client.queue("client.url.open", { url = (url:gsub("%s+$", "")) })
end

rex.action{
  name = "plannotator_inbox_open",
  title = "Open Plannotator Inbox",
  description = "Open the Plannotator Inbox in this device's browser. Another device opens the Mac's port through Rex.",
  category = "Plannotator",
  keywords = "plannotator inbox messages questions agents browser link url open",
  args = { via = "string?" },
  run = function(ctx, args)
    open(ctx, (args or {}).via or "forward")
  end,
}

rex.action{
  name = "plannotator_inbox_open_tailnet",
  title = "Open Plannotator Inbox over Tailnet",
  description = "Open the Plannotator Inbox at its tailnet address, which an iPad opens in Safari. This Mac still opens localhost.",
  category = "Plannotator",
  keywords = "plannotator inbox messages questions agents browser link safari tailscale tailnet url open",
  run = function(ctx)
    open(ctx, "tailnet")
  end,
}
