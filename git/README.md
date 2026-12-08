# Git

## Commit Signing

Commits are signed with an SSH key held in Secretive, so the private half never leaves the Secure Enclave. To set up a machine, create a Secretive key named `Git Signing` with authentication turned off, then run `scripts/install`. A key that asks for Touch ID refuses every signature an agent requests, and a rebase asks once per commit.

`install-signing` finds that key (`--name` picks another) and writes it into `~/.config/git/config.local` along with the switches that turn signing on. It adds the key to `allowed_signers` and registers it with GitHub the first time it sees it. A machine without the key commits unsigned.

`bin/git-ssh-sign` is `gpg.ssh.program`. It points `ssh-keygen` at Secretive's socket, because `ssh-keygen` signs through `$SSH_AUTH_SOCK` alone, and in a herdr pane that is herdr's agent, which doesn't hold Secretive's keys. Secretive refuses to sign while the Mac is locked, so the nightly sync commits with `--no-gpg-sign`.

## Agent Commits

Claude Code sessions commit as you, with a `+<tag>` committer address and their own key, so agent commits read apart from yours. Opt a machine in with `git config --file ~/.config/git/config.local dotfiles.agentTag studio`.

`install-agent-signing` creates a passphrase-free ed25519 key, which works while the Mac is locked, registers it with GitHub and gitlab.com for signing and auth, and writes `~/.config/git/config.agent`, which Claude Code includes through `GIT_CONFIG_*`. The `agent-signing` launchd job serves the key from its own ssh-agent, and the sandbox denies reads of the key file.

Agent SSH to github.com and gitlab.com must negotiate a hybrid post-quantum key exchange (ML-KEM or sntrup761), and HTTPS pushes there go over SSH, since github.com serves HTTPS with classical key exchange only. The signatures stay ed25519 because neither forge verifies a post-quantum SSH key type yet.

## Credentials

SSH through Secretive is the transport for GitHub. When HTTPS needs credentials, `gh auth git-credential` supplies them for `github.com` and `gist.github.com`, `glab auth git-credential` for `gitlab.com`, and other hosts keep `osxkeychain`. The GitHub Transport section of the repo's `CLAUDE.md` covers why.
