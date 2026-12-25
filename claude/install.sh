#!/bin/bash
set -e

# shellcheck source=../scripts/shell/symlinks.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/scripts/shell/symlinks.sh"

CLAUDE_REPO_HOME="${CLAUDE_REPO_HOME:-$HOME/.claude-repo}"

# Links ~/.claude for local or remote (a cloud session): each entry of the config
# repo's user/, with platforms/<platform>/ adding entries and replacing those
# of the same name. Also sourced by claude/settings-link.ts to relink after
# installers replace ~/.claude/settings.json.
install_claude_symlinks() {
  if [[ ! -d "$CLAUDE_REPO_HOME/user" ]]; then
    echo "  Claude repo user/ not found, skipping symlinks"
    return 0
  fi
  mkdir -p "$HOME/.claude"
  # Where an employer's managed source outranks the drop-ins, user-tier.ts
  # writes settings.json itself, so it is not linked.
  # The file checks repeat its managedOutranked, so other machines don't start bun.
  # A failed write keeps the last file, since a link would drop the settings.
  local skip="" failed="" prefs="${CLAUDE_MANAGED_PREFS_DIR:-/Library/Managed Preferences}"
  if [[ "${1:-local}" == local ]] &&
    [[ -e "$prefs/com.anthropic.claudecode.plist" || -e "$prefs/$(id -un)/com.anthropic.claudecode.plist" || -e "$HOME/.claude/remote-settings.json" ]]; then
    skip=settings.json
    if ! command -v bun >/dev/null || ! CLAUDE_REPO_HOME="$CLAUDE_REPO_HOME" bun "$(dirname "${BASH_SOURCE[0]}")/user-tier.ts"; then
      echo "Could not write ~/.claude/settings.json from the managed settings, keeping the last one" >&2
      failed=1
    fi
  fi
  CLAUDE_PLATFORM="${1:-local}" CLAUDE_LINK_SKIP="$skip" claude_link "$HOME/.claude" "$CLAUDE_REPO_HOME/user" "$CLAUDE_REPO_HOME/platforms/${1:-local}"
  [[ -z "$failed" ]]
}

# claude_link <dst> <src>...
#   Link each entry of the srcs into dst, a later src winning a shared name,
#   and prune links into the repo that dst no longer gets. On remote, claude.ai
#   sync owns ~/.claude/skills as a real directory, so entries go inside it.
claude_link() {
  local dst="$1" desired="" name item target
  shift
  while IFS= read -r name; do
    [[ "$name" == "${CLAUDE_LINK_SKIP-}" ]] && continue
    for src; do [[ -e "$src/$name" ]] && item="$src/$name"; done
    target="$dst/$name"

    if [[ "$CLAUDE_PLATFORM" == remote && -d "$target" && ! -L "$target" ]]; then
      claude_link "$target" "$item"
      continue
    fi
    local stale=""
    [[ -L "$target" || -e "$target" ]] && [[ "$(readlink "$target")" != "$item" ]] && stale=1
    symlink_create "$item" "$target"
    if [[ -n "$stale" ]]; then
      local warning="Relinked ~${target#"$HOME"}, which no longer pointed into the repo"
      if command -v gum >/dev/null; then gum log --level warn "$warning"; else echo "$warning" >&2; fi
    else
      echo "  ✓ ~${target#"$HOME"}"
    fi
    desired+="${desired:+$'\n'}$target"
  done < <(for src; do ls "$src" 2>/dev/null; done | sort -u)

  find "$dst" -maxdepth 1 -type l | symlink_prune "$CLAUDE_REPO_HOME" "$desired"
}

# Links managed/settings.json, the settings every platform shares, into the
# managed-settings drop-in directory. On macOS that directory is root-owned, so
# the link takes sudo once, from a terminal, and the nightly run skips it. The
# terminal is /dev/tty, where sudo prompts, since mise pipes a task's stdin.
install_claude_managed() {
  link_claude_managed 50-dotfiles.json "$CLAUDE_REPO_HOME/managed/settings.json"
}

# Declares the config repo clone as the bendrucker marketplace, so its plugins
# load in place, with the private fragments in ~/.config/claude/settings.d
# merged over it. The path holds $HOME, so it lives in a generated file the
# drop-in links to, and a rewrite needs no sudo.
install_claude_local_marketplace() {
  local file="${XDG_STATE_HOME:-$HOME/.local/state}/claude/local-settings.json" failed=""
  write_claude_local_settings || failed=1
  [[ -e "$file" ]] && link_claude_managed 60-local.json "$file"
  [[ -z "$failed" ]]
}

write_claude_local_settings() {
  if ! command -v bun >/dev/null || ! CLAUDE_REPO_HOME="$CLAUDE_REPO_HOME" bun "$(dirname "${BASH_SOURCE[0]}")/local-settings.ts"; then
    echo "Could not write local-settings.json, keeping the last one" >&2
    return 1
  fi
}

# Regenerates every file built from the repo and the fragments, without the
# sudo links. claude-sync and the claude:reload task run it.
# install_claude_symlinks fails through set -e, which an || around it would
# suspend, so it runs bare and last.
refresh_claude_settings() {
  local failed=""
  write_claude_local_settings || failed=1
  install_claude_symlinks local
  [[ -z "$failed" ]]
}

# link_claude_managed <name> <source>
link_claude_managed() {
  local name="$1" source="$2"
  local dir="/etc/claude-code/managed-settings.d"
  [[ "$(uname -s)" == Darwin ]] && dir="/Library/Application Support/ClaudeCode/managed-settings.d"
  dir="${CLAUDE_MANAGED_DIR:-$dir}"
  [[ "$(readlink "$dir/$name")" == "$source" ]] && return 0

  local sudo=""
  mkdir -p "$dir" 2>/dev/null && [[ -w "$dir" ]] || sudo=sudo
  if [[ -n "$sudo" ]] && { [[ -n "${NONINTERACTIVE-}" ]] || ! (: </dev/tty) 2>/dev/null; }; then
    echo "Skipped linking $dir/$name, which needs sudo. Run claude/install.sh from a terminal." >&2
    return 0
  fi
  $sudo mkdir -p "$dir" && $sudo ln -sfn "$source" "$dir/$name"
  echo "  ✓ $dir/$name"
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  # The config setup first, so a failed download doesn't hold it back.
  # Only where the config repo is cloned, which mise's bootstrap does on macOS.
  if [[ -d "$CLAUDE_REPO_HOME" ]]; then
    install_claude_symlinks local
    install_claude_managed
    install_claude_local_marketplace
  fi
  "$(dirname "${BASH_SOURCE[0]}")/install-native"
fi
