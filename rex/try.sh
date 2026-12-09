#!/usr/bin/env bash
#
# Load a worktree's rex/config into the running Rex server, or with --restore,
# go back to the deployed one. The deployed init.lua loads the init.lua the
# pointer names. --status prints which config is loaded and since when.
set -euo pipefail

pointer="$HOME/.local/state/rex-try/config"

loaded() {
  [[ -f "$pointer" ]] && [[ -f "$(head -n 1 "$pointer")" ]]
}

describe() {
  local config
  config=$(head -n 1 "$pointer")
  echo "${config%/rex/config/init.lua} since $(date -r "$pointer" '+%Y-%m-%d %H:%M')"
}

case "${1:-}" in
  --status)
    if loaded; then describe; else echo deployed; fi
    exit 0
    ;;
  --restore)
    rm -f "$pointer"
    ;;
  *)
    root=${1:-$(git -C "${MISE_ORIGINAL_CWD:-$PWD}" rev-parse --show-toplevel)}
    config="$(cd "$root" && pwd)/rex/config/init.lua"
    [[ -f "$config" ]] || { echo "no Rex config at $config" >&2; exit 1; }
    if loaded && [[ "$(head -n 1 "$pointer")" != "$config" ]]; then
      echo "a trial of $(describe) is loaded. Run mise run rex:restore first." >&2
      exit 1
    fi
    REX_TRY_IGNORE=1 rex config check "$config"
    mkdir -p "${pointer%/*}"
    printf '%s\n' "$config" >"$pointer"
    ;;
esac

rex --autostart=false config reload
