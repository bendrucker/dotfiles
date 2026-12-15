-- Ctrl-h/j/k/l move between Rex panes, and pass through to a pane running nvim,
-- whose half of vim-rex-navigator moves between splits and calls back at the
-- edge. Rex loads the copy vim.pack installs, which is missing until nvim first
-- starts, so a failed require drops only these keys.
local data_home = os.getenv("XDG_DATA_HOME") or (os.getenv("HOME") .. "/.local/share")
package.path = data_home .. "/nvim/site/pack/core/opt/vim-rex-navigator/rex/?.lua;" .. package.path

local ok, navigator = pcall(require, "vim-rex-navigator")
if not ok then return end

navigator.setup({
  focus_left = "ctrl+h",
  focus_down = "ctrl+j",
  focus_up = "ctrl+k",
  focus_right = "ctrl+l",
  move = false,
  resize = false,
  close = false,
})

-- setup unbinds Rex's own pane focus keys even when given others.
for _, direction in ipairs({ "left", "down", "up", "right" }) do
  rex.bind("opt+cmd+" .. direction, "pane.focus." .. direction)
end
