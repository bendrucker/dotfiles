# Git

## Commit Signing

Commits are signed with an SSH key held in Secretive, so the private half never leaves the Secure Enclave. To set up a machine, create a Secretive key named `Git Signing` with authentication turned off, then run `scripts/install`. A key that asks for Touch ID refuses every signature an agent requests, and a rebase asks once per commit.

`install-signing` finds that key (`--name` picks another) and writes it into `~/.config/git/config.local` along with the switches that turn signing on. It adds the key to `allowed_signers` and registers it with GitHub the first time it sees it. A machine without the key commits unsigned.

`bin/git-ssh-sign` is `gpg.ssh.program`. It points `ssh-keygen` at Secretive's socket, because `ssh-keygen` signs through `$SSH_AUTH_SOCK` alone, and in a herdr pane that is herdr's agent, which doesn't hold Secretive's keys. Secretive refuses to sign while the Mac is locked, so the nightly sync commits with `--no-gpg-sign`.

## Agent Commits

Claude Code sessions commit under their own identity, so the commits an agent made read apart from the ones made by hand. Both keep you as author. Only the committer address and the signing key differ, so nothing in a commit sent upstream names an AI.

A machine opts in with a tag, which becomes the plus-address of the agent committer:

```sh
git config --file ~/.config/git/config.local dotfiles.agentTag studio
```

`install-agent-signing` then creates a plain ed25519 key at `~/.ssh/agent_signing_ed25519`, which signs while the Mac is locked, and writes `~/.config/git/config.agent` with the committer address, the key, and an HTTPS rewrite for GitHub. Claude Code's settings include that file through `GIT_CONFIG_*`, and shells never read it. It registers the key with GitHub on its first run. GitHub marks agent commits verified only once the plus-address is verified on the account.

The `agent-signing` launchd job (`bin/agent-signing-agent`) holds the key in an ssh-agent of its own, and `bin/git-agent-sign` signs through its socket. Claude Code's sandbox allows the socket and denies reads of the key file, so a sandboxed command can sign but can't copy the key.

## Credentials

SSH through Secretive is the transport for GitHub. When HTTPS needs credentials, `gh auth git-credential` supplies them for `github.com` and `gist.github.com`, and other hosts keep `osxkeychain`. The GitHub Transport section of the repo's `CLAUDE.md` covers why.
