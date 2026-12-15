#!/usr/bin/env bash
#
# Install the plugins nvim-pack-lock.json pins that are missing, so
# rex/config/navigator finds rex-navigator.nvim before nvim first starts.

cd "$(dirname "$0")" || exit 1

command -v nvim >/dev/null 2>&1 || exit 0

# shellcheck source=../scripts/shell/git-sync.sh
. ../scripts/shell/git-sync.sh

lock="${XDG_CONFIG_HOME:-$HOME/.config}/nvim/nvim-pack-lock.json"
plugins="${XDG_DATA_HOME:-$HOME/.local/share}/nvim/site/pack/core/opt"
[[ -f $lock ]] || exit 0

missing=()
repos=()
while IFS=$'\t' read -r name src; do
  [[ -d "$plugins/$name" ]] && continue
  missing+=("$name")
  repos+=("${src#https://github.com/}")
done < <(jq --raw-output '.plugins | to_entries[] | [.key, .value.src] | @tsv' "$lock")
((${#missing[@]})) || exit 0

# Headless, vim.pack installs without asking. A failed clone still exits 0 and
# drops the plugin from the lockfile, which would leave the checkout dirty.
before=$(<"$lock")
(git_https_env "${repos[@]}" && nvim --headless +qa </dev/null >/dev/null 2>&1)

for name in "${missing[@]}"; do
  if [[ ! -d "$plugins/$name" ]]; then
    gum log --level warn "nvim could not install $name"
    printf '%s\n' "$before" >"$lock"
    exit 0
  fi
done
