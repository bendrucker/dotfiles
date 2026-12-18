#!/usr/bin/env zsh

# The script holds no tool names: each TAB asks mcpx, which answers from its
# cache of Things' tool list, so a Things update never makes it stale.
(( $+commands[mcpx] )) && _eval_cache --expect '#compdef ' things completion zsh && eval "$REPLY"
