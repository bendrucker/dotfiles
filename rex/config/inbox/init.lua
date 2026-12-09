-- Open the Plannotator Inbox with the link opener of the app that ran the
-- action. Rex config loads it with:
--
--   dofile(config_dir .. "/inbox/init.lua")

-- The server's PATH lacks Homebrew and bun. zsh reads ~/.zshenv, which sets them.
local function inbox_url(ctx, via)
  local argv = { "/bin/zsh", "-c", 'exec rex-inbox-url --via "$1"', "rex-inbox-url", via }
  local r, err = rex.exec(argv, { env = { REX_CLIENT = ctx.client_id }, timeout = 20 })
  if r == nil then
    error(err, 0)
  end
  if not r.ok then
    error(r.stderr ~= "" and r.stderr or ("rex-inbox-url exited " .. r.code), 0)
  end
  return (r.stdout:gsub("%s+$", ""))
end

rex.action{
  name = "plannotator_inbox_open",
  title = "Open Plannotator Inbox",
  description = "Open the Plannotator Inbox in this device's browser.",
  category = "Browser",
  keywords = "plannotator inbox messages questions agents browser link safari url open",
  args = { via = "string?" },
  run = function(ctx, args)
    rex.client.queue("client.url.open", { url = inbox_url(ctx, args.via or "forward") })
  end,
}
