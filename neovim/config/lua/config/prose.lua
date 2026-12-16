-- Buffers this config exists to edit: the markdown drafts an agent writes into a
-- split for review, and the commit messages that follow them.
--
-- spelllang is "en" rather than "en_us" because en.utf-8.spl ships in
-- $VIMRUNTIME. A regional variant prompts to download one on first open.
vim.api.nvim_create_autocmd("FileType", {
  pattern = { "markdown", "gitcommit" },
  callback = function()
    vim.opt_local.spell = true
    vim.opt_local.spelllang = "en"

    -- Don't flag the halves of identifiers that turn up in technical prose.
    vim.opt_local.spelloptions:append("camel")
  end,
})

-- claudecode.nvim marks its proposal buffers with these, and writing one accepts the proposed diff.
local function is_claudecode_diff(buf)
  return vim.b[buf].claudecode_diff_tab_name ~= nil or vim.b[buf].claudecode_inline_diff ~= nil
end

local function in_diff_window(buf)
  for _, win in ipairs(vim.fn.win_findbuf(buf)) do
    if vim.wo[win].diff then
      return true
    end
  end
  return false
end

local function stat_mtime(buf)
  local stat = vim.uv.fs_stat(vim.api.nvim_buf_get_name(buf))
  return stat and (stat.mtime.sec .. "." .. stat.mtime.nsec)
end

-- A file changed on disk since nvim last read or wrote it is a conflict, and :update would stop to ask about it.
local function changed_on_disk(buf)
  return vim.b[buf].prose_mtime ~= stat_mtime(buf)
end

local function autosavable(buf)
  local bo = vim.bo[buf]
  return bo.modified
    and bo.buftype == ""
    and not bo.readonly
    and bo.modifiable
    and vim.api.nvim_buf_get_name(buf) ~= ""
    and not is_claudecode_diff(buf)
    and not in_diff_window(buf)
    and not changed_on_disk(buf)
end

local autosave = vim.api.nvim_create_augroup("prose_autosave", { clear = true })

-- Drafts are unwrapped paragraphs, and the agent editing them reads the file on disk, so it has to match the buffer.
vim.api.nvim_create_autocmd("FileType", {
  pattern = "markdown",
  callback = function(args)
    vim.opt_local.textwidth = 0
    vim.opt_local.wrap = true
    vim.opt_local.conceallevel = 2

    vim.api.nvim_clear_autocmds({ group = autosave, buffer = args.buf })
    vim.b[args.buf].prose_mtime = stat_mtime(args.buf)
    vim.api.nvim_create_autocmd({ "BufReadPost", "BufWritePost" }, {
      group = autosave,
      buffer = args.buf,
      callback = function(event)
        vim.b[event.buf].prose_mtime = stat_mtime(event.buf)
      end,
    })
    vim.api.nvim_create_autocmd({ "InsertLeave", "TextChanged", "CursorHold", "CursorHoldI" }, {
      group = autosave,
      buffer = args.buf,
      callback = function(event)
        if autosavable(event.buf) then
          vim.api.nvim_buf_call(event.buf, function()
            vim.cmd("silent! lockmarks update")
          end)
        end
      end,
    })
  end,
})
