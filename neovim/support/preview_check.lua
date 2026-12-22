-- Asserts the mdd preview toggle in config.preview against a stub rex. Run headless; exits non-zero on failure.

local failures = {}

local function fail(fmt, ...)
  local message = string.format(fmt, ...)
  table.insert(failures, message)
  io.stderr:write("FAIL: " .. message .. "\n")
end

local function ok(fmt, ...)
  io.stdout:write("OK: " .. string.format(fmt, ...) .. "\n")
end

local dir = vim.fn.tempname()
local bin = dir .. "/bin"
local log = dir .. "/rex.log"
local dead = dir .. "/dead"
local slow = dir .. "/slow"
vim.fn.mkdir(bin, "p")
vim.fn.writefile({
  "#!/bin/sh",
  '[ "$1" = --autostart=false ] && shift 3',
  'echo "$*" >> "' .. log .. '"',
  'case "$1 $2" in',
  '  "block close") [ -e "' .. dead .. '" ] && exit 3; [ -e "' .. slow .. '" ] && exit 124 ;;',
  "esac",
  'case "$1" in',
  '  split) echo \'{"block_ids":["block:stub"]}\' ;;',
  "esac",
  "exit 0",
}, bin .. "/rex")
vim.fn.setfperm(bin .. "/rex", "rwxr-xr-x")
vim.env.PATH = bin .. ":" .. vim.env.PATH
vim.env.REX_BLOCK = "block:nvim"

local function calls()
  if vim.fn.filereadable(log) == 0 then
    return {}
  end
  return vim.fn.readfile(log)
end

local function reset()
  vim.fn.delete(log)
end

local function count(verb)
  local n = 0
  for _, line in ipairs(calls()) do
    if vim.startswith(line, verb) then
      n = n + 1
    end
  end
  return n
end

local function expect(name, cond)
  if cond then
    ok("%s", name)
  else
    fail("%s (rex calls: %s)", name, table.concat(calls(), " | "))
  end
end

local path = dir .. "/draft.md"
vim.fn.writefile({ "# Draft" }, path)
vim.cmd.edit(vim.fn.fnameescape(path))
local buf = vim.api.nvim_get_current_buf()
path = vim.api.nvim_buf_get_name(buf)

local map = vim.fn.maparg("<leader>mp", "n", false, true)
expect("<leader>mp is mapped in markdown buffers", map.buffer == 1)

vim.cmd("MarkdownPreview")
local split = calls()[1] or ""
expect(
  "first toggle opens mdd beside nvim",
  vim.startswith(split, "split -b block:nvim") and split:find("-- mdd " .. path, 1, true)
)
expect("the opened block is tracked", count("split") == 1)

reset()
vim.cmd("MarkdownPreview")
expect("second toggle closes the block", count("block close block:stub") == 1 and count("split") == 0)

reset()
vim.cmd("MarkdownPreview")
vim.fn.writefile({}, dead)
vim.cmd("MarkdownPreview")
expect("a block closed elsewhere is reopened", count("split") == 2 and count("block close") == 1)
vim.fn.delete(dead)

reset()
vim.fn.writefile({}, slow)
-- Headless nvim raises an ERROR notify as an exception.
pcall(vim.cmd, "MarkdownPreview")
expect("a failed close keeps the block tracked", count("split") == 0)
vim.fn.delete(slow)
vim.cmd("MarkdownPreview")
expect("the kept block closes on the next toggle", count("block close block:stub") == 2 and count("split") == 0)

reset()
vim.cmd("MarkdownPreview")
vim.cmd("bdelete")
vim.wait(2000, function()
  return count("block close") > 0
end)
expect(":bdelete closes the preview", count("block close block:stub") == 1)
vim.cmd.edit(vim.fn.fnameescape(path))
buf = vim.api.nvim_get_current_buf()
vim.cmd("MarkdownPreview")
local second = dir .. "/second.md"
vim.fn.writefile({ "# Second" }, second)
vim.cmd.edit(vim.fn.fnameescape(second))
vim.cmd("MarkdownPreview")

reset()
vim.api.nvim_exec_autocmds("VimLeavePre", {})
expect("leaving nvim closes each preview in its own call", count("block close block:stub") == 2)

vim.fn.delete(dir, "rf")

if #failures > 0 then
  io.stderr:write(string.format("\n%d preview check(s) failed\n", #failures))
  vim.cmd("cquit 1")
end

vim.cmd("qall!")
