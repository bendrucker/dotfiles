#!/usr/bin/env zsh

# Rex puts its CLI on PATH only in shells it spawns, so add it for every other
# shell.
local rex_bin="$HOME/Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS"
if [[ -x "$rex_bin/rex" ]]; then
  export PATH="$PATH:$rex_bin"
fi
unset rex_bin
