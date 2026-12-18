-- Toggles an mdd preview of the current markdown file in a Rex pane beside nvim.
-- mdd watches the file, and config.prose autosaves it, so the preview follows edits.

local group = vim.api.nvim_create_augroup("config_preview", { clear = true })

-- Keyed by buffer number rather than stored in vim.b, because :bdelete clears buffer variables
-- without wiping the buffer, which would orphan the pane.
local previews = {}

-- rex exits 3 when a block no longer exists.
local NOT_FOUND = 3

-- A timeout of its own makes a slow server fail the call instead of hanging nvim, and
-- --autostart=false keeps a close after the server is gone from starting a new one.
-- Returns nil when rex can't start.
local function spawn(args)
  local cmd = vim.list_extend({ "rex", "--autostart=false", "--timeout", "3s" }, args)
  local ok, proc = pcall(vim.system, cmd, { text = true })
  return ok and proc or nil
end

local function rex(args)
  local proc = spawn(args)
  return proc and proc:wait(5000)
end

local function describe(result)
  if not result then
    return "rex is not installed"
  end
  local message = vim.trim(result.stderr or "")
  if message == "" then
    message = vim.trim(result.stdout or "")
  end
  return message ~= "" and message or ("exit " .. tostring(result.code))
end

-- One call per block, because rex closes none of a call's blocks when any of them is gone.
local function close(blocks, wait)
  local procs = vim.tbl_map(function(block)
    return spawn({ "block", "close", block })
  end, blocks)
  if wait then
    for _, proc in pairs(procs) do
      proc:wait(5000)
    end
  end
end

local function open(buf, anchor)
  local path = vim.fn.fnamemodify(vim.api.nvim_buf_get_name(buf), ":p")
  if vim.fn.filereadable(path) == 0 then
    vim.notify("Save the buffer before previewing it", vim.log.levels.WARN)
    return
  end

  -- stylua: ignore
  local result = rex({
    "split", "-b", anchor, "--split=right", "--ratio", "40", "--focus=false",
    "-c", vim.fn.fnamemodify(path, ":h"), "--json", "--", "mdd", path,
  })
  local ok, created = pcall(vim.json.decode, result and result.stdout or "")
  if not result or result.code ~= 0 or not ok or type(created) ~= "table" or not created.block_ids then
    vim.notify("rex split failed: " .. describe(result), vim.log.levels.ERROR)
    return
  end
  previews[buf] = created.block_ids[1]
end

local function toggle()
  local buf = vim.api.nvim_get_current_buf()
  local anchor = vim.env.REX_BLOCK
  if not anchor or anchor == "" then
    vim.notify("Markdown preview needs a Rex pane", vim.log.levels.WARN)
    return
  end

  local tracked = previews[buf]
  if tracked then
    local result = rex({ "block", "close", tracked })
    if result and result.code == 0 then
      previews[buf] = nil
      return
    end
    if not result or result.code ~= NOT_FOUND then
      vim.notify("rex block close failed: " .. describe(result), vim.log.levels.ERROR)
      return
    end
    previews[buf] = nil
  end

  open(buf, anchor)
end

vim.api.nvim_create_user_command("MarkdownPreview", toggle, { desc = "Toggle an mdd preview pane" })

vim.api.nvim_create_autocmd("FileType", {
  group = group,
  pattern = "markdown",
  callback = function(args)
    vim.keymap.set("n", "<leader>mp", toggle, { buffer = args.buf, desc = "Preview markdown" })
  end,
})

vim.api.nvim_create_autocmd({ "BufDelete", "BufWipeout" }, {
  group = group,
  callback = function(args)
    local block = previews[args.buf]
    if block then
      previews[args.buf] = nil
      close({ block }, false)
    end
  end,
})

vim.api.nvim_create_autocmd("VimLeavePre", {
  group = group,
  callback = function()
    close(vim.tbl_values(previews), true)
    previews = {}
  end,
})
