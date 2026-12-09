-- Runs a CLI from Rex config. Load it with:
--
--   local cli = dofile(config_dir .. "/lib/cli.lua")

local cli = {}

local function name(path)
  return path:match("[^/]+$")
end

-- The CLI and its first argument, which name it in an error.
local function label(path, args)
  return args[1] and (name(path) .. " " .. args[1]) or name(path)
end

-- The server's PATH lacks Homebrew and bun. zsh reads ~/.zshenv, which sets them.
function cli.argv(path, args)
  local argv = { "/bin/zsh", "-c", 'exec "$@"', name(path), path }
  for _, arg in ipairs(args or {}) do
    argv[#argv + 1] = arg
  end
  return argv
end

-- Raises stderr, or the exit code when stderr is empty, when the CLI fails.
function cli.run(path, args, opts)
  opts = opts or {}
  local r, err = rex.exec(cli.argv(path, args), { env = opts.env, timeout = opts.timeout })
  if r == nil then
    error(err, 0)
  end
  if not r.ok then
    error(r.stderr ~= "" and r.stderr or (label(path, args or {}) .. " exited " .. r.code), 0)
  end
  return r.stdout
end

function cli.json(path, args, opts)
  local value, bad = rex.json.decode(cli.run(path, args, opts))
  if value == nil then
    error(label(path, args or {}) .. ": " .. bad, 0)
  end
  return value
end

-- A rex.ui prompt's answer, or nil when the person cancelled it. Any other
-- missing answer raises.
function cli.answered(id, why, detail)
  if id == nil and why ~= "cancelled" then
    error("no answer: " .. tostring(why) .. (detail and (" " .. detail) or ""), 0)
  end
  return id
end

return cli
