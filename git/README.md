# Git

## Commit Signing

Commits are signed with an SSH key held in Secretive, so the private half never leaves the Secure Enclave. To set up a machine, create a Secretive key named `Git Signing` with authentication turned off, then run `scripts/install`. A key that asks for Touch ID refuses every signature an agent requests, and a rebase asks once per commit.

`install-signing` finds that key (`--name` picks another) and writes it into `~/.config/git/config.local` along with the switches that turn signing on. It adds the key to `allowed_signers` and registers it with GitHub the first time it sees it. A machine without the key commits unsigned.

`bin/git-ssh-sign` is `gpg.ssh.program`. It points `ssh-keygen` at Secretive's socket, because `ssh-keygen` signs through `$SSH_AUTH_SOCK` alone, and in a herdr pane that is herdr's agent, which doesn't hold Secretive's keys. Secretive refuses to sign while the Mac is locked, so the nightly sync commits with `--no-gpg-sign`.

## Agent Commits

Claude Code sessions commit as you, with a `+<tag>` committer address and their own key, so agent commits read apart from yours. Opt a machine in with `git config --file ~/.config/git/config.local dotfiles.agentTag studio`. The committer address applies in every repo, including one where a `config.local` `includeIf` sets a work `user.email`, because git reads `GIT_CONFIG_*` entries after every config file.

`install-agent-signing` creates an ed25519 key with a random passphrase stored in the login keychain, which stays unlocked while the screen is locked. It registers the key with GitHub and gitlab.com, and writes the agent's git config to `~/.config/claude/settings.d/git-agent.json` as numbered `GIT_CONFIG_KEY_<n>`/`GIT_CONFIG_VALUE_<n>` entries in the settings `env`, which reach Claude Code through the [local settings](../claude/README.md#local-settings). The entries don't use `include`, because `claude --cloud` refuses to upload a working tree when `GIT_CONFIG_*` sets one. They also rewrite SSH remotes on both forges to HTTPS. A tool that sets its own `GIT_CONFIG_COUNT` for a child process replaces them there unless it appends. The `agent-signing` launchd job serves the key from its own ssh-agent, and the sandbox denies reads of the key file.

## Credentials

SSH through Secretive is the transport for GitHub. When HTTPS needs credentials, `gh auth git-credential` supplies them for `github.com` and `gist.github.com`, `glab auth git-credential` for `gitlab.com`, and other hosts keep `osxkeychain`. The GitHub Transport section of the repo's `CLAUDE.md` covers why.
