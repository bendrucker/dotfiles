-- Stubbing rex.ui, rex.on, and io.open is the point of this script.
--# selene: allow(incorrect_standard_library_use)

-- Runs one action from a worktree's init.lua and returns the prompts it asks,
-- without showing any. REX_PREVIEW_SCENE holds config (the init.lua path),
-- action, args, and answers (one per prompt before the one to record).
local scene = rex.json.decode(os.getenv("REX_PREVIEW_SCENE"))
local answers = scene.answers or {}
local prompts = {}

local function scripted(kind)
  return function(spec)
    prompts[#prompts + 1] = { kind = kind, spec = spec }
    if #prompts <= #answers then
      return answers[#prompts]
    end
    return nil, "cancelled"
  end
end

rex.ui.pick = scripted("pick")
rex.ui.input = scripted("input")

-- A script that registers handlers outlives its last line.
rex.on = function() end

-- The deployed init.lua defers to a loaded trial, which would swap in another
-- worktree's actions.
local open = io.open
local pointer = os.getenv("HOME") .. "/.local/state/rex-try/config"
io.open = function(path, ...)
  if path == pointer then
    return nil
  end
  return open(path, ...)
end
dofile(scene.config)
io.open = open

rex.invoke(scene.action, scene.args or {})
return { prompts = prompts }
