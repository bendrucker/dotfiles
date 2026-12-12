# Git

## Commit Signing

Commits are signed with an SSH key held in Secretive, so the private half never leaves the Secure Enclave. To set up a machine, create a Secretive key named `Git Signing` with authentication turned off, then run `scripts/install`. A key that asks for Touch ID refuses every signature an agent requests, and a rebase asks once per commit.

`install-signing` finds that key (`--name` picks another) and writes it into `~/.config/git/config.local` along with the switches that turn signing on. It adds the key to `allowed_signers` and registers it with GitHub the first time it sees it. A machine without the key commits unsigned.

`bin/git-ssh-sign` is `gpg.ssh.program`. It points `ssh-keygen` at Secretive's socket, because `ssh-keygen` signs through `$SSH_AUTH_SOCK` alone, and that can name an agent that doesn't hold Secretive's keys, such as a multiplexer's or a forwarded one. Secretive refuses to sign while the Mac is locked, so the nightly sync commits with `--no-gpg-sign`.

## Agent Commits

Claude Code sessions commit as you, with a `+<tag>` committer address and their own key, so agent commits read apart from yours. Opt a machine in with `git config --file ~/.config/git/config.local dotfiles.agentTag studio`.

`install-agent-signing` creates an ed25519 key with a random passphrase stored in the login keychain, which stays unlocked while the screen is locked. It registers the key with GitHub and gitlab.com, and writes `~/.config/git/config.agent`, which shells never read. It also rewrites SSH remotes on both forges to HTTPS. Agent sessions read it as `GIT_CONFIG_*` entries, which can't follow an `include` or `includeIf`. Its committer address applies in every repo, including one where a `config.local` `includeIf` sets a work `user.email`. The `agent-signing` launchd job serves the key from its own ssh-agent, and the sandbox denies reads of the key file.

## Credentials

SSH through Secretive is the transport for GitHub. When HTTPS needs credentials, `gh auth git-credential` supplies them for `github.com` and `gist.github.com`, `glab auth git-credential` for `gitlab.com`, and other hosts keep `osxkeychain`. The GitHub Transport section of the repo's `CLAUDE.md` covers why.
