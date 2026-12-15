-- Ctrl-h/j/k/l move between Rex panes and pass through to a pane running nvim,
-- whose half of rex-navigator.nvim moves between splits and hands focus back
-- at the edge. neovim:install puts the plugin where vim.pack keeps it.
local data = os.getenv("XDG_DATA_HOME") or (os.getenv("HOME") .. "/.local/share")
local plugin = data .. "/nvim/site/pack/core/opt/rex-navigator.nvim"

local ok, err = pcall(function()
  dofile(plugin .. "/rex/navigator.lua").setup()
end)
if not ok then
  rex.log("warn", "rex-navigator not loaded: " .. tostring(err))
end
