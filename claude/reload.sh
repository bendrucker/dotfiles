#!/usr/bin/env bash
#
# Regenerate the settings built from ~/.config/claude/settings.d, which Claude
# Code re-reads when the file changes.
set -uo pipefail

CLAUDE_REPO_HOME="${CLAUDE_REPO_HOME:-$HOME/.claude-repo}"
[[ -d "$CLAUDE_REPO_HOME/user" ]] || exit 0
command -v bun >/dev/null 2>&1 || exit 0

# shellcheck source=install.sh
. "$(dirname "${BASH_SOURCE[0]}")/install.sh"

refresh_claude_settings </dev/null
