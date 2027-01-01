local config_dir = debug.getinfo(1, "S").source:match("^@?(.*)/")

-- The server's config path is fixed at startup, so `mise run rex:try` swaps
-- configs by naming another init.lua here.
local function tried_config()
  -- rex:try checks a worktree's config while another trial may be loaded.
  if os.getenv("REX_TRY_IGNORE") then
    return nil
  end
  local pointer = io.open(os.getenv("HOME") .. "/.local/state/rex-try/config")
  if not pointer then
    return nil
  end
  local path = pointer:read("*l")
  pointer:close()
  if not path or path == config_dir .. "/init.lua" then
    return nil
  end
  local file = io.open(path)
  if not file then
    return nil
  end
  file:close()
  return path
end

local tried = tried_config()
if tried then
  return dofile(tried)
end

dofile(config_dir .. "/keys.lua")
dofile(config_dir .. "/review/init.lua")
dofile(config_dir .. "/projects/init.lua")
dofile(config_dir .. "/browser/init.lua")
dofile(config_dir .. "/plannotator/init.lua")
dofile(config_dir .. "/claude/init.lua")
dofile(config_dir .. "/blocked/init.lua")
dofile(config_dir .. "/work/init.lua")
dofile(config_dir .. "/navigator/init.lua")
