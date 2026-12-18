-- Asserts the markdown settings and autosave in config.prose. Run headless; exits non-zero on failure.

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
vim.fn.mkdir(dir, "p")

local function open(name)
  local path = dir .. "/" .. name
  vim.fn.writefile({ "before" }, path)
  vim.cmd.edit(vim.fn.fnameescape(path))
  return vim.api.nvim_get_current_buf(), path
end

local function edit_and_fire(buf, event)
  vim.api.nvim_buf_set_lines(buf, 0, -1, false, { "after" })
  vim.api.nvim_exec_autocmds(event, { buffer = buf })
end

local function on_disk(path)
  return vim.fn.readfile(path)[1]
end

local buf, path = open("draft.md")
local settings = {
  textwidth = { vim.bo[buf], 0 },
  wrap = { vim.wo, true },
  conceallevel = { vim.wo, 2 },
}
for option, setting in pairs(settings) do
  local got, want = setting[1][option], setting[2]
  if got == want then
    ok("%s is %s", option, tostring(want))
  else
    fail("%s is %s, want %s", option, tostring(got), tostring(want))
  end
end

for _, event in ipairs({ "InsertLeave", "TextChanged", "CursorHold", "CursorHoldI" }) do
  vim.fn.writefile({ "before" }, path)
  vim.cmd("edit!")
  edit_and_fire(buf, event)
  if on_disk(path) == "after" and not vim.bo[buf].modified then
    ok("%s saves the draft", event)
  else
    fail("%s left the draft unsaved", event)
  end
end

local skipped = {
  ["file changed on disk"] = function(_, p)
    vim.uv.fs_utime(p, 0, 0)
  end,
  readonly = function(b)
    vim.bo[b].readonly = true
  end,
  ["claudecode proposal"] = function(b)
    vim.b[b].claudecode_diff_tab_name = "proposal"
  end,
  ["diff window"] = function()
    vim.wo.diff = true
  end,
}
for name, setup in pairs(skipped) do
  local b, p = open(name:gsub(" ", "-") .. ".md")
  setup(b, p)
  edit_and_fire(b, "TextChanged")
  if on_disk(p) == "before" then
    ok("%s is not saved", name)
  else
    fail("%s was saved", name)
  end
  vim.wo.diff = false
  vim.cmd("bwipeout!")
end

local scratch = vim.api.nvim_create_buf(true, false)
vim.api.nvim_set_current_buf(scratch)
vim.bo[scratch].buftype = "nofile"
vim.api.nvim_buf_set_name(scratch, dir .. "/scratch.md")
vim.bo[scratch].filetype = "markdown"
edit_and_fire(scratch, "TextChanged")
if vim.fn.filereadable(dir .. "/scratch.md") == 0 then
  ok("nofile buffer is not saved")
else
  fail("nofile buffer was saved")
end

vim.fn.delete(dir, "rf")

if #failures > 0 then
  io.stderr:write(string.format("\n%d prose check(s) failed\n", #failures))
  vim.cmd("cquit 1")
end

vim.cmd("qall!")
