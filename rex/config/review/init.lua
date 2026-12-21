-- Review an agent pane's changes in a split beside it, and hand the outcome
-- back to the agent. plannotator-tui is the default app and sends feedback
-- itself. The `review` CLI beside this file couples Hunk to the agent. Rex
-- config loads it with:
--
--   dofile(config_dir .. "/review/init.lua")

local TERMINAL = "com.superlogical.terminal"
local DIR = debug.getinfo(1, "S").source:match("^@?(.*)/")
local CLI = DIR .. "/review"
local BLOCKS = os.getenv("HOME") .. "/.local/state/rex-review/blocks/"
local cli = dofile(DIR .. "/../lib/cli.lua")

-- The foreground program's cwd follows an agent into a worktree it switched
-- to, which the shell's last reported directory doesn't.
local function pane_dir(block_id)
  local process = rex.block.call(TERMINAL, "process", { block_id = block_id })
  local foreground = process and process.foreground
  if foreground and foreground.cwd then
    return foreground.cwd
  end
  local reported = rex.block.call(TERMINAL, "pwd", { block_id = block_id })
  local pwd = reported and reported.pwd
  return pwd and (pwd:match("^file://[^/]*(/.*)$") or pwd)
end

local function trimmed(text)
  return (text:gsub("%s+$", ""))
end

local function run(ctx, path, args)
  return trimmed(cli.run(path, args, { env = { REX_SESSION = ctx.session_id }, timeout = 25 }))
end

local function review(ctx, args)
  return run(ctx, CLI, args)
end

local function git(dir, ...)
  local r = rex.exec({ "git", "-C", dir, ... }, { timeout = 5 })
  if r == nil or not r.ok then
    return nil
  end
  return trimmed(r.stdout)
end

-- The commit this branch left its base at. Commits the base gained since
-- stay out of the review.
local function branch_base(dir)
  local base = git(dir, "rev-parse", "--abbrev-ref", "origin/HEAD") or "origin/main"
  local fork = git(dir, "merge-base", "HEAD", base)
  if fork == nil then
    error("this branch shares no history with " .. base, 0)
  end
  return fork
end

local review_apps = {
  { id = "plannotator", title = "Plannotator", subtitle = "Review a diff in plannotator-tui", icon = "document" },
  { id = "hunk", title = "Hunk", subtitle = "Review a diff", icon = "code" },
}

local review_modes = {
  { id = "batch", title = "Batch", subtitle = "Hold notes until Review: Send" },
  { id = "live", title = "Live", subtitle = "Deliver each note as you save it" },
}

-- From the palette, asks for each argument left out. Returns nil when cancelled.
local function ask_review(args, has_base)
  local asked = {}
  for key, value in pairs(args) do
    asked[key] = value
  end
  if asked.app == nil and asked.doc == nil then
    asked.app = cli.answered(rex.ui.pick({ title = "Reviewer", items = review_apps }))
    if asked.app == nil then
      return nil
    end
  end
  if not has_base and asked.base == nil and asked.doc == nil then
    local base = cli.answered(rex.ui.input({
      title = "Base",
      placeholder = "A ref like main. Empty reviews uncommitted changes.",
      confirm = "Review",
    }))
    if base == nil then
      return nil
    end
    asked.base = base:match("^%s*(.-)%s*$")
    if asked.base == "" then
      asked.base = nil
    end
  end
  -- Only Hunk has a live mode.
  if asked.mode == nil and asked.app == "hunk" then
    asked.mode = cli.answered(rex.ui.pick({ title = "Review mode", items = review_modes }))
    if asked.mode == nil then
      return nil
    end
  end
  return asked
end

-- `base` computes the base ref from the pane's directory.
local function open(ctx, args, base)
  -- An agent's `rex do` passes what it wants and must never wait on a prompt.
  if ctx.origin == "palette" then
    args = ask_review(args, base ~= nil)
    if args == nil then
      return
    end
  end
  local block = args.block or ctx.block_id
  local dir = block and pane_dir(block)
  if dir == nil then
    error("the agent's pane reports no directory", 0)
  end
  local ref = base and base(dir) or args.base
  if args.app == "hunk" then
    local list = { "open", block, "--cwd", dir }
    for flag, value in pairs({ base = ref, mode = args.mode }) do
      list[#list + 1] = "--" .. flag
      list[#list + 1] = value
    end
    return review(ctx, list)
  end
  if args.app ~= nil and args.app ~= "plannotator" then
    error("app is hunk or plannotator", 0)
  end
  local list = { "rex", "review" }
  if args.doc then
    list = { "rex", "open", args.doc:sub(1, 1) == "/" and args.doc or (dir .. "/" .. args.doc), "--gate" }
  elseif ref then
    list[#list + 1] = "--base"
    list[#list + 1] = ref
  end
  for _, arg in ipairs({ "--block", block, "--session", ctx.session_id, "--placement", "split" }) do
    list[#list + 1] = arg
  end
  run(ctx, "plannotator-tui", list)
end

local function in_review(block_id)
  local file = block_id and io.open(BLOCKS .. block_id)
  if file then
    file:close()
    return true
  end
  return false
end

-- Each scope's base, or false to use base=REF when given.
local scopes = {
  changes = false,
  branch = branch_base,
  commit = function()
    return "HEAD~1"
  end,
}

local function scope_review(ctx, args, scope)
  local base = scopes[scope]
  if base == nil then
    error("scope is changes, branch, or commit", 0)
  end
  if base and args.base then
    error("base applies only to scope=changes", 0)
  end
  open(ctx, args, base or nil)
end

-- Sends the review's new comments, and brings the review back when the
-- agent's turn ends.
local function send(ctx)
  local id = review(ctx, { "send", ctx.block_id })
  local waiter, err = rex.exec.start(cli.argv(CLI, { "wait", id }), {
    env = { REX_SESSION = ctx.session_id },
    detach = true,
    stdout = false,
    stderr = false,
  })
  if waiter == nil then
    error(err, 0)
  end
end

local outcomes = {
  send = send,
  approve = function(ctx)
    review(ctx, { "approve", ctx.block_id })
  end,
  dismiss = function(ctx)
    review(ctx, { "dismiss", ctx.block_id })
  end,
}

local verbs = {
  {
    id = "changes",
    title = "Review Changes",
    subtitle = "Uncommitted changes, or from a base you give",
    icon = "code",
  },
  {
    id = "branch",
    title = "Review Branch",
    subtitle = "Everything since the branch left the default branch",
    icon = "code",
  },
  {
    id = "commit",
    title = "Review Last Commit",
    subtitle = "The last commit, plus uncommitted changes",
    icon = "code",
  },
  { id = "send", title = "Send", subtitle = "Send the review's new comments to the agent", icon = "person" },
  { id = "approve", title = "Approve", subtitle = "Approve the changes and close the review", icon = "star" },
  { id = "dismiss", title = "Dismiss", subtitle = "Close the review without feedback", icon = "clock" },
}

local function only_one(args, keys)
  local given = {}
  for _, key in ipairs(keys) do
    if args[key] ~= nil then
      given[#given + 1] = key
    end
  end
  if #given > 1 then
    error("pass one of " .. table.concat(keys, ", ") .. ", not " .. table.concat(given, " and "), 0)
  end
end

-- Run by the agent for reply. The server runs the app's CLI outside the
-- agent's sandbox, which can't reach the app's storage.
rex.action({
  name = "review",
  title = "Review",
  description = "Review an agent pane's changes split to its right, in plannotator-tui or Hunk with app=hunk. scope=changes (the default, from base=REF when given), scope=branch, or scope=commit. doc=FILE reviews a document with an Approve gate. outcome=send, approve, or dismiss hands the open review back to the agent. reply=ID text=TEXT answers a Hunk comment from the agent's pane. From the palette, it asks which.",
  category = "Review",
  keywords = "plannotator hunk diff code review agent claude uncommitted branch pull request pr commit head send submit comments approve lgtm dismiss close",
  args = {
    scope = "string?",
    outcome = "string?",
    reply = "string?",
    text = "string?",
    block = "string?",
    base = "string?",
    mode = "string?",
    app = "string?",
    doc = "string?",
  },
  run = function(ctx, args)
    args = args or {}
    only_one(args, { "scope", "doc", "outcome", "reply" })
    local verb = args.scope or args.outcome
    if args.reply then
      if args.text == nil then
        error("reply needs text", 0)
      end
      review(ctx, { "reply", ctx.block_id, args.reply, args.text })
      return
    end
    if verb == nil and args.doc == nil and ctx.origin == "palette" then
      verb = cli.answered(rex.ui.pick({ title = "Review", items = verbs }))
      if verb == nil then
        return
      end
    end
    if outcomes[verb] then
      outcomes[verb](ctx)
      return
    end
    if args.outcome then
      error("outcome is send, approve, or dismiss", 0)
    end
    scope_review(ctx, args, verb or "changes")
  end,
})

-- Outside a review's two panes, the key goes to the program.
local function bind(key, outcome)
  rex.bind(key, function(ctx)
    if not in_review(ctx.block_id) then
      return false
    end
    local _, err = rex.invoke("review", { outcome = outcome })
    if err ~= nil then
      rex.log("warn", "review outcome=" .. outcome .. ": " .. tostring(err))
    end
    return true
  end)
end

bind("cmd+s", "send")
bind("shift+cmd+a", "approve")
bind("shift+cmd+x", "dismiss")
