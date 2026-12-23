# Ollama

Installs [Ollama](https://ollama.com) everywhere, and runs its server as a LaunchAgent on a machine that opts in with `~/.config/ollama/env`:

```sh
OLLAMA_CONTEXT_LENGTH=32768
```

The server loads one model at a time and unloads it after five idle minutes. Leave the menu bar app closed on that machine, since it starts a server of its own on the same port. Logs go to `~/Library/Logs/ollama.log`.

After upgrading the cask, restart the agent onto the new version:

```sh
launchctl kickstart -k gui/$UID/dev.mise.ollama
```

## Other Devices

Ollama has no authentication, so the agent listens on loopback only. Tailscale Serve lets the tailnet in and keeps the LAN and Funnel out. It remembers the entry across restarts:

```sh
tailscale serve --bg --tcp=11434 tcp://127.0.0.1:11434
```

Give clients the machine's Tailscale IP, as in `http://100.x.y.z:11434`. On loopback, Ollama answers 403 to a request whose `Host` is a MagicDNS name, so neither that name nor an HTTPS Serve entry works.
