# shellcheck shell=bash
# Sourceable helpers for safely fast-forwarding a clone from origin.
# Requires spin.sh (spin) to be sourced first.
#
# git_default_branch [repo_dir]
#   Echo the remote default branch, resolving origin/HEAD with a
#   set-head retry and falling back to "main".
#
# git_https_remote <repo_dir> [remote]
#   Point a github.com SSH remote at its anonymous HTTPS equivalent for fetch,
#   keeping the SSH URL as the pushurl. SSH needs a key from the agent, and
#   Secretive refuses to sign while the Mac is locked, so a 3am launchd fetch
#   dies on "agent refused operation". The synced repos are public, so HTTPS
#   reads need no credentials, while pushes stay on the transport that already
#   has them. An HTTPS github remote with no pushurl gets the SSH form as one.
#   Other hosts and URL forms are left alone.
#
# git_https_pin <repo_dir> <remote> <https_url> <resolved_url>
#   Hold the remote on HTTPS when an insteadOf rule sends it back to SSH.
#   Only SSH, since a rule routing it to another HTTPS host is a mirror or a
#   proxy to leave in place. Called by git_https_remote. The comment above the
#   function covers why storing an HTTPS URL is not by itself enough.
#
# git_https_env [owner/repo ...]
#   Export the same rewrite as an insteadOf rule, for child processes cloning
#   github.com remotes this repo does not own. Appends to any GIT_CONFIG_COUNT
#   already in the environment rather than replacing it, so a machine-local
#   entry survives. The rule outranks a pushurl, so scope it to the commands
#   that need it rather than exporting it for a whole script. Each repo named
#   also gets the env form of git_https_pin, for a tool that clones over HTTPS.
#
# git_sync <repo_dir> [branch]
#   Guard the target (reject symlinks, non-repos, and dirty working trees),
#   move origin's fetch URL to HTTPS, fetch with retry, and fast-forward only,
#   once git_sync_verify passes the incoming commits.
#   Returns:
#     0  updated   (new short rev echoed to stdout)
#     2  current   (already up to date)
#     1  failed    (guard, fetch, or fast-forward failure; reason logged)
#   Callers own their own notification and post-update side effects.
#
# git_sync_verify <repo_dir> <from> <to>
#   Succeed when every commit in <from>..<to> is signed by a key in git's
#   allowed signers file or by GitHub, which signs the merges it makes. A
#   GitHub signature needs gpg to check.

GIT_SYNC_UPDATED=0
GIT_SYNC_CURRENT=2
GIT_SYNC_FAILED=1

# GitHub's web-flow signing key, checked from a keyring that holds nothing else.
# The eval keeps zsh's expansion syntax away from bash's parser.
if [[ -n "${BASH_SOURCE[0]:-}" ]]; then
  GIT_SYNC_GITHUB_KEY="$(dirname "${BASH_SOURCE[0]}")/github-web-flow.asc"
else
  eval 'GIT_SYNC_GITHUB_KEY="${${(%):-%x}:A:h}/github-web-flow.asc"'
fi
GIT_SYNC_GITHUB_FINGERPRINT=968479A1AFF927E37D1A566BB5690EEEBB952194

git_default_branch() {
  local repo_dir="${1:-.}"
  local branch
  branch=$(git -C "$repo_dir" symbolic-ref refs/remotes/origin/HEAD 2>/dev/null | sed 's@^refs/remotes/origin/@@')

  if [[ -z "$branch" ]]; then
    # stdout too: set-head announces "'origin/HEAD' is now created and points
    # to 'main'" on the stream this function's own answer travels on, and every
    # caller reads that answer through command substitution.
    git -C "$repo_dir" remote set-head origin --auto >/dev/null 2>&1 || true
    branch=$(git -C "$repo_dir" symbolic-ref refs/remotes/origin/HEAD 2>/dev/null | sed 's@^refs/remotes/origin/@@')
  fi

  echo "${branch:-main}"
}

GIT_HTTPS_SSH_BASE="git@github.com:"
GIT_HTTPS_SSH_PREFIXES=("$GIT_HTTPS_SSH_BASE" "ssh://git@github.com/")
GIT_HTTPS_BASE="https://github.com/"

# Succeed when a URL is one of the github SSH forms.
git_https_ssh_url() {
  local url="$1" prefix

  for prefix in "${GIT_HTTPS_SSH_PREFIXES[@]}"; do
    [[ "$url" == "$prefix"* ]] && return 0
  done

  return 1
}

# Echo the anonymous HTTPS form of a github.com URL. A URL pointing anywhere
# else echoes nothing, since only github.com is public enough to read without
# credentials.
git_https_url() {
  local url="$1" prefix

  if [[ "$url" == "$GIT_HTTPS_BASE"* ]]; then
    echo "$url"
    return 0
  fi

  for prefix in "${GIT_HTTPS_SSH_PREFIXES[@]}"; do
    if [[ "$url" == "$prefix"* ]]; then
      echo "$GIT_HTTPS_BASE${url#"$prefix"}"
      return 0
    fi
  done
}

git_https_remote() {
  local repo_dir="$1"
  local remote="${2:-origin}"

  # `git remote get-url` resolves insteadOf rules, so it reports HTTPS while
  # .git/config still holds the SSH URL, and the rewrite below never fires.
  local stored
  stored=$(git -C "$repo_dir" config --get "remote.$remote.url" 2>/dev/null) || return 0

  # Only the stored URL decides whether this is a github remote. Asking git what
  # it resolves to would catch a rule pointing some other host at github, but a
  # rule that rewrites the host without keeping the repo path would then have us
  # store a URL naming a repository that does not exist.
  local url
  url=$(git_https_url "$stored")
  [[ -n "$url" ]] || return 0

  if [[ "$stored" != "$url" ]]; then
    gum log --level info "Fetching $remote over HTTPS"
    git_https_keep_push "$repo_dir" "$remote" "$stored"
    git -C "$repo_dir" remote set-url "$remote" "$url"
  fi

  # --get-url resolves insteadOf without contacting the remote, so it reports
  # the URL the fetch will really open.
  local resolved
  resolved=$(git -C "$repo_dir" ls-remote --get-url "$remote")

  if [[ "$resolved" == "$url" ]]; then
    # A clone that started on HTTPS has no SSH URL to keep, and an HTTPS push
    # falls through to a credential helper instead of Secretive. A pushurl
    # would also outrank a pushInsteadOf rule, so one of those wins.
    if [[ "$(git -C "$repo_dir" remote get-url --push "$remote")" == "$url" ]]; then
      git_https_keep_push "$repo_dir" "$remote" "$GIT_HTTPS_SSH_BASE${url#"$GIT_HTTPS_BASE"}"
    fi
  else
    git_https_pin "$repo_dir" "$remote" "$url" "$resolved"
  fi
}

# Set a pushurl unless the remote already has one, which may be a fork or a
# route someone chose.
git_https_keep_push() {
  local repo_dir="$1" remote="$2" push_url="$3"

  git -C "$repo_dir" config --get "remote.$remote.pushurl" >/dev/null 2>&1 && return 0
  gum log --level info "Pushing $remote over SSH"
  git -C "$repo_dir" remote set-url --push "$remote" "$push_url"
}

# Storing an HTTPS URL does not settle which transport the fetch uses. A
# `url.<base>.insteadOf` rule rewrites the URL on its way out of .git/config,
# and one mapping https://github.com/ to git@github.com:, as an org that
# standardizes on SSH would install, puts the fetch straight back on the
# transport the rewrite exists to avoid. Nothing we store escapes it, because
# the rule rewrites whatever is stored.
#
# Git applies the longest matching rule, so one keyed on this remote's full
# HTTPS URL and mapping it to itself outranks any broader github.com rule while
# leaving every other remote alone.
git_https_pin() {
  local repo_dir="$1" remote="$2" url="$3" resolved="$4"

  # SSH is the only transport this pin exists to escape, because it is the one
  # that cannot sign against a locked Mac. A rule sending the remote to another
  # HTTPS host is a mirror or a proxy someone chose, and it can be the only
  # route out. Bypassing it would be worse than the problem being solved, and
  # recording it as the pushurl would aim pushes at a read-only mirror.
  git_https_ssh_url "$resolved" || return 0

  gum log --level info "Pinning $remote to HTTPS past an insteadOf rule"

  # The rule was the only thing holding this remote on SSH. Record where it sent
  # pushes before the pin takes it out of the picture, so a push keeps the
  # transport its credentials are set up for.
  git_https_keep_push "$repo_dir" "$remote" "$resolved"

  # --add, because insteadOf is multi-valued. A plain write refuses a key that
  # already carries more than one rule, and would drop a lone existing one. The
  # guard matters when the pin loses: a rule of equal length registered earlier
  # wins the tie, and an unguarded --add would append another copy every night.
  git -C "$repo_dir" config --get-all "url.$url.insteadOf" 2>/dev/null |
    grep -qxF "$url" ||
    git -C "$repo_dir" config --add "url.$url.insteadOf" "$url"

  resolved=$(git -C "$repo_dir" ls-remote --get-url "$remote")
  [[ "$resolved" == "$url" ]] ||
    gum log --level warn "$remote still resolves to $resolved"
}

git_https_env() {
  local i="${GIT_CONFIG_COUNT:-0}" prefix repo

  for prefix in "${GIT_HTTPS_SSH_PREFIXES[@]}"; do
    export "GIT_CONFIG_KEY_$i=url.$GIT_HTTPS_BASE.insteadOf"
    export "GIT_CONFIG_VALUE_$i=$prefix"
    i=$((i + 1))
  done

  # Git applies the longest matching rule, so mapping each repo URL to itself
  # outranks an org rule that sends https://github.com/ to SSH. Only SSH, for
  # the reason git_https_pin gives: a rule to another HTTPS host is a mirror.
  for repo in "$@"; do
    git_https_ssh_url "$(git ls-remote --get-url "$GIT_HTTPS_BASE$repo")" || continue
    export "GIT_CONFIG_KEY_$i=url.$GIT_HTTPS_BASE$repo.insteadOf"
    export "GIT_CONFIG_VALUE_$i=$GIT_HTTPS_BASE$repo"
    i=$((i + 1))
  done

  export GIT_CONFIG_COUNT=$i
}

git_sync_fetch() {
  local repo_dir="$1" branch="$2"
  local retries=4 delay=2 i

  for ((i = 1; i <= retries; i++)); do
    if spin --show-error --title "Fetching origin/$branch (attempt $i/$retries)" -- \
      git -C "$repo_dir" fetch origin "$branch"; then
      return 0
    fi

    if ((i < retries)); then
      gum log --level warn "Fetch failed, retrying in ${delay}s... (attempt $i/$retries)"
      sleep "$delay"
      delay=$((delay * 2))
    fi
  done

  return 1
}

git_sync_verify() {
  local repo_dir="$1" from="$2" to="$3"

  local keyring
  keyring=$(mktemp -d "${TMPDIR:-/tmp}/git-sync-keyring.XXXXXX") || return 1

  # Without gpg the keyring stays empty, which fails every GitHub signature and
  # leaves the SSH ones to stand on their own.
  local commits="" failed=0
  if command -v gpg >/dev/null 2>&1; then
    gpg --homedir "$keyring" --batch --quiet --no-autostart --import "$GIT_SYNC_GITHUB_KEY" >/dev/null 2>&1 || failed=1
  else
    gum log --level warn "gpg is not installed, so no GitHub signature can pass"
  fi
  if ((failed == 0)); then
    commits=$(GNUPGHOME="$keyring" git -C "$repo_dir" log --format='%G? %h %GP' "$from..$to") || failed=1
  fi
  rm -rf "$keyring"

  if ((failed != 0)); then
    gum log --level error "Could not check signatures on ${from:0:7}..${to:0:7}"
    return 1
  fi

  # git reports a GitHub signature as U, good but from a key nothing here
  # trusts, and an SSH signature from a key outside the allowed signers the
  # same way. The fingerprint tells them apart.
  local unsigned
  unsigned=$(echo "$commits" |
    awk -v github="$GIT_SYNC_GITHUB_FINGERPRINT" '!($1 == "G" || ($1 == "U" && $3 == github)) { out = out sep $2; sep = " " } END { printf "%s", out }')

  if [[ -n "$unsigned" ]]; then
    gum log --level error "Refusing to update: no trusted signature on $unsigned"
    return 1
  fi
}

git_sync() {
  local repo_dir="$1"
  local branch="${2:-}"

  if [[ -L "$repo_dir" ]]; then
    gum log --level error "$repo_dir is a symlink"
    return "$GIT_SYNC_FAILED"
  fi

  if [[ ! -d "$repo_dir/.git" ]]; then
    gum log --level error "$repo_dir is not a git repository"
    return "$GIT_SYNC_FAILED"
  fi

  if ! git -C "$repo_dir" diff --quiet 2>/dev/null ||
     ! git -C "$repo_dir" diff --cached --quiet 2>/dev/null; then
    gum log --level error "$repo_dir has local changes - skipping sync"
    return "$GIT_SYNC_FAILED"
  fi

  git_https_remote "$repo_dir"

  [[ -n "$branch" ]] || branch=$(git_default_branch "$repo_dir")

  if ! git_sync_fetch "$repo_dir" "$branch"; then
    gum log --level error "Failed to fetch after retries"
    return "$GIT_SYNC_FAILED"
  fi

  local local_rev remote_rev
  local_rev=$(git -C "$repo_dir" rev-parse HEAD)
  remote_rev=$(git -C "$repo_dir" rev-parse "origin/$branch")

  if [[ "$local_rev" == "$remote_rev" ]]; then
    gum log --level info "Already up to date (${local_rev:0:7})"
    return "$GIT_SYNC_CURRENT"
  fi

  gum log --level info "Updating from ${local_rev:0:7} to ${remote_rev:0:7}..."

  git_sync_verify "$repo_dir" "$local_rev" "$remote_rev" || return "$GIT_SYNC_FAILED"

  # remote_rev was already fetched above, so merge it directly.
  if ! git -C "$repo_dir" merge --ff-only "$remote_rev" 1>&2; then
    gum log --level error "Failed to fast-forward - may need manual intervention"
    return "$GIT_SYNC_FAILED"
  fi

  git -C "$repo_dir" rev-parse --short HEAD
  return "$GIT_SYNC_UPDATED"
}
