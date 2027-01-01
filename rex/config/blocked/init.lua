-- Shows a terminal as blocked on the person, for an agent that leaves one
-- waiting on them. Rex config loads it with:
--
--   dofile(config_dir .. "/blocked/init.lua")

-- Rex sets a status only from an escape sequence the terminal's program prints
-- (OSC 7501), so this prints one on that terminal's tty.
local REPORT = [[
tty=$(ps -o tty= -p "$1" | tr -d ' ')
msg=$(printf '%s' "$3" | base64 | tr -d '\n')
printf '\033]7501;state=blocked:kind=%s:app=claude:msg=%s\033\\' "$2" "$msg" >"/dev/$tty"
]]

local KINDS = { permission = true, question = true, auth = true }

rex.action({
  name = "blocked",
  title = "Mark Blocked",
  description = "Show a terminal as blocked on the person until its next shell prompt. block is its ID, msg is one line saying what to do there, and kind is permission, question, or auth. Text typed at its prompt is left alone.",
  category = "Agents",
  keywords = "status waiting attention sign-in password",
  args = { block = "string", msg = "string", kind = "string" },
  run = function(_, args)
    if not KINDS[args.kind] then
      error("kind is permission, question, or auth", 0)
    end
    -- An agent can leave a terminal in another session than its own.
    local found = rex.call("target.resolve", { kinds = { "block" }, queries = { args.block } }).results[1]
    if found.status ~= "resolved" then
      error("block " .. args.block .. ": " .. found.status, 0)
    end
    local process, err = rex.call("block.method", {
      session_id = found.target.session_id,
      block_id = found.target.block_id,
      method = "process",
    })
    if process == nil then
      error(err, 0)
    end
    local pid = string.format("%d", process.child.pid)
    -- Rex drops a report whose message holds a control character.
    local msg = args.msg:gsub("%c", " ")
    local r, failed = rex.exec({ "/bin/sh", "-ec", REPORT, "blocked", pid, args.kind, msg }, { timeout = 5 })
    if r == nil or not r.ok then
      error(failed or r.stderr, 0)
    end
  end,
})
